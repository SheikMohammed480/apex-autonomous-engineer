from typing import Dict, Any, List
from app.tools.filesystem import read_file, write_file, apply_diff, list_dir, delete_path
from app.tools.shell import run_command
from app.tools.search import search_files, grep_code

def _fn(name, desc, props=None, required=None):
    return {"type": "function", "function": {"name": name, "description": desc, "parameters": {
        "type": "object", "properties": props or {}, "required": required or []}}}


EXTRA_TOOLS = [
    _fn("list_dir", "List files and folders inside a directory of the project.",
        {"path": {"type": "string", "description": "Folder relative to project root (default '.')"}}),
    _fn("delete_path", "Delete a file or folder inside the project.",
        {"path": {"type": "string", "description": "File or folder relative to project root"}}, ["path"]),
    _fn("start_server", "Start a long-running process in the background (dev server, web app, watcher) and "
        "return its first logs and detected URL/port. Use this instead of run_command for anything that doesn't exit. "
        "The user sees it in the live preview.",
        {"command": {"type": "string", "description": "e.g. 'npm run dev' or 'python app.py'. Omit to auto-detect."}}),
    _fn("server_logs", "Read recent output of the background server started with start_server.",
        {"lines": {"type": "integer", "description": "How many trailing lines (default 60)"}}),
    _fn("stop_server", "Stop the background server for this project."),
]

TOOL_DEFINITIONS = [
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read file contents with line numbers and optional line bounds.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative file path from workspace root"},
                    "start_line": {"type": "integer", "description": "First line number to read (1-indexed)"},
                    "end_line": {"type": "integer", "description": "Last line number to read (inclusive)"}
                },
                "required": ["path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "apply_diff",
            "description": "Applies a surgical search-and-replace modification to an existing file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative file path from workspace root"},
                    "search_block": {"type": "string", "description": "Exact text block to replace"},
                    "replace_block": {"type": "string", "description": "New replacement text"}
                },
                "required": ["path", "search_block", "replace_block"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Create a new file or overwrite an existing file with complete content.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative file path to create/overwrite"},
                    "content": {"type": "string", "description": "The full content to write"}
                },
                "required": ["path", "content"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": "Run shell commands in the workspace (builds, tests, git, package installs).",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "The command line string to run"}
                },
                "required": ["command"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "search_files",
            "description": "Find files in the workspace matching a glob pattern (e.g., '*.py', 'src/**/*.ts').",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Glob pattern (defaults to '*')"}
                }
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "grep_code",
            "description": "Search across file contents in workspace for a string or regex.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search term or regex pattern"},
                    "file_pattern": {"type": "string", "description": "Optional file filter (e.g. '*.py')"}
                },
                "required": ["query"]
            }
        }
    }
]
TOOL_DEFINITIONS = TOOL_DEFINITIONS + EXTRA_TOOLS


async def dispatch_tool_call(workspace_dir: str, tool_name: str, arguments: Dict[str, Any]) -> str:
    """Dispatches tool execution to the appropriate implementation."""
    try:
        if tool_name == "read_file":
            return read_file(
                workspace_dir=workspace_dir,
                path=arguments["path"],
                start_line=arguments.get("start_line"),
                end_line=arguments.get("end_line")
            )
        elif tool_name == "apply_diff":
            return apply_diff(
                workspace_dir=workspace_dir,
                path=arguments["path"],
                search_block=arguments["search_block"],
                replace_block=arguments["replace_block"]
            )
        elif tool_name == "write_file":
            return write_file(
                workspace_dir=workspace_dir,
                path=arguments["path"],
                content=arguments["content"]
            )
        elif tool_name == "run_command":
            res = await run_command(workspace_dir=workspace_dir, command=arguments["command"])
            status = "Success" if res["success"] else f"Failed (Exit Code {res['exit_code']})"
            return f"[{status}]\n{res['output']}"
        elif tool_name == "list_dir":
            return list_dir(workspace_dir, arguments.get("path", "."))
        elif tool_name == "delete_path":
            return delete_path(workspace_dir, arguments["path"])
        elif tool_name in ("start_server", "server_logs", "stop_server"):
            return await _server_tool(workspace_dir, tool_name, arguments)
        elif tool_name == "search_files":
            files = search_files(workspace_dir=workspace_dir, pattern=arguments.get("pattern", "*"))
            if not files:
                return "No files found matching the pattern."
            return f"Found {len(files)} files:\n" + "\n".join(files[:40])
        elif tool_name == "grep_code":
            return grep_code(
                workspace_dir=workspace_dir,
                query=arguments["query"],
                file_pattern=arguments.get("file_pattern")
            )
        else:
            return f"Error: Unknown tool '{tool_name}'."
    except Exception as e:
        return f"Error executing tool '{tool_name}': {str(e)}"



async def _server_tool(workspace_dir: str, name: str, args: Dict[str, Any]) -> str:
    import asyncio
    from pathlib import Path
    from app.runner import manager
    from app.projects import detect_project
    ws = str(Path(workspace_dir).resolve())
    if name == "start_server":
        info = detect_project(ws)
        command = (args.get("command") or info.get("run") or "").strip()
        if not command:
            if info.get("static"):
                return "This is a static site - no server needed. The user's Live Preview tab already serves it."
            return "Error: could not detect a run command; pass `command`."
        install = info.get("install")
        full = f"{install} && {command}" if install else command
        mp = await asyncio.to_thread(manager.start, ws, full)
        for _ in range(40):  # wait up to ~20s for a port or an early crash
            await asyncio.sleep(0.5)
            if mp.port or not mp.running:
                break
        logs = "\n".join(mp.tail(40))
        state = f"running on port {mp.port} (shown in the user's Live Preview)" if mp.port and mp.running else (
            "running (no port detected yet)" if mp.running else f"EXITED with code {mp.proc.poll()}")
        return f"Server `{full}` {state}.\n--- logs ---\n{logs}"
    mp = manager.active_for_workspace(ws) or (manager.for_workspace(ws) or [None])[-1]
    if name == "server_logs":
        if not mp:
            return "No server has been started for this project."
        return f"[{'running' if mp.running else 'stopped'}, port={mp.port}]\n" + "\n".join(mp.tail(int(args.get("lines") or 60)))
    if name == "stop_server":
        if not mp or not mp.running:
            return "No running server to stop."
        mp.stop()
        return "Server stopped."
    return f"Error: unknown server tool {name}"
