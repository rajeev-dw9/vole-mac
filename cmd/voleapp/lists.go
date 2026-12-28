package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// The person's own lists decide what a run touches: what to keep, and where to
// look for project folders. The engine reads them again when Terminal runs the
// confirmed command, so a preview only holds for the lists it was made with.

// scanLists says what those lists held at one moment.
type scanLists struct {
	keep    string // the keep list
	folders string // the project folders; clean looks for project caches there
}

// readScanLists reads the lists that one kind of run uses.
func readScanLists(kind, home string) scanLists {
	file := func(name string) string { return filepath.Join(home, ".config", "vole", name) }
	switch kind {
	case "clean": // load_mole_whitelist in lib/core/base.sh, discover_project_cache_roots in lib/clean/caches.sh
		return scanLists{keep: listDigest(file("whitelist"), true), folders: listDigest(file("purge_paths"), false)}
	case "optimize": // load_whitelist in lib/manage/whitelist.sh
		// The first run copies the older file to the new one under another
		// heading, so only the entries count.
		keep := listDigest(file("whitelist_optimize"), false)
		if keep == listAbsent {
			keep = listDigest(file("whitelist_checks"), false)
		}
		return scanLists{keep: keep}
	}
	return scanLists{}
}

// changedSince returns "" when nothing changed since then, or a sentence for
// the person.
func (l scanLists) changedSince(then scanLists) string {
	switch {
	case l.keep != then.keep:
		return "Your keep list changed. Scan again."
	case then.folders == listAbsent && l.folders != listAbsent:
		// The person may have changed nothing: the first Build output scan
		// saves the folders it found (lib/clean/project.sh).
		return "Your project folders were saved for the first time after this scan, which Build output does by itself. Scan again."
	case l.folders != then.folders:
		return "The project folders changed. Scan again."
	}
	return ""
}

// listAbsent is the digest of a file that is not there. An empty file is
// something else to the engine: it replaces the defaults.
const listAbsent = "absent"

// listDigest names the contents of a list. comments says whether they matter:
// the clean list keeps its format version in one.
func listDigest(file string, comments bool) string {
	info, err := os.Stat(file)
	if errors.Is(err, fs.ErrNotExist) {
		return listAbsent
	}
	if err != nil || !info.Mode().IsRegular() {
		return "unreadable"
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return "unreadable"
	}
	if !comments {
		var entries []byte
		for line := range bytes.Lines(data) {
			if line = bytes.TrimSpace(line); len(line) > 0 && line[0] != '#' {
				entries = append(append(entries, line...), '\n')
			}
		}
		data = entries
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
