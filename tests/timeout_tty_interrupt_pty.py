#!/usr/bin/env python3
"""Ctrl-C while the perl timeout backend has handed the terminal to its command."""
import os
import pty
import select
import signal
import sys
import time

ROOT = sys.argv[1]
CHILD = {
    'signal': 'sleep 2',
    'exit': 'trap "exit 130" INT; sleep 2 & wait',
    # pip catches Ctrl-C and exits 1; another command may carry on to the end.
    'caught': 'trap "exit 1" INT; sleep 2 & wait',
    'ignored': 'trap "" INT; sleep 2',
    'past-deadline': 'trap "" INT TERM; sleep 9',
}
# Commands that must reach the next step: no Ctrl-C, whatever their own status.
UNTOUCHED = {'exit 1': 'CONTINUED 1', 'true': ''}
TRAP = {'trap': "trap 'echo TRAPPED; exit 130' INT\n", 'no-trap': ''}
SCRIPT = '''
source "%s/lib/core/common.sh"
%s
MO_TIMEOUT_BIN="" run_with_timeout %d /bin/bash -c 'echo CHILD-UP; %s' || echo "CONTINUED $?"
echo NEXT-STEP
'''


def run(script, press=True):
    pid, fd = pty.fork()
    if pid == 0:
        signal.signal(signal.SIGINT, signal.SIG_DFL)
        os.execv('/bin/bash', ['/bin/bash', '--noprofile', '--norc', '-c', script])
    output = b''
    sent = False
    deadline = time.time() + 15
    while time.time() < deadline:
        if select.select([fd], [], [], 0.2)[0]:
            try:
                data = os.read(fd, 4096)
            except OSError:
                break
            if not data:
                break
            output += data
        if press and not sent and b'CHILD-UP' in output:
            time.sleep(0.5)
            os.write(fd, b'\x03')
            sent = True
    else:
        os.kill(pid, signal.SIGKILL)
    status = os.waitpid(pid, 0)[1]
    os.close(fd)
    return status, output.decode('utf-8', 'replace')


for trap_name, trap in TRAP.items():
    for child_name, child in CHILD.items():
        status, output = run(SCRIPT % (ROOT, trap, 2 if child_name == 'past-deadline' else 20, child))
        case = '%s/%s status=%s output=%r' % (trap_name, child_name, status, output)
        assert 'CHILD-UP' in output, case
        assert 'CONTINUED' not in output and 'NEXT-STEP' not in output, case
        if trap:
            assert 'TRAPPED' in output and os.WEXITSTATUS(status) == 130, case
        else:
            assert os.WIFSIGNALED(status) and os.WTERMSIG(status) == signal.SIGINT, case
for child, expected in UNTOUCHED.items():
    status, output = run(SCRIPT % (ROOT, TRAP['trap'], 20, child), press=False)
    case = 'untouched/%s status=%s output=%r' % (child, status, output)
    assert expected in output and 'NEXT-STEP' in output, case
    assert 'TRAPPED' not in output and status == 0, case
print('OK')
