"""Workspace checkpoints: zip snapshots taken before agent runs so any change can be undone."""
import hashlib
import json
import os
import shutil
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List

from app.projects import SKIP_DIRS, PathError, is_within

ROOT = Path(__file__).resolve().parent.parent / ".checkpoints"
HEAVY = SKIP_DIRS | {"dist", "build", ".next", "target", "out"}
MAX_BYTES = 150 * 1024 * 1024
KEEP = 25


def _dir(workspace: str) -> Path:
    d = ROOT / hashlib.sha1(str(Path(workspace).resolve()).lower().encode()).hexdigest()[:16]
    d.mkdir(parents=True, exist_ok=True)
    return d


def _files(root: Path):
    for cur, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in HEAVY]
        for f in files:
            p = Path(cur) / f
            if not p.is_symlink():
                yield p


def create(workspace: str, label: str, kind: str = "manual") -> Dict[str, Any]:
    ws = Path(workspace).resolve()
    if not ws.is_dir():
        raise PathError("Project folder does not exist.")
    cid = time.strftime("%Y%m%d-%H%M%S") + f"-{int((time.time() % 1) * 1000):03d}"
    d = _dir(workspace)
    zpath = d / f"{cid}.zip"
    total, count = 0, 0
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in _files(ws):
            try:
                size = p.stat().st_size
                total += size
                if total > MAX_BYTES:
                    break
                zf.write(p, p.relative_to(ws).as_posix())
                count += 1
            except OSError:
                continue
    meta = {"id": cid, "label": label[:80], "kind": kind, "files": count, "bytes": zpath.stat().st_size, "created": time.time()}
    (d / f"{cid}.json").write_text(json.dumps(meta), encoding="utf-8")
    for old in list_all(workspace)[KEEP:]:
        for ext in ("zip", "json"):
            (d / f"{old['id']}.{ext}").unlink(missing_ok=True)
    return meta


def list_all(workspace: str) -> List[Dict[str, Any]]:
    d = _dir(workspace)
    items = []
    for j in d.glob("*.json"):
        try:
            items.append(json.loads(j.read_text(encoding="utf-8")))
        except Exception:
            continue
    return sorted(items, key=lambda m: m["created"], reverse=True)


def restore(workspace: str, cid: str) -> Dict[str, Any]:
    ws = Path(workspace).resolve()
    zpath = _dir(workspace) / f"{Path(cid).name}.zip"
    if not zpath.is_file():
        raise PathError("Checkpoint not found.")
    safety = create(workspace, "Before restore", "auto")  # restoring is itself undoable
    with zipfile.ZipFile(zpath) as zf:
        keep = set(zf.namelist())
        for p in list(_files(ws)):
            if p.relative_to(ws).as_posix() not in keep:
                p.unlink(missing_ok=True)
        for info in zf.infolist():
            target = (ws / info.filename).resolve()
            if not is_within(target, ws) or info.is_dir():
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)
    return {"restored": cid, "safety_checkpoint": safety["id"]}
