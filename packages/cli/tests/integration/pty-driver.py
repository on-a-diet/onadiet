"""Run a command on a real pseudo-terminal and feed it keystrokes, for the output-question smoke test.

usage: python3 -I pty-driver.py <cwd> <steps-json> <command> [args...]

<steps-json> is a list of {"expect": "<text>", "send": "<keys>"}: wait until the program's output contains
"expect" (searched after the previous step), then type "send". Prints one JSON object on standard output:
{"output": "<everything the terminal showed>", "status": <exit code>, "timedOut": <bool>}.
Only the standard library is used (pty, os, select), so it runs on macOS and Ubuntu CI as they are.
"""
import json
import os
import pty
import select
import signal
import sys
import time

DEADLINE_SECONDS = 60

cwd, steps_json, *command = sys.argv[1:]
steps = json.loads(steps_json)

pid, master = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvp(command[0], command)

seen = b""
cursor = 0
timed_out = False
deadline = time.monotonic() + DEADLINE_SECONDS
step = 0
eof = False

while not eof:
    if time.monotonic() > deadline:
        timed_out = True
        os.kill(pid, signal.SIGKILL)
        break
    ready, _, _ = select.select([master], [], [], 0.2)
    if ready:
        try:
            chunk = os.read(master, 4096)
        except OSError:
            chunk = b""
        if chunk == b"":
            eof = True
        seen += chunk
    if step < len(steps):
        want = steps[step]["expect"].encode()
        found = seen.find(want, cursor)
        if found != -1:
            cursor = found + len(want)
            os.write(master, steps[step]["send"].encode())
            step += 1

_, wait_status = os.waitpid(pid, 0)
status = os.waitstatus_to_exitcode(wait_status)
print(json.dumps({"output": seen.decode("utf-8", "replace"), "status": status, "timedOut": timed_out}))
