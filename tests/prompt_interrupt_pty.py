#!/usr/bin/env python3
"""Check that signals end a waiting prompt and the terminal stays usable."""
import fcntl
import os
import pty
import select
import signal
import subprocess
import sys
import tempfile
import termios
import time
from pathlib import Path

root = Path(__file__).resolve().parents[1]

# The deletion itself is stubbed: this is about the prompt before it.
installer_prompt = r'''
source "$TEST_ROOT/bin/installer.sh"
MOLE_SELECTION_RESULT=0
build_installer_delete_plan() { INSTALLER_DELETE_PATHS=(/x.dmg); INSTALLER_DELETE_SIZES=(3); }
execute_installer_delete_plan() { echo SINK_REACHED; }
delete_selected_installers
'''

installer_menu = r'''
source "$TEST_ROOT/bin/installer.sh"
for ((i = 10; i < 43; i++)); do
    INSTALLER_PATHS+=("/x$i.dmg")
    INSTALLER_SIZES+=(1024)
    DISPLAY_NAMES+=("$(format_installer_display "app$i-installer-with-a-long-name.dmg" 1KB Downloads "$COLS")")
done
show_installer_menu
'''


# Vole starts once the pager is raw and ends after the pager has quit.
paged_run = r'''
set -euo pipefail
{
    # A full screen: less takes no key while it still waits for the first one.
    printf "line %s\n" {1..60}
    while [[ ! -e "$HOME/start" ]]; do sleep .05; done
    source "$TEST_ROOT/bin/$SCRIPT"
    touch "$HOME/started"
    while [[ ! -e "$HOME/end" ]]; do sleep .05; done
    exit 0
} | less
'''


def start(command, home, rows=24, cols=80, **extra):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ,
                bytes([rows, 0, cols, 0, 0, 0, 0, 0]))
    env = dict(os.environ, HOME=home, TERM="xterm-256color", MOLE_TEST_MODE="1",
               MOLE_TEST_NO_AUTH="1", TEST_ROOT=str(root), COLS=str(cols), **extra)

    def own_terminal():
        # bash cannot trap a signal it inherited ignored.
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        signal.signal(signal.SIGINT, signal.SIG_DFL)
        os.setsid()
        fcntl.ioctl(0, termios.TIOCSCTTY, 0)

    process = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave,
                               env=env, preexec_fn=own_terminal)
    return process, master, slave


def pump(master, seconds, output=b'', marker=None):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline and not (marker and marker in output):
        if select.select([master], [], [], .02)[0]:
            output += os.read(master, 65536)
    assert not marker or marker in output, ('missing', marker, output[-2000:])
    return output


def finish(process, master, slave):
    if process.poll() is None:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except PermissionError:
            process.kill()
        process.wait(timeout=5)
    os.close(slave)
    os.close(master)


def check_prompt(name, command, marker, stop, status, home, **extra):
    process, master, slave = start(command, home, **extra)
    try:
        before = termios.tcgetattr(slave)[3]
        output = pump(master, 15, marker=marker)
        time.sleep(.3)
        stop(process, master)
        deadline = time.monotonic() + 5
        while process.poll() is None:
            assert time.monotonic() < deadline, (name, 'still waiting after the signal')
            output = pump(master, .05, output)
        assert process.returncode == status, (name, process.returncode, output[-800:])
        after = termios.tcgetattr(slave)[3]
        wanted = termios.ICANON | termios.ECHO
        assert before & wanted == after & wanted == wanted, (name, 'terminal left raw')
        assert b'SINK_REACHED' not in output, (name, output[-800:])
        print('PASS:', name)
    finally:
        finish(process, master, slave)


def ctrl_c(process, master):
    os.write(master, b'\x03')


def term(process, master):
    os.kill(process.pid, signal.SIGTERM)


def check_interrupts():
    for how, stop, status in (('Ctrl-C', ctrl_c, 130), ('TERM', term, 143)):
        with tempfile.TemporaryDirectory(prefix="vole-prompt-") as home:
            keep = Path(home, ".config/vole/whitelist")
            keep.parent.mkdir(parents=True)
            keep.write_text("# mine\n")
            check_prompt(f'{how} cancels vole remove', [str(root / "vole"), "remove"],
                         b'to confirm', stop, status, home)
            assert keep.exists(), 'settings were removed'

            pam = Path(home, "pam_sudo")
            pam.write_text("auth       sufficient     pam_opendirectory.so\n")
            check_prompt(f'{how} cancels vole touchid', [str(root / "vole"), "touchid"],
                         b'to enable', stop, status, home,
                         MOLE_PAM_SUDO_FILE=str(pam),
                         MOLE_PAM_SUDO_LOCAL_FILE=str(pam) + "_local")
            assert 'pam_tid' not in pam.read_text()
    with tempfile.TemporaryDirectory(prefix="vole-prompt-") as home:
        check_prompt('Ctrl-C cancels the installer deletion',
                     ["/bin/bash", "--noprofile", "--norc", "-c", installer_prompt],
                     b'confirm', ctrl_c, 130, home)


def screen(output, rows, cols):
    """Replay the few controls the menu uses; a full row wraps and scrolls."""
    grid, row, col, i = [[' '] * cols for _ in range(rows)], 0, 0, 0
    text = output.decode('utf-8', 'replace')

    def down():
        nonlocal row
        if row == rows - 1:
            grid.pop(0)
            grid.append([' '] * cols)
        else:
            row += 1

    while i < len(text):
        char = text[i]
        i += 1
        if char == '\x1b':
            if text[i:i + 1] != '[':
                i += 1
                continue
            end = i + 1
            while end < len(text) and not text[end].isalpha():
                end += 1
            code, i = text[i + 1:end + 1], end + 1
            if code == 'H':
                row = col = 0
            elif code == '2K':
                grid[row] = [' '] * cols
            elif code == '2J':
                grid = [[' '] * cols for _ in range(rows)]
        elif char == '\r':
            col = 0
        elif char == '\n':
            # The terminal line discipline already sent the carriage return.
            down()
        elif char >= ' ':
            if col == cols:
                col = 0
                down()
            grid[row][col] = char
            col += 1
    return [''.join(line).rstrip() for line in grid]


def check_installer_menu(rows, cols):
    with tempfile.TemporaryDirectory(prefix="vole-installer-menu-") as home:
        process, master, slave = start(
            ["/bin/bash", "--noprofile", "--norc", "-c", installer_menu], home, rows, cols)
        try:
            output = pump(master, 15, marker=b'0 selected')
            output = pump(master, .5, output)
            # Select all, invert, then one row: the count shrinks each time.
            for key in (b'a', b'i', b'\x1b[B', b' '):
                os.write(master, key)
                output = pump(master, .6, output)
            lines = screen(output, rows, cols)
            shown = '\n'.join(lines)
            assert 'Installers' in lines[0], shown
            assert lines[0].endswith('1 selected'), shown
            assert sum('app' in line and '➤' in line for line in lines) == 1, shown
            assert any(line.endswith('Quit') or line.endswith('| Q') for line in lines), shown
            print(f'PASS: installer menu fits {cols}x{rows}')
        finally:
            finish(process, master, slave)


def check_pager(script):
    wanted = termios.ICANON | termios.ECHO
    with tempfile.TemporaryDirectory(prefix="vole-pager-") as home:
        process, master, slave = start(
            ["/bin/bash", "--noprofile", "--norc", "-c", paged_run], home,
            SCRIPT=script, LESS="", LESSHISTFILE="-")

        def wait(what, ready):
            deadline = time.monotonic() + 15
            while not ready():
                assert time.monotonic() < deadline, (script, what)
                pump(master, .05)

        def mode():
            return termios.tcgetattr(slave)[3] & wanted

        try:
            wait('less never took the terminal', lambda: mode() == 0)
            Path(home, "start").touch()
            wait('the script never started', Path(home, "started").exists)
            os.write(master, b'q')
            wait('less never gave the terminal back', lambda: mode() == wanted)
            Path(home, "end").touch()
            wait('the script never ended', lambda: process.poll() is not None)
            assert mode() == wanted, (script, 'terminal left raw')
            print(f'PASS: {script} leaves the mode to a pager')
        finally:
            finish(process, master, slave)


if sys.argv[1] == "interrupt":
    check_interrupts()
elif sys.argv[1] == "pager":
    for name in ("installer.sh", "clean.sh"):
        check_pager(name)
else:
    check_installer_menu(24, 80)
    check_installer_menu(16, 60)
    check_installer_menu(16, 44)
