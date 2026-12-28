#!/usr/bin/env python3
"""Every row of docs/incidents.md names real commits, a known layer and a catcher the code defines.

    python3 scripts/audit_incidents.py [--ledger PATH]

The incident table is the eval set for the review layers (docs/incidents.md
says why and what each layer means). A row fails when its ID repeats, its
Reported cell is not a date, its Fixed commit is missing or does not resolve,
its Introduced commit is neither `unknown` nor a commit, its layer is not one
of LAYERS, or a backticked catcher is defined nowhere: not a Bats test name,
a Go Test function, a Python test function or a file in this repository
(REMOVED_WITH_FEATURE names the upstream catchers this fork removed with
their feature).

In a shallow clone (the Check and Validation workflows check out one commit)
the commits cannot be resolved and are only shape-checked, which the output
says; the Security Checks job checks out full history and resolves them. The
same holds for a repository that does not contain the upstream fork point
(FORK_POINT), since the ledger's commits are upstream history.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
LEDGER = PROJECT_ROOT / "docs" / "incidents.md"
LAYERS = ("write-time", "check", "unit", "compat", "review", "e2e", "release", "field")
COLUMNS = ["ID", "Reported", "Symptom", "Introduced", "Fixed", "Layer", "Caught by"]
SHA = re.compile(r"^[0-9a-f]{7,40}$")
BATS_TEST = re.compile(r"""^\s*@test\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*\{""")
GO_TEST = re.compile(r"^func\s+(Test[A-Za-z0-9_]*)\s*\(", re.MULTILINE)
PY_TEST = re.compile(r"^\s*def\s+(test_[A-Za-z0-9_]*)\s*\(", re.MULTILINE)
SKIP_PARTS = {".git", "node_modules"}
# The upstream commit Vole was forked from. The ledger's commits are upstream
# history; a Vole repository started as a fresh `git init` of this tree does
# not hold them, and then they can only be shape-checked, like a shallow clone.
FORK_POINT = "7c67ea2be65d0fa8be63fe0880a093ddb6001323"
# Vole removed upstream's installer, self-update, Homebrew plumbing, Nix
# package and Raycast launchers together with their tests. The upstream ledger
# rows that name those tests are kept as history; their catchers are listed
# here by name so every other row is still held to a defined test. A listed
# name that is defined again, or that no row cites any more, fails, so the
# list can only shrink.
REMOVED_WITH_FEATURE = frozenset(
    {
        "Ctrl-C in a terminal stops a Homebrew update that holds the terminal (#2121)",
        "Ctrl-C stops a Homebrew update at once even with a timeout binary installed (#2121)",
        "Homebrew update reads already installed from an upgrade output larger than a pipe buffer",
        "Raycast runs the command before activating Terminal on cold start (#2543)",
        "background update lookup waits longer and follows the system proxy while foreground lookups do not",
        "install_files chmods only Mole-installed bin scripts in a shared config dir",
        "install_files does not follow a pre-existing symlink at a Mole bin target",
        "install_files keeps the pinned launcher and names a safe next step when a config directory refuses the copy",
        "install_files replaces read-only files an earlier sudo install left in the config tree",
        "installer allows manual reinstall beside a Homebrew keg when install dir holds the pinned launcher",
        "installer probes run the system perl, not a broken PATH shim (#2149)",
        "installer update leaves a Homebrew Mole it did not invoke alone",
        "interactive_main_menu U shortcut runs the update the notice offers",
        "mo update does not call an upgrade the latest version when brew update failed",
        "mo update does not report the latest version when brew update failed",
        "mole --version recognizes only a same-prefix Homebrew opt alias",
        "nightly commit lookup keeps the SHA from a large GitHub response",
        "stable discovery falls back to git release tags when HTTP API lookups fail",
        "test_analyze_json_silent_pty",
    }
)


def _source_files(directory: str, pattern: str):
    base = PROJECT_ROOT / directory
    if not base.is_dir():
        return
    for path in sorted(base.rglob(pattern)):
        parts = path.relative_to(PROJECT_ROOT).parts
        if SKIP_PARTS.intersection(parts) or any(part.startswith("tmp-") for part in parts):
            continue
        yield path


def defined_catchers() -> set[str]:
    names: set[str] = set()
    for path in _source_files("tests", "*.bats"):
        for line in path.read_text("utf-8", errors="replace").splitlines():
            match = BATS_TEST.match(line)
            if match:
                name = match.group(1) if match.group(1) is not None else match.group(2)
                names.add(re.sub(r"\\(.)", r"\1", name))
    for directory in ("cmd", "internal"):
        for path in _source_files(directory, "*_test.go"):
            names.update(GO_TEST.findall(path.read_text("utf-8", errors="replace")))
    for directory in ("tests", "scripts"):
        for path in _source_files(directory, "*.py"):
            names.update(PY_TEST.findall(path.read_text("utf-8", errors="replace")))
    return names


def is_defined(catcher: str, defined: set[str]) -> bool:
    if catcher in defined or catcher in REMOVED_WITH_FEATURE:
        return True
    # A gate script or test file named by its repository path.
    return "/" in catcher and (PROJECT_ROOT / catcher).is_file()


def rows(text: str):
    """The table under '## Incidents' as (line number, cells), header and rule excluded."""
    section = False
    for number, line in enumerate(text.splitlines(), 1):
        if line.startswith("## "):
            section = line.strip() == "## Incidents"
            continue
        if section and line.startswith("|"):
            cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
            if cells == COLUMNS or set("".join(cells)) <= set("-: "):
                continue
            yield number, cells


def is_shallow() -> bool:
    out = subprocess.run(
        ["git", "-C", str(PROJECT_ROOT), "rev-parse", "--is-shallow-repository"],
        capture_output=True,
        text=True,
    )
    return out.stdout.strip() == "true"


def resolves(sha: str) -> bool:
    return (
        subprocess.run(
            ["git", "-C", str(PROJECT_ROOT), "cat-file", "-e", sha + "^{commit}"],
            capture_output=True,
        ).returncode
        == 0
    )


def problems(text: str, label: str, defined: set[str], check_commits: bool) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for number, cells in rows(text):
        where = f"{label}:{number}"
        if len(cells) != len(COLUMNS):
            found.append(f"{where}: expected {len(COLUMNS)} cells, found {len(cells)}")
            continue
        row = dict(zip(COLUMNS, cells))
        if row["ID"] in seen:
            found.append(f"{where}: {row['ID']} repeats")
        seen.add(row["ID"])
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", row["Reported"]):
            found.append(f"{where}: Reported is not a date: {row['Reported']}")
        for column, optional in (("Fixed", False), ("Introduced", True)):
            value = row[column]
            if optional and value == "unknown":
                continue
            if not SHA.match(value):
                found.append(f"{where}: {column} is not a commit: {value}")
            elif check_commits and not resolves(value):
                found.append(f"{where}: {column} {value} does not resolve")
        if row["Layer"] not in LAYERS:
            found.append(f"{where}: layer {row['Layer']} is not one of {', '.join(LAYERS)}")
        catchers = re.findall(r"`([^`]+)`", row["Caught by"])
        if not catchers:
            found.append(f"{where}: no catcher named")
        found.extend(
            f"{where}: catcher `{name}` is not a test or gate in this repository"
            for name in catchers
            if not is_defined(name, defined)
        )
    return found


def main(argv: list[str]) -> int:
    ledger = LEDGER
    if len(argv) == 2 and argv[0] == "--ledger":
        ledger = Path(argv[1]).resolve()
    elif argv:
        print("usage: audit_incidents.py [--ledger PATH]", file=sys.stderr)
        return 2
    text = ledger.read_text("utf-8")
    try:
        label = str(ledger.relative_to(PROJECT_ROOT))
    except ValueError:
        label = str(ledger)
    shallow = is_shallow()
    # Only the repository's own ledger gets the fork allowance; a ledger passed
    # with --ledger keeps the strict rule.
    no_upstream_history = ledger == LEDGER and not shallow and not resolves(FORK_POINT)
    defined = defined_catchers()
    found = problems(text, label, defined, check_commits=not shallow and not no_upstream_history)
    if ledger == LEDGER:
        cited = {name for _, cells in rows(text) if len(cells) == len(COLUMNS) for name in re.findall(r"`([^`]+)`", cells[-1])}
        for name in sorted(REMOVED_WITH_FEATURE & defined):
            found.append(f"REMOVED_WITH_FEATURE: `{name}` is defined again; drop the entry")
        for name in sorted(REMOVED_WITH_FEATURE - cited):
            found.append(f"REMOVED_WITH_FEATURE: `{name}` is cited by no row; drop the entry")
    for row in found:
        print(row)
    if found:
        return 1
    note = ", commits shape-checked only (shallow clone)" if shallow else ""
    if no_upstream_history:
        note = ", commits shape-checked only (upstream history not in this repository)"
    print(f"incidents-audit-ok rows={sum(1 for _ in rows(text))}{note}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
