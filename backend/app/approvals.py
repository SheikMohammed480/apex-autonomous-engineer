"""Command safety policy for the agent's shell access.

assess() classifies a command as:
  blocked - never run (catastrophic / system-destroying)
  safe    - read-only, runs without asking
  ask     - needs the user's approval (shown as an approval card in the UI)
"""
import re
from pathlib import Path
from typing import Any, Dict, List

BLOCKED = [
    (r"\brm\s+(-[a-z]*\s+)*-[a-z]*r[a-z]*\s+(-[a-z]+\s+)*(/|~|\$HOME|\*|/\*|[a-z]:[\\/]?)(\s|$)", "recursive delete of a root/home/drive"),
    (r"remove-item\b(?=[^\n]*-recurse)[^\n]*\s([a-z]:[\\/]?|\$env:(userprofile|systemroot|windir|homepath))(\s|$)", "recursive delete of a drive/profile"),
    (r"\b(rm|del|erase|rmdir|rd|remove-item)\b[^\n]*[a-z]:[\\/](windows|program files)", "deleting system folders"),
    (r"\b(rd|rmdir)\s+/s\b[^\n]*\s[a-z]:[\\/]?(\s|$)", "recursive delete of a drive"),
    (r"\bdel\s+(/[a-z]\s+)*[a-z]:[\\/]\*?(\s|$)", "delete at a drive root"),
    (r"\bformat\s+[a-z]:", "formatting a drive"),
    (r"\b(diskpart|mkfs(\.\w+)?|fdisk|bcdedit|cipher\s+/w)\b", "disk / boot configuration tool"),
    (r"\bdd\b[^\n]*\bof=/dev/", "raw write to a device"),
    (r":\(\)\s*\{\s*:\|:&\s*\};:", "fork bomb"),
    (r"\b(shutdown|reboot|halt|poweroff)\b|stop-computer|restart-computer", "shutting down the machine"),
    (r"\breg(\.exe)?\s+delete\s+hk", "deleting registry keys"),
    (r"\bchmod\s+-r\s+[0-7]{3,4}\s+/(\s|$)", "recursive permission change on /"),
    (r"set-executionpolicy\s+(unrestricted|bypass)", "weakening the PowerShell execution policy"),
    (r"\b(net\s+user|net\s+localgroup)\b[^\n]*(/add|/delete)", "changing system user accounts"),
]

SAFE_CMDS = {
    "ls", "dir", "pwd", "echo", "cat", "type", "head", "tail", "wc", "grep", "rg", "findstr", "tree", "where", "which",
    "get-childitem", "get-content", "select-string", "get-location", "get-item", "measure-object", "sort", "uniq", "date",
    "whoami", "hostname", "cd", "set-location", "more", "diff", "fc", "stat", "file", "du", "df",
}
SAFE_GIT = {"status", "log", "diff", "show", "branch", "rev-parse", "remote", "ls-files", "blame", "describe", "tag", "config", "--version"}
SAFE_VERSION = re.compile(r"^(python3?|py|node|npm|npx|pip3?|java|javac|go|rustc|cargo|dotnet|git|ruby|php|tsc|yarn|pnpm)\s+(-{1,2}v(ersion)?|version|list|--help|-h)(\s|$)", re.I)
SEGMENT_SPLIT = re.compile(r"\s*(?:&&|\|\||;|\|)\s*")
UNSAFE_SYNTAX = re.compile(r"[<>]|`|\$\(|\$\{|\bInvoke-Expression\b|\biex\b|\bStart-Process\b", re.I)
REMOTE_EXEC = re.compile(r"(curl|wget|iwr|invoke-webrequest|irm)[^\n|]*\|\s*(sh|bash|zsh|iex|invoke-expression|python3?)\b", re.I)
PATH_TOKEN = re.compile(r"""(?:"([^"]+)"|'([^']+)'|(\S+))""")


def _outside_paths(command: str, workspace: str) -> List[str]:
    ws = Path(workspace).resolve()
    out: List[str] = []
    for m in PATH_TOKEN.finditer(command):
        tok = next(g for g in m.groups() if g)
        tok = tok.strip(",;()")
        if "://" in tok or tok.startswith("-") or not tok:
            continue
        looks_abs = bool(re.match(r"^[A-Za-z]:[\\/]", tok)) or (tok.startswith("/") and len(tok) > 3 and "/" in tok[1:]) or tok.startswith("~")
        has_parent = bool(re.search(r"(^|[\\/])\.\.([\\/]|$)", tok))
        if not (looks_abs or has_parent):
            continue
        try:
            p = Path(tok).expanduser()
            p = (ws / p).resolve() if not p.is_absolute() else p.resolve()
            p.relative_to(ws)
        except ValueError:
            out.append(tok)
        except Exception:
            out.append(tok)
    return out


def _segment_safe(seg: str) -> bool:
    seg = seg.strip()
    if not seg:
        return True
    first = seg.split()[0].lower().strip("&.\\/")
    first = first.split("\\")[-1].split("/")[-1]
    if SAFE_VERSION.match(seg):
        return True
    if first == "git":
        parts = seg.split()
        return len(parts) > 1 and parts[1].lower() in SAFE_GIT and not any(p in ("--set-upstream", "-d", "-D", "--delete", "-m") for p in parts)
    return first in SAFE_CMDS


def assess(command: str, workspace: str) -> Dict[str, Any]:
    cmd = (command or "").strip()
    low = cmd.lower()
    for pat, why in BLOCKED:
        if re.search(pat, low, re.I):
            return {"level": "blocked", "reasons": [f"Blocked: {why}."], "outside": []}
    outside = _outside_paths(cmd, workspace)
    reasons: List[str] = []
    if outside:
        reasons.append("Touches paths outside the project: " + ", ".join(outside[:3]))
    if REMOTE_EXEC.search(cmd):
        reasons.append("Downloads and executes remote code.")
    if re.search(r"\b(pip3?|npm|yarn|pnpm|winget|choco|apt(-get)?|brew)\s+(install|add|i|uninstall|remove)\b", low):
        reasons.append("Installs or removes software.")
    if re.search(r"\b(sudo|runas)\b|start-process[^\n]*-verb\s+runas", low):
        reasons.append("Requests elevated privileges.")
    if re.search(r"\b(rm|del|erase|rmdir|rd|remove-item)\b", low):
        reasons.append("Deletes files.")
    if re.search(r"\bgit\s+(push|reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--|rebase)\b", low):
        reasons.append("Changes or publishes git history.")
    if not outside and not UNSAFE_SYNTAX.search(cmd) and all(_segment_safe(s) for s in SEGMENT_SPLIT.split(cmd)):
        return {"level": "safe", "reasons": [], "outside": []}
    if not reasons:
        reasons.append("Runs a program or script on your machine.")
    return {"level": "ask", "reasons": reasons, "outside": outside}
