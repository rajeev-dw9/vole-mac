package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"
)

// slowReplyBeat is how long a slow answer may stay silent. Safari drops a
// request after 60 s without a byte.
const slowReplyBeat = 15 * time.Second

// slowReply answers with what work returns: a status and a value for the JSON
// body. Work that is done within one beat gets a plain answer. After that the
// server sends status 200 and a space every beat (leading spaces are valid
// JSON) until the body is ready; an error then travels in the body with its
// status, because the real one can no longer be changed.
//
// work gets the request's context, so it stops when the page gives up; it
// must return once that context ends.
func (s *Server) slowReply(w http.ResponseWriter, r *http.Request, work func(ctx context.Context) (int, any)) {
	type result struct {
		status int
		body   any
	}
	done := make(chan result, 1)
	go func() {
		status, body := work(r.Context())
		done <- result{status, body}
	}()

	t := time.NewTicker(s.beat)
	defer t.Stop()
	started := false
	for {
		select {
		case res := <-done:
			if !started {
				writeJSON(w, res.status, res.body)
				return
			}
			if e, ok := res.body.(apiError); ok {
				e.Status = res.status
				res.body = e
			}
			_ = json.NewEncoder(w).Encode(res.body)
			return
		case <-t.C:
			if !started {
				started = true
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusOK)
			}
			// A page that is gone shows up as r.Context() ending, which
			// ends the work; nothing to do about a failed write here.
			_, _ = io.WriteString(w, " ")
			_ = http.NewResponseController(w).Flush()
		}
	}
}
