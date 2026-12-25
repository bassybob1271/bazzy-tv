"""What a song file says about itself: title, album, track number, codes, credits and the cover inside it.

Files from a distributor or a mastering engineer often carry these; plain WAVs often carry nothing, so callers
fall back to file and folder names. Everything here is a starting point the artist checks before releasing.
"""
import json
import re
import subprocess
import unicodedata
from pathlib import Path
from typing import Optional

ISRC = re.compile(r"^[A-Z]{2}[A-Z0-9]{3}\d{7}$")
# tag names as ffprobe gives them (lower-cased) for ID3, Vorbis comments, MP4 and WAV
NAMES = {
    "title": ("title",), "artist": ("artist",), "album": ("album",),
    "album_artist": ("album_artist", "albumartist", "album artist"),
    "track": ("track", "tracknumber"), "disc": ("disc", "discnumber"),
    "date": ("originaldate", "tdor", "date", "tdrl", "year"),
    "isrc": ("isrc", "tsrc"), "upc": ("barcode", "upc", "ean/upc"), "label": ("label", "publisher", "organization", "tpub"),
    "copyright": ("copyright", "tcop"), "explicit": ("itunesadvisory", "rating_itunes"),
}
ROLES = {
    "Songwriter": ("composer", "songwriter", "writer"), "Lyricist": ("lyricist", "text"), "Arranger": ("arranger",),
    "Producer": ("producer",), "Recording engineer": ("engineer",), "Mix engineer": ("mixer", "mix engineer"),
    "Mastering engineer": ("mastering", "mastering engineer"), "Conductor": ("conductor",), "Remixer": ("remixer", "tpe4"),
}
FEAT = re.compile(r"[\(\[]?\s*\b(?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[\)\]]?", re.I)


def norm(s: Optional[str]) -> str:
    """For comparing names: 'Midnight  Parade!' and 'midnight parade' are the same."""
    s = unicodedata.normalize("NFKD", s or "").casefold()
    return " ".join(re.sub(r"[^\w\s]", " ", "".join(c for c in s if not unicodedata.combining(c))).split())


def _clean(v, cap: int = 200) -> str:
    return " ".join("".join(c if c.isprintable() else " " for c in str(v or "")).split())[:cap]


def _people(v: str) -> list[str]:
    return [p for p in (_clean(x) for x in re.split(r"[;/|,\n\x00]", str(v or ""))) if p]


def _num(v: str) -> Optional[int]:
    m = re.match(r"\s*(\d{1,3})\b", v or "")
    return int(m.group(1)) or None if m else None


def probe(path: Path) -> dict:
    """{"tags": {lower-case name: value}, "duration": seconds or None, "cover": has a picture inside}"""
    try:
        r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration:format_tags:stream=codec_type:stream_tags",
                            "-of", "json", str(path)], capture_output=True, text=True, errors="replace", timeout=30)
        d = json.loads(r.stdout or "{}")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        d = {}
    tags: dict[str, str] = {}
    streams = d.get("streams") or []
    for src in [d.get("format") or {}, *[s for s in streams if s.get("codec_type") == "audio"]]:
        for k, v in (src.get("tags") or {}).items():
            tags.setdefault(k.lower(), str(v))
    try:
        seconds = int(float((d.get("format") or {}).get("duration")))
    except (TypeError, ValueError):
        seconds = None
    return {"tags": tags, "duration": seconds, "audio": any(s.get("codec_type") == "audio" for s in streams),
            "cover": any(s.get("codec_type") == "video" for s in streams)}


def read(tags: dict[str, str]) -> dict:
    """The raw tags as the fields Bazzy keeps. Missing or malformed ones are left out."""
    raw = {f: next((tags[n] for n in names if tags.get(n, "").strip()), "") for f, names in NAMES.items()}
    out: dict = {f: _clean(raw[f], 300) for f in ("title", "artist", "album", "album_artist") if _clean(raw[f])}
    if _clean(raw["label"]):
        out["label"] = _clean(raw["label"])
    out |= {f: n for f in ("track", "disc") if (n := _num(raw[f]))}
    code = re.sub(r"[^A-Za-z0-9]", "", raw["isrc"]).upper()
    if ISRC.match(code):
        out["isrc"] = code
    upc = re.sub(r"\D", "", raw["upc"])
    if 12 <= len(upc) <= 14:
        out["upc"] = upc
    if m := re.match(r"\s*((?:19|20)\d{2})(?:-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]))?", raw["date"]):
        out["year"] = int(m.group(1))
        if m.group(2):
            out["date"] = m.group(0).strip()
    if raw["explicit"].strip() == "1":
        out["explicit"] = True
    line = _clean(raw["copyright"], 300)
    if line:
        body = re.sub(r"^\s*(?:[℗©]|\((?:p|c)\))\s*", "", line, flags=re.I).strip()
        if body:
            out["c_line" if re.match(r"\s*(?:©|\(c\))", line, re.I) else "p_line"] = body

    credits = []
    for text in (raw["artist"], raw["title"]):
        if m := FEAT.search(text):
            credits += [{"name": n, "role": "Featured artist"} for part in _people(m.group(1)) for n in re.split(r"\s+(?:&|and)\s+", part) if n]
    for role, names in ROLES.items():
        credits += [{"name": p, "role": role} for n in names for p in _people(tags.get(n, ""))]
    for p in _people(tags.get("performer", "")):        # "Ana Ruiz (trumpet)"
        m = re.match(r"^(.+?)\s*\(([^)]+)\)$", p)
        credits.append({"name": m.group(1), "role": _clean(m.group(2), 80).capitalize()} if m else {"name": p, "role": "Performer"})
    seen, unique = set(), []
    for c in credits:
        key = (norm(c["name"]), c["role"].lower())
        if key[0] and key not in seen:
            seen.add(key)
            unique.append(c)
    out["credits"] = unique[:60]
    return out


def cover_from(path: Path, dest: Path) -> bool:
    """Save the picture inside the file as a JPEG."""
    try:
        r = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(path), "-map", "0:v:0", "-frames:v", "1",
                            "-q:v", "2", str(dest)], capture_output=True, timeout=60)
        return r.returncode == 0 and dest.exists() and dest.stat().st_size > 0
    except (OSError, subprocess.TimeoutExpired):
        return False
