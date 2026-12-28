package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// One Vole server per user. A running server records where it listens in a
// small state file; a second launch reads the file, proves to itself that the
// listener really is that server, asks it for a fresh one-time launch link and
// exits. The file is never trusted on its own: a stale file, a file with loose
// permissions, or a port now held by another program all lead to a normal
// start. So does a server of another build (Vole was updated, or moved to
// another folder): that one is told to stop, and the new one starts.

// instanceState is the content of the state file.
type instanceState struct {
	PID     int    `json:"pid"`
	Port    int    `json:"port"`
	Secret  string `json:"secret"` // hex; proves "same instance", never put in a URL
	Started string `json:"started"`
}

func stateFilePath(home string) string {
	return filepath.Join(home, ".cache", "vole", "app.json")
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic("no random numbers available: " + err.Error())
	}
	return hex.EncodeToString(b)
}

// writeState writes the state file with mode 0600 in a 0700 folder, through
// a temporary file so a reader never sees half of it.
func writeState(path string, st instanceState) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(st) //nolint:gosec // the file is 0600 and exists to hold this secret
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".app-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

// readState reads and validates the state file. Any doubt is an error, and
// the caller then starts a fresh server.
func readState(path string) (*instanceState, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("state file is not a regular file")
	}
	if info.Mode().Perm()&0o077 != 0 {
		return nil, errors.New("state file is readable by others")
	}
	if !ownedByMe(info) {
		return nil, errors.New("state file belongs to another user")
	}
	if info.Size() > 4096 {
		return nil, errors.New("state file is too large")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var st instanceState
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&st); err != nil {
		return nil, fmt.Errorf("state file is not valid: %w", err)
	}
	if st.Port < 1024 || st.Port > 65535 {
		return nil, errors.New("state file has an impossible port")
	}
	if raw, err := hex.DecodeString(st.Secret); err != nil || len(raw) != 32 {
		return nil, errors.New("state file has a malformed secret")
	}
	return &st, nil
}

// removeStateIfOurs deletes the state file when it still describes this
// server, so a newer server's file is left alone.
func removeStateIfOurs(path, secret string) {
	st, err := readState(path)
	if err != nil || subtle.ConstantTimeCompare([]byte(st.Secret), []byte(secret)) != 1 {
		return
	}
	_ = os.Remove(path)
}

func instanceMAC(secret []byte, purpose, nonce string) string {
	m := hmac.New(sha256.New, secret)
	m.Write([]byte(purpose))
	m.Write([]byte{0})
	m.Write([]byte(nonce))
	return hex.EncodeToString(m.Sum(nil))
}

// launchRequest asks a running server for a link. An older Vole sends and
// understands no Build; its MAC then does not match, which is a refusal, so
// the two never share a server.
type launchRequest struct {
	Nonce string `json:"nonce"`
	Build string `json:"build"`
	MAC   string `json:"mac"` // over nonce and build
}

type launchResponse struct {
	Proof string `json:"proof"`
	Token string `json:"token,omitempty"`
}

// errOtherBuild means a Vole is running, but not this one.
var errOtherBuild = errors.New("a different Vole is running")

// buildID names this copy of the app: the program and engine files it uses.
// A second launch may only reuse a server that was started from the same.
func buildID(exePath string, engine *Engine) string {
	if resolved, err := filepath.EvalSymlinks(exePath); err == nil {
		exePath = resolved
	}
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%s\x00%s\x00%s\x00", exePath, engine.Entry, engine.Version())
	if info, err := os.Stat(exePath); err == nil {
		_, _ = fmt.Fprintf(h, "%d %d", info.Size(), info.ModTime().UnixNano())
	}
	return hex.EncodeToString(h.Sum(nil))
}

// waitForExit waits until the state file no longer names the server that
// holds secret, or the time is up.
func waitForExit(path, secret string, limit time.Duration) {
	for end := time.Now().Add(limit); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if st, err := readState(path); err != nil || st.Secret != secret {
			return
		}
	}
}

// requestLaunchURL asks the server described by st for a one-time launch
// link. Both sides prove they hold the secret with an HMAC over a fresh
// nonce, so the secret itself is never sent to whatever owns the port. The
// error is errOtherBuild when a Vole answered that is not build.
func requestLaunchURL(ctx context.Context, st *instanceState, build string) (string, error) {
	secret, err := hex.DecodeString(st.Secret)
	if err != nil {
		return "", err
	}
	nonce := randomHex(16)
	body, _ := json.Marshal(launchRequest{Nonce: nonce, Build: build, MAC: instanceMAC(secret, "launch", nonce+build)})
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(st.Port))
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+addr+"/instance/launch", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{
		// No proxy (a proxy must never see this), no redirects.
		Transport:     &http.Transport{Proxy: nil, DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	// The address is always 127.0.0.1 with a port that readState validated.
	resp, err := client.Do(req) // #nosec G107 G704 -- loopback only, see above
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusConflict {
		return "", fmt.Errorf("the running instance answered %d", resp.StatusCode)
	}
	var lr launchResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&lr); err != nil {
		return "", err
	}
	want := instanceMAC(secret, "proof", nonce)
	if subtle.ConstantTimeCompare([]byte(lr.Proof), []byte(want)) != 1 {
		return "", errors.New("the program on that port is not Vole")
	}
	if resp.StatusCode == http.StatusConflict {
		return "", errOtherBuild
	}
	if !isToken(lr.Token) {
		return "", errors.New("the running instance sent a malformed link")
	}
	return "http://" + addr + "/?k=" + lr.Token, nil
}

func isToken(s string) bool {
	if len(s) != 64 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

// tokenStore holds short-lived, single-use values (launch links, nonces).
type tokenStore struct {
	mu   sync.Mutex
	ttl  time.Duration
	now  func() time.Time
	live map[string]time.Time
}

func newTokenStore(ttl time.Duration) *tokenStore {
	return &tokenStore{ttl: ttl, now: time.Now, live: map[string]time.Time{}}
}

func (t *tokenStore) prune() {
	now := t.now()
	for k, exp := range t.live {
		if now.After(exp) {
			delete(t.live, k)
		}
	}
}

// Mint creates a new token.
func (t *tokenStore) Mint() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.prune()
	tok := randomHex(32)
	t.live[tok] = t.now().Add(t.ttl)
	return tok
}

// Use consumes a token: true exactly once, and only before it expires.
func (t *tokenStore) Use(tok string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.prune()
	if _, ok := t.live[tok]; !ok {
		return false
	}
	delete(t.live, tok)
	return true
}

// Remember records a value and reports whether it was new (for nonces).
func (t *tokenStore) Remember(v string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.prune()
	if _, seen := t.live[v]; seen {
		return false
	}
	if len(t.live) > 4096 {
		return false
	}
	t.live[v] = t.now().Add(t.ttl)
	return true
}
