package main

import (
	"context"
	"encoding/hex"
	"errors"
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

func TestStateFileRoundTrip(t *testing.T) {
	home := t.TempDir()
	path := stateFilePath(home)
	if want := filepath.Join(home, ".cache", "vole", "app.json"); path != want {
		t.Fatalf("state path = %q", path)
	}
	st := instanceState{PID: 42, Port: 50123, Secret: randomHex(32), Started: "2026-12-20T10:00:00Z"}
	if err := writeState(path, st); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("state file mode = %v, want 0600", info.Mode().Perm())
	}
	if dir, _ := os.Stat(filepath.Dir(path)); dir.Mode().Perm() != 0o700 {
		t.Errorf("state folder mode = %v, want 0700", dir.Mode().Perm())
	}
	got, err := readState(path)
	if err != nil || *got != st {
		t.Fatalf("readState = %+v, %v", got, err)
	}
	// No temporary file is left behind.
	entries, _ := os.ReadDir(filepath.Dir(path))
	if len(entries) != 1 {
		t.Errorf("folder holds %d entries", len(entries))
	}
	// Only the owner's own file is removed.
	removeStateIfOurs(path, randomHex(32))
	if _, err := os.Stat(path); err != nil {
		t.Error("another instance's state file was removed")
	}
	removeStateIfOurs(path, st.Secret)
	if _, err := os.Stat(path); err == nil {
		t.Error("our state file was not removed")
	}
}

func TestReadStateRejectsWhatItCannotTrust(t *testing.T) {
	dir := t.TempDir()
	good := `{"pid":1,"port":50123,"secret":"` + strings.Repeat("ab", 32) + `","started":"x"}`
	write := func(name, content string, mode os.FileMode) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(content), mode); err != nil {
			t.Fatal(err)
		}
		os.Chmod(p, mode)
		return p
	}
	if _, err := readState(write("good.json", good, 0o600)); err != nil {
		t.Fatalf("a good file was refused: %v", err)
	}
	bad := map[string]string{
		"group readable": write("g.json", good, 0o640),
		"world readable": write("w.json", good, 0o644),
		"not json":       write("n.json", "port=1", 0o600),
		"empty":          write("e.json", "", 0o600),
		"low port":       write("lp.json", strings.Replace(good, "50123", "80", 1), 0o600),
		"huge port":      write("hp.json", strings.Replace(good, "50123", "70000", 1), 0o600),
		"short secret":   write("ss.json", strings.Replace(good, strings.Repeat("ab", 32), "abcd", 1), 0o600),
		"non-hex secret": write("nh.json", strings.Replace(good, strings.Repeat("ab", 32), strings.Repeat("zz", 32), 1), 0o600),
		"unknown field":  write("uf.json", strings.Replace(good, `"pid":1`, `"pid":1,"url":"http://evil"`, 1), 0o600),
		"too large":      write("big.json", good+strings.Repeat(" ", 5000), 0o600),
		"missing":        filepath.Join(dir, "missing.json"),
	}
	link := filepath.Join(dir, "link.json")
	os.Symlink(filepath.Join(dir, "good.json"), link)
	bad["symlink"] = link
	sub := filepath.Join(dir, "dir.json")
	os.Mkdir(sub, 0o700)
	bad["directory"] = sub
	for name, p := range bad {
		if st, err := readState(p); err == nil {
			t.Errorf("%s: accepted %+v", name, st)
		}
	}
}

func TestSecondLaunchReusesTheRunningServer(t *testing.T) {
	a := newApp(t, "")
	st := &instanceState{PID: os.Getpid(), Port: a.srv.port, Secret: hex.EncodeToString(a.srv.instanceSecret)}

	link, err := requestLaunchURL(context.Background(), st, "")
	if err != nil {
		t.Fatal(err)
	}
	prefix := a.base + "/?k="
	if !strings.HasPrefix(link, prefix) {
		t.Fatalf("link = %q", link)
	}
	token := strings.TrimPrefix(link, prefix)
	if token == a.srv.session || strings.Contains(link, st.Secret) {
		t.Fatal("the link carries a long-lived secret")
	}
	// The link works once in a browser.
	resp, _ := a.do("GET", "/?k="+token, nil, reqOpts{noCookie: true, noHeader: true})
	if resp.StatusCode != http.StatusSeeOther || len(resp.Cookies()) != 1 {
		t.Errorf("fresh link = %d", resp.StatusCode)
	}
	// A second launch gets a different link.
	link2, err := requestLaunchURL(context.Background(), st, "")
	if err != nil || link2 == link {
		t.Errorf("second link = %q, %v", link2, err)
	}
	// A page is on its way, so the server does not stop meanwhile.
	a.srv.presence.mu.Lock()
	expected := a.srv.presence.expected
	a.srv.presence.mu.Unlock()
	if expected.IsZero() {
		t.Error("a second launch did not keep the server alive")
	}

	// With the wrong secret the server refuses and mints nothing.
	wrong := &instanceState{Port: a.srv.port, Secret: randomHex(32)}
	if got, err := requestLaunchURL(context.Background(), wrong, ""); err == nil {
		t.Errorf("wrong secret got %q", got)
	}
}

// Opening another version, or a copy in another folder, must not end on the old
// server: its page would drive an engine it does not know, or one that is gone.
func TestSecondLaunchOfAnotherBuildStartsItsOwnServer(t *testing.T) {
	state := func(a *app) *instanceState {
		return &instanceState{Port: a.srv.port, Secret: hex.EncodeToString(a.srv.instanceSecret)}
	}
	quits := func(a *app) bool {
		select {
		case <-a.srv.Done():
			return true
		case <-time.After(300 * time.Millisecond):
			return false
		}
	}

	a := newApp(t, "")
	if link, err := requestLaunchURL(context.Background(), state(a), "new"); !errors.Is(err, errOtherBuild) {
		t.Fatalf("another build got %q, %v", link, err)
	}
	if !quits(a) {
		t.Error("the old server did not make room")
	}
	// While it winds down it hands out nothing and starts nothing.
	if link, err := requestLaunchURL(context.Background(), state(a), ""); err == nil {
		t.Errorf("a quitting server gave out %q", link)
	}
	if resp, _ := a.do("POST", "/api/preview/clean/start", nil, reqOpts{}); resp.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("a quitting server started a scan: %d", resp.StatusCode)
	}

	// A running scan is not thrown away; that server ends with its page.
	a = newApp(t, "hang=clean\n")
	a.call("POST", "/api/preview/clean/start", nil, nil)
	if _, err := requestLaunchURL(context.Background(), state(a), "new"); !errors.Is(err, errOtherBuild) {
		t.Errorf("another build during a scan: %v", err)
	}
	if quits(a) {
		t.Error("the old server stopped in the middle of a scan")
	}

	// An older Vole sends no build. Its request is refused, not answered.
	nonce := randomHex(16)
	a.srv.build = "new"
	old := map[string]string{"nonce": nonce, "mac": instanceMAC(a.srv.instanceSecret, "launch", nonce)}
	if resp, _ := a.do("POST", "/instance/launch", old, reqOpts{noCookie: true, noHeader: true}); resp.StatusCode != http.StatusConflict {
		t.Errorf("a request without a build = %d", resp.StatusCode)
	}
}

// Dragging Vole.app to Applications while it runs takes the engine away.
func TestMovedEngine(t *testing.T) {
	a := newApp(t, "")
	dir := t.TempDir()
	install := func(version string) {
		t.Helper()
		entry := filepath.Join(dir, entryName)
		tmp := entry + ".new"
		text := "#!/bin/bash\nVERSION=\"" + version + "\"\nVERSION_NAME=\"Birch\"\nENGINE_BASE=\"Mole CLI 1.77.0\"\n"
		if err := os.WriteFile(tmp, []byte(text), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(tmp, entry); err != nil {
			t.Fatal(err)
		}
	}
	install("2.0.0")
	a.srv.engine = newEngine(dir, nil)
	about := func() map[string]any {
		var v map[string]any
		a.call("GET", "/api/about", nil, &v)
		return v
	}
	if v := about(); v["engine_ok"] != true || v["version"] != "2.0.0" || v["codename"] != "Birch" || v["engine_base"] != "Mole CLI 1.77.0" {
		t.Fatalf("about = %v", v)
	}
	check := func(what string) {
		t.Helper()
		v := about()
		msg, _ := v["engine_error"].(string)
		if v["engine_ok"] != false || !strings.Contains(msg, "moved or updated") || v["version"] != "2.0.0" {
			t.Errorf("%s: about = %v", what, v)
		}
		if resp, _ := a.do("GET", "/api/apps", nil, reqOpts{}); resp.StatusCode != http.StatusServiceUnavailable {
			t.Errorf("%s: apps = %d", what, resp.StatusCode)
		}
	}
	install("3.0.0")
	check("updated in place")
	os.Remove(filepath.Join(dir, entryName))
	check("moved away")
	st := &instanceState{Port: a.srv.port, Secret: hex.EncodeToString(a.srv.instanceSecret)}
	if _, err := requestLaunchURL(context.Background(), st, ""); !errors.Is(err, errOtherBuild) {
		t.Errorf("a server without its engine answered %v", err)
	}
}

func TestInstanceLaunchRefusesReplayAndJunk(t *testing.T) {
	a := newApp(t, "")
	nonce := randomHex(16)
	good := map[string]string{"nonce": nonce, "mac": instanceMAC(a.srv.instanceSecret, "launch", nonce)}
	if resp, _ := a.do("POST", "/instance/launch", good, reqOpts{noCookie: true, noHeader: true}); resp.StatusCode != 200 {
		t.Fatalf("valid request = %d", resp.StatusCode)
	}
	if resp, _ := a.do("POST", "/instance/launch", good, reqOpts{noCookie: true, noHeader: true}); resp.StatusCode != 403 {
		t.Errorf("replayed request = %d", resp.StatusCode)
	}
	n2 := randomHex(16)
	cases := []any{
		map[string]string{"nonce": n2, "mac": instanceMAC(a.srv.instanceSecret, "proof", n2)}, // the wrong purpose
		map[string]string{"nonce": n2, "mac": ""},
		map[string]string{"nonce": "short", "mac": "x"},
		map[string]string{},
		"junk",
	}
	for _, c := range cases {
		resp, _ := a.do("POST", "/instance/launch", c, reqOpts{noCookie: true, noHeader: true})
		if resp.StatusCode != 403 && resp.StatusCode != 400 {
			t.Errorf("%v = %d", c, resp.StatusCode)
		}
	}
	if resp, _ := a.do("GET", "/instance/launch", nil, reqOpts{}); resp.StatusCode == 200 {
		t.Errorf("GET /instance/launch = %d", resp.StatusCode)
	}
	if resp, _ := a.do("POST", "/instance/launch", good, reqOpts{host: "evil.example"}); resp.StatusCode != 403 {
		t.Errorf("bad host = %d", resp.StatusCode)
	}
}

func TestStaleStateIsIgnored(t *testing.T) {
	// Nothing listens on the port any more.
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	if got, err := requestLaunchURL(context.Background(), &instanceState{Port: port, Secret: randomHex(32)}, ""); err == nil {
		t.Errorf("a dead port gave %q", got)
	}

	// Another program now owns the port and answers 200 to everything. It
	// must not be taken for Vole, and it must not learn the secret.
	secret := randomHex(32)
	var seen []string
	impostor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		buf := make([]byte, 4096)
		n, _ := r.Body.Read(buf)
		seen = append(seen, string(buf[:n]), r.URL.String(), r.Header.Get("Cookie"))
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"proof":"` + strings.Repeat("0", 64) + `","token":"` + strings.Repeat("1", 64) + `"}`))
	}))
	defer impostor.Close()
	_, portText, _ := net.SplitHostPort(strings.TrimPrefix(impostor.URL, "http://"))
	iport, _ := strconv.Atoi(portText)
	if got, err := requestLaunchURL(context.Background(), &instanceState{Port: iport, Secret: secret}, ""); err == nil {
		t.Errorf("an impostor was trusted: %q", got)
	}
	if strings.Contains(strings.Join(seen, "\n"), secret) {
		t.Error("the secret was sent to the impostor")
	}

	// A server that never answers does not hang the launch.
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { time.Sleep(4 * time.Second) }))
	defer slow.Close()
	_, portText, _ = net.SplitHostPort(strings.TrimPrefix(slow.URL, "http://"))
	sport, _ := strconv.Atoi(portText)
	start := time.Now()
	if _, err := requestLaunchURL(context.Background(), &instanceState{Port: sport, Secret: secret}, ""); err == nil {
		t.Error("a silent server was trusted")
	}
	if time.Since(start) > 3500*time.Millisecond {
		t.Errorf("the probe waited %v", time.Since(start))
	}
}

func TestListenIsLoopbackOnly(t *testing.T) {
	ln, port, err := listen()
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	addr := ln.Addr().(*net.TCPAddr)
	if !addr.IP.IsLoopback() || addr.IP.String() != "127.0.0.1" || port != addr.Port || port == 0 {
		t.Errorf("listening on %v", addr)
	}
	ln2, port2, err := listen()
	if err != nil {
		t.Fatal(err)
	}
	defer ln2.Close()
	if port2 == port {
		t.Error("two listeners share a port")
	}
}
