//go:build darwin

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"
)

func TestDisplaySafe(t *testing.T) {
	for in, want := range map[string]string{
		"plain name":      "plain name",
		"报告 café 👩‍💻":     "报告 café 👩‍💻",
		"Icon\r":          `Icon\r`,
		"a\nb\tc":         `a\nb\tc`,
		"\x1b[2Jgone":     `\x1b[2Jgone`,
		"c1\u009b2J\x7f":  `c1\x9b2J\x7f`,
		"cod\u202egpj.sh": `cod\u202egpj.sh`,
		"raw\x9bbyte":     "raw\uFFFDbyte",
	} {
		if got := displaySafe(in); got != want {
			t.Errorf("displaySafe(%q) = %q, want %q", in, got, want)
		}
	}
}

// A name must never add rows, move the cursor or hide the Trash prompt.
func TestViewKeepsHostileNamesOnOneRow(t *testing.T) {
	hostile := []string{"Icon\r", strings.Repeat("x\n", 30), "\x1b[2J\x1b[Hgone", "cod\u202egpj.sh"}
	dir := "/tmp/fixture"
	entries := []dirEntry{{Name: "plain.bin", Path: dir + "/plain.bin", Size: 10}}
	large := []fileEntry{{Name: "plain.bin", Path: dir + "/plain.bin", Size: 10}}
	for _, name := range hostile {
		entries = append(entries, dirEntry{Name: name, Path: dir + "/" + name, Size: 10})
		large = append(large, fileEntry{Name: name, Path: dir + "/" + name, Size: 10})
	}
	for _, showLarge := range []bool{false, true} {
		m := model{path: dir, width: 100, height: 24, entries: entries, largeFiles: large, totalSize: 50, showLargeFiles: showLarge, scanState: scanComplete}
		plain := m
		plain.entries, plain.largeFiles = nil, nil
		for range entries {
			plain.entries = append(plain.entries, entries[0])
			plain.largeFiles = append(plain.largeFiles, large[0])
		}
		for i := range entries {
			m.deleteConfirm, m.deleteTarget = true, &entries[i]
			plain.deleteConfirm, plain.deleteTarget = true, &entries[0]
			content := m.View().Content
			if got, want := strings.Count(content, "\n"), strings.Count(plain.View().Content, "\n"); got != want {
				t.Errorf("large %v, target %q: %d rows, want %d", showLarge, entries[i].Name, got, want)
			}
			if !strings.Contains(content, "Move to Trash:") {
				t.Errorf("target %q: the confirmation is gone", entries[i].Name)
			}
			if rest := ansi.Strip(content); strings.ContainsAny(rest, "\r\x1b\u202e") || strings.Contains(content, "\x1b[2J") {
				t.Errorf("large %v, target %q: raw control characters reached the terminal", showLarge, entries[i].Name)
			}
		}
	}

	notice := model{path: dir, width: 200, height: 24, deleteNotice: "Failed: " + hostile[2]}
	if content := notice.View().Content; strings.Contains(content, "\x1b[2J") || !strings.Contains(content, `\x1b[2J`) {
		t.Errorf("the notice shows a name raw: %q", content)
	}
}

func TestDeletingAVanishedItemDropsItsRow(t *testing.T) {
	t.Setenv("HOME", scanHome(t))
	dir := t.TempDir()
	m := newPopulatedDirModel(dir)
	path := m.entries[0].Path

	msg, ok := deletePathCmd(path, m.deleteCount, nil)().(deleteProgressMsg)
	if !ok || msg.err != nil || msg.count != 0 || len(msg.removedPaths) != 1 {
		t.Fatalf("message = %+v, want a clean removal of one path", msg)
	}
	updated, _ := m.Update(msg)
	after := updated.(model)
	t.Cleanup(after.cancelLiveScan)
	for _, entry := range after.entries {
		if entry.Path == path {
			t.Error("the row of the vanished item is still listed")
		}
	}
	if after.status != "Already gone; list updated" || after.deleteNotice != after.status {
		t.Errorf("status %q, notice %q", after.status, after.deleteNotice)
	}

	// A refused item is a failure and keeps its row.
	keep := filepath.Join(dir, "sibling.bin")
	if _, err := os.Lstat(keep); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	refused, _ := m.Update(deleteProgressMsg{done: true, err: errors.New("no"), path: keep})
	if got := refused.(model); len(got.entries) != len(m.entries) {
		t.Error("a failed move dropped the row")
	}
}
