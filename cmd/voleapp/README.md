# voleapp: the Vole app for macOS

`voleapp` is one Go program. It serves a small web interface on `127.0.0.1`, opens it in your browser, and stops by itself when the page is closed. Packaged, it is `Vole.app/Contents/MacOS/Vole`, with the engine (the `vole` command-line program in this repository) at `Vole.app/Contents/Resources/engine/`.

**The app itself never deletes, moves or changes anything.** It shows the engine's previews (dry runs) and live information. Every action that changes the Mac is run by the engine in Terminal.app.

This app was written and tested on Linux against a stand-in engine. Nothing here has run on a Mac yet; see [Not verified on macOS](#not-verified-on-macos).

## Pages

| Page | What it shows | Engine command the app runs | Action, in Terminal | Who confirms |
| --- | --- | --- | --- | --- |
| Clean | A tick per section, because the engine can leave out whole sections only: size, what removing it means, its items and paths; what stays and why; what needs a look. Only sections whose contents are made again by themselves start ticked. System caches are a row of their own, unticked, because the app cannot scan them. "Show full report" and the engine's file list. | `vole clean --dry-run`; reads `~/.config/vole/clean-list.txt` | `vole clean [--skip-section NAME …] [--keep-trash]` | the app |
| Apps | Name, location, what uninstalling does (the Trash, or Homebrew removes it for good), size; search and sort. Read when the page opens, and again after Terminal was opened. Vole itself is left out. | `vole uninstall --list` (JSON) | `vole uninstall -- <path of the app>`, or `vole uninstall` for the engine's picker | the engine |
| Optimize | Every task in plain words (`tasks.js`): ready to run, needs attention, nothing to do, skipped. | `vole optimize --dry-run` | `vole optimize` | the app |
| Analyze | The places of this Mac, then folder by folder: share, size, what to know before removing an item (locks), the largest files, as a list or a map. "Show in Finder" per item. Nothing is removed here. | `vole analyze --json --limit=2000 [--fresh] [-- folder]` | none (`open -R` for reveal) | |
| Status | What needs attention, by the engine's own limits (`cmd/status/metrics_health.go`), as the headline or, from two problems on, as notices. Then processor, memory, disks, network, battery, temperature and Bluetooth, each with details to open, and the busiest processes. Refreshes every 2 s. | one `vole status --watch --interval 2s` while the page is open | none | |
| Build output | Folders the engine would remove, by project, with what removing each one costs; what it left alone and why; where it looks. | `vole purge --dry-run` | `vole purge` | the engine |
| Installers | Installer files the engine found. Shown only if the engine has `bin/installer.sh`. | `vole installer --dry-run` | `vole installer` | the engine |
| History | Runs by day from the engine's logs; each opens to what it removed, moved to the Trash, left in place or failed on. | `vole history --json --no-previews --limit 100` | none | |

Machine-readable engine output (JSON): `uninstall --list`, `analyze --json`, `status --watch` (one object per line), `history --json`. Text reports parsed by the app: the `clean`, `optimize`, `purge` and `installer` dry runs, and `clean-list.txt`.

The engine has no `--porcelain`, `--skip` or `--only-file` on macOS, so single items cannot be chosen: the list is what the engine would do. Whole sections of Clean can be left out (`--skip-section`), and the engine's own editors for the keep list (`--whitelist`) and project folders open in Terminal.

The areas of Clean overlap: three of them sweep whole folders that others list again. `clean-model.js` works out the total from the rows and the engine's file list: a folder counts once, one that stays because its own area is left out does not count, and the total is never more than the engine's own. Which folders the engine keeps for an area that found nothing is not in its output, so with such a sweep ticked the page says "up to" ("about" when a size is missing too). The page calls two sections by another name (`areaName`); the command keeps the engine's.

### Who confirms

The engine's `clean` and `optimize` have **no confirmation of their own**. `vole clean` in a terminal asks only whether to include system caches (and not even that when sudo is already unlocked), and may explain macOS permissions once, then deletes; `vole optimize` may ask for the admin password, nothing else. So for these two the app is the last question:

- "Clean in Terminal" and "Optimize in Terminal" exist only on the review list, after a scan.
- Pressing one opens the app's own dialog, which says what will happen and what Terminal asks first, with a red confirming button. Cancel has the focus.
- The server enforces the same thing (`confirmedActions` in `terminal.go`): it opens Terminal for `clean` or `optimize` only if the request says `confirmed: true`, a preview of that kind finished within the last 15 minutes, and that preview is the one the page was showing (`preview`, its id) has not already been used, and was made with the lists the engine would read now (`lists.go`): `whitelist` and `purge_paths` for clean, `whitelist_optimize` (or the older `whitelist_checks`) for optimize. The engine reads them again when it runs, so an item unprotected after the scan would be removed without having been on the list. Otherwise 400 or 409. The preview is taken before Terminal opens, so two clicks open one command. Tests: `TestCleanAndOptimizeNeedAPreviewAndAConfirmation`, `TestConfirmationNamesThePreview`, `TestConfirmationNeedsTheListsOfThePreview`, `TestOnePreviewOpensOneCommand`.

`purge`, `installer` and `uninstall` show their own list in Terminal and wait for Enter, so the app adds no second prompt.

## Files

```
main.go        flags, single instance, start, stop
launcher.go    the short-lived program Finder starts, and the log file
server.go      routes, request guards, the JSON API
reply.go       answers that take longer than a browser waits
status.go      the running `status --watch` behind the Status page
about.go       version labels, "was Vole moved or updated?", project folders
lists.go       the person's own lists: did they change since a scan?
jobs.go        preview jobs (one dry run of each kind at a time)
engine.go      finding the engine, running it with a fixed environment
parse.go       text reports -> rows (pure functions)
terminal.go    the Terminal hand-off and "Reveal in Finder"
instance.go    state file, second-launch handshake, one-time tokens
presence.go    "is a page still open?"
proc_*.go, owner_*.go, launcher_*.go   process groups, file ownership, sessions (unix / other)
ui/            the embedded interface: index.html, app.css, js/ (ES modules)
uitest/        Node tests and fixtures
uitest/browser.mjs, firefox.mjs      start and drive a headless browser
uitest/browser/  tests in a real browser: every page, state and safety promise
uitest/states.mjs, screenshots.mjs   the states the layout tests and the screenshots go through
testdata/engine/   the fake engine
package.json   marks ui/js as ES modules for Node; no dependencies
```

`ui/js/`: `format.js`, `model.js` (server data -> what a page draws), `tasks.js` (plain words for the engine's maintenance tasks; `uitest/tasks.test.mjs` compares it with `lib/optimize/catalog.sh`), `clean-model.js` (the same for Clean, with its consequence texts and the question before Terminal) and the first half of `ledger.js` are pure and tested with Node. `dom.js`, `table.js`, `ledger.js`, `ui.js`, `flow.js`, `jobs.js`, `api.js`, `app.js` and `pages/*.js` touch the DOM. `status-mark.js` draws the mark beside Status in the sidebar; every page that reads `/api/status` hands its reading to it. `sizes.js` keeps what Analyze measured and decides when to ask for `fresh`. There is no framework, no build step and no request to any other host. Text from the engine reaches the page only through `textContent`; names from the disk go through `name()`, which isolates right-to-left text and shows invisible direction controls.

## Interface components

The interface follows `design/DESIGN.md` ("Ledger"). `#/components` (`?show=ledger|unknown|areas|pieces`, `?part=dialog`) draws every component with sample data; look there first.

**Frame** (`ui.js`): `pageShell(main, {title, lede})` draws title bar, band, tool row, content and status line, and returns `setHead({headline, line, tone})` (`tone`: `warn`, `failed`), `setButtons(...buttons)` (one `primary`, last), `setTools(...nodes)`, `setBody(...nodes)`, `setStatus(left, right)`, `announceHead()`. A view can carry its headline: `setBody(head({headline, line}), table.el)`. When a control that had the focus goes away, the headline gets it. Passing the same buttons again changes nothing.

**Table** (`table.js`): `createTable({label, columns, onCheck(id, on), onCheckAll(on), onOpen(id), onAction(id, actionId), onExpand(id, open), onSort({key, dir}), highlight})` returns `{el, update({rows, sort, all}), expand(id, open)}`. The page owns the data and calls `update()` with everything; rows keep their elements, the focus and their open state by `id`.

- Column: `{key, label, width, num, sort, under, hide, narrow, actions, quiet}`. The first column is the name; the last stays at every width. An `under` cell is for sentences the person must read: it is never cut. Below 1000 px it moves under the name and `hide` drops the column; `width` is a CSS grid size and must not depend on content (`auto` would break the alignment); `narrow` replaces it below 1000 px; `quiet` hides the label from sight only.
- Row: `{id, name, cells, check, locked, blank, go, children, details, open, mark, icon, tag, actions, strong, divider, quiet, current, path, wrap}`. `check`: `true`, `false`, `'mixed'`, or left out (`groupCheck(states)` works it out for a group); `locked`: the reason there is no tick; `blank`: no tick, but its place stays free, so the names line up; `go`: the name opens something (`onOpen`); `children` and `details` (a node or a function) give the row a chevron; `mark`: `done`, `skipped`, `failed`, `warn`, `current`, `waiting`, `none`; `path`: monospace; `wrap`: never cut the name.
- Cell: text, `{text, tone, icon, title}` (`tone`: `quiet`, `warn`, `fail`) or a node.
- Keyboard: one stop per row, Up and Down walk, Left and Right close and open, Space ticks, Enter opens. A control in `details` keeps the focus through a redraw by its place in there, so give a row's details the same controls in the same order each time.

**Ledger** (`ledger.js`): `createLedger({names, unit, verb, labels, sizes, title})` returns `{el, update(status)}`; `update` takes the running job's status and returns the model for `ledgerWords(model, {verb, unit, calm})` -> `{headline, line}`. A finished area says "Nothing found" only if the engine skipped nothing there and has nothing for the person to look at; otherwise it says "Skipped: reason" or "2 to look at" with the matching mark. `areaList([{name, detail, last}])` is the table before a scan.

**Flow** (`flow.js`): `mountFlow(ctx, spec)` runs start, ledger, review and hand-off for Clean, Optimize, Build output and Installers.

- `start: {headline, line, button, nodes(), head, status}` (`head`: a `head()` the page goes on changing; `status`: the status line); `working: {verb, unit, names, calm, stop, labels, sizes, nodes()}` (`nodes`: shown instead of a ledger while an engine command that reports nothing works: `purge`, `installer`); `denied`: under a failed scan, what to do if macOS kept Vole out; `again`: the label of the second scan; `noun`: `'check'` where the page does not call it a scan; `working.plain(status)`: the running status with other names for the ledger (Optimize).
- `review(result, status)` returns `{headline, line, nodes, after, status, actionLabel, empty, told, onButton(button)}` (`told`: the view says itself that the scan was cut short; `onButton` gets the action button, to turn it off while nothing is ticked) and whatever else the page needs back in `action`.
- `action: {label, texts: {opened, elsewhere}, confirm(view), body(view)}`: `confirm` returns the options of `confirmDialog`; `body` returns extra fields for `POST terminal`, such as `skip_sections`. The flow adds `confirmed` and the preview's id. A run that is not `complete` gets a notice and no action button.
- `openInTerminal(action, {path, …})` and `terminalMessage(outcome, texts)` are for other pages (Apps). The outcome is `{opened, command}`, `{error, command}`, `{stale}` (the server refused the list, 409), or `{unsure}`: only the answer was lost and the command may be running, so never say that nothing changed.
- A list the server refused keeps its rows, with the reason above them, but only a new scan can be started from it.

**Sizes**: `numeral()` (`model.js`) gives `{value, unit, plus}`; `plus` marks a lower limit. Write it with `joinSize()` (`format.js`): "15.6 GB+", the same everywhere. The sidebar figure of Clean is `cleanFound()` (`clean-model.js`), the sum of the page's own rows, not the engine's total.

**Pieces** (`ui.js`): `button(label, {primary, small, onClick, disabled, title, refresh})` (`refresh` marks the button Option-R presses), `notice`, `searchField` (Option-F), `textField`, `segmented`, `breadcrumb` (`[{label, title, onClick}]`), `meterBar({percent, label, tone, mark})`, `sparkline({values, label, max, points})` (`points`: how many values the full width stands for), `detailView({facts, paths, more, actions})`, `footnote`, `commandBox`, `disclosure`, `confirmDialog({title, lines, items, notes, confirmLabel, danger})` (resolves `true` or `false`; leaving the page cancels it), `infoDialog`, `setNavFigure(id, content, label)`; from `dom.js`: `h`, `icon`, `name`, `patch`, `announce`, `toast`. In the tool row, the class `push` moves what follows to the right.

**Numbers** (`format.js`): `formatBytes` (storage, base 1000), `formatMemory` (base 1024), `spaceSize` and `sizeBytes` for the engine's size text, `formatRate`, `formatAgo`, `formatWhen`; `sentence` gives an engine error its capital and full stop. A missing value reads "Not known".

## Security model

The server is reachable by every program on the Mac and by every web page the browser has open, so each request has to prove it comes from Vole's own page.

| Measure | Where | Test |
| --- | --- | --- |
| Listens on `127.0.0.1` only, random free port | `listen` | `TestListenIsLoopbackOnly` |
| One-time launch link: `/?k=<token>` is exchanged for an `HttpOnly; SameSite=Strict` session cookie, then redirected to `/#t=<page token>`. The launch token works once and expires after 3 minutes. | `handleLaunchLink`, `tokenStore` | `TestLaunchLinkSetsCookieOnce`, `TestLaunchTokenExpires` |
| Every `/api/*` request needs the cookie **and** the page token as `X-Vole`. The cookie alone is not enough: browsers send it to every other server on `127.0.0.1` too, whatever its port. The token is only in the address after `#`, which no server sees, and is never given to a browser that shows up with just the cookie. A cross-site page cannot send the header without a CORS preflight, and no preflight is ever approved. | `checkAPI`, `handleLaunchLink` | `TestAPIRequiresCookieHeaderAndHost`, `TestLaunchLinkSetsCookieOnce`, `TestSecurityHeaders` |
| `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding), for every path | `hostAllowed` | `TestAPIRequiresCookieHeaderAndHost` |
| `Origin` and `Sec-Fetch-Site`, when present, must be same-origin | `checkAPI` | same |
| Anything that changes state or opens something is POST only, and POST must be `application/json` | routes, `apiMethods`, `checkAPI` | same (405 and 415 cases) |
| `Content-Security-Policy: default-src 'self'` (no inline script or style, no framing), `nosniff`, `no-referrer`, `no-store` | `securityHeaders` | `TestSecurityHeaders`, `TestStaticFiles` |
| The API runs fixed engine commands only. Request data that reaches the engine: an Analyze folder (absolute, cleaned, must exist, passed after `--`). | `previewKinds`, `handleAnalyze`, `validateDirPath` | `TestAnalyze`, `TestPurgeAndInstallerPreviews` |
| Terminal: a fixed table of commands; the only free values are an app's path and names of clean sections, and each must be one the engine's own list or preview returned | `terminalActions`, `handleTerminal` | `TestTerminalHandOff`, `TestApps`, `TestCleanLeavesOutSections` |
| Commands that do not ask (clean, optimize) need the fresh, complete, unused preview that was on screen, made with the present keep list and project folders, and an explicit confirmation | `confirmedActions`, `ClaimPreview`, `scanLists` | `TestCleanAndOptimizeNeedAPreviewAndAConfirmation`, `TestConfirmationNamesThePreview`, `TestConfirmationNeedsTheListsOfThePreview` |
| Reveal: only a path the engine's analyze returned | `handleReveal` | `TestRevealOnlyWhatTheEngineListed` |
| No shell anywhere: `exec.Command` with argument vectors | `Engine.Run`, `macTerminal`, `macOpener` | `TestEngineRunUsesTheCleanEnvironment` |
| The engine gets a fixed environment and nothing else: `NO_COLOR=1`, `TERM=dumb`, a `PATH` worked out once at startup (`enginePath`, `/etc/paths`, `/etc/paths.d` and the usual per-user tool folders that exist; the person's shell is not started), `HOME`, `USER`, `LOGNAME`, `LANG`, `TMPDIR`, `MOLE_OPTIMIZE_SHOW_OUTCOME=1`, and three `MO_TIMEOUT_*` values that make a cancelled run stop at once. The engine's test seams (`MOLE_TEST_MODE`, `MOLE_TEST_NO_AUTH`, …) cannot pass through. A confirmed clean or optimize gets the same `PATH`, `HOME` and so on in Terminal (`ConfirmedRunPrefix`), so it cannot find more than its preview did. stdin is `/dev/null`; there is a timeout, an output limit, and its own process group. | `engineEnv`, `Engine.Run` | `TestEngineEnvIsExplicit`, `TestConfirmedRunSeesThePreviewsEnvironment`, `TestToolPath`, `TestEngineCancelReachesATimedStep`, `TestEngineRunUsesTheCleanEnvironment`, `TestEngineRunTimeoutStopsTheWholeGroup`, `TestEngineRunCapsOutput` |
| Parsed text never decides an action; unknown lines go to "Other" | `parse.go` | `parse_test.go` |
| The log (`~/Library/Logs/vole/app.log`, mode 0600, started over above 1 MB; also stderr) never contains a token, link or secret | `openLog`, `main.go` | `TestLauncherLeavesTheServerRunning`, `TestLogFile`; there is no request log |
| The launch link is not an argument of any program where that can be avoided: other accounts can list those. On macOS it goes to `osascript` on stdin (`open location`); `/usr/bin/open` is only the fallback. `xdg-open` (Linux, `--open`) has no other way. | `macOpener.OpenURL` | `TestOnlyLaunchLinksAreOpened` |

### The Terminal hand-off

The command line is the engine path, a fixed subcommand, for clean optionally `--skip-section` and a section name (repeated) and `--keep-trash`, and for uninstall optionally `--` and the path of the app. A path, not a name: the engine matches names loosely, and two apps can share one. Each word is quoted for the shell: single quotes, with `'` written as `'\''`. Control characters (so newlines), invalid UTF-8, bidirectional overrides, **backslashes** and **exclamation marks** are refused instead of quoted. csh and tcsh replace `!word` with an earlier command even inside single quotes. Backslashes are refused because Terminal runs the line in the user's login shell, and fish reads `\'` inside single quotes differently from sh, bash and zsh. An app whose path cannot be passed gets the engine's picker instead (`by_name: false`).

The line is handed to AppleScript as an argument (`osascript -e 'on run argv' ... -e 'do script (item 1 of argv)' ... <line>`), never pasted into AppleScript source, so there is no AppleScript quoting to get wrong. `TestShellQuote`, `TestShellQuoteRoundTrip` and `TestTerminalCommandSurvivesTheShell` run hostile names through the shells installed on the test machine (sh, bash, zsh, dash) and check that the engine receives exactly the name; `TestOsascriptArgs` checks the script lines contain no command text.

`do script` types the line, often before the shell in the new window is ready, and until then macOS is expected to keep at most 1024 bytes of it. A clean that lost its last `--skip-section` words would remove what the person left out. So a confirmed command is one argument, `/bin/sh -c '{ … ; }'` (inside it, words are in double quotes where possible): a line that lost its end, wherever, is a syntax error and runs nothing (`TestPartOfAConfirmedCommandDoesNotRun`). And a command of more than 1000 bytes (`maxTypedLine`), which the `PATH` of a developer's Mac and a dozen section names easily make, is not typed at all: it goes into a file only the user can read, `~/.cache/vole/run-*.sh`, and `/bin/sh` with that path is typed (`runFile`, `TestLongCommandGoesThroughAFile`). The file deletes itself before it does anything else, so a run that was confirmed once cannot be repeated from the shell's history. The page still shows the command itself; if the file cannot be written, that is the one to paste. `PATH` is never shortened to make it fit: without a tool, the engine may clean its cache in another way than the preview showed.

If Terminal cannot be opened, the page shows the command so it can be pasted by hand.

### One instance

A running server writes `~/.cache/vole/app.json` (mode 0600, folder 0700): pid, port and a secret. A second launch reads it and refuses it unless it is a regular file owned by the user with no group or other permission bits and plausible content. It then proves the listener on that port is Vole with an HMAC over a fresh nonce in both directions (the secret is never sent), receives a new one-time launch link, opens the browser and exits. A stale file, a dead port or another program on the port lead to a normal start.

The request also names the build: program, engine folder and version (`buildID`). A server of another build (Vole was updated, or a copy in another folder was opened), or one whose engine is no longer the one it started with, answers 409 and quits, unless a scan is running there; the new launch starts its own server. A page that stays open on a moved engine says so (`engine_error`). A server that is quitting answers 503. Tests: `instance_test.go`.

### The launcher

Finder starts the program of an app only when the app is not running; for a running one it sends an event that a plain Go program never sees. If the program in the bundle were the server, opening Vole again to get back to a lost page would do nothing. So inside a bundle the program is a launcher (`--launcher`, on by default there): it looks for a running server; without one it starts itself again as the server (`--serve-fd`, in a session of its own, output to the log file) and receives the link over a pipe; it opens the page and exits. When something fails before there is a page (no home folder, no port, no browser), it logs the reason, shows it in a macOS alert and exits with 1. Tests: `launcher_test.go`; `--launcher` works on Linux too.

### Stopping

Pages hold a streaming request open (`/api/presence`, at most 3 of them, because a browser opens only six connections to one address); the browser closes it when the tab goes away, and background-tab timer throttling does not affect it. Pages also send a heartbeat every 3 s. The server stops 8 s after the last stream closed and the last heartbeat arrived (a reload reconnects well within that), at once on "Quit Vole", and after 90 s if no page ever opened (exit status 1). A second launch grants its page the same 90 s. Stopping first removes the state file and closes the port, then cancels running dry runs. Tests: `presence_test.go`.

## API

All under `/api/`, all JSON, all requiring the session cookie and `X-Vole: <page token>`. The page gets that token once, in the address the launch link redirects to (`/#t=<64 hex digits>`; other query parameters stay in front of the `#`). `api.js` reads it before the router looks at the hash, keeps it in `sessionStorage` (which, unlike a cookie, is separate per port and per tab), and removes it from the address. A missing or wrong cookie or token is a 401: the page shows "open Vole again".

| Method and path | Does |
| --- | --- |
| `GET about` | `name`, `version` and `codename` (the `VERSION="…"` and `VERSION_NAME="…"` lines of the engine's entry script), `engine_base` (the upstream version the engine is based on), licence, credit, home folder, `engine_ok`, `engine_error` (also when Vole.app was moved or replaced while it runs), features |
| `POST heartbeat` · `GET presence` · `POST quit` | lifecycle. `presence` answers 204 when 3 streams are already open: that page lives on its heartbeat and asks again after a few seconds |
| `POST preview/{clean,optimize,purge,installer}/start` | start that dry run, or return the one already running |
| `GET preview/{kind}` | `{id, state: idle\|running\|done\|failed\|cancelled, activity, seen, total, elapsed_ms, age_ms, error, result}`; while clean or optimize runs also `sections` (the names it should visit, in order) and `parsed` (the report of the finished ones); `result` has `report` (the raw text), `parsed`, `exit_code`, `complete`, `problem` (why a run is not complete), `sections` (the names it was expected to visit, when known), and for clean `list` |
| `POST preview/{kind}/cancel` | stop it |
| `GET apps` | `{apps: [{name, bundle_id, source, uninstall_name, path, size, size_bytes, by_name}]}`. `by_name` is false when the app's path cannot be passed to Terminal safely; offer the engine's picker (`uninstall` without a path) for it. Slow answer, see below |
| `POST terminal` `{action, path?, preview?, confirmed?, skip_sections?}` | open an engine command in Terminal; answers `{ok, command, opened}`. Slow answer. See below |
| `POST analyze` `{path?, fresh?}` | the engine's analyze JSON, without a path the overview; `fresh: true` ignores the engine's caches ("Measure again"). At most the 2000 largest items; `omitted_count` and `omitted_size` say what was left out. A newer request replaces a running one, which then answers 409. Slow answer |
| `POST reveal` `{path}` | `open -R` for a path analyze returned (about 100,000 items are remembered, the oldest folder is forgotten first); 400 means measure that folder again |
| `GET status` | the newest full snapshot of one running `status --watch`, passed through. The watch starts with the first request (which waits for the first full snapshot), and stops 10 s after the last one was answered. Only the first, quick snapshot of a watch is passed over for lacking the processes; a later one without `process_collected_at` is served, because the rest of it is good |
| `GET purge-paths` | `{paths: […], configured: bool, searches: bool}`: the project folders Build output looks in, from `~/.config/vole/purge_paths`, without `#` lines; a ` #` after a path is part of the name, as the engine reads it. `searches`: there is no such file, so the next scan searches the home folder for projects; a file without folders means the engine's usual ones |
| `GET history` | the engine's history JSON, passed through: `sessions`, `deletions` (what `mole_delete` handled, with exact sizes and refusals) and `operations` (the newest rows of the operations log that changed something or failed, 5 per entry of the limit; only these name what Clean and Build output removed). Slow answer |

**Terminal actions.** `clean` and `optimize` need `confirmed: true` (else 400) and `preview`: the `id` of the finished preview the person was looking at. 409, with a sentence for the person, when that preview is not the current one, did not finish completely, is older than 15 minutes, was already used, or was made before the keep list or project folders changed ("Your keep list changed. Scan again."); the page should then read the preview again. One preview opens one command, also when two requests arrive at once; if Terminal cannot be opened the preview can be confirmed again, and the 502 has `error` (a sentence), `detail` (what osascript said) and `command`. `clean` also takes `skip_sections`, names exactly as in the preview's sections, or `System`, which the preview cannot cover; an unknown name is a 400. The page sends every section that is not ticked, also those where nothing was found, so nothing is removed that was not on the list. The server, not the page, adds `--keep-trash` when the preview did not list the Trash: it was empty then, or macOS hid it from Vole, and Terminal must not empty it unseen (`TestCleanKeepsATrashThePreviewDidNotList`). `uninstall` takes `path`, exactly as `GET apps` returned it. `purge` and `installer` take nothing. `clean-protect`, `optimize-protect` and `purge-paths` open the engine's list editors (`clean --whitelist`, `optimize --whitelist`, `purge --paths`); they delete nothing and need no confirmation; a preview made before a change saved there can no longer be confirmed. 502 with `{error, command}` when Terminal could not be opened, or the command is too long to be typed and could not be saved to a file either: show the command. The preview is then still unused.

**Slow answers.** Safari gives up on a request that is silent for 60 s, and an analysis, an app list or the first permission prompt for Terminal can take longer. When such an answer is not ready after 15 s the server sends status 200 and one space every 15 s (JSON allows leading spaces), then the body. An error that arrives after that point cannot change the status, so its body carries it: `{"error": "…", "status": 502}`. The page treats any body with `error` and `status` as that error.

`POST /instance/launch` (outside `/api/`) is the second-launch handshake.

`complete` says the engine reached the end of its scan (`judgePreview`). The proof is the closing summary of the report, not the exit status alone: `optimize` ends with 1 when one task failed inside a whole report, and `purge` with 1 when it kept a folder that is in use. A run that was cut short stays `done` when it has rows to show, with `complete: false` and `problem`; without rows it is `failed`, and `result` still carries what it printed. A cut-short preview can never be confirmed.

## Running it on Linux with the fake engine

Only parts of the macOS engine run on Linux, so the app's tests use a stand-in: `testdata/engine/vole` prints canned output for every subcommand the app uses; each sample is modelled on the engine source, and comments in the script say which file. It refuses `clean`, `optimize`, `purge` and `installer` without `--dry-run`, and `uninstall` without `--list`. It changes nothing; it writes one file (the dry-run list) and only into a `HOME` that contains the marker `.vole-fake-home`. Settings in that marker file (`delay=0.4`, `fail=clean`, `hang=optimize`, `empty=1`, `cut=purge`, `die=clean`, `taskfail=1`; the script's header explains them) simulate slow, failing, hanging, empty and cut-short runs.

```bash
cd vole-mac
go build -o /tmp/voleapp ./cmd/voleapp
mkdir -p /tmp/vole-home && touch /tmp/vole-home/.vole-fake-home
HOME=/tmp/vole-home /tmp/voleapp --engine cmd/voleapp/testdata/engine
# prints a one-time link such as http://127.0.0.1:41234/?k=…  Open it in a browser.
# On Linux nothing is opened for you unless you add --open.
```

Off macOS the Terminal hand-off and "Reveal" only record what they would have done, and the page shows the command.

Flags: `--engine DIR` (else `VOLE_ENGINE_DIR`, else `../Resources/engine` beside the executable, else a parent folder holding `vole` and `lib/core`), `--open[=false]`, `--idle 8s`, `--startup 90s`, `--launcher`, `--record` (for tests: opens nothing, on a Mac too, whatever `--open` says; the hand-off and Reveal are only recorded, as on Linux).

Page switches, for tests and screenshots only (they change what is drawn, never what is done): `?theme=dark|light`, `?demo=start|working` (hold a page in that state), `?auto=1` (start the page's preview on load), `?path=…` (with `auto=1` on Analyze), `?still=1` (no presence stream), and the page `#/components` (every shared component).

## Tests

```bash
go test ./cmd/voleapp/...
go vet ./cmd/voleapp/ && GOOS=darwin go vet ./cmd/voleapp/ && gofmt -l cmd/voleapp
(cd cmd/voleapp && node --test uitest/*.test.mjs)   # Node 22, no packages
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -o /dev/null ./cmd/voleapp
CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -o /dev/null ./cmd/voleapp
```

`uitest/fixtures/*.json` is what the server returns for the fake engine; the JavaScript tests read it, and `TestUIFixturesAreCurrent` fails if it goes stale (`go test ./cmd/voleapp -run UIFixtures -update-fixtures` rewrites it). `clean-shared.json` is the exception: a dry run of the real engine on Linux, in a small made-up home folder, with overlapping areas.

The same pages in a real, headless browser, driven over the DevTools protocol. Each file builds and starts its own app with the fake engine, a throwaway `HOME` and a throwaway browser profile, takes less than a minute, and fails on any console message or outside request:

```bash
cd cmd/voleapp
node --test --test-concurrency=4 uitest/browser/*.test.mjs
```

| File | What it holds the page to |
| --- | --- |
| `safety` | nothing is confirmed without a complete, fresh preview; what is not ticked is in the command as `--skip-section`; a cut-short scan is refused; a lost answer is not called "nothing changed" |
| `names` | hostile file, app and volume names stay text |
| `keyboard`, `shell` | every page by keyboard alone; focus, dialogs, menu, headline |
| `flow`, `analyze`, `apps`, `status`, `records` | what each page does |
| `layout-*` | every state of `states.mjs` at 1100x760, 760x600, 700x500 and at 200% zoom: nothing cut, overlapping or unnamed |
| `lifecycle` | Quit, a server that went away, a used launch link, an engine that was moved |
| `monkey` | random clicks and keys; `MONKEY_SEED` and `MONKEY_SECONDS` repeat or lengthen a run |

They press the buttons that open Terminal, Finder and your browser, so `harness.mjs` always starts the app with `--record`, which opens none of them. Never start it for a test without that flag: on a Mac it would open real Terminal windows and use up the one-time link in your own browser. On a Mac, `VOLE_SHOT_BROWSER` must name the program inside the browser's bundle, such as `/Applications/Chromium.app/Contents/MacOS/Chromium`. None of these tests has run on a Mac yet.

Screenshots of every state, light and dark, at 1100x760 and 700x500:

```bash
node cmd/voleapp/uitest/screenshots.mjs <folder> [name-filter] [clean|free|rest]
```

`VOLEAPP` names a built `voleapp`, so that not every file builds one. The browser is `brave-browser` unless `VOLE_SHOT_BROWSER` names another of the Chromium family or, for the tests, Firefox (over WebDriver BiDi); `BROWSER` is deliberately ignored, because editors set it to helpers that open your real browser.

## Not verified on macOS

Everything below needs a real Mac. None of it could be run here.

- **Real engine output.** The parsers were written from the engine source and its Bats tests. A real `vole clean --dry-run` has many more row shapes than the fake; unknown ones appear under "Other" or as plain rows, and "Show full report" always has the engine's text. How long the real dry runs take, and whether any of them waits for input without a terminal, is unknown (stdin is `/dev/null`, and each has a timeout).
- **That the dry runs change nothing.** The app trusts the engine's `--dry-run` for clean, optimize, purge and installer. That was read in the source, not observed.
- **`clean-list.txt` location.** The app reads `~/.config/vole/clean-list.txt`. If the engine writes it elsewhere, the file list is simply not shown.
- **Terminal hand-off.** `osascript` with `on run argv` and `do script`, the Automation permission prompt ("Vole wants to control Terminal"; the bundle needs `NSAppleEventsUsageDescription`), what happens when it is denied, the extra empty window Terminal may open when it was not running, and that macOS still attributes the prompt to Vole when the server was started by the launcher. Login shells other than sh, bash, zsh and fish were not considered. How much of a long line really reaches a new window, also with a slow `.zshrc`: that 1000 bytes is a safe limit is an assumption.
- **What Terminal shows for clean.** The confirmation dialog describes the engine's sudo question (Enter, Space, Esc) from the source.
- **Opening the page.** That `osascript` with `open location` on stdin opens the default browser without a permission prompt, the `/usr/bin/open` fallback, and `open -R` for Reveal.
- **Browsers.** The browser tests pass on Linux with Brave (Chromium) and Firefox 162. Every page and one confirmed clean were also opened in WebKitGTK 2.50, the engine Safari shares, without an error; that is not Safari itself, and not as old as 16.4, the oldest one the page is written for. In Safari on a Mac: that spaces sent every 15 s keep a long request alive, the page token after `#` surviving the redirect, the `SameSite=Strict` cookie set on the redirect after an externally opened link, ES modules, `<dialog>`, the streaming `fetch` used for presence, the CSS (grid rows, `:has()` for the row's focus ring, `color-mix()`), Web Locks.
- **Launch from Finder.** The environment there (no `LANG`, a short `PATH`), behaviour as an `LSUIElement` app whose program exits at once, that each double-click really runs the launcher again, that the server outlives it, the alert for start-up failures, Gatekeeper on an unsigned build.
- **`status --watch` cost.** One engine process stays running while the Status page is visible, and ends 10 s after the last request. Its load on a real Mac was not measured.
- **Stopping.** That closing the tab ends the presence stream promptly in each browser, and that the engine's process group really ends on cancel on macOS.
- **Progress totals.** The expected names are read from the engine's own lists, `_optimize_catalog_register` in `lib/optimize/catalog.sh` and `CLEAN_SECTION_NAMES` in `bin/clean.sh`; if those change shape the total is unknown (`TestExpectedSections` notices).
- **Two launches at the same instant** can both start a server; the later one wins the state file. Not handled.
