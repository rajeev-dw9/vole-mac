//go:build darwin

package main

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func freshJSONScan() jsonScan { return jsonScan{ctx: context.Background(), fresh: true} }

// A subfolder's cache is checked only against its own mtime, so a change two
// levels down stays invisible until something measures again.
func TestFreshJSONScanSeesADeepDelete(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	resetOverviewSnapshotForTest()
	t.Cleanup(resetOverviewSnapshotForTest)

	root := filepath.Join(home, "data")
	big := filepath.Join(root, "a", "b", "c", "big.bin")
	writeFileWithSize(t, big, 3<<20)
	small := filepath.Join(root, "a", "b", "keep.bin")
	writeFileWithSize(t, small, subdirCacheMinSize+4096)
	left := allocatedSize(t, small)
	if err := storeOverviewSize(root, 5<<20); err != nil {
		t.Fatal(err)
	}

	performDirectoryScanForJSON(root)
	if err := os.Remove(big); err != nil {
		t.Fatal(err)
	}
	// Without the flag the cached subfolder still answers. That is what makes
	// the flag necessary, so the test proves nothing if this changes.
	if stale := performDirectoryScanForJSON(root); stale.TotalSize == left {
		t.Fatal("the fixture did not produce a stale cached size")
	}

	fresh, err := freshJSONScan().perform(root, false)
	if err != nil {
		t.Fatal(err)
	}
	if fresh.TotalSize != left {
		t.Errorf("fresh total = %d, want %d", fresh.TotalSize, left)
	}
	if slices.ContainsFunc(fresh.LargeFiles, func(f jsonFileEntry) bool { return f.Path == big }) {
		t.Error("the deleted file is still listed under large files")
	}
	if again := performDirectoryScanForJSON(root); again.TotalSize != left {
		t.Errorf("the fresh result was not stored: %d, want %d", again.TotalSize, left)
	}
	if size, err := loadStoredOverviewSize(root); err == nil {
		t.Errorf("the overview still has the old size %d", size)
	}
}

// Measuring one folder again must also correct what is stored for the folders
// above it, or going up a level brings the deleted bytes back.
func TestFreshJSONScanCorrectsTheFoldersAbove(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	resetOverviewSnapshotForTest()
	t.Cleanup(resetOverviewSnapshotForTest)

	data := filepath.Join(home, "data")
	measured := filepath.Join(data, "a", "b")
	big := filepath.Join(measured, "c", "big.bin")
	writeFileWithSize(t, big, 3<<20)
	small := filepath.Join(measured, "keep.bin")
	writeFileWithSize(t, small, subdirCacheMinSize+4096)
	left := allocatedSize(t, small)
	performDirectoryScanForJSON(home)
	performDirectoryScanForJSON(data)
	if err := storeOverviewSize(home, 5<<20); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(big); err != nil {
		t.Fatal(err)
	}

	if _, err := freshJSONScan().perform(measured, false); err != nil {
		t.Fatal(err)
	}
	for above, child := range map[string]string{data: filepath.Join(data, "a"), home: data} {
		result := performDirectoryScanForJSON(above)
		if !slices.ContainsFunc(result.Entries, func(e jsonEntry) bool { return e.Path == child && e.Size == left }) {
			t.Errorf("%s lists %+v, want %s with %d", above, result.Entries, child, left)
		}
		if slices.ContainsFunc(result.LargeFiles, func(f jsonFileEntry) bool { return f.Path == big }) {
			t.Errorf("%s still lists the deleted file", above)
		}
	}
	if size, err := loadStoredOverviewSize(home); err == nil {
		t.Errorf("the overview row above still has the old size %d", size)
	}
}

// A row inside another one must not drop the size the outer row just stored.
func TestFreshJSONOverviewKeepsEveryNewSize(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	resetOverviewSnapshotForTest()
	t.Cleanup(resetOverviewSnapshotForTest)
	stub := filepath.Join(t.TempDir(), "du")
	useDuStub(t, stub)
	outer := filepath.Join(home, "Library")
	inner := filepath.Join(outer, "Caches", "app")
	// The inner row finishes last.
	if err := os.WriteFile(stub, fmt.Appendf(nil, "#!/bin/sh\ncase \"$*\" in *%q*) sleep 0.3 ;; esac\necho 2048\n", "Caches/app"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(inner, 0o755); err != nil {
		t.Fatal(err)
	}
	freshJSONScan().performOverviewWithEntries("/", nil, []dirEntry{
		{Name: "User Library", Path: outer, IsDir: true, Size: -1},
		{Name: "App", Path: inner, IsDir: true, Size: -1},
	})
	for _, path := range []string{outer, inner} {
		if size, err := loadStoredOverviewSize(path); err != nil || size != 2<<20 {
			t.Errorf("%s: stored size = %d, %v; want the new one", path, size, err)
		}
	}
}

func TestFreshJSONOverviewIgnoresAndReplacesStoredSizes(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	resetOverviewSnapshotForTest()
	t.Cleanup(resetOverviewSnapshotForTest)
	stub := filepath.Join(t.TempDir(), "du")
	useDuStub(t, stub)
	du := func(kb int) {
		t.Helper()
		if err := os.WriteFile(stub, fmt.Appendf(nil, "#!/bin/sh\necho %d\n", kb), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	target := filepath.Join(home, "Library")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := storeOverviewSize(target, 80<<20); err != nil {
		t.Fatal(err)
	}
	rows := []dirEntry{{Name: "User Library", Path: target, IsDir: true, Size: -1}}

	du(2048)
	if got := performOverviewScanForJSONWithEntries("/", nil, rows); got.TotalSize != 80<<20 {
		t.Fatalf("stored size was not reused: %d", got.TotalSize)
	}
	if got := freshJSONScan().performOverviewWithEntries("/", nil, rows); got.TotalSize != 2<<20 {
		t.Errorf("fresh overview = %d, want %d", got.TotalSize, 2<<20)
	}
	if size, err := loadStoredOverviewSize(target); err != nil || size != 2<<20 {
		t.Errorf("stored size = %d, %v; want the fresh one", size, err)
	}

	// An empty folder is not stored. Its old size must go all the same.
	du(0)
	freshJSONScan().performOverviewWithEntries("/", nil, rows)
	if size, err := loadStoredOverviewSize(target); err == nil {
		t.Errorf("an emptied folder kept its old size %d", size)
	}
}

func TestJSONOverviewRowTimeoutCanBeRaised(t *testing.T) {
	target := useSlowDu(t, 100*time.Millisecond, 10*time.Second)
	scan := defaultJSONScan()
	scan.rowTimeout = 5 * time.Second
	result := scan.performOverviewWithEntries("/", nil, []dirEntry{{Name: "User Library", Path: target, IsDir: true, Size: -1}})
	if result.TotalSize != slowDuKB*1024 {
		t.Fatalf("total = %d, want %d from a row that needs more than duTimeout", result.TotalSize, slowDuKB*1024)
	}
}

func TestParseArgsFreshAndRowTimeout(t *testing.T) {
	for _, tc := range []struct {
		args    []string
		ok      bool
		fresh   bool
		timeout time.Duration
		paths   []string
	}{
		{[]string{"--json", "--fresh", "--row-timeout=5m", "--", "-odd"}, true, true, 5 * time.Minute, []string{"-odd"}},
		{[]string{"/a", "--row-timeout", "90s", "--json"}, true, false, 90 * time.Second, []string{"/a"}},
		{[]string{"--fresh"}, false, false, 0, nil},
		{[]string{"--row-timeout=5m"}, false, false, 0, nil},
		{[]string{"--json", "--row-timeout=-1s"}, false, false, 0, nil},
		{[]string{"--json", "--row-timeout", "--", "/a"}, false, false, 0, nil},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			resetFlags(t)
			*jsonMode, *freshScan, *rowTimeout = false, false, 0
			var stdout, stderr bytes.Buffer
			code, keepGoing := parseArgs(tc.args, &stdout, &stderr)
			if keepGoing != tc.ok || (code == 0) != tc.ok || (stderr.Len() == 0) != tc.ok {
				t.Fatalf("parseArgs = (%d, %v), stderr %q; want accepted %v", code, keepGoing, stderr.String(), tc.ok)
			}
			if tc.ok && (*freshScan != tc.fresh || *rowTimeout != tc.timeout || !slices.Equal(scanPaths(), tc.paths)) {
				t.Errorf("fresh %v, timeout %s, paths %q", *freshScan, *rowTimeout, scanPaths())
			}
		})
	}
}

// Child half of TestSignalStopsJSONModeAndItsDu.
func TestJSONModeSignalChild(t *testing.T) {
	stub := os.Getenv("VOLE_TEST_SIGNAL_DU")
	if stub == "" {
		t.Skip("subprocess helper")
	}
	duBinary = stub
	runJSONMode([]string{"/"}, true, jsonScan{fresh: true})
	os.Exit(0)
}

func TestSignalStopsJSONModeAndItsDu(t *testing.T) {
	dir := t.TempDir()
	home := filepath.Join(dir, "home")
	if err := os.MkdirAll(filepath.Join(home, "Library"), 0o755); err != nil {
		t.Fatal(err)
	}
	pids := filepath.Join(dir, "pids")
	stub := filepath.Join(dir, "du")
	if err := os.WriteFile(stub, fmt.Appendf(nil, "#!/bin/sh\necho $$ >> %q\nexec sleep 30\n", pids), 0o755); err != nil {
		t.Fatal(err)
	}
	var stdout bytes.Buffer
	cmd := exec.Command(os.Args[0], "-test.run=^TestJSONModeSignalChild$")
	cmd.Env = append(os.Environ(), "HOME="+home, "VOLE_TEST_SIGNAL_DU="+stub)
	cmd.Stdout = &stdout
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill() })
	readPids := func() []int {
		data, _ := os.ReadFile(pids)
		var found []int
		for _, field := range strings.Fields(string(data)) {
			if pid, err := strconv.Atoi(field); err == nil {
				found = append(found, pid)
			}
		}
		return found
	}
	t.Cleanup(func() {
		for _, pid := range readPids() {
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
	})
	for deadline := time.Now().Add(10 * time.Second); len(readPids()) == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("du never started")
		}
	}

	// Only the analyzer gets the signal, as from a script that knows its pid.
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	if code := cmd.ProcessState.ExitCode(); code != 143 {
		t.Errorf("exit code = %d, want 143", code)
	}
	if strings.Contains(stdout.String(), "{") {
		t.Errorf("an interrupted run printed a result: %s", stdout.String())
	}
	for _, pid := range readPids() {
		if err := syscall.Kill(pid, 0); err == nil {
			t.Errorf("du %d outlived the analyzer", pid)
		}
	}
}

func TestLargeFilesIncludeDatabasesAndText(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	root := t.TempDir()
	want := []string{"app.db", "dump.sql", "export.json", "log.txt"}
	for _, name := range want {
		writeFileWithSize(t, filepath.Join(root, name), 2<<20)
	}
	writeFileWithSize(t, filepath.Join(root, "main.go"), 4096)
	var got []string
	for _, file := range performDirectoryScanForJSON(root).LargeFiles {
		got = append(got, file.Name)
	}
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Errorf("large files = %q, want %q", got, want)
	}
	initial, _, err := readLiveScanInitialEntries(root, nil)
	if err != nil || len(initial.LargeFiles) != len(want) {
		t.Errorf("live scan found %d large files, %v; want %d", len(initial.LargeFiles), err, len(want))
	}
}

// Walked and folded folders with the same content must show the same size.
func TestWalkedAndFoldedFoldersOfSmallFilesAgree(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	root := t.TempDir()
	for _, dir := range []string{"src", "node_modules"} {
		for i := range 50 {
			path := filepath.Join(root, dir, fmt.Sprintf("%d.js", i))
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("small\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	want := 50 * allocatedSize(t, filepath.Join(root, "src", "0.js"))
	for _, entry := range performDirectoryScanForJSON(root).Entries {
		if entry.Size != want {
			t.Errorf("%s = %d bytes, want the %d on disk", entry.Name, entry.Size, want)
		}
	}
}
