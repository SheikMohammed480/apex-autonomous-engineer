import asyncio
import json
import uuid
import os
import shutil
import base64
import mimetypes
from pathlib import Path
from typing import List, Optional
import re
import httpx
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Query, UploadFile, File, Request
from fastapi.responses import FileResponse, Response, JSONResponse
from starlette.background import BackgroundTask
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings, workspaces_root
from app.hardware import get_hardware_profile, HardwareProfile
from app.ollama_client import OllamaClient
from app.groq_client import GroqClient
from app.gemini_client import GeminiClient
from app.agent.core import AgentEngine
from app.schemas import CheckpointRequest, TerminalRequest, CloneRequest, RunRequest, StopRequest, NewProjectRequest, FileSaveRequest, AgentRequest, SessionCreateRequest, WorkspaceEnsureRequest, GroqKeyRequest, GeminiKeyRequest
from app.db import (
    create_session,
    list_sessions,
    get_session,
    delete_session
)
from app.workspace import get_directory_tree, ensure_workspace_exists
from app import projects, checkpoints, attachments as att_mod
from app.projects import PathError
from app.runner import manager as process_manager

app = FastAPI(title="Apex Agent API", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Hybrid engine: Local Ollama + Groq Cloud + Google Gemini (1M Free TPM)
ollama = OllamaClient(base_url=settings.OLLAMA_HOST)
groq = GroqClient()
gemini = GeminiClient()

def get_default_model() -> str:
    if settings.GEMINI_API_KEY:
        return "gemini-3.5-flash"
    if settings.GROQ_API_KEY:
        return "qwen/qwen3.8-27b"
    return "qwen2.5-coder:3b"

agent_engine = AgentEngine(
    ollama_client=ollama,
    default_model=get_default_model(),
    groq_client=groq,
    gemini_client=gemini
)


@app.get("/api/health")
async def health_check():
    return {
        "status": "ok",
        "ollama_host": settings.OLLAMA_HOST,
        "groq_configured": groq.is_configured(),
        "gemini_configured": gemini.is_configured()
    }


@app.get("/api/settings")
async def get_settings_info():
    """Returns cloud API integration status."""
    gkey = settings.GROQ_API_KEY
    g_masked = f"{gkey[:4]}...{gkey[-4:]}" if (gkey and len(gkey) > 8) else None

    gemkey = settings.GEMINI_API_KEY
    gem_masked = f"{gemkey[:4]}...{gemkey[-4:]}" if (gemkey and len(gemkey) > 8) else None

    return {
        "groq_configured": bool(gkey and gkey.strip()),
        "groq_key_masked": g_masked,
        "gemini_configured": bool(gemkey and gemkey.strip()),
        "gemini_key_masked": gem_masked
    }


@app.post("/api/settings/groq-key")
async def save_groq_key(req: GroqKeyRequest):
    """Saves the user's free Groq Cloud API key and activates 70B models."""
    key = req.api_key.strip()
    if not key:
        raise HTTPException(status_code=400, detail="API Key cannot be empty")

    settings.GROQ_API_KEY = key
    groq.api_key = key

    # Persist to .env in backend directory
    env_path = Path(__file__).resolve().parent.parent / ".env"
    lines = []
    if env_path.exists():
        lines = [line for line in env_path.read_text(encoding="utf-8").splitlines() if not line.startswith("GROQ_API_KEY=")]
    lines.append(f"GROQ_API_KEY={key}")
    env_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    return {"status": "success", "groq_configured": True}


@app.post("/api/settings/gemini-key")
async def save_gemini_key(req: GeminiKeyRequest):
    """Saves the user's Google Gemini API key and activates Gemini 2.5 Flash."""
    key = req.api_key.strip()
    if not key:
        raise HTTPException(status_code=400, detail="API Key cannot be empty")

    settings.GEMINI_API_KEY = key
    gemini.api_key = key
    agent_engine.default_model = "gemini-2.5-flash"

    # Persist to .env in backend directory
    env_path = Path(__file__).resolve().parent.parent / ".env"
    lines = []
    if env_path.exists():
        lines = [line for line in env_path.read_text(encoding="utf-8").splitlines() if not line.startswith("GEMINI_API_KEY=")]
    lines.append(f"GEMINI_API_KEY={key}")
    env_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    return {"status": "success", "gemini_configured": True}


@app.get("/api/hardware", response_model=HardwareProfile)
async def get_hardware_info():
    """Returns detected system specs, VRAM, and the auto-recommended model tier."""
    models = await ollama.list_models()
    model_names = [m.name for m in models]
    profile = get_hardware_profile(
        available_models=model_names,
        override_model=settings.AGENT_MODEL
    )
    return profile


@app.get("/api/models")
async def list_available_models():
    """Lists all models installed locally in Ollama."""
    return await ollama.list_models()


# ==================== Workspace APIs ====================

@app.exception_handler(PathError)
async def path_error_handler(request: Request, exc: PathError):
    return JSONResponse(status_code=400, content={"detail": str(exc)})


def _ws(path: str) -> Path:
    """Validated workspace directory (confined to the workspaces root in hosted mode)."""
    return projects.validate_workspace(path)


@app.get("/api/workspace/default")
async def default_workspace():
    """Default project folder + environment info so the UI works on any machine (cloned or hosted)."""
    root = workspaces_root()
    return {
        "path": str(root),
        "hosted": settings.HOSTED_MODE,
        "platform": os.name,
        "git_available": shutil.which("git") is not None,
        "node_available": shutil.which("npm") is not None,
    }


@app.post("/api/workspace/ensure")
async def ensure_workspace(req: WorkspaceEnsureRequest):
    """Creates a new workspace folder if it doesn't exist or verifies it."""
    return ensure_workspace_exists(str(_ws(req.path)))


@app.get("/api/workspace/tree")
async def get_workspace_tree(path: str = Query(..., description="Target project directory")):
    """Returns the file tree for the requested workspace path."""
    ws = _ws(path)
    return {"workspace": str(ws), "tree": get_directory_tree(str(ws))}


@app.get("/api/workspace/browse")
async def browse_folders(path: Optional[str] = Query(None)):
    """Lists sub-folders so the user can pick an existing project to open."""
    return projects.browse_dirs(path)


@app.get("/api/workspace/file")
async def get_workspace_file(
    path: str = Query(..., description="Absolute or relative path to file"),
    workspace_dir: str = Query(..., description="Active workspace directory")
):
    """Reads a file. The file must be inside the active workspace."""
    ws = _ws(workspace_dir)
    p = projects.safe_join(str(ws), path)
    if not p.is_file():
        raise HTTPException(status_code=404, detail=f"File not found: {path}")
    if p.stat().st_size > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File is larger than 5 MB - open it in your editor.")
    content = p.read_text(encoding="utf-8", errors="replace")
    return {
        "path": str(p), "name": p.name, "content": content,
        "size": p.stat().st_size, "lines": len(content.splitlines()),
        "extension": p.suffix.lstrip(".").lower()
    }


@app.put("/api/workspace/file")
async def save_workspace_file(req: FileSaveRequest):
    """Saves an edit made in the code viewer."""
    ws = _ws(req.workspace_dir)
    p = projects.safe_join(str(ws), req.path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(req.content, encoding="utf-8")
    return {"status": "saved", "path": str(p), "size": p.stat().st_size}


# ==================== Project APIs (open / clone / upload / download) ====================

@app.post("/api/projects/new")
async def new_project(req: NewProjectRequest):
    return projects.create_project(req.name)


@app.post("/api/projects/clone")
async def clone_project(req: CloneRequest):
    """Clone a git repository into the workspaces root and return its path."""
    return await asyncio.to_thread(projects.clone_repo, req.url, req.name)


@app.post("/api/projects/upload")
async def upload_project(file: UploadFile = File(...)):
    """Import a .zip of a project into a new workspace folder."""
    data = await file.read()
    return await asyncio.to_thread(projects.import_zip, data, file.filename or "project.zip")


@app.get("/api/projects/detect")
async def detect_project(path: str = Query(...)):
    ws = _ws(path)
    return projects.detect_project(str(ws))


@app.get("/api/projects/download")
async def download_project(path: str = Query(...)):
    """Download the whole project as a .zip (skips node_modules, venv, .git)."""
    ws = _ws(path)
    tmp = await asyncio.to_thread(projects.zip_project, str(ws))
    return FileResponse(
        tmp, media_type="application/zip", filename=f"{ws.name}.zip",
        background=BackgroundTask(lambda: os.path.exists(tmp) and os.remove(tmp)),
    )


# ==================== Chat attachments ====================

@app.post("/api/attachments")
async def upload_attachments(workspace_dir: str = Query(...), files: List[UploadFile] = File(...)):
    """Save files attached in the chat into <project>/uploads and report how the agent can use them."""
    ws = str(_ws(workspace_dir))
    ensure_workspace_exists(ws)
    out, errors = [], []
    for f in files[:10]:
        try:
            out.append(await asyncio.to_thread(att_mod.save_upload, ws, f.filename or "file", await f.read()))
        except Exception as e:
            errors.append({"name": f.filename, "error": str(e)})
    return {"attachments": out, "errors": errors}


# ==================== Checkpoints & Terminal ====================

@app.get("/api/checkpoints")
async def list_checkpoints(workspace_dir: str = Query(...)):
    return {"checkpoints": checkpoints.list_all(str(_ws(workspace_dir)))}


@app.post("/api/checkpoints")
async def create_checkpoint(req: CheckpointRequest):
    ws = str(_ws(req.workspace_dir))
    return await asyncio.to_thread(checkpoints.create, ws, req.label or "Manual checkpoint", "manual")


@app.post("/api/checkpoints/restore")
async def restore_checkpoint(req: CheckpointRequest):
    ws = str(_ws(req.workspace_dir))
    return await asyncio.to_thread(checkpoints.restore, ws, req.id or "")


@app.post("/api/terminal/exec")
async def terminal_exec(req: TerminalRequest):
    """Runs a one-off command in the project folder and returns its output."""
    from app.tools.shell import run_command
    ws = str(_ws(req.workspace_dir))
    return await run_command(ws, req.command, timeout_seconds=60)


# ==================== Run / Process APIs ====================

@app.post("/api/run/start")
async def run_start(req: RunRequest):
    """Install deps (if needed) and run the project's dev server / script in the background."""
    ws = _ws(req.workspace_dir)
    info = projects.detect_project(str(ws))
    command = (req.command or info.get("run") or "").strip()
    if not command:
        if info.get("static"):
            return {"static": True, "message": "Static site - no process needed, the preview serves it directly.", "info": info}
        raise HTTPException(status_code=400, detail="Could not detect how to run this project. Enter a run command.")
    install = info.get("install") if req.install else None
    full = f"{install} && {command}" if install else command
    mp = await asyncio.to_thread(process_manager.start, str(ws), full)
    return {"static": False, "process": mp.describe(), "info": info}


@app.post("/api/run/stop")
async def run_stop(req: StopRequest):
    if req.process_id:
        ok = process_manager.stop(req.process_id)
    else:
        ok = False
        for p in process_manager.for_workspace(str(_ws(req.workspace_dir or ""))):
            p.stop()
            ok = True
    return {"stopped": ok}


@app.get("/api/run/status")
async def run_status(workspace_dir: str = Query(...)):
    ws = str(_ws(workspace_dir))
    active = process_manager.active_for_workspace(ws)
    allp = process_manager.for_workspace(ws)
    latest = (active or (allp[-1] if allp else None))
    return {"process": latest.describe() if latest else None}


@app.get("/api/run/{process_id}/logs")
async def run_logs(process_id: str, after: int = 0):
    mp = process_manager.get(process_id)
    if not mp:
        raise HTTPException(status_code=404, detail="Unknown process")
    return {**mp.since(after), "process": mp.describe()}


CONSOLE_HOOK = (
    "<script>(function(){function s(m){try{parent.postMessage({apexConsole:String(m).slice(0,2000)},'*')}catch(e){}}"
    "window.addEventListener('error',function(e){s((e.message||'Error')+(e.filename?' ('+e.filename.split('/').pop()+':'+e.lineno+')':''))});"
    "window.addEventListener('unhandledrejection',function(e){s('Unhandled promise rejection: '+(e.reason&&e.reason.message||e.reason))});"
    "var ce=console.error;console.error=function(){s(Array.prototype.join.call(arguments,' '));ce.apply(console,arguments)};})();</script>"
)


def inject_console_hook(html: str) -> str:
    m = re.search(r"<head[^>]*>", html, re.I)
    if m:
        return html[:m.end()] + CONSOLE_HOOK + html[m.end():]
    return CONSOLE_HOOK + html


_HOP = {"connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length", "host"}


@app.api_route("/api/run/{process_id}/proxy", methods=["GET", "POST", "PUT", "DELETE", "PATCH"])
@app.api_route("/api/run/{process_id}/proxy/{subpath:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH"])
async def run_proxy(process_id: str, request: Request, subpath: str = ""):
    """Reverse-proxy the running app so it can be previewed even when hosted (only one port is public)."""
    mp = process_manager.get(process_id)
    if not mp or not mp.running:
        raise HTTPException(status_code=404, detail="Process is not running")
    if not mp.port:
        raise HTTPException(status_code=503, detail="App has not opened a port yet - check the Logs tab.")
    url = f"http://127.0.0.1:{mp.port}/{subpath}"
    headers = {k: v for k, v in request.headers.items() if k.lower() not in _HOP}
    try:
        async with httpx.AsyncClient(timeout=30, follow_redirects=False) as c:
            r = await c.request(request.method, url, params=request.query_params, content=await request.body(), headers=headers)
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"Could not reach the app on port {mp.port}: {e}")
    out_headers = {k: v for k, v in r.headers.items() if k.lower() not in _HOP}
    prefix = f"/api/run/{process_id}/proxy"
    if "location" in out_headers and out_headers["location"].startswith("/"):
        out_headers["location"] = prefix + out_headers["location"]
    body = r.content
    if "text/html" in r.headers.get("content-type", ""):
        html = body.decode("utf-8", errors="replace")
        html = re.sub(r'(\s(?:src|href|action)=["\'])/(?!/)', r'\1' + prefix + '/', html)
        body = inject_console_hook(html).encode("utf-8")
    return Response(content=body, status_code=r.status_code, headers=out_headers)


@app.on_event("shutdown")
def _stop_children():
    process_manager.stop_all()


@app.get("/api/preview/{ws_token}")
@app.get("/api/preview/{ws_token}/{subpath:path}")
async def serve_live_preview(ws_token: str, subpath: str = "index.html"):
    """Serves static project files with proper MIME types for the in-app iframe preview."""
    try:
        padded = ws_token + "=" * (-len(ws_token) % 4)
        workspace_dir = _ws(base64.urlsafe_b64decode(padded.encode()).decode("utf-8"))
    except PathError:
        raise HTTPException(status_code=403, detail="Access denied")
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid workspace token")

    if not workspace_dir.exists():
        raise HTTPException(status_code=404, detail="Workspace directory does not exist")

    clean_subpath = (subpath or "").strip("/") or "index.html"
    target_file = (workspace_dir / clean_subpath).resolve()
    if not projects.is_within(target_file, workspace_dir):
        raise HTTPException(status_code=403, detail="Access denied")

    if target_file.is_dir():
        target_file = target_file / "index.html"
    if not target_file.is_file():
        # SPA-style fallback only for extension-less routes, not for missing assets
        fallback = workspace_dir / "index.html"
        if "." not in Path(clean_subpath).name and fallback.is_file():
            target_file = fallback
        else:
            raise HTTPException(status_code=404, detail=f"File not found: {clean_subpath}")

    mime_type, _ = mimetypes.guess_type(str(target_file))
    mime_type = mime_type or {".js": "application/javascript", ".css": "text/css", ".html": "text/html"}.get(
        target_file.suffix, "application/octet-stream")
    if mime_type == "text/html":
        html = target_file.read_text(encoding="utf-8", errors="replace")
        return Response(content=inject_console_hook(html), media_type="text/html", headers={"Cache-Control": "no-store"})
    return FileResponse(path=str(target_file), media_type=mime_type, headers={"Cache-Control": "no-store"})


# ==================== Session & History APIs ====================

@app.get("/api/sessions")
async def get_all_sessions():
    """Returns all past chat/task sessions."""
    return list_sessions()


@app.post("/api/sessions")
async def create_new_session(req: SessionCreateRequest):
    """Creates a new task/chat session tied to a specific project directory."""
    req.workspace_dir = str(_ws(req.workspace_dir))
    ensure_workspace_exists(req.workspace_dir)
    return create_session(
        title=req.title,
        workspace_dir=req.workspace_dir,
        model=req.model or agent_engine.default_model
    )


@app.get("/api/sessions/{session_id}")
async def get_single_session(session_id: str):
    """Retrieves full conversation and tool step history for a session."""
    session = get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return session


@app.delete("/api/sessions/{session_id}")
async def remove_session(session_id: str):
    """Deletes a session and its message history."""
    delete_session(session_id)
    return {"status": "deleted", "id": session_id}


# ==================== Agent Execution APIs ====================

@app.post("/api/agent/run")
async def run_agent_task(req: AgentRequest):
    """Executes a task and returns the complete list of step updates."""
    workspace = str(_ws(req.workspace_dir)) if req.workspace_dir else str(workspaces_root())
    ensure_workspace_exists(workspace)

    steps = []
    async for step in agent_engine.run_task(
        prompt=req.prompt,
        workspace_dir=workspace,
        model=req.model or agent_engine.default_model,
        session_id=req.session_id,
        attachments=req.attachments
    ):
        steps.append(step.dict())
    return {"steps": steps}


@app.websocket("/ws/agent")
async def websocket_agent_endpoint(websocket: WebSocket):
    """
    Streams agent steps in real time.
      -> {prompt, workspace_dir, model, session_id, attachments, approval_mode}  start a run
      -> {"action": "stop"}                                                        cancel the run
      -> {"action": "approval", "id", "decision": "allow"|"deny"|"allow_session"}   answer an approval card
      <- {"step_type": "approval", ...}                                            asks for permission to run a command
    """
    await websocket.accept()
    task: Optional[asyncio.Task] = None
    pending: dict = {}            # approval id -> Future
    state = {"trust_session": False}

    def make_approver(mode: str):
        async def approve(tool_name: str, args: dict, verdict: dict) -> bool:
            if mode == "auto":
                return True
            if state["trust_session"] and not verdict.get("outside"):
                return True
            aid = uuid.uuid4().hex[:10]
            fut = asyncio.get_running_loop().create_future()
            pending[aid] = fut
            await websocket.send_json({
                "step_type": "approval",
                "title": "Approval needed",
                "content": args.get("command", ""),
                "tool_name": tool_name,
                "tool_args": {"approval_id": aid, "command": args.get("command", ""),
                              "reasons": verdict.get("reasons", []), "outside": bool(verdict.get("outside"))},
            })
            try:
                decision = await asyncio.wait_for(fut, timeout=600)
            except asyncio.TimeoutError:
                decision = "deny"
            finally:
                pending.pop(aid, None)
            if decision == "allow_session":
                state["trust_session"] = True
                return True
            return decision == "allow"
        return approve

    async def run(payload: dict):
        try:
            try:
                workspace = str(_ws(payload["workspace_dir"])) if payload.get("workspace_dir") else str(workspaces_root())
            except PathError as e:
                await websocket.send_json({"error": str(e)})
                return
            ensure_workspace_exists(workspace)
            try:
                await asyncio.to_thread(checkpoints.create, workspace, payload["prompt"].strip().split("\n")[0], "auto")
            except Exception:
                pass  # never block the agent on a snapshot problem
            state["trust_session"] = False
            mode = "auto" if payload.get("approval_mode") == "auto" else "ask"
            async for step in agent_engine.run_task(
                prompt=payload["prompt"],
                workspace_dir=workspace,
                model=payload.get("model") or agent_engine.default_model,
                session_id=payload.get("session_id"),
                attachments=payload.get("attachments") or [],
                approve=make_approver(mode)
            ):
                await websocket.send_json(step.dict())
        except asyncio.CancelledError:
            sid = payload.get("session_id")
            if sid:
                from app.db import save_step
                save_step(session_id=sid, step_type="complete", title="Stopped", content="Stopped by user.")
            try:
                await websocket.send_json({"step_type": "complete", "title": "Stopped", "content": "Stopped by user."})
            except Exception:
                pass
        except Exception as e:
            try:
                await websocket.send_json({"error": str(e)})
            except Exception:
                pass

    try:
        while True:
            payload = json.loads(await websocket.receive_text())
            action = payload.get("action")
            if action == "stop":
                if task and not task.done():
                    task.cancel()
                continue
            if action == "approval":
                fut = pending.get(payload.get("id"))
                if fut and not fut.done():
                    fut.set_result(payload.get("decision", "deny"))
                continue
            if not payload.get("prompt"):
                await websocket.send_json({"error": "Prompt cannot be empty"})
                continue
            if task and not task.done():
                await websocket.send_json({"error": "The agent is already running. Stop it first."})
                continue
            task = asyncio.create_task(run(payload))
    except WebSocketDisconnect:
        pass
    finally:
        if task and not task.done():
            task.cancel()


# ==================== Unified Static Frontend Serving ====================
from fastapi.staticfiles import StaticFiles

frontend_dist = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
if frontend_dist.exists() and (frontend_dist / "index.html").exists():
    app.mount("/", StaticFiles(directory=str(frontend_dist), html=True), name="frontend_static")
