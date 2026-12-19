"""Server-sent-event streaming for OpenAI-compatible chat endpoints (Gemini + Groq)."""
import json
import re
from typing import Any, Awaitable, Callable, Dict, List, Optional

import httpx

DeltaCb = Callable[[Dict[str, Any]], Awaitable[None]]
_PATH_RE = re.compile(r'"path"\s*:\s*"((?:[^"\\]|\\.)*)"')
_CMD_RE = re.compile(r'"command"\s*:\s*"((?:[^"\\]|\\.)*)')


class _Resp:
    """Looks like an httpx.Response for the code paths that only need status/json()."""

    def __init__(self, data: Dict[str, Any]):
        self.status_code = 200
        self.headers: Dict[str, str] = {}
        self._data = data
        self.text = ""

    def json(self) -> Dict[str, Any]:
        return self._data


def _tool_event(idx: int, call: Dict[str, Any]) -> Dict[str, Any]:
    args = call["function"]["arguments"]
    ev: Dict[str, Any] = {"type": "tool", "index": idx, "name": call["function"]["name"], "chars": len(args)}
    m = _PATH_RE.search(args)
    if m:
        ev["path"] = m.group(1)
    m = _CMD_RE.search(args)
    if m:
        ev["command"] = m.group(1)[:160]
    return ev


async def post_maybe_stream(client: httpx.AsyncClient, url: str, headers: Dict[str, str],
                            payload: Dict[str, Any], on_delta: Optional[DeltaCb]):
    """POST once. Without a callback it's a normal request; with one the reply is streamed and
    re-assembled into the normal (non-streaming) response shape."""
    if on_delta is None:
        return await client.post(url, headers=headers, json=payload)

    body = {**payload, "stream": True, "stream_options": {"include_usage": True}}
    async with client.stream("POST", url, headers=headers, json=body) as resp:
        if resp.status_code != 200:
            await resp.aread()          # let the caller's existing error handling read .text/.json()
            return resp
        await on_delta({"type": "start"})
        content_parts: List[str] = []
        calls: List[Dict[str, Any]] = []
        usage: Dict[str, Any] = {}
        role = "assistant"
        async for line in resp.aiter_lines():
            line = line.strip()
            if not line.startswith("data:"):
                continue
            raw = line[5:].strip()
            if raw == "[DONE]":
                break
            try:
                chunk = json.loads(raw)
            except ValueError:
                continue
            if chunk.get("usage"):
                usage = chunk["usage"]
            elif (chunk.get("x_groq") or {}).get("usage"):
                usage = chunk["x_groq"]["usage"]
            for choice in chunk.get("choices") or []:
                delta = choice.get("delta") or {}
                role = delta.get("role") or role
                text = delta.get("content")
                if text:
                    content_parts.append(text)
                    await on_delta({"type": "text", "text": text})
                for tc in delta.get("tool_calls") or []:
                    fn = tc.get("function") or {}
                    idx = tc.get("index")
                    if idx is None:                     # some Gemini builds omit the index
                        idx = len(calls) if fn.get("name") or not calls else len(calls) - 1
                    while len(calls) <= idx:
                        calls.append({"id": "", "type": "function", "function": {"name": "", "arguments": ""}})
                    c = calls[idx]
                    if tc.get("id"):
                        c["id"] = tc["id"]
                    if tc.get("extra_content"):          # Gemini's thought_signature: must be sent back with the call
                        c["extra_content"] = tc["extra_content"]
                    if fn.get("name"):
                        c["function"]["name"] = fn["name"]
                    if fn.get("arguments"):
                        c["function"]["arguments"] += fn["arguments"]
                        await on_delta(_tool_event(idx, c))
        for i, c in enumerate(calls):
            if not c["id"]:
                c["id"] = f"call_{i}"
        data = {
            "choices": [{"message": {"role": role, "content": "".join(content_parts), "tool_calls": calls}}],
            "usage": usage,
        }
        return _Resp(data)
