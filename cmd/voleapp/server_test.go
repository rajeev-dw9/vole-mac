package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// ---------------------------------------------------------------- auth

func TestAPIRequiresCookieHeaderAndHost(t *testing.T) {
	a := newApp(t, "")
	port := strings.TrimPrefix(a.base, "http://127.0.0.1:")
	cases := []struct {
		name   string
		method string
		path   string
		opts   reqOpts
		want   int
	}{
		{"authorised", "GET", "/api/about", reqOpts{}, 200},
		{"no cookie", "GET", "/api/about", reqOpts{noCookie: true}, 401},
		{"wrong cookie", "GET", "/api/about", reqOpts{cookie: strings.Repeat("0", 64)}, 401},
		{"empty-looking cookie", "GET", "/api/about", reqOpts{cookie: "x"}, 401},
		{"missing header", "GET", "/api/about", reqOpts{noHeader: true}, 401},
		{"cookie without the page token", "GET", "/api/about", reqOpts{token: "1"}, 401},
		{"cookie value as the token", "GET", "/api/about", reqOpts{token: a.srv.session}, 401},
		{"rebound host", "GET", "/api/about", reqOpts{host: "evil.example:" + port}, 403},
		{"host without port", "GET", "/api/about", reqOpts{host: "127.0.0.1"}, 403},
		{"host with other port", "GET", "/api/about", reqOpts{host: "127.0.0.1:1"}, 403},
		{"localhost is allowed", "GET", "/api/about", reqOpts{host: "localhost:" + port}, 200},
		{"cross origin", "GET", "/api/about", reqOpts{origin: "https://evil.example"}, 403},
		{"same origin", "GET", "/api/about", reqOpts{origin: "http://127.0.0.1:" + port}, 200},
		{"cross-site fetch metadata", "GET", "/api/about", reqOpts{fetchSite: "cross-site"}, 403},
		{"same-site (other port) fetch metadata", "GET", "/api/about", reqOpts{fetchSite: "same-site"}, 403},
		{"GET on a POST endpoint: terminal", "GET", "/api/terminal", reqOpts{}, 405},
		{"GET on a POST endpoint: quit", "GET", "/api/quit", reqOpts{}, 405},
		{"GET on a POST endpoint: preview start", "GET", "/api/preview/clean/start", reqOpts{}, 405},
		{"GET on a POST endpoint: reveal", "GET", "/api/reveal", reqOpts{}, 405},
		{"GET on a POST endpoint: analyze", "GET", "/api/analyze", reqOpts{}, 405},
		{"GET on a POST endpoint: heartbeat", "GET", "/api/heartbeat", reqOpts{}, 405},
		{"GET on a POST endpoint: preview cancel", "GET", "/api/preview/clean/cancel", reqOpts{}, 405},
		{"POST on a GET endpoint", "POST", "/api/status", reqOpts{}, 405},
		{"unknown preview kind", "GET", "/api/preview/everything", reqOpts{}, 404},
		{"form post", "POST", "/api/terminal", reqOpts{contentType: "application/x-www-form-urlencoded"}, 415},
		{"text post", "POST", "/api/quit", reqOpts{contentType: "text/plain"}, 415},
		{"unauthorised POST", "POST", "/api/quit", reqOpts{noCookie: true}, 401},
		{"unknown endpoint", "GET", "/api/nope", reqOpts{}, 404},
		{"unknown endpoint without cookie", "GET", "/api/nope", reqOpts{noCookie: true}, 401},
		{"static page with a bad host", "GET", "/", reqOpts{host: "evil.example"}, 403},
	}
	for _, c := range cases {
		resp, body := a.do(c.method, c.path, nil, c.opts)
		if resp.StatusCode != c.want {
			t.Errorf("%s: %s %s = %d, want %d (%s)", c.name, c.method, c.path, resp.StatusCode, c.want, body)
		}
	}
	// None of the refused requests may have stopped the server or opened a
	// terminal.
	select {
	case <-a.srv.Done():
		t.Fatal("a refused request stopped the server")
	default:
	}
	if got := a.terminal.Commands(); len(got) != 0 {
		t.Fatalf("a refused request reached the terminal: %q", got)
	}
}

func TestSecurityHeaders(t *testing.T) {
	a := newApp(t, "")
	for _, path := range []string{"/", "/app.css", "/js/app.js", "/api/about", "/missing"} {
		resp, _ := a.do("GET", path, nil, reqOpts{})
		h := resp.Header
		csp := h.Get("Content-Security-Policy")
		if !strings.Contains(csp, "default-src 'self'") || strings.Contains(csp, "unsafe") || !strings.Contains(csp, "frame-ancestors 'none'") {
			t.Errorf("%s: CSP = %q", path, csp)
		}
		if h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Referrer-Policy") != "no-referrer" || h.Get("Cache-Control") != "no-store" {
			t.Errorf("%s: headers = %v", path, h)
		}
		if h.Get("Access-Control-Allow-Origin") != "" {
			t.Errorf("%s: CORS must never be granted", path)
		}
	}
	// A preflight gets no permission.
	req, _ := http.NewRequest(http.MethodOptions, a.base+"/api/terminal", nil)
	req.Header.Set("Origin", "https://evil.example")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "x-vole,content-type")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode < 400 || resp.Header.Get("Access-Control-Allow-Origin") != "" || resp.Header.Get("Access-Control-Allow-Headers") != "" {
		t.Errorf("preflight: %d %v", resp.StatusCode, resp.Header)
	}
}

func TestStaticFiles(t *testing.T) {
	a := newApp(t, "")
	types := map[string]string{
		"/":                  "text/html",
		"/app.css":           "text/css",
		"/js/app.js":         "text/javascript",
		"/js/pages/clean.js": "text/javascript",
		"/vole-mark.svg":     "image/svg+xml",
		"/vole-mark.png":     "image/png",
		"/favicon.ico":       "image/png",
	}
	for path, want := range types {
		resp, body := a.do("GET", path, nil, reqOpts{noCookie: true, noHeader: true})
		if resp.StatusCode != 200 || !strings.HasPrefix(resp.Header.Get("Content-Type"), want) || len(body) == 0 {
			t.Errorf("%s: %d %q", path, resp.StatusCode, resp.Header.Get("Content-Type"))
		}
	}
	for _, path := range []string{"/js", "/js/", "/../server.go", "/ui/index.html", "/js/../../main.go", "/.git/config"} {
		resp, _ := a.do("GET", path, nil, reqOpts{})
		if resp.StatusCode == 200 && path != "/js/../../main.go" {
			t.Errorf("%s was served", path)
		}
	}
	if resp, _ := a.do("POST", "/", nil, reqOpts{}); resp.StatusCode != 405 {
		t.Errorf("POST / = %d", resp.StatusCode)
	}
	// The page never loads anything from another origin.
	_, index := a.do("GET", "/", nil, reqOpts{})
	_, css := a.do("GET", "/app.css", nil, reqOpts{})
	for name, text := range map[string]string{"index.html": string(index), "app.css": string(css)} {
		for _, bad := range []string{"http://", "https://", "//cdn", "@import", "url("} {
			if strings.Contains(strings.ReplaceAll(text, `xmlns="http://www.w3.org/2000/svg"`, ""), bad) {
				t.Errorf("%s contains %q", name, bad)
			}
		}
	}
}

func TestLaunchLinkSetsCookieOnce(t *testing.T) {
	a := newApp(t, "")
	token := a.srv.launchTokens.Mint()

	resp, _ := a.do("GET", "/?k="+token+"&theme=dark", nil, reqOpts{noCookie: true, noHeader: true})
	if resp.StatusCode != http.StatusSeeOther {
		t.Fatalf("launch link = %d", resp.StatusCode)
	}
	if loc := resp.Header.Get("Location"); loc != "/?theme=dark#t="+a.srv.pageToken {
		t.Errorf("redirect = %q; the token must be gone and other parameters kept", loc)
	}
	cookies := resp.Cookies()
	if len(cookies) != 1 {
		t.Fatalf("cookies = %v", cookies)
	}
	c := cookies[0]
	if c.Name != a.srv.cookieName() || c.Value != a.srv.session || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/" {
		t.Errorf("cookie = %+v", c)
	}
	raw := resp.Header.Get("Set-Cookie")
	if !strings.Contains(raw, "HttpOnly") || !strings.Contains(raw, "SameSite=Strict") {
		t.Errorf("Set-Cookie = %q", raw)
	}

	// The same link again, from a browser without the cookie, is refused.
	resp, body := a.do("GET", "/?k="+token, nil, reqOpts{noCookie: true, noHeader: true})
	if resp.StatusCode != http.StatusForbidden || len(resp.Cookies()) != 0 || !strings.Contains(string(body), "expired") {
		t.Errorf("reused link = %d, cookies %v", resp.StatusCode, resp.Cookies())
	}
	// Garbage and the session value itself are not launch tokens.
	for _, k := range []string{"", "abc", strings.Repeat("z", 64), a.srv.session, strings.Repeat("0", 64)} {
		resp, _ := a.do("GET", "/?k="+k, nil, reqOpts{noCookie: true, noHeader: true})
		if resp.StatusCode != http.StatusForbidden || len(resp.Cookies()) != 0 {
			t.Errorf("k=%q: %d", k, resp.StatusCode)
		}
	}
	// A browser that already holds the session is simply sent on, but the
	// cookie alone does not earn it the page token.
	resp, _ = a.do("GET", "/?k="+token, nil, reqOpts{})
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != "/" {
		t.Errorf("expired link with a session = %d %q", resp.StatusCode, resp.Header.Get("Location"))
	}
}

func TestLaunchTokenExpires(t *testing.T) {
	store := newTokenStore(time.Minute)
	now := time.Unix(1000, 0)
	store.now = func() time.Time { return now }
	tok := store.Mint()
	now = now.Add(61 * time.Second)
	if store.Use(tok) {
		t.Error("an expired token was accepted")
	}
	tok = store.Mint()
	if !store.Use(tok) || store.Use(tok) {
		t.Error("a token must work exactly once")
	}
	if !store.Remember("n1") || store.Remember("n1") {
		t.Error("Remember must report a repeat")
	}
}

// ---------------------------------------------------------------- endpoints

func TestAbout(t *testing.T) {
	a := newApp(t, "")
	var about map[string]any
	if code := a.call("GET", "/api/about", nil, &about); code != 200 {
		t.Fatalf("about = %d", code)
	}
	if about["name"] != "Vole" || about["version"] != "2.0.0" || about["codename"] != "Birch" || about["engine_base"] != "Mole CLI 1.77.0" || about["license"] != "GPL-3.0" || about["engine_ok"] != true {
		t.Errorf("about = %v", about)
	}
	credit, _ := about["credit"].(string)
	if !strings.Contains(credit, "fork of Mole CLI by tw93 and contributors") || !strings.Contains(credit, "not affiliated with the Mole project") {
		t.Errorf("credit = %q", credit)
	}
	if feats, _ := about["features"].(map[string]any); feats["installer"] != true {
		t.Errorf("features = %v", about["features"])
	}
	if about["home"] != a.home {
		t.Errorf("home = %v", about["home"])
	}
}

func TestMissingEngineIsReported(t *testing.T) {
	a := newApp(t, "")
	a.srv.engine = newEngine(findEngine(filepath.Join(t.TempDir(), "nowhere"), "", ""))
	var about map[string]any
	a.call("GET", "/api/about", nil, &about)
	if about["engine_ok"] != false || about["engine_error"] == nil || about["version"] != "unknown" {
		t.Errorf("about = %v", about)
	}
	for _, c := range []struct{ method, path string }{
		{"POST", "/api/preview/clean/start"}, {"GET", "/api/apps"}, {"GET", "/api/status"},
		{"GET", "/api/history"}, {"POST", "/api/analyze"}, {"POST", "/api/terminal"},
	} {
		if resp, _ := a.do(c.method, c.path, nil, reqOpts{}); resp.StatusCode != http.StatusServiceUnavailable {
			t.Errorf("%s %s = %d without an engine", c.method, c.path, resp.StatusCode)
		}
	}
}

func TestCleanPreview(t *testing.T) {
	a := newApp(t, "")
	st := a.preview("clean")
	if st.State != "done" || st.Result == nil || st.Seen != 14 || st.Total != 14 {
		t.Fatalf("status = %+v", st)
	}
	if st.Result.ExitCode != 0 || !strings.Contains(st.Result.Report, "➤ Developer tools") {
		t.Errorf("report missing: %+v", st.Result)
	}
	var p CleanPreview
	parsedInto(t, st, &p)
	if len(p.Sections) != 14 || p.Potential != "15.56GB+" {
		t.Errorf("parsed = %d sections, %q", len(p.Sections), p.Potential)
	}
	// The dry run's list file is read from its fixed place.
	if st.Result.List == nil || st.Result.List.Path != cleanListPath(a.home) || len(st.Result.List.Sections) != 3 {
		t.Fatalf("list = %+v", st.Result.List)
	}
	if !strings.Contains(st.Result.List.Text, "=== Browsers ===") {
		t.Errorf("list text = %q", st.Result.List.Text)
	}
	// The result stays available to a page that reloads.
	var again JobStatus
	a.call("GET", "/api/preview/clean", nil, &again)
	if again.State != "done" || again.Result == nil {
		t.Errorf("second read = %+v", again)
	}
}

func TestCleanListFromAnEarlierRunIsNotShown(t *testing.T) {
	home := fakeHome(t, "")
	p := cleanListPath(home)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("=== Old ===\n/tmp/x  # 1KB\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(p, old, old); err != nil {
		t.Fatal(err)
	}
	if got := readCleanList(home, time.Now()); got != nil {
		t.Errorf("a stale list was returned: %+v", got)
	}
	if got := readCleanList(home, old); got == nil || got.Sections[0].Name != "Old" {
		t.Errorf("a fresh list was not returned: %+v", got)
	}
	// A symlink in its place is not followed.
	target := filepath.Join(home, "secret")
	os.WriteFile(target, []byte("secret\n"), 0o600)
	os.Remove(p)
	if err := os.Symlink(target, p); err != nil {
		t.Fatal(err)
	}
	if got := readCleanList(home, time.Time{}); got != nil {
		t.Errorf("a symlinked list was read: %+v", got)
	}
}

func TestOptimizePreviewCountsTasks(t *testing.T) {
	a := newApp(t, "")
	st := a.preview("optimize")
	if st.State != "done" || st.Seen != 19 || st.Total != 19 {
		t.Fatalf("status = %+v", st)
	}
	var p OptimizePreview
	parsedInto(t, st, &p)
	if len(p.Tasks) != 19 || p.WouldApply != 4 || p.Outcomes["attention"] != 2 {
		t.Errorf("parsed = %+v", p)
	}
	if n := optimizeTaskNames(filepath.Join(t.TempDir(), "none")); n != nil {
		t.Errorf("task names without a catalog = %q", n)
	}
}

func TestPurgeAndInstallerPreviews(t *testing.T) {
	a := newApp(t, "")
	st := a.preview("purge")
	var p PurgePreview
	parsedInto(t, st, &p)
	if st.State != "done" || len(p.Rows) != 7 || p.WouldFree != "5.66GB" {
		t.Errorf("purge = %+v / %+v", st, p)
	}
	st = a.preview("installer")
	var i InstallerPreview
	parsedInto(t, st, &i)
	if st.State != "done" || len(i.Rows) != 5 || st.Result.ExitCode != 0 {
		t.Errorf("installer = %+v / %+v", st, i)
	}
	for _, kind := range []string{"uninstall", "status", "../clean", "CLEAN"} {
		if resp, _ := a.do("POST", "/api/preview/"+kind+"/start", nil, reqOpts{}); resp.StatusCode == 200 {
			t.Errorf("preview kind %q = %d", kind, resp.StatusCode)
		}
	}
}

func TestPreviewEmptyResults(t *testing.T) {
	a := newApp(t, "empty=1\n")
	var c CleanPreview
	parsedInto(t, a.preview("clean"), &c)
	if c.ItemRows != 0 || c.Potential != "" || len(c.Sections) != 1 {
		t.Errorf("empty clean = %+v", c)
	}
	var p PurgePreview
	parsedInto(t, a.preview("purge"), &p)
	if len(p.Rows) != 0 {
		t.Errorf("empty purge = %+v", p)
	}
	var i InstallerPreview
	parsedInto(t, a.preview("installer"), &i)
	if !i.None || len(i.Rows) != 0 {
		t.Errorf("empty installer = %+v", i)
	}
}

func TestPreviewFailure(t *testing.T) {
	a := newApp(t, "fail=clean\n")
	st := a.preview("clean")
	if st.State != "failed" || !strings.Contains(st.Error, "simulated failure") || st.Result != nil {
		t.Errorf("status = %+v", st)
	}
}

func TestPreviewIsSingleAndCancellable(t *testing.T) {
	a := newApp(t, "hang=optimize\n")
	var first, second, st JobStatus
	a.call("POST", "/api/preview/optimize/start", nil, &first)
	if first.State != "running" {
		t.Fatalf("first = %+v", first)
	}
	// Wait until the engine is really running.
	deadline := time.Now().Add(5 * time.Second)
	for {
		a.call("GET", "/api/preview/optimize", nil, &st)
		if st.ElapsedMs > 150 || time.Now().After(deadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	a.call("POST", "/api/preview/optimize/start", nil, &second)
	a.srv.jobs.mu.Lock()
	id := a.srv.jobs.jobs["optimize"].id
	a.srv.jobs.mu.Unlock()
	if second.State != "running" || id != 1 {
		t.Errorf("a second start made a second job (id %d): %+v", id, second)
	}
	a.call("POST", "/api/preview/optimize/cancel", nil, &st)
	deadline = time.Now().Add(8 * time.Second)
	for st.State == "running" && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
		a.call("GET", "/api/preview/optimize", nil, &st)
	}
	if st.State != "cancelled" {
		t.Fatalf("after cancel: %+v", st)
	}
	// Another kind was never blocked by it.
	if other := a.preview("purge"); other.State != "done" {
		t.Errorf("purge = %+v", other)
	}
}

func TestApps(t *testing.T) {
	a := newApp(t, "")
	var out struct {
		Apps []AppInfo `json:"apps"`
	}
	if code := a.call("GET", "/api/apps", nil, &out); code != 200 {
		t.Fatalf("apps = %d", code)
	}
	if len(out.Apps) != 8 {
		t.Fatalf("apps = %+v", out.Apps)
	}
	byName := map[string]AppInfo{}
	for _, app := range out.Apps {
		byName[app.Name] = app
	}
	if x := byName["Xcode"]; x.SizeBytes != 12_410_000_000 || x.BundleID != "com.apple.dt.Xcode" || !x.ByName {
		t.Errorf("Xcode = %+v", x)
	}
	if d := byName["Docker"]; d.UninstallName != "docker" || d.Source != "Homebrew" {
		t.Errorf("Docker = %+v", d)
	}
	if _, ok := byName[`Rock "n" Roll's $(app)`]; !ok {
		t.Errorf("the awkward name was lost: %v", byName)
	}
	// Vole itself is in the engine's list but is not offered, by row or by
	// name.
	if _, ok := byName["Vole"]; ok {
		t.Error("Vole offers to uninstall itself")
	}
	if resp, _ := a.do("POST", "/api/terminal", map[string]string{"action": "uninstall", "path": "/Applications/Vole.app"}, reqOpts{}); resp.StatusCode != 400 {
		t.Errorf("uninstalling Vole by path = %d", resp.StatusCode)
	}
}

func TestAppsFailure(t *testing.T) {
	a := newApp(t, "fail=uninstall\n")
	resp, body := a.do("GET", "/api/apps", nil, reqOpts{})
	if resp.StatusCode != http.StatusBadGateway || !strings.Contains(string(body), "simulated failure") {
		t.Errorf("apps failure = %d %s", resp.StatusCode, body)
	}
}

// The engine ends with 1 and a message when it finds no app, which is no
// failure. An empty list is the same answer.
func TestNoAppsIsAnEmptyList(t *testing.T) {
	a := newApp(t, "empty=1\n")
	var out struct{ Apps []AppInfo }
	if code := a.call("GET", "/api/apps", nil, &out); code != 200 || out.Apps == nil || len(out.Apps) != 0 {
		t.Errorf("no apps = %d %+v", code, out)
	}
}

func TestTerminalHandOff(t *testing.T) {
	a := newApp(t, "")
	entry := a.srv.engine.Entry
	var out map[string]any

	// These show their own list in Terminal and ask there, so they open
	// straight away.
	for _, action := range []string{"purge", "installer", "uninstall"} {
		if code := a.call("POST", "/api/terminal", map[string]string{"action": action}, &out); code != 200 {
			t.Fatalf("%s = %d %v", action, code, out)
		}
		if want := entry + " " + action; out["command"] != want || out["opened"] != true {
			t.Errorf("%s: command %q, want %q", action, out["command"], want)
		}
	}
	if got := len(a.terminal.Commands()); got != 3 {
		t.Fatalf("terminal saw %d commands", got)
	}

	// An app name is refused until the engine's own list contains it.
	body := map[string]string{"action": "uninstall", "path": "/Applications/Slack.app"}
	if code := a.call("POST", "/api/terminal", body, &out); code != 400 {
		t.Errorf("unlisted app = %d", code)
	}
	a.call("GET", "/api/apps", nil, nil)
	if code := a.call("POST", "/api/terminal", body, &out); code != 200 || out["command"] != entry+" uninstall -- /Applications/Slack.app" {
		t.Errorf("listed app = %d %v", code, out)
	}
	hostile := `/Applications/Rock "n" Roll's $(app).app`
	a.call("POST", "/api/terminal", map[string]string{"action": "uninstall", "path": hostile}, &out)
	if want := entry + ` uninstall -- '/Applications/Rock "n" Roll'\''s $(app).app'`; out["command"] != want {
		t.Errorf("hostile name: %q, want %q", out["command"], want)
	}
	before := len(a.terminal.Commands())

	refused := []any{
		map[string]string{"action": "uninstall", "path": "/Applications/Not In The List.app"},
		map[string]string{"action": "uninstall", "path": "Slack"}, // a name may match several apps
		map[string]string{"action": "uninstall", "path": "/Applications/Slack.app\nrm -rf ~"},
		map[string]string{"action": "uninstall", "path": "--permanent"},
		map[string]string{"action": "clean", "path": "/Applications/Slack.app"},
		map[string]any{"action": "purge", "skip_sections": []string{"Browsers"}},
		map[string]string{"action": "remove"},
		map[string]string{"action": "clean --whitelist"},
		map[string]string{"action": ""},
		map[string]any{"action": "clean", "args": []string{"--external", "/"}},
		`{"action": "clean"} trailing`,
		`not json`,
	}
	for _, r := range refused[:len(refused)-2] {
		if resp, body := a.do("POST", "/api/terminal", r, reqOpts{}); resp.StatusCode != 400 {
			t.Errorf("%v = %d %s", r, resp.StatusCode, body)
		}
	}
	if resp, _ := a.do("POST", "/api/terminal", refused[len(refused)-1], reqOpts{}); resp.StatusCode != 400 {
		t.Errorf("junk body = %d", resp.StatusCode)
	}
	if after := len(a.terminal.Commands()); after != before {
		t.Errorf("a refused request reached the terminal: %q", a.terminal.Commands()[before:])
	}

	// When Terminal cannot be opened the page still gets the command.
	a.terminal.fail = os.ErrPermission
	resp, raw := a.do("POST", "/api/terminal", map[string]string{"action": "purge"}, reqOpts{})
	var failed apiError
	json.Unmarshal(raw, &failed)
	if resp.StatusCode != http.StatusBadGateway || failed.Command != entry+" purge" || failed.Error == "" {
		t.Errorf("failure = %d %+v", resp.StatusCode, failed)
	}
	// What osascript said is kept apart from the sentence for the person.
	const refusal = "31:40: execution error: Not authorized to send Apple events to Terminal. (-1743) exit status 1"
	for detail, want := range map[string]string{refusal: "Vole is not allowed to control Terminal", "exit status 1": "the Terminal app did not open"} {
		a.terminal.fail = newTerminalError(detail)
		_, raw = a.do("POST", "/api/terminal", map[string]string{"action": "purge"}, reqOpts{})
		failed = apiError{}
		json.Unmarshal(raw, &failed)
		if failed.Error != want || failed.Detail != detail {
			t.Errorf("failure = %+v", failed)
		}
	}
}

// The engine's clean and optimize start changing the Mac as soon as they run,
// without a question of their own. The server therefore opens them only after
// a preview of that kind has been shown and the request says the person
// confirmed.
func TestCleanAndOptimizeNeedAPreviewAndAConfirmation(t *testing.T) {
	a := newApp(t, "")
	// The run gets the environment its preview had.
	line := func(action string) string {
		s, err := terminalCommand{Entry: a.srv.engine.Entry, Action: action, Prefix: a.srv.engine.ConfirmedRunPrefix(a.srv.getenv)}.build()
		if err != nil || !strings.Contains(s, "HOME="+a.home) {
			t.Fatalf("%s: %q, %v", action, s, err)
		}
		return s
	}
	for _, action := range []string{"clean", "optimize"} {
		post := func(body map[string]any) (int, map[string]any) {
			body["preview"] = a.srv.jobs.Snapshot(action).ID // what is on screen
			var out map[string]any
			code := a.call("POST", "/api/terminal", body, &out)
			return code, out
		}
		// No preview yet: refused, confirmed or not.
		if code, _ := post(map[string]any{"action": action}); code != 400 {
			t.Errorf("%s without confirmation = %d", action, code)
		}
		if code, out := post(map[string]any{"action": action, "confirmed": true}); code != 409 {
			t.Errorf("%s before any scan = %d %v", action, code, out)
		}
		// A preview that failed or was cancelled does not count.
		setFake(t, a.home, "fail="+action+"\n")
		if st := a.preview(action); st.State != "failed" {
			t.Fatalf("%s preview = %+v", action, st)
		}
		if code, _ := post(map[string]any{"action": action, "confirmed": true}); code != 409 {
			t.Errorf("%s after a failed scan = %d", action, code)
		}
		setFake(t, a.home, "")
		if st := a.preview(action); st.State != "done" {
			t.Fatalf("%s preview = %+v", action, st)
		}
		// Shown but not confirmed: refused. "confirmed" must be a real true.
		if code, _ := post(map[string]any{"action": action}); code != 400 {
			t.Errorf("%s unconfirmed = %d", action, code)
		}
		if code, _ := post(map[string]any{"action": action, "confirmed": false}); code != 400 {
			t.Errorf("%s confirmed=false = %d", action, code)
		}
		if resp, _ := a.do("POST", "/api/terminal", `{"action":"`+action+`","confirmed":"yes"}`, reqOpts{}); resp.StatusCode != 400 {
			t.Errorf("%s confirmed=\"yes\" = %d", action, resp.StatusCode)
		}
		if got := a.terminal.Commands(); len(got) != 0 && got[len(got)-1] == line(action) {
			t.Fatalf("%s reached the terminal without confirmation", action)
		}
		// Shown and confirmed: opened.
		code, out := post(map[string]any{"action": action, "confirmed": true})
		if code != 200 || out["command"] != line(action) {
			t.Errorf("%s confirmed = %d %v", action, code, out)
		}
		// The same list cannot be confirmed twice: it no longer describes
		// the Mac.
		if code, out := post(map[string]any{"action": action, "confirmed": true}); code != 409 || !strings.Contains(out["error"].(string), "already used") {
			t.Errorf("%s confirmed a second time = %d %v", action, code, out)
		}
		// A preview that has gone stale must be redone.
		if st := a.preview(action); st.State != "done" {
			t.Fatalf("%s preview = %+v", action, st)
		}
		a.srv.jobs.mu.Lock()
		a.srv.jobs.jobs[action].finished = time.Now().Add(-previewMaxAge - time.Minute)
		a.srv.jobs.mu.Unlock()
		if code, out := post(map[string]any{"action": action, "confirmed": true}); code != 409 || !strings.Contains(out["error"].(string), "old") {
			t.Errorf("%s with a stale preview = %d %v", action, code, out)
		}
		// So does one that is running again.
		setFake(t, a.home, "hang="+action+"\n")
		a.call("POST", "/api/preview/"+action+"/start", nil, nil)
		if code, _ := post(map[string]any{"action": action, "confirmed": true}); code != 409 {
			t.Errorf("%s during a rescan = %d", action, code)
		}
		a.call("POST", "/api/preview/"+action+"/cancel", nil, nil)
		setFake(t, a.home, "")
	}
	want := []string{line("clean"), line("optimize")}
	if got := a.terminal.Commands(); len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Errorf("terminal saw %q, want exactly %q", got, want)
	}
	// Every action that confirms in the app has a preview kind behind it,
	// and every other action is one the engine confirms itself.
	for action, kind := range confirmedActions {
		if _, ok := terminalActions[action]; !ok {
			t.Errorf("confirmed action %q is not a terminal action", action)
		}
		if _, ok := previewKinds[kind]; !ok {
			t.Errorf("confirmed action %q has no preview %q", action, kind)
		}
	}
	for action := range terminalActions {
		_, confirmedInApp := confirmedActions[action]
		editsAList := action == "clean-protect" || action == "optimize-protect" || action == "purge-paths"
		selfConfirming := action == "purge" || action == "installer" || action == "uninstall" || editsAList
		if confirmedInApp == selfConfirming {
			t.Errorf("action %q: decide whether the engine or the app confirms it", action)
		}
	}
}

// waitingTerminal is a Terminal that needs a moment, as the first time macOS
// asks for permission.
type waitingTerminal struct {
	recordingTerminal
	wait time.Duration
}

func (w *waitingTerminal) Run(ctx context.Context, command string) error {
	select {
	case <-time.After(w.wait):
	case <-ctx.Done():
		return ctx.Err()
	}
	return w.recordingTerminal.Run(ctx, command)
}

// Two clicks while Terminal is still opening must not start two cleans.
func TestOnePreviewOpensOneCommand(t *testing.T) {
	a := newApp(t, "")
	term := &waitingTerminal{wait: 300 * time.Millisecond}
	a.srv.terminal = term
	st := a.preview("clean")
	body := map[string]any{"action": "clean", "confirmed": true, "preview": st.ID}
	codes := make(chan int, 8)
	for range 8 {
		go func() {
			resp, _ := a.do("POST", "/api/terminal", body, reqOpts{})
			codes <- resp.StatusCode
		}()
	}
	count := map[int]int{}
	for range 8 {
		count[<-codes]++
	}
	if count[200] != 1 || count[409] != 7 || len(term.Commands()) != 1 {
		t.Errorf("answers = %v, commands = %q", count, term.Commands())
	}

	// If Terminal could not be opened, the same list can be confirmed again.
	st = a.preview("clean")
	body["preview"] = st.ID
	term.fail = os.ErrPermission
	if code := a.call("POST", "/api/terminal", body, nil); code != http.StatusBadGateway {
		t.Errorf("failed hand-off = %d", code)
	}
	term.fail = nil
	if code := a.call("POST", "/api/terminal", body, nil); code != 200 {
		t.Errorf("after a failed hand-off = %d", code)
	}
}

// The confirmation names the list that was on screen. Another tab's newer
// scan is not what the person agreed to.
func TestConfirmationNamesThePreview(t *testing.T) {
	a := newApp(t, "")
	old := a.preview("clean")
	fresh := a.preview("clean")
	if old.ID == 0 || fresh.ID == old.ID {
		t.Fatalf("ids = %d, %d", old.ID, fresh.ID)
	}
	for _, id := range []any{old.ID, 0, nil} {
		body := map[string]any{"action": "clean", "confirmed": true, "preview": id}
		if code := a.call("POST", "/api/terminal", body, nil); code != http.StatusConflict {
			t.Errorf("preview %v = %d", id, code)
		}
	}
	if got := a.terminal.Commands(); len(got) != 0 {
		t.Fatalf("terminal saw %q", got)
	}
	if code := a.call("POST", "/api/terminal", map[string]any{"action": "clean", "confirmed": true, "preview": fresh.ID}, nil); code != 200 {
		t.Errorf("the current preview = %d", code)
	}
}

// The engine reads the person's lists again when the confirmed command runs. A
// list that changed since the scan would make it remove things nobody saw.
func TestConfirmationNeedsTheListsOfThePreview(t *testing.T) {
	a := newApp(t, "")
	dir := filepath.Join(a.home, ".config", "vole")
	os.MkdirAll(dir, 0o700)
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	confirm := func(kind string, id uint64) (int, string) {
		var out apiError
		code := a.call("POST", "/api/terminal", map[string]any{"action": kind, "confirmed": true, "preview": id}, &out)
		return code, out.Error
	}
	for _, c := range []struct{ kind, name, before, after, why string }{
		{"clean", "whitelist", "~/Library/Caches/a\n~/Library/Caches/b\n", "~/Library/Caches/a\n", "keep list changed"},
		{"clean", "whitelist", "# format 1\n/a\n", "# format 2\n/a\n", "keep list changed"},
		{"clean", "purge_paths", "~/Code\n", "~/Code\n~/Work\n", "project folders changed"},
		{"optimize", "whitelist_checks", "task_a\ntask_b\n", "task_a\n", "keep list changed"},
		{"optimize", "whitelist_optimize", "task_a\ntask_b\n", "task_a\n", "keep list changed"},
	} {
		write(c.name, c.before)
		st := a.preview(c.kind)
		if code := a.call("POST", "/api/terminal", map[string]string{"action": c.kind + "-protect"}, nil); code != 200 {
			t.Fatalf("editor = %d", code)
		}
		opened := len(a.terminal.Commands())
		write(c.name, c.after)
		if code, why := confirm(c.kind, st.ID); code != http.StatusConflict || !strings.Contains(why, c.why) {
			t.Errorf("%s with another %s = %d %q", c.kind, c.name, code, why)
		}
		if got := a.terminal.Commands(); len(got) != opened {
			t.Fatalf("terminal saw %q", got[opened:])
		}
		// An editor closed without a change costs nothing.
		write(c.name, c.before)
		if code, why := confirm(c.kind, st.ID); code != 200 {
			t.Errorf("%s with the same %s = %d %q", c.kind, c.name, code, why)
		}
	}

	// A list that appears after the scan counts too, even an empty one: it
	// replaces the defaults. So does one that is gone.
	os.Remove(filepath.Join(dir, "whitelist"))
	st := a.preview("clean")
	write("whitelist", "")
	if code, why := confirm("clean", st.ID); code != http.StatusConflict {
		t.Errorf("clean with a new list = %d %q", code, why)
	}
	st = a.preview("clean")
	os.Remove(filepath.Join(dir, "whitelist"))
	if code, why := confirm("clean", st.ID); code != http.StatusConflict {
		t.Errorf("clean without the list = %d %q", code, why)
	}

	// The first Build output scan saves the folders it found. The person
	// changed nothing, so the reason says where the list came from.
	os.Remove(filepath.Join(dir, "purge_paths"))
	st = a.preview("clean")
	write("purge_paths", "~/Code\n")
	if code, why := confirm("clean", st.ID); code != http.StatusConflict || !strings.Contains(why, "saved for the first time after this scan, which Build output does by itself") {
		t.Errorf("clean after the first Build output scan = %d %q", code, why)
	}

	// The engine's first optimize copies the older list to the new file under
	// its own heading. That is no change.
	os.Remove(filepath.Join(dir, "whitelist_optimize"))
	write("whitelist_checks", "# Mine\ntask_a\n")
	st = a.preview("optimize")
	write("whitelist_optimize", "# Vole Optimization Whitelist\n\ntask_a\n")
	if code, why := confirm("optimize", st.ID); code != 200 {
		t.Errorf("optimize after the copy = %d %q", code, why)
	}
}

// Terminal would lose the end of a very long line, so the command waits in a
// file and only its short path is typed. The case is a developer's Mac: every
// per-user tool folder, a long user name, and nearly every section left out.
func TestLongCommandGoesThroughAFile(t *testing.T) {
	a := newApp(t, "args=1\n")
	for _, dir := range homeToolDirs {
		if err := os.MkdirAll(filepath.Join(a.home, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	base := a.srv.getenv
	a.srv.getenv = func(key string) string {
		switch key {
		case "USER":
			return strings.Repeat("u", 20)
		case "TMPDIR":
			return "/var/folders/zz/" + strings.Repeat("x", 30) + "/T/"
		}
		return base(key)
	}
	st := a.preview("clean")
	var p CleanPreview
	parsedInto(t, st, &p)
	skip := []string{"System"}
	for _, sec := range p.Sections {
		if sec.Name != "Browsers" && sec.Name != "Large files" && sec.Name != "Project artifacts" {
			skip = append(skip, sec.Name)
		}
	}
	body := map[string]any{"action": "clean", "confirmed": true, "preview": st.ID, "skip_sections": skip}

	// No place for the file: the command is shown, the preview stays unused.
	dir := filepath.Dir(stateFilePath(a.home))
	if err := os.MkdirAll(filepath.Dir(dir), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var failed apiError
	if code := a.call("POST", "/api/terminal", body, &failed); code != http.StatusBadGateway || !strings.Contains(failed.Error, "too long") || !strings.HasSuffix(failed.Command, " --skip-section \"Time Machine\"; }'") {
		t.Errorf("without a folder = %d %+v", code, failed)
	}
	if got := a.terminal.Commands(); len(got) != 0 {
		t.Errorf("terminal saw %q", got)
	}
	os.Remove(dir)

	// Terminal does not open: the file goes, so nothing can run it later.
	files := func() []string { found, _ := filepath.Glob(filepath.Join(dir, "run-*.sh")); return found }
	a.terminal.fail = os.ErrPermission
	if code := a.call("POST", "/api/terminal", body, &failed); code != http.StatusBadGateway || len(files()) != 0 {
		t.Errorf("Terminal refused = %d, left %q", code, files())
	}
	a.terminal.fail = nil

	stale := filepath.Join(dir, "run-old.sh")
	if err := os.WriteFile(stale, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(stale, time.Time{}, time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if code := a.call("POST", "/api/terminal", body, &out); code != 200 {
		t.Fatalf("long command = %d %v", code, out)
	}
	command, _ := out["command"].(string)
	commands := a.terminal.Commands()
	line := commands[len(commands)-1]
	if len(command) <= maxTypedLine || len(line) > 200 {
		t.Errorf("%d bytes became %d: %q", len(command), len(line), line)
	}
	if left := files(); len(left) != 1 || left[0] == stale {
		t.Fatalf("files = %q", left)
	}
	if info, err := os.Stat(files()[0]); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, %v", info.Mode(), err)
	}

	// The stand-in engine gets every word (and refuses to run it), once.
	args := filepath.Join(a.home, ".vole-fake-args")
	os.Remove(args)
	_ = exec.Command("sh", "-c", line).Run()
	want := "clean --skip-section " + strings.Join(skip, " --skip-section ") + "\n"
	if got, _ := os.ReadFile(args); string(got) != want {
		t.Errorf("engine saw %q, want %q", got, want)
	}
	if err := exec.Command("sh", "-c", line).Run(); err == nil || len(files()) != 0 {
		t.Errorf("the command could be repeated: %v, %q", err, files())
	}
}

// Terminal must not empty a Trash the list did not show: files may have been
// put there since, or macOS hid it from Vole.
func TestCleanKeepsATrashThePreviewDidNotList(t *testing.T) {
	a := newApp(t, "")
	run := func() string {
		st := a.preview("clean")
		var out map[string]any
		// The page has no say in this.
		if code := a.call("POST", "/api/terminal", map[string]any{"action": "clean", "confirmed": true, "preview": st.ID}, &out); code != 200 {
			t.Fatalf("clean = %d %v", code, out)
		}
		command, _ := out["command"].(string)
		return command
	}
	if got := run(); strings.Contains(got, "--keep-trash") {
		t.Errorf("listed Trash: %q", got)
	}
	setFake(t, a.home, "empty=1\n")
	if got := run(); !strings.HasSuffix(got, "/vole clean --keep-trash; }'") {
		t.Errorf("empty Trash: %q", got)
	}
	hidden := &PreviewResult{Parsed: parseCleanReport("➤ User essentials\n  ◎ Trash · skipped, grant Full Disk Access to your terminal\n")}
	if listsTrash(hidden) {
		t.Error("a Trash that could not be read counts as listed")
	}
}

func TestCleanLeavesOutSections(t *testing.T) {
	a := newApp(t, "")
	st := a.preview("clean")
	post := func(skip ...string) (int, map[string]any) {
		var out map[string]any
		code := a.call("POST", "/api/terminal", map[string]any{"action": "clean", "confirmed": true, "preview": st.ID, "skip_sections": skip}, &out)
		return code, out
	}
	for _, bad := range []string{"", "Nope", "developer tools", "Browsers\nrm -rf ~", "--external"} {
		if code, out := post("Browsers", bad); code != 400 {
			t.Errorf("section %q = %d %v", bad, code, out)
		}
	}
	// The refusals did not use the preview up.
	code, out := post("System", "Browsers", "Developer tools")
	command, _ := out["command"].(string)
	if code != 200 || !strings.HasSuffix(command, `/vole clean --skip-section System --skip-section Browsers --skip-section "Developer tools"; }'`) {
		t.Errorf("skip = %d %v", code, out)
	}
}

// Safari drops a request after 60 s without a byte.
func TestSlowAnswersStayAlive(t *testing.T) {
	a := newApp(t, "delay=0.3\n")
	a.srv.beat = 40 * time.Millisecond
	resp, raw := a.do("POST", "/api/analyze", map[string]string{}, reqOpts{})
	var res analyzeResult
	if err := json.Unmarshal(raw, &res); err != nil || resp.StatusCode != 200 || raw[0] != ' ' || !res.Overview {
		t.Errorf("slow analyze = %d, %v, starts with %q", resp.StatusCode, err, raw[:10])
	}

	// The history does not wait for the app list, and may be slow as well.
	a.srv.appsRun.Lock()
	a.srv.historyRun.Lock()
	time.AfterFunc(200*time.Millisecond, a.srv.historyRun.Unlock)
	resp, raw = a.do("GET", "/api/history", nil, reqOpts{})
	a.srv.appsRun.Unlock()
	var hist map[string]any
	if err := json.Unmarshal(raw, &hist); err != nil || resp.StatusCode != 200 || raw[0] != ' ' || hist["sessions"] == nil {
		t.Errorf("slow history = %d, %v, %.60q", resp.StatusCode, err, raw)
	}

	// An error that comes late travels in the body.
	a.srv.terminal = &waitingTerminal{wait: 200 * time.Millisecond, recordingTerminal: recordingTerminal{fail: os.ErrPermission}}
	resp, raw = a.do("POST", "/api/terminal", map[string]string{"action": "purge"}, reqOpts{})
	var failed apiError
	if err := json.Unmarshal(raw, &failed); err != nil || resp.StatusCode != 200 || failed.Status != http.StatusBadGateway || failed.Error == "" || failed.Command == "" {
		t.Errorf("late failure = %d %s", resp.StatusCode, raw)
	}
}

// A browser that stops waiting must not take the permission prompt away.
func TestTerminalOutlivesTheRequest(t *testing.T) {
	a := newApp(t, "")
	term := &waitingTerminal{wait: 300 * time.Millisecond}
	a.srv.terminal = term
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "POST", a.base+"/api/terminal", strings.NewReader(`{"action":"purge"}`))
	req.AddCookie(&http.Cookie{Name: a.srv.cookieName(), Value: a.srv.session})
	req.Header.Set("X-Vole", a.srv.pageToken)
	req.Header.Set("Content-Type", "application/json")
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
		t.Fatal("the request was answered before it was given up")
	}
	for end := time.Now().Add(3 * time.Second); len(term.Commands()) == 0; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the hand-off died with the request")
		}
	}
}

func TestListEditorsOpenWithoutAPreview(t *testing.T) {
	a := newApp(t, "")
	for action, want := range map[string]string{
		"clean-protect": " clean --whitelist", "optimize-protect": " optimize --whitelist", "purge-paths": " purge --paths",
	} {
		var out map[string]any
		if code := a.call("POST", "/api/terminal", map[string]string{"action": action}, &out); code != 200 || out["command"] != a.srv.engine.Entry+want {
			t.Errorf("%s = %d %v", action, code, out)
		}
	}
}

func TestPurgePaths(t *testing.T) {
	a := newApp(t, "")
	var out struct {
		Paths      []string `json:"paths"`
		Configured bool     `json:"configured"`
		Searches   bool     `json:"searches"`
	}
	a.call("GET", "/api/purge-paths", nil, &out)
	if out.Paths == nil || len(out.Paths) != 0 || out.Configured || !out.Searches {
		t.Errorf("without a file = %+v", out)
	}
	p := filepath.Join(a.home, ".config", "vole", "purge_paths")
	os.MkdirAll(filepath.Dir(p), 0o700)
	os.WriteFile(p, []byte("# Vole Purge Paths\n\n~/Code\n  $HOME/My Work \n/srv/x\n~other/y"), 0o600)
	a.call("GET", "/api/purge-paths", nil, &out)
	if want := []string{a.home + "/Code", a.home + "/My Work", "/srv/x", "~other/y"}; !slices.Equal(out.Paths, want) || !out.Configured || out.Searches {
		t.Errorf("paths = %+v, want %q", out, want)
	}
	// A file without folders: the engine looks in its usual ones.
	os.WriteFile(p, []byte("# Vole Purge Paths\n"), 0o600)
	a.call("GET", "/api/purge-paths", nil, &out)
	if len(out.Paths) != 0 || out.Configured || out.Searches {
		t.Errorf("only comments = %+v", out)
	}
	// The engine reads a line to its end: "~/Work #2" is never ~/Work.
	os.MkdirAll(filepath.Join(a.home, "Work"), 0o700)
	os.WriteFile(p, []byte("~/Work #2\n/srv/c#\n"), 0o600)
	a.call("GET", "/api/purge-paths", nil, &out)
	if want := []string{a.home + "/Work #2", "/srv/c#"}; !slices.Equal(out.Paths, want) {
		t.Errorf("paths = %q, want %q", out.Paths, want)
	}
}

func TestAnalyze(t *testing.T) {
	a := newApp(t, "")
	var over analyzeResult
	if code := a.call("POST", "/api/analyze", map[string]string{}, &over); code != 200 {
		t.Fatalf("overview = %d", code)
	}
	if !over.Overview || len(over.Entries) != 9 || over.TotalSize != 304_700_000_000 || over.Entries[0].Name != "Home" {
		t.Errorf("overview = %+v", over)
	}

	// A real folder, with a name that needs care.
	dir := filepath.Join(a.home, "My Projects", "-odd name")
	if err := os.MkdirAll(filepath.Join(dir, "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, "big.bin"), make([]byte, 300_000), 0o644)
	var res analyzeResult
	if code := a.call("POST", "/api/analyze", map[string]string{"path": dir + "/../-odd name/"}, &res); code != 200 {
		t.Fatalf("folder = %d", code)
	}
	if res.Overview || res.Path != dir || len(res.Entries) != 2 || len(res.LargeFiles) != 1 || res.LargeFiles[0].Name != "big.bin" {
		t.Errorf("folder = %+v", res)
	}

	bad := []string{"relative/path", "~/Documents", filepath.Join(a.home, "does-not-exist"),
		filepath.Join(dir, "big.bin"), "/tmp/\x00x", "/tmp\n/x", "--json", strings.Repeat("/a", 3000)}
	for _, p := range bad {
		resp, body := a.do("POST", "/api/analyze", map[string]string{"path": p}, reqOpts{})
		if resp.StatusCode != 400 {
			t.Errorf("path %q = %d %s", p, resp.StatusCode, body)
		}
	}
	if resp, _ := a.do("POST", "/api/analyze", `{"path": "/", "flags": ["--x"]}`, reqOpts{}); resp.StatusCode != 400 {
		t.Errorf("unknown field = %d", resp.StatusCode)
	}
}

func TestAnalyzeArguments(t *testing.T) {
	a := newApp(t, "args=1\n")
	a.call("POST", "/api/analyze", map[string]any{"path": a.home, "fresh": true}, nil)
	a.call("POST", "/api/analyze", map[string]any{"path": a.home}, nil)
	a.call("POST", "/api/analyze", map[string]any{}, nil)
	log, _ := os.ReadFile(filepath.Join(a.home, ".vole-fake-args"))
	want := "analyze --json --limit=2000 --fresh -- " + a.home + "\n" +
		"analyze --json --limit=2000 -- " + a.home + "\n" +
		"analyze --json --limit=2000 --row-timeout=5m\n"
	if string(log) != want {
		t.Errorf("engine runs:\n%swant:\n%s", log, want)
	}
}

// Folders stay on the page after others were measured, so their items must
// stay known; only the oldest folders may be forgotten.
func TestKnownPathsForgetTheOldestFolder(t *testing.T) {
	var k knownPaths
	items := func(folder string, n int) map[string]bool {
		m := map[string]bool{folder: true}
		for i := range n - 1 {
			m[folder+"/"+strconv.Itoa(i)] = true
		}
		return m
	}
	k.add("/a", items("/a", 10))
	k.add("/b", items("/b", maxKnownPaths-10))
	if !k.has("/a/3") || !k.has("/b/3") {
		t.Fatal("a folder within the limit was forgotten")
	}
	k.add("/a", items("/a", 10)) // measured again: now /b is the oldest
	k.add("/c", items("/c", 5))
	if k.has("/b/3") || !k.has("/a/3") || !k.has("/c/3") || k.count != 15 {
		t.Errorf("kept %d paths of %q", k.count, k.order)
	}
	k.add("/huge", items("/huge", maxKnownPaths+1))
	if !k.has("/huge/3") || k.has("/a/3") {
		t.Error("the newest folder must always be kept")
	}
}

func TestAnalyzeFailure(t *testing.T) {
	a := newApp(t, "fail=analyze\n")
	resp, body := a.do("POST", "/api/analyze", map[string]string{}, reqOpts{})
	if resp.StatusCode != http.StatusBadGateway || !strings.Contains(string(body), "simulated failure") {
		t.Errorf("analyze failure = %d %s", resp.StatusCode, body)
	}
}

func TestRevealOnlyWhatTheEngineListed(t *testing.T) {
	a := newApp(t, "")
	dir := filepath.Join(a.home, "Docs")
	os.MkdirAll(dir, 0o755)
	file := filepath.Join(dir, "a.txt")
	os.WriteFile(file, []byte("x"), 0o644)
	outside := filepath.Join(a.home, "outside.txt")
	os.WriteFile(outside, []byte("x"), 0o644)

	if resp, _ := a.do("POST", "/api/reveal", map[string]string{"path": file}, reqOpts{}); resp.StatusCode != 400 {
		t.Errorf("reveal before analyze = %d", resp.StatusCode)
	}
	a.call("POST", "/api/analyze", map[string]string{"path": dir}, nil)
	var out map[string]any
	if code := a.call("POST", "/api/reveal", map[string]string{"path": file}, &out); code != 200 || out["opened"] != true {
		t.Errorf("reveal = %d %v", code, out)
	}
	if code := a.call("POST", "/api/reveal", map[string]string{"path": dir}, nil); code != 200 {
		t.Errorf("reveal folder = %d", code)
	}
	for _, p := range []string{outside, "/etc/passwd", "", "-R", file + "/../a.txt"} {
		if resp, _ := a.do("POST", "/api/reveal", map[string]string{"path": p}, reqOpts{}); resp.StatusCode != 400 {
			t.Errorf("reveal %q = %d", p, resp.StatusCode)
		}
	}
	os.Remove(file)
	if resp, _ := a.do("POST", "/api/reveal", map[string]string{"path": file}, reqOpts{}); resp.StatusCode != 404 {
		t.Errorf("reveal of a vanished file = %d", resp.StatusCode)
	}
	if got := a.opener.Revealed(); len(got) != 2 || got[0] != file || got[1] != dir {
		t.Errorf("revealed = %q", got)
	}
}

func TestStatus(t *testing.T) {
	a := newApp(t, "")
	var snap map[string]any
	if code := a.call("GET", "/api/status", nil, &snap); code != 200 {
		t.Fatalf("status = %d", code)
	}
	for _, key := range []string{"collected_at", "host", "hardware", "health_score", "health_score_msg", "cpu", "gpu", "memory",
		"disks", "trash_size", "disk_io", "network", "network_history", "proxy", "batteries", "thermal", "sensors",
		"bluetooth", "top_processes", "process_watch", "process_alerts"} {
		if _, ok := snap[key]; !ok {
			t.Errorf("snapshot lacks %q", key)
		}
	}
	if snap["health_score"] != float64(86) {
		t.Errorf("health_score = %v", snap["health_score"])
	}
	// A second request within a second reuses the snapshot.
	resp1, body1 := a.do("GET", "/api/status", nil, reqOpts{})
	resp2, body2 := a.do("GET", "/api/status", nil, reqOpts{})
	if resp1.StatusCode != 200 || resp2.StatusCode != 200 || string(body1) != string(body2) {
		t.Errorf("status was collected twice within a second")
	}
}

// One reading from a new process has no disk rate and one network sample, so
// the page reads a running watch, and all tabs share it.
func TestStatusReadsOneRunningWatch(t *testing.T) {
	a := newApp(t, "args=1\n")
	type reading struct {
		DiskIO struct {
			ReadRate float64 `json:"read_rate"`
		} `json:"disk_io"`
		History struct {
			RX []float64 `json:"rx_history"`
		} `json:"network_history"`
		Processes string `json:"process_collected_at"`
	}
	for range 3 {
		var r reading
		if code := a.call("GET", "/api/status", nil, &r); code != 200 || r.DiskIO.ReadRate == 0 || len(r.History.RX) < 2 || r.Processes == "" {
			t.Fatalf("status = %d %+v", code, r)
		}
	}
	log, _ := os.ReadFile(filepath.Join(a.home, ".vole-fake-args"))
	if n := strings.Count(string(log), "status --watch --interval 2s\n"); n != 1 || strings.Contains(string(log), "--json") {
		t.Errorf("engine runs:\n%s", log)
	}
	// It ends when nobody has asked for a while, and starts again on demand.
	a.srv.status.mu.Lock()
	a.srv.status.asked = time.Now().Add(-statusIdle - time.Second)
	a.srv.status.mu.Unlock()
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		a.srv.status.mu.Lock()
		running := a.srv.status.running
		a.srv.status.mu.Unlock()
		if !running {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the watch goes on although nobody asks")
		}
	}
	if code := a.call("GET", "/api/status", nil, nil); code != 200 {
		t.Errorf("status after a pause = %d", code)
	}
}

// useScript replaces the engine with a shell script.
func (a *app) useScript(body string) {
	a.t.Helper()
	dir := a.t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "vole"), []byte("#!/bin/bash\nVERSION=\"2.0.0\"\n"+body), 0o755); err != nil {
		a.t.Fatal(err)
	}
	a.srv.engine = newEngine(dir, nil)
}

// On a busy Mac the first full reading takes long. Stopping the watch
// meanwhile would start all its slow probes again, and never get there.
func TestStatusWaitsForASlowFirstReading(t *testing.T) {
	a := newApp(t, "")
	a.srv.status.idle = 100 * time.Millisecond
	a.useScript(`echo start >> "$HOME/starts"
echo '{"health_score": 1}'
sleep 2.5
while echo '{"health_score": 2, "process_collected_at": "x"}'; do sleep 0.2; done
`)
	var snap map[string]any
	if code := a.call("GET", "/api/status", nil, &snap); code != 200 || snap["health_score"] != 2.0 {
		t.Errorf("status = %d %v", code, snap)
	}
	if starts, _ := os.ReadFile(filepath.Join(a.home, "starts")); string(starts) != "start\n" {
		t.Errorf("the watch was started again:\n%s", starts)
	}
}

// When the process list cannot be read, everything else still can.
func TestStatusWithoutProcesses(t *testing.T) {
	a := newApp(t, "")
	a.useScript(`echo '{"health_score": 1}'
sleep 0.3
while echo '{"health_score": 2}'; do sleep 0.2; done
`)
	var snap map[string]any
	if code := a.call("GET", "/api/status", nil, &snap); code != 200 || snap["health_score"] != 2.0 {
		t.Errorf("status = %d %v", code, snap)
	}
}

func TestStatusFailure(t *testing.T) {
	a := newApp(t, "fail=status\n")
	resp, body := a.do("GET", "/api/status", nil, reqOpts{})
	if resp.StatusCode != http.StatusBadGateway || !strings.Contains(string(body), "simulated failure") {
		t.Errorf("status failure = %d %s", resp.StatusCode, body)
	}
}

func TestHistory(t *testing.T) {
	a := newApp(t, "")
	var hist struct {
		Limit    int `json:"limit"`
		Sessions []struct {
			Command string         `json:"command"`
			Actions map[string]int `json:"actions"`
		} `json:"sessions"`
		Deletions []struct {
			Path   string `json:"path"`
			SizeKB *int   `json:"size_kb"`
		} `json:"deletions"`
		Logs map[string]string `json:"logs"`
	}
	if code := a.call("GET", "/api/history", nil, &hist); code != 200 {
		t.Fatalf("history = %d", code)
	}
	if len(hist.Sessions) != 4 || hist.Sessions[0].Command != "clean" || hist.Sessions[0].Actions["removed"] != 38 {
		t.Errorf("sessions = %+v", hist.Sessions)
	}
	if len(hist.Deletions) != 3 || hist.Deletions[2].SizeKB != nil {
		t.Errorf("deletions = %+v", hist.Deletions)
	}
	if !strings.HasSuffix(hist.Logs["operations"], "/Library/Logs/vole/operations.log") {
		t.Errorf("logs = %v", hist.Logs)
	}
}

func TestJSONObjectGuard(t *testing.T) {
	for in, want := range map[string]bool{
		`{"a": 1}`:                 true,
		"  {\"a\": 1}\n":           true,
		`[1, 2]`:                   false,
		`{"a": 1} {"b": 2}`:        false,
		`Bundled binary not found`: false,
		``:                         false,
		`{"a": `:                   false,
	} {
		if _, ok := jsonObject([]byte(in)); ok != want {
			t.Errorf("jsonObject(%q) = %v", in, ok)
		}
	}
}

// ---------------------------------------------------------------- lifecycle

func TestQuitEndpointStopsTheServer(t *testing.T) {
	a := newApp(t, "")
	select {
	case <-a.srv.Done():
		t.Fatal("stopped before quit")
	default:
	}
	if code := a.call("POST", "/api/quit", nil, nil); code != 200 {
		t.Fatalf("quit = %d", code)
	}
	select {
	case <-a.srv.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("quit did not stop the server")
	}
	a.srv.Quit() // twice is fine
}

func TestHeartbeat(t *testing.T) {
	a := newApp(t, "")
	if a.srv.presence.seen {
		t.Fatal("a page was seen before any request")
	}
	if code := a.call("POST", "/api/heartbeat", nil, nil); code != 200 {
		t.Fatalf("heartbeat = %d", code)
	}
	a.srv.presence.mu.Lock()
	seen := a.srv.presence.seen
	a.srv.presence.mu.Unlock()
	if !seen {
		t.Error("the heartbeat was not recorded")
	}
}
