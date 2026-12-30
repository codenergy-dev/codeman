"""A terminal for tests: runs a program in it, as a shell does, and says what happens.

Its input and its output are lines of JSON. `terminal.ts` starts it:
    python3 -I terminal.py <program> <argument>...

    {"type": "text"}         types the text
    {"state": true}          answers with the terminal's attributes
    {"signal": 15}           sends a signal to the program
    end of input             ends the terminal and what runs in it
"""

import fcntl
import json
import os
import pty
import select
import signal
import sys
import termios

SIGNALS = (signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTOU, signal.SIGTTIN)


def say(**message):
    print(json.dumps(message), flush=True)


def state(terminal):
    attributes = termios.tcgetattr(terminal)
    # macOS sets this one by itself, for any program, when a terminal gives whole lines again.
    attributes[3] &= ~getattr(termios, "PENDIN", 0)
    local = attributes[3]
    return {
        "echo": bool(local & termios.ECHO),
        "lines": bool(local & termios.ICANON),
        "all": repr(attributes),
    }


def run(program, terminal, reports):
    """Stands for the shell: it stays when the program ends, and keeps the terminal alive."""
    os.setsid()
    fcntl.ioctl(terminal, termios.TIOCSCTTY, 0)
    for one in SIGNALS:
        signal.signal(one, signal.SIG_IGN)
    child = os.fork()
    if child == 0:
        os.setpgid(0, 0)
        os.tcsetpgrp(terminal, os.getpid())
        for one in SIGNALS:
            signal.signal(one, signal.SIG_DFL)
        for descriptor in (0, 1, 2):
            os.dup2(terminal, descriptor)
        os.execvp(program[0], program)
    os.write(reports, b"%d\n" % child)
    _, status = os.waitpid(child, 0)
    os.tcsetpgrp(terminal, os.getpgrp())
    os.write(reports, b"%d\n" % os.waitstatus_to_exitcode(status))
    signal.pause()


def main():
    keyboard, terminal = pty.openpty()
    reading, writing = os.pipe()
    shell = os.fork()
    if shell == 0:
        os.close(keyboard)
        os.close(reading)
        run(sys.argv[1:], terminal, writing)
    os.close(writing)
    program = None
    commands = b""
    say(started=state(terminal))
    while True:
        ready, _, _ = select.select([0, keyboard, reading], [], [])
        # What the program wrote comes before the news that it ended.
        if keyboard in ready:
            say(output=os.read(keyboard, 65536).decode("latin-1"))
            continue
        if reading in ready:
            for line in os.read(reading, 100).split():
                if program is None:
                    program = int(line)
                else:
                    say(ended=int(line))
        if 0 in ready:
            chunk = os.read(0, 65536)
            if not chunk:
                break
            *lines, commands = (commands + chunk).split(b"\n")
            for line in lines:
                command = json.loads(line)
                if "type" in command:
                    os.write(keyboard, command["type"].encode())
                elif "signal" in command:
                    os.kill(program, command["signal"])
                else:
                    say(state=state(terminal))
    os.kill(shell, signal.SIGKILL)


main()
