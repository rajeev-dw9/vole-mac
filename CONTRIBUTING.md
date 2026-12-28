# Contributing to Vole

Vole for macOS is a fork of [Mole CLI (macOS)](https://github.com/tw93/Mole). Report Vole problems to this fork, with your macOS version and chip in the title, not to the Mole project: its maintainers did not write or review these changes.

## Requirements

- macOS 13 or newer, on Intel or Apple Silicon
- The stock macOS Bash 3.2; the engine must keep working there, so no Bash 4 syntax (associative arrays, `${var,,}`, `mapfile`, `&>>`, `|&`, negative array indexes)
- Go 1.26+ to build the `vole status` and `vole analyze` helpers
- `brew install shfmt shellcheck bats-core golangci-lint coreutils parallel fd` for the checks and tests

## Setup

```bash
go install golang.org/x/tools/cmd/goimports@v0.49.0
git config core.hooksPath .githooks   # optional: format and lint on every commit
make build
```

## Verification

Run these on a Mac, as a normal user, since Vole refuses root:

```bash
./scripts/check.sh                       # format, lint, repository audits
MOLE_TEST_NO_AUTH=1 ./scripts/test.sh    # Bats suite, Go build, vet and tests
MOLE_TEST_NO_AUTH=1 ./vole clean --dry-run
```

`MOLE_TEST_NO_AUTH=1` keeps a run from raising a sudo, AppleScript or launchctl prompt. Internal names (`mole_*` functions, `MOLE_*` and `MO_*` variables, the Go module path) are kept from upstream on purpose.

Without a Mac, push to GitHub: the Validation and Check workflows run the same commands on macOS runners.

## Rules

Read the safety contract in [AGENTS.md](AGENTS.md) and the matching file under `.claude/rules/` before changing cleanup, uninstall, purge, optimize or Trash code. They are kept as upstream wrote them, so they say Mole and `mo` where this fork says Vole and `vole`, and they describe an installer and an update command that Vole does not have.

1. Keep changes focused.
2. Route every deletion through the helpers in `lib/core/file_ops.sh` (`safe_remove`, `safe_find_delete`, `safe_sudo_remove`, `mole_delete`). A raw `rm -rf` or `find -delete` needs a same-line `# SAFE: <reason>` comment, which `scripts/audit_destructive_sinks.py` enforces.
3. Keep `--dry-run` read-only, and keep every change to the Mac logged to `~/Library/Logs/vole/operations.log`.
4. Call BSD tools through the pinned variables (`"$STAT_BSD"`, `"$FIND_BSD"`, `"$_DATE_CMD"`), never through `PATH`.
5. Add or update a Bats or Go test that fails without your fix and passes with it. Never delete or loosen a safety test to make a change pass.
6. Vole must not gain a self-update, a download, or any request to the Mole project's servers or release pages, and must never read, change or remove a Mole install's files (`~/.config/mole`, `~/.cache/mole`, `~/Library/Logs/mole`, the `mo` and `mole` commands).
7. Describe what changed, which macOS version you tested on, and how you verified it.

By contributing you agree that your work is released under the [GPL-3.0](LICENSE) license.
