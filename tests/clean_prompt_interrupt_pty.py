"""Press Ctrl-C while vole clean waits for a key and check the terminal mode.

Usage: clean_prompt_interrupt_pty.py PROJECT_ROOT HOME
"""

import os
import pty
import select
import signal
import sys
import termios
import time

root, home = sys.argv[1:3]
script = """
set -euo pipefail
source "$PROJECT_ROOT/bin/clean.sh"
refuse_cleanup_without_write_access() { :; }
start_cleanup() { prompt_for_system_clean; }
main
"""

pid, fd = pty.fork()
if pid == 0:
    env = dict(os.environ, PROJECT_ROOT=root, HOME=home, MOLE_TEST_NO_AUTH="1")
    os.execve("/bin/bash", ["bash", "--noprofile", "--norc", "-c", script], env)

FLAGS = termios.ECHO | termios.ICANON
before = termios.tcgetattr(fd)[3] & FLAGS
output = b""
raw_seen = False
deadline = time.time() + 20
while time.time() < deadline:
    if select.select([fd], [], [], 0.05)[0]:
        try:
            output += os.read(fd, 4096)
        except OSError:
            break
    if b"skip:" in output and termios.tcgetattr(fd)[3] & FLAGS == 0:
        raw_seen = True
        break

if not raw_seen:
    os.kill(pid, signal.SIGKILL)
    sys.exit(f"the prompt never read a key: {output!r}")

os.write(fd, b"\x03")
status = None
while time.time() < deadline and status is None:
    if select.select([fd], [], [], 0.05)[0]:
        try:
            output += os.read(fd, 4096)
        except OSError:
            pass
    # Read the mode while the terminal still has its other end open.
    after = termios.tcgetattr(fd)[3] & FLAGS
    done, code = os.waitpid(pid, os.WNOHANG)
    if done:
        status = os.waitstatus_to_exitcode(code)
if status is None:
    os.kill(pid, signal.SIGKILL)
    sys.exit(f"clean did not stop: {output!r}")
if status not in (130, -signal.SIGINT):
    sys.exit(f"exit status {status}: {output!r}")
if after != before:
    sys.exit(f"terminal mode {after:#x}, was {before:#x}")
