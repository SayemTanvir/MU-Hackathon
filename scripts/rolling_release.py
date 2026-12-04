"""Rolling release and rollback of TWOLEAF itself (statement 14A), measured through the load balancer.

    scripts/run.sh                                   # the stack: HAProxy :8080 -> api-1 :8001, api-2 :8002
    uv run python scripts/rolling_release.py HEAD    # release the current commit, one instance at a time
    uv run python scripts/rolling_release.py HEAD~1  # roll back: the same procedure, the previous commit

For each instance in turn: check the target commit out into var/releases/<sha> (a git worktree), stop the
instance, start the new version on the same port and the shared database, wait for /readyz, then wait for
HAProxy to send it traffic again before touching the next one. A probe thread calls GET /incidents through
HAProxy every 50 ms the whole time and counts every failure. Writes docs/evidence/release-<ts>.json.
"""

import json
import os
import signal
import subprocess
import sys
import threading
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LB = os.environ.get("TWOLEAF_LB", "http://127.0.0.1:8080")
PORTS = {"api-1": 8001, "api-2": 8002}


def git(*a) -> str:
    return subprocess.run(["git", *a], cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()


def get(url: str, timeout: float = 2.0):
    """(status, headers); headers look up names case-insensitively (uvicorn sends them in lower case)."""
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.status, r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.headers
    except OSError:
        return 0, {}


class Probe(threading.Thread):
    def __init__(self):
        super().__init__(daemon=True)
        self.ok = self.failed = 0
        self.served_by: dict[str, int] = {}
        self.failures: list[str] = []
        self.stop = threading.Event()

    def run(self):
        while not self.stop.is_set():
            code, h = get(f"{LB}/api/incidents")
            if code == 200:
                self.ok += 1
                who = h.get("X-Twoleaf-Instance", "?")
                self.served_by[who] = self.served_by.get(who, 0) + 1
            else:
                self.failed += 1
                self.failures.append(f"{datetime.now(UTC).isoformat(timespec='milliseconds')} HTTP {code}")
            time.sleep(0.05)


def checkout(ref: str) -> tuple[str, Path]:
    sha = git("rev-parse", "--short", ref)
    tree = ROOT / "var/releases" / sha
    if not tree.exists():
        git("worktree", "add", "--detach", str(tree), sha)
    for shared in ("web/dist", ".env"):  # built UI and local settings are not in git
        if (ROOT / shared).exists() and not (tree / shared).exists():
            (tree / shared).parent.mkdir(parents=True, exist_ok=True)
            (tree / shared).symlink_to(ROOT / shared)
    return sha, tree


def stop_port(port: int) -> None:
    pids = subprocess.run(["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"], capture_output=True, text=True,
                          check=False).stdout.split()
    for p in pids:
        os.kill(int(p), signal.SIGTERM)  # uvicorn finishes in-flight requests, then exits
    for _ in range(100):
        if get(f"http://127.0.0.1:{port}/healthz", 0.3)[0] == 0:
            return
        time.sleep(0.1)


def start(name: str, port: int, sha: str, tree: Path) -> subprocess.Popen:
    env = {**os.environ, "TWOLEAF_INSTANCE": f"{name}@{sha}", "TWOLEAF_DB": str(ROOT / "var/twoleaf.db")}
    log = open(ROOT / f"var/logs/{name}.log", "a")  # noqa: SIM115 - the process outlives this script
    return subprocess.Popen([sys.executable, "-m", "uvicorn", "twoleaf.app.api:app", "--host", "0.0.0.0", "--port",
                             str(port)], cwd=tree, env=env, stdout=log, stderr=log, start_new_session=True)


def wait_ready(port: int, sha: str, timeout: float = 60) -> float:
    t0 = time.time()
    while time.time() - t0 < timeout:
        code, h = get(f"http://127.0.0.1:{port}/readyz")
        if code == 200 and h.get("X-Twoleaf-Instance", "").endswith(sha):
            return round(time.time() - t0, 2)
        time.sleep(0.2)
    raise SystemExit(f"instance on :{port} did not become ready on {sha}")


def wait_in_rotation(name: str, sha: str, probe: Probe, before: int, timeout: float = 30) -> float:
    """Seconds until HAProxy sends the restarted instance a request (counted after the restart only)."""
    t0, want = time.time(), f"{name}@{sha}"
    while time.time() - t0 < timeout:
        if probe.served_by.get(want, 0) > before:
            return round(time.time() - t0, 2)
        time.sleep(0.1)
    raise SystemExit(f"HAProxy never routed to {want}")


def main() -> None:
    ref = sys.argv[1] if len(sys.argv) > 1 else "HEAD"
    if get(f"{LB}/api/healthz")[0] != 200:
        raise SystemExit(f"no load balancer at {LB}: start the stack with scripts/run.sh first")
    sha, tree = checkout(ref)
    probe = Probe()
    probe.start()
    time.sleep(1)
    steps, started = [], datetime.now(UTC).isoformat(timespec="seconds")
    for name, port in PORTS.items():
        t0 = time.time()
        stop_port(port)
        before = probe.served_by.get(f"{name}@{sha}", 0)
        start(name, port, sha, tree)
        ready = wait_ready(port, sha)
        routed = wait_in_rotation(name, sha, probe, before)
        steps.append({"instance": name, "version": sha, "ready_after_s": ready, "in_rotation_after_s": routed,
                      "total_s": round(time.time() - t0, 2)})
        print(f"{name} -> {sha}: ready in {ready}s, receiving traffic {routed}s later")
    time.sleep(1)
    probe.stop.set()
    probe.join()
    out = {"label": "measured", "ref": ref, "version": sha, "started": started, "load_balancer": LB,
           "steps": steps, "probe": {"ok": probe.ok, "failed": probe.failed, "failures": probe.failures[:20],
                                     "served_by": probe.served_by, "interval_ms": 50, "route": "GET /api/incidents"}}
    f = ROOT / "docs/evidence" / f"release-{started.replace(':', '')}.json"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(out, indent=1))
    print(f"probe: {probe.ok} ok, {probe.failed} failed during the release; served by {probe.served_by}")
    print("wrote", f.relative_to(ROOT))


if __name__ == "__main__":
    main()
