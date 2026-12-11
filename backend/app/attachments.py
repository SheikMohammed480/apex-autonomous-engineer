"""Chat attachments: save uploaded files into the project and extract text so the agent can use them."""
import base64
import io
import re
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.projects import safe_join, slugify

MAX_FILE = 25 * 1024 * 1024
MAX_INLINE_TEXT = 60_000          # chars of one file placed straight into the prompt
MAX_TOTAL_INLINE = 120_000        # chars across all attachments in one message
MAX_IMAGE_B64 = 8 * 1024 * 1024   # bytes sent to a vision model

IMAGE_EXT = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}
TEXT_EXT = {
    "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "ini", "cfg", "env", "log", "xml",
    "html", "htm", "css", "scss", "js", "jsx", "ts", "tsx", "mjs", "py", "ipynb", "java", "kt", "c", "h", "cpp", "hpp",
    "cs", "go", "rs", "rb", "php", "swift", "sh", "bat", "ps1", "sql", "r", "lua", "dart", "vue", "svelte", "gradle",
    "dockerfile", "gitignore", "rst", "tex",
}


def classify(name: str) -> str:
    ext = Path(name).suffix.lstrip(".").lower() or Path(name).name.lower()
    if ext in IMAGE_EXT:
        return "image"
    if ext == "pdf":
        return "pdf"
    if ext == "docx":
        return "docx"
    if ext in TEXT_EXT:
        return "text"
    return "binary"


def _pdf_text(data: bytes) -> str:
    try:
        from pypdf import PdfReader
    except ImportError:
        return ""
    try:
        r = PdfReader(io.BytesIO(data))
        return "\n\n".join(f"--- page {i + 1} ---\n{(p.extract_text() or '').strip()}" for i, p in enumerate(r.pages))
    except Exception:
        return ""


def _docx_text(data: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            xml = z.read("word/document.xml").decode("utf-8", errors="ignore")
    except Exception:
        return ""
    xml = re.sub(r"</w:p>", "\n", xml)
    return re.sub(r"<[^>]+>", "", xml).strip()


def save_upload(workspace: str, filename: str, data: bytes) -> Dict[str, Any]:
    if len(data) > MAX_FILE:
        raise ValueError(f"{filename} is larger than 25 MB.")
    name = slugify(Path(filename).stem)[:60] + Path(filename).suffix.lower()[:12]
    updir = safe_join(workspace, "uploads")
    updir.mkdir(parents=True, exist_ok=True)
    dest, i = updir / name, 2
    while dest.exists():
        dest = updir / f"{Path(name).stem}-{i}{Path(name).suffix}"
        i += 1
    dest.write_bytes(data)
    kind = classify(filename)
    return {
        "name": filename,
        "path": dest.relative_to(Path(workspace).resolve()).as_posix(),
        "size": len(data),
        "kind": kind,
        "mime": IMAGE_EXT.get(dest.suffix.lstrip(".").lower(), ""),
    }


def extract_text(workspace: str, att: Dict[str, Any]) -> Optional[str]:
    """Readable text of an attachment (None for images / unreadable binaries)."""
    kind = att.get("kind")
    try:
        p = safe_join(workspace, att["path"])
        data = p.read_bytes()
    except Exception:
        return None
    if kind == "text":
        return data.decode("utf-8", errors="replace")
    if kind == "pdf":
        return _pdf_text(data) or None
    if kind == "docx":
        return _docx_text(data) or None
    return None


def build_user_content(workspace: str, prompt: str, attachments: List[Dict[str, Any]], vision: bool):
    """Return (model_content, display_suffix). model_content is a str or an OpenAI-style parts list."""
    if not attachments:
        return prompt, ""
    notes, parts_images, budget = [], [], MAX_TOTAL_INLINE
    for a in attachments:
        label = f"`{a['path']}` ({a.get('name', '')}, {a.get('size', 0) // 1024} KB)"
        if a.get("kind") == "image":
            if vision:
                try:
                    raw = safe_join(workspace, a["path"]).read_bytes()
                    if len(raw) <= MAX_IMAGE_B64:
                        b64 = base64.b64encode(raw).decode()
                        parts_images.append({"type": "image_url", "image_url": {"url": f"data:{a.get('mime') or 'image/png'};base64,{b64}"}})
                        notes.append(f"- Image {label} is attached for you to look at.")
                        continue
                except Exception:
                    pass
            notes.append(f"- Image {label} saved in the project (the selected model cannot view images; switch to a Gemini model to have it analysed).")
            continue
        text = extract_text(workspace, a)
        if text is None:
            notes.append(f"- File {label} saved in the project (binary - use tools/commands to inspect it).")
            continue
        snippet = text[: min(MAX_INLINE_TEXT, max(budget, 0))]
        budget -= len(snippet)
        trunc = "" if len(snippet) == len(text) else f"\n[... truncated, {len(text) - len(snippet)} more characters - use read_file on `{a['path']}` for the rest]"
        if snippet:
            notes.append(f"- File {label}:\n```\n{snippet}{trunc}\n```")
        else:
            notes.append(f"- File {label} saved in the project (too large to inline - use read_file).")
    body = prompt + "\n\n[Attached files - saved inside the project folder]\n" + "\n".join(notes)
    suffix = "\n\n📎 " + ", ".join(a["path"] for a in attachments)
    if parts_images:
        return [{"type": "text", "text": body}, *parts_images], suffix
    return body, suffix
