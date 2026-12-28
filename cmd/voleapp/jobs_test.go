package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestExpectedSections(t *testing.T) {
	dir := testEngine(t).Dir
	intel, arm := expectedSections("clean", dir, "amd64"), expectedSections("clean", dir, "arm64")
	if len(intel) != 13 || intel[0] != "User essentials" || slices.Contains(intel, "Apple Silicon updates") {
		t.Errorf("sections on Intel = %q", intel)
	}
	if len(arm) != 14 || arm[9] != "Apple Silicon updates" || slices.Contains(arm, "System") {
		t.Errorf("sections on Apple silicon = %q", arm)
	}
	// The real engine's files must keep the shape the app reads.
	real := filepath.Join("..", "..")
	if got := expectedSections("clean", real, "arm64"); !slices.Equal(got, arm) {
		t.Errorf("real clean sections = %q, the fake's = %q", got, arm)
	}
	if got, fake := expectedSections("optimize", real, ""), expectedSections("optimize", dir, ""); len(got) == 0 || !slices.Equal(got, fake) {
		t.Errorf("real optimize tasks = %q, the fake's = %q", got, fake)
	}
	if got := expectedSections("purge", dir, ""); got != nil {
		t.Errorf("purge = %q", got)
	}
}

func TestCompletePreviews(t *testing.T) {
	a := newApp(t, "")
	for kind, exit := range map[string]int{"clean": 0, "optimize": 0, "installer": 0} {
		st := a.preview(kind)
		if st.State != "done" || !st.Result.Complete || st.Result.Problem != "" || st.Result.ExitCode != exit {
			t.Errorf("%s = %+v / %+v", kind, st, st.Result)
		}
	}
	st := a.preview("clean")
	if st.Seen != 14 || st.Total != 14 || !slices.Equal(st.Result.Sections, expectedSections("clean", a.srv.engine.Dir, runtime.GOARCH)) {
		t.Errorf("clean progress = %d of %d, sections %q", st.Seen, st.Total, st.Result.Sections)
	}
	// Folders in use are kept and listed with the reason. The engine ends
	// with 1, but the scan did reach its end.
	st = a.preview("purge")
	if st.State != "done" || !st.Result.Complete || st.Result.ExitCode != 1 {
		t.Errorf("purge = %+v / %+v", st, st.Result)
	}
	// "Nothing found" is a complete result as well.
	setFake(t, a.home, "empty=1\n")
	for _, kind := range []string{"clean", "purge", "installer"} {
		if st := a.preview(kind); st.State != "done" || !st.Result.Complete {
			t.Errorf("empty %s = %+v / %+v", kind, st, st.Result)
		}
	}
	// A failed task ends optimize with 1, but its report is whole: refusing
	// it would lock out everybody with one broken task.
	setFake(t, a.home, "taskfail=1\n")
	if st := a.preview("optimize"); st.State != "done" || !st.Result.Complete || st.Result.ExitCode != 1 {
		t.Errorf("optimize with a failed task = %+v / %+v", st, st.Result)
	}
}

// A scan that did not reach its end is never shown as "nothing found" and can
// never be confirmed.
func TestUnfinishedPreviews(t *testing.T) {
	cases := []struct{ setting, kind, state, text string }{
		{"cut=clean", "clean", "done", "“Browsers” took too long"},
		{"die=clean", "clean", "done", "“Browsers” stopped early"},
		{"die=optimize", "optimize", "done", "“Broken Config Repair” stopped early"},
		{"cut=optimize", "optimize", "failed", "Failed to collect system health data"},
		{"cut=purge", "purge", "failed", "could not be scanned: ~/Projects, ~/www"},
		{"cut=installer", "installer", "failed", "Vole could not look through ~/Downloads, so no list was made."},
	}
	for _, c := range cases {
		a := newApp(t, c.setting+"\n")
		st := a.preview(c.kind)
		if st.State != c.state || st.Result == nil || st.Result.Complete || !strings.Contains(st.Result.Problem, c.text) {
			t.Errorf("%s: %+v / %+v", c.setting, st, st.Result)
			continue
		}
		if st.State == "failed" && st.Error != st.Result.Problem {
			t.Errorf("%s: error %q, problem %q", c.setting, st.Error, st.Result.Problem)
		}
		if strings.HasPrefix(st.Error, iconError) {
			t.Errorf("%s: the error keeps the engine's icon: %q", c.setting, st.Error)
		}
		if _, release, why := a.srv.jobs.ClaimPreview(c.kind, st.ID); release != nil || why == "" {
			t.Errorf("%s: an unfinished preview could be confirmed", c.setting)
		}
	}
}

func TestJudgePreview(t *testing.T) {
	head := "Dry run complete - no changes made"
	rows := []ReportSection{{Name: "Browsers"}}
	full := "vole: line 3: echo: write error: No space left on device\n"
	cases := []struct {
		name    string
		res     RunResult
		parsed  any
		problem string
	}{
		{"complete", RunResult{}, CleanPreview{Summary: ReportSummary{Heading: head}}, ""},
		{"no summary, exit 0", RunResult{}, CleanPreview{Sections: rows, ItemRows: 1}, "“Browsers” stopped early"},
		{"cancelled", RunResult{ExitCode: 124}, CleanPreview{Sections: rows, Summary: ReportSummary{Heading: "Dry run cancelled"}}, "took too long"},
		{"report too long", RunResult{Truncated: true}, CleanPreview{Summary: ReportSummary{Heading: head}}, "too long to read"},
		{"disk full", RunResult{ExitCode: 1, Stderr: []byte(full)}, CleanPreview{}, "disk is full"},
		{"silent", RunResult{ExitCode: 1}, InstallerPreview{}, "stopped before the scan finished"},
		{"installer without a word, exit 2", RunResult{ExitCode: 2}, InstallerPreview{}, "stopped before"},
		{"purge, one project folder unreadable", RunResult{ExitCode: 1}, PurgePreview{SkippedRoots: []string{"~/a"}, Rows: []PurgeRow{{Kind: "skipped"}}}, "could not be scanned: ~/a"},
		{"purge, nothing explained", RunResult{ExitCode: 1}, PurgePreview{Rows: []PurgeRow{{Kind: "item"}}}, "could not be checked"},
		{"purge, killed", RunResult{ExitCode: -1}, PurgePreview{Rows: []PurgeRow{{Kind: "skipped"}}}, "could not be checked"},
		{"optimize, exit 1, no summary", RunResult{ExitCode: 1}, OptimizePreview{Tasks: []OptimizeTask{{Name: "X"}}}, "“X” stopped early"},
	}
	for _, c := range cases {
		got, _ := judgePreview(&c.res, c.parsed)
		if (got == "") != (c.problem == "") || !strings.Contains(got, c.problem) {
			t.Errorf("%s: problem = %q, want %q", c.name, got, c.problem)
		}
	}
}

// Go's monotonic clock stands still while a Mac sleeps, so the age of a
// preview has to come from the wall clock.
func TestPreviewAgeIsWallClockTime(t *testing.T) {
	a := newApp(t, "")
	st := a.preview("clean")
	j := a.srv.jobs.jobs["clean"]
	if s := j.finished.String(); strings.Contains(s, "m=") {
		t.Errorf("the finish time keeps a monotonic reading: %s", s)
	}
	for _, c := range []struct {
		finished time.Time
		ok       bool
	}{
		{time.Now().Add(-10 * time.Hour).Round(0), false},
		{time.Now().Add(time.Hour).Round(0), false}, // the clock was set back
		{time.Now().Add(-time.Minute).Round(0), true},
	} {
		a.srv.jobs.mu.Lock()
		j.finished = c.finished
		a.srv.jobs.mu.Unlock()
		if age := a.srv.jobs.Snapshot("clean").AgeMs; age < 0 {
			t.Errorf("age_ms = %d", age)
		}
		_, release, why := a.srv.jobs.ClaimPreview("clean", st.ID)
		if (release != nil) != c.ok {
			t.Errorf("finished %v: %q", c.finished, why)
		}
	}
}

func TestCleanListEndsAtAWholeLine(t *testing.T) {
	home := t.TempDir()
	p := cleanListPath(home)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	b.WriteString("=== Browsers ===\n")
	for i := 0; b.Len() < 2<<20+100; i++ {
		fmt.Fprintf(&b, "/Users/me/Library/Caches/folder-%08d/end\n", i)
	}
	if err := os.WriteFile(p, []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	list := readCleanList(home, time.Now())
	if list == nil || !list.Truncated || !strings.HasSuffix(list.Text, "/end\n") {
		t.Fatalf("list = %+v", list)
	}
}

// While a scan runs, the page gets every area from the first moment and what
// was found in the finished ones, never a half-read section.
func TestRunningPreviewReportsItsAreas(t *testing.T) {
	a := newApp(t, "delay=0.15\n")
	var st JobStatus
	a.call(http.MethodPost, "/api/preview/clean/start", nil, &st)
	if len(st.Sections) == 0 || st.Total != len(st.Sections) {
		t.Fatalf("at the start: %d sections, total %d", len(st.Sections), st.Total)
	}
	seen := false
	for deadline := time.Now().Add(20 * time.Second); st.State == "running" && time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if st.Seen > 1 {
			var soFar CleanPreview
			body, err := json.Marshal(st.Parsed)
			if err != nil || json.Unmarshal(body, &soFar) != nil {
				t.Fatalf("parsed so far: %s", body)
			}
			if len(soFar.Sections) != st.Seen-1 {
				t.Fatalf("%d areas begun, %d reported as finished", st.Seen, len(soFar.Sections))
			}
			for _, sec := range soFar.Sections {
				if sec.Name == st.Activity {
					t.Fatalf("%q is reported while it is still running", sec.Name)
				}
			}
			seen = true
		}
		st = JobStatus{}
		a.call(http.MethodGet, "/api/preview/clean", nil, &st)
	}
	if !seen || st.State != "done" || st.Parsed != nil {
		t.Errorf("seen %v, state %s, leftover %v", seen, st.State, st.Parsed)
	}
}
