// Command voleapp is the desktop app of Vole for macOS: a small local web
// server that shows the engine's previews and live information in the
// browser, and hands every action that changes the system to the engine in
// Terminal. See README.md in this folder.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"syscall"
	"time"
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(argv []string) int {
	exe, _ := os.Executable()
	mac := runtime.GOOS == "darwin"

	fs := flag.NewFlagSet("voleapp", flag.ContinueOnError)
	engineFlag := fs.String("engine", "", "folder that holds the engine's `vole` script")
	openFlag := fs.Bool("open", mac, "open the page in the default browser")
	recordFlag := fs.Bool("record", false, "for tests: open nothing (no Terminal, Finder, browser or alert), whatever else is asked")
	idleFlag := fs.Duration("idle", 8*time.Second, "stop this long after the last page closes")
	startupFlag := fs.Duration("startup", 90*time.Second, "stop if no page opens within this time")
	launcherFlag := fs.Bool("launcher", mac && inBundle(exe), "leave the server running in the background and return")
	serveFlag := fs.Int("serve-fd", 0, "used by --launcher itself: be the server, and write its link to this file descriptor")
	fs.Usage = func() {
		_, _ = fmt.Fprintln(fs.Output(), "Usage: voleapp [--engine DIR] [--open=false]")
		_, _ = fmt.Fprintln(fs.Output(), "Starts Vole's local page on 127.0.0.1 and prints its address.")
		fs.PrintDefaults()
	}
	if err := fs.Parse(argv); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	serving := *serveFlag > 0
	open := *openFlag && !*recordFlag

	logger := log.New(os.Stderr, "vole: ", log.LstdFlags)

	home, err := os.UserHomeDir()
	var logFile *os.File
	if err == nil && home != "" && !serving { // a server's stderr is the log file already
		if logFile = openLog(logPath(home, runtime.GOOS)); logFile != nil {
			defer func() { _ = logFile.Close() }()
			logger.SetOutput(io.MultiWriter(os.Stderr, logFile))
		}
	}
	// fail reports a reason not to go on. Opened from Finder, the log alone
	// would look as if nothing had happened.
	fail := func(format string, args ...any) int {
		msg := fmt.Sprintf(format, args...)
		logger.Print(msg)
		switch {
		case serving:
			answerLauncher(*serveFlag, launcherFailed+msg)
		case mac && open:
			macAlert(msg)
		}
		return 1
	}
	if err != nil || home == "" {
		return fail("Your home folder is unknown: %v", err)
	}

	opener, terminal, platform := outside(runtime.GOOS, *recordFlag)
	// show hands the link to the person (or script) that started the app, on
	// stdout, and to the browser. It is a one-time link; it is never logged.
	show := func(link string) error {
		fmt.Println(link)
		if !open {
			return nil
		}
		return opener.OpenURL(context.Background(), link)
	}

	engine := newEngine(findEngine(*engineFlag, os.Getenv("VOLE_ENGINE_DIR"), exe))
	build := buildID(exe, engine)
	statePath := stateFilePath(home)

	if !serving {
		// A server may already be running: reuse it if it is this same Vole.
		if st, err := readState(statePath); err == nil {
			link, err := requestLaunchURL(context.Background(), st, build)
			if err == nil {
				if err := show(link); err != nil {
					return fail("%v", err)
				}
				return 0
			}
			if errors.Is(err, errOtherBuild) {
				logger.Printf("another version or copy of Vole was running; starting this one")
				waitForExit(statePath, st.Secret, 2*time.Second)
			}
			// Otherwise a stale file, or the port now belongs to something
			// else.
		}
		if *launcherFlag {
			link, err := startServer(exe, argv, logFile)
			if err != nil {
				return fail("%v", err)
			}
			if err := show(link); err != nil {
				return fail("%v", err)
			}
			return 0
		}
	}

	if engine.Err != nil {
		// Still start: the page explains what is missing, which is more
		// useful than an error nobody sees when launched from Finder.
		logger.Printf("%v", engine.Err)
	} else {
		logger.Printf("engine: %s", engine.Dir)
	}

	srv := newServer(ServerConfig{
		Engine:   engine,
		Terminal: terminal,
		Opener:   opener,
		Platform: platform,
		Home:     home,
		Getenv:   os.Getenv,
		Log:      logger,
		Build:    build,
		Startup:  *startupFlag,
		Idle:     *idleFlag,
	})

	ln, port, err := listen()
	if err != nil {
		return fail("Vole could not open its page on this computer: %v", err)
	}
	srv.port = port

	httpServer := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          logger,
		// Requests end with the server, and so do the engine runs behind them.
		BaseContext: func(net.Listener) context.Context { return srv.ctx },
	}

	state := instanceState{
		PID:     os.Getpid(),
		Port:    port,
		Secret:  fmt.Sprintf("%x", srv.instanceSecret),
		Started: time.Now().UTC().Format(time.RFC3339),
	}
	if err := writeState(statePath, state); err != nil {
		logger.Printf("the state file could not be written (a second launch will start its own server): %v", err)
	}
	defer removeStateIfOurs(statePath, state.Secret)

	serveErr := make(chan error, 1)
	go func() { serveErr <- httpServer.Serve(ln) }()
	go srv.watchPresence(500 * time.Millisecond)

	link := "http://127.0.0.1:" + strconv.Itoa(port) + "/?k=" + srv.launchTokens.Mint()
	if serving {
		answerLauncher(*serveFlag, link)
	} else if err := show(link); err != nil {
		// The link was printed and still works, so the server stays.
		go fail("%v", err)
	}

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)

	code := 0
	select {
	case <-srv.Done():
		if !srv.presence.Seen() {
			logger.Printf("no page ever opened")
			code = 1
		}
	case sig := <-signals:
		logger.Printf("stopping on %v", sig)
		srv.Quit()
	case err := <-serveErr:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Printf("server error: %v", err)
			code = 1
		}
		srv.Quit()
	}

	// First make sure nobody is sent here any more: opening Vole again while
	// this server winds down must start a new one.
	removeStateIfOurs(statePath, state.Secret)
	_ = ln.Close()
	srv.Shutdown()
	// Longer than the engine's own grace period (Engine.Run WaitDelay), so a
	// run that ignores the polite signal is ended before the app is.
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
	_ = httpServer.Close()
	logger.Printf("stopped")
	return code
}

// outside returns what opens things on the desktop, and the platform the page
// is told about. With record nothing is ever opened: the browser tests press
// the real buttons, also on the Mac of the person who runs them.
func outside(goos string, record bool) (Opener, Terminal, string) {
	switch {
	case record:
		// Not "darwin", so the page does not say that Terminal has opened.
		return &recordingOpener{}, &recordingTerminal{}, "none"
	case goos == "darwin":
		return macOpener{}, macTerminal{}, goos
	default:
		// Anywhere else the app is a development build: nothing is opened
		// except, on request, the page itself.
		return &xdgOpener{}, &recordingTerminal{}, goos
	}
}
