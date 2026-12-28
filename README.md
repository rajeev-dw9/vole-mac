# Vole for macOS

Vole is a cleaner for the Mac, run from the terminal with the `vole` command. It removes caches and leftovers, uninstalls apps with their files, runs bounded maintenance, maps disk usage, shows live system status, and keeps a log of everything it changed.

Vole is a fork of [Mole CLI (macOS)](https://github.com/tw93/Mole) by tw93 and contributors, licensed under [GPL-3.0](LICENSE). It is an independent project: it is not affiliated with or endorsed by the Mole project. What the fork changed is listed in [NOTICE](NOTICE). Please do not report Vole problems to the Mole project.

> [!WARNING]
> **This macOS edition was prepared on Linux and has not been run on a Mac by its authors.** The engine pins macOS tools (`/usr/bin/stat -f`, `plutil`, `mdfind`, `osascript`), so only part of it can run on Linux: there, the app was tested against a stand-in engine, and part of the engine's Bats tests pass. The rest need a Mac. Before you trust it with real files, run the included GitHub Actions workflow ([`.github/workflows/test.yml`](.github/workflows/test.yml)), which runs the full Bats and Go suites on macOS runners, or run `./scripts/test.sh` on a Mac. Start every command with `--dry-run`.

Requires macOS 13 or newer.

## Features

- **Clean**: Removes caches apps rebuild by themselves, logs, the Trash, browser caches, developer tool caches and data left by apps that are no longer installed
- **Uninstall**: Removes an app with its support files, matched by the app's exact name and bundle ID, and lets you choose which personal data goes with it
- **Optimize**: Runs a fixed list of bounded maintenance tasks, such as refreshing system caches and repairing broken preference files
- **Analyze**: Explores disk usage in an interactive map and moves what you pick to the Trash
- **Status**: Shows live CPU, memory, disks, network, power and processes with a health score
- **Purge**: Removes build output such as `node_modules` and `target` from your projects
- **Installer**: Finds installer files (`.dmg`, `.pkg`, `.iso`, `.xip`, installer `.zip`) you no longer need
- **Slim**: Removes Intel code from universal apps you own on Apple Silicon
- **History**: Lists what Vole removed, moved to the Trash or skipped, by run

## Usage

Vole.app does not put the `vole` command on your `PATH`. To use it in Terminal, move Vole.app to Applications and link it once; `vole remove` takes the link away again:

```bash
sudo mkdir -p /usr/local/bin && sudo ln -s /Applications/Vole.app/Contents/Resources/engine/vole /usr/local/bin/vole
```

```bash
vole                         # main menu
vole clean                   # clean caches, logs and the Trash
vole clean --dry-run         # preview, nothing removed
vole clean --whitelist       # choose what clean keeps
vole clean --external /Volumes/Drive   # remove macOS metadata from an external drive
vole uninstall               # pick apps to remove
vole uninstall --list        # apps and the names vole uninstall accepts
vole uninstall --dry-run slack
vole optimize                # run maintenance tasks
vole optimize --dry-run      # preview
vole analyze                 # disk map
vole analyze ~/Library
vole analyze --json ~/Library  # one machine-readable disk report
vole status                  # live system status
vole status --json           # one machine-readable snapshot
vole purge                   # pick project build output to remove
vole purge --dry-run         # preview
vole purge --paths           # folders purge scans
vole installer --dry-run     # preview installer files
vole slim --dry-run          # preview Intel code removal
vole history                 # what Vole changed, by run
vole history --json
vole touchid                 # use Touch ID for sudo
vole completion              # shell tab completion for vole
vole remove --dry-run        # preview removing Vole's own files
```

In the menus: arrow keys or `j`/`k` to move, `Space` to select, `Enter` to confirm, `/` to filter, `q` to quit. Add `--debug` to any command for a detailed log.

## Safety

Vole can remove files, so it validates paths, protects shared and system-owned locations, and asks for confirmation when an action needs it. When Vole cannot prove an item is safe to change, it skips or refuses it.

- `clean`, `uninstall`, `purge`, `installer`, `slim` and `remove` can delete files, so review them with `--dry-run` first and add `--debug` when needed
- Run Vole without `sudo`; it requests administrator access only when needed
- `vole uninstall`, `vole analyze` and `vole slim` route deletions to the Trash by default after confirmation; `clean`, `purge` and `installer` delete permanently. `vole uninstall --permanent` skips the Trash. An app installed by Homebrew is removed by Homebrew, for good; only its other files go to the Trash
- Cleanup activity is recorded in `~/Library/Logs/vole/operations.log`; review it with `vole history` or disable it with `MO_NO_OPLOG=1`
- Protect caches with `vole clean --whitelist`, or maintenance items with `vole optimize --whitelist`
- If the whitelist file cannot be read, `clean`, `purge` and `optimize` stop instead of running without it

Vole never updates itself, and nothing in it contacts the Mole project or its release pages. The `update` command, the update notice, the installer script and the Homebrew plumbing of the original were removed.

[SECURITY.md](SECURITY.md), [SECURITY_AUDIT.md](SECURITY_AUDIT.md), [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md), `AGENTS.md`, `SYNC.md` and `.claude/rules/` are the upstream project's engineering records, kept unchanged so the fork stays easy to compare with its origin. They describe Mole; where they name `mo`, `~/.config/mole` or an update or install step, read `vole`, `~/.config/vole` and "not in Vole". Their contact addresses belong to the Mole project and are not for Vole reports.

## Files

Vole keeps its own files in separate folders:

| Path | Holds |
| --- | --- |
| `~/.config/vole` | Clean and optimize whitelists, purge folders, status preferences, the last `clean --dry-run` list (`clean-list.txt`) |
| `~/.cache/vole` | Analyze cache, app inventory caches |
| `~/Library/Logs/vole` | `operations.log`, `deletions.log`, `vole.log` and the `--debug` session log |

`vole remove` moves `~/.config/vole` and `~/Library/Logs/vole` to the Trash, deletes `~/.cache/vole`, removes Vole's shell completion and a `vole` command-line link that points at the copy you ran, and then asks you to move Vole.app to the Trash yourself.

`vole clean` and `vole remove` never touch the folders of a Mole CLI on the same Mac (`~/.config/mole`, `~/.cache/mole`, `~/Library/Logs/mole`). Mole.app is treated like any other app: `vole clean` may remove its cache when it is not running, and `vole uninstall Mole` removes it, with its data if you choose that.

Vole runs from wherever its folder is (for the app, `Vole.app/Contents/Resources/engine/`); it keeps no copy of itself in the settings folder.

## Build

The engine is Bash (it runs on the stock macOS `/bin/bash` 3.2). Two helpers are Go and need Go 1.26 or newer:

```bash
make build                          # bin/analyze-go and bin/status-go for this Mac
make release-arm64 release-amd64    # bin/{analyze,status}-darwin-{arm64,amd64}, CGO disabled
./vole --version
./vole clean --dry-run
```

`vole analyze` and `vole status` run `bin/analyze-go` and `bin/status-go`. A package that ships both architectures joins the two `darwin` builds into one universal file under those names.

`./packaging/build-macos-app.sh` makes the files to share, on a Mac or on Linux: `Vole.app` in a zip (and, on a Mac, a disk image), the source archive and `SHA256SUMS`. The bundle gets an ad-hoc signature; there is no developer certificate, so macOS asks before the first launch. On Linux that signature comes from `packaging/adhoc_sign.py`, whose result has not been checked by macOS yet: run `codesign --verify --deep --strict Vole.app` on a Mac before you share such a build.

## Tests

On a Mac, as a normal user:

```bash
brew install bats-core shellcheck coreutils parallel fd
./scripts/check.sh --no-format      # lint and repository audits
./scripts/test.sh                   # Bats suite, Go build, vet and tests
```

Without a Mac, push this repository to GitHub: the **Validation** workflow runs the same suites on macOS runners, builds the helpers for both architectures and drives the engine once through its read-only and dry-run commands. The **Check** workflow runs the linters and audits. A shallow clone cannot be pushed to a new GitHub repository; run `git fetch --unshallow` first, or start a new repository from this folder.

## License and credits

GPL-3.0, see [LICENSE](LICENSE). Vole is derived from Mole CLI (macOS), copyright tw93 and the Mole contributors; see [NOTICE](NOTICE). "Mole" is the name of the upstream project and is used here only to credit it.
