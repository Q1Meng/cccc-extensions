"""Isolated smoke test for a built CCCC binary: verifies Web assets, group API, and extension endpoints."""
from pathlib import Path
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request


def test(exe: Path, full: bool = True) -> None:
    with tempfile.TemporaryDirectory(prefix="cccc-check-") as tmp:
        env = {**os.environ, "CCCC_HOME": str(Path(tmp) / "home")}
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        url = f"http://127.0.0.1:{port}/"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def get(name: str) -> str:
            with opener.open(url + name.lstrip("/"), timeout=5) as response:
                return response.read().decode("utf-8")

        kwargs = {
            "cwd": tmp,
            "env": env,
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
        }
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen([str(exe), "web", "--host", "127.0.0.1", "--port", str(port)], **kwargs)
        try:
            for _ in range(50):
                if proc.poll() is not None:
                    raise RuntimeError("Temporary Web process exited early")
                try:
                    page = get("")
                    break
                except OSError:
                    time.sleep(0.25)
            else:
                raise RuntimeError("Web startup timeout")

            if "CCCC" not in page or not re.search(r'assets/[^" ]+\.js', page):
                raise RuntimeError("Missing web bundle assets")
            if json.loads(get("api/v1/groups")).get("ok") is not True:
                raise RuntimeError("Groups API check failed")
            if json.loads(get("api/v1/extensions/runtime")).get("ok") is not True:
                raise RuntimeError("Extensions runtime API check failed")

            needed = {"list_models", "set_model", "cccc-model-update"}
            if full:
                needed.add("/antigravity/usage")
            queue = list(dict.fromkeys(re.findall(r"assets/[\w.-]+\.js", page)))
            seen: set[str] = set()
            while queue and needed and len(seen) < 350:
                path = queue.pop(0)
                if path in seen:
                    continue
                seen.add(path)
                js = get(path)
                needed = {s for s in needed if s not in js}
                for name in re.findall(r'["\'](?:\./|/?assets/)([\w.-]+\.js)["\']', js):
                    asset = "assets/" + name
                    if asset not in seen and asset not in queue:
                        queue.append(asset)
                queue.sort(
                    key=lambda x: 0
                    if any(k in x for k in ("AgentTab", "LiveModel", "ChatPage", "RuntimeDock", "ActorConfig", "antigravityUsage"))
                    else 1
                )
            if needed:
                raise RuntimeError(f"Expected UI extension markers not found: {needed}")
            print("Isolated web, group API, extensions API, and UI assets verified.", flush=True)
        finally:
            if proc.poll() is None:
                subprocess.run([str(exe), "daemon", "stop"], env=env, cwd=tmp, capture_output=True, timeout=35)
                proc.wait(timeout=20)


if __name__ == "__main__":
    test(Path(sys.argv[1]).resolve())
