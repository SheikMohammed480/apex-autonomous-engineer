"""Project management: safe path handling, folder browsing, git clone, zip import/export, type detection."""
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.config import settings, workspaces_root

SKIP_DIRS = {".git", "node_modules", "__pycache__", "venv", ".venv", ".next", ".idea", ".vscode", ".cache"}
MAX_ZIP_UPLOAD = 200 * 1024 * 1024


class PathError(ValueError):
    pass


def is_within(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def validate_workspace(path: str) -> Path:
    """Resolve a workspace path; in hosted mode it must live inside the workspaces root."""
    if not path or not path.strip():
        raise PathError("Empty path")
    p = Path(path.strip()).expanduser()
    if settings.HOSTED_MODE and not p.is_absolute():
        p = workspaces_root() / p
    p = p.resolve()
    if settings.HOSTED_MODE and not is_within(p, workspaces_root()):
        raise PathError("In hosted mode projects must live inside the workspaces root.")
    return p


def safe_join(workspace: str, rel: str) -> Path:
    """Join rel onto workspace and refuse anything that escapes it (.., absolute paths, symlinks)."""
    ws = Path(workspace).resolve()
    target = (ws / rel).resolve() if not Path(rel).is_absolute() else Path(rel).resolve()
    if not is_within(target, ws):
        raise PathError(f"Path '{rel}' is outside the project folder.")
    return target


def slugify(name: str) -> str:
    s = re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip("-.")
    return s or "project"


def unique_dir(root: Path, name: str) -> Path:
    base = root / slugify(name)
    cand, i = base, 2
    while cand.exists():
        cand = root / f"{base.name}-{i}"
        i += 1
    return cand


def browse_dirs(path: Optional[str]) -> Dict[str, Any]:
    """List sub-folders of `path` so the UI can open an existing project folder."""
    if settings.HOSTED_MODE:
        base = validate_workspace(path) if path else workspaces_root()
    else:
        base = Path(path).expanduser().resolve() if path else Path.home()
    if not base.is_dir():
        raise PathError(f"Not a folder: {base}")
    dirs = []
    try:
        for e in sorted(base.iterdir(), key=lambda x: x.name.lower()):
            if e.is_dir() and not e.name.startswith(".") and e.name not in SKIP_DIRS:
                dirs.append({"name": e.name, "path": str(e), "is_project": bool(detect_project(str(e))["kind"] != "empty")})
    except PermissionError:
        pass
    parent = None
    if base.parent != base and (not settings.HOSTED_MODE or is_within(base.parent, workspaces_root())):
        parent = str(base.parent)
    drives = []
    if os.name == "nt" and not settings.HOSTED_MODE:
        drives = [f"{c}:\\" for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" if Path(f"{c}:\\").exists()]
    return {"path": str(base), "parent": parent, "dirs": dirs, "drives": drives, "home": str(Path.home()) if not settings.HOSTED_MODE else str(workspaces_root())}


def clone_repo(url: str, name: Optional[str] = None) -> Dict[str, Any]:
    url = url.strip()
    if not re.match(r"^(https://|git@|ssh://)[\w.@:/~+-]+$", url):
        raise PathError("Enter a valid git URL (https://github.com/user/repo or git@host:user/repo).")
    repo_name = name or re.sub(r"\.git$", "", url.rstrip("/").split("/")[-1].split(":")[-1])
    dest = unique_dir(workspaces_root(), repo_name)
    try:
        r = subprocess.run(["git", "clone", "--depth", "1", "--", url, str(dest)],
                           capture_output=True, text=True, timeout=300,
                           env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    except FileNotFoundError:
        raise PathError("git is not installed on the server.")
    except subprocess.TimeoutExpired:
        shutil.rmtree(dest, ignore_errors=True)
        raise PathError("git clone timed out after 5 minutes.")
    if r.returncode != 0:
        shutil.rmtree(dest, ignore_errors=True)
        raise PathError("git clone failed: " + (r.stderr.strip().splitlines() or ["unknown error"])[-1])
    return {"path": str(dest), "name": dest.name}


def import_zip(data: bytes, filename: str) -> Dict[str, Any]:
    """Extract an uploaded project zip into a new workspace folder (zip-slip safe)."""
    if len(data) > MAX_ZIP_UPLOAD:
        raise PathError("Zip is larger than 200 MB.")
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise PathError("That file is not a valid .zip archive.")
    dest = unique_dir(workspaces_root(), Path(filename or "project").stem)
    dest.mkdir(parents=True)
    total = 0
    for info in zf.infolist():
        total += info.file_size
        if total > 1024 * 1024 * 1024:
            shutil.rmtree(dest, ignore_errors=True)
            raise PathError("Archive expands to more than 1 GB.")
        target = (dest / info.filename).resolve()
        if not is_within(target, dest):
            continue  # zip-slip attempt
        if info.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)
    # If the archive had a single top-level folder, step into it.
    entries = [e for e in dest.iterdir()]
    if len(entries) == 1 and entries[0].is_dir():
        inner = entries[0]
        final = unique_dir(workspaces_root(), inner.name)
        shutil.move(str(inner), str(final))
        shutil.rmtree(dest, ignore_errors=True)
        dest = final
    return {"path": str(dest), "name": dest.name}


def create_project(name: str) -> Dict[str, Any]:
    dest = unique_dir(workspaces_root(), name)
    dest.mkdir(parents=True)
    return {"path": str(dest), "name": dest.name}


def zip_project(workspace: str) -> str:
    """Zip the project (minus node_modules/venv/.git etc.) into a temp file; returns the file path."""
    root = Path(workspace).resolve()
    if not root.is_dir():
        raise PathError("Project folder does not exist.")
    fd, tmp = tempfile.mkstemp(suffix=".zip", prefix="apex_")
    os.close(fd)
    skip = SKIP_DIRS | {"dist", "build"} if not (root / "index.html").exists() else SKIP_DIRS
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zf:
        for cur, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if d not in skip]
            for f in files:
                full = Path(cur) / f
                if full.is_symlink():
                    continue
                try:
                    zf.write(full, full.relative_to(root).as_posix())
                except OSError:
                    continue
    return tmp


def detect_project(workspace: str) -> Dict[str, Any]:
    """Figure out how to install/run a project. Returns kind, install & run commands and a hint."""
    root = Path(workspace)
    info: Dict[str, Any] = {"kind": "empty", "install": None, "run": None, "static": False, "hint": ""}
    if not root.is_dir():
        return info
    pkg = root / "package.json"
    if pkg.is_file():
        try:
            data = json.loads(pkg.read_text(encoding="utf-8", errors="replace"))
        except Exception:
            data = {}
        scripts = data.get("scripts", {}) or {}
        deps = {**(data.get("dependencies") or {}), **(data.get("devDependencies") or {})}
        info.update(kind="node", install="npm install" if not (root / "node_modules").exists() else None)
        if "dev" in scripts:
            info["run"] = "npm run dev"
        elif "start" in scripts:
            info["run"] = "npm start"
        elif "serve" in scripts:
            info["run"] = "npm run serve"
        if "vite" in deps and info["run"] == "npm run dev":
            info["run"] = "npm run dev -- --host 127.0.0.1"
        info["hint"] = f"Node project ({data.get('name', 'package.json')})"
        return info
    py_files = {p.name for p in root.glob("*.py")}
    req = root / "requirements.txt"
    if py_files or req.is_file():
        info.update(kind="python", install="pip install -r requirements.txt" if req.is_file() else None)
        text = ""
        for cand in ("app.py", "main.py", "server.py", "manage.py", "run.py"):
            if cand in py_files:
                try:
                    text = (root / cand).read_text(encoding="utf-8", errors="ignore")
                except Exception:
                    text = ""
                if cand == "manage.py":
                    info["run"] = "python manage.py runserver 127.0.0.1:8000"
                elif re.search(r"FastAPI\(", text) and "uvicorn.run" not in text:
                    info["run"] = f"python -m uvicorn {cand[:-3]}:app --host 127.0.0.1 --port 8000"
                elif re.search(r"Flask\(", text) and "app.run" not in text:
                    info["run"] = f"python -m flask --app {cand[:-3]} run --host 127.0.0.1 --port 5000"
                else:
                    info["run"] = f"python {cand}"
                break
        if not info["run"] and py_files:
            info["run"] = f"python {sorted(py_files)[0]}"
        if (root / "index.html").is_file() and not info["run"]:
            info.update(kind="static", static=True)
        info["hint"] = "Python project"
        return info
    if (root / "index.html").is_file():
        info.update(kind="static", static=True, hint="Static website - previewed directly")
        return info
    # nested index.html (e.g. workspace holding several small sites)
    htmls = [p for p in root.rglob("index.html") if not any(part in SKIP_DIRS for part in p.parts)]
    if htmls:
        info.update(kind="static", static=True, hint=f"Static site in {htmls[0].parent.relative_to(root).as_posix()}/")
        return info
    if any(root.iterdir()):
        info.update(kind="other", hint="Unknown project type - tell the agent how to run it")
    return info
