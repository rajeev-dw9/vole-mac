package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

// TestMain lets the test binary be the app, so the tests can start it as a
// process of its own.
func TestMain(m *testing.M) {
	if os.Getenv("VOLE_TEST_BE_THE_APP") == "1" {
		os.Exit(run(os.Args[1:]))
	}
	os.Exit(m.Run())
}

// runApp starts the app with a throwaway HOME and returns what it prints.
func runApp(t *testing.T, home string, args ...string) (stdout, stderr string, code int) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, append([]string{"--engine", "testdata/engine", "--open=false"}, args...)...)
	cmd.Env = []string{"VOLE_TEST_BE_THE_APP=1", "HOME=" + home, "PATH=/usr/bin:/bin"}
	var out, errOut bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errOut
	err = cmd.Run()
	if _, exited := err.(*exec.ExitError); err != nil && !exited {
		t.Fatal(err)
	}
	return out.String(), errOut.String(), cmd.ProcessState.ExitCode()
}

func statePID(t *testing.T, home string) int {
	t.Helper()
	st, err := readState(stateFilePath(home))
	if err != nil {
		t.Fatalf("no server is registered: %v", err)
	}
	return st.PID
}

// stopServer ends the server these tests left in the background.
func stopServer(t *testing.T, home string) {
	st, err := readState(stateFilePath(home))
	if err != nil {
		return
	}
	_ = syscall.Kill(st.PID, syscall.SIGTERM)
	waitForExit(stateFilePath(home), st.Secret, 5*time.Second)
}

// Finder never runs the program of an app that is already running, so the one
// in the bundle must return and leave the server behind.
func TestLauncherLeavesTheServerRunning(t *testing.T) {
	home := fakeHome(t, "")
	t.Cleanup(func() { stopServer(t, home) })

	out, errOut, code := runApp(t, home, "--launcher")
	link := strings.TrimSpace(out)
	if code != 0 || !launchLinkRe.MatchString(link) {
		t.Fatalf("launcher = %d, %q\n%s", code, out, errOut)
	}
	pid := statePID(t, home)
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	open := func(link string) *http.Response {
		t.Helper()
		resp, err := client.Get(link)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp
	}
	resp := open(link)
	if resp.StatusCode != http.StatusSeeOther {
		t.Fatalf("the page answered %d", resp.StatusCode)
	}

	// The second double-click finds the same server.
	out, _, code = runApp(t, home, "--launcher")
	if second := strings.TrimSpace(out); code != 0 || second == link || open(second).StatusCode != http.StatusSeeOther {
		t.Errorf("second launch = %d %q", code, out)
	}
	if again := statePID(t, home); again != pid {
		t.Errorf("a second server was started: %d, %d", pid, again)
	}

	// The server really runs the engine, and logs without giving links away.
	_, token, _ := strings.Cut(resp.Header.Get("Location"), "#t=")
	base, _, _ := strings.Cut(link, "/?")
	req, _ := http.NewRequest("GET", base+"/api/apps", nil)
	for _, c := range resp.Cookies() {
		req.AddCookie(c)
	}
	req.Header.Set("X-Vole", token)
	answer, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(answer.Body)
	answer.Body.Close()
	if answer.StatusCode != 200 || !json.Valid(body) {
		t.Errorf("apps = %d %s", answer.StatusCode, body)
	}
	log, err := os.ReadFile(logPath(home, "linux"))
	if err != nil || !strings.Contains(string(log), "engine: ") {
		t.Errorf("log = %q, %v", log, err)
	}
	if strings.Contains(string(log), "?k=") || strings.Contains(string(log), token) {
		t.Errorf("the log holds a secret:\n%s", log)
	}
}

func TestServerWithoutAPageReportsIt(t *testing.T) {
	home := fakeHome(t, "")
	start := time.Now()
	_, errOut, code := runApp(t, home, "--startup=300ms")
	if code != 1 || !strings.Contains(errOut, "no page ever opened") || time.Since(start) > 5*time.Second {
		t.Errorf("exit %d after %v\n%s", code, time.Since(start), errOut)
	}
	if _, err := os.Stat(stateFilePath(home)); err == nil {
		t.Error("the state file was left behind")
	}
}

func TestLauncherReportsAServerThatDies(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	// answerLauncher closes the descriptor it is given, so it gets its own.
	fd, err := syscall.Dup(int(w.Fd()))
	if err != nil {
		t.Fatal(err)
	}
	w.Close()
	answerLauncher(fd, launcherFailed+"two\nlines")
	if line, _ := bufio.NewReader(r).ReadString('\n'); line != "! two lines\n" {
		t.Errorf("answer = %q", line)
	}
	r.Close()

	// A program that ends without an answer.
	if link, err := startServer("/bin/true", nil, nil); err == nil || !strings.Contains(err.Error(), "log") {
		t.Errorf("startServer = %q, %v", link, err)
	}
	if _, err := startServer(filepath.Join(t.TempDir(), "none"), nil, nil); err == nil {
		t.Error("a missing program was started")
	}
}

// The browser tests press the buttons that open Terminal and Finder. On a Mac
// they must open neither, nor the page in the person's own browser.
func TestRecordOpensNothing(t *testing.T) {
	for _, goos := range []string{"darwin", "linux"} {
		opener, terminal, platform := outside(goos, true)
		if _, ok := opener.(*recordingOpener); !ok {
			t.Errorf("%s: opener is %T", goos, opener)
		}
		if _, ok := terminal.(*recordingTerminal); !ok {
			t.Errorf("%s: terminal is %T", goos, terminal)
		}
		if platform == "darwin" {
			t.Errorf("%s: the page would say that Terminal has opened", goos)
		}
	}
	opener, terminal, platform := outside("darwin", false)
	if opener != (macOpener{}) || terminal != (macTerminal{}) || platform != "darwin" {
		t.Errorf("without --record: %T, %T, %s", opener, terminal, platform)
	}
}

// --record also wins over --open.
func TestRecordOpensNoBrowser(t *testing.T) {
	bin, home := t.TempDir(), fakeHome(t, "")
	opened := filepath.Join(home, "opened")
	script := "#!/bin/sh\necho opened > '" + opened + "'\n"
	if err := os.WriteFile(filepath.Join(bin, "xdg-open"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"--record", "--open"}, {"--open"}} {
		if len(args) == 1 && runtime.GOOS == "darwin" {
			continue // this one is for real
		}
		cmd := exec.Command(exe, append(args, "--engine", "testdata/engine", "--startup=300ms")...)
		cmd.Env = []string{"VOLE_TEST_BE_THE_APP=1", "HOME=" + home, "PATH=" + bin + ":/usr/bin:/bin"}
		out, _ := cmd.Output()
		if !strings.HasPrefix(string(out), "http://127.0.0.1:") {
			t.Errorf("%v printed %q", args, out)
		}
		_, err := os.Stat(opened)
		if got, want := err == nil, len(args) == 1; got != want {
			t.Errorf("%v: browser opened = %v", args, got)
		}
	}
}

func TestInBundle(t *testing.T) {
	for exe, want := range map[string]bool{
		"/Applications/Vole.app/Contents/MacOS/Vole": true,
		"/Users/me/src/vole-mac/voleapp":             false,
		"":                                           false,
	} {
		if inBundle(exe) != want {
			t.Errorf("inBundle(%q) = %v", exe, !want)
		}
	}
}

func TestLogFile(t *testing.T) {
	home := t.TempDir()
	if got := logPath(home, "darwin"); got != filepath.Join(home, "Library", "Logs", "vole", "app.log") {
		t.Errorf("log path = %q", got)
	}
	p := logPath(home, "darwin")
	write := func(text string) {
		t.Helper()
		f := openLog(p)
		if f == nil {
			t.Fatal("no log")
		}
		f.WriteString(text)
		f.Close()
	}
	write("one\n")
	write("two\n")
	if data, _ := os.ReadFile(p); string(data) != "one\ntwo\n" {
		t.Errorf("log = %q", data)
	}
	if info, _ := os.Stat(p); info.Mode().Perm() != 0o600 {
		t.Errorf("log mode = %v", info.Mode().Perm())
	}
	write(strings.Repeat("x", logLimit))
	write("fresh\n")
	if data, _ := os.ReadFile(p); string(data) != "fresh\n" {
		t.Errorf("a large log was not started over: %d bytes", len(data))
	}
	// Never through a link.
	target := filepath.Join(home, "precious")
	os.WriteFile(target, []byte("precious"), 0o600)
	os.Remove(p)
	os.Symlink(target, p)
	if f := openLog(p); f != nil {
		f.Close()
		t.Error("the log was opened through a link")
	}
}
