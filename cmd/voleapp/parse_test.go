package main

import (
	"math"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestCleanText(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"plain", "  ○ npm cache · 1.84GB dry", "  ○ npm cache · 1.84GB dry"},
		{"sgr colours", "  \x1b[1;33m○\x1b[0m npm cache · \x1b[32m1.84GB\x1b[0m \x1b[33mdry\x1b[0m", "  ○ npm cache · 1.84GB dry"},
		{"cursor moves", "\x1b[1A\r\x1b[2K➤ Browsers", "➤ Browsers"},
		{"spinner overwritten by carriage return", "| Scanning...\r  ✓ Nothing to clean", "  ✓ Nothing to clean"},
		{"crlf", "line one\r\nline two\r\n", "line one\nline two\n"},
		{"osc title", "\x1b]0;title\x07Clean Your Mac", "Clean Your Mac"},
		{"stray control", "a\x07b\x00c", "abc"},
		{"tab becomes space", "a\tb", "a b"},
		{"invalid utf-8", "caf\xff", "caf\uFFFD"},
	}
	for _, c := range cases {
		if got := cleanText(c.in); got != c.want {
			t.Errorf("%s: cleanText(%q) = %q, want %q", c.name, c.in, got, c.want)
		}
	}
}

func TestFindSize(t *testing.T) {
	cases := []struct {
		in    string
		disp  string
		bytes int64
		ok    bool
	}{
		// bytes_to_human in lib/core/base.sh: decimal units, no space.
		{"2.31GB", "2.31GB", 2_310_000_000, true},
		{"148.2MB", "148.2MB", 148_200_000, true},
		{"12KB", "12KB", 12_000, true},
		{"512B", "512B", 512, true},
		{"7.90GB+", "7.90GB+", 7_900_000_000, true},
		{"would free 411.6MB", "411.6MB", 411_600_000, true},
		{"manual review (1024KB)", "1024KB", 1_024_000, true},
		{"manual review (1M)", "1M", 1 << 20, true}, // du -sh style, tests/clean_*.bats
		{"14 dirs, 6.40GB", "6.40GB", 6_400_000_000, true},
		{"1.2 GB", "1.2GB", 1_200_000_000, true},
		{"skipped (process state unknown)", "", 0, false},
		{"5 formulae", "", 0, false},
		{"openjdk 26.0.2.1", "", 0, false},
		{"", "", 0, false},
	}
	for _, c := range cases {
		disp, b, ok := findSize(c.in)
		if disp != c.disp || b != c.bytes || ok != c.ok {
			t.Errorf("findSize(%q) = %q, %d, %v; want %q, %d, %v", c.in, disp, b, ok, c.disp, c.bytes, c.ok)
		}
	}
}

func TestClassifyCleanRow(t *testing.T) {
	// Every line here is a real row shape from the engine: _safe_clean_impl
	// in bin/clean.sh, lib/clean/*.sh, and the strings asserted in
	// tests/clean_*.bats.
	cases := []struct {
		line string
		want ReportRow
	}{
		{"  ○ User app cache · 214 items, 2.31GB dry",
			ReportRow{Kind: "item", Label: "User app cache", Size: "2.31GB", Bytes: 2_310_000_000, Items: 214}},
		{"  ○ Safari cache · 412.7MB dry",
			ReportRow{Kind: "item", Label: "Safari cache", Size: "412.7MB", Bytes: 412_700_000}},
		{"  ○ npm logs · 1 item, 2KB dry",
			ReportRow{Kind: "item", Label: "npm logs", Size: "2KB", Bytes: 2000, Items: 1}},
		{"  ○ Flutter build cache · shop · 3 items, 96.2MB dry",
			ReportRow{Kind: "item", Label: "Flutter build cache · shop", Size: "96.2MB", Bytes: 96_200_000, Items: 3}},
		{"  ○ Go build cache · would clean",
			ReportRow{Kind: "action", Label: "Go build cache", Detail: "would clean"}},
		{"  ○ Homebrew cleanup · would free 411.6MB",
			ReportRow{Kind: "action", Label: "Homebrew cleanup", Detail: "would free 411.6MB", Size: "411.6MB", Bytes: 411_600_000}},
		// The other wordings of rows Vole would remove, one per format found
		// with: grep ICON_DRY_RUN lib/clean/*.sh bin/clean.sh
		{"  ○ Xcode DerivedData · 1 project, 9.0MB dry",
			ReportRow{Kind: "item", Label: "Xcode DerivedData", Size: "9.0MB", Bytes: 9_000_000, Items: 1}},
		{"  ○ Autodesk Fusion old versions · 2 dirs, 3.0MB dry",
			ReportRow{Kind: "item", Label: "Autodesk Fusion old versions", Size: "3.0MB", Bytes: 3_000_000, Items: 2}},
		{"  ○ Python bytecode cache · ~/www · 2 dirs, 3.0MB dry, 1 skipped",
			ReportRow{Kind: "item", Label: "Python bytecode cache · ~/www", Detail: "1 skipped", Size: "3.0MB", Bytes: 3_000_000, Items: 2}},
		{"  ○ Cached device firmware · 5 files, 1.0MB dry",
			ReportRow{Kind: "item", Label: "Cached device firmware", Size: "1.0MB", Bytes: 1_000_000, Items: 5}},
		{"  ○ Application Support logs/caches · at least 2.0GB dry",
			ReportRow{Kind: "item", Label: "Application Support logs/caches", Size: "2.0GB+", Bytes: 2_000_000_000}},
		{"  ○ External volume cleanup · My Disk, 2.0GB dry",
			ReportRow{Kind: "item", Label: "External volume cleanup · My Disk", Size: "2.0GB", Bytes: 2_000_000_000}},
		{"  ○ Incomplete backup: Mac 2024 · 1.0GB dry",
			ReportRow{Kind: "item", Label: "Incomplete backup: Mac 2024", Size: "1.0GB", Bytes: 1_000_000_000}},
		{"  ○ Sandboxed app caches · dry",
			ReportRow{Kind: "item", Label: "Sandboxed app caches"}},
		{"  ○ Orphaned services · 3 found dry",
			ReportRow{Kind: "item", Label: "Orphaned services", Items: 3}},
		{"  ○ Orphaned app container stubs, 4 stubs dry",
			ReportRow{Kind: "item", Label: "Orphaned app container stubs", Items: 4}},
		{"  ○ Would clean 7 items, about 3.20GB",
			ReportRow{Kind: "item", Label: "Data of removed apps", Size: "3.20GB", Bytes: 3_200_000_000, Items: 7}},
		{"  ○ Would clean 12 mail attachments older than 30d, about 8.5MB",
			ReportRow{Kind: "item", Label: "Mail attachments older than 30d", Size: "8.5MB", Bytes: 8_500_000, Items: 12}},
		{"  ○ Chrome Service Worker, would clean 120.0MB, 3 protected",
			ReportRow{Kind: "item", Label: "Chrome Service Worker", Detail: "3 protected", Size: "120.0MB", Bytes: 120_000_000}},
		{"  ○ Trash · would empty, 12 items",
			ReportRow{Kind: "action", Label: "Trash", Detail: "would empty, 12 items", Items: 12}},
		{"  ○ Homebrew cleanup · 3 items",
			ReportRow{Kind: "action", Label: "Homebrew cleanup", Detail: "3 items", Items: 3}},
		{"  ○ Xcode unavailable simulators · would clean 3, 1.10GB",
			ReportRow{Kind: "action", Label: "Xcode unavailable simulators", Detail: "would clean 3, 1.10GB", Size: "1.10GB", Bytes: 1_100_000_000, Items: 3}},
		{"  ○ JetBrains Toolbox · would remove 2 old versions (3.00GB), keeping 1 most recent",
			ReportRow{Kind: "action", Label: "JetBrains Toolbox", Detail: "would remove 2 old versions (3.00GB), keeping 1 most recent", Size: "3.00GB", Bytes: 3_000_000_000, Items: 2}},
		{"  ○ Leaked automation browsers · would stop 3 processes dry",
			ReportRow{Kind: "action", Label: "Leaked automation browsers", Detail: "would stop 3 processes", Items: 3}},
		{"  ○ Tart caches · would prune items older than 30 days (3.20GB)",
			ReportRow{Kind: "action", Label: "Tart caches", Detail: "would prune items older than 30 days (3.20GB)"}},
		{"  ! Time Machine cleanup · skipped (backup in progress)",
			ReportRow{Kind: "skipped", Label: "Time Machine cleanup", Detail: "skipped (backup in progress)"}},
		{"  ○ Docker build cache and dangling images · would prune, build cache unused for 7 days",
			ReportRow{Kind: "action", Label: "Docker build cache and dangling images", Detail: "would prune, build cache unused for 7 days"}},
		{"  ○ micromamba index/tarball caches · would skip (whitelist)",
			ReportRow{Kind: "skipped", Label: "micromamba index/tarball caches", Detail: "would skip (whitelist)"}},
		{"  ✓ GitHub CLI cache · skipped (whitelist)",
			ReportRow{Kind: "skipped", Label: "GitHub CLI cache", Detail: "skipped (whitelist)"}},
		{"  ✓ Nothing to clean",
			ReportRow{Kind: "nothing", Label: "Nothing to clean"}},
		{"  ✓ Homebrew links · restored 1 active executable(s)",
			ReportRow{Kind: "ok", Label: "Homebrew links", Detail: "restored 1 active executable(s)"}},
		{"  ◎ Chrome old versions · skipped (process state unknown)",
			ReportRow{Kind: "skipped", Label: "Chrome old versions", Detail: "skipped (process state unknown)"}},
		{"  ◎ Go module cache · stopped (timed out)",
			ReportRow{Kind: "skipped", Label: "Go module cache", Detail: "stopped (timed out)"}},
		{"  ◎ Power telemetry database · 1.20GB · active, kept · ~/Library/x",
			ReportRow{Kind: "skipped", Label: "Power telemetry database", Detail: "1.20GB · active, kept · ~/Library/x"}},
		{"  ◎ Skipped: No permission to access Library folders",
			ReportRow{Kind: "skipped", Label: "Skipped: No permission to access Library folders"}},
		{"  ◎ Homebrew cleanup preview timed out · run brew cleanup --dry-run manually",
			ReportRow{Kind: "warning", Label: "Homebrew cleanup preview timed out", Detail: "run brew cleanup --dry-run manually"}},
		{"  ⊙ Homebrew unused dependencies · 5 formulae · remove with brew autoremove",
			ReportRow{Kind: "review", Label: "Homebrew unused dependencies", Detail: "5 formulae · remove with brew autoremove"}},
		{"  ⊙ OrbStack container data · 4.00GB",
			ReportRow{Kind: "review", Label: "OrbStack container data", Detail: "4.00GB", Size: "4.00GB", Bytes: 4_000_000_000}},
		{"  ⊙ Build artifacts · 14 dirs, 6.40GB · vole purge",
			ReportRow{Kind: "review", Label: "Build artifacts", Detail: "14 dirs, 6.40GB · see Build output", Size: "6.40GB", Bytes: 6_400_000_000}},
		{"  ⊙ Build artifacts · 1 dirs, 0B · /Applications/My\\ Apps/Vole.app/Contents/Resources/engine/vole purge --include-empty (partial scan)",
			ReportRow{Kind: "review", Label: "Build artifacts", Detail: "1 dirs, 0B · see Build output (partial scan)", Size: "0B"}},
		{"  • System-level cleanup skipped, requires sudo",
			ReportRow{Kind: "note", Label: "System-level cleanup skipped, requires sudo"}},
		{"  something the parser has never seen",
			ReportRow{Kind: "other", Label: "something the parser has never seen"}},
	}
	for _, c := range cases {
		_, icon, rest := splitIcon(c.line)
		got := classifyCleanRow(rawRow{icon: icon, text: rest})
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%q\n got %+v\nwant %+v", c.line, got, c.want)
		}
	}
}

func fakeEngineOutput(t *testing.T, home string, args ...string) string {
	t.Helper()
	e := testEngine(t)
	res, err := e.Run(t.Context(), RunOptions{Getenv: testGetenv(home)}, args...)
	if err != nil {
		t.Fatalf("fake engine %v: %v", args, err)
	}
	normal := map[string]int{"purge": 1}[args[0]] // see the fake's comments
	if res.ExitCode != 0 && res.ExitCode != normal {
		t.Fatalf("fake engine %v exited %d: %s", args, res.ExitCode, res.Stderr)
	}
	return string(res.Stdout)
}

func TestParseCleanReport(t *testing.T) {
	home := fakeHome(t, "")
	p := parseCleanReport(fakeEngineOutput(t, home, "clean", "--dry-run"))

	var names []string
	for _, s := range p.Sections {
		names = append(names, s.Name)
	}
	wantNames := []string{"User essentials", "App caches", "Browsers", "Cloud & Office", "Developer tools",
		"Apps & utilities", "Virtualization", "Application Support", "App leftovers", "Apple Silicon updates",
		"Device backups & firmware", "Time Machine", "Large files", "Project artifacts"}
	if !reflect.DeepEqual(names, wantNames) {
		t.Fatalf("sections = %v, want %v", names, wantNames)
	}
	if p.Summary.Heading != "Dry run complete - no changes made" {
		t.Errorf("heading = %q", p.Summary.Heading)
	}
	if p.Potential != "15.56GB+" || p.PotentialBytes != 15_560_000_000 || p.Items != 331 {
		t.Errorf("potential = %q %d items %d", p.Potential, p.PotentialBytes, p.Items)
	}
	// The sample must not contradict itself: its total is the sum of its rows.
	if got := math.Round(float64(p.RowBytes) / 1e7); got != float64(p.PotentialBytes)/1e7 {
		t.Errorf("the rows add up to %d, the summary says %d", p.RowBytes, p.PotentialBytes)
	}
	if len(p.Other) != 0 {
		t.Errorf("unexpected leftovers: %q", p.Other)
	}
	wantNotes := []string{
		"System caches are not in this preview; Terminal asks for your password to include them",
		"Apple Silicon | Free space: 182.40GB",
		"Whitelist: 14 core patterns active",
	}
	if !reflect.DeepEqual(p.Notes, wantNotes) {
		t.Errorf("notes = %q", p.Notes)
	}
	essentials := p.Sections[0]
	if len(essentials.Rows) != 7 || essentials.Bytes != 2_310_000_000+148_200_000+310_500_000 {
		t.Errorf("User essentials: %d rows, %d bytes", len(essentials.Rows), essentials.Bytes)
	}
	if p.Sections[1].Rows[0].Kind != "nothing" {
		t.Errorf("App caches row = %+v", p.Sections[1].Rows[0])
	}
	// The two indented lines under "Homebrew cleanup" belong to that row.
	dev := p.Sections[4]
	var brew *ReportRow
	for i := range dev.Rows {
		if dev.Rows[i].Label == "Homebrew cleanup" {
			brew = &dev.Rows[i]
		}
	}
	if brew == nil || len(brew.More) != 2 || brew.More[0] != "openjdk 26.0.2.1 · 397.6MB" {
		t.Errorf("Homebrew cleanup row = %+v", brew)
	}
	// npm, brew, Flutter, Python, DerivedData, simulators: tools' own steps
	// count too, and the odd wordings are not left out.
	if want := int64(1_840_000_000 + 411_600_000 + 96_200_000 + 12_500_000 + 640_000_000 + 1_100_000_000); dev.Bytes != want {
		t.Errorf("Developer tools = %d bytes, want %d", dev.Bytes, want)
	}
	if p.ItemRows != 25 || p.SkippedRows != 9 || p.ReviewRows != 5 {
		t.Errorf("counts: items %d skipped %d review %d", p.ItemRows, p.SkippedRows, p.ReviewRows)
	}
}

func TestParseCleanReportIsDefensive(t *testing.T) {
	// Nothing here is an error; unknown text lands in Other or as a row of
	// kind "other".
	inputs := map[string]string{
		"empty":         "",
		"only noise":    "\x1b[2J\x1b[H\n\n\n",
		"no summary":    "\n➤ Browsers\n  ○ Safari cache · 1.0MB dry\n",
		"no sections":   "Clean Your Mac\nsomething new\n",
		"unclosed":      "➤ A\n  ○ x · 1KB dry\n" + strings.Repeat("=", 70) + "\nDry run interrupted\n",
		"binary":        "\x00\x01\x02\xff\xfe➤ \n  \n",
		"header only":   "➤ Lonely\n",
		"trailing hint": "➤ A\n  ✓ Nothing to clean\n\n" + strings.Repeat("=", 70) + "\nDry run complete - no changes made\nFree space: 1.00GB\n" + strings.Repeat("=", 70) + "\n\n⊙ Disk still 93% full, run vole analyze to see the biggest folders\n",
	}
	for name, in := range inputs {
		p := parseCleanReport(in)
		if p.Sections == nil || p.Notes == nil || p.Other == nil || p.Summary.Lines == nil {
			t.Errorf("%s: nil slices in %+v", name, p)
		}
	}
	p := parseCleanReport(inputs["trailing hint"])
	if len(p.Other) != 1 || !strings.HasPrefix(p.Other[0], "Disk still 93% full") {
		t.Errorf("trailing hint: other = %q", p.Other)
	}
	p = parseCleanReport(inputs["unclosed"])
	if p.Summary.Heading != "Dry run interrupted" || len(p.Sections) != 1 {
		t.Errorf("unclosed: %+v", p)
	}
	p = parseCleanReport(inputs["no sections"])
	if !reflect.DeepEqual(p.Notes, []string{"something new"}) {
		t.Errorf("no sections: notes = %q", p.Notes)
	}
}

func TestParseCleanList(t *testing.T) {
	home := fakeHome(t, "")
	fakeEngineOutput(t, home, "clean", "--dry-run")
	data, err := os.ReadFile(cleanListPath(home))
	if err != nil {
		t.Fatal(err)
	}
	secs := parseCleanList(string(data))
	if len(secs) != 3 || secs[0].Name != "User essentials" || len(secs[0].Entries) != 5 {
		t.Fatalf("sections = %+v", secs)
	}
	first := secs[0].Entries[0]
	if first.Path != home+"/Library/Caches/com.example.editor" || first.Note != "1.20GB, 120 items" {
		t.Errorf("first entry = %+v", first)
	}
	if got := secs[0].Entries[4].Note; got != "size unknown" {
		t.Errorf("unknown size note = %q", got)
	}
	// A path with " # " inside keeps everything before the last "  # ".
	odd := parseCleanList("/tmp/a  # b/c  # 2KB\nloose line\n")
	if len(odd) != 1 || odd[0].Name != "Other" || odd[0].Entries[0].Path != "/tmp/a  # b/c" || odd[0].Entries[1].Path != "loose line" {
		t.Errorf("odd list = %+v", odd)
	}
}

func TestParseOptimizeReport(t *testing.T) {
	home := fakeHome(t, "")
	p := parseOptimizeReport(fakeEngineOutput(t, home, "optimize", "--dry-run"))
	if len(p.Tasks) != 19 {
		t.Fatalf("tasks = %d, want 19", len(p.Tasks))
	}
	if p.System != "18/32 GB RAM | 616/926 GB Disk | Uptime 6d" {
		t.Errorf("system = %q", p.System)
	}
	if !reflect.DeepEqual(p.Notes, []string{"Gatekeeper status: assessments enabled"}) {
		t.Errorf("notes = %q", p.Notes)
	}
	// Every message has the "○" icon in a dry run, so only the outcome says
	// what would run: the groups must match the engine's own totals.
	states, outcomes := map[string]string{}, map[string]int{}
	planned := 0
	for _, task := range p.Tasks {
		states[task.Name] = task.State
		outcomes[task.Outcome]++
		if task.State == "planned" {
			planned++
		}
		for _, row := range task.Rows {
			if strings.HasPrefix(row.Label, "outcome") {
				t.Errorf("%s shows the outcome as a row: %+v", task.Name, row)
			}
		}
	}
	for name, want := range map[string]string{
		"Finder Cache Refresh":  "planned",
		"Broken Config Repair":  "ok",
		"Database Optimization": "ok", // skipped while Mail is open
		"Disk Health":           "ok",
		"Login Items":           "attention",
		"Launch Agents Cleanup": "attention",
		"Notifications":         "ok",
	} {
		if states[name] != want {
			t.Errorf("%s: state %q, want %q", name, states[name], want)
		}
	}
	if p.WouldApply != 4 || planned != p.WouldApply {
		t.Errorf("would apply = %d, planned tasks = %d", p.WouldApply, planned)
	}
	want := map[string]int{"unchanged": 7, "skipped": 4, "unavailable": 2, "attention": 2}
	if !reflect.DeepEqual(p.Outcomes, want) {
		t.Errorf("outcomes = %v", p.Outcomes)
	}
	delete(outcomes, "applied")
	if !reflect.DeepEqual(outcomes, want) {
		t.Errorf("task outcomes = %v, want %v", outcomes, want)
	}
	if r := p.Tasks[17].Rows; len(r) != 1 || r[0].Kind != "note" || !strings.HasPrefix(r[0].Label, "Notification Center") {
		t.Errorf("a \"-\" row = %+v", r)
	}
	if p.Summary.Heading != "Dry Run Complete, No Changes Made" {
		t.Errorf("heading = %q", p.Summary.Heading)
	}

	// Real-run wording and junk must not break it.
	q := parseOptimizeReport("Optimize\n➤ Network Cache Refresh\n  ✓ DNS cache refreshed\n➤ Odd\n  ??? unknown\n")
	failed := parseOptimizeReport("➤ Disk Health\n  ○ checked\n  • outcome: failed\n")
	if failed.Tasks[0].State != "attention" || failed.Tasks[0].Outcome != "failed" {
		t.Errorf("failed task = %+v", failed.Tasks[0])
	}
	// An engine that does not print outcomes: the icons decide.
	if old := parseOptimizeReport("➤ A\n  ○ x\n"); old.Tasks[0].State != "planned" {
		t.Errorf("without an outcome = %+v", old.Tasks[0])
	}
	if len(q.Tasks) != 2 || q.Tasks[0].State != "ok" || q.Tasks[1].State != "unknown" || q.WouldApply != -1 {
		t.Errorf("loose optimize = %+v", q)
	}
	if empty := parseOptimizeReport(""); empty.Tasks == nil || empty.Outcomes == nil {
		t.Errorf("empty optimize has nil fields")
	}
}

func TestParsePurgeReport(t *testing.T) {
	home := fakeHome(t, "")
	report := fakeEngineOutput(t, home, "purge", "--dry-run")
	// The engine reports folders it could not measure on stderr.
	stderr := "Found 2 project directories, saved to config\n◎ Could not measure ~/www/test-project/node_modules; skipped\n"
	p := previewKinds["purge"].parse(report, stderr).(PurgePreview)
	if len(p.Rows) != 7 {
		t.Fatalf("rows = %+v", p.Rows)
	}
	if r := p.Rows[0]; r.Kind != "item" || r.Path != "~/www/shop/node_modules" || r.Bytes != 412_600_000 {
		t.Errorf("first row = %+v", r)
	}
	if r := p.Rows[5]; r.Kind != "skipped" || r.Path != "~/www/busy/dist" || !strings.HasPrefix(r.Reason, "in use") {
		t.Errorf("skipped row = %+v", r)
	}
	if r := p.Rows[6]; r.Kind != "skipped" || r.Path != "~/www/test-project/node_modules" {
		t.Errorf("unmeasured row = %+v", r)
	}
	if p.WouldFree != "5.66GB" || p.Items != 5 || len(p.Other) != 0 {
		t.Errorf("summary: %q, %d items, other %q", p.WouldFree, p.Items, p.Other)
	}

	// Folders whose size is unknown make the total too low.
	u := parsePurgeReport("✓ [DRY RUN] ~/dev/huge, unknown\n\n" + strings.Repeat("=", 70) + "\nDry run complete - no changes made\nWould free approximately: 0B + 2 unmeasured | Items: 2 | Free: 1.00GB\n" + strings.Repeat("=", 70) + "\n")
	if u.Unmeasured != 2 || u.Items != 2 || u.FreeBytes != 0 || u.Rows[0].Size != "unknown" {
		t.Errorf("unmeasured purge = %+v", u)
	}
	// Project folders that could not be scanned.
	k := parsePurgeReport("Purge Project Artifacts\n\n◎ Skipped 12 project scan roots because scanning did not complete:\n  ~/My Code (status 124)\n  and 11 more\nRe-run with 'vole purge --debug' to inspect the scan failure.\n\nNo artifacts found in the completed project scans\n")
	if !reflect.DeepEqual(k.SkippedRoots, []string{"~/My Code", "and 11 more"}) || len(k.Other) != 1 || len(k.Rows) != 0 {
		t.Errorf("skipped roots = %+v", k)
	}
	// The engine names itself by its full path when `vole` is not on PATH. A
	// command to type is no help on the page.
	const cli = `/Applications/My\ Apps/Vole.app/Contents/Resources/engine/vole`
	k = parsePurgeReport("◎ Skipped 1 project scan root because scanning did not complete:\n  ~/dev (status 124)\nRe-run with '" + cli + " purge --debug' to inspect the scan failure.\n")
	if len(k.SkippedRoots) != 1 || len(k.Other) != 0 {
		t.Errorf("skipped root with a full path = %+v", k)
	}
	for _, name := range []string{"vole", cli} {
		m := parsePurgeReport("Purge Project Artifacts\n\n◎ Scan folder not found: ~/a. b, ~/nope. Run " + name + " purge --paths to fix.\n")
		if !reflect.DeepEqual(m.Other, []string{"Scan folder not found: ~/a. b, ~/nope. The folders to scan are listed in ~/.config/vole/purge_paths"}) {
			t.Errorf("missing scan folder = %q", m.Other)
		}
	}
	// Lines from lib/clean/project.sh that are not rows stay visible.
	q := parsePurgeReport("Purge Project Artifacts\n\n✓ No old project artifacts to clean\n\n")
	if len(q.Rows) != 0 || !reflect.DeepEqual(q.Other, []string{"No old project artifacts to clean"}) {
		t.Errorf("empty purge = %+v", q)
	}
	// A path with a comma and parentheses.
	r := parsePurgeReport("✓ [DRY RUN] ~/dev/a, b (old)/target, 1.5MB\n◎ Skipped ~/x (y)/dist (activity changed after review)\n")
	if len(r.Rows) != 2 || r.Rows[0].Path != "~/dev/a, b (old)/target" || r.Rows[1].Path != "~/x (y)/dist" {
		t.Errorf("odd paths = %+v", r.Rows)
	}
}

func TestParseInstallerReport(t *testing.T) {
	home := fakeHome(t, "")
	p := parseInstallerReport(fakeEngineOutput(t, home, "installer", "--dry-run"))
	if len(p.Rows) != 5 || len(p.Other) != 0 {
		t.Fatalf("rows = %+v other = %q", p.Rows, p.Other)
	}
	if r := p.Rows[1]; r.Name != "Docker Desktop Installer 4.30.0 (Apple Silicon).dmg" || r.Size != "612.4MB" {
		t.Errorf("a name wider than its column = %+v", r)
	}
	if r := p.Rows[2]; r.Name != "My App Installer.dmg" || r.Size != "182.4MB" || r.Source != "Desktop" {
		t.Errorf("row = %+v", r)
	}
	if p.RowBytes != 2_940_000_000+612_400_000+182_400_000+48_000_000+9_500_000 {
		t.Errorf("bytes = %d", p.RowBytes)
	}
	if n := parseInstallerReport("  ! important.dmg          1.0MB | Downloads\n"); len(n.Rows) != 1 || n.Rows[0].Name != "! important.dmg" {
		t.Errorf("a name that starts like an icon = %+v", n)
	}
	q := parseInstallerReport("○ DRY RUN MODE, No installer files will be removed\n\n\n✓ No installer files to clean\n\n")
	if !q.None || len(q.Rows) != 0 || len(q.Other) != 0 {
		t.Errorf("none = %+v", q)
	}
	r := parseInstallerReport("Installer scan incomplete; no files selected (/Users/x/Downloads)\n")
	if len(r.Rows) != 0 || len(r.Other) != 1 {
		t.Errorf("failure text = %+v", r)
	}
}

func TestHeaderOf(t *testing.T) {
	if name, ok := headerOf("\x1b[1;35m➤ Developer tools\x1b[0m"); !ok || name != "Developer tools" {
		t.Errorf("coloured header = %q, %v", name, ok)
	}
	for _, line := range []string{"  ○ npm cache · 1KB dry", "➤", "  ➤ indented", "Clean Your Mac", ""} {
		if _, ok := headerOf(line); ok {
			t.Errorf("%q was taken for a header", line)
		}
	}
}
