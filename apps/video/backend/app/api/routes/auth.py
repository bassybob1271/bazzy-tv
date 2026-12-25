"""Bazzy Video — Auth routes"""
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import func, select
from pydantic import BaseModel, EmailStr
from app.db.database import get_db
from app.models.models import User, UserRole, FilmmakerProfile
from app.core.regions import open_here
from app.core.security import hash_password, verify_password, create_access_token, get_current_user
from app.core.config import settings
from app.services import mailer
from datetime import datetime, timedelta, timezone
from jose import JWTError, jwt
import hashlib
import html
import time
import uuid

VERIFY_TYP = "verify_email"


def verify_link(user: User) -> str:
    token = create_access_token({"sub": user.id, "email": user.email.lower(), "typ": VERIFY_TYP},
                                timedelta(hours=settings.EMAIL_VERIFY_TTL_HOURS))
    return f"{settings.PUBLIC_URL.rstrip('/')}/auth/verify?token={token}"


async def send_verification(user: User):
    url = verify_link(user)
    await mailer.send(
        user.email, "Confirm your email for Bazzy TV",
        f"Confirm your email to finish setting up Bazzy TV: {url}\n\nOne account for films, Bazzy Live and BazzyBox.",
        mailer.button_html("Confirm your email", "One tap and your Bazzy account is ready: films, Bazzy Live concerts and BazzyBox storage, one wallet. If anyone has paid you through a split, it lands as soon as you confirm.", "Confirm email", html.escape(url)),
    )

router = APIRouter(prefix="/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str
    display_name: str
    is_filmmaker: bool = False
    bio: str | None = None
    mobile: str | None = None    # optional, private. Sent (even empty) by sites that ask for it
    site: str | None = None      # "music" when signing up on Bazzy Music
    invite: str | None = None    # from a waitlist invite email


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: str
    role: str


@router.post("/register", response_model=TokenResponse, status_code=201, dependencies=[Depends(open_here)])
async def register(req: RegisterRequest, db: AsyncSession = Depends(get_db)):
    req.email = req.email.strip().lower()
    existing = await db.execute(select(User).where(func.lower(User.email) == req.email))
    if existing.scalar_one_or_none():
        raise HTTPException(400, "That email already has a Bazzy account. Sign in, or use Forgot password? to get back in.")
    from app.services.contact import clean_mobile, waitlist_invite
    mobile = clean_mobile(req.mobile)
    entry = await waitlist_invite(db, req.invite, req.email)
    from app.services.labels import label_invited
    if settings.MUSIC_WAITLIST_ONLY and req.site == "music" and not entry and not await label_invited(db, req.email):
        raise HTTPException(403, "Bazzy Music isn't open yet. Join the waitlist and we'll send you an invite.")

    user = User(
        id=str(uuid.uuid4()),
        email=req.email,
        hashed_password=hash_password(req.password),
        display_name=req.display_name,
        role=UserRole.FILMMAKER if req.is_filmmaker else UserRole.VIEWER,
        credit_balance=0,
        mobile=mobile,
        mobile_asked_at=datetime.now(timezone.utc) if req.mobile is not None else None,
        is_verified=bool(entry),   # the invite link only ever went to this inbox
    )
    db.add(user)
    if entry:
        await db.flush()
        entry.user_id = user.id

    if req.is_filmmaker:
        fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=user.id, bio=req.bio)
        db.add(fm)

    await db.commit()
    if entry:
        from app.services.contact import send_welcome
        await send_welcome(user)
    else:
        await send_verification(user)
    token = create_access_token({"sub": user.id, "role": user.role})
    return TokenResponse(access_token=token, user_id=user.id, role=user.role)


class VerifyRequest(BaseModel):
    token: str


@router.post("/verify-email")
async def verify_email(req: VerifyRequest, db: AsyncSession = Depends(get_db)):
    """The link from the confirmation email. Confirms the address and pays out anything held for it."""
    try:
        claims = jwt.decode(req.token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except JWTError:
        raise HTTPException(400, "This link is invalid or has expired. Ask for a new one.")
    if claims.get("typ") != VERIFY_TYP:
        raise HTTPException(400, "This link is invalid or has expired. Ask for a new one.")
    user = await db.get(User, claims.get("sub"))
    if not user or user.email.lower() != claims.get("email"):
        raise HTTPException(400, "This link is for an email address that's no longer on the account.")
    first = not user.is_verified
    user.is_verified = True
    await db.commit()
    if first:
        from app.services.contact import send_welcome
        await send_welcome(user)
    from app.services.splits import claim_held
    from app.services.music_links import link_member_credits
    claimed = await claim_held(db, user)
    linked = await link_member_credits(db, user)
    return {"verified": True, "claimed_credits": claimed, "linked_credits": linked}


@router.post("/verify-email/resend", status_code=202)
async def resend_verification(user: User = Depends(get_current_user)):
    if not user.is_verified:
        await send_verification(user)
    return {"sent": not user.is_verified}


class MobileIn(BaseModel):
    mobile: str = ""     # empty: skip, or take the number off


@router.get("/me/mobile")
async def my_mobile(user: User = Depends(get_current_user)):
    """ask: show the one-time mobile screen (only until they answer or skip it once)."""
    return {"mobile": user.mobile, "ask": not user.mobile and user.mobile_asked_at is None,
            "email": user.email, "email_confirmed": bool(user.is_verified)}


@router.put("/me/mobile")
async def set_mobile(req: MobileIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Save, change or remove my mobile. A yes to texts was for the old number, so changing it ends those."""
    from app.services.contact import change_mobile, clean_mobile
    ended = await change_mobile(db, user, clean_mobile(req.mobile))
    await db.commit()
    return await my_mobile(user) | {"texts_ended": ended}


@router.post("/token", response_model=TokenResponse)
async def login(form: OAuth2PasswordRequestForm = Depends(), db: AsyncSession = Depends(get_db)):
    # Capitals and stray spaces don't matter (phones capitalise the first letter)
    email = form.username.strip().lower()
    result = await db.execute(select(User).where(func.lower(User.email) == email, User.is_active == True))
    user = result.scalar_one_or_none()
    if not user or not verify_password(form.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="That email and password don't match. Check for typos, or tap Forgot password? and we'll email you a link to get in.")

    token = create_access_token({"sub": user.id, "role": user.role})
    return TokenResponse(access_token=token, user_id=user.id, role=user.role)


# ── Forgot password ─────────────────────────────────────────────────────────
RESET_TYP = "password_reset"
RESET_TTL = timedelta(hours=1)
_last_reset_mail: dict[str, float] = {}


def _pw_mark(user: User) -> str:
    """Changes whenever the password does, so a reset link works once and dies with the old password."""
    return hashlib.sha256((user.hashed_password or "").encode()).hexdigest()[:16]


class ForgotRequest(BaseModel):
    email: EmailStr


class ResetRequest(BaseModel):
    token: str
    password: str


@router.post("/password/forgot", status_code=202)
async def forgot_password(req: ForgotRequest, db: AsyncSession = Depends(get_db)):
    """Emails a reset link valid for an hour. Always answers the same way, so it can't be used
    to find out who has an account."""
    email = req.email.lower()
    now = time.time()
    if now - _last_reset_mail.get(email, 0) >= 60:  # one email a minute per address
        _last_reset_mail[email] = now
        if len(_last_reset_mail) > 10_000:
            _last_reset_mail.clear()
        user = (await db.execute(select(User).where(User.email.ilike(email), User.is_active == True))).scalar_one_or_none()
        if user:
            token = create_access_token({"sub": user.id, "typ": RESET_TYP, "pw": _pw_mark(user)}, RESET_TTL)
            url = f"{settings.PUBLIC_URL.rstrip('/')}/auth/reset?token={token}"
            await mailer.send(
                user.email, "Reset your Bazzy TV password",
                f"Someone asked to reset the password for your Bazzy TV account. Set a new one here (the link works for an hour): {url}\n\n"
                "If that wasn't you, ignore this email: your password stays the same.",
                mailer.button_html(
                    "Reset your password",
                    "Someone asked to reset the password for your Bazzy account (films, Bazzy Live and BazzyBox). The link works for an hour. If that wasn't you, ignore this email: nothing changes.",
                    "Set a new password", html.escape(url)),
            )
    return {"sent": True}


@router.post("/password/reset", response_model=TokenResponse)
async def reset_password(req: ResetRequest, db: AsyncSession = Depends(get_db)):
    """The link from the reset email. Sets the new password and signs the member in."""
    bad = HTTPException(400, "This reset link is invalid, already used or expired. Ask for a new one.")
    try:
        claims = jwt.decode(req.token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except JWTError:
        raise bad
    if claims.get("typ") != RESET_TYP:
        raise bad
    user = await db.get(User, claims.get("sub"))
    if not user or not user.is_active or claims.get("pw") != _pw_mark(user):
        raise bad
    if len(req.password) < 10:
        raise HTTPException(400, "Use at least 10 characters. A few words work well.")
    user.hashed_password = hash_password(req.password)
    user.is_verified = True  # they just proved they read this inbox
    await db.commit()
    token = create_access_token({"sub": user.id, "role": user.role})
    return TokenResponse(access_token=token, user_id=user.id, role=user.role)
