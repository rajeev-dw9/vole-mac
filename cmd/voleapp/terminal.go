package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// Everything that changes the system is run by the engine in Terminal.app,
// where its own prompts, sudo handling and confirmations apply. This file
// builds the one command line Terminal is asked to run.
//
// The command line is: the engine's entry script, a fixed subcommand, for
// "clean" optionally the sections and the Trash to leave out, and for "uninstall" optionally
// "--" and the path of one app that the engine's own list returned. Each word
// is quoted for the shell; a command that starts changing the Mac at once is
// one quoted argument of /bin/sh -c besides, so that a line that arrives cut
// short cannot run. The line is then handed to AppleScript as an
// argument of the script ("on run argv"), never pasted into AppleScript
// source, so there is no AppleScript quoting to get wrong.

// terminalActions are the only commands the app can open in Terminal.
var terminalActions = map[string][]string{
	"clean":     {"clean"},
	"optimize":  {"optimize"},
	"purge":     {"purge"},
	"installer": {"installer"},
	"uninstall": {"uninstall"},
	// The engine's own editors for what to keep and where to look. They
	// change lists, not files, so they need no confirmation.
	"clean-protect":    {"clean", "--whitelist"},
	"optimize-protect": {"optimize", "--whitelist"},
	"purge-paths":      {"purge", "--paths"},
}

// confirmedActions are the commands that start changing the Mac the moment
// they run: the engine's `clean` and `optimize` have no confirmation of their
// own. (bin/clean.sh asks whether to include system caches and may explain
// macOS permissions first; bin/optimize.sh may ask for the admin password.
// Neither asks whether to go on.) For these the app is the last confirmation:
// the server opens Terminal only when the page says the person confirmed and
// a preview of that kind has just been shown. The value is the preview kind.
//
// `purge`, `installer` and `uninstall` show their own list in Terminal and
// wait for Enter (lib/clean/project.sh confirm_purge_cleanup,
// bin/installer.sh, lib/uninstall/batch.sh), so they need no second prompt.
var confirmedActions = map[string]string{
	"clean":    "clean",
	"optimize": "optimize",
}

// previewMaxAge is how old a preview may be when its action is confirmed.
// After this the list on screen no longer says what would be removed.
const previewMaxAge = 15 * time.Minute

var errUnsafeWord = errors.New("the text contains characters that cannot be passed to Terminal safely")

var bareWordRe = regexp.MustCompile(`^[A-Za-z0-9_./-]+$`)

// shellQuote returns word as one shell word. Plain words stay as they are;
// anything else is wrapped in single quotes, with each single quote written
// as '\”. Inside single quotes sh, bash and zsh expand nothing: not $(), not
// backticks, not variables.
//
// Four things are refused instead of quoted:
//   - control characters (newlines included) and invalid UTF-8, because a
//     line break would end the command in Terminal;
//   - a backslash, because Terminal runs the line in the user's login shell
//     and fish, unlike sh, treats \' and \\ inside single quotes as escapes,
//     so no single spelling is safe in both;
//   - an exclamation mark, because csh and tcsh replace !word with an earlier
//     command even inside single quotes;
//   - bidirectional overrides, which can make the visible line lie.
func shellQuote(word string) (string, error) {
	if word == "" {
		return "''", nil
	}
	if !utf8.ValidString(word) || strings.ContainsAny(word, `\!`) {
		return "", errUnsafeWord
	}
	for _, r := range word {
		// Cc: control characters. Zl/Zp: Unicode line and paragraph
		// separators. Cf would also catch harmless joiners used in names,
		// so only the bidirectional overrides are refused from it.
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' || r == utf8.RuneError ||
			(r >= '\u202A' && r <= '\u202E') || (r >= '\u2066' && r <= '\u2069') {
			return "", errUnsafeWord
		}
	}
	if bareWordRe.MatchString(word) && !strings.HasPrefix(word, "-") {
		return word, nil
	}
	return "'" + strings.ReplaceAll(word, "'", `'\''`) + "'", nil
}

// innerQuote returns word as one word of a command that is itself going to be
// quoted by shellQuote, for /bin/sh to read. It never uses a backslash, which
// shellQuote refuses, and prefers double quotes, which need no quoting again.
func innerQuote(word string) (string, error) {
	q, err := shellQuote(word)
	if err != nil || q == word {
		return q, err
	}
	if !strings.ContainsAny(word, "$`\"") {
		return `"` + word + `"`, nil
	}
	return "'" + strings.ReplaceAll(word, "'", `'"'"'`) + "'", nil
}

// maxTypedLine is the longest line handed to Terminal, in bytes. "do script"
// types it into a new window, and until the shell there is ready macOS keeps
// at most 1024 bytes of a line. A longer one goes through a file (runFile).
const maxTypedLine = 1000

// runFile writes command to a new file in dir that only this user can read,
// and returns the short line that runs it, and the file. Two dozen words for
// Clean and the PATH of a developer's Mac are easily more than maxTypedLine.
// The file deletes itself first, so the shell's history cannot repeat a run
// that was confirmed once. A line that lost its end names no file.
func runFile(dir, command string) (line, path string, err error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	// Left over when Terminal never came to run one.
	old, _ := filepath.Glob(filepath.Join(dir, "run-*.sh"))
	for _, p := range old {
		if info, err := os.Lstat(p); err == nil && time.Since(info.ModTime()) > previewMaxAge {
			_ = os.Remove(p)
		}
	}
	f, err := os.CreateTemp(dir, "run-*.sh") // mode 0600
	if err != nil {
		return "", "", err
	}
	_, err = f.WriteString(`rm -f -- "$0"; exec ` + command + "\n")
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	quoted, quoteErr := shellQuote(f.Name())
	if err == nil {
		err = quoteErr
	}
	line = "/bin/sh " + quoted
	if err == nil && len(line) > maxTypedLine {
		err = errors.New("the path of the home folder is too long")
	}
	if err != nil {
		_ = os.Remove(f.Name())
		return "", "", err
	}
	return line, f.Name(), nil
}

// maxPathWord is the longest app path passed on; PATH_MAX on macOS.
const maxPathWord = 1024

// terminalCommand is one command line to build. The caller has already
// checked App and Skip against what the engine itself listed.
type terminalCommand struct {
	Entry     string   // the engine's entry script
	Action    string   // a key of terminalActions
	App       string   // "uninstall" only: the path of the app
	Skip      []string // "clean" only: names of sections to leave out
	KeepTrash bool     // "clean" only: do not empty the Trash
	Prefix    []string // words that go first: Engine.ConfirmedRunPrefix
}

func (c terminalCommand) build() (string, error) {
	sub, ok := terminalActions[c.Action]
	if !ok {
		return "", fmt.Errorf("unknown action %q", c.Action)
	}
	if !strings.HasPrefix(c.Entry, "/") {
		return "", errors.New("the engine path must be absolute")
	}
	// The engine asks no question for these, so half a line must not run. sh
	// reads a { ...; } to its end before it starts anything in it.
	_, whole := confirmedActions[c.Action]
	quote := shellQuote
	if whole {
		quote = innerQuote
	}
	var words []string
	add := func(word string) error {
		q, err := quote(word)
		if err == nil {
			words = append(words, q)
		}
		return err
	}
	for _, word := range c.Prefix {
		if err := add(word); err != nil {
			return "", fmt.Errorf("environment: %w", err)
		}
	}
	if err := add(c.Entry); err != nil {
		return "", fmt.Errorf("engine path: %w", err)
	}
	words = append(words, sub...) // fixed words from the table above
	if len(c.Skip) > 0 && c.Action != "clean" {
		return "", errors.New("only clean can leave out sections")
	}
	for _, name := range c.Skip {
		words = append(words, "--skip-section")
		if name == "" {
			return "", errUnsafeWord
		}
		if err := add(name); err != nil {
			return "", err
		}
	}
	if c.KeepTrash {
		if c.Action != "clean" {
			return "", errors.New("only clean can keep the Trash")
		}
		words = append(words, "--keep-trash")
	}
	if c.App != "" {
		if c.Action != "uninstall" {
			return "", errors.New("only uninstall takes an app")
		}
		// A path names one app. The engine matches a plain name loosely, and
		// two apps can share one.
		if !strings.HasPrefix(c.App, "/") || len(c.App) > maxPathWord {
			return "", errUnsafeWord
		}
		// "--" ends the engine's options (bin/uninstall.sh main).
		words = append(words, "--")
		if err := add(c.App); err != nil {
			return "", err
		}
	}
	line := strings.Join(words, " ")
	if !whole {
		return line, nil
	}
	arg, err := shellQuote("{ " + line + "; }")
	if err != nil {
		return "", err
	}
	return "/bin/sh -c " + arg, nil
}

// terminalScript is the AppleScript, one statement per -e. The command line
// arrives as the script's first argument.
var terminalScript = []string{
	`on run argv`,
	`tell application "Terminal"`,
	`activate`,
	`do script (item 1 of argv)`,
	`end tell`,
	`end run`,
}

// osascriptArgs returns the arguments for /usr/bin/osascript.
func osascriptArgs(command string) []string {
	args := make([]string, 0, len(terminalScript)*2+1)
	for _, line := range terminalScript {
		args = append(args, "-e", line)
	}
	return append(args, command)
}

// Terminal opens a command line in a terminal window.
type Terminal interface {
	Run(ctx context.Context, command string) error
}

// macTerminal asks Terminal.app through osascript.
type macTerminal struct{}

func (macTerminal) Run(ctx context.Context, command string) error {
	// The first time, macOS asks whether Vole may control Terminal, and
	// osascript waits for the answer, so the limit is generous.
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/osascript", osascriptArgs(command)...)
	cmd.Env = []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin"}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return newTerminalError(strings.TrimSpace(firstLine(out) + " " + err.Error()))
	}
	return nil
}

// terminalError is a Terminal that did not open: a sentence for the person,
// and what osascript said.
type terminalError struct{ message, detail string }

func (e *terminalError) Error() string { return e.message }

func newTerminalError(detail string) *terminalError {
	// errAEEventNotPermitted: the person, or a profile, said no to Automation.
	if strings.Contains(detail, "(-1743)") {
		return &terminalError{"Vole is not allowed to control Terminal", detail}
	}
	return &terminalError{"the Terminal app did not open", detail}
}

// recordingTerminal captures commands instead of opening anything. It is the
// Terminal on every system that is not macOS, and in tests.
type recordingTerminal struct {
	mu       sync.Mutex
	commands []string
	fail     error
}

func (r *recordingTerminal) Run(_ context.Context, command string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.commands = append(r.commands, command)
	return r.fail
}

func (r *recordingTerminal) Commands() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.commands)
}

// Opener shows a file in the file manager, or a URL in the browser.
type Opener interface {
	Reveal(ctx context.Context, path string) error
	OpenURL(ctx context.Context, url string) error
}

// macOpener uses /usr/bin/open, and AppleScript for the page itself.
type macOpener struct{}

func (macOpener) Reveal(ctx context.Context, path string) error {
	if !strings.HasPrefix(path, "/") {
		return errors.New("the path must be absolute")
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	// The path is absolute, so it cannot be read as an option.
	cmd := exec.CommandContext(ctx, "/usr/bin/open", "-R", path)
	cmd.Env = []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin"}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("open could not show it in Finder: %s", strings.TrimSpace(firstLine(out)+" "+err.Error()))
	}
	return nil
}

// launchLinkRe is the only kind of address the app opens. It holds nothing
// that needs quoting in AppleScript.
var launchLinkRe = regexp.MustCompile(`^http://127\.0\.0\.1:[0-9]{1,5}/\?k=[0-9a-f]{64}$`)

// OpenURL opens the page in the default browser. The link lets whoever opens
// it first into Vole, and every account on the Mac can read the arguments of a
// running program, so it is handed to osascript on stdin; /usr/bin/open takes
// an address only as an argument and is the fallback.
func (macOpener) OpenURL(ctx context.Context, url string) error {
	if !launchLinkRe.MatchString(url) {
		return errors.New("that is not a Vole link")
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	script, stop := context.WithTimeout(ctx, 20*time.Second)
	defer stop()
	cmd := exec.CommandContext(script, "/usr/bin/osascript", "-")
	cmd.Stdin = strings.NewReader(`open location "` + url + `"` + "\n")
	if cmd.Run() == nil {
		return nil
	}
	if out, err := exec.CommandContext(ctx, "/usr/bin/open", url).CombinedOutput(); err != nil {
		// open repeats the address in its message, which must not reach a log.
		reason := strings.ReplaceAll(firstLine(out), url, "the page")
		return fmt.Errorf("the browser could not be opened: %s", strings.TrimSpace(reason+" "+err.Error()))
	}
	return nil
}

// alertScript shows its first argument in a macOS dialog.
var alertScript = []string{
	`on run argv`,
	`try`,
	`tell me to activate`,
	`end try`,
	`display alert "Vole could not open" message (item 1 of argv) giving up after 120`,
	`end run`,
}

// macAlert tells the person what went wrong when there is no page to say it
// on. Nobody reads the output of a program opened from Finder.
func macAlert(message string) {
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	defer cancel()
	args := make([]string, 0, len(alertScript)*2+1)
	for _, line := range alertScript {
		args = append(args, "-e", line)
	}
	_ = exec.CommandContext(ctx, "/usr/bin/osascript", append(args, message)...).Run()
}

// recordingOpener captures requests; used off macOS and in tests.
type recordingOpener struct {
	mu       sync.Mutex
	revealed []string
	urls     []string
}

func (r *recordingOpener) Reveal(_ context.Context, path string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.revealed = append(r.revealed, path)
	return nil
}

func (r *recordingOpener) OpenURL(_ context.Context, url string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.urls = append(r.urls, url)
	return nil
}

func (r *recordingOpener) Revealed() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.revealed)
}

// xdgOpener opens URLs with xdg-open. Used on Linux only when --open is
// given; revealing is recorded, not performed. xdg-open takes the address only
// as an argument, which other accounts can see; this is a development aid.
type xdgOpener struct{ recordingOpener }

func (x *xdgOpener) OpenURL(ctx context.Context, url string) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "xdg-open", url).Run()
}
