package main

import (
	"bufio"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// engineStamp is the engine as it was when the server started. Replacing or
// moving Vole.app leaves a running server with pages of one version and the
// engine of another, or none.
type engineStamp struct {
	entry    string
	info     os.FileInfo
	version  string
	codename string // VERSION_NAME
	base     string // ENGINE_BASE, the upstream version
}

func stampEngine(e *Engine) engineStamp {
	st := engineStamp{version: "unknown"}
	if e == nil || e.Err != nil {
		return st
	}
	st.entry, st.version = e.Entry, e.Version()
	st.codename, st.base = e.Codename(), e.Base()
	st.info, _ = os.Stat(e.Entry)
	return st
}

var errEngineMoved = errors.New("Vole was moved or updated while it was open. Open it again.") //nolint:staticcheck // shown to the person as it is

// engineProblem says why the engine cannot be used right now, or nil.
func (s *Server) engineProblem() error {
	s.mu.Lock()
	if s.stamp.entry != s.engine.Entry { // only tests swap the engine
		s.stamp = stampEngine(s.engine)
	}
	st := s.stamp
	s.mu.Unlock()
	if s.engine.Err != nil {
		return s.engine.Err
	}
	info, err := os.Stat(s.engine.Entry)
	if err != nil || st.info == nil || !os.SameFile(info, st.info) || s.engine.Version() != st.version {
		return errEngineMoved
	}
	return nil
}

// handlePurgePaths names the folders the build output scan looks in, read
// from the file `vole purge --paths` edits (lib/clean/purge_shared.sh
// mole_purge_read_paths_config). Without one the engine finds project folders
// by itself on its first scan and saves them there.
func (s *Server) handlePurgePaths(w http.ResponseWriter, _ *http.Request) {
	paths := []string{}
	f, err := os.Open(filepath.Join(s.home, ".config", "vole", "purge_paths"))
	if err == nil {
		defer func() { _ = f.Close() }()
		sc := bufio.NewScanner(io.LimitReader(f, 256<<10))
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			for _, prefix := range []string{"~", "$HOME", "${HOME}"} {
				if rest, ok := strings.CutPrefix(line, prefix); ok && (rest == "" || rest[0] == '/') {
					line = s.home + rest
					break
				}
			}
			paths = append(paths, line)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"paths": paths, "configured": len(paths) > 0,
		// Only without a file does the engine search the home folder for
		// projects; a file that lists nothing means its usual folders.
		"searches": errors.Is(err, fs.ErrNotExist),
	})
}
