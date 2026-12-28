package main

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"
)

// The Status page reads one running `vole status --watch`. A new process per
// reading would always be on its first sample: no disk rate, a network graph
// of one point, and every slow macOS probe started again. The watch is started
// by the first request and stopped soon after the last one.

const (
	statusInterval = "2s"
	statusIdle     = 10 * time.Second // stop the watch this long after the last request
	statusPatience = 30 * time.Second // wait this long for a reading
	statusMaxLine  = 1 << 20          // one snapshot is one line
)

type statusFeed struct {
	mu      sync.Mutex
	idle    time.Duration // statusIdle, or a test value
	running bool
	waiting int           // requests that are being answered right now
	asked   time.Time     // when the last request ended
	body    []byte        // the newest full snapshot of this watch
	at      time.Time     // when it arrived
	errMsg  string        // why the last watch ended without being asked to
	errAt   time.Time     //
	news    chan struct{} // closed when body or errMsg changes
}

func newStatusFeed() *statusFeed { return &statusFeed{idle: statusIdle, news: make(chan struct{})} }

// changedLocked wakes everyone waiting for news.
func (f *statusFeed) changedLocked() {
	close(f.news)
	f.news = make(chan struct{})
}

// handleStatus returns the newest snapshot, starting the watch when needed.
func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	if !s.engineReady(w) {
		return
	}
	f := s.status
	patience := time.NewTimer(statusPatience)
	defer patience.Stop()
	f.mu.Lock()
	f.waiting++
	f.mu.Unlock()
	defer func() {
		f.mu.Lock()
		f.waiting--
		f.asked = time.Now()
		f.mu.Unlock()
	}()
	for {
		f.mu.Lock()
		if !f.running {
			// A watch that just failed is not restarted by every tab at
			// once; for a second they all get its reason.
			if f.errMsg != "" && time.Since(f.errAt) < time.Second {
				msg := f.errMsg
				f.mu.Unlock()
				writeError(w, http.StatusBadGateway, msg)
				return
			}
			f.running, f.body, f.errMsg = true, nil, ""
			go s.watchStatus()
		}
		// An old reading (the watch hangs, or the Mac just woke up) is not
		// passed off as a live one.
		if f.body != nil && time.Since(f.at) < statusPatience {
			body := f.body
			f.mu.Unlock()
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			_, _ = w.Write(body)
			return
		}
		news := f.news
		f.mu.Unlock()
		select {
		case <-news:
		case <-patience.C:
			writeError(w, http.StatusBadGateway, "Status could not be read: the engine sent no reading in time")
			return
		case <-r.Context().Done():
			return
		}
	}
}

// watchStatus runs one watch until nobody asks any more, it fails, or the app
// quits.
func (s *Server) watchStatus() {
	f := s.status
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	go func() {
		t := time.NewTicker(time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				f.mu.Lock()
				// The first full reading can take longer than the idle
				// time; a page that waits for it is not idle.
				idle := f.waiting == 0 && time.Since(f.asked) > f.idle
				f.mu.Unlock()
				if idle {
					cancel()
					return
				}
			}
		}
	}()

	first := true // onLine is called from one goroutine
	onLine := func(line string) {
		body, ok := jsonObject([]byte(line))
		if !ok {
			return
		}
		// The first frame is a quick one without processes; the full one
		// follows at once (process_collected_at in cmd/status/metrics.go).
		// Later a frame lacks them only when they could not be read, and the
		// rest of it is still good.
		quick := first && !strings.Contains(line, `"process_collected_at"`)
		first = false
		if quick {
			return
		}
		f.mu.Lock()
		f.body, f.at = body, time.Now()
		f.changedLocked()
		f.mu.Unlock()
	}
	res, err := s.engine.Run(ctx, RunOptions{
		// Only a safety net: the watch ends when nobody asks. The output is
		// read line by line, so almost none of it is kept.
		Timeout: 24 * time.Hour, MaxOut: 1, MaxLine: statusMaxLine, OnLine: onLine, Getenv: s.getenv,
	}, "status", "--watch", "--interval", statusInterval)

	msg := ""
	if ctx.Err() == nil {
		msg = "the engine stopped sending readings"
		if err != nil {
			msg = err.Error()
		} else if line := firstLine(res.Stderr); line != "" {
			msg = line
		}
		msg = "Status could not be read: " + msg
	}
	f.mu.Lock()
	f.running, f.errMsg, f.errAt = false, msg, time.Now()
	f.changedLocked()
	f.mu.Unlock()
}
