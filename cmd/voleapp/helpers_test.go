package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeHome makes a throwaway HOME that the fake engine accepts (it holds the
// marker file). settings are the marker's key=value lines.
func fakeHome(t *testing.T, settings string) string {
	t.Helper()
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, ".vole-fake-home"), []byte(settings), 0o600); err != nil {
		t.Fatal(err)
	}
	return home
}

func setFake(t *testing.T, home, settings string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(home, ".vole-fake-home"), []byte(settings), 0o600); err != nil {
		t.Fatal(err)
	}
}

func testGetenv(home string) func(string) string {
	return func(key string) string {
		switch key {
		case "HOME":
			return home
		case "USER":
			return "tester"
		case "LANG":
			return "C.UTF-8"
		}
		return ""
	}
}

func testEngine(t *testing.T) *Engine {
	t.Helper()
	dir, err := checkEngineDir("testdata/engine", false)
	if err != nil {
		t.Fatal(err)
	}
	return newEngine(dir, nil)
}

// app is a running test server with its recorders.
type app struct {
	t        *testing.T
	srv      *Server
	http     *httptest.Server
	base     string
	home     string
	terminal *recordingTerminal
	opener   *recordingOpener
}

func newApp(t *testing.T, settings string) *app {
	t.Helper()
	home := fakeHome(t, settings)
	term := &recordingTerminal{}
	opener := &recordingOpener{}
	srv := newServer(ServerConfig{
		Engine:   testEngine(t),
		Terminal: term,
		Opener:   opener,
		Platform: "darwin", // exercise the macOS code paths with recorders
		Home:     home,
		Getenv:   testGetenv(home),
		Startup:  time.Hour,
		Idle:     time.Hour,
	})
	ts := httptest.NewUnstartedServer(nil)
	srv.port = ts.Listener.Addr().(*net.TCPAddr).Port
	ts.Config.Handler = srv.Handler()
	ts.Config.BaseContext = func(net.Listener) context.Context { return srv.ctx }
	ts.Start()
	t.Cleanup(func() {
		srv.Quit()
		srv.Shutdown()
		ts.CloseClientConnections()
		ts.Close()
	})
	return &app{t: t, srv: srv, http: ts, base: "http://127.0.0.1:" + strconv.Itoa(srv.port), home: home, terminal: term, opener: opener}
}

// reqOpts adjusts one request; the zero value is a fully authorised one.
type reqOpts struct {
	noCookie    bool
	cookie      string
	noHeader    bool
	token       string // another X-Vole value
	host        string
	origin      string
	contentType string
	fetchSite   string
}

func (a *app) do(method, path string, body any, o reqOpts) (*http.Response, []byte) {
	a.t.Helper()
	var rd io.Reader
	if body != nil {
		switch b := body.(type) {
		case string:
			rd = strings.NewReader(b)
		default:
			data, err := json.Marshal(b)
			if err != nil {
				a.t.Fatal(err)
			}
			rd = bytes.NewReader(data)
		}
	} else if method == http.MethodPost {
		rd = strings.NewReader("{}")
	}
	req, err := http.NewRequest(method, a.base+path, rd)
	if err != nil {
		a.t.Fatal(err)
	}
	if !o.noCookie {
		value := a.srv.session
		if o.cookie != "" {
			value = o.cookie
		}
		req.AddCookie(&http.Cookie{Name: a.srv.cookieName(), Value: value})
	}
	if !o.noHeader {
		token := a.srv.pageToken
		if o.token != "" {
			token = o.token
		}
		req.Header.Set("X-Vole", token)
	}
	if method == http.MethodPost {
		ct := "application/json"
		if o.contentType != "" {
			ct = o.contentType
		}
		req.Header.Set("Content-Type", ct)
	}
	if o.host != "" {
		req.Host = o.host
	}
	if o.origin != "" {
		req.Header.Set("Origin", o.origin)
	}
	if o.fetchSite != "" {
		req.Header.Set("Sec-Fetch-Site", o.fetchSite)
	}
	client := &http.Client{
		Timeout:       30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		a.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp, data
}

// call makes an authorised request and decodes the JSON answer into out.
func (a *app) call(method, path string, body, out any) int {
	a.t.Helper()
	resp, data := a.do(method, path, body, reqOpts{})
	if out != nil {
		if err := json.Unmarshal(data, out); err != nil {
			a.t.Fatalf("%s %s: answer is not JSON (%v): %s", method, path, err, data)
		}
	}
	return resp.StatusCode
}

// preview runs a dry run to its end and returns the final status.
func (a *app) preview(kind string) JobStatus {
	a.t.Helper()
	var st JobStatus
	if code := a.call(http.MethodPost, "/api/preview/"+kind+"/start", nil, &st); code != 200 {
		a.t.Fatalf("start %s: %d", kind, code)
	}
	deadline := time.Now().Add(20 * time.Second)
	for st.State == "running" {
		if time.Now().After(deadline) {
			a.t.Fatalf("%s preview did not finish", kind)
		}
		time.Sleep(20 * time.Millisecond)
		a.call(http.MethodGet, "/api/preview/"+kind, nil, &st)
	}
	return st
}

// parsedInto re-decodes the "parsed" part of a preview result as a type.
func parsedInto(t *testing.T, st JobStatus, out any) {
	t.Helper()
	if st.Result == nil {
		t.Fatalf("no result in %+v", st)
	}
	data, err := json.Marshal(st.Result.Parsed)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, out); err != nil {
		t.Fatal(err)
	}
}
