"""bazzy.tv/vault — private investor materials.

The files themselves never live in this (public) repository: they sit on the server in VAULT_DIR
(on the Mac mini, ~/Bazzy TV/vault, mounted read-only at /vault). Only signed-in accounts whose email
is in VAULT_EMAILS can list or open them.
"""
import mimetypes
import re
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from app.core.config import settings
from app.core.security import get_current_user
from app.models.models import User

router = APIRouter(prefix="/vault", tags=["vault"])
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,120}$")


def _allowed() -> set[str]:
    return {e.strip().lower() for e in settings.VAULT_EMAILS.split(",") if e.strip()}


def vault_user(user: User = Depends(get_current_user)) -> User:
    if (user.email or "").lower() not in _allowed():
        raise HTTPException(403, "This account can't open the vault")
    return user


def _dir() -> Path:
    return Path(settings.VAULT_DIR)


@router.get("/files")
async def list_files(user: User = Depends(vault_user)):
    d = _dir()
    if not d.is_dir():
        return []
    return [{"name": f.name, "size": f.stat().st_size, "modified": int(f.stat().st_mtime)}
            for f in sorted(d.iterdir()) if f.is_file() and _NAME.match(f.name)]


@router.get("/files/{name}")
async def get_file(name: str, user: User = Depends(vault_user)):
    if not _NAME.match(name) or ".." in name:
        raise HTTPException(404, "Not found")
    f = _dir() / name
    if not f.is_file():
        raise HTTPException(404, "Not found")
    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    return FileResponse(f, media_type=mime, headers={"Cache-Control": "private, no-store", "X-Robots-Tag": "noindex"},
                        filename=name if not name.endswith(".json") else None)
