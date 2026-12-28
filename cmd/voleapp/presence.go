package main

import (
	"sync"
	"time"
)

// presence answers one question: is a Vole page still open?
//
// Pages keep a streaming request open (/api/presence); the browser closes it
// the moment the tab goes away, and unlike a timer it is not slowed down when
// the tab is in the background. Pages also send a plain heartbeat, which
// covers the gaps (a reload, a stream that had to reconnect, a page without a
// stream of its own). The server stops when there has been no stream and no
// heartbeat for the idle period, or when no page ever arrived within the
// longer startup period.
type presence struct {
	mu       sync.Mutex
	now      func() time.Time
	startup  time.Duration // patience before a page that was announced arrives
	idle     time.Duration // patience after the last sign of life
	streams  int
	seen     bool
	last     time.Time
	arrived  bool      // a launch link was opened
	expected time.Time // zero, or when a second launch announced a page
}

func newPresence(startup, idle time.Duration) *presence {
	p := &presence{now: time.Now, startup: startup, idle: idle}
	p.last = p.now()
	return p
}

// Expect records that a launch link was handed out: a new page is on its way,
// and a slow browser start gets the same patience as at the first launch,
// whatever other pages do meanwhile.
func (p *presence) Expect() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.expected = p.now()
}

// Arrived records that a launch link was opened.
func (p *presence) Arrived() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.arrived = true
	p.expected = time.Time{}
	p.last = p.now()
}

// Touch records a heartbeat.
func (p *presence) Touch() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.seen = true
	p.last = p.now()
}

// Open records a page's stream opening. It answers false, and records
// nothing, when limit streams are open already.
func (p *presence) Open(limit int) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.seen = true
	p.last = p.now()
	if p.streams >= limit {
		return false
	}
	p.streams++
	return true
}

// Close records a page's stream ending. The idle period starts here.
func (p *presence) Close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.streams > 0 {
		p.streams--
	}
	p.last = p.now()
}

// Seen reports whether any page ever came.
func (p *presence) Seen() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.seen || p.arrived
}

// Expired reports whether the server should stop.
func (p *presence) Expired() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.streams > 0 {
		return false
	}
	now := p.now()
	if !p.expected.IsZero() && now.Sub(p.expected) <= p.startup {
		return false
	}
	limit := p.startup
	if p.seen {
		limit = p.idle
	}
	return now.Sub(p.last) > limit
}
