package main

import (
	"bufio"
	"net/http"
	"testing"
	"time"
)

func TestPresenceRules(t *testing.T) {
	now := time.Unix(10_000, 0)
	p := newPresence(60*time.Second, 5*time.Second)
	p.now = func() time.Time { return now }
	p.last = now
	step := func(d time.Duration) { now = now.Add(d) }

	// Before any page: the startup patience applies.
	step(59 * time.Second)
	if p.Expired() {
		t.Fatal("expired before the startup period ended")
	}
	step(2 * time.Second)
	if !p.Expired() {
		t.Fatal("no page ever came, yet it did not expire")
	}

	// A heartbeat alone keeps it alive for the idle period.
	p.Touch()
	step(4 * time.Second)
	if p.Expired() {
		t.Fatal("expired 4s after a heartbeat")
	}
	step(2 * time.Second)
	if !p.Expired() {
		t.Fatal("still alive 6s after the last heartbeat")
	}

	// An open stream keeps it alive however long the tab sits in the
	// background without timers.
	p.Open(9)
	step(3 * time.Hour)
	if p.Expired() {
		t.Fatal("expired while a page's stream was open")
	}
	// Two tabs: closing one changes nothing.
	p.Open(9)
	p.Close()
	step(time.Hour)
	if p.Expired() {
		t.Fatal("expired while the second tab was open")
	}
	// The last one closes: a reload within the idle period keeps it alive.
	p.Close()
	step(3 * time.Second)
	if p.Expired() {
		t.Fatal("expired during a reload")
	}
	p.Open(9)
	step(time.Minute)
	if p.Expired() {
		t.Fatal("expired after the reload reconnected")
	}
	p.Close()
	step(6 * time.Second)
	if !p.Expired() {
		t.Fatal("did not expire after the last page closed")
	}
	p.Close() // an extra close must not go negative
	p.Open(9)
	if p.Expired() {
		t.Fatal("an extra Close broke the count")
	}
}

func TestServerStopsWhenNoPageIsLeft(t *testing.T) {
	a := newApp(t, "")
	a.srv.presence = newPresence(time.Hour, 150*time.Millisecond)
	go a.srv.watchPresence(20 * time.Millisecond)

	// A page connects its stream.
	req, _ := http.NewRequest("GET", a.base+"/api/presence", nil)
	req.AddCookie(&http.Cookie{Name: a.srv.cookieName(), Value: a.srv.session})
	req.Header.Set("X-Vole", a.srv.pageToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 200 {
		t.Fatalf("presence = %d", resp.StatusCode)
	}
	line, err := bufio.NewReader(resp.Body).ReadString('\n')
	if err != nil || line != "vole\n" {
		t.Fatalf("stream opened with %q, %v", line, err)
	}

	// While it is open, far longer than the idle period, the server stays.
	select {
	case <-a.srv.Done():
		t.Fatal("the server stopped while a page was open")
	case <-time.After(600 * time.Millisecond):
	}

	// The page goes away.
	resp.Body.Close()
	select {
	case <-a.srv.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("the server did not stop after the last page closed")
	}
}

func TestServerStopsWhenNoPageEverComes(t *testing.T) {
	a := newApp(t, "")
	a.srv.presence = newPresence(120*time.Millisecond, time.Hour)
	go a.srv.watchPresence(20 * time.Millisecond)
	select {
	case <-a.srv.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("the server did not stop although no page ever opened")
	}
}

func TestHeartbeatsKeepTheServerAlive(t *testing.T) {
	a := newApp(t, "")
	a.srv.presence = newPresence(time.Hour, 250*time.Millisecond)
	go a.srv.watchPresence(20 * time.Millisecond)
	for range 8 {
		if code := a.call("POST", "/api/heartbeat", nil, nil); code != 200 {
			t.Fatalf("heartbeat = %d", code)
		}
		time.Sleep(80 * time.Millisecond)
	}
	select {
	case <-a.srv.Done():
		t.Fatal("the server stopped although heartbeats kept arriving")
	default:
	}
	select {
	case <-a.srv.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("the server did not stop after the heartbeats ended")
	}
}

func TestPresenceRequiresAuth(t *testing.T) {
	a := newApp(t, "")
	if resp, _ := a.do("GET", "/api/presence", nil, reqOpts{noCookie: true}); resp.StatusCode != 401 {
		t.Errorf("presence without a cookie = %d", resp.StatusCode)
	}
	if resp, _ := a.do("POST", "/api/heartbeat", nil, reqOpts{noHeader: true}); resp.StatusCode != 401 {
		t.Errorf("heartbeat without the header = %d", resp.StatusCode)
	}
}

// A second launch hands out a link. However slowly the browser starts, the
// server must still be there, also when an old tab comes and goes meanwhile.
func TestPresenceWaitsForAnAnnouncedPage(t *testing.T) {
	now := time.Unix(10_000, 0)
	p := newPresence(60*time.Second, 5*time.Second)
	p.now = func() time.Time { return now }
	p.Touch()
	now = now.Add(4 * time.Second)
	p.Expect()
	p.Open(9)
	p.Close() // the old tab closes
	now = now.Add(50 * time.Second)
	if p.Expired() {
		t.Fatal("expired while a new page was on its way")
	}
	p.Arrived()
	now = now.Add(4 * time.Second)
	if p.Expired() {
		t.Fatal("expired while the page was loading")
	}
	now = now.Add(2 * time.Second)
	if !p.Expired() {
		t.Fatal("the link was opened, no page followed, yet it did not expire")
	}
	// A link nobody opens does not keep the server for ever.
	p.Expect()
	now = now.Add(61 * time.Second)
	if !p.Expired() {
		t.Fatal("an unused link kept the server alive")
	}
}

func TestPresenceStreamsAreLimited(t *testing.T) {
	a := newApp(t, "")
	open := func() *http.Response {
		req, _ := http.NewRequest("GET", a.base+"/api/presence", nil)
		req.AddCookie(&http.Cookie{Name: a.srv.cookieName(), Value: a.srv.session})
		req.Header.Set("X-Vole", a.srv.pageToken)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { resp.Body.Close() })
		return resp
	}
	var first *http.Response
	for i := range maxStreams {
		resp := open()
		if resp.StatusCode != 200 {
			t.Fatalf("stream %d = %d", i+1, resp.StatusCode)
		}
		if first == nil {
			first = resp
		}
	}
	if resp := open(); resp.StatusCode != http.StatusNoContent {
		t.Errorf("one stream too many = %d", resp.StatusCode)
	}
	first.Body.Close()
	deadline := time.Now().Add(3 * time.Second)
	for open().StatusCode != 200 {
		if time.Now().After(deadline) {
			t.Fatal("a closed stream did not make room")
		}
		time.Sleep(20 * time.Millisecond)
	}
}
