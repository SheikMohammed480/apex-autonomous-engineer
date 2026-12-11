"""Background process manager: run a project's dev server / script, capture logs, detect its port."""
import os
import re
import signal
import subprocess
import threading
import time
import uuid
from collections import deque
from typing import Any, Deque, Dict, List, Optional

PORT_RE = re.compile(r"(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})", re.I)
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
MAX_LOG_LINES = 2000


class ManagedProcess:
    def __init__(self, workspace: str, command: str):
        self.id = uuid.uuid4().hex[:10]
        self.workspace = workspace
        self.command = command
        self.started_at = time.time()
        self.logs: Deque[str] = deque(maxlen=MAX_LOG_LINES)
        self.seq = 0  # total lines ever emitted, lets clients fetch incrementally
        self.port: Optional[int] = None
        self.lock = threading.Lock()
        env = {**os.environ, "BROWSER": "none", "FORCE_COLOR": "0", "PYTHONUNBUFFERED": "1", "CI": ""}
        kwargs: Dict[str, Any] = {}
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
        else:
            kwargs["start_new_session"] = True
        self.proc = subprocess.Popen(
            command, shell=True, cwd=workspace, env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
            text=True, encoding="utf-8", errors="replace", bufsize=1, **kwargs,
        )
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        assert self.proc.stdout is not None
        for raw in self.proc.stdout:
            line = ANSI_RE.sub("", raw.rstrip("\r\n"))
            with self.lock:
                self.logs.append(line)
                self.seq += 1
                if self.port is None:
                    m = PORT_RE.search(line)
                    if m:
                        self.port = int(m.group(1))
        with self.lock:
            self.logs.append(f"[process exited with code {self.proc.wait()}]")
            self.seq += 1

    @property
    def running(self) -> bool:
        return self.proc.poll() is None

    def tail(self, n: int = 200) -> List[str]:
        with self.lock:
            return list(self.logs)[-n:]

    def since(self, after: int) -> Dict[str, Any]:
        with self.lock:
            lines = list(self.logs)
            first_seq = self.seq - len(lines)
            start = max(0, after - first_seq)
            return {"lines": lines[start:], "seq": self.seq}

    def stop(self):
        if not self.running:
            return
        try:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(self.proc.pid), "/T", "/F"],
                               capture_output=True, timeout=15)
            else:
                os.killpg(os.getpgid(self.proc.pid), signal.SIGTERM)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass

    def describe(self) -> Dict[str, Any]:
        return {
            "id": self.id, "workspace": self.workspace, "command": self.command,
            "running": self.running, "port": self.port, "exit_code": self.proc.poll(),
            "uptime": int(time.time() - self.started_at), "seq": self.seq,
        }


class ProcessManager:
    def __init__(self):
        self.procs: Dict[str, ManagedProcess] = {}

    def start(self, workspace: str, command: str) -> ManagedProcess:
        # one running process per workspace+command: restart instead of piling up
        for p in list(self.procs.values()):
            if p.workspace == workspace and p.running and p.command == command:
                p.stop()
        mp = ManagedProcess(workspace, command)
        self.procs[mp.id] = mp
        return mp

    def get(self, pid: str) -> Optional[ManagedProcess]:
        return self.procs.get(pid)

    def for_workspace(self, workspace: str) -> List[ManagedProcess]:
        return [p for p in self.procs.values() if p.workspace == workspace]

    def active_for_workspace(self, workspace: str) -> Optional[ManagedProcess]:
        running = [p for p in self.for_workspace(workspace) if p.running]
        return running[-1] if running else None

    def stop(self, pid: str) -> bool:
        p = self.procs.get(pid)
        if not p:
            return False
        p.stop()
        return True

    def stop_all(self):
        for p in self.procs.values():
            p.stop()


manager = ProcessManager()
