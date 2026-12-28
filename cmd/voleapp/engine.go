package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// entryName is the engine's entry script inside its folder.
const entryName = "vole"

// enginePath is the start of the PATH every engine process gets. The app is
// usually started from Finder, where PATH is minimal and Homebrew is missing.
const enginePath = "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"

// homeToolDirs are the usual places of tools installed for one user. The
// engine cleans a tool's caches only when it finds the tool.
var homeToolDirs = []string{
	"go/bin", ".cargo/bin", ".local/bin", ".volta/bin", ".bun/bin", ".deno/bin",
	".orbstack/bin", ".docker/bin", "Library/pnpm", ".asdf/shims", ".local/share/mise/shims",
}

// toolPath widens enginePath with what a login shell would add: the folders
// in /etc/paths and /etc/paths.d (what path_helper reads; Go's installer puts
// itself there) and the usual per-user ones. The person's shell is not
// started for this: its start-up files can do anything, and take long.
func toolPath(etc, home string) string {
	dirs := strings.Split(enginePath, ":")
	add := func(dir string) {
		if !filepath.IsAbs(dir) || strings.Contains(dir, ":") || slices.Contains(dirs, dir) {
			return
		}
		// It must also survive the Terminal command line.
		if _, err := shellQuote(dir); err != nil {
			return
		}
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			dirs = append(dirs, dir)
		}
	}
	files := []string{filepath.Join(etc, "paths")}
	if extra, err := filepath.Glob(filepath.Join(etc, "paths.d", "*")); err == nil {
		files = append(files, extra...) // Glob sorts
	}
	for _, f := range files {
		if info, err := os.Stat(f); err != nil || !info.Mode().IsRegular() || info.Size() > 64<<10 {
			continue
		}
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for line := range strings.SplitSeq(string(data), "\n") {
			add(strings.TrimSpace(line))
		}
	}
	if filepath.IsAbs(home) {
		for _, rel := range homeToolDirs {
			add(filepath.Join(home, rel))
		}
	}
	return strings.Join(dirs, ":")
}

// Engine runs the Vole engine (the Bash and Go command-line program). It only
// ever starts the entry script with an argument vector; nothing goes through
// a shell.
type Engine struct {
	Dir   string // folder holding the entry script; empty when not found
	Entry string // absolute path of the entry script
	Err   error  // why the engine is unavailable

	pathOnce sync.Once
	path     string
}

// toolPath returns the PATH for every engine run, worked out once: a tool
// installed between a preview and its Terminal run must not widen the run.
func (e *Engine) toolPath(home string) string {
	e.pathOnce.Do(func() { e.path = toolPath("/etc", home) })
	return e.path
}

// findEngine picks the engine folder: the flag, then VOLE_ENGINE_DIR, then
// places relative to the executable (the app bundle layout first, then any
// parent folder that looks like an engine checkout).
func findEngine(flagDir, envDir, exePath string) (string, error) {
	if flagDir != "" {
		return checkEngineDir(flagDir, false)
	}
	if envDir != "" {
		return checkEngineDir(envDir, false)
	}
	if exePath == "" {
		return "", errors.New("the Vole engine was not found: the app's own location is unknown")
	}
	if resolved, err := filepath.EvalSymlinks(exePath); err == nil {
		exePath = resolved
	}
	exeDir := filepath.Dir(exePath)
	// Vole.app/Contents/MacOS/Vole -> Vole.app/Contents/Resources/engine
	if dir, err := checkEngineDir(filepath.Join(exeDir, "..", "Resources", "engine"), false); err == nil {
		return dir, nil
	}
	// A development build somewhere inside the checkout. Walking up could
	// meet an unrelated file called "vole", so this branch also requires the
	// engine's library folder.
	dir := exeDir
	for range 8 {
		if found, err := checkEngineDir(dir, true); err == nil {
			return found, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return "", fmt.Errorf("the Vole engine was not found near %s; start with --engine DIR or set VOLE_ENGINE_DIR", exeDir)
}

// checkEngineDir accepts a folder that holds an executable regular file
// named "vole". With strict set it must also hold lib/core.
func checkEngineDir(dir string, strict bool) (string, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	abs = filepath.Clean(abs)
	entry := filepath.Join(abs, entryName)
	info, err := os.Stat(entry)
	if err != nil {
		return "", fmt.Errorf("no engine in %s: %w", abs, err)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("no engine in %s: %s is not a regular file", abs, entryName)
	}
	if info.Mode().Perm()&0o111 == 0 {
		return "", fmt.Errorf("no engine in %s: %s is not executable", abs, entryName)
	}
	if strict {
		lib, err := os.Stat(filepath.Join(abs, "lib", "core"))
		if err != nil || !lib.IsDir() {
			return "", fmt.Errorf("no engine in %s: lib/core is missing", abs)
		}
	}
	return abs, nil
}

func newEngine(dir string, err error) *Engine {
	if err != nil {
		return &Engine{Err: err}
	}
	return &Engine{Dir: dir, Entry: filepath.Join(dir, entryName)}
}

// Has reports whether a file exists inside the engine folder. rel is a
// fixed name chosen by the app, never request data.
func (e *Engine) Has(rel string) bool {
	if e.Dir == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(e.Dir, filepath.FromSlash(rel)))
	return err == nil && info.Mode().IsRegular()
}

var entryLineRe = regexp.MustCompile(`^(VERSION|VERSION_NAME|ENGINE_BASE)="([0-9A-Za-z][0-9A-Za-z .+_-]{0,60})"\s*$`)

// entryValue reads a NAME="value" line of the entry script. Reading the file
// avoids starting a process for a label; "" when it is not there.
func (e *Engine) entryValue(name string) string {
	if e.Entry == "" {
		return ""
	}
	f, err := os.Open(e.Entry)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(io.LimitReader(f, 1<<20))
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		if m := entryLineRe.FindStringSubmatch(sc.Text()); m != nil && m[1] == name {
			return m[2]
		}
	}
	return ""
}

// Version is the engine's version number, "unknown" when it does not say.
func (e *Engine) Version() string {
	if v := e.entryValue("VERSION"); v != "" && !strings.Contains(v, " ") {
		return v
	}
	return "unknown"
}

// Codename is the release's name ("Birch"), "" when there is none.
func (e *Engine) Codename() string { return e.entryValue("VERSION_NAME") }

// Base names the upstream release the engine is based on, "" when unknown.
func (e *Engine) Base() string { return e.entryValue("ENGINE_BASE") }

// systemPerl is the perl every Mac has.
const systemPerl = "/usr/bin/perl"

// engineEnv is the complete environment of an engine process the app starts:
// runEnv plus settings that only shape the output and the stopping of a run.
func (e *Engine) engineEnv(getenv func(string) string) []string {
	env := append([]string{"NO_COLOR=1", "TERM=dumb"}, e.runEnv(getenv)...)
	// optimize then ends each task with an "outcome: ..." row.
	env = append(env, "MOLE_OPTIMIZE_SHOW_OUTCOME=1")
	// lib/core/timeout.sh prefers a coreutils timeout, which moves the command
	// to a process group of its own, out of reach when the app stops a run.
	// Its perl helper stays reachable, so choose that one.
	if _, err := os.Stat(systemPerl); err == nil {
		env = append(env, "MO_TIMEOUT_INITIALIZED=1", "MO_TIMEOUT_BIN=", "MO_TIMEOUT_PERL_BIN="+systemPerl)
	}
	return env
}

// ConfirmedRunPrefix returns the words to put in front of a command whose
// preview the person confirmed (clean, optimize). They give the engine in
// Terminal the environment the preview had. In the login shell's own one,
// another PATH or a variable such as GOMODCACHE would make it clean things
// the list never showed.
func (e *Engine) ConfirmedRunPrefix(getenv func(string) string) []string {
	return append([]string{"/usr/bin/env", "-i", "TERM=xterm-256color"}, // what Terminal.app sets
		e.runEnv(getenv)...)
}

// runEnv is what decides which files and tools a run sees. Nothing is
// inherited except the few values named here.
func (e *Engine) runEnv(getenv func(string) string) []string {
	home := getenv("HOME")
	if home == "" {
		if h, err := os.UserHomeDir(); err == nil {
			home = h
		}
	}
	env := []string{"PATH=" + e.toolPath(home), "HOME=" + home}
	user := getenv("USER")
	if user == "" {
		user = getenv("LOGNAME")
	}
	env = append(env, "USER="+user, "LOGNAME="+user)
	lang := getenv("LANG")
	if lang == "" {
		lang = "en_US.UTF-8"
	}
	env = append(env, "LANG="+lang)
	// macOS gives every user a private temp folder; the engine's scratch
	// files belong there, not in /tmp.
	if tmp := getenv("TMPDIR"); tmp != "" {
		env = append(env, "TMPDIR="+tmp)
	}
	return env
}

// RunResult is what one engine run produced.
type RunResult struct {
	Stdout    []byte
	Stderr    []byte
	ExitCode  int
	Truncated bool // stdout hit the size limit
	Duration  time.Duration
}

// ErrEngineTimeout marks a run that was stopped for taking too long.
var ErrEngineTimeout = errors.New("the engine took too long and was stopped")

// RunOptions bound one engine run.
type RunOptions struct {
	Timeout time.Duration
	MaxOut  int                 // stdout bytes kept; 0 means 8 MB
	OnLine  func(line string)   // called for each stdout line as it arrives
	MaxLine int                 // longest line given to OnLine; 0 means 64 KB
	Getenv  func(string) string // for tests; defaults to os.Getenv
}

// Run starts the entry script with args and waits for it. Cancelling ctx or
// reaching the timeout stops the whole process group. A non-zero exit is not
// an error here: callers decide what an exit code means.
func (e *Engine) Run(ctx context.Context, opts RunOptions, args ...string) (*RunResult, error) {
	if e.Err != nil {
		return nil, e.Err
	}
	if opts.Timeout <= 0 {
		opts.Timeout = 2 * time.Minute
	}
	if opts.MaxOut <= 0 {
		opts.MaxOut = 8 << 20
	}
	if opts.Getenv == nil {
		opts.Getenv = os.Getenv
	}
	runCtx, cancel := context.WithTimeout(ctx, opts.Timeout)
	defer cancel()

	cmd := exec.CommandContext(runCtx, e.Entry, args...)
	cmd.Env = e.engineEnv(opts.Getenv)
	cmd.Dir = "/"
	cmd.Stdin = nil // /dev/null
	setProcessGroup(cmd)
	cmd.Cancel = func() error { return terminateGroup(cmd) }
	cmd.WaitDelay = 4 * time.Second

	var out, stderr cappedBuffer
	out.max = opts.MaxOut
	stderr.max = 256 << 10
	// Handing exec plain writers (not StdoutPipe) lets Wait apply WaitDelay:
	// a helper that keeps the pipe open cannot hold the app hostage.
	lines := &lineWriter{dst: &out, onLine: opts.OnLine, maxLine: max(opts.MaxLine, 64<<10)}
	cmd.Stdout = lines
	cmd.Stderr = &stderr

	start := time.Now()
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("could not start the engine: %w", err)
	}
	waitErr := cmd.Wait()
	lines.flush()
	if runCtx.Err() != nil || waitErr != nil {
		// Stopped, failed, or a helper still held the pipe: leave nothing of
		// it running. Only after a clean end may the engine keep a detached
		// helper, such as uninstall's refresh of its app cache.
		killGroup(cmd)
	}

	res := &RunResult{}
	res.Stdout = out.Bytes()
	res.Truncated = out.truncated
	res.Stderr = stderr.Bytes()
	res.Duration = time.Since(start)
	res.ExitCode = cmd.ProcessState.ExitCode()

	if ctx.Err() != nil {
		return res, ctx.Err()
	}
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		return res, ErrEngineTimeout
	}
	if errors.Is(waitErr, exec.ErrWaitDelay) {
		// The engine itself ended and its report is whole; only a helper it
		// left behind still held the pipe.
		return res, nil
	}
	var exitErr *exec.ExitError
	if waitErr != nil && !errors.As(waitErr, &exitErr) {
		return res, waitErr
	}
	return res, nil
}

// lineWriter stores everything in dst and reports each complete line.
type lineWriter struct {
	dst     *cappedBuffer
	onLine  func(string)
	maxLine int
	partial []byte
}

func (w *lineWriter) Write(p []byte) (int, error) {
	_, _ = w.dst.Write(p) // cappedBuffer.Write never fails
	if w.onLine == nil {
		return len(p), nil
	}
	w.partial = append(w.partial, p...)
	for {
		i := bytes.IndexByte(w.partial, '\n')
		if i < 0 {
			break
		}
		w.onLine(string(bytes.TrimRight(w.partial[:i], "\r")))
		w.partial = w.partial[i+1:]
	}
	if len(w.partial) > w.maxLine { // a line that never ends is not progress
		w.partial = w.partial[:0]
	}
	return len(p), nil
}

func (w *lineWriter) flush() {
	if w.onLine != nil && len(w.partial) > 0 {
		w.onLine(string(w.partial))
	}
	w.partial = nil
}

// cappedBuffer keeps the first max bytes written to it and counts the rest
// as truncated, so a runaway engine cannot grow the app's memory.
type cappedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	max       int
	truncated bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	room := c.max - c.buf.Len()
	if room <= 0 {
		c.truncated = c.truncated || len(p) > 0
		return len(p), nil
	}
	if len(p) > room {
		c.buf.Write(p[:room])
		c.truncated = true
		return len(p), nil
	}
	c.buf.Write(p)
	return len(p), nil
}

func (c *cappedBuffer) Bytes() []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return bytes.Clone(c.buf.Bytes())
}

// firstLine returns a short single line of engine stderr for an error
// message shown to the user.
func firstLine(b []byte) string {
	text := strings.TrimSpace(cleanText(string(b)))
	if i := strings.IndexByte(text, '\n'); i >= 0 {
		text = text[:i]
	}
	if len(text) > 300 {
		text = text[:300]
	}
	return text
}
