package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Finder starts an app's program only when the app is not running; for one
// that runs it sends an event instead, which a plain Go program never sees.
// If the program in Vole.app were the server, double-clicking Vole a second
// time, to get back to a lost page, would do nothing. So that program is a
// launcher: it starts the server as a separate process, opens the page and
// exits, and every double-click runs it again.

// inBundle reports whether the program is the one inside an app bundle.
func inBundle(exe string) bool {
	return strings.Contains(filepath.ToSlash(exe), ".app/Contents/MacOS/")
}

// launcherFailed starts the server's answer when it could not start.
const launcherFailed = "! "

// serverPatience is how long the launcher waits for the server's answer.
const serverPatience = 20 * time.Second

// startServer runs this program again as the server, in a session of its own
// so it outlives the launcher, and returns the link to its page. The link
// comes over a pipe: the server's output is the log file, and links are not
// logged.
func startServer(exe string, argv []string, logFile *os.File) (string, error) {
	r, w, err := os.Pipe()
	if err != nil {
		return "", fmt.Errorf("Vole could not start: %w", err) //nolint:staticcheck // shown to the person as it is
	}
	defer func() { _ = r.Close() }()
	// The first extra file is descriptor 3 in the new process.
	cmd := exec.Command(exe, append([]string{"--serve-fd=3"}, argv...)...) // #nosec G204 -- this same program
	cmd.ExtraFiles = []*os.File{w}
	if logFile != nil {
		cmd.Stderr = logFile
	}
	detach(cmd)
	err = cmd.Start()
	_ = w.Close()
	if err != nil {
		return "", fmt.Errorf("Vole could not start: %w", err) //nolint:staticcheck // shown to the person as it is
	}
	_ = cmd.Process.Release()

	_ = r.SetReadDeadline(time.Now().Add(serverPatience))
	line, err := bufio.NewReader(r).ReadString('\n')
	line = strings.TrimSuffix(line, "\n")
	if msg, failed := strings.CutPrefix(line, launcherFailed); failed {
		return "", errors.New(msg)
	}
	if err != nil || !launchLinkRe.MatchString(line) {
		return "", errors.New("Vole stopped while it was starting. Its log may say why: ~/Library/Logs/vole/app.log") //nolint:staticcheck // shown to the person as it is
	}
	return line, nil
}

// answerLauncher sends the one line the launcher waits for. The descriptor is
// closed at once, so no engine process inherits it.
func answerLauncher(fd int, line string) {
	f := os.NewFile(uintptr(fd), "launcher")
	if f == nil {
		return
	}
	_, _ = fmt.Fprintln(f, strings.ReplaceAll(line, "\n", " "))
	_ = f.Close()
}

// logPath is where the app writes its log. The engine's logs are in the same
// folder on macOS, and `vole remove` removes it.
func logPath(home, goos string) string {
	if goos == "darwin" {
		return filepath.Join(home, "Library", "Logs", "vole", "app.log")
	}
	return filepath.Join(home, ".cache", "vole", "app.log")
}

const logLimit = 1 << 20

// openLog opens the log for appending, starting over when it has grown large.
// The app works without one, so nil is an answer.
func openLog(path string) *os.File {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil
	}
	mode := os.O_APPEND | os.O_CREATE | os.O_WRONLY
	if info, err := os.Lstat(path); err == nil {
		if !info.Mode().IsRegular() {
			return nil // never write through a link
		}
		if info.Size() > logLimit {
			mode |= os.O_TRUNC
		}
	}
	f, err := os.OpenFile(path, mode, 0o600)
	if err != nil {
		return nil
	}
	return f
}
