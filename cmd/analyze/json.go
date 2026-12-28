//go:build darwin

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

type jsonOutput struct {
	ScanStatus scanState       `json:"scan_status"`
	Path       string          `json:"path"`
	Overview   bool            `json:"overview"`
	Entries    []jsonEntry     `json:"entries"`
	LargeFiles []jsonFileEntry `json:"large_files,omitempty"`
	TotalSize  int64           `json:"total_size"`
	TotalFiles int64           `json:"total_files,omitempty"`
	DurationMs int64           `json:"duration_ms"`
	// What --limit left out of Entries. TotalSize still counts it.
	OmittedCount int   `json:"omitted_count,omitempty"`
	OmittedSize  int64 `json:"omitted_size,omitempty"`
}

type jsonEntry struct {
	// "unavailable" means not measured, and size then says 0; "partial" means
	// the size is a lower bound.
	ScanStatus scanState `json:"scan_status"`
	Name       string    `json:"name"`
	Path       string    `json:"path"`
	Size       int64     `json:"size"`
	IsDir      bool      `json:"is_dir"`
	Insight    bool      `json:"insight,omitempty"`
	Cleanable  bool      `json:"cleanable,omitempty"`
	LastAccess string    `json:"last_access,omitempty"`
}

type jsonFileEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Size int64  `json:"size"`
}

// jsonErrorOutput is the JSONL line for a target that could not be scanned in
// a multi-path run, so one bad path does not hide the paths after it.
type jsonErrorOutput struct {
	Path  string `json:"path"`
	Error string `json:"error"`
}

// errJSONTargetsFailed reports that a multi-path run already wrote an error
// line for each failed target; runJSONMode exits 1 without repeating them.
var errJSONTargetsFailed = errors.New("one or more paths failed to scan")

// jsonScan holds the options of one --json run.
type jsonScan struct {
	ctx context.Context
	// fresh measures everything again instead of reusing cached sizes, and
	// still stores what it finds. A cached folder is only checked against its
	// own mtime, so a change two levels down goes unnoticed without this.
	fresh bool
	// rowTimeout bounds each overview row; 0 means duTimeout.
	rowTimeout time.Duration
	// limit keeps only this many of the largest entries; 0 keeps all. A mail
	// or photo store can hold hundreds of thousands of files side by side.
	limit int
}

// jsonStopGrace is how long an interrupted run may take to stop its workers.
// A read from a dead network share can block for longer than that.
const jsonStopGrace = 2 * time.Second

func runJSONMode(targets []string, isOverview bool, scan jsonScan) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// Without this a signal ends only this process, and the du children go on
	// with no parent left to enforce their time limit.
	signals := make(chan os.Signal, 1)
	for _, sig := range []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP} {
		// Notify would take back a signal that nohup or a script turned off.
		if !signal.Ignored(sig) {
			signal.Notify(signals, sig)
		}
	}
	var exitCode atomic.Int64
	go func() {
		received := <-signals
		// A second signal ends the process at once.
		signal.Reset()
		if number, ok := received.(syscall.Signal); ok {
			exitCode.Store(128 + int64(number))
		}
		cancel()
		time.Sleep(jsonStopGrace)
		os.Exit(int(exitCode.Load()))
	}()

	scan.ctx = ctx
	if err := scan.writeResults(os.Stdout, targets, isOverview); err != nil {
		if code := exitCode.Load(); code != 0 && ctx.Err() != nil {
			os.Exit(int(code))
		}
		if !errors.Is(err, errJSONTargetsFailed) {
			fmt.Fprintln(os.Stderr, err)
		}
		os.Exit(1)
	}
}

func (s jsonScan) writeResults(w io.Writer, targets []string, isOverview bool) error {
	encoder := json.NewEncoder(w)
	multi := len(targets) > 1
	if !multi {
		encoder.SetIndent("", "  ")
	}
	failed := false
	for _, target := range targets {
		var record any
		result, err := s.perform(target, isOverview)
		// An interrupted scan has no honest result to print.
		if s.ctx.Err() != nil {
			return s.ctx.Err()
		}
		switch {
		case err == nil:
			record = result
		case multi:
			failed = true
			record = jsonErrorOutput{Path: target, Error: err.Error()}
		default:
			return fmt.Errorf("failed to scan directory: %w", err)
		}
		if err := encoder.Encode(record); err != nil {
			return fmt.Errorf("failed to encode JSON: %w", err)
		}
	}
	if failed {
		return errJSONTargetsFailed
	}
	return nil
}

func (s jsonScan) perform(path string, isOverview bool) (jsonOutput, error) {
	start := time.Now()
	var result jsonOutput
	if isOverview {
		result = s.performOverview(path)
	} else {
		var err error
		result, err = s.performDirectory(path)
		if err != nil {
			return jsonOutput{}, err
		}
	}
	result.keepLargest(s.limit)
	result.DurationMs = time.Since(start).Milliseconds()
	return result, nil
}

// keepLargest cuts the entries, which are sorted by size, to the first limit.
func (o *jsonOutput) keepLargest(limit int) {
	if limit <= 0 || len(o.Entries) <= limit {
		return
	}
	for _, entry := range o.Entries[limit:] {
		o.OmittedCount++
		o.OmittedSize += max(entry.Size, 0)
	}
	o.Entries = o.Entries[:limit]
}

func (s jsonScan) performDirectory(path string) (jsonOutput, error) {
	var filesScanned, dirsScanned, bytesScanned int64
	currentPath := &atomic.Value{}
	currentPath.Store("")

	cachePolicy := scanCacheReuse
	if s.fresh {
		cachePolicy = scanCacheBypass
	}
	result, err := scanPathConcurrentWithLimiter(s.ctx, path, &filesScanned, &dirsScanned, &bytesScanned, currentPath, true, 0, nil, cachePolicy, newScanPublication(s.ctx, nil))
	if err != nil {
		return jsonOutput{}, err
	}
	if s.fresh {
		// The scan stored its subfolders. Older sizes of this folder and of
		// every folder above it, the overview's rows included, still count
		// what is gone now.
		invalidateCacheAncestry([]string{path})
	}

	return jsonOutput{
		Path:       path,
		ScanStatus: result.State,
		Overview:   false,
		Entries:    jsonEntriesFromDirEntries(result.Entries, false, nil),
		LargeFiles: jsonFileEntriesFromFileEntries(result.LargeFiles),
		TotalSize:  result.TotalSize,
		TotalFiles: result.TotalFiles,
	}, nil
}

func (s jsonScan) performOverview(path string) jsonOutput {
	insightEntries := createInsightEntries()
	overviewEntries := createOverviewEntriesWithInsights(insightEntries)
	return s.performOverviewWithEntries(path, insightEntries, overviewEntries)
}

func (s jsonScan) performOverviewWithEntries(path string, insightEntries, overviewEntries []dirEntry) jsonOutput {
	insightPaths := make(map[string]bool, len(insightEntries))
	for _, insight := range insightEntries {
		insightPaths[insight.Path] = true
	}

	entries := make([]dirEntry, 0, len(overviewEntries))
	for _, entry := range s.measureOverviewEntries(overviewEntries, insightPaths) {
		// Match the TUI: omit scanned insight/tool entries that ended up empty.
		if entry.Size == 0 && entry.State == scanComplete {
			continue
		}
		entries = append(entries, entry)
	}

	sortDirEntriesBySize(entries)

	return jsonOutput{
		Path:       path,
		ScanStatus: entryScanState(entries),
		Overview:   true,
		Entries:    jsonEntriesFromDirEntries(entries, true, insightPaths),
		TotalSize:  overviewTotalSize(entries),
	}
}

// The overview keeps every measured row, but a parent already accounts for
// its children. Home's measurement explicitly excludes Library.
func overviewTotalSize(entries []dirEntry) int64 {
	home := os.Getenv("HOME")
	cleanHome := ""
	library := ""
	if home != "" {
		cleanHome = filepath.Clean(home)
		library = filepath.Join(cleanHome, "Library")
	}
	var total int64
	for _, entry := range entries {
		covered := false
		for _, parent := range entries {
			if parent.Size <= 0 || parent.Path == entry.Path || !pathIsWithin(entry.Path, parent.Path) {
				continue
			}
			if cleanHome != "" && filepath.Clean(parent.Path) == cleanHome && pathIsWithin(entry.Path, library) {
				continue
			}
			covered = true
			break
		}
		if !covered {
			total += max(entry.Size, 0)
		}
	}
	return total
}

func (s jsonScan) measureOverviewEntries(overviewEntries []dirEntry, insightPaths map[string]bool) []dirEntry {
	if len(overviewEntries) == 0 {
		return nil
	}

	type measurement struct {
		index int
		entry dirEntry
	}

	rowTimeout := s.rowTimeout
	if rowTimeout <= 0 {
		rowTimeout = duTimeout
	}

	if s.fresh {
		// Before any row is measured: one row can lie inside another, and
		// must not remove the size that row has just stored.
		paths := make([]string, len(overviewEntries))
		for i, entry := range overviewEntries {
			paths[i] = entry.Path
		}
		invalidateCacheAncestry(paths)
	}

	measured := make([]dirEntry, len(overviewEntries))
	sem := make(chan struct{}, maxConcurrentOverview)
	results := make(chan measurement, len(overviewEntries))

	var wg sync.WaitGroup
	for index, item := range overviewEntries {
		wg.Go(func() {
			sem <- struct{}{}
			defer func() { <-sem }()

			var (
				size int64
				err  error
			)

			reused := false
			if !s.fresh {
				if cached, state, cacheErr := loadOverviewCachedMeasurement(item.Path); cacheErr == nil && cached > 0 {
					size, item.State, reused = cached, state, true
				}
			}
			if !reused {
				ctx, cancel := context.WithTimeout(s.ctx, rowTimeout)
				defer cancel()
				if insightPaths[item.Path] {
					size, err = measureInsightSize(ctx, item.Path)
				} else {
					size, err = measureOverviewSize(ctx, item.Path)
				}
				item.State = measurementState(size, err)
			}

			item.Size = size
			results <- measurement{index: index, entry: item}
		})
	}

	wg.Wait()
	close(results)

	for result := range results {
		measured[result.index] = result.entry
	}
	return measured
}

func jsonEntriesFromDirEntries(entries []dirEntry, isOverview bool, insightPaths map[string]bool) []jsonEntry {
	output := make([]jsonEntry, 0, len(entries))
	for _, entry := range entries {
		item := jsonEntry{
			Name:       entry.Name,
			ScanStatus: entry.State,
			Path:       entry.Path,
			Size:       entry.Size,
			IsDir:      entry.IsDir,
			Cleanable:  entry.IsDir && isCleanableDir(entry.Path),
		}

		if isOverview {
			item.Insight = insightPaths[entry.Path]
		}

		if !entry.LastAccess.IsZero() {
			item.LastAccess = entry.LastAccess.UTC().Format(time.RFC3339)
		}

		output = append(output, item)
	}
	return output
}

func jsonFileEntriesFromFileEntries(files []fileEntry) []jsonFileEntry {
	output := make([]jsonFileEntry, 0, len(files))
	for _, f := range files {
		output = append(output, jsonFileEntry(f))
	}
	return output
}
