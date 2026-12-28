package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func makeEngineDir(t *testing.T, dir string, withLib bool) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "vole"), []byte("#!/bin/sh\nVERSION=\"9.9.9\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if withLib {
		if err := os.MkdirAll(filepath.Join(dir, "lib", "core"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFindEngine(t *testing.T) {
	root := t.TempDir()
	root, _ = filepath.EvalSymlinks(root)

	flagDir := filepath.Join(root, "flag")
	envDir := filepath.Join(root, "env")
	makeEngineDir(t, flagDir, false)
	makeEngineDir(t, envDir, false)

	// The app bundle layout.
	bundle := filepath.Join(root, "Vole.app", "Contents")
	makeEngineDir(t, filepath.Join(bundle, "Resources", "engine"), true)
	os.MkdirAll(filepath.Join(bundle, "MacOS"), 0o755)
	bundleExe := filepath.Join(bundle, "MacOS", "Vole")

	// A development build inside a checkout.
	checkout := filepath.Join(root, "checkout")
	makeEngineDir(t, checkout, true)
	os.MkdirAll(filepath.Join(checkout, "cmd", "voleapp"), 0o755)
	devExe := filepath.Join(checkout, "cmd", "voleapp", "voleapp")

	// A stray file called "vole" without lib/core must not be picked up by
	// the walk upwards.
	stray := filepath.Join(root, "stray")
	makeEngineDir(t, stray, false)
	strayExe := filepath.Join(stray, "bin", "voleapp")
	os.MkdirAll(filepath.Dir(strayExe), 0o755)

	cases := []struct {
		name, flag, env, exe, want string
	}{
		{"flag wins", flagDir, envDir, bundleExe, flagDir},
		{"flag is cleaned", flagDir + "/../flag/", "", "", flagDir},
		{"env next", "", envDir, bundleExe, envDir},
		{"bundle", "", "", bundleExe, filepath.Join(bundle, "Resources", "engine")},
		{"checkout, walking up", "", "", devExe, checkout},
	}
	for _, c := range cases {
		got, err := findEngine(c.flag, c.env, c.exe)
		if err != nil || got != c.want {
			t.Errorf("%s: findEngine = %q, %v; want %q", c.name, got, err, c.want)
		}
	}

	failing := []struct{ name, flag, env, exe string }{
		{"flag without engine", filepath.Join(root, "nothing"), envDir, bundleExe}, // no silent fallback
		{"env without engine", "", filepath.Join(root, "nothing"), bundleExe},
		{"stray vole file", "", "", strayExe},
		{"nothing known", "", "", ""},
	}
	for _, c := range failing {
		if got, err := findEngine(c.flag, c.env, c.exe); err == nil {
			t.Errorf("%s: findEngine = %q, want an error", c.name, got)
		}
	}

	// Not executable, or a directory called "vole".
	notExec := filepath.Join(root, "notexec")
	makeEngineDir(t, notExec, false)
	os.Chmod(filepath.Join(notExec, "vole"), 0o644)
	if _, err := findEngine(notExec, "", ""); err == nil {
		t.Error("an entry script that is not executable was accepted")
	}
	dirEntry := filepath.Join(root, "direntry")
	os.MkdirAll(filepath.Join(dirEntry, "vole"), 0o755)
	if _, err := findEngine(dirEntry, "", ""); err == nil {
		t.Error("a folder named vole was accepted")
	}
}

func TestEngineVersion(t *testing.T) {
	e := testEngine(t)
	if e.Version() != "2.0.0" || e.Codename() != "Birch" || e.Base() != "Mole CLI 1.77.0" {
		t.Errorf("fake engine = %q %q %q", e.Version(), e.Codename(), e.Base())
	}
	dir := t.TempDir()
	for content, want := range map[string]string{
		"#!/bin/bash\nVERSION=\"2.0.1\"\n":        "2.0.1",
		"#!/bin/bash\n# VERSION=\"1\"\necho hi\n": "unknown",
		"VERSION=\"$(rm -rf /)\"\n":               "unknown",
		"VERSION=\"1.0\"; rm -rf /\n":             "unknown",
		"VERSION=\"1.2.3-beta+4\"\n":              "1.2.3-beta+4",
		"":                                        "unknown",
	} {
		os.WriteFile(filepath.Join(dir, "vole"), []byte(content), 0o755)
		if got := newEngine(dir, nil).Version(); got != want {
			t.Errorf("version of %q = %q, want %q", content, got, want)
		}
	}
	if got := newEngine("", errors.New("missing")).Version(); got != "unknown" {
		t.Errorf("version without an engine = %q", got)
	}
}

func TestEngineEnvIsExplicit(t *testing.T) {
	e := &Engine{}
	e.pathOnce.Do(func() { e.path = "/usr/bin:/opt/tools/bin" }) // this machine's own does not matter here
	env := e.engineEnv(func(k string) string {
		return map[string]string{
			"HOME": "/Users/me", "USER": "me", "LANG": "de_DE.UTF-8", "TMPDIR": "/var/folders/x/T/",
			"SECRET_TOKEN": "s3cret", "BASH_ENV": "/tmp/evil.sh", "ENV": "/tmp/evil.sh", "PATH": "/tmp/evil:/usr/bin",
			"MOLE_TEST_MODE": "1", "MOLE_TEST_NO_AUTH": "1", "MOLE_DELETE_MODE": "permanent", "MO_DEBUG": "1",
			"GOMODCACHE": "/tmp/mod", "XDG_CACHE_HOME": "/tmp/cache",
			"VOLE_TEST_MODE": "1", "DYLD_INSERT_LIBRARIES": "/tmp/x.dylib", "IFS": "x",
		}[k]
	})
	want := []string{
		"NO_COLOR=1", "TERM=dumb",
		"PATH=/usr/bin:/opt/tools/bin",
		"HOME=/Users/me", "USER=me", "LOGNAME=me", "LANG=de_DE.UTF-8", "TMPDIR=/var/folders/x/T/",
		"MOLE_OPTIMIZE_SHOW_OUTCOME=1",
	}
	appOnly := want[len(want)-1:]
	if _, err := os.Stat(systemPerl); err == nil {
		appOnly = append(appOnly, "MO_TIMEOUT_INITIALIZED=1", "MO_TIMEOUT_BIN=", "MO_TIMEOUT_PERL_BIN="+systemPerl)
		want = append(want, appOnly[1:]...)
	}
	if !slices.Equal(env, want) {
		t.Errorf("env = %q\nwant %q", env, want)
	}
	// The engine's test seams must be unreachable from the app.
	for _, kv := range env {
		if slices.Contains(appOnly, kv) {
			continue
		}
		if strings.HasPrefix(kv, "MOLE_") || strings.HasPrefix(kv, "MO_") || strings.HasPrefix(kv, "VOLE_") {
			t.Errorf("the engine environment carries %q", kv)
		}
	}
	// Defaults when the launcher gave almost nothing (as Finder does).
	bare := (&Engine{}).engineEnv(func(k string) string {
		if k == "HOME" {
			return "/Users/me"
		}
		if k == "LOGNAME" {
			return "me"
		}
		return ""
	})
	if !slices.Contains(bare, "LANG=en_US.UTF-8") || !slices.Contains(bare, "USER=me") {
		t.Errorf("bare env = %q", bare)
	}
}

func TestToolPath(t *testing.T) {
	root := t.TempDir()
	etc, home := filepath.Join(root, "etc"), filepath.Join(root, "home")
	goBin, odd := filepath.Join(root, "go", "bin"), filepath.Join(root, "it's here")
	for _, d := range []string{filepath.Join(etc, "paths.d"), filepath.Join(home, ".cargo/bin"), goBin, odd} {
		os.MkdirAll(d, 0o755)
	}
	os.WriteFile(filepath.Join(etc, "paths"), []byte("/usr/local/bin\n/usr/bin\n"+root+"/missing\nrelative/bin\n"), 0o644)
	os.WriteFile(filepath.Join(etc, "paths.d", "go"), []byte(goBin), 0o644) // no newline, as an installer may leave it
	os.WriteFile(filepath.Join(etc, "paths.d", "odd"), []byte(odd+"\n"+goBin+":/tmp\n"), 0o644)

	want := strings.Join([]string{enginePath, goBin, odd, filepath.Join(home, ".cargo/bin")}, ":")
	if got := toolPath(etc, home); got != want {
		t.Errorf("toolPath = %q\nwant       %q", got, want)
	}
	if got := toolPath(filepath.Join(root, "none"), ""); got != enginePath {
		t.Errorf("without any file = %q", got)
	}
}

// What the person confirmed is what the preview listed, so the Terminal run
// must see the same tools and settings as the preview did, whatever the login
// shell has.
func TestConfirmedRunSeesThePreviewsEnvironment(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "vole"), []byte("#!/bin/sh\n/usr/bin/env\n"), 0o755)
	home := filepath.Join(dir, "it's home")
	os.MkdirAll(filepath.Join(home, "go", "bin"), 0o755)
	e := newEngine(dir, nil)
	getenv := testGetenv(home)
	res, err := e.Run(t.Context(), RunOptions{Getenv: getenv}, "clean")
	if err != nil {
		t.Fatal(err)
	}
	line, err := terminalCommand{Entry: e.Entry, Action: "clean", Prefix: e.ConfirmedRunPrefix(getenv)}.build()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("/bin/sh", "-c", line)
	cmd.Env = []string{"PATH=/tmp/other:/usr/bin:/bin", "GOMODCACHE=/tmp/mod", "MOLE_DELETE_MODE=permanent", "HOME=/tmp/other"}
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	// Only these may differ: they shape the output, not what is found.
	cosmetic := []string{"NO_COLOR", "TERM", "MOLE_OPTIMIZE_SHOW_OUTCOME", "MO_TIMEOUT_INITIALIZED", "MO_TIMEOUT_BIN", "MO_TIMEOUT_PERL_BIN",
		"_", "PWD", "OLDPWD", "SHLVL"} // the last four are the test shell's own
	vars := func(text string) []string {
		var keep []string
		for line := range strings.SplitSeq(strings.TrimSpace(text), "\n") {
			if name, _, _ := strings.Cut(line, "="); !slices.Contains(cosmetic, name) {
				keep = append(keep, line)
			}
		}
		slices.Sort(keep)
		return keep
	}
	preview, run := vars(string(res.Stdout)), vars(string(out))
	if !slices.Equal(preview, run) {
		t.Errorf("preview %q\nrun     %q", preview, run)
	}
	if !slices.Contains(run, "HOME="+home) || !strings.Contains(line, "/go/bin") {
		t.Errorf("run = %q, line = %q", run, line)
	}
}

func TestEngineRunKeepsAReportWhenAHelperHoldsThePipe(t *testing.T) {
	for _, exit := range []int{0, 3} {
		t.Run(strconv.Itoa(exit), func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			marker := filepath.Join(dir, "helper-alive")
			script := fmt.Sprintf("#!/bin/bash\necho report\n(while :; do touch '%s'; sleep 0.05; done) &\nexit %d\n", marker, exit)
			os.WriteFile(filepath.Join(dir, "vole"), []byte(script), 0o755)
			res, err := newEngine(dir, nil).Run(t.Context(), RunOptions{Getenv: testGetenv(dir)}, "x")
			if err != nil || string(res.Stdout) != "report\n" || res.ExitCode != exit {
				t.Errorf("res = %+v, err = %v", res, err)
			}
			// The helper must be gone: the marker stops being refreshed.
			time.Sleep(200 * time.Millisecond)
			os.Remove(marker)
			time.Sleep(300 * time.Millisecond)
			if _, err := os.Stat(marker); err == nil {
				t.Error("a helper process outlived the engine")
			}
		})
	}
}

// A helper that let go of the pipe is the engine's own business when the run
// ended well: uninstall --list refreshes its cache that way.
func TestEngineRunLeavesADetachedHelperAlone(t *testing.T) {
	dir := t.TempDir()
	marker := filepath.Join(dir, "refreshed")
	script := "#!/bin/bash\n(sleep 0.3; touch '" + marker + "') > /dev/null 2>&1 < /dev/null &\nexit 0\n"
	os.WriteFile(filepath.Join(dir, "vole"), []byte(script), 0o755)
	if _, err := newEngine(dir, nil).Run(t.Context(), RunOptions{Getenv: testGetenv(dir)}, "x"); err != nil {
		t.Fatal(err)
	}
	for range 50 {
		if _, err := os.Stat(marker); err == nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Error("the detached helper was stopped")
}

func TestEngineRunUsesTheCleanEnvironment(t *testing.T) {
	dir := t.TempDir()
	script := "#!/bin/bash\nenv | sort\n[ -t 0 ] && echo STDIN_IS_A_TTY\nread -r -t 1 line && echo \"READ:$line\"\necho \"ARGS:$*\"\nexit 3\n"
	os.WriteFile(filepath.Join(dir, "vole"), []byte(script), 0o755)
	t.Setenv("VOLE_TEST_LEAK", "leaked")
	t.Setenv("MOLE_TEST_MODE", "1")
	t.Setenv("MOLE_TEST_NO_AUTH", "1")
	res, err := newEngine(dir, nil).Run(context.Background(), RunOptions{Getenv: testGetenv("/home/t")}, "a b", "--", "$(x)")
	if err != nil {
		t.Fatal(err)
	}
	out := string(res.Stdout)
	if res.ExitCode != 3 {
		t.Errorf("exit code = %d", res.ExitCode)
	}
	for _, want := range []string{"NO_COLOR=1\n", "TERM=dumb\n", "HOME=/home/t\n", "USER=tester\n", "LANG=C.UTF-8\n", "ARGS:a b -- $(x)\n"} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
	for _, bad := range []string{"VOLE_TEST_LEAK", "MOLE_TEST", "STDIN_IS_A_TTY", "READ:"} {
		if strings.Contains(out, bad) {
			t.Errorf("output contains %q:\n%s", bad, out)
		}
	}
}

func TestEngineRunTimeoutStopsTheWholeGroup(t *testing.T) {
	dir := t.TempDir()
	marker := filepath.Join(dir, "child-alive")
	// The script starts a helper that keeps touching a file, then waits.
	script := "#!/bin/bash\n(while :; do touch '" + marker + "'; sleep 0.05; done) &\necho started\nwait\n"
	os.WriteFile(filepath.Join(dir, "vole"), []byte(script), 0o755)
	start := time.Now()
	res, err := newEngine(dir, nil).Run(context.Background(), RunOptions{Timeout: 300 * time.Millisecond, Getenv: testGetenv(dir)}, "x")
	if !errors.Is(err, ErrEngineTimeout) {
		t.Fatalf("err = %v, want a timeout", err)
	}
	if time.Since(start) > 6*time.Second {
		t.Errorf("stopping took %v", time.Since(start))
	}
	if !strings.Contains(string(res.Stdout), "started") {
		t.Errorf("stdout = %q", res.Stdout)
	}
	// The helper must be gone: the marker stops being refreshed.
	time.Sleep(200 * time.Millisecond)
	os.Remove(marker)
	time.Sleep(300 * time.Millisecond)
	if _, err := os.Stat(marker); err == nil {
		t.Error("a helper process outlived the engine")
	}
}

func TestEngineRunCancel(t *testing.T) {
	a := newApp(t, "hang=status\n")
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(200 * time.Millisecond); cancel() }()
	_, err := a.srv.engine.Run(ctx, RunOptions{Getenv: a.srv.getenv}, "status", "--json")
	if !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v, want cancelled", err)
	}
}

// A coreutils timeout, when installed, would put the step it guards in a
// process group of its own; cancelling must reach that step all the same.
func TestEngineCancelReachesATimedStep(t *testing.T) {
	if _, err := os.Stat(systemPerl); err != nil {
		t.Skip("no " + systemPerl)
	}
	lib, err := filepath.Abs("../../lib/core/timeout.sh")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	marker := filepath.Join(dir, "child-alive")
	step := "while :; do touch '" + marker + "'; sleep 0.05; done"
	script := "#!/bin/bash\nsource '" + lib + "'\ntrap 'exit 143' TERM\nrun_with_timeout 30 bash -c \"" + step + "\"\n"
	os.WriteFile(filepath.Join(dir, "vole"), []byte(script), 0o755)
	ctx, cancel := context.WithCancel(t.Context())
	var asked time.Time
	go func() {
		for i := 0; i < 100; i++ {
			if _, err := os.Stat(marker); err == nil {
				break
			}
			time.Sleep(50 * time.Millisecond)
		}
		asked = time.Now()
		cancel()
	}()
	_, err = newEngine(dir, nil).Run(ctx, RunOptions{Getenv: testGetenv(dir)}, "x")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want cancelled", err)
	}
	if took := time.Since(asked); took > 3*time.Second {
		t.Errorf("cancelling took %v", took)
	}
	time.Sleep(200 * time.Millisecond)
	os.Remove(marker)
	time.Sleep(300 * time.Millisecond)
	if _, err := os.Stat(marker); err == nil {
		t.Error("the timed step outlived the engine")
	}
}

func TestEngineRunCapsOutput(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "vole"), []byte("#!/bin/bash\nhead -c 300000 /dev/zero | tr '\\0' 'x'\necho; echo end\n"), 0o755)
	var lines int
	res, err := newEngine(dir, nil).Run(context.Background(), RunOptions{MaxOut: 1000, Getenv: testGetenv(dir), OnLine: func(string) { lines++ }}, "x")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Stdout) != 1000 || !res.Truncated {
		t.Errorf("kept %d bytes, truncated %v", len(res.Stdout), res.Truncated)
	}
	if lines == 0 {
		t.Error("no lines were reported")
	}
}

func TestEngineRunWithoutEngine(t *testing.T) {
	e := newEngine("", errors.New("the Vole engine was not found"))
	if _, err := e.Run(context.Background(), RunOptions{}, "status"); err == nil {
		t.Error("Run without an engine must fail")
	}
	if e.Has("bin/installer.sh") {
		t.Error("Has must be false without an engine")
	}
}
