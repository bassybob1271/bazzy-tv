"""Texts from Bazzy to people who agreed to them, through a Twilio Messaging Service. Off until TEXTS_ON.

Only numbers in text_subscribers with no stopped_at are ever texted. Each campaign row is claimed before it's sent and
never retried once Twilio may have it, so nobody gets the same text twice."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import math
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

import httpx
import structlog
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.models.models import TextCampaign, TextMessage, TextSubscriber, WaitlistEntry

log = structlog.get_logger()
API = "https://api.twilio.com/2010-04-01"
AGREED = "Text me about Bazzy"          # how the campaign wording starts; the older one-text-only wording doesn't
WELCOME = ("Bazzy: You're signed up for invites, shows and news. Message frequency varies. Msg & data rates may apply. "
           "Reply HELP for help, STOP to opt out.")
TAIL = " Reply STOP to opt out."
MAX_PARTS = 3
# 1-8pm Eastern is daytime everywhere from Hawaii to Puerto Rico (the law's limit is 8am-9pm where the person is).
OPEN_HOUR, CLOSE_HOUR = 13, 20
# +1 numbers outside the US: the registration, prices and rules here are for US numbers. Canada, the Caribbean, and
# Guam, American Samoa and the Northern Marianas (it's night there during our hours).
NOT_US = set("""204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 387 403 416 418 428 431 437 438 450 460 468 474 506 514
519 548 579 581 584 587 600 604 613 622 633 639 644 647 655 672 677 683 688 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942
242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876 670 671 684""".split())
STOP_WORDS = {"stop", "stopall", "unsubscribe", "cancel", "end", "quit", "revoke", "optout"}
START_WORDS = {"start", "unstop", "yes"}
# People also say it in their own words, and that counts too.
STOP_PHRASE = re.compile(r"\b(stop|unsubscribe|opt[ -]?out|remove me|take me off|(don'?t|do not|quit) (text|message)(ing)?)\b", re.I)
GSM = set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà")
GSM_DOUBLE = set("^{}\\[~]|€")
# One curly quote would more than double the price of a text.
PLAIN = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "...", "\u00a0": " ", "\t": " "})
LINK = re.compile(r"(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?=[/?#:\s,!.)]|$)", re.I)
_running: set[asyncio.Task] = set()


class BadText(ValueError):
    """Something to fix in the message, said in plain words."""


def ready() -> bool:
    return bool(settings.TEXTS_ON and settings.TWILIO_ACCOUNT_SID and settings.TWILIO_AUTH_TOKEN and settings.TWILIO_MESSAGING_SERVICE_SID)


def can_text(mobile: Optional[str]) -> bool:
    return bool(re.fullmatch(r"\+1[2-9]\d{9}", mobile or "")) and mobile[2:5] not in NOT_US


def now() -> datetime:
    return datetime.now(timezone.utc)


def in_hours(at: Optional[datetime] = None) -> bool:
    return OPEN_HOUR <= (at or now()).astimezone(ZoneInfo("America/New_York")).hour < CLOSE_HOUR


def parts(text: str) -> int:
    """How many parts carriers split (and bill) this into."""
    if all(c in GSM or c in GSM_DOUBLE for c in text):
        n, one, many = sum(2 if c in GSM_DOUBLE else 1 for c in text), 160, 153
    else:
        n, one, many = len(text.encode("utf-16-le")) // 2, 70, 67
    return 1 if n <= one else math.ceil(n / many)


def compose(message: str) -> str:
    """What arrives: always says it's Bazzy and how to stop."""
    m = re.sub(r" +", " ", re.sub(r"\n{3,}", "\n\n", message.translate(PLAIN))).strip()
    m = re.sub(r"^bazzy\s*:\s*", "", m, flags=re.I)
    m = re.sub(r"\s*(reply|text) stop to (opt out|stop|unsubscribe|end)\.?\s*$", "", m, flags=re.I)
    if len(m) < 5:
        raise BadText("Write a message first.")
    for host in LINK.findall(m):
        if not (host.lower() == "bazzy.tv" or host.lower().endswith(".bazzy.tv")):
            raise BadText(f"Links can only go to bazzy.tv, so take out {host}. Carriers block texts with other links and short links.")
    text = f"Bazzy: {m}{TAIL}"
    if parts(text) > MAX_PARTS:
        raise BadText("That's too long for a text. Shorten it, or take out emoji.")
    return text


async def subscribe(db: AsyncSession, mobile: str, wording: str, source: str = "") -> bool:
    """Keep this number's yes. True only the first time. A number that stopped stays stopped: a web form can't prove
    who is asking, their own START does."""
    if not can_text(mobile) or await db.get(TextSubscriber, mobile):
        return False
    db.add(TextSubscriber(mobile=mobile, wording=wording, source=re.sub(r"[^a-z0-9_-]", "", (source or "").lower())[:40] or None, agreed_at=now()))
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        return False
    return True


async def sync_from_waitlist(db: AsyncSession):
    """People who agreed on bazzy.tv/list before texts were built."""
    rows = (await db.execute(select(WaitlistEntry).where(
        WaitlistEntry.text_ok.is_(True), WaitlistEntry.text_wording.like(f"{AGREED}%"),
        WaitlistEntry.mobile.not_in(select(TextSubscriber.mobile))).order_by(WaitlistEntry.created_at))).scalars().all()
    seen = set()
    for w in rows:
        if can_text(w.mobile) and w.mobile not in seen:
            seen.add(w.mobile)
            db.add(TextSubscriber(mobile=w.mobile, wording=w.text_wording, source=w.source, agreed_at=w.created_at))
    try:
        await db.commit()
    except IntegrityError:        # someone else synced at the same moment
        await db.rollback()


async def stop(db: AsyncSession, mobile: str, source: str):
    s = await db.get(TextSubscriber, mobile)
    if not s:                     # never agreed, or only a test phone: remember the no anyway
        db.add(TextSubscriber(mobile=mobile, wording="(never agreed)", agreed_at=now(), stopped_at=now(), stop_source=source))
    elif not s.stopped_at:
        s.stopped_at, s.stop_source = now(), source


async def _post(mobile: str, body: str) -> tuple[str, Optional[str], Optional[str]]:
    """(status, twilio sid, error code). 'unknown' = Twilio may have it, so don't send again; 'halt' = stop the campaign."""
    url = f"{API}/Accounts/{settings.TWILIO_ACCOUNT_SID}/Messages.json"
    data = {"To": mobile, "MessagingServiceSid": settings.TWILIO_MESSAGING_SERVICE_SID, "Body": body, "StatusCallback": hook_url("status")}
    try:
        async with httpx.AsyncClient(timeout=20) as c:
            r = await c.post(url, data=data, auth=(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN))
    except (httpx.ConnectError, httpx.ConnectTimeout):
        return "halt", None, "no connection"
    except httpx.HTTPError:
        return "unknown", None, "timeout"
    try:
        j = r.json()
    except ValueError:
        j = {}
    if r.status_code in (200, 201) and j.get("sid"):
        return "sent", j["sid"], None
    code = str(j.get("code") or r.status_code)
    log.warning("texts.refused", code=code)        # never the number or the message
    if r.status_code in (401, 403, 404, 429) or code in ("20003", "20429", "30001", "30002"):
        return "halt", None, code                  # keys, account or speed: the next one would fail too
    return ("unknown" if r.status_code >= 500 else "failed"), None, code


async def send_one(kind: str, mobile: str, body: str) -> str:
    """A welcome or a test."""
    async with AsyncSessionLocal() as db:
        m = TextMessage(id=str(uuid.uuid4()), kind=kind, mobile=mobile, body=body, status="sending", created_at=now(), claimed_at=now())
        db.add(m)
        await db.commit()
        status, m.twilio_sid, m.error = await _post(mobile, body)
        m.status = "failed" if status == "halt" else status
        if m.error == "21610":
            await stop(db, mobile, "twilio")
        await db.commit()
        return m.status


async def welcome(mobile: str):
    """Once per number, right after they agree."""
    if not ready():
        return
    async with AsyncSessionLocal() as db:
        today = (await db.execute(select(func.count()).select_from(TextMessage).where(
            TextMessage.kind == "welcome", TextMessage.created_at > now() - timedelta(days=1)))).scalar()
        if today >= settings.TEXT_WELCOMES_A_DAY:
            log.warning("texts.welcome_limit")
            return
        r = await db.execute(update(TextSubscriber).where(TextSubscriber.mobile == mobile, TextSubscriber.welcomed_at.is_(None),
                                                         TextSubscriber.stopped_at.is_(None)).values(welcomed_at=now()))
        await db.commit()
        if not r.rowcount:
            return
    await send_one("welcome", mobile, WELCOME)


async def _pause(db: AsyncSession, cid: str, note: str):
    await db.execute(update(TextCampaign).where(TextCampaign.id == cid, TextCampaign.status == "sending").values(status="paused", note=note))
    await db.commit()


async def run_campaign(cid: str):
    """Send what's still queued. Safe to run in several API processes at once: each row is claimed first."""
    async with AsyncSessionLocal() as db:
        while True:
            db.expire_all()
            c = await db.get(TextCampaign, cid)
            if not c or c.status != "sending":
                return
            body = c.body
            if not ready():
                return await _pause(db, cid, "Texts were switched off.")
            if not in_hours():
                return await _pause(db, cid, "It's outside 1-8pm Eastern. Resume it tomorrow.")
            row = (await db.execute(select(TextMessage.id, TextMessage.mobile).where(
                TextMessage.campaign_id == cid, TextMessage.status == "queued").order_by(TextMessage.id).limit(1))).first()
            if not row:
                await db.execute(update(TextCampaign).where(TextCampaign.id == cid, TextCampaign.status == "sending").values(status="done", note=None))
                await db.commit()
                return
            mid, mobile = row
            sub = await db.get(TextSubscriber, mobile)
            go = bool(sub and not sub.stopped_at)
            claimed = await db.execute(update(TextMessage).where(TextMessage.id == mid, TextMessage.status == "queued")
                                       .values(status="sending" if go else "skipped", claimed_at=now()).execution_options(synchronize_session=False))
            await db.commit()
            if not claimed.rowcount or not go:
                continue
            status, sid, err = await _post(mobile, body)
            if status == "halt":      # not accepted: back in line
                await db.execute(update(TextMessage).where(TextMessage.id == mid).values(status="queued", error=err)
                                 .execution_options(synchronize_session=False))
                await db.commit()
                return await _pause(db, cid, f"Twilio stopped taking texts (code {err}). Resume to carry on.")
            await db.execute(update(TextMessage).where(TextMessage.id == mid).values(status=status, twilio_sid=sid, error=err)
                             .execution_options(synchronize_session=False))
            if err == "21610":
                await stop(db, mobile, "twilio")
            await db.commit()


async def _safely(cid: str):
    try:
        await run_campaign(cid)
    except Exception as e:
        log.warning("texts.campaign_error", campaign=cid, error=type(e).__name__)
        try:
            async with AsyncSessionLocal() as db:
                await _pause(db, cid, "Something went wrong. Resume to carry on.")
        except Exception:
            pass


def start_campaign(cid: str):
    t = asyncio.create_task(_safely(cid))
    _running.add(t)
    t.add_done_callback(_running.discard)


async def resume_campaigns():
    """After a restart: carry on, and never re-send a row that may already have gone out."""
    async with AsyncSessionLocal() as db:
        await db.execute(update(TextMessage).where(TextMessage.status == "sending", TextMessage.claimed_at < now() - timedelta(minutes=2))
                         .values(status="unknown").execution_options(synchronize_session=False))
        await db.commit()
        for cid in (await db.execute(select(TextCampaign.id).where(TextCampaign.status == "sending"))).scalars().all():
            start_campaign(cid)


def hook_url(name: str) -> str:
    return f"{settings.MUSIC_SITE_URL.rstrip('/')}/api/v1/texts/{name}"


def signature(url: str, form: dict[str, str]) -> str:
    msg = url + "".join(k + form[k] for k in sorted(form))
    return base64.b64encode(hmac.new(settings.TWILIO_AUTH_TOKEN.encode(), msg.encode(), hashlib.sha1).digest()).decode()


def from_twilio(name: str, form: dict[str, str], given: str) -> bool:
    return bool(settings.TWILIO_AUTH_TOKEN) and hmac.compare_digest(signature(hook_url(name), form).encode(), (given or "").encode())


def reply_means(body: str, opt_type: str = "") -> Optional[str]:
    """'stop', 'start' or None. Twilio's own reading comes first."""
    word = re.sub(r"[^a-z]", "", body.lower())
    if opt_type.upper() == "STOP" or word in STOP_WORDS:
        return "stop"
    if opt_type.upper() == "START" or word in START_WORDS:
        return "start"
    return "stop" if STOP_PHRASE.search(body.replace("’", "'")) else None
