#!/usr/bin/env python3
"""Muse4AI web dashboard: static page + proxy to the local Muse4AI API + local Library browser.

Run behind Tailscale Serve through a private Unix socket.
usage: server.py <socket-path> <owner-login> <https-origin>
"""
import json
import http.client
import mimetypes
import os
import re
import shutil
import sys
import tempfile
import socket
import socketserver
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler
from pathlib import Path

UPSTREAM = "http://127.0.0.1:47821"
HERE = Path(__file__).resolve().parent
CONFIG = Path.home() / ".config/muse4ai-dash"
KEY = (CONFIG / "key").read_text().strip()
OWNER, ORIGIN = sys.argv[2:4]
ACCOUNT_SOCKET = Path(os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")) / "muse4ai-dashboard/accounts.sock"


class AccountConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(str(ACCOUNT_SOCKET))


ID = r"[A-Za-z0-9_-]+"
ROUTES = {
    "GET": ["status", "jobs", f"jobs/{ID}", f"assets/{ID}/content", f"conversations/{ID}", f"extend-chains/{ID}"],
    "POST": ["jobs", "references", f"jobs/{ID}/cancel", f"assets/{ID}/extend", f"extend-chains/{ID}/cancel"],
    "DELETE": [f"assets/{ID}"],
}
STAFF = {
    "GET": ["accounts", "employees", f"employees/{ID}(?:/(?:files(?:/[^?#]+)?|snapshots|swaps|export))?", f"tasks(?:/{ID})?"],
    "POST": ["employees", "employees/import", f"employees/{ID}/(?:sync|account|export-link|snapshots/{ID}/restore|swaps/{ID}/(?:retry|undo))", f"tasks(?:/{ID}/(?:messages|cancel|rerun))?"],
    "PATCH": [f"employees/{ID}"],
    "DELETE": [f"employees/{ID}(?:/account)?"],
}
MEDIA = {"image/jpeg", "image/png", "image/webp", "video/mp4"}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
LIBRARY = (Path.home() / "Pictures/Muse4AI").resolve()
SMB_DIR = Path("/mnt/smb/tmp/Muse4AI")
LIBRARY_ROOTS = {"local": LIBRARY, "smb": SMB_DIR}
MAX_BODY = 100 * 1024 * 1024  # employee ZIP import is ≤ 80 MB, references ≤ 20 MB
FWD_REQ = ("content-type", "range", "idempotency-key", "x-file-name", "accept-language")
FWD_RES = ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Content-Disposition",
           "ETag", "Retry-After", "Idempotent-Replayed")
SMB_RE = re.compile(r"^/api/smb/([A-Za-z0-9_-]+)$")
SAFE_NAME = re.compile(r"[^\w.\- ]")


class Limited:
    """File-like view of exactly n bytes of the request socket (urllib reads until EOF)."""

    def __init__(self, f, n):
        self.f, self.left = f, n

    def read(self, size=-1):
        if self.left <= 0:
            return b""
        size = self.left if size < 0 else min(size, self.left)
        chunk = self.f.read(size)
        self.left -= len(chunk)
        return chunk


def upstream(method, path, body=None, headers=None, timeout=120, key=KEY):
    h = {"Authorization": f"Bearer {key}"} if key else {}
    h.update(headers or {})
    req = urllib.request.Request(UPSTREAM + path, data=body, method=method, headers=h)
    try:
        return OPENER.open(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        return e


def library_path(rel):
    location, _, name = rel.partition("/")
    root = LIBRARY_ROOTS.get(location)
    if root is None or not name or (location == "smb" and not smb_mounted()):
        raise FileNotFoundError(rel)
    p = (root / name).resolve()
    if not p.is_relative_to(root) or not p.is_file() or any(part.startswith(".") for part in p.relative_to(root).parts):
        raise FileNotFoundError(rel)
    return p


def smb_mounted():
    with open("/proc/self/mountinfo") as mounts:
        return any(
            fields[4] in (str(SMB_DIR), "/mnt/smb") and fields[fields.index("-") + 1] in ("cifs", "smb3")
            for fields in map(str.split, mounts)
        )


class Handler(BaseHTTPRequestHandler):
    server_version = "muse4ai-dash"
    timeout = 30

    def log_message(self, fmt, *args):  # path only: no prompts or signed query strings in logs
        sys.stderr.write("%s %s %s\n" % (self.command, self.path.split("?")[0], args[1] if len(args) > 1 else ""))

    def _send(self, code, body, ctype="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _length(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n < 0 or self.headers.get("Transfer-Encoding"):
            raise ValueError("invalid request framing")
        if n > MAX_BODY:
            raise ValueError("upload too large")
        return n

    def _json_body(self):
        n = self._length()
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    # ---------- routing ----------
    def _route(self):
        if self.headers.get("Tailscale-User-Login") != OWNER:
            return self._send(403, {"error": "Dashboard owner only"})
        if self.command not in ("GET", "HEAD") and self.headers.get("Origin") != ORIGIN:
            return self._send(403, {"error": "Same-origin request required"})
        url = urllib.parse.urlsplit(self.path)
        path, query = url.path, urllib.parse.parse_qs(url.query)
        if not url.netloc and not url.scheme and not url.query and (
            (path == "/api/accounts" and self.command in ("GET", "POST"))
            or (self.command == "GET" and re.fullmatch(r"/api/login/[\w-]{1,100}/[a-f0-9]{32}", path))
        ):
            return self._accounts(path[4:])
        if self.command == "GET" and path == "/accounts.js":
            return self._send(200, (HERE / "accounts.js").read_bytes(), "text/javascript; charset=utf-8")
        if self.command == "GET" and path in ("/", "/index.html"):
            return self._send(200, (HERE / "index.html").read_bytes(), "text/html; charset=utf-8")
        if self.command == "GET" and path == "/brand.png":
            return self._send(200, (HERE.parent / "desktop/src/renderer/assets/logo.png").read_bytes(), "image/png")
        if path.startswith("/v1/") and not url.netloc and not url.scheme:
            route = path[4:]
            if any(re.fullmatch(rule, route) for rule in ROUTES.get(self.command, ())):
                return self._proxy(url, KEY)
            if any(re.fullmatch(rule, route) for rule in STAFF.get(self.command, ())):
                decoded = urllib.parse.unquote(route)
                if any(part in (".", "..") for part in decoded.split("/")) or re.search(r"[\\%\x00-\x1f]", decoded):
                    return self._send(400, {"error": "Invalid path"})
                key = CONFIG / "key.staff"
                if not key.is_file():
                    return self._send(503, {"error": "Employee administration key is not configured"})
                return self._proxy(url, key.read_text().strip())
        if path == "/api/library" and self.command == "GET":
            return self._library_list()
        if path == "/api/library/file" and self.command in ("GET", "HEAD"):
            return self._library_file(query.get("p", [""])[0])
        if path == "/api/library/smb" and self.command == "POST":
            src = library_path(self._json_body()["path"])
            with src.open("rb") as source:
                return self._copy_to_smb(src.name, lambda f: shutil.copyfileobj(source, f, 1 << 20), src.stat().st_size)
        m = SMB_RE.match(path)
        if m and self.command == "POST":
            return self._asset_to_smb(m.group(1))
        self._send(404, {"error": "not found"})

    def _accounts(self, path):
        n = self._length()
        if n > 8192:
            return self._send(413, {"error": "Account request too large"})
        conn = AccountConnection("localhost", timeout=40)
        try:
            conn.request(self.command, path, self.rfile.read(n) if n else None,
                         {"Content-Type": "application/json"})
            with conn.getresponse() as response:
                self._send(response.status, response.read())
        except (FileNotFoundError, ConnectionRefusedError):
            self._send(503, {"error": "Muse4AI account controls are offline"})
        finally:
            conn.close()

    def _proxy(self, url, key):
        n = self._length()
        body = Limited(self.rfile, n) if n else None
        hdr = {k: v for k, v in self.headers.items() if k.lower() in FWD_REQ}
        if n:
            hdr["Content-Length"] = str(n)
        if re.fullmatch(rf"/v1/assets/{ID}/content", url.path) and "sig" in urllib.parse.parse_qs(url.query):
            key = None  # Muse4AI checks the signed task attachment instead of the media key.
        with upstream(self.command, urllib.parse.urlunsplit(url), body, hdr, key=key) as response:
            self.send_response(response.status)
            mime = response.headers.get_content_type()
            download = response.status < 300 and mime not in MEDIA and ("/content" in url.path or url.path.endswith("/export"))
            profile = response.status < 300 and "/files/" in url.path and self.command == "GET"
            for field in FWD_RES:
                if response.headers.get(field) and not ((download or profile) and field == "Content-Type"):
                    self.send_header(field, response.headers[field])
            if download:
                self.send_header("Content-Type", "application/octet-stream")
                if not response.headers.get("Content-Disposition"):
                    self.send_header("Content-Disposition", "attachment")
            elif profile:
                self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "sandbox; default-src 'none'")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            shutil.copyfileobj(response, self.wfile, 256 * 1024)

    # ---------- library (files on this PC, includes Studio/Batches output) ----------
    def _library_list(self):
        items = []
        for location, root in LIBRARY_ROOTS.items():
            if location == "smb" and not smb_mounted():
                continue
            for p in root.rglob("*"):
                if not p.is_file() or not p.resolve().is_relative_to(root):
                    continue
                rel = p.relative_to(root)
                if any(part.startswith(".") for part in rel.parts):
                    continue
                st = p.stat()
                items.append({"path": f"{location}/{rel}", "name": p.name, "folder": f"{location}/{rel.parent}",
                              "location": location, "bytes": st.st_size, "mtime": st.st_mtime,
                              "mime": mimetypes.guess_type(p.name)[0] or "application/octet-stream"})
        items.sort(key=lambda i: i["mtime"], reverse=True)
        self._send(200, {"files": items})

    def _library_file(self, rel):
        p = library_path(rel)
        size = p.stat().st_size
        start, end, code = 0, size - 1, 200
        m = re.match(r"bytes=(\d*)-(\d*)$", self.headers.get("Range", ""))
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start, end = int(m.group(1)), int(m.group(2) or size - 1)
            else:
                start = max(0, size - int(m.group(2)))
            end = min(end, size - 1)
            if start > end:
                return self._send(416, b"", extra={"Content-Range": f"bytes */{size}"})
            code = 206
        self.send_response(code)
        mime = mimetypes.guess_type(p.name)[0]
        self.send_header("Content-Type", mime if mime in MEDIA else "application/octet-stream")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if mime not in MEDIA or "dl" in urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query):
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(p.name))
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(p, "rb") as f:
            f.seek(start)
            left = end - start + 1
            try:
                while left > 0:
                    chunk = f.read(min(1 << 20, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True

    # ---------- save to SMB share ----------
    def _asset_to_smb(self, asset_id):
        name = self._json_body().get("filename")
        with upstream("GET", f"/v1/assets/{asset_id}/content") as response:
            if response.status != 200:
                return self._send(response.status, {"error": "Output unavailable"})
            ext = mimetypes.guess_extension(response.headers.get_content_type()) or ".bin"
            return self._copy_to_smb(name or asset_id + ext, lambda f: shutil.copyfileobj(response, f, 1 << 20), response.length)

    def _copy_to_smb(self, name, write, expected):
        if not smb_mounted():
            return self._send(503, {"error": "SMB share not mounted"})
        name = SAFE_NAME.sub("_", os.path.basename(name)).strip(". ") or "file"
        SMB_DIR.mkdir(parents=True, exist_ok=True)
        dest = SMB_DIR / name
        with tempfile.NamedTemporaryFile(dir=SMB_DIR, prefix=".muse-", delete=False) as file:
            tmp = Path(file.name)
            try:
                write(file)
                size = file.tell()
                if expected is not None and size != expected:
                    raise OSError("Incomplete copy")
                file.close()
                os.link(tmp, dest)
            finally:
                tmp.unlink()
        self._send(200, {"path": str(dest), "bytes": size})

    def _safe(self):
        try:
            self._route()
        except (BrokenPipeError, ConnectionResetError):
            return
        except FileExistsError:
            self._send(409, {"error": "A file with this name already exists on SMB"})
        except FileNotFoundError:
            self._send(404, {"error": "file not found"})
        except (ValueError, TypeError, KeyError):
            self._send(400, {"error": "Invalid request"})
        except OSError:
            self._send(502, {"error": "Muse4AI or storage is unavailable"})

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = _safe


if __name__ == "__main__":
    class Server(socketserver.ThreadingUnixStreamServer):
        daemon_threads = True

    ingress = Path(sys.argv[1])
    ingress.unlink(missing_ok=True)
    os.umask(0o077)
    with Server(str(ingress), Handler) as server:
        server.serve_forever()
