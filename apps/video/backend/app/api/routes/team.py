"""bazzy.tv/team — the Bazzy team's back office (staff only).

First page: the studio network map (fixed IPs, MACs, which machine does what). The map itself never
lives in this public repository: it is saved on the server under UPLOAD_DIR/team/ and only Bazzy staff
(the admin role, or a confirmed email in BAZZY_STAFF_EMAILS) can read or change it.

  GET /team/network      the map (404 until someone saves one)
  PUT /team/network      save the map
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator

from app.api.routes.music import is_staff
from app.core.config import settings
from app.core.security import get_current_user
from app.models.models import User

router = APIRouter(prefix="/team", tags=["team"])
_NO_STORE = {"Cache-Control": "private, no-store", "X-Robots-Tag": "noindex"}
_IP = re.compile(r"^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$")
_MAC = re.compile(r"^[0-9A-Fa-f]{2}([-:][0-9A-Fa-f]{2}){5}$")


def team_user(user: User = Depends(get_current_user)) -> User:
    if not is_staff(user):
        raise HTTPException(403, "This account isn't on the Bazzy team")
    return user


class Device(BaseModel):
    ip: str
    name: str = Field(default="", max_length=80)
    role: str = Field(min_length=1, max_length=80)
    note: str = Field(default="", max_length=200)
    mac: str = ""
    floor: Optional[str] = Field(default=None, pattern=r"^(roof|down)$")

    @field_validator("ip")
    @classmethod
    def _ip(cls, v: str) -> str:
        m = _IP.match(v.strip())
        if not m or any(int(p) > 255 for p in m.groups()):
            raise ValueError("not an IPv4 address")
        return v.strip()

    @field_validator("mac")
    @classmethod
    def _mac(cls, v: str) -> str:
        v = v.strip()
        if v and not _MAC.match(v):
            raise ValueError("not a MAC address")
        return v.upper().replace(":", "-")


class NetworkMap(BaseModel):
    router: str = Field(default="192.168.0.1", max_length=40)
    devices: list[Device] = Field(max_length=100)
    updated: Optional[int] = None
    updated_by: Optional[str] = None


def _file() -> Path:
    return Path(settings.UPLOAD_DIR) / "team" / "network.json"


@router.get("/network")
async def get_network(user: User = Depends(team_user)):
    f = _file()
    if not f.is_file():
        raise HTTPException(404, "No network map saved yet")
    return Response(f.read_bytes(), media_type="application/json", headers=_NO_STORE)


@router.put("/network")
async def put_network(body: NetworkMap, user: User = Depends(team_user)):
    seen: set[str] = set()
    for d in body.devices:
        if d.ip in seen:
            raise HTTPException(422, f"{d.ip} is listed twice")
        seen.add(d.ip)
    body.devices.sort(key=lambda d: tuple(int(p) for p in d.ip.split(".")))
    body.updated, body.updated_by = int(time.time()), user.email
    f = _file()
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(body.model_dump(), indent=1))
    tmp.replace(f)
    return Response(f.read_bytes(), media_type="application/json", headers=_NO_STORE)
