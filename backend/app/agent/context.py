import os
import copy
import json
from pathlib import Path
from typing import List, Dict, Any
from app.tools.search import search_files


def generate_repo_map(workspace_dir: str, max_files: int = 40) -> str:
    """
    Builds a concise skeleton map of the repository structure
    to orient the local model without exceeding context limits.
    """
    files = search_files(workspace_dir, pattern="*", max_results=max_files)
    if not files:
        return "(Workspace appears to be empty or contains only excluded directories)"

    tree_str = "Workspace File Outline:\n" + "\n".join(f"- {f}" for f in files)
    return tree_str


def compact_messages(messages: List[Dict[str, Any]], max_history_turns: int = 8, pinned: int = 0) -> List[Dict[str, Any]]:
    """
    Compacts conversation history to prevent blowing through rate limits (TPM)
    and context windows.
    1. Prunes giant file contents from previous write_file tool calls in history (saving 95% of tokens).
    2. Preserves system prompt, initial user prompt, and recent turns.
    """
    # Deep copy to avoid mutating original objects in memory
    cleaned_messages = []
    for i, m in enumerate(messages):
        m_copy = copy.deepcopy(m)
        # Prune older assistant tool calls that wrote giant files
        if i < len(messages) - 2 and m_copy.get("tool_calls"):
            for tc in m_copy["tool_calls"]:
                fn = tc.get("function", {})
                if fn.get("name") == "write_file":
                    args = fn.get("arguments")
                    if isinstance(args, str):
                        try:
                            parsed = json.loads(args)
                            if "content" in parsed and len(parsed["content"]) > 100:
                                parsed["content"] = f"[{len(parsed['content'])} characters written to {parsed.get('path', 'file')}]"
                                fn["arguments"] = json.dumps(parsed)
                        except Exception:
                            pass
                    elif isinstance(args, dict):
                        if "content" in args and len(args["content"]) > 100:
                            args["content"] = f"[{len(args['content'])} characters written to {args.get('path', 'file')}]"
        cleaned_messages.append(m_copy)

    if pinned:
        # The opening block (system prompt, earlier-work record, resume notice, current request) is never dropped;
        # only the running tool-call/result tail is windowed.
        head, rest = cleaned_messages[:pinned], cleaned_messages[pinned:]
        if len(rest) > max_history_turns:
            rest = rest[-max_history_turns:]
            while rest and rest[0].get("role") == "tool":   # never start on an orphaned tool result
                rest = rest[1:]
            head = head + [{"role": "system", "content": "[Middle steps of this task compacted to prevent rate limits]"}]
        return head + rest

    if len(cleaned_messages) <= max_history_turns + 2:
        return cleaned_messages

    system_msg = cleaned_messages[0] if cleaned_messages and cleaned_messages[0].get("role") == "system" else None
    first_user_msg = None
    for m in cleaned_messages:
        if m.get("role") == "user":
            first_user_msg = m
            break

    recent_turns = cleaned_messages[-max_history_turns:]
    compacted = []
    if system_msg:
        compacted.append(system_msg)
    if first_user_msg and first_user_msg not in recent_turns:
        compacted.append(first_user_msg)
        compacted.append({
            "role": "system",
            "content": "[Previous conversation history compacted to prevent rate limits]"
        })

    compacted.extend(recent_turns)
    return compacted


def _status_of(steps: List[Dict[str, Any]]) -> Dict[str, str]:
    """How did a run end? COMPLETED / STOPPED / ERROR / MAX_TURNS / INTERRUPTED (no ending recorded)."""
    for m in reversed(steps):
        t, title = m.get("step_type"), (m.get("title") or "")
        if t == "complete":
            return {"state": "STOPPED" if title == "Stopped" else "COMPLETED", "detail": ""}
        if t == "error":
            return {"state": "ERROR", "detail": (m.get("content") or "")[:300]}
        if t == "message" and "Max Iterations" in title:
            return {"state": "MAX_TURNS", "detail": ""}
    return {"state": "INTERRUPTED", "detail": ""}


_OUTCOME_TEXT = {
    "COMPLETED": "Outcome: finished.",
    "STOPPED": "Outcome: the USER STOPPED this run before it was finished. The work above is only partially done.",
    "ERROR": "Outcome: the run ENDED WITH AN ERROR before finishing. The work above is only partially done.",
    "MAX_TURNS": "Outcome: the run hit the step limit before finishing. The work above is only partially done.",
    "INTERRUPTED": "Outcome: the run was cut off (connection lost or server restarted) before finishing.",
}


def _render_run(steps: List[Dict[str, Any]], detailed: bool, status: Dict[str, str]):
    """Turn the saved steps of one request into a readable record the model can resume from."""
    lines: List[str] = ["Reference notes on what you already did for the previous request (for your eyes only; never reproduce this format or these labels in a reply, just answer naturally):"]
    pending_call = False
    final_msg = ""
    final_cut = False
    for m in steps:
        t = m.get("step_type")
        a = m.get("tool_args") if isinstance(m.get("tool_args"), dict) else {}
        if t == "thought" and m.get("title") in ("Reasoning",) and detailed:
            lines.append(f"- I said: {(m.get('content') or '')[:400]}")
        elif t == "tool_call":
            name = m.get("tool_name") or "tool"
            if name == "write_file":
                desc = f"write_file(path={a.get('path')}, {len(a.get('content') or '')} chars)"
            elif name == "apply_diff":
                desc = f"apply_diff(path={a.get('path')})"
            elif name == "run_command":
                desc = f"run_command: {(a.get('command') or '')[:300]}"
            else:
                desc = f"{name}({', '.join(f'{k}={str(v)[:80]}' for k, v in a.items())})"
            if detailed or name in ("write_file", "apply_diff", "delete_path", "run_command", "start_server"):
                lines.append(f"- called {desc}")
            pending_call = True
        elif t == "tool_result":
            pending_call = False
            if detailed:
                name = m.get("tool_name")
                limit = 200 if name in ("read_file", "search_files", "list_dir", "grep_code") else 900
                res = (m.get("content") or "").strip().replace("\n\n\n", "\n")
                lines.append("  -> " + (res[:limit] + (" ...[truncated]" if len(res) > limit else "")).replace("\n", "\n     "))
            elif "Error" in (m.get("content") or "")[:40] or "Failed" in (m.get("content") or "")[:40]:
                lines.append("  -> (that step failed)")
        elif t == "message":
            final_msg = m.get("content") or ""
            final_cut = "interrupted" in (m.get("title") or "").lower()
    if pending_call and status["state"] != "COMPLETED":
        lines.append("  -> (no result recorded: the run was cut off while this was executing - check whether it took effect)")
    reply = ""
    if final_msg and "Max Iterations" not in (steps[-1].get("title") or ""):
        reply = final_msg[:1500]
        if final_cut:
            lines.append("- Your last reply (shown right after this note) was cut off mid-way when the user pressed Stop. Pick up from exactly where it ends.")
    out = _OUTCOME_TEXT[status["state"]]
    if status["detail"]:
        out += f" Error: {status['detail']}"
    lines.append(out)
    return "\n".join(lines), reply


def build_history(session_id: str, budget_chars: int = 30000) -> Dict[str, Any]:
    """
    Rebuild the session's earlier requests as messages. The most recent requests are included in detail
    (every tool call, its result and how the run ended); older ones are compacted. Returns
    {"messages": [...], "last_state": "COMPLETED|STOPPED|ERROR|MAX_TURNS|INTERRUPTED|None"}.
    """
    from app.db import get_session
    sess = get_session(session_id) if session_id else None
    if not sess:
        return {"messages": [], "last_state": None}

    runs: List[Dict[str, Any]] = []
    for m in sess.get("messages", []):
        if m.get("step_type") == "user":
            runs.append({"prompt": m.get("content", ""), "steps": []})
        elif runs:
            runs[-1]["steps"].append(m)
    if not runs:
        return {"messages": [], "last_state": None}

    pairs: List[List[Dict[str, Any]]] = []
    last_state = None
    for i, run in enumerate(runs):
        status = _status_of(run["steps"])
        detailed = i >= len(runs) - 2          # the two latest requests keep full detail
        notes, reply = _render_run(run["steps"], detailed, status)
        group = [{"role": "user", "content": run["prompt"]}, {"role": "system", "content": notes}]
        if reply:
            group.append({"role": "assistant", "content": reply})   # the model's real words, not a summary
        pairs.append(group)
        last_state = status["state"]

    # Trim oldest requests first so the newest (possibly interrupted) work always survives.
    def size(ps): return sum(len(m["content"]) for p in ps for m in p)
    while len(pairs) > 1 and size(pairs) > budget_chars:
        pairs.pop(0)
    last = pairs[-1][1]          # the notes message of the newest request
    if len(last["content"]) > budget_chars:  # one giant run: keep its end, where the resume point is
        last["content"] = "[...earlier part of this record omitted...]\n" + last["content"][-budget_chars:]
    return {"messages": [m for p in pairs for m in p], "last_state": last_state}
