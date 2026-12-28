package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

// A preview is one of the engine's dry runs. They can take minutes, so each
// runs as a job the page polls: it survives a reload, reports what it is
// doing right now, and can be cancelled. There is at most one job per kind.

type previewSpec struct {
	args    []string // the fixed engine invocation
	timeout time.Duration
	parse   func(stdout, stderr string) any
}

var previewKinds = map[string]previewSpec{
	"clean": {
		args:    []string{"clean", "--dry-run"},
		timeout: 30 * time.Minute,
		parse:   func(t, _ string) any { return parseCleanReport(t) },
	},
	"optimize": {
		args:    []string{"optimize", "--dry-run"},
		timeout: 15 * time.Minute,
		parse:   func(t, _ string) any { return parseOptimizeReport(t) },
	},
	"purge": {
		args:    []string{"purge", "--dry-run"},
		timeout: 20 * time.Minute,
		parse:   func(t, e string) any { return parsePurgeReport(t + "\n" + purgeStderrRows(e)) },
	},
	"installer": {
		args:    []string{"installer", "--dry-run"},
		timeout: 10 * time.Minute,
		parse:   func(t, _ string) any { return parseInstallerReport(t) },
	},
}

// PreviewResult is a finished dry run.
type PreviewResult struct {
	ExitCode int `json:"exit_code"`
	// Complete says the engine reached the end of its scan. An incomplete
	// list is shown with Problem, a sentence for the person, and can never be
	// confirmed.
	Complete bool   `json:"complete"`
	Problem  string `json:"problem,omitempty"`
	// Sections are the names this run was expected to visit, in order; empty
	// when the engine does not say. clean and optimize only.
	Sections   []string   `json:"sections,omitempty"`
	DurationMs int64      `json:"duration_ms"`
	Report     string     `json:"report"` // the engine's text, cleaned of terminal codes
	Truncated  bool       `json:"truncated"`
	Stderr     string     `json:"stderr,omitempty"`
	Parsed     any        `json:"parsed"`
	List       *CleanList `json:"list,omitempty"` // clean only
}

// CleanList is the detailed list file the clean dry run writes.
type CleanList struct {
	Path      string             `json:"path"`
	Sections  []CleanListSection `json:"sections"`
	Text      string             `json:"text"`
	Truncated bool               `json:"truncated"`
}

// JobStatus is what the page sees.
type JobStatus struct {
	ID       uint64 `json:"id"` // names this run; a confirmation must quote it
	Kind     string `json:"kind"`
	State    string `json:"state"` // idle, running, done, failed, cancelled
	Activity string `json:"activity,omitempty"`
	Seen     int    `json:"seen"`  // sections or tasks reported so far
	Total    int    `json:"total"` // 0 when unknown
	// While clean or optimize runs: the names it should visit, in order, and
	// what the report says about the ones already finished, so the page can
	// tick them off with what was found.
	Sections  []string       `json:"sections,omitempty"`
	Parsed    any            `json:"parsed,omitempty"`
	ElapsedMs int64          `json:"elapsed_ms"`
	Error     string         `json:"error,omitempty"`
	AgeMs     int64          `json:"age_ms"` // time since it finished
	Result    *PreviewResult `json:"result,omitempty"`
}

type job struct {
	status   JobStatus
	started  time.Time
	finished time.Time
	used     bool // its action was handed to Terminal; scan again before the next
	cancel   context.CancelFunc
	id       uint64
	expected []string // section or task names this run should visit
	lists    scanLists
}

// age is the wall-clock time since the job finished. Round(0) drops Go's
// monotonic reading, which stands still while a Mac sleeps: without it a scan
// from last night would count as minutes old in the morning. It is negative
// when the clock was set back.
func (j *job) age() time.Duration {
	return time.Now().Round(0).Sub(j.finished.Round(0))
}

type jobManager struct {
	srv  *Server
	mu   sync.Mutex
	jobs map[string]*job
	seq  uint64
	shut bool // CancelAll ran: the app is quitting and starts nothing new
	wg   sync.WaitGroup
}

func newJobManager(srv *Server) *jobManager {
	return &jobManager{srv: srv, jobs: map[string]*job{}}
}

func (m *jobManager) snapshotLocked(kind string) JobStatus {
	j := m.jobs[kind]
	if j == nil {
		return JobStatus{Kind: kind, State: "idle"}
	}
	st := j.status
	st.ID = j.id
	if st.State == "running" {
		st.ElapsedMs = time.Since(j.started).Milliseconds()
	} else if !j.finished.IsZero() {
		st.AgeMs = max(0, j.age().Milliseconds())
	}
	return st
}

// Snapshot returns the current state of a kind's job.
func (m *jobManager) Snapshot(kind string) JobStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.snapshotLocked(kind)
}

// Start begins a dry run, or returns the one already running.
func (m *jobManager) Start(kind string) JobStatus {
	spec := previewKinds[kind]
	m.mu.Lock()
	if m.shut {
		m.mu.Unlock()
		return JobStatus{Kind: kind, State: "failed", Error: errQuitting}
	}
	if j := m.jobs[kind]; j != nil && j.status.State == "running" {
		defer m.mu.Unlock()
		return m.snapshotLocked(kind)
	}
	// A job outlives the request that started it; its cancel function is
	// kept in the job and called by Cancel, CancelAll or at the end of run.
	ctx, cancel := context.WithCancel(context.Background()) // #nosec G118 -- see above
	m.seq++
	j := &job{
		status:  JobStatus{Kind: kind, State: "running"},
		started: time.Now(),
		cancel:  cancel,
		id:      m.seq,
		// Read before the engine does: a change in between is then noticed.
		lists: readScanLists(kind, m.srv.home),
	}
	j.expected = expectedSections(kind, m.srv.engine.Dir, runtime.GOARCH)
	j.status.Total = len(j.expected)
	j.status.Sections = j.expected
	m.jobs[kind] = j
	snap := m.snapshotLocked(kind)
	m.wg.Go(func() { m.run(ctx, kind, spec, j) })
	m.mu.Unlock()
	return snap
}

func (m *jobManager) run(ctx context.Context, kind string, spec previewSpec, j *job) {
	defer j.cancel()
	var soFar strings.Builder // onLine is called from one goroutine
	onLine := func(line string) {
		name, ok := headerOf(line)
		var finished any
		if ok && len(j.expected) > 0 {
			finished = spec.parse(cleanText(soFar.String()), "")
		}
		if len(j.expected) > 0 && soFar.Len() < 1<<20 {
			soFar.WriteString(line + "\n")
		}
		if !ok {
			return
		}
		m.mu.Lock()
		j.status.Parsed = finished
		j.status.Activity = name
		j.status.Seen++
		// A section that depends on the Mac (sudo is still valid, say) was
		// not counted beforehand; count it now so "n of m" stays true.
		if j.status.Total > 0 && !slices.Contains(j.expected, name) {
			j.status.Total++
		}
		m.mu.Unlock()
	}
	res, err := m.srv.engine.Run(ctx, RunOptions{Timeout: spec.timeout, OnLine: onLine, Getenv: m.srv.getenv}, spec.args...)

	final := JobStatus{Kind: kind}
	m.mu.Lock()
	final.Seen, final.Total = j.status.Seen, j.status.Total
	m.mu.Unlock()
	final.ElapsedMs = time.Since(j.started).Milliseconds()

	switch {
	case errors.Is(err, context.Canceled):
		final.State = "cancelled"
	case err != nil:
		final.State = "failed"
		final.Error = err.Error()
	default:
		report := cleanText(string(res.Stdout))
		stderr := cleanText(string(res.Stderr))
		if len(stderr) > 4000 {
			stderr = stderr[:4000]
		}
		parsed := spec.parse(report, cleanText(string(res.Stderr)))
		problem, hasRows := judgePreview(res, parsed)
		if problem != "" && !hasRows {
			// Nothing to review: an empty list would read as "nothing found".
			final.State = "failed"
			final.Error = problem
			if strings.TrimSpace(report) == "" {
				break
			}
		} else {
			final.State = "done"
		}
		final.Result = &PreviewResult{
			ExitCode:   res.ExitCode,
			Complete:   problem == "",
			Problem:    problem,
			Sections:   j.expected,
			DurationMs: res.Duration.Milliseconds(),
			Report:     report,
			Truncated:  res.Truncated,
			Stderr:     stderr,
			Parsed:     parsed,
		}
		if kind == "clean" && final.State == "done" {
			final.Result.List = readCleanList(m.srv.home, j.started)
		}
	}

	m.mu.Lock()
	j.finished = time.Now().Round(0) // wall clock, see age
	if m.jobs[kind] == j {
		j.status = final
	}
	m.mu.Unlock()
}

// confirmable reports whether this is a finished, unused preview younger than
// previewMaxAge. The message says what to do when not. Call with m.mu held.
func (j *job) confirmable() (bool, string) {
	if j == nil || j.status.State != "done" || j.status.Result == nil {
		return false, "Scan first: nothing has been previewed yet."
	}
	if j.used {
		return false, "This list was already used. Scan again to see what is left."
	}
	if !j.status.Result.Complete {
		return false, "The scan did not finish, so its list cannot be confirmed. Scan again."
	}
	if age := j.age(); age < 0 || age > previewMaxAge {
		return false, "This preview is old. Scan again to see what would change now."
	}
	return true, ""
}

// ClaimPreview takes the preview the person confirmed, so it can be used only
// once: checking and marking happen under one lock, and two requests at the
// same moment cannot both get it. id must be the run that was on screen; a
// newer scan (from another tab, say) is not what the person agreed to, and
// neither is a list made before the keep list was edited.
// release gives it back when Terminal could not be opened.
func (m *jobManager) ClaimPreview(kind string, id uint64) (res *PreviewResult, release func(), why string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	j := m.jobs[kind]
	if ok, why := j.confirmable(); !ok {
		return nil, nil, why
	}
	if j.id != id {
		return nil, nil, "There is a newer scan than the list you confirmed. Look at the new list first."
	}
	if why := readScanLists(kind, m.srv.home).changedSince(j.lists); why != "" {
		return nil, nil, why
	}
	j.used = true
	return j.status.Result, func() {
		m.mu.Lock()
		j.used = false
		m.mu.Unlock()
	}, ""
}

// Running reports whether any dry run is still going.
func (m *jobManager) Running() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, j := range m.jobs {
		if j.status.State == "running" {
			return true
		}
	}
	return false
}

// Cancel stops a running job.
func (m *jobManager) Cancel(kind string) JobStatus {
	m.mu.Lock()
	j := m.jobs[kind]
	if j != nil && j.status.State == "running" {
		j.cancel()
	}
	m.mu.Unlock()
	return m.Snapshot(kind)
}

// CancelAll stops every running job and waits briefly for them to end.
func (m *jobManager) CancelAll() {
	m.mu.Lock()
	m.shut = true
	for _, j := range m.jobs {
		j.cancel()
	}
	m.mu.Unlock()
	done := make(chan struct{})
	go func() { m.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(6 * time.Second):
	}
}

// cleanListPath is the one place the clean dry run writes its detailed list
// (bin/clean.sh CLEAN_PREVIEW_FINAL_FILE). It is a fixed path: the path the
// report prints is never followed.
func cleanListPath(home string) string {
	return filepath.Join(home, ".config", "vole", "clean-list.txt")
}

// readCleanList returns the list file if this run wrote it.
func readCleanList(home string, since time.Time) *CleanList {
	if home == "" {
		return nil
	}
	p := cleanListPath(home)
	info, err := os.Lstat(p)
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	if info.ModTime().Before(since.Add(-2 * time.Second)) {
		return nil // left over from an earlier run
	}
	const limit = 2 << 20
	f, err := os.Open(p)
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	buf := make([]byte, limit+1)
	n, _ := readFull(f, buf)
	truncated := n > limit
	if truncated {
		// End at a whole line: a path cut short looks like another folder.
		n = bytes.LastIndexByte(buf[:limit], '\n') + 1
	}
	text := cleanText(string(buf[:n]))
	return &CleanList{Path: p, Sections: parseCleanList(text), Text: text, Truncated: truncated}
}

func readFull(f *os.File, buf []byte) (int, error) {
	total := 0
	for total < len(buf) {
		n, err := f.Read(buf[total:])
		total += n
		if err != nil {
			return total, err
		}
	}
	return total, nil
}

var (
	// One _optimize_catalog_register call per task; the third argument is
	// the name the report prints. The real file breaks the call over lines.
	catalogRegisterRe = regexp.MustCompile(`(?m)^_optimize_catalog_register\s+[A-Za-z_]\w*\s+\w+(?:\s|\\\n)+"([^"\n]+)"`)
	cleanSectionsRe   = regexp.MustCompile(`(?m)^(?:readonly )?CLEAN_SECTION_NAMES=\(\n((?:\s*"[^"\n]+"\n)+)\)`)
	quotedNameRe      = regexp.MustCompile(`"([^"\n]+)"`)
)

// expectedSections returns the names a dry run will print as headers, read
// from the engine's own lists: the optimize catalog and clean's section
// names. They are only used to draw progress and to tell the page what was
// expected; nil means unknown.
func expectedSections(kind, engineDir, arch string) []string {
	switch kind {
	case "optimize":
		return optimizeTaskNames(engineDir)
	case "clean":
		m := cleanSectionsRe.FindStringSubmatch(readEngineFile(engineDir, "bin", "clean.sh"))
		if m == nil {
			return nil
		}
		var names []string
		for _, q := range quotedNameRe.FindAllStringSubmatch(m[1], -1) {
			// The app never has administrator rights, and only Macs with
			// Apple silicon have the Rosetta section.
			if q[1] == "System" || (q[1] == "Apple Silicon updates" && arch != "arm64") {
				continue
			}
			names = append(names, q[1])
		}
		return names
	}
	return nil
}

// optimizeTaskNames reads the engine's optimize catalog
// (lib/optimize/catalog.sh).
func optimizeTaskNames(engineDir string) []string {
	var names []string
	for _, m := range catalogRegisterRe.FindAllStringSubmatch(readEngineFile(engineDir, "lib", "optimize", "catalog.sh"), 201) {
		names = append(names, m[1])
	}
	if len(names) > 200 {
		return nil
	}
	return names
}

// readEngineFile returns one of the engine's own scripts, "" when it is not
// there or absurdly large.
func readEngineFile(engineDir string, rel ...string) string {
	if engineDir == "" {
		return ""
	}
	p := filepath.Join(append([]string{engineDir}, rel...)...)
	if info, err := os.Stat(p); err != nil || info.Size() > 1<<20 {
		return ""
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	return string(data)
}

// installerCutRe finds the folder a stopped installer scan names on stderr
// (perform_installers in bin/installer.sh).
var installerCutRe = regexp.MustCompile(`no files selected \((.+)\)`)

// judgePreview decides whether a dry run reached its end and whether it found
// anything to list. problem is "" for a complete run; otherwise it is a
// sentence for the person. The exit code alone is not enough: optimize ends
// with 1 when one task failed inside a complete report, and purge when it kept
// a folder in use. The report's closing summary is the proof.
func judgePreview(res *RunResult, parsed any) (problem string, hasRows bool) {
	complete := res.ExitCode == 0
	cause := ""
	switch p := parsed.(type) {
	case CleanPreview:
		hasRows = p.ItemRows > 0
		complete = complete && strings.HasPrefix(p.Summary.Heading, "Dry run complete")
		if n := len(p.Sections); n > 0 {
			cause = stoppedAt(p.Sections[n-1].Name, res.ExitCode)
		}
	case OptimizePreview:
		hasRows = len(p.Tasks) > 0
		complete = (complete || res.ExitCode == 1) && strings.HasPrefix(p.Summary.Heading, "Dry Run Complete")
		if n := len(p.Tasks); n > 0 {
			cause = stoppedAt(p.Tasks[n-1].Name, res.ExitCode)
		}
	case PurgePreview:
		hasRows = len(p.Rows) > 0
		kept := slices.ContainsFunc(p.Rows, func(r PurgeRow) bool { return r.Kind == "skipped" })
		switch {
		case len(p.SkippedRoots) > 0:
			cause = "Some project folders could not be scanned: " + strings.Join(p.SkippedRoots, ", ") + "."
		case bytes.Contains(res.Stderr, []byte("Project discovery was incomplete")):
			cause = "The search for project folders did not finish, so this list may be incomplete."
		case res.ExitCode == 1 && kept:
			// One folder in use is enough for this exit code. The scan did
			// reach its end, and the list says which folders stay and why.
			complete = true
		case p.Summary.Heading != "" || hasRows:
			cause = "Some folders could not be checked, so this list may be incomplete."
		}
	case InstallerPreview:
		hasRows = len(p.Rows) > 0
		complete = complete && (hasRows || p.None)
		if m := installerCutRe.FindSubmatch(res.Stderr); m != nil {
			cause = "Vole could not look through " + cleanText(string(m[1])) + ", so no list was made."
		}
	}
	if complete && !res.Truncated {
		return "", hasRows
	}
	firstErr := stripIcon(firstLine(res.Stderr))
	switch {
	case bytes.Contains(res.Stderr, []byte("No space left on device")):
		return "Your disk is full, so the scan could not finish. Free a little space and scan again.", hasRows
	case res.Truncated:
		return "The engine's report was too long to read to the end, so this list is incomplete.", hasRows
	case cause != "":
		return cause, hasRows
	case firstErr != "":
		return firstErr, hasRows
	}
	return "The engine stopped before the scan finished.", hasRows
}

// stoppedAt says where a clean or optimize run ended early.
func stoppedAt(name string, exitCode int) string {
	why := "stopped early"
	if exitCode == 124 { // the engine's status for a step that timed out
		why = "took too long"
	}
	return "The scan did not finish: “" + name + "” " + why + ", and what comes after it was not checked."
}
