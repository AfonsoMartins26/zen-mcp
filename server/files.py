"""Local files: what may be uploaded, and where screenshots are saved."""
import base64
import os
import re
import tempfile
from pathlib import Path
from urllib.parse import unquote, urlparse

MAX_BYTES = 10 * 1024 * 1024
SHOTS = os.path.join(tempfile.gettempdir(), "zen-mcp-screenshots")

TYPES = {
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
    "svg": "image/svg+xml", "avif": "image/avif", "heic": "image/heic", "pdf": "application/pdf", "txt": "text/plain",
    "md": "text/markdown", "csv": "text/csv", "html": "text/html", "json": "application/json", "xml": "application/xml",
    "zip": "application/zip", "mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm", "mp3": "audio/mpeg",
    "wav": "audio/wav", "doc": "application/msword", "xls": "application/vnd.ms-excel",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}

# Never uploaded, whatever folder is allowed: a page could talk Claude into it.
SENSITIVE = re.compile(
    r"(?:^|/)(?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|Keychains|\.env(?:\.[^/]*)?"
    r"|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]*\.(?:pem|key|p12|pfx|keychain-db))(?:/|\Z)",
    re.IGNORECASE,
)


class FileError(Exception):
    """Something the user or Claude has to know about a file."""


def real(path):
    """The path without symbolic links, or None if there is nothing there."""
    try:
        return str(Path(path).resolve(strict=True))
    except (OSError, RuntimeError, ValueError):
        return None


def inside(file, folder):
    return file == folder or file.startswith(folder.rstrip("/") + "/")


def _from_uri(uri):
    parts = urlparse(uri)
    return unquote(parts.path) if parts.netloc in ("", "localhost") else None


def allowed_dirs(roots):
    """Folders of this session: the client's roots, the working folder and ZEN_MCP_UPLOAD_DIRS."""
    home = real(Path.home())
    wanted = [
        *(_from_uri(uri) for uri in roots if uri.startswith("file:")),
        os.getcwd(),
        *os.environ.get("ZEN_MCP_UPLOAD_DIRS", "").split(os.pathsep),
        SHOTS,
    ]
    found = [real(path) for path in wanted if path]
    # Desktop apps start servers in "/" or the home folder, which would allow everything.
    return list(dict.fromkeys(d for d in found if d and not (home and inside(home, d))))


def read_uploads(paths, roots):
    if not isinstance(paths, list) or not paths:
        raise FileError("paths must list at least one file")
    dirs = allowed_dirs(roots)
    total = 0
    out = []
    for path in paths:
        if not isinstance(path, str) or not os.path.isabs(path):
            raise FileError(f"{path} is not an absolute path")
        file = real(path)
        if not file or not os.path.isfile(file):
            raise FileError(f"{path} is not a file")
        if SENSITIVE.search(file):
            raise FileError(f"{path} looks like a credential, so it cannot be uploaded")
        if not any(inside(file, d) for d in dirs):
            raise FileError(
                f"{path} is outside the folders this session may upload from ({', '.join(dirs) or 'none'}). "
                "Copy it into one of them, or ask the user to add its folder to ZEN_MCP_UPLOAD_DIRS."
            )
        total += os.path.getsize(file)
        if total > MAX_BYTES:
            raise FileError("The files exceed 10 MB in total")
        out.append({
            "name": os.path.basename(path),
            "mimeType": TYPES.get(os.path.splitext(path)[1][1:].lower(), "application/octet-stream"),
            "data": base64.b64encode(Path(file).read_bytes()).decode("ascii"),
        })
    return out


def save_shot(image):
    os.makedirs(SHOTS, mode=0o700, exist_ok=True)
    extension = "png" if image["mimeType"] == "image/png" else "jpg"
    file = os.path.join(SHOTS, f"{image['id']}.{extension}")
    Path(file).write_bytes(base64.b64decode(image["data"]))
    return file
