package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var updateFixtures = flag.Bool("update-fixtures", false, "rewrite uitest/fixtures from the fake engine")

// TestUIFixturesAreCurrent keeps the JSON the JavaScript tests read
// (uitest/fixtures) identical to what the server really returns for the fake
// engine, so the two halves of the app cannot drift apart unnoticed.
// Regenerate with: go test ./cmd/voleapp -run UIFixtures -update-fixtures
func TestUIFixturesAreCurrent(t *testing.T) {
	a := newApp(t, "")
	fixtures := map[string]any{}

	for _, kind := range []string{"clean", "optimize", "purge", "installer"} {
		st := a.preview(kind)
		if st.Result == nil {
			t.Fatalf("%s: %+v", kind, st)
		}
		fixtures[kind+".json"] = st.Result.Parsed
	}
	var apps, overview, history, status any
	a.call("GET", "/api/apps", nil, &apps)
	a.call("POST", "/api/analyze", map[string]string{}, &overview)
	a.call("GET", "/api/history", nil, &history)
	a.call("GET", "/api/status", nil, &status)
	fixtures["apps.json"] = apps
	fixtures["analyze-overview.json"] = overview
	fixtures["history.json"] = history

	dir := filepath.Join("uitest", "fixtures")
	render := func(v any) []byte {
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(v); err != nil {
			t.Fatal(err)
		}
		// The throwaway HOME differs on every run.
		return []byte(strings.ReplaceAll(buf.String(), a.home, "/Users/me"))
	}
	if *updateFixtures {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		// The status snapshot moves with the clock, so it is written here but
		// not compared below.
		fixtures["status.json"] = status
	}
	for name, value := range fixtures {
		want := render(value)
		path := filepath.Join(dir, name)
		if *updateFixtures {
			if err := os.WriteFile(path, want, 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		got, err := os.ReadFile(path)
		if err != nil {
			t.Errorf("%s: %v (run with -update-fixtures)", name, err)
			continue
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s is out of date; run: go test ./cmd/voleapp -run UIFixtures -update-fixtures", name)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "status.json")); err != nil {
		t.Errorf("status.json: %v (run with -update-fixtures)", err)
	}
}
