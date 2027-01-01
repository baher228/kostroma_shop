"""Yield a dedicated QC child when the local interactive API is in use."""
import os
import re
import signal
import subprocess
import sys
import time


def interactive(port):
    # TCP timing only. No access to prompts, API credentials or process data.
    data = subprocess.check_output(
        ["ss", "-HtnOi", "state", "established", f"( sport = :{int(port)} )"],
        timeout=0.25, stderr=subprocess.DEVNULL,
    )
    return any(int(ms) < 1200 for ms in re.findall(rb"(?:lastsnd|lastrcv):(\d+)", data))


def supervise(child, port, timeout=None):
    deadline = time.monotonic() + timeout if timeout else None
    busy_since = None
    paused_at = None
    resume_until = 0
    try:
        while child.poll() is None:
            now = time.monotonic()
            if deadline and now >= deadline:
                raise subprocess.TimeoutExpired(child.args, timeout)
            try:
                busy = interactive(port)
            except (OSError, subprocess.SubprocessError):
                busy = False
                resume_until = now + 1
            busy_since = (busy_since or now) if busy else None
            sustained = busy_since is not None and now - busy_since > 20
            if paused_at is not None:
                if not busy or now - paused_at >= 2:
                    child.send_signal(signal.SIGCONT)
                    paused_at = None
                    resume_until = now + (0.8 if sustained else 0.02)
            elif busy and now >= resume_until:
                child.send_signal(signal.SIGSTOP)
                paused_at = now
            time.sleep(0.04 if paused_at else 0.018)
        return child.returncode
    finally:
        if paused_at is not None:
            child.send_signal(signal.SIGCONT)


def run(args, timeout=None, **options):
    with subprocess.Popen(args, **options) as child:
        try:
            return supervise(child, int(os.environ.get("QC_INTERACTIVE_PORT", "8189")), timeout)
        finally:
            if child.poll() is None:
                child.kill()


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
