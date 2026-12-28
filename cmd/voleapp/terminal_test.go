package main

import (
	"os"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

func TestShellQuote(t *testing.T) {
	ok := []struct{ in, want string }{
		{"clean", "clean"},
		{"/Applications/Vole.app/Contents/Resources/engine/vole", "/Applications/Vole.app/Contents/Resources/engine/vole"},
		{"", "''"},
		{"Google Chrome", "'Google Chrome'"},
		{"visual-studio-code", "visual-studio-code"},
		{"-rf", "'-rf'"},
		{"--permanent", "'--permanent'"},
		{"it's", `'it'\''s'`},
		{"'", `''\'''`},
		{`say "hi"`, `'say "hi"'`},
		{"$(rm -rf ~)", "'$(rm -rf ~)'"},
		{"`id`", "'`id`'"},
		{"$HOME", "'$HOME'"},
		{"a;b", "'a;b'"},
		{"a && b || c", "'a && b || c'"},
		{"a|b>c<d", "'a|b>c<d'"},
		{"~root", "'~root'"},
		{"*", "'*'"},
		{"=ls", "'=ls'"}, // zsh expands a leading "="
		{"#comment", "'#comment'"},
		{"网易云音乐", "'网易云音乐'"},
		{"Café Ünïcode", "'Café Ünïcode'"},
		{"100%", "'100%'"},
	}
	for _, c := range ok {
		got, err := shellQuote(c.in)
		if err != nil || got != c.want {
			t.Errorf("shellQuote(%q) = %q, %v; want %q", c.in, got, err, c.want)
		}
	}
	refused := []string{
		"line\nbreak", "carriage\rreturn", "tab\there", "nul\x00byte", "bell\x07", "escape\x1b[0m", "del\x7f",
		"next\u0085line", "line\u2028separator", "paragraph\u2029separator",
		`back\slash`, `ends with \`, `\'; rm -rf ~; '`,
		"!!", "Yahoo!", "!touch", // csh and tcsh expand these inside single quotes
		"bad\xffutf8", "rtl\u202Eoverride", "isolate\u2066x",
	}
	for _, in := range refused {
		if got, err := shellQuote(in); err == nil {
			t.Errorf("shellQuote(%q) = %q, want a refusal", in, got)
		}
	}
}

// TestShellQuoteRoundTrip hands quoted words to real shells and checks they
// come back unchanged: nothing expands, nothing splits.
func TestShellQuoteRoundTrip(t *testing.T) {
	words := []string{
		"plain", "two words", "it's", `"double"`, "$(echo pwned)", "`echo pwned`", "$HOME", "${PATH}", "a;echo pwned",
		"a && echo pwned", "*", "?", "[a-z]", "~", "~root", "-n", "--", "'", "''", "'''", `a'b"c`, "=ls", "#x",
		"{a,b}", "a>b", "a|b", "&", "(x)", "<(x)", "100%", "网易云音乐", "emoji 🙂", "  leading and trailing  ",
	}
	shells := []string{"sh", "bash", "zsh", "dash"}
	ran := 0
	for _, shell := range shells {
		path, err := exec.LookPath(shell)
		if err != nil {
			continue
		}
		ran++
		for _, w := range words {
			q, err := shellQuote(w)
			if err != nil {
				t.Fatalf("shellQuote(%q): %v", w, err)
			}
			out, err := exec.Command(path, "-c", "printf '%s' "+q).Output()
			if err != nil {
				t.Errorf("%s could not run %q: %v", shell, q, err)
				continue
			}
			if string(out) != w {
				t.Errorf("%s: %q came back as %q (quoted as %s)", shell, w, out, q)
			}
		}
	}
	if ran == 0 {
		t.Skip("no shell found")
	}
}

func TestBuildTerminalCommand(t *testing.T) {
	entry := "/Applications/Vole.app/Contents/Resources/engine/vole"
	ok := []struct {
		cmd  terminalCommand
		want string
	}{
		{terminalCommand{Action: "clean"}, "/bin/sh -c '{ " + entry + " clean; }'"},
		{terminalCommand{Action: "optimize"}, "/bin/sh -c '{ " + entry + " optimize; }'"},
		{terminalCommand{Action: "purge"}, entry + " purge"},
		{terminalCommand{Action: "installer"}, entry + " installer"},
		{terminalCommand{Action: "uninstall"}, entry + " uninstall"},
		{terminalCommand{Action: "clean-protect"}, entry + " clean --whitelist"},
		{terminalCommand{Action: "optimize-protect"}, entry + " optimize --whitelist"},
		{terminalCommand{Action: "purge-paths"}, entry + " purge --paths"},
		{terminalCommand{Action: "clean", Prefix: []string{"/usr/bin/env", "A=b c"}}, `/bin/sh -c '{ /usr/bin/env "A=b c" ` + entry + " clean; }'"},
		{terminalCommand{Action: "clean", Skip: []string{"Browsers", "App's data"}}, "/bin/sh -c '{ " + entry + ` clean --skip-section Browsers --skip-section "App'\''s data"; }'`},
		{terminalCommand{Action: "clean", Skip: []string{"Browsers"}, KeepTrash: true}, "/bin/sh -c '{ " + entry + " clean --skip-section Browsers --keep-trash; }'"},
		{terminalCommand{Action: "uninstall", App: "/Applications/Slack.app"}, entry + " uninstall -- /Applications/Slack.app"},
		{terminalCommand{Action: "uninstall", App: "/Applications/Google Chrome.app"}, entry + " uninstall -- '/Applications/Google Chrome.app'"},
		{terminalCommand{Action: "uninstall", App: "/" + strings.Repeat("a", 900)}, entry + " uninstall -- /" + strings.Repeat("a", 900)},
		{terminalCommand{Action: "uninstall", App: `/A/Rock "n" Roll's $(app)`}, entry + ` uninstall -- '/A/Rock "n" Roll'\''s $(app)'`},
		{terminalCommand{Entry: "/Users/me/My Apps/Vole.app/vole", Action: "clean"}, `/bin/sh -c '{ "/Users/me/My Apps/Vole.app/vole" clean; }'`},
		{terminalCommand{Entry: "/Users/o'brien/vole", Action: "clean"}, `/bin/sh -c '{ "/Users/o'\''brien/vole" clean; }'`},
	}
	for _, c := range ok {
		if c.cmd.Entry == "" {
			c.cmd.Entry = entry
		}
		got, err := c.cmd.build()
		if err != nil || got != c.want {
			t.Errorf("build(%+v) = %q, %v; want %q", c.cmd, got, err, c.want)
		}
	}
	bad := []terminalCommand{
		{Entry: entry, Action: "remove"},
		{Entry: entry, Action: "update"},
		{Entry: entry, Action: "clean --whitelist"},
		{Entry: entry, Action: ""},
		{Entry: entry, Action: "clean", App: "/Applications/Slack.app"}, // only uninstall takes an app
		{Entry: entry, Action: "purge", Skip: []string{"Browsers"}},     // only clean has sections
		{Entry: entry, Action: "purge", KeepTrash: true},
		{Entry: entry, Action: "clean", Skip: []string{""}},
		{Entry: entry, Action: "clean", Skip: []string{"a\nb"}},
		{Entry: entry, Action: "uninstall", App: "Slack"}, // a name, not a path
		{Entry: entry, Action: "uninstall", App: "--permanent"},
		{Entry: entry, Action: "uninstall", App: "/a\nb"},
		{Entry: entry, Action: "uninstall", App: "/a\rb"},
		{Entry: entry, Action: "uninstall", App: `/a\b`},
		{Entry: entry, Action: "uninstall", App: "/Applications/Yahoo!.app"},
		{Entry: entry, Action: "uninstall", App: "/" + strings.Repeat("a", maxPathWord)},
		{Entry: "relative/vole", Action: "clean"},
		{Entry: "/tmp/new\nline/vole", Action: "clean"},
		{Entry: `/tmp/back\slash/vole`, Action: "clean"},
		{Entry: "", Action: "clean"},
	}
	for _, c := range bad {
		if got, err := c.build(); err == nil {
			t.Errorf("build(%+v) = %q, want an error", c, got)
		}
	}
}

func TestOnlyLaunchLinksAreOpened(t *testing.T) {
	good := "http://127.0.0.1:50123/?k=" + strings.Repeat("ab", 32)
	if !launchLinkRe.MatchString(good) {
		t.Errorf("a launch link was refused: %q", good)
	}
	for _, bad := range []string{"", "https://example.com/", good + "\"", good + "&x=1", good + "\n", "file:///etc/passwd",
		strings.Replace(good, "127.0.0.1", "127.0.0.1.example", 1), "http://127.0.0.1:50123/?k=short"} {
		if launchLinkRe.MatchString(bad) {
			t.Errorf("%q was taken for a launch link", bad)
		}
	}
}

// TestTerminalCommandSurvivesTheShell runs built command lines through real
// shells with a stand-in engine and checks the engine receives exactly the
// intended arguments.
func TestTerminalCommandSurvivesTheShell(t *testing.T) {
	dir := t.TempDir() + "/My Apps/o'brien"
	if err := exec.Command("mkdir", "-p", dir).Run(); err != nil {
		t.Fatal(err)
	}
	entry := dir + "/vole"
	script := "#!/bin/sh\nfor a in \"$@\"; do printf '[%s]' \"$a\"; done\n"
	if err := exec.Command("sh", "-c", "printf '%s' \"$1\" > \"$2\" && chmod 755 \"$2\"", "sh", script, entry).Run(); err != nil {
		t.Fatal(err)
	}
	// Every name is an app in a folder: the engine gets paths.
	names := []string{"Slack", "Google Chrome", `Rock "n" Roll's $(app)`, "$(touch " + dir + "/pwned)", "`touch " + dir + "/pwned`",
		"; touch " + dir + "/pwned", "--permanent", "-n", "网易云音乐", "a'b'c", "x && y", "* ?"}
	for _, shell := range []string{"sh", "bash", "zsh"} {
		path, err := exec.LookPath(shell)
		if err != nil {
			continue
		}
		for _, name := range names {
			line, err := terminalCommand{Entry: entry, Action: "uninstall", App: "/Applications/" + name}.build()
			if err != nil {
				t.Fatalf("build %q: %v", name, err)
			}
			out, err := exec.Command(path, "-c", line).Output()
			if err != nil {
				t.Errorf("%s: %q failed: %v", shell, line, err)
				continue
			}
			if want := "[uninstall][--][/Applications/" + name + "]"; string(out) != want {
				t.Errorf("%s: engine saw %q, want %q", shell, out, want)
			}
		}
	}
	if err := exec.Command("test", "-e", dir+"/pwned").Run(); err == nil {
		t.Fatal("a hostile name was executed by the shell")
	}
}

// The engine starts cleaning without a question, so the line must reach it
// whole or not at all: a part of it (Terminal can lose the end of a long line)
// would clean the sections the person left out.
func TestPartOfAConfirmedCommandDoesNotRun(t *testing.T) {
	dir := t.TempDir()
	ran := dir + "/ran"
	entry := dir + "/it's $(vole)"
	if err := os.WriteFile(entry, []byte("#!/bin/sh\nfor a in \"$@\"; do printf '[%s]' \"$a\"; done > '"+ran+"'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	line, err := terminalCommand{Entry: entry, Action: "clean", Skip: []string{"Browsers", "App's data", "$HOME `id` \"x\""},
		Prefix: []string{"/usr/bin/env", "-i", "TERM=dumb"}}.build()
	if err != nil {
		t.Fatal(err)
	}
	for _, shell := range []string{"sh", "bash", "zsh", "dash", "fish", "tcsh"} {
		path, err := exec.LookPath(shell)
		if err != nil {
			continue
		}
		for cut := 1; cut < len(line); cut++ {
			_ = exec.Command(path, "-c", line[:cut]).Run()
			if _, err := os.Stat(ran); err == nil {
				t.Fatalf("%s ran the first %d bytes: %s", shell, cut, line[:cut])
			}
		}
		if out, err := exec.Command(path, "-c", line).CombinedOutput(); err != nil {
			t.Errorf("%s: %q failed: %v %s", shell, line, err, out)
		}
		got, _ := os.ReadFile(ran)
		if want := "[clean][--skip-section][Browsers][--skip-section][App's data][--skip-section][$HOME `id` \"x\"]"; string(got) != want {
			t.Errorf("%s: engine saw %q, want %q", shell, got, want)
		}
		os.Remove(ran)
	}
}

func TestOsascriptArgs(t *testing.T) {
	cmd := `/x/vole uninstall -- 'Rock "n" Roll'\''s $(app)'`
	args := osascriptArgs(cmd)
	want := []string{
		"-e", `on run argv`,
		"-e", `tell application "Terminal"`,
		"-e", `activate`,
		"-e", `do script (item 1 of argv)`,
		"-e", `end tell`,
		"-e", `end run`,
		cmd,
	}
	if !reflect.DeepEqual(args, want) {
		t.Fatalf("args = %q", args)
	}
	// The command is data, passed as the script's argument; it is never part
	// of the AppleScript source, whatever it contains.
	for i := 1; i < len(args)-1; i += 2 {
		if strings.Contains(args[i], "vole") || strings.Contains(args[i], "Rock") {
			t.Errorf("script line %q contains command text", args[i])
		}
	}
}

func TestRecordingTerminal(t *testing.T) {
	r := &recordingTerminal{}
	if err := r.Run(t.Context(), "a"); err != nil {
		t.Fatal(err)
	}
	r.Run(t.Context(), "b")
	if got := r.Commands(); !reflect.DeepEqual(got, []string{"a", "b"}) {
		t.Errorf("commands = %q", got)
	}
}
