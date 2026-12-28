package main

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The engine's dry runs print a report meant for people. These parsers turn
// that text into rows for the review lists. They are deliberately loose:
// a line they do not recognise is kept in an "other" bucket and shown as is,
// never dropped and never an error. Nothing parsed here is ever used to
// decide what a command does; actions are fixed commands (see terminal.go).

// The engine's row icons (lib/core/base.sh, "Icon Definitions").
const (
	iconArrow   = "➤" // section or task header
	iconDryRun  = "○" // "would do" row in a dry run
	iconSuccess = "✓"
	iconWarning = "◎"
	iconReview  = "⊙"
	iconError   = "☻"
	iconList    = "•"
	iconSub     = "↳"
	iconAdmin   = "⚙"
	iconBang    = "!" // Time Machine rows in lib/clean/system.sh; a warning
	iconDash    = "-" // a remark under an optimize task
)

var knownIcons = []string{iconArrow, iconDryRun, iconSuccess, iconWarning, iconReview, iconError, iconList, iconSub, iconAdmin, iconBang, iconDash}

var ansiRe = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]`)

// cleanText removes terminal escapes and control characters from engine
// output. NO_COLOR already turns colours off; this is the second line of
// defence, and it also applies carriage returns the way a terminal would
// (the text after the last one wins).
func cleanText(s string) string {
	s = strings.ToValidUTF8(s, "\uFFFD")
	s = ansiRe.ReplaceAllString(s, "")
	lines := strings.Split(s, "\n")
	for i, line := range lines {
		line = strings.TrimRight(line, "\r")
		if j := strings.LastIndexByte(line, '\r'); j >= 0 {
			line = line[j+1:]
		}
		lines[i] = strings.Map(func(r rune) rune {
			if r == '\t' {
				return ' '
			}
			if unicode.IsControl(r) {
				return -1
			}
			return r
		}, line)
	}
	return strings.Join(lines, "\n")
}

// splitIcon reports a line's indentation, its leading icon (if it is one of
// the engine's) and the rest of the text.
func splitIcon(line string) (indent int, icon, rest string) {
	trimmed := strings.TrimLeft(line, " ")
	indent = len(line) - len(trimmed)
	for _, ic := range knownIcons {
		if strings.HasPrefix(trimmed, ic) {
			after := trimmed[len(ic):]
			if after == "" || after[0] == ' ' {
				return indent, ic, strings.TrimSpace(after)
			}
		}
	}
	return indent, "", strings.TrimSpace(trimmed)
}

var dividerRe = regexp.MustCompile(`^={10,}$`)

// Units as bytes_to_human prints them (lib/core/base.sh: decimal, no space)
// plus the single-letter forms du prints in a few review rows.
var sizeRe = regexp.MustCompile(`(\d+(?:\.\d+)?)\s?(TB|GB|MB|KB|B|T|G|M|K)(\+?)(?:$|[^A-Za-z0-9])`)

var unitBytes = map[string]float64{
	"B": 1, "KB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12,
	"K": 1024, "M": 1024 * 1024, "G": 1024 * 1024 * 1024, "T": 1024 * 1024 * 1024 * 1024,
}

// findSize returns the first size written in text, as printed and in bytes.
func findSize(text string) (display string, bytes int64, ok bool) {
	m := sizeRe.FindStringSubmatch(text)
	if m == nil {
		return "", 0, false
	}
	n, err := strconv.ParseFloat(m[1], 64)
	if err != nil {
		return "", 0, false
	}
	b := n * unitBytes[m[2]]
	if b < 0 || b > 1e18 {
		return "", 0, false
	}
	return m[1] + m[2] + m[3], int64(math.Round(b)), true
}

// ReportRow is one line of a review list.
type ReportRow struct {
	// Kind: "item" (would be removed; the size may be unknown), "action" (a
	// step described in words, often a tool's own cleanup), "skipped" (kept, with the reason),
	// "review" (reported for the user, never removed), "warning", "ok",
	// "nothing", "note", "other".
	Kind   string   `json:"kind"`
	Label  string   `json:"label"`
	Detail string   `json:"detail,omitempty"`
	Size   string   `json:"size,omitempty"`
	Bytes  int64    `json:"bytes,omitempty"`
	Items  int      `json:"items,omitempty"`
	More   []string `json:"more,omitempty"` // indented lines under the row
}

// ReportSection is a group of rows under one header.
type ReportSection struct {
	Name  string      `json:"name"`
	Rows  []ReportRow `json:"rows"`
	Bytes int64       `json:"bytes"` // sum of the item and action rows
}

// ReportSummary is the block between the two "=====" dividers.
type ReportSummary struct {
	Heading string   `json:"heading"`
	Lines   []string `json:"lines"`
}

// rawSection is the structure shared by clean and optimize reports before
// either gives its rows a meaning.
type rawRow struct {
	icon string
	text string
	more []string
}

type rawSection struct {
	name string
	rows []rawRow
}

type rawReport struct {
	preamble []string // lines before the first header
	sections []rawSection
	summary  ReportSummary
	other    []string // lines after the sections that fit nowhere
}

// parseStructure splits a report into preamble, "➤" sections with their
// rows, the summary block and leftovers.
func parseStructure(text string) rawReport {
	var rep rawReport
	inSummary := false
	summaryDone := false
	var cur *rawSection
	for line := range strings.SplitSeq(cleanText(text), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		if dividerRe.MatchString(strings.TrimSpace(line)) {
			if inSummary {
				inSummary = false
				summaryDone = true
			} else if !summaryDone {
				inSummary = true
				cur = nil
			}
			continue
		}
		if inSummary {
			t := strings.TrimSpace(line)
			if rep.summary.Heading == "" {
				rep.summary.Heading = t
			} else {
				rep.summary.Lines = append(rep.summary.Lines, t)
			}
			continue
		}
		indent, icon, rest := splitIcon(line)
		switch {
		case indent == 0 && icon == iconArrow && rest != "":
			rep.sections = append(rep.sections, rawSection{name: rest})
			cur = &rep.sections[len(rep.sections)-1]
		case cur != nil && indent >= 4 && len(cur.rows) > 0:
			last := &cur.rows[len(cur.rows)-1]
			last.more = append(last.more, strings.TrimSpace(line))
		case cur != nil && indent >= 1 && icon == iconSub && len(cur.rows) > 0:
			last := &cur.rows[len(cur.rows)-1]
			last.more = append(last.more, rest)
		case cur != nil && indent >= 1:
			cur.rows = append(cur.rows, rawRow{icon: icon, text: rest})
		case cur == nil && !summaryDone && len(rep.sections) == 0:
			rep.preamble = append(rep.preamble, strings.TrimSpace(line))
		default:
			// An unindented line after a section has started, or anything
			// after the summary.
			cur = nil
			rep.other = append(rep.other, strings.TrimSpace(line))
		}
	}
	if rep.summary.Lines == nil {
		rep.summary.Lines = []string{}
	}
	return rep
}

// stripIcon removes a leading engine icon from a free-standing line.
func stripIcon(line string) string {
	_, _, rest := splitIcon(line)
	return rest
}

// splitDot splits "label · detail · detail" at the engine's separator.
func splitDot(text string) []string {
	parts := strings.Split(text, " · ")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}
	return parts
}

// ---------------------------------------------------------------- clean

// CleanPreview is the parsed form of `vole clean --dry-run`.
type CleanPreview struct {
	Sections       []ReportSection `json:"sections"`
	Notes          []string        `json:"notes"`
	Other          []string        `json:"other"`
	Summary        ReportSummary   `json:"summary"`
	Potential      string          `json:"potential"`       // "7.90GB+", from the summary
	PotentialBytes int64           `json:"potential_bytes"` // parsed from Potential
	Items          int             `json:"items"`           // from the summary
	RowBytes       int64           `json:"row_bytes"`       // sum of the item and action rows
	ItemRows       int             `json:"item_rows"`
	SkippedRows    int             `json:"skipped_rows"`
	ReviewRows     int             `json:"review_rows"`
}

var (
	// The last part of a row that would be removed: "SIZE dry", with an
	// optional lead ("214 items, ", "2 dirs, ", an external volume's name)
	// and an optional tail (", 1 skipped").
	dryTailRe = regexp.MustCompile(`^(?:(.+), )?(at least )?(\d\S*|unknown) dry(?:, (\d+ skipped))?$`)
	// The same without a size: "dry", "3 found dry".
	dryBareRe  = regexp.MustCompile(`^(?:(\d+) found )?dry$`)
	leadItemRe = regexp.MustCompile(`^(\d+) [a-z]+$`)
	// Rows without the " · " separator.
	wouldCleanAboutRe = regexp.MustCompile(`^Would clean (\d+) (.+?), about (\S+)$`)
	wouldCleanKeptRe  = regexp.MustCompile(`^(.+), would clean (\S+), (\d+ protected)$`)
	stubsRe           = regexp.MustCompile(`^(.+), (\d+) stubs dry$`)
	actionCountRe     = regexp.MustCompile(`^would (?:clean|remove|stop) (\d+)\b`)

	itemsRe        = regexp.MustCompile(`(\d+) items?\b`)
	cleanTitleRe   = regexp.MustCompile(`^(Clean Your Mac|Clean External Volume|Dry Run Mode\b.*)$`)
	summaryItemsRe = regexp.MustCompile(`· (\d+) items?\b`)
	// lib/clean/hints.sh: "vole purge", or this copy's full path when `vole`
	// is not on PATH, perhaps with "--include-empty".
	purgeCommandRe = regexp.MustCompile(`(?:/.*/)?vole purge(?: --include-empty)?`)
)

// classifyCleanRow gives one "  <icon> text" line of a clean report its kind.
// Shapes come from _safe_clean_impl in bin/clean.sh and the rows in
// lib/clean/*.sh.
func classifyCleanRow(r rawRow) ReportRow {
	row := ReportRow{Kind: "other", Label: r.text, More: r.more}
	parts := splitDot(r.text)
	label, detail := r.text, ""
	if len(parts) > 1 {
		label = parts[0]
		detail = strings.Join(parts[1:], " · ")
	}
	// The build output hint ends in a command to type; the page has its own
	// place for that.
	if label == "Build artifacts" {
		detail = purgeCommandRe.ReplaceAllString(detail, "see Build output")
	}
	lower := strings.ToLower(detail)
	keptWord := strings.Contains(lower, "skip") || strings.Contains(lower, "stopped") || strings.Contains(lower, "kept")

	switch r.icon {
	case iconDryRun:
		if classifyDryItem(&row, parts) {
			return row
		}
		row.Label, row.Detail = label, strings.TrimSuffix(detail, " dry")
		if strings.HasPrefix(lower, "would skip") {
			row.Kind = "skipped"
			return row
		}
		row.Kind = "action"
		if m := actionCountRe.FindStringSubmatch(lower); m != nil {
			row.Items, _ = strconv.Atoi(m[1])
		}
		// "would prune items older than 30 days (SIZE)" gives the size of the
		// whole cache, not of what goes; it stays in the detail only.
		if strings.HasPrefix(lower, "would prune") {
			return row
		}
		if disp, b, ok := findSize(detail); ok {
			row.Size, row.Bytes = disp, b
		}
	case iconSuccess:
		row.Label, row.Detail = label, detail
		switch {
		case r.text == "Nothing to clean":
			row.Kind = "nothing"
		case keptWord:
			row.Kind = "skipped"
		default:
			row.Kind = "ok"
		}
	case iconWarning, iconError, iconBang:
		row.Label, row.Detail = label, detail
		if keptWord || strings.HasPrefix(strings.ToLower(label), "skip") {
			row.Kind = "skipped"
		} else {
			row.Kind = "warning"
		}
	case iconReview:
		row.Kind = "review"
		row.Label, row.Detail = label, detail
		if disp, b, ok := findSize(detail); ok {
			row.Size, row.Bytes = disp, b
		}
	case iconList, iconAdmin, iconDash:
		row.Kind = "note"
		row.Label, row.Detail = label, detail
	}
	if row.Items == 0 {
		if m := itemsRe.FindStringSubmatch(detail); m != nil {
			row.Items, _ = strconv.Atoi(m[1])
		}
	}
	return row
}

// classifyDryItem fills row when a "○" line names something Vole itself would
// remove, in any of the wordings lib/clean/*.sh and bin/clean.sh use.
func classifyDryItem(row *ReportRow, parts []string) bool {
	setSize := func(text string) {
		row.Size = text
		if disp, b, ok := findSize(text); ok {
			row.Size, row.Bytes = disp, b
		}
	}
	if len(parts) == 1 {
		text := parts[0]
		if m := wouldCleanAboutRe.FindStringSubmatch(text); m != nil {
			row.Label = upperFirst(m[2])
			if m[2] == "item" || m[2] == "items" { // lib/clean/apps.sh, orphaned app data
				row.Label = "Data of removed apps"
			}
			row.Items, _ = strconv.Atoi(m[1])
			setSize(m[3])
		} else if m := wouldCleanKeptRe.FindStringSubmatch(text); m != nil {
			row.Label, row.Detail = m[1], m[3]
			setSize(m[2])
		} else if m := stubsRe.FindStringSubmatch(text); m != nil {
			row.Label = m[1]
			row.Items, _ = strconv.Atoi(m[2])
		} else {
			return false
		}
		row.Kind = "item"
		return true
	}

	last := parts[len(parts)-1]
	name := strings.Join(parts[:len(parts)-1], " · ")
	if m := dryBareRe.FindStringSubmatch(last); m != nil {
		row.Kind, row.Label = "item", name
		row.Items, _ = strconv.Atoi(m[1]) // 0 when there is no count
		return true
	}
	m := dryTailRe.FindStringSubmatch(last)
	if m == nil {
		return false
	}
	row.Kind, row.Label, row.Detail = "item", name, m[4]
	if n := leadItemRe.FindStringSubmatch(m[1]); n != nil {
		row.Items, _ = strconv.Atoi(n[1])
	} else if m[1] != "" { // the external volume's name
		row.Label += " · " + m[1]
	}
	setSize(m[3])
	if m[2] != "" {
		row.Size += "+"
	}
	return true
}

func upperFirst(s string) string {
	r, n := utf8.DecodeRuneInString(s)
	return string(unicode.ToUpper(r)) + s[n:]
}

// parseCleanReport parses the text of `vole clean --dry-run`.
func parseCleanReport(text string) CleanPreview {
	raw := parseStructure(text)
	out := CleanPreview{
		Sections: []ReportSection{},
		Notes:    []string{},
		Other:    []string{},
		Summary:  raw.summary,
	}
	for _, line := range raw.preamble {
		if cleanTitleRe.MatchString(line) {
			continue
		}
		note := stripIcon(line)
		if strings.HasPrefix(note, "System caches need sudo") {
			// The engine's hint is a command to type; the page is not the
			// place for that.
			note = "System caches are not in this preview; Terminal asks for your password to include them"
		}
		out.Notes = append(out.Notes, note)
	}
	for _, line := range raw.other {
		out.Other = append(out.Other, stripIcon(line))
	}
	for _, sec := range raw.sections {
		s := ReportSection{Name: sec.name, Rows: []ReportRow{}}
		for _, r := range sec.rows {
			row := classifyCleanRow(r)
			switch row.Kind {
			case "item":
				s.Bytes += row.Bytes
				out.RowBytes += row.Bytes
				out.ItemRows++
			case "action":
				// The engine totals these too, so a section that shows their
				// sizes must add them up.
				s.Bytes += row.Bytes
				out.RowBytes += row.Bytes
				out.ItemRows++
			case "skipped":
				out.SkippedRows++
			case "review":
				out.ReviewRows++
			}
			s.Rows = append(s.Rows, row)
		}
		out.Sections = append(out.Sections, s)
	}
	for _, line := range raw.summary.Lines {
		if rest, ok := strings.CutPrefix(line, "Potential space:"); ok {
			rest = strings.TrimSpace(rest)
			if disp, b, ok := findSize(rest); ok {
				out.Potential, out.PotentialBytes = disp, b
			}
			if m := summaryItemsRe.FindStringSubmatch(rest); m != nil {
				out.Items, _ = strconv.Atoi(m[1])
			}
		}
	}
	return out
}

// CleanListEntry is one path of the engine's detailed dry-run list.
type CleanListEntry struct {
	Path string `json:"path"`
	Note string `json:"note,omitempty"` // "1.20GB, 120 items"
}

// CleanListSection groups the list's paths the way the engine does.
type CleanListSection struct {
	Name    string           `json:"name"`
	Entries []CleanListEntry `json:"entries"`
}

// parseCleanList parses clean-list.txt (bin/clean.sh
// render_clean_preview_from_ledger): "=== Section ===" headers, then
// "path  # note" lines; "#" lines are comments.
func parseCleanList(text string) []CleanListSection {
	sections := []CleanListSection{}
	var cur *CleanListSection
	for line := range strings.SplitSeq(cleanText(text), "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		if strings.HasPrefix(t, "=== ") && strings.HasSuffix(t, " ===") && len(t) > 8 {
			sections = append(sections, CleanListSection{Name: strings.TrimSpace(t[4 : len(t)-4]), Entries: []CleanListEntry{}})
			cur = &sections[len(sections)-1]
			continue
		}
		if cur == nil {
			sections = append(sections, CleanListSection{Name: "Other", Entries: []CleanListEntry{}})
			cur = &sections[len(sections)-1]
		}
		entry := CleanListEntry{Path: t}
		if i := strings.LastIndex(t, "  # "); i >= 0 {
			entry.Path = strings.TrimSpace(t[:i])
			entry.Note = strings.TrimSpace(t[i+4:])
		}
		cur.Entries = append(cur.Entries, entry)
	}
	return sections
}

// ---------------------------------------------------------------- optimize

// OptimizeTask is one maintenance task of the preview.
type OptimizeTask struct {
	Name string `json:"name"`
	// State: "planned" (it would change something), "attention" (a warning
	// or failure that needs a person), "ok" (nothing to do, or it cannot run
	// here), "unknown".
	State string `json:"state"`
	// Outcome is the engine's own word for the result (lib/optimize/
	// outcomes.sh): applied, unchanged, skipped, unavailable, attention,
	// failed. Empty when the run stopped inside this task.
	Outcome string      `json:"outcome,omitempty"`
	Rows    []ReportRow `json:"rows"`
}

// OptimizePreview is the parsed form of `vole optimize --dry-run`.
type OptimizePreview struct {
	Tasks      []OptimizeTask `json:"tasks"`
	System     string         `json:"system"` // "18/32 GB RAM | 616/926 GB Disk | Uptime 6d"
	Notes      []string       `json:"notes"`
	Other      []string       `json:"other"`
	Summary    ReportSummary  `json:"summary"`
	WouldApply int            `json:"would_apply"` // -1 when the summary did not say
	Outcomes   map[string]int `json:"outcomes"`    // unchanged, skipped, unavailable, attention, failed
}

var (
	optimizeTitleRe = regexp.MustCompile(`^(Optimize|DRY RUN MODE\b.*)$`)
	wouldApplyRe    = regexp.MustCompile(`^Would apply (\d+) optimizations?`)
	taskOutcomeRe   = regexp.MustCompile(`^outcome: ([a-z]+)$`)
	outcomeRe       = regexp.MustCompile(`^(\d+) (unchanged|skipped|unavailable|need attention|failed)$`)
)

// outcomeStates maps the engine's outcome of a task to the page's state.
var outcomeStates = map[string]string{
	"applied":     "planned",
	"unchanged":   "ok",
	"skipped":     "ok",
	"unavailable": "ok",
	"attention":   "attention",
	"failed":      "attention",
}

// parseOptimizeReport parses the text of `vole optimize --dry-run`
// (bin/optimize.sh: announce_action headers, opt_msg rows, the summary).
func parseOptimizeReport(text string) OptimizePreview {
	raw := parseStructure(text)
	out := OptimizePreview{
		Tasks:      []OptimizeTask{},
		Notes:      []string{},
		Other:      []string{},
		Summary:    raw.summary,
		WouldApply: -1,
		Outcomes:   map[string]int{},
	}
	for _, line := range raw.preamble {
		plain := stripIcon(line)
		switch {
		case optimizeTitleRe.MatchString(plain):
		case strings.HasPrefix(plain, "System "):
			out.System = strings.TrimSpace(strings.TrimPrefix(plain, "System"))
		default:
			out.Notes = append(out.Notes, plain)
		}
	}
	for _, line := range raw.other {
		out.Other = append(out.Other, stripIcon(line))
	}
	for _, sec := range raw.sections {
		task := OptimizeTask{Name: sec.name, State: "unknown", Rows: []ReportRow{}}
		for _, r := range sec.rows {
			// The app asks the engine for this row (see engineEnv). The icons
			// cannot say it: in a dry run every message has the "○".
			if m := taskOutcomeRe.FindStringSubmatch(r.text); m != nil && r.icon == iconList {
				task.Outcome = m[1]
				continue
			}
			row := ReportRow{Label: r.text, More: r.more}
			switch r.icon {
			case iconDryRun:
				row.Kind = "planned"
				if task.State == "unknown" || task.State == "ok" {
					task.State = "planned"
				}
			case iconSuccess:
				row.Kind = "ok"
				if task.State == "unknown" {
					task.State = "ok"
				}
			case iconWarning, iconError, iconBang:
				row.Kind = "warning"
				task.State = "attention"
			case iconReview, iconList, iconAdmin, iconDash:
				row.Kind = "note"
			default:
				row.Kind = "other"
			}
			task.Rows = append(task.Rows, row)
		}
		if state, ok := outcomeStates[task.Outcome]; ok {
			task.State = state
		}
		out.Tasks = append(out.Tasks, task)
	}
	for _, line := range raw.summary.Lines {
		if m := wouldApplyRe.FindStringSubmatch(line); m != nil {
			out.WouldApply, _ = strconv.Atoi(m[1])
			continue
		}
		for part := range strings.SplitSeq(line, " | ") {
			if m := outcomeRe.FindStringSubmatch(strings.TrimSpace(part)); m != nil {
				key := m[2]
				if key == "need attention" {
					key = "attention"
				}
				out.Outcomes[key], _ = strconv.Atoi(m[1])
			}
		}
	}
	return out
}

// ---------------------------------------------------------------- purge

// PurgeRow is one build-output folder of the preview.
type PurgeRow struct {
	Kind   string `json:"kind"` // "item", "skipped", "other"
	Path   string `json:"path"`
	Size   string `json:"size,omitempty"`
	Bytes  int64  `json:"bytes,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// PurgePreview is the parsed form of `vole purge --dry-run`.
type PurgePreview struct {
	Rows      []PurgeRow    `json:"rows"`
	Other     []string      `json:"other"`
	Summary   ReportSummary `json:"summary"`
	WouldFree string        `json:"would_free"`
	FreeBytes int64         `json:"free_bytes"`
	Items     int           `json:"items"`
	RowBytes  int64         `json:"row_bytes"`
	// Unmeasured counts the folders in Items whose size is unknown, so
	// WouldFree is too low by an unknown amount.
	Unmeasured int `json:"unmeasured"`
	// SkippedRoots are project folders the engine could not scan to the end.
	SkippedRoots []string `json:"skipped_roots"`
}

var (
	purgeDryRe     = regexp.MustCompile(`^\[DRY RUN\] (.+), (\S+)$`)
	purgeSkippedRe = regexp.MustCompile(`^Skipped (.+) \((.+)\)$`)
	purgeMeasureRe = regexp.MustCompile(`^Could not (measure|inspect) (.+); (skipped|kept)$`)
	purgeItemsRe   = regexp.MustCompile(`Items: (\d+)`)
	unmeasuredRe   = regexp.MustCompile(`\+ (\d+) unmeasured`)
	skippedRootsRe = regexp.MustCompile(`^Skipped \d+ project scan roots? because scanning did not complete:$`)
	missingRootRe  = regexp.MustCompile(`^(Scan folder not found: .+)\. Run .*vole purge --paths to fix\.$`)
	purgeDebugRe   = regexp.MustCompile(`^Re-run with '.*vole purge --debug'`)
	skippedRootRe  = regexp.MustCompile(`^(?:(.+) \(status \d+\)|(and \d+ more))$`)
)

// purgeStderrRows picks the kept folders out of the engine's stderr
// (lib/clean/project.sh writes "Could not measure PATH; skipped" there).
func purgeStderrRows(stderr string) string {
	var rows []string
	for line := range strings.SplitSeq(stderr, "\n") {
		if purgeMeasureRe.MatchString(stripIcon(line)) {
			rows = append(rows, line)
		}
	}
	return strings.Join(rows, "\n")
}

// parsePurgeReport parses the text of `vole purge --dry-run`
// (lib/clean/project.sh clean_project_artifacts, bin/purge.sh summary).
func parsePurgeReport(text string) PurgePreview {
	out := PurgePreview{Rows: []PurgeRow{}, Other: []string{}, SkippedRoots: []string{}}
	raw := parseStructure(text)
	out.Summary = raw.summary
	lines := slices.Concat(raw.preamble, raw.other)
	inRoots := false
	for _, line := range lines {
		_, icon, rest := splitIcon(line)
		if rest == "Purge Project Artifacts" || strings.HasPrefix(rest, "DRY RUN MODE") {
			continue
		}
		if skippedRootsRe.MatchString(rest) {
			inRoots = true
			continue
		}
		if inRoots {
			if m := skippedRootRe.FindStringSubmatch(rest); m != nil {
				out.SkippedRoots = append(out.SkippedRoots, m[1]+m[2])
				continue
			}
			inRoots = false
			if purgeDebugRe.MatchString(rest) {
				continue // advice for the command line
			}
		}
		if m := purgeDryRe.FindStringSubmatch(rest); m != nil && icon == iconSuccess {
			row := PurgeRow{Kind: "item", Path: m[1], Size: m[2]}
			if disp, b, ok := findSize(m[2]); ok {
				row.Size, row.Bytes = disp, b
				out.RowBytes += b
			}
			out.Rows = append(out.Rows, row)
			continue
		}
		if m := purgeSkippedRe.FindStringSubmatch(rest); m != nil && icon == iconWarning {
			out.Rows = append(out.Rows, PurgeRow{Kind: "skipped", Path: m[1], Reason: m[2]})
			continue
		}
		if m := purgeMeasureRe.FindStringSubmatch(rest); m != nil {
			out.Rows = append(out.Rows, PurgeRow{Kind: "skipped", Path: m[2], Reason: "could not " + m[1] + " it"})
			continue
		}
		if m := missingRootRe.FindStringSubmatch(rest); m != nil {
			// The engine's hint is a command to type; name the file it edits.
			rest = m[1] + ". The folders to scan are listed in ~/.config/vole/purge_paths"
		}
		out.Other = append(out.Other, rest)
	}
	for _, line := range raw.summary.Lines {
		if rest, ok := strings.CutPrefix(line, "Would free approximately:"); ok {
			first, _, _ := strings.Cut(rest, " | ")
			if disp, b, ok := findSize(first); ok {
				out.WouldFree, out.FreeBytes = disp, b
			}
			if m := purgeItemsRe.FindStringSubmatch(rest); m != nil {
				out.Items, _ = strconv.Atoi(m[1])
			}
			if m := unmeasuredRe.FindStringSubmatch(first); m != nil {
				out.Unmeasured, _ = strconv.Atoi(m[1])
			}
		}
	}
	return out
}

// ---------------------------------------------------------------- installer

// InstallerRow is one installer file the engine found.
type InstallerRow struct {
	Name   string `json:"name"`
	Size   string `json:"size,omitempty"`
	Bytes  int64  `json:"bytes,omitempty"`
	Source string `json:"source,omitempty"`
}

// InstallerPreview is the parsed form of `vole installer --dry-run`.
type InstallerPreview struct {
	Rows     []InstallerRow `json:"rows"`
	Other    []string       `json:"other"`
	RowBytes int64          `json:"row_bytes"`
	None     bool           `json:"none"` // the engine said there are none
}

var installerRowRe = regexp.MustCompile(`^(.*\S)\s+(\d+(?:\.\d+)?(?:TB|GB|MB|KB|B)) \| (.*)$`)

// parseInstallerReport parses the text of `vole installer --dry-run` run
// without a terminal: bin/installer.sh prints one "  name  SIZE | source"
// row per file, the name never cut, and stops.
func parseInstallerReport(text string) InstallerPreview {
	out := InstallerPreview{Rows: []InstallerRow{}, Other: []string{}}
	for line := range strings.SplitSeq(cleanText(text), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		indent, _, rest := splitIcon(line)
		if strings.Contains(rest, "DRY RUN MODE") {
			continue
		}
		if rest == "No installer files to clean" {
			out.None = true
			continue
		}
		// The whole line, not rest: a file name may start with "! " or "- ".
		if m := installerRowRe.FindStringSubmatch(strings.TrimSpace(line)); m != nil && indent >= 1 {
			row := InstallerRow{Name: m[1], Size: m[2], Source: strings.TrimSpace(m[3])}
			if disp, b, ok := findSize(m[2]); ok {
				row.Size, row.Bytes = disp, b
				out.RowBytes += b
			}
			out.Rows = append(out.Rows, row)
			continue
		}
		out.Other = append(out.Other, rest)
	}
	return out
}

// ---------------------------------------------------------------- progress

// headerOf returns the name in a "➤ name" line, for live progress.
func headerOf(line string) (string, bool) {
	indent, icon, rest := splitIcon(cleanText(line))
	if indent == 0 && icon == iconArrow && rest != "" {
		return truncateRunes(rest), true
	}
	return "", false
}

// truncateRunes keeps a progress label to a length that fits one line.
func truncateRunes(s string) string {
	const n = 80
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n]) + "…"
}
