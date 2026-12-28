package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed ui
var uiFiles embed.FS

// Server is the local web app: static pages plus a small JSON API over the
// engine. It listens on 127.0.0.1 only.
type Server struct {
	engine   *Engine
	terminal Terminal
	opener   Opener
	platform string // runtime.GOOS, or a test value
	home     string
	getenv   func(string) string
	log      *log.Logger
	build    string        // buildID of the copy this server was started from
	beat     time.Duration // see slowReply

	port           int
	session        string // value of the session cookie
	pageToken      string // the page's own secret, sent as X-Vole
	instanceSecret []byte
	launchTokens   *tokenStore
	nonces         *tokenStore
	presence       *presence

	quitOnce sync.Once
	quit     chan struct{}
	ctx      context.Context // ends when the server quits
	stop     context.CancelFunc

	jobs   *jobManager
	status *statusFeed

	mu          sync.Mutex
	stamp       engineStamp
	appPaths    map[string]bool // apps in the last list the engine returned
	known       knownPaths      // what the engine's analyze returned
	analyzeStop context.CancelFunc
	analyzeSeq  uint64
	appsRun     sync.Mutex // one app list at a time
	historyRun  sync.Mutex // one history run at a time
}

// ServerConfig is what newServer needs.
type ServerConfig struct {
	Engine   *Engine
	Terminal Terminal
	Opener   Opener
	Platform string
	Home     string
	Getenv   func(string) string
	Log      *log.Logger
	Build    string // see buildID
	Startup  time.Duration
	Idle     time.Duration
}

func newServer(cfg ServerConfig) *Server {
	if cfg.Getenv == nil {
		cfg.Getenv = func(string) string { return "" }
	}
	if cfg.Log == nil {
		cfg.Log = log.New(io.Discard, "", 0)
	}
	if cfg.Startup <= 0 {
		cfg.Startup = 90 * time.Second
	}
	if cfg.Idle <= 0 {
		cfg.Idle = 8 * time.Second
	}
	secret, _ := hex.DecodeString(randomHex(32))
	ctx, stop := context.WithCancel(context.Background())
	s := &Server{
		engine:         cfg.Engine,
		terminal:       cfg.Terminal,
		opener:         cfg.Opener,
		platform:       cfg.Platform,
		home:           cfg.Home,
		getenv:         cfg.Getenv,
		log:            cfg.Log,
		build:          cfg.Build,
		beat:           slowReplyBeat,
		session:        randomHex(32),
		pageToken:      randomHex(32),
		instanceSecret: secret,
		launchTokens:   newTokenStore(3 * time.Minute),
		nonces:         newTokenStore(10 * time.Minute),
		presence:       newPresence(cfg.Startup, cfg.Idle),
		quit:           make(chan struct{}),
		ctx:            ctx,
		stop:           stop,
		status:         newStatusFeed(),
		appPaths:       map[string]bool{},
	}
	s.stamp = stampEngine(cfg.Engine)
	s.jobs = newJobManager(s)
	return s
}

// Quit asks the server to stop. Safe to call more than once.
func (s *Server) Quit() {
	s.quitOnce.Do(func() {
		close(s.quit)
		s.stop()
	})
}

const errQuitting = "Vole is quitting. Open it again."

// quitting reports whether Quit was called; nothing new may start then.
func (s *Server) quitting() bool {
	select {
	case <-s.quit:
		return true
	default:
		return false
	}
}

// Done is closed when the server should stop.
func (s *Server) Done() <-chan struct{} { return s.quit }

// watchPresence stops the server once no page is left.
func (s *Server) watchPresence(tick time.Duration) {
	t := time.NewTicker(tick)
	defer t.Stop()
	for {
		select {
		case <-s.quit:
			return
		case <-t.C:
			if s.presence.Expired() {
				s.log.Printf("no page is open any more; stopping")
				s.Quit()
				return
			}
		}
	}
}

// Shutdown stops running engine work.
func (s *Server) Shutdown() {
	s.jobs.CancelAll()
	s.mu.Lock()
	if s.analyzeStop != nil {
		s.analyzeStop()
	}
	s.mu.Unlock()
}

func (s *Server) cookieName() string { return "vole_session_" + strconv.Itoa(s.port) }

func (s *Server) origin(host string) string { return "http://" + host + ":" + strconv.Itoa(s.port) }

// hostAllowed is the DNS-rebinding guard: a page on another name that was
// pointed at 127.0.0.1 still sends its own name in Host.
func (s *Server) hostAllowed(host string) bool {
	p := strconv.Itoa(s.port)
	return host == "127.0.0.1:"+p || host == "localhost:"+p
}

const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
	"connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

func securityHeaders(h http.Header) {
	h.Set("Content-Security-Policy", contentSecurityPolicy)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Cache-Control", "no-store")
}

type apiError struct {
	Error   string `json:"error"`
	Detail  string `json:"detail,omitempty"` // what macOS said, word for word
	Command string `json:"command,omitempty"`
	Status  int    `json:"status,omitempty"` // only when it came too late for the header; see slowReply
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, apiError{Error: msg})
}

// Handler returns the whole app: guards first, then routes.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("POST /instance/launch", s.handleInstanceLaunch)

	mux.HandleFunc("GET /api/about", s.handleAbout)
	mux.HandleFunc("POST /api/heartbeat", s.handleHeartbeat)
	mux.HandleFunc("GET /api/presence", s.handlePresence)
	mux.HandleFunc("POST /api/quit", s.handleQuit)
	mux.HandleFunc("POST /api/preview/{kind}/start", s.handlePreviewStart)
	mux.HandleFunc("POST /api/preview/{kind}/cancel", s.handlePreviewCancel)
	mux.HandleFunc("GET /api/preview/{kind}", s.handlePreviewGet)
	mux.HandleFunc("GET /api/apps", s.handleApps)
	mux.HandleFunc("POST /api/terminal", s.handleTerminal)
	mux.HandleFunc("POST /api/analyze", s.handleAnalyze)
	mux.HandleFunc("POST /api/reveal", s.handleReveal)
	mux.HandleFunc("GET /api/status", s.handleStatus)
	mux.HandleFunc("GET /api/history", s.handleHistory)
	mux.HandleFunc("GET /api/purge-paths", s.handlePurgePaths)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		// Reached when no route matched: either the path is unknown, or it
		// exists with the other method (a GET on a POST-only endpoint).
		if allow := apiMethodFor(r.URL.Path); allow != "" {
			w.Header().Set("Allow", allow)
			writeError(w, http.StatusMethodNotAllowed, "this endpoint only accepts "+allow)
			return
		}
		writeError(w, http.StatusNotFound, "no such endpoint")
	})

	mux.HandleFunc("/", s.handleStatic)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		securityHeaders(w.Header())
		if !s.hostAllowed(r.Host) {
			http.Error(w, "forbidden host", http.StatusForbidden)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			if msg, status := s.checkAPI(r); status != 0 {
				writeError(w, status, msg)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
		}
		mux.ServeHTTP(w, r)
	})
}

// apiMethods lists every API path with the one method it accepts. Anything
// that changes state, or asks macOS to open something, is POST only.
var apiMethods = map[string]string{
	"/api/about":       http.MethodGet,
	"/api/heartbeat":   http.MethodPost,
	"/api/presence":    http.MethodGet,
	"/api/quit":        http.MethodPost,
	"/api/apps":        http.MethodGet,
	"/api/terminal":    http.MethodPost,
	"/api/analyze":     http.MethodPost,
	"/api/reveal":      http.MethodPost,
	"/api/status":      http.MethodGet,
	"/api/history":     http.MethodGet,
	"/api/purge-paths": http.MethodGet,
}

// apiMethodFor returns the accepted method of a known API path, or "".
func apiMethodFor(p string) string {
	if m, ok := apiMethods[p]; ok {
		return m
	}
	if rest, ok := strings.CutPrefix(p, "/api/preview/"); ok {
		kind, action, hasAction := strings.Cut(rest, "/")
		if _, known := previewKinds[kind]; known {
			switch {
			case !hasAction:
				return http.MethodGet
			case action == "start" || action == "cancel":
				return http.MethodPost
			}
		}
	}
	return ""
}

// checkAPI enforces what every /api/ request must carry: the session cookie,
// the page token as X-Vole, a same-origin Origin when the browser sends one,
// and JSON for requests with a body.
//
// The cookie alone is not enough: cookies ignore ports, so the browser also
// sends it to any other server on 127.0.0.1, which could replay it here. The
// token travels only in the address the launch link leads to (after the #,
// which no server sees) and in this header, which a cross-site page cannot add
// without a CORS preflight that this server never approves.
func (s *Server) checkAPI(r *http.Request) (string, int) {
	if !s.hasSession(r) || subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Vole")), []byte(s.pageToken)) != 1 {
		return "not signed in to this Vole session; open Vole again", http.StatusUnauthorized
	}
	if o := r.Header.Get("Origin"); o != "" && o != s.origin("127.0.0.1") && o != s.origin("localhost") {
		return "cross-origin request refused", http.StatusForbidden
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
		return "cross-site request refused", http.StatusForbidden
	}
	if r.Method == http.MethodPost {
		ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if ct != "application/json" {
			return "POST requests must be application/json", http.StatusUnsupportedMediaType
		}
	}
	return "", 0
}

func (s *Server) hasSession(r *http.Request) bool {
	c, err := r.Cookie(s.cookieName())
	return err == nil && subtle.ConstantTimeCompare([]byte(c.Value), []byte(s.session)) == 1
}

// handleStatic serves the embedded interface, and exchanges a launch link
// (/?k=...) for the session cookie.
func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.URL.Path == "/" && r.URL.Query().Has("k") {
		s.handleLaunchLink(w, r)
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" {
		name = "index.html"
	}
	if name == "favicon.ico" {
		name = "vole-mark.png" // Safari before 26 draws no SVG icon
	}
	data, err := fs.ReadFile(uiFiles, "ui/"+name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	ctype := mime.TypeByExtension(path.Ext(name))
	switch path.Ext(name) {
	case ".js":
		ctype = "text/javascript; charset=utf-8"
	case ".css":
		ctype = "text/css; charset=utf-8"
	case ".html":
		ctype = "text/html; charset=utf-8"
	case ".svg":
		ctype = "image/svg+xml"
	case ".png":
		ctype = "image/png"
	}
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ctype)
	_, _ = w.Write(data) //nolint:gosec // a file embedded at build time, never request data
}

// handleLaunchLink turns a one-time launch token into the session cookie and
// redirects to the same address without the token, so the token does not
// stay in the address bar or in history as something usable. The page token
// goes along after the #; a browser that only has the cookie does not get it,
// or the cookie would be worth both.
func (s *Server) handleLaunchLink(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	token := q.Get("k")
	q.Del("k")
	valid := isToken(token) && s.launchTokens.Use(token)
	if !valid && !s.hasSession(r) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, expiredLinkPage)
		return
	}
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // plain http on 127.0.0.1, where Secure cannot be set
		Name:     s.cookieName(),
		Value:    s.session,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
	})
	target := url.URL{Path: "/", RawQuery: q.Encode()}
	if valid {
		s.presence.Arrived()
		target.Fragment = "t=" + s.pageToken
	}
	http.Redirect(w, r, target.String(), http.StatusSeeOther)
}

const expiredLinkPage = `<!doctype html><meta charset="utf-8"><title>Vole</title>
<link rel="stylesheet" href="/app.css">
<main class="plain-message"><h1>This link has expired</h1>
<p>Open Vole again to get a new one.</p></main>`

// handleInstanceLaunch serves a second launch of the app: it proves that this
// is the server from the state file and hands out a new one-time launch link.
// When this server is not the copy of Vole that was just opened, or its files
// were moved away, it answers 409 instead and makes room.
func (s *Server) handleInstanceLaunch(w http.ResponseWriter, r *http.Request) {
	var req launchRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "bad request")
		return
	}
	if raw, err := hex.DecodeString(req.Nonce); err != nil || len(raw) != 16 {
		writeError(w, http.StatusBadRequest, "bad request")
		return
	}
	want := instanceMAC(s.instanceSecret, "launch", req.Nonce+req.Build)
	if subtle.ConstantTimeCompare([]byte(req.MAC), []byte(want)) != 1 || !s.nonces.Remember(req.Nonce) {
		writeError(w, http.StatusForbidden, "refused")
		return
	}
	if s.quitting() {
		// The link would be dead before the browser opens it.
		writeError(w, http.StatusServiceUnavailable, errQuitting)
		return
	}
	proof := instanceMAC(s.instanceSecret, "proof", req.Nonce)
	moved := errors.Is(s.engineProblem(), errEngineMoved)
	if moved || req.Build != s.build {
		writeJSON(w, http.StatusConflict, launchResponse{Proof: proof})
		if !moved && s.jobs.Running() {
			s.log.Printf("another copy of Vole was opened; a scan is running here, so this one stays until its page closes")
			return
		}
		s.log.Printf("another copy of Vole was opened; stopping")
		_ = http.NewResponseController(w).Flush()
		s.Quit()
		return
	}
	s.presence.Expect()
	writeJSON(w, http.StatusOK, launchResponse{Proof: proof, Token: s.launchTokens.Mint()})
}

// ---------------------------------------------------------------- basics

func (s *Server) handleAbout(w http.ResponseWriter, r *http.Request) {
	problem := s.engineProblem()
	s.mu.Lock()
	stamp := s.stamp // what this server started with, not what replaced it
	s.mu.Unlock()
	about := map[string]any{ //nolint:gosec // labels only, no credential
		"name":        "Vole",
		"version":     stamp.version,
		"codename":    stamp.codename,
		"engine_base": stamp.base,
		"license":     "GPL-3.0",
		"credit":      "A fork of Mole CLI by tw93 and contributors; not affiliated with the Mole project.",
		"platform":    s.platform,
		"home":        s.home,
		"engine_ok":   problem == nil,
		"terminal":    s.platform == "darwin",
		"features": map[string]bool{
			"installer": s.engine.Has("bin/installer.sh"),
		},
	}
	if problem != nil {
		about["engine_error"] = problem.Error()
	}
	writeJSON(w, http.StatusOK, about)
}

func (s *Server) handleHeartbeat(w http.ResponseWriter, r *http.Request) {
	s.presence.Touch()
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// maxStreams is how many pages may hold a presence stream. A browser opens at
// most six connections to one address; with one stream per tab, the sixth tab
// would block every request of all of them.
const maxStreams = 3

// handlePresence holds a response open for as long as the page lives. The
// browser closing the connection is the signal that the page is gone.
func (s *Server) handlePresence(w http.ResponseWriter, r *http.Request) {
	if !s.presence.Open(maxStreams) {
		w.WriteHeader(http.StatusNoContent) // the page's heartbeat has to do
		return
	}
	defer s.presence.Close()
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "vole\n")
	_ = rc.Flush()

	t := time.NewTicker(15 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.quit:
			return
		case <-t.C:
			if _, err := io.WriteString(w, ".\n"); err != nil {
				return
			}
			if err := rc.Flush(); err != nil {
				return
			}
		}
	}
}

func (s *Server) handleQuit(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	s.log.Printf("quit requested from the page")
	s.Quit()
}

func (s *Server) engineReady(w http.ResponseWriter) bool {
	if err := s.engineProblem(); err != nil {
		writeError(w, http.StatusServiceUnavailable, err.Error())
		return false
	}
	if s.quitting() {
		writeError(w, http.StatusServiceUnavailable, errQuitting)
		return false
	}
	return true
}

func decodeBody(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "the request body is not valid")
		return false
	}
	return true
}

// ---------------------------------------------------------------- previews

func (s *Server) handlePreviewStart(w http.ResponseWriter, r *http.Request) {
	if !s.engineReady(w) {
		return
	}
	kind := r.PathValue("kind")
	if _, ok := previewKinds[kind]; !ok {
		writeError(w, http.StatusNotFound, "no such preview")
		return
	}
	writeJSON(w, http.StatusOK, s.jobs.Start(kind))
}

func (s *Server) handlePreviewCancel(w http.ResponseWriter, r *http.Request) {
	kind := r.PathValue("kind")
	if _, ok := previewKinds[kind]; !ok {
		writeError(w, http.StatusNotFound, "no such preview")
		return
	}
	writeJSON(w, http.StatusOK, s.jobs.Cancel(kind))
}

func (s *Server) handlePreviewGet(w http.ResponseWriter, r *http.Request) {
	kind := r.PathValue("kind")
	if _, ok := previewKinds[kind]; !ok {
		writeError(w, http.StatusNotFound, "no such preview")
		return
	}
	writeJSON(w, http.StatusOK, s.jobs.Snapshot(kind))
}

// ---------------------------------------------------------------- apps

// AppInfo is one row of `vole uninstall --list` (bin/uninstall.sh
// uninstall_list_apps), plus the size in bytes for sorting.
type AppInfo struct {
	Name          string `json:"name"`
	BundleID      string `json:"bundle_id"`
	Source        string `json:"source"`
	UninstallName string `json:"uninstall_name"`
	Path          string `json:"path"`
	Size          string `json:"size"`
	SizeBytes     int64  `json:"size_bytes"`
	// ByName is false when the app cannot be named in a Terminal command
	// safely; the page then offers the engine's own picker for that app. An
	// app is named by its path: names are neither unique nor matched exactly.
	ByName bool `json:"by_name"`
}

// ownBundleID is Vole.app's bundle identifier (packaging/build-macos-app.sh).
const ownBundleID = "io.github.vole.Vole"

func (s *Server) handleApps(w http.ResponseWriter, r *http.Request) {
	if !s.engineReady(w) {
		return
	}
	s.slowReply(w, r, s.listApps)
}

func (s *Server) listApps(ctx context.Context) (int, any) {
	failed := func(why string) (int, any) {
		return http.StatusBadGateway, apiError{Error: "The app list could not be read: " + why}
	}
	s.appsRun.Lock()
	defer s.appsRun.Unlock()
	res, err := s.engine.Run(ctx, RunOptions{Timeout: 3 * time.Minute, Getenv: s.getenv}, "uninstall", "--list")
	if err != nil {
		return failed(err.Error())
	}
	var apps []AppInfo
	jerr := json.Unmarshal(res.Stdout, &apps)
	if len(bytes.TrimSpace(res.Stdout)) == 0 && strings.HasPrefix(firstLine(res.Stderr), "No applications found") {
		// scan_applications in bin/uninstall.sh: it looked everywhere and
		// found nothing, which is an answer, not a failure.
		jerr = nil
	}
	if jerr != nil {
		msg := firstLine(res.Stderr)
		if msg == "" {
			msg = "the engine did not return a list"
		}
		return failed(msg)
	}
	paths := map[string]bool{}
	out := make([]AppInfo, 0, len(apps))
	for _, a := range apps {
		if a.Name == "" || a.BundleID == ownBundleID {
			// Vole does not offer to uninstall itself from its own window;
			// its path is not accepted by the Terminal hand-off either.
			continue
		}
		if a.UninstallName == "" {
			a.UninstallName = a.Name
		}
		if _, b, ok := findSize(a.Size); ok {
			a.SizeBytes = b
		}
		_, qerr := shellQuote(a.Path)
		a.ByName = qerr == nil && strings.HasPrefix(a.Path, "/") && len(a.Path) <= maxPathWord
		if a.ByName {
			paths[a.Path] = true
		}
		out = append(out, a)
	}
	s.mu.Lock()
	s.appPaths = paths
	s.mu.Unlock()
	return http.StatusOK, map[string]any{"apps": out}
}

// ---------------------------------------------------------------- terminal

type terminalRequest struct {
	Action    string   `json:"action"`
	Path      string   `json:"path"`      // uninstall: the app
	Preview   uint64   `json:"preview"`   // clean, optimize: id of the preview on screen
	Confirmed bool     `json:"confirmed"` // clean, optimize
	Skip      []string `json:"skip_sections"`
}

// handleTerminal opens one of the fixed engine commands in Terminal. The
// request chooses from terminalActions; the only free values are an app's path
// and section names, and each must be one the engine itself listed.
func (s *Server) handleTerminal(w http.ResponseWriter, r *http.Request) {
	if !s.engineReady(w) {
		return
	}
	var req terminalRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if _, ok := terminalActions[req.Action]; !ok {
		writeError(w, http.StatusBadRequest, "unknown action")
		return
	}
	if req.Path != "" {
		if req.Action != "uninstall" {
			writeError(w, http.StatusBadRequest, "only uninstall takes an app")
			return
		}
		s.mu.Lock()
		known := s.appPaths[req.Path]
		s.mu.Unlock()
		if !known {
			writeError(w, http.StatusBadRequest, "that app is not in the list; refresh the list and try again")
			return
		}
	}
	if len(req.Skip) > 0 && req.Action != "clean" {
		writeError(w, http.StatusBadRequest, "only clean can leave out sections")
		return
	}
	release := func() {}
	keepTrash := false
	if kind, needs := confirmedActions[req.Action]; needs {
		// The engine will not ask, so this request is the confirmation.
		if !req.Confirmed {
			writeError(w, http.StatusBadRequest, "this action starts at once and must be confirmed first")
			return
		}
		// Taken before Terminal opens: osascript can wait minutes for the
		// first permission prompt, and a second click must not get through.
		preview, giveBack, why := s.jobs.ClaimPreview(kind, req.Preview)
		if why != "" {
			writeError(w, http.StatusConflict, why)
			return
		}
		release = giveBack
		// Decided here, not by the page: Terminal must not empty a Trash that
		// was empty, or that macOS hid from Vole, when the list was made.
		keepTrash = kind == "clean" && !listsTrash(preview)
		names := sectionNames(preview)
		for _, name := range req.Skip {
			if !names[name] {
				release()
				writeError(w, http.StatusBadRequest, "that section is not in the preview; scan again")
				return
			}
		}
	}
	line := terminalCommand{Entry: s.engine.Entry, Action: req.Action, App: req.Path, Skip: req.Skip, KeepTrash: keepTrash}
	if _, needs := confirmedActions[req.Action]; needs {
		// The confirmed list is only true for the environment it was made in.
		line.Prefix = s.engine.ConfirmedRunPrefix(s.getenv)
	}
	command, err := line.build()
	if err != nil {
		release()
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	typed, file := command, ""
	if len(command) > maxTypedLine {
		if typed, file, err = runFile(filepath.Dir(stateFilePath(s.home)), command); err != nil {
			// Like a Terminal that does not open: the page shows the command.
			release()
			s.log.Printf("a long Terminal command could not be saved: %v", err)
			writeJSON(w, http.StatusBadGateway, apiError{Error: "This command is too long for Vole to type into a new Terminal window", Command: command})
			return
		}
	}
	s.slowReply(w, r, func(context.Context) (int, any) {
		// Not the request's context: a browser that stops waiting must not
		// take the permission prompt away from under the person.
		if err := s.terminal.Run(s.ctx, typed); err != nil {
			if file != "" {
				_ = os.Remove(file)
			}
			release()
			s.log.Printf("terminal hand-off failed: %v", err)
			out := apiError{Error: err.Error(), Command: command}
			var refused *terminalError
			if errors.As(err, &refused) {
				out.Detail = refused.detail
			}
			return http.StatusBadGateway, out
		}
		return http.StatusOK, map[string]any{
			"ok":      true,
			"command": command,
			"opened":  s.platform == "darwin",
		}
	})
}

// sectionNames lists the sections a clean preview visited or showed, and
// "System": the app has no administrator rights to preview it, so the page
// leaves it out unless the person asks for it.
func sectionNames(res *PreviewResult) map[string]bool {
	names := map[string]bool{"System": true}
	for _, name := range res.Sections {
		names[name] = true
	}
	if p, ok := res.Parsed.(CleanPreview); ok {
		for _, sec := range p.Sections {
			names[sec.Name] = true
		}
	}
	return names
}

// listsTrash reports whether a clean preview showed the Trash as something the
// run empties (lib/clean/user.sh clean_trash).
func listsTrash(res *PreviewResult) bool {
	p, _ := res.Parsed.(CleanPreview)
	for _, sec := range p.Sections {
		for _, row := range sec.Rows {
			if row.Label == "Trash" && (row.Kind == "item" || row.Kind == "action") {
				return true
			}
		}
	}
	return false
}

// ---------------------------------------------------------------- analyze

type analyzeEntry struct {
	ScanStatus string `json:"scan_status"`
	Name       string `json:"name"`
	Path       string `json:"path"`
	Size       int64  `json:"size"`
	IsDir      bool   `json:"is_dir"`
	Insight    bool   `json:"insight,omitempty"`
	Cleanable  bool   `json:"cleanable,omitempty"`
	LastAccess string `json:"last_access,omitempty"`
}

type analyzeFile struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Size int64  `json:"size"`
}

// analyzeResult mirrors jsonOutput in cmd/analyze/json.go.
type analyzeResult struct {
	ScanStatus string         `json:"scan_status"`
	Path       string         `json:"path"`
	Overview   bool           `json:"overview"`
	Entries    []analyzeEntry `json:"entries"`
	LargeFiles []analyzeFile  `json:"large_files"`
	TotalSize  int64          `json:"total_size"`
	TotalFiles int64          `json:"total_files"`
	DurationMs int64          `json:"duration_ms"`
	// What --limit left out of Entries; TotalSize still counts it.
	OmittedCount int64 `json:"omitted_count"`
	OmittedSize  int64 `json:"omitted_size"`
}

type pathRequest struct {
	Path string `json:"path"`
}

type analyzeRequest struct {
	Path  string `json:"path"`
	Fresh bool   `json:"fresh"` // measure again instead of using the engine's cache
}

// analyzeLimit is how many of a folder's largest items are listed. A mail or
// photo store can hold hundreds of thousands of files side by side; nobody
// reads that list and no page draws it.
const analyzeLimit = 2000

// validateDirPath accepts an absolute path to an existing folder and returns
// it cleaned.
func validateDirPath(p string) (string, error) {
	if p == "" || len(p) > 4096 || !strings.HasPrefix(p, "/") {
		return "", errors.New("the folder must be an absolute path")
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("the folder name contains control characters")
		}
	}
	clean := path.Clean(p)
	info, err := os.Stat(clean)
	if err != nil {
		return "", errors.New("that folder does not exist")
	}
	if !info.IsDir() {
		return "", errors.New("that is not a folder")
	}
	return clean, nil
}

func (s *Server) handleAnalyze(w http.ResponseWriter, r *http.Request) {
	if !s.engineReady(w) {
		return
	}
	var req analyzeRequest
	if !decodeBody(w, r, &req) {
		return
	}
	args := []string{"analyze", "--json", "--limit=" + strconv.Itoa(analyzeLimit)}
	if req.Fresh {
		args = append(args, "--fresh")
	}
	if req.Path == "" {
		// One place of the overview may take minutes; the engine's default
		// for scripts gives up after 30 s and shows no size at all.
		args = append(args, "--row-timeout=5m")
	} else {
		clean, err := validateDirPath(req.Path)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		// After "--" the engine reads the value as a path, whatever it
		// looks like.
		args = append(args, "--", clean)
	}

	s.slowReply(w, r, func(ctx context.Context) (int, any) { return s.measure(ctx, args) })
}

// measure runs one analysis at a time: a newer request replaces the older one.
func (s *Server) measure(ctx context.Context, args []string) (int, any) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	s.mu.Lock()
	if s.analyzeStop != nil {
		s.analyzeStop()
	}
	s.analyzeSeq++
	seq := s.analyzeSeq
	s.analyzeStop = cancel
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		if s.analyzeSeq == seq {
			s.analyzeStop = nil
		}
		s.mu.Unlock()
	}()

	failed := func(why string) (int, any) {
		return http.StatusBadGateway, apiError{Error: "The folder could not be measured: " + why}
	}
	res, err := s.engine.Run(ctx, RunOptions{Timeout: 15 * time.Minute, MaxOut: 32 << 20, Getenv: s.getenv}, args...)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return http.StatusConflict, apiError{Error: "Another measurement was started, so this one stopped."}
		}
		return failed(err.Error())
	}
	if res.Truncated {
		return failed("it has too many items to list")
	}
	var out analyzeResult
	if jerr := json.Unmarshal(res.Stdout, &out); jerr != nil || res.ExitCode != 0 {
		msg := firstLine(res.Stderr)
		if msg == "" {
			msg = "the engine did not return a result"
		}
		return failed(msg)
	}
	if out.Entries == nil {
		out.Entries = []analyzeEntry{}
	}
	if out.LargeFiles == nil {
		out.LargeFiles = []analyzeFile{}
	}
	s.rememberPaths(&out)
	return http.StatusOK, out
}

// maxKnownPaths bounds how many listed items are remembered.
const maxKnownPaths = 100_000

// knownPaths holds the items of each measured folder. The page keeps folders
// it has shown, so the oldest folder is forgotten first, and never the newest.
type knownPaths struct {
	folders map[string]map[string]bool
	order   []string
	count   int
}

func (k *knownPaths) add(folder string, items map[string]bool) {
	if k.folders == nil {
		k.folders = map[string]map[string]bool{}
	}
	k.drop(folder)
	k.folders[folder] = items
	k.order = append(k.order, folder)
	k.count += len(items)
	for k.count > maxKnownPaths && len(k.order) > 1 {
		k.drop(k.order[0])
	}
}

func (k *knownPaths) drop(folder string) {
	if i := slices.Index(k.order, folder); i >= 0 {
		k.order = slices.Delete(k.order, i, i+1)
		k.count -= len(k.folders[folder])
		delete(k.folders, folder)
	}
}

func (k *knownPaths) has(p string) bool {
	for _, items := range k.folders {
		if items[p] {
			return true
		}
	}
	return false
}

// rememberPaths records what the engine listed, so "Reveal in Finder" only
// ever acts on a path the engine itself reported.
func (s *Server) rememberPaths(res *analyzeResult) {
	items := map[string]bool{}
	add := func(p string) {
		if strings.HasPrefix(p, "/") {
			items[p] = true
		}
	}
	add(res.Path)
	for _, e := range res.Entries {
		add(e.Path)
	}
	for _, f := range res.LargeFiles {
		add(f.Path)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.known.add(res.Path, items)
}

func (s *Server) handleReveal(w http.ResponseWriter, r *http.Request) {
	var req pathRequest
	if !decodeBody(w, r, &req) {
		return
	}
	s.mu.Lock()
	known := s.known.has(req.Path)
	s.mu.Unlock()
	if !known || !strings.HasPrefix(req.Path, "/") {
		writeError(w, http.StatusBadRequest, "that item is not in a current list; measure its folder again")
		return
	}
	if _, err := os.Lstat(req.Path); err != nil {
		writeError(w, http.StatusNotFound, "that item no longer exists")
		return
	}
	if err := s.opener.Reveal(r.Context(), req.Path); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "opened": s.platform == "darwin"})
}

// jsonObject accepts engine output only if it is one valid JSON object.
func jsonObject(b []byte) ([]byte, bool) {
	t := strings.TrimSpace(string(b))
	if !strings.HasPrefix(t, "{") || !json.Valid([]byte(t)) {
		return nil, false
	}
	return []byte(t), true
}

// ---------------------------------------------------------------- history

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	if !s.engineReady(w) {
		return
	}
	s.slowReply(w, r, s.readHistory)
}

func (s *Server) readHistory(ctx context.Context) (int, any) {
	failed := func(why string) (int, any) {
		return http.StatusBadGateway, apiError{Error: "History could not be read: " + why}
	}
	s.historyRun.Lock()
	defer s.historyRun.Unlock()
	res, err := s.engine.Run(ctx, RunOptions{Timeout: time.Minute, Getenv: s.getenv}, "history", "--json", "--no-previews", "--limit", "100")
	if err != nil {
		return failed(err.Error())
	}
	body, ok := jsonObject(res.Stdout)
	if !ok || res.ExitCode != 0 {
		msg := firstLine(res.Stderr)
		if msg == "" {
			msg = "the engine did not return history"
		}
		return failed(msg)
	}
	return http.StatusOK, json.RawMessage(body)
}

// listen binds a random free port on the loopback address only.
func listen() (net.Listener, int, error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, 0, err
	}
	addr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		_ = ln.Close()
		return nil, 0, fmt.Errorf("unexpected listener address %v", ln.Addr())
	}
	return ln, addr.Port, nil
}
