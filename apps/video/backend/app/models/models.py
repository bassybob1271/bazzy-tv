"""Bazzy Video — SQLAlchemy ORM Models"""
from sqlalchemy import (
    Column, String, Integer, BigInteger, Float, Boolean,
    DateTime, ForeignKey, Text, Enum, JSON, Index, UniqueConstraint
)
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from app.db.database import Base
from app.services.money import Credits
import enum
import uuid


def gen_uuid():
    return str(uuid.uuid4())


# ── Enums ─────────────────────────────────────────────────────────────────────

class UserRole(str, enum.Enum):
    VIEWER   = "viewer"
    FILMMAKER = "filmmaker"
    ADMIN    = "admin"


class ContentCategory(str, enum.Enum):
    DOCUMENTARY  = "documentary"
    ROMANCE      = "romance"
    CRIME        = "crime"
    HORROR       = "horror"
    NEW_RELEASES = "new_releases"
    COMEDY       = "comedy"
    VINTAGE_TV   = "vintage_tv"
    CLASSICS     = "classics"     # public-domain features by famous directors
    ANIME        = "anime"
    # Bazzy Live shows
    CONCERTS       = "concerts"
    ALBUM_RELEASES = "album_releases"
    LISTENING      = "listening"
    SCREENINGS     = "screenings"
    SOUND_BATHS    = "sound_baths"


# Categories that belong on Bazzy Live, not in the film catalog.
LIVE_CATEGORIES = ("CONCERTS", "ALBUM_RELEASES", "LISTENING", "SCREENINGS", "SOUND_BATHS")


class LiveState(str, enum.Enum):
    """Where a Bazzy Live show is in its life. Films have no live_state. Separate from ContentStatus,
    which is moderation (a show is listed once an admin sets it LIVE)."""
    SCHEDULED = "scheduled"   # upcoming: poster on the home slider, tickets on sale
    ON_AIR    = "on_air"      # the ATEM is publishing right now
    ENDED     = "ended"       # finished: shows under Previous Livestreams


class ContentStatus(str, enum.Enum):
    PENDING    = "pending"
    PROCESSING = "processing"
    REVIEW     = "review"
    LIVE       = "live"
    REJECTED   = "rejected"
    TAKEDOWN   = "takedown"


class TransactionType(str, enum.Enum):
    CREDIT_PURCHASE  = "credit_purchase"
    STREAM_DEBIT     = "stream_debit"
    RENT_DEBIT       = "rent_debit"
    BUY_DEBIT        = "buy_debit"
    FILMMAKER_CREDIT = "filmmaker_credit"
    PAYOUT           = "payout"
    PROMO_GRANT      = "promo_grant"
    REFUND           = "refund"
    APP_DEBIT        = "app_debit"    # BazzyBox storage, Bazzy Live tickets: charged from the shared wallet
    APP_CREDIT       = "app_credit"   # refunds and top-ups made inside those apps


class AccessType(str, enum.Enum):
    SUBSCRIPTION = "subscription"
    RENT         = "rent"
    BUY          = "buy"
    FREE         = "free"


# ── Users ─────────────────────────────────────────────────────────────────────

class OAuthIdentity(Base):
    """A Google or Apple account linked to a Bazzy user (one user can have several)."""
    __tablename__ = "oauth_identities"
    __table_args__ = (Index("ix_oauth_identity_provider_subject", "provider", "subject", unique=True),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    user_id    = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    provider   = Column(String(20), nullable=False)    # google | apple
    subject    = Column(String(255), nullable=False)   # the provider's stable user id ("sub")
    email      = Column(String(255))
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class OAuthGrant(Base):
    """One-time authorization code issued to an app using "Sign in with Bazzy TV"."""
    __tablename__ = "oauth_grants"

    code_hash      = Column(String(64), primary_key=True)   # sha256 of the code; the code itself is never stored
    client_id      = Column(String(100), nullable=False)
    user_id        = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    redirect_uri   = Column(String(500), nullable=False)
    code_challenge = Column(String(128), nullable=False)
    scope          = Column(String(200), nullable=False, default="openid profile email")
    expires_at     = Column(BigInteger, nullable=False)      # unix seconds
    used           = Column(Boolean, default=False, nullable=False)


class User(Base):
    __tablename__ = "users"

    id              = Column(String(36), primary_key=True, default=gen_uuid)
    email           = Column(String(255), unique=True, nullable=False, index=True)
    hashed_password = Column(String(255), nullable=False)
    display_name    = Column(String(100))
    avatar_url      = Column(String(500))
    role            = Column(Enum(UserRole), default=UserRole.VIEWER, nullable=False)
    is_active       = Column(Boolean, default=True)
    is_verified     = Column(Boolean, default=False)
    stripe_customer_id = Column(String(100), unique=True)
    # How people reach them from a credit on a song: "message" (Bazzy relays it; their email stays private),
    # "email" (show their email), or "none".
    contact_pref    = Column(String(16), default="message", nullable=False, server_default="message")
    contact_daily_limit = Column(Integer, default=10, nullable=False, server_default="10")  # new messages a day
    # Hellos and "should I tour your city?" messages from artists they listen to, in their Bazzy inbox
    artist_messages = Column(Boolean, default=True, nullable=False, server_default="true")
    # Optional mobile (+15551234567). Private: an artist sees it only if the member ticks texts for that artist.
    mobile           = Column(String(20))
    mobile_confirmed = Column(Boolean, default=False, nullable=False, server_default="false")   # by a texted code, once texts are on
    mobile_asked_at  = Column(DateTime(timezone=True))                 # asked once after a Google/Apple sign-up, never again

    # Credit wallet
    credit_balance    = Column(Credits, default=0, nullable=False)   # to the millicredit (0.001)
    lifetime_credits  = Column(Credits, default=0)

    # Co-op governance
    fan_units         = Column(Integer, default=0)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    # Relationships
    filmmaker_profile = relationship("FilmmakerProfile", back_populates="user", uselist=False, lazy="selectin")
    transactions      = relationship("CreditTransaction", back_populates="user")
    watchlist         = relationship("Watchlist", back_populates="user")
    viewing_history   = relationship("ViewingHistory", back_populates="user")
    access_grants     = relationship("ContentAccess", back_populates="user")

    __table_args__ = (Index("ix_users_email_active", "email", "is_active"),)


class FilmmakerProfile(Base):
    __tablename__ = "filmmaker_profiles"

    id              = Column(String(36), primary_key=True, default=gen_uuid)
    user_id         = Column(String(36), ForeignKey("users.id"), unique=True)
    bio             = Column(Text)
    website         = Column(String(500))
    instagram       = Column(String(100))
    awards          = Column(JSON, default=list)
    verified_badge  = Column(Boolean, default=False)

    # Payout
    stripe_connect_id     = Column(String(100), unique=True)
    stripe_kyc_verified   = Column(Boolean, default=False)
    payout_threshold_usd  = Column(Float, default=25.0)
    total_earned_credits  = Column(Credits, default=0)
    total_paid_out_usd    = Column(Float, default=0.0)

    created_at = Column(DateTime(timezone=True), server_default=func.now())

    user     = relationship("User", back_populates="filmmaker_profile")
    titles   = relationship("Title", back_populates="filmmaker")


# ── Content ───────────────────────────────────────────────────────────────────

class Title(Base):
    __tablename__ = "titles"

    id              = Column(String(36), primary_key=True, default=gen_uuid)
    filmmaker_id    = Column(String(36), ForeignKey("filmmaker_profiles.id"), index=True)
    title           = Column(String(300), nullable=False)
    slug            = Column(String(300), unique=True, index=True)
    synopsis        = Column(Text)
    category        = Column(Enum(ContentCategory), nullable=False, index=True)
    tags            = Column(JSON, default=list)
    year            = Column(Integer)
    runtime_minutes = Column(Integer)
    language        = Column(String(10), default="en")
    country         = Column(String(10))
    rating          = Column(String(10))          # G / PG / 17+ / 21+
    festival_laurels= Column(JSON, default=list)

    # Pricing (credits)
    rent_credits     = Column(Integer, default=200)
    buy_credits      = Column(Integer, default=800)
    is_free          = Column(Boolean, default=False)
    is_svod_included = Column(Boolean, default=True)

    # Media
    poster_url       = Column(String(500))
    trailer_url      = Column(String(500))
    cf_stream_uid    = Column(String(100))        # Cloudflare Stream UID
    hls_manifest_url = Column(String(500))

    # DRM / rights
    drm_enabled      = Column(Boolean, default=True)
    geo_restrictions = Column(JSON, default=list)  # ["CN", "RU"] — blocked territories

    # Status
    status           = Column(Enum(ContentStatus), default=ContentStatus.PENDING, index=True)
    published_at     = Column(DateTime(timezone=True))

    # Algo signals (updated by worker)
    view_count       = Column(BigInteger, default=0)
    completion_rate  = Column(Float, default=0.0)   # 0.0 – 1.0
    fan_vote_score   = Column(Float, default=0.0)
    revenue_velocity = Column(Float, default=0.0)   # credits in last 7 days
    editorial_score  = Column(Float, default=0.0)   # manual editor weight

    created_at  = Column(DateTime(timezone=True), server_default=func.now())
    updated_at  = Column(DateTime(timezone=True), onupdate=func.now())

    # Bazzy Live: a title with a live_state is a show (concert, listening party…), not a film.
    performer_name = Column(String(300))                 # who's on the bill
    venue          = Column(String(300))
    starts_at      = Column(DateTime(timezone=True), index=True)
    ended_at       = Column(DateTime(timezone=True))
    # Replay built from the recording when the show ends: waiting|building|ready|failed|none
    replay_state   = Column(String(16))
    live_state     = Column(Enum(LiveState), nullable=True, index=True)
    playback_id    = Column(String(32), unique=True, index=True)  # public: /hls/live/<playback_id>/
    stream_key     = Column(String(64))                  # secret: only the artist's ATEM knows it
    on_slider      = Column(Boolean, nullable=False, default=False, server_default="false")  # promoted on Live's home slider
    # Pre-roll / post-roll on Bazzy Live's player: colour bars with a message (and, before the show, a countdown
    # to starts_at). The engineer runs the pre-roll from the switcher; the post-roll shows once the show ends.
    preroll_on       = Column(Boolean, nullable=False, default=False, server_default="false")
    preroll_message  = Column(String(120))
    postroll_message = Column(String(120))

    # A show cut up by song. The show is one title (its card, price and ticket; no video of its own) and each
    # song is a title inside it. Songs never appear in listings by themselves: always filter with standalone().
    track_count   = Column(Integer)                      # on the show: how many songs it holds
    collection_id = Column(String(36), index=True)       # on a song: the show it belongs to
    track_no      = Column(Integer)                      # on a song: its place in the set, from 1
    # Where BazzyBox's copy comes from, until it's here. Lets a copy cut off by a restart carry on. Never sent out.
    import_source = Column(String(1000))
    import_state  = Column(String(16))                   # copying | converting | stopped (services/box_import.py)

    @classmethod
    def standalone(cls):
        """Everything with a card of its own: films, episodes, shows. Not the songs inside a show."""
        return cls.collection_id.is_(None)

    @property
    def is_show(self) -> bool:
        return self.live_state is not None

    @property
    def preview_hls_url(self):
        """Public, silent 4:3 preview of a show that's on air (made by MediaMTX)."""
        from app.core.config import settings
        if self.live_state == LiveState.ON_AIR and self.playback_id:
            from app.services import live_cdn
            if live_cdn.enabled():
                return live_cdn.preview_url(self.playback_id)
            return f"{settings.LIVE_HLS_BASE}/live/{self.playback_id}_preview/index.m3u8"
        return None

    @property
    def price_now(self) -> int:
        """What 30 days of watching costs today. A paid streamed show costs the replay price once it has ended,
        whatever its ticket was. Films, and shows published from BazzyBox, always cost what was set."""
        from app.core.config import settings
        if self.live_state == LiveState.ENDED and not self.is_free:
            return settings.CREDITS_REPLAY
        return self.rent_credits or 0

    @property
    def join_credits(self) -> int:
        """Price to join a show while it's on air: the same as its ticket."""
        return 0 if self.is_free or not self.is_show else (self.rent_credits or 0)

    filmmaker       = relationship("FilmmakerProfile", back_populates="titles")
    viewing_history = relationship("ViewingHistory", back_populates="title")
    access_grants   = relationship("ContentAccess", back_populates="title")

    __table_args__ = (
        Index("ix_titles_category_status", "category", "status"),
        Index("ix_titles_completion_rate", "completion_rate"),
    )


# ── Credit Ledger ─────────────────────────────────────────────────────────────

class CreditTransaction(Base):
    __tablename__ = "credit_transactions"

    id              = Column(String(36), primary_key=True, default=gen_uuid)
    user_id         = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    title_id        = Column(String(36), ForeignKey("titles.id"), nullable=True)
    transaction_type= Column(Enum(TransactionType), nullable=False, index=True)
    credits_delta   = Column(Credits, nullable=False)   # +/- credits, to the millicredit
    usd_equivalent  = Column(Float)
    stripe_payment_id = Column(String(100))
    description     = Column(String(500))
    extra_data      = Column("metadata", JSON, default=dict)
    created_at      = Column(DateTime(timezone=True), server_default=func.now(), index=True)

    user = relationship("User", back_populates="transactions")

    __table_args__ = (Index("ix_txn_user_created", "user_id", "created_at"),)


class AppWalletEntry(Base):
    """One wallet across Bazzy TV, Bazzy Live and BazzyBox: every charge or credit an app makes, keyed by
    "<client_id>:<ref>" so a retried request is applied once."""
    __tablename__ = "app_wallet_entries"

    id         = Column(String(200), primary_key=True)
    client_id  = Column(String(64), nullable=False)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    credits    = Column(Credits, nullable=False)
    txn_id     = Column(String(36), ForeignKey("credit_transactions.id"), nullable=True)
    applied    = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class SplitSheet(Base):
    """Who gets paid from a live show or a film, and how much. The band (or filmmaker) owns it and lists
    every collaborator: the venue, producers, engineers, openers. Each sale's creator share is divided by
    it. Edits apply to sales after the edit; past sales keep the split they were paid under."""
    __tablename__ = "split_sheets"

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    owner_id   = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    name       = Column(String(200), nullable=False)
    app        = Column(String(32), nullable=False)          # "live" (a show) or "tv" (a film)
    source_ref = Column(String(120), nullable=False)          # the show id in Bazzy Live, or the title id
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    shares = relationship("SplitShare", back_populates="sheet", cascade="all, delete-orphan", lazy="selectin",
                          order_by="SplitShare.position")

    __table_args__ = (UniqueConstraint("owner_id", "app", "source_ref", name="uq_split_source"),)


class SplitShare(Base):
    __tablename__ = "split_shares"

    id        = Column(String(36), primary_key=True, default=gen_uuid)
    sheet_id  = Column(String(36), ForeignKey("split_sheets.id", ondelete="CASCADE"), nullable=False, index=True)
    position  = Column(Integer, nullable=False, default=0)
    email     = Column(String(255), nullable=False)
    name      = Column(String(200))
    role      = Column(String(60), nullable=False)            # band, venue, producer, engineer, …
    bp        = Column(Integer, nullable=False)               # basis points: 2500 = 25%

    sheet = relationship("SplitSheet", back_populates="shares")


class SplitPayment(Base):
    """One collaborator's cut of one sale. user_id is empty until someone with that email joins Bazzy;
    then it's claimed into their earnings."""
    __tablename__ = "split_payments"

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    sheet_id   = Column(String(36), ForeignKey("split_sheets.id"), nullable=False, index=True)
    sale_ref   = Column(String(200), nullable=False)
    email      = Column(String(255), nullable=False, index=True)
    role       = Column(String(60), nullable=False)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=True, index=True)
    earning_id = Column(String(36), ForeignKey("filmmaker_earnings.id"), nullable=True)
    credits    = Column(Credits, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)


class FilmmakerEarning(Base):
    __tablename__ = "filmmaker_earnings"

    id              = Column(String(36), primary_key=True, default=gen_uuid)
    filmmaker_id    = Column(String(36), ForeignKey("filmmaker_profiles.id"), index=True)
    title_id        = Column(String(36), ForeignKey("titles.id"))
    source_txn_id   = Column(String(36), ForeignKey("credit_transactions.id"))
    credits_earned  = Column(Credits, nullable=False)
    usd_equivalent  = Column(Float)
    settled         = Column(Boolean, default=False)
    payout_id       = Column(String(36), ForeignKey("payouts.id"), nullable=True)
    created_at      = Column(DateTime(timezone=True), server_default=func.now())


class Payout(Base):
    __tablename__ = "payouts"

    id                  = Column(String(36), primary_key=True, default=gen_uuid)
    filmmaker_id        = Column(String(36), ForeignKey("filmmaker_profiles.id"), index=True)
    amount_usd          = Column(Float, nullable=False)
    stripe_transfer_id  = Column(String(100), unique=True)
    status              = Column(String(50), default="pending")  # pending/sent/failed
    created_at          = Column(DateTime(timezone=True), server_default=func.now())
    paid_at             = Column(DateTime(timezone=True))


# ── Viewer Activity ───────────────────────────────────────────────────────────

class ContentAccess(Base):
    """Tracks what a user can watch (subscription, rent, buy)"""
    __tablename__ = "content_access"

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    user_id     = Column(String(36), ForeignKey("users.id"), index=True)
    title_id    = Column(String(36), ForeignKey("titles.id"), index=True)
    access_type = Column(Enum(AccessType), nullable=False)
    expires_at  = Column(DateTime(timezone=True))   # None = permanent (buy)
    granted_at  = Column(DateTime(timezone=True), server_default=func.now())

    user  = relationship("User", back_populates="access_grants")
    title = relationship("Title", back_populates="access_grants")


class ViewingHistory(Base):
    __tablename__ = "viewing_history"

    id                = Column(String(36), primary_key=True, default=gen_uuid)
    user_id           = Column(String(36), ForeignKey("users.id"), index=True)
    title_id          = Column(String(36), ForeignKey("titles.id"), index=True)
    session_id        = Column(String(36), index=True)  # for watermark trace
    watch_position_s  = Column(Integer, default=0)       # seconds watched
    completed         = Column(Boolean, default=False)
    credits_debited   = Column(Credits, default=0)
    started_at        = Column(DateTime(timezone=True), server_default=func.now())
    last_active_at    = Column(DateTime(timezone=True), onupdate=func.now())

    user  = relationship("User", back_populates="viewing_history")
    title = relationship("Title", back_populates="viewing_history")


class Watchlist(Base):
    __tablename__ = "watchlist"

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    user_id    = Column(String(36), ForeignKey("users.id"), index=True)
    title_id   = Column(String(36), ForeignKey("titles.id"), index=True)
    added_at   = Column(DateTime(timezone=True), server_default=func.now())

    user = relationship("User", back_populates="watchlist")


class FanVote(Base):
    __tablename__ = "fan_votes"

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    user_id    = Column(String(36), ForeignKey("users.id"), index=True)
    title_id   = Column(String(36), ForeignKey("titles.id"), index=True)
    vote       = Column(Integer, nullable=False)   # 1–5 stars
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class ChatMeeting(Base):
    """A Bazzy Chat video meeting (Zoom/Meet-style). The room itself runs on LiveKit; this row is the invite:
    who hosts it, its join code, and whether people without a Bazzy account may join."""
    __tablename__ = "chat_meetings"

    id             = Column(String(36), primary_key=True, default=gen_uuid)
    code           = Column(String(16), unique=True, nullable=False, index=True)   # e.g. "bzc-4kq-7mx", the link
    title          = Column(String(200), nullable=False)
    host_id        = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    starts_at      = Column(DateTime(timezone=True))          # empty = an instant meeting
    guests_allowed = Column(Boolean, default=True, nullable=False)   # people without an account can join with a name
    locked         = Column(Boolean, default=False, nullable=False)  # host locked the room: nobody new gets in
    ended_at       = Column(DateTime(timezone=True))
    created_at     = Column(DateTime(timezone=True), server_default=func.now())
    # The current session: free time starts when the first person joins; the host can buy more.
    session_started_at = Column(DateTime(timezone=True))
    paid_until         = Column(DateTime(timezone=True))       # room closes a little after this (no Chat Pass)
    credits_spent      = Column(Integer, default=0, nullable=False)   # this meeting, all sessions
    session_free       = Column(Boolean, default=True, nullable=False)  # the current session started with free time

    host = relationship("User", lazy="selectin")


class ChatFreeDay(Base):
    """A host's one free meeting for the day has been used (the day in CHAT_DAY_TIMEZONE)."""
    __tablename__ = "chat_free_days"
    __table_args__ = (UniqueConstraint("host_id", "day", name="uq_chat_free_day"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    host_id    = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    day        = Column(String(10), nullable=False)          # YYYY-MM-DD
    meeting_id = Column(String(36))
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class ChatPass(Base):
    """30 days of Bazzy Chat with no time limit, bought with wallet credits. Never renews by itself."""
    __tablename__ = "chat_passes"

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    starts_at  = Column(DateTime(timezone=True), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
    credits    = Column(Integer, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


# ─────────────────────────────────────────────────────────────────────────────
# Bazzy Music (music.bazzy.tv): artists push finished releases with artwork, full credits,
# publishing and splits; fans spend wallet credits to listen and the artist's share lands at once.
# ─────────────────────────────────────────────────────────────────────────────

class MusicArtist(Base):
    """An artist page on Bazzy Music. One per member. Socials and the team (booking agent, manager,
    lawyer, touring agent…) are stored as small JSON lists so the page can show them in dropdowns."""
    __tablename__ = "music_artists"

    id             = Column(String(36), primary_key=True, default=gen_uuid)
    # Empty only on a page a label prepared for an artist who hasn't accepted yet: drafts, never public, never paid
    user_id        = Column(String(36), ForeignKey("users.id"), nullable=True, unique=True, index=True)
    name           = Column(String(200), nullable=False)
    slug           = Column(String(120), nullable=False, unique=True, index=True)
    tagline        = Column(String(300))
    bio            = Column(Text)
    hometown       = Column(String(200))
    genres         = Column(JSON, default=list)            # ["R&B", "Brass band"]
    photo_key      = Column(String(500))                   # storage key or https URL
    banner_key     = Column(String(500))
    socials        = Column(JSON, default=dict)            # {"instagram": url, "tiktok": url, ...}
    representation = Column(JSON, default=list)            # [{"role","name","company","email","phone","territory"}]
    is_published   = Column(Boolean, default=False, nullable=False)
    vip_paused     = Column(Boolean, default=False, nullable=False, server_default="false")   # VIP messages on hold
    messages_paused_at  = Column(DateTime(timezone=True))  # fan messages stopped after too many mutes or reports
    messages_cleared_at = Column(DateTime(timezone=True))  # Bazzy staff looked and let them send again; counting restarts
    pick           = Column(JSON)                          # artist pick: {"kind": "release"|"video", "id": ...}
    created_at     = Column(DateTime(timezone=True), server_default=func.now())
    updated_at     = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class MusicRelease(Base):
    """A single, EP or album: artwork plus an ordered tracklist."""
    __tablename__ = "music_releases"

    id           = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id    = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    title        = Column(String(300), nullable=False)
    kind         = Column(String(16), nullable=False, default="single")   # single | ep | album
    release_date = Column(String(10))                                     # YYYY-MM-DD
    description  = Column(Text)
    label        = Column(String(200))
    upc          = Column(String(32))
    artwork_key  = Column(String(500))
    status       = Column(String(16), nullable=False, default="draft")    # draft | published
    source       = Column(String(300))                                    # "upload", or the Mazzy link it came from
    created_at   = Column(DateTime(timezone=True), server_default=func.now())
    updated_at   = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    tracks = relationship("MusicTrack", back_populates="release", cascade="all, delete-orphan",
                          lazy="selectin", order_by="MusicTrack.position")


class MusicTrack(Base):
    """A song. Credits and publishing are shown under the song's "Credits" dropdown; who gets paid is
    the song's split sheet (split_sheets, app="music", source_ref=this id)."""
    __tablename__ = "music_tracks"

    id            = Column(String(36), primary_key=True, default=gen_uuid)
    release_id    = Column(String(36), ForeignKey("music_releases.id", ondelete="CASCADE"), nullable=False, index=True)
    artist_id     = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    position      = Column(Integer, nullable=False, default=0)
    title         = Column(String(300), nullable=False)
    duration_sec  = Column(Integer)
    audio_key     = Column(String(500))                   # storage key of the master
    audio_type    = Column(String(60))
    listen_key    = Column(String(500))                   # what fans stream (services/listening_copies.py)
    preview_key   = Column(String(500))                   # the first seconds only, for anyone
    isrc          = Column(String(15))
    iswc          = Column(String(20))                    # the composition's code, e.g. T-123.456.789-0
    p_line        = Column(String(300))                   # ℗ sound recording: "2026 Tuba Skinny"
    c_line        = Column(String(300))                   # © composition: "2026 Skinny Songs (BMI)"
    explicit      = Column(Boolean, default=False, nullable=False)
    play_credits  = Column(Credits, nullable=False, default=3)    # one listen (replays free for 24 hours); fractions allowed
    buy_credits   = Column(Credits, nullable=False, default=99)   # keep it forever
    credits       = Column(JSON, default=list)            # [{"name","role"}] musicians, producers, engineers, writers…
    publishing    = Column(JSON, default=list)            # [{"publisher","company","pro","ipi","percent","email"?}]
    # Who owns the sound recording, for sync licenses: {"owner": "Skinny Records", "email": private approver,
    # "percent": the master side's share of a sync fee (default 50, the rest goes to the publishing side)}
    master        = Column(JSON, default=dict)
    # Instant licenses the rights holders have pre-cleared: {"tiers": ["campaign", "indie_film"], "by", "at"}
    instant       = Column(JSON)
    # The publishing side of every listen and purchase, paid to the publishers first (basis points of the
    # creator share: 1500 = 15%); the rest is the master side, paid by the song's split sheet. Only taken when
    # every publisher has an email to be paid at; a song the artist wrote and publishes keeps it all anyway.
    pub_share_bp  = Column(Integer, nullable=False, default=1500, server_default="1500")
    # Who wrote it, answered before a release can go out: {"answer": "own" | "others" | "earlier", "side": "artist" | "label",
    # "by", "at", "terms"}. Only "own" can be released; "earlier" was already out when the question was added.
    songwriting   = Column(JSON)
    plays         = Column(BigInteger, nullable=False, default=0)
    # Fees and the 80% creator share are worked out on the running total and paid to the millicredit the
    # moment a fan plays (a 3-credit listen pays 2.16), so nothing is lost to rounding over time.
    gross_credits = Column(Credits, nullable=False, default=0)
    paid_credits  = Column(Credits, nullable=False, default=0)
    created_at    = Column(DateTime(timezone=True), server_default=func.now())

    release = relationship("MusicRelease", back_populates="tracks")


class MusicReview(Base):
    """Press on a recent single or album: outlet, a short excerpt and the link to the full review."""
    __tablename__ = "music_reviews"

    id           = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id    = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    release_id   = Column(String(36), ForeignKey("music_releases.id", ondelete="SET NULL"))
    outlet       = Column(String(200), nullable=False)
    author       = Column(String(200))
    headline     = Column(String(300))
    excerpt      = Column(Text)
    url          = Column(String(1000))
    rating       = Column(String(40))
    published_on = Column(String(10))
    created_at   = Column(DateTime(timezone=True), server_default=func.now())


class MusicVideo(Base):
    """A music video or concert on the artist page: a link (YouTube, Vimeo, an .mp4/.m3u8) or a Bazzy Live show."""
    __tablename__ = "music_videos"

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id   = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    title       = Column(String(300), nullable=False)
    kind        = Column(String(16), nullable=False, default="music_video")   # music_video | concert
    url         = Column(String(1000))
    live_title_id = Column(String(36), ForeignKey("titles.id", ondelete="SET NULL"))
    thumbnail   = Column(String(1000))
    position    = Column(Integer, nullable=False, default=0)
    created_at  = Column(DateTime(timezone=True), server_default=func.now())


class MusicPlaylist(Base):
    """A listener's own playlist. Playing from it costs the same as playing each song anywhere else."""
    __tablename__ = "music_playlists"

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    user_id     = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    name        = Column(String(120), nullable=False)
    description = Column(Text)
    is_public   = Column(Boolean, default=False, nullable=False)   # private until they share it
    created_at  = Column(DateTime(timezone=True), server_default=func.now())
    updated_at  = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    items = relationship("MusicPlaylistItem", cascade="all, delete-orphan", lazy="selectin",
                         order_by="MusicPlaylistItem.position")


class MusicPlaylistItem(Base):
    __tablename__ = "music_playlist_items"
    __table_args__ = (UniqueConstraint("playlist_id", "track_id", name="uq_playlist_track"),)

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    playlist_id = Column(String(36), ForeignKey("music_playlists.id", ondelete="CASCADE"), nullable=False, index=True)
    track_id    = Column(String(36), ForeignKey("music_tracks.id", ondelete="CASCADE"), nullable=False, index=True)
    position    = Column(Integer, nullable=False, default=0)
    added_at    = Column(DateTime(timezone=True), server_default=func.now())


class MusicMessage(Base):
    """A message passed between two people through a song's credits. Neither side sees the other's email:
    Bazzy delivers it and each email carries a reply link. Kept to enforce the contact limits."""
    __tablename__ = "music_messages"
    __table_args__ = (Index("ix_music_messages_to_time", "recipient_id", "created_at"),
                      Index("ix_music_messages_from_time", "sender_id", "created_at"))

    id           = Column(String(36), primary_key=True, default=gen_uuid)
    sender_id    = Column(String(36), ForeignKey("users.id"), nullable=False)
    recipient_id = Column(String(36), ForeignKey("users.id"), nullable=False)
    track_id     = Column(String(36), ForeignKey("music_tracks.id", ondelete="SET NULL"))
    reply_to_id  = Column(String(36), ForeignKey("music_messages.id", ondelete="SET NULL"))   # empty = a new contact
    kind         = Column(String(12), nullable=False, default="message", server_default="message")  # message | hire | sync | fans
    blast_id     = Column(String(36), index=True)    # an artist's message to their listeners (kind "fans"): one-way
    subject      = Column(String(150))
    text         = Column(Text, nullable=False)
    read_at      = Column(DateTime(timezone=True))                                                 # read in the inbox
    created_at   = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicAccess(Base):
    """A fan's paid listen (expires after 24 hours) or purchase (never expires) of one song."""
    __tablename__ = "music_access"
    __table_args__ = (Index("ix_music_access_user_track", "user_id", "track_id"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    track_id   = Column(String(36), ForeignKey("music_tracks.id", ondelete="CASCADE"), nullable=False)
    kind       = Column(String(8), nullable=False)               # play | buy
    terms_version = Column(String(20))                           # listening terms accepted with a purchase
    credits    = Column(Credits, nullable=False)
    expires_at = Column(DateTime(timezone=True))                 # empty = forever
    created_at = Column(DateTime(timezone=True), server_default=func.now())


# ── Sync licensing ─────────────────────────────────────────────────────────────────────────────────────
# A music supervisor, filmmaker or brand asks to use a song in their project. The song's artist answers the
# query, the client makes an offer in credits (held from their wallet), the two agree, then everyone on the
# master and publishing side approves. Only then is the fee paid out and the song, license and cue sheet
# delivered.

class MusicSyncDeal(Base):
    __tablename__ = "music_sync_deals"

    id            = Column(String(36), primary_key=True, default=gen_uuid)
    number        = Column(String(20), unique=True, index=True)        # BZS-2026-0001, on the license
    track_id      = Column(String(36), ForeignKey("music_tracks.id", ondelete="CASCADE"), nullable=False, index=True)
    artist_id     = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    client_id     = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    # query | open | passed | offered | countered | accepted | licensed | declined | withdrawn
    status        = Column(String(12), nullable=False, default="query", index=True)
    project       = Column(String(300), nullable=False)               # "Treme season 5, episode 3"
    company       = Column(String(200))                                # the client's company / production
    use_type      = Column(String(30), nullable=False)                 # film | tv | ad | trailer | game | web | podcast | other
    use_detail    = Column(Text)                                       # scene, length of the cue, how it's used
    media         = Column(String(300))                                # where it runs: theatrical, streaming, broadcast…
    territory     = Column(String(120), nullable=False, default="Worldwide")
    term          = Column(String(60), nullable=False, default="Perpetuity")
    fee_credits   = Column(Credits)                                    # the price on the table
    held_credits  = Column(Credits, nullable=False, default=0)          # what's held from the client's wallet now
    offer_by      = Column(String(8))                                  # client | artist: who put the price on the table
    approvals     = Column(JSON, default=list)                         # [{"side","name","email","user_id","state","at"}]
    history       = Column(JSON, default=list)                         # [{"at","by","event","fee","note"}]
    license       = Column(JSON)                                       # frozen on licensing: the terms and the rights
    created_at    = Column(DateTime(timezone=True), server_default=func.now())
    updated_at    = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    licensed_at   = Column(DateTime(timezone=True))


# ── Listener heat map, fan messages and tour presales ────────────────────────────────────────────────────

class MusicCreditInvite(Base):
    """An artist's one invitation to someone in their credits who isn't on Bazzy yet."""
    __tablename__ = "music_credit_invites"
    __table_args__ = (UniqueConstraint("artist_id", "email", name="uq_music_credit_invite"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id  = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    email      = Column(String(255), nullable=False)
    name       = Column(String(200), nullable=False)
    sent_by    = Column(String(36), ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicInviteStop(Base):
    """Addresses that asked for no more credit invitations, from anyone."""
    __tablename__ = "music_invite_stops"

    email      = Column(String(255), primary_key=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicListen(Base):
    """One listen, with the city it came from (Cloudflare's visitor location, never GPS). Feeds the artist's
    heat map. Coordinates are rounded to the city, so no one's address can be worked out."""
    __tablename__ = "music_listens"
    __table_args__ = (Index("ix_music_listens_artist_time", "artist_id", "created_at"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    track_id   = Column(String(36), ForeignKey("music_tracks.id", ondelete="CASCADE"), nullable=False, index=True)
    artist_id  = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False)
    user_id    = Column(String(36), ForeignKey("users.id"), index=True)
    city       = Column(String(120))
    region     = Column(String(120))
    country    = Column(String(2))
    lat        = Column(Float)
    lng        = Column(Float)
    credits    = Column(Credits, nullable=False, default=0)    # what the fan paid for this listen (0 for a replay)
    earned     = Column(Credits, nullable=False, default=0)    # what it paid the artist side
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicFanBlast(Base):
    """An artist's group message to their listeners in an area (or to one song's listeners)."""
    __tablename__ = "music_fan_blasts"

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id   = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    track_id    = Column(String(36), ForeignKey("music_tracks.id", ondelete="SET NULL"))
    area        = Column(String(200))                       # "within 100 miles of New Orleans"
    lat         = Column(Float)
    lng         = Column(Float)
    miles       = Column(Integer)                           # empty = everywhere
    text        = Column(Text, nullable=False)
    ask_tour    = Column(Boolean, nullable=False, default=False)   # carries a "Come to my city" button
    allow_replies = Column(Boolean, nullable=False, default=False)  # fans may send one short reply each
    recipients  = Column(Integer, nullable=False, default=0)
    created_at  = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicFanConsent(Base):
    """A fan's yes to one artist on one channel (email or text), with the exact words they were shown. Never
    edited or deleted: opting out stamps opted_out_at, and saying yes again adds a new row."""
    __tablename__ = "music_fan_consents"
    __table_args__ = (Index("ix_music_fan_consents_artist", "artist_id", "channel", "opted_out_at"),
                      Index("ix_music_fan_consents_user", "user_id", "artist_id"))

    id            = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id     = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False)
    user_id       = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    channel       = Column(String(8), nullable=False)       # email | text
    contact       = Column(String(255), nullable=False)     # the address or number they said yes for
    wording       = Column(Text, nullable=False)            # exactly what they were shown
    wording_version = Column(String(20), nullable=False)
    source        = Column(String(20), nullable=False)      # artist_page | purchase | show
    opted_in_at   = Column(DateTime(timezone=True), nullable=False)
    opted_out_at  = Column(DateTime(timezone=True))
    opt_out_source = Column(String(20))                     # settings | mobile_changed


class MusicArtistMute(Base):
    """A fan who doesn't want one artist's group messages, and whether they reported them."""
    __tablename__ = "music_artist_mutes"
    __table_args__ = (UniqueConstraint("artist_id", "user_id", name="uq_music_artist_mute"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id  = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False)
    user_id    = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    reported   = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), nullable=False)


class WaitlistEntry(Base):
    """Someone waiting for Bazzy to open. Not a login: the invite link turns it into one."""
    __tablename__ = "waitlist_entries"

    id           = Column(String(36), primary_key=True, default=gen_uuid)
    email        = Column(String(255), nullable=False, unique=True)
    name         = Column(String(80))
    source       = Column(String(40))                       # which link they came from (story, bio, dm…)
    mobile       = Column(String(20))
    text_ok      = Column(Boolean, nullable=False, default=False)
    text_wording = Column(Text)                             # what they ticked, word for word
    token        = Column(String(64), nullable=False, unique=True)   # only ever sent to their own inbox
    invited_at   = Column(DateTime(timezone=True))
    user_id      = Column(String(36), ForeignKey("users.id", ondelete="SET NULL"))
    created_at   = Column(DateTime(timezone=True), nullable=False)


class TextSubscriber(Base):
    """A mobile number that agreed to Bazzy's own texts. The yes belongs to the number, so a STOP covers every sign-up it's on."""
    __tablename__ = "text_subscribers"

    mobile      = Column(String(20), primary_key=True)
    wording     = Column(Text, nullable=False)              # what they ticked, word for word
    source      = Column(String(40))
    agreed_at   = Column(DateTime(timezone=True), nullable=False)
    welcomed_at = Column(DateTime(timezone=True))
    stopped_at  = Column(DateTime(timezone=True))           # set = never text; only their own START clears it
    stop_source = Column(String(20))                        # reply | twilio | staff


class TextCampaign(Base):
    """One text from staff to everyone who agreed."""
    __tablename__ = "text_campaigns"

    id         = Column(String(36), primary_key=True)       # made by the page, so a double tap can't send twice
    body       = Column(Text, nullable=False)               # exactly what arrives
    parts      = Column(Integer, nullable=False)
    status     = Column(String(12), nullable=False)         # sending | paused | stopped | done
    note       = Column(String(200))                        # why it paused
    created_by = Column(String(36), ForeignKey("users.id", ondelete="SET NULL"))
    created_at = Column(DateTime(timezone=True), nullable=False)


class TextMessage(Base):
    """Every text in or out."""
    __tablename__ = "text_messages"
    __table_args__ = (UniqueConstraint("campaign_id", "mobile", name="uq_text_campaign_mobile"),)

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    campaign_id = Column(String(36), ForeignKey("text_campaigns.id", ondelete="CASCADE"))
    kind        = Column(String(10), nullable=False)        # campaign | welcome | test | reply (from them)
    mobile      = Column(String(20), nullable=False, index=True)
    body        = Column(Text)                              # welcome, test and reply only; a campaign keeps its own
    status      = Column(String(12), nullable=False)        # queued | sending | sent | delivered | failed | skipped | unknown | received
    error       = Column(String(20))
    twilio_sid  = Column(String(40), unique=True)
    created_at  = Column(DateTime(timezone=True), nullable=False)
    claimed_at  = Column(DateTime(timezone=True))


class MusicTourVote(Base):
    """A fan tapping "Come to my city" on an artist's message."""
    __tablename__ = "music_tour_votes"
    __table_args__ = (UniqueConstraint("artist_id", "user_id", name="uq_tour_vote"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id  = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False)
    blast_id   = Column(String(36), ForeignKey("music_fan_blasts.id", ondelete="SET NULL"))
    city       = Column(String(120))
    country    = Column(String(2))
    lat        = Column(Float)
    lng        = Column(Float)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicTourPresale(Base):
    """A show sold before it's booked. Fans commit credits (held); if enough commit by the deadline the artist
    confirms and is paid, otherwise every fan gets their credits back automatically."""
    __tablename__ = "music_tour_presales"

    id             = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id      = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    city           = Column(String(200), nullable=False)          # "New Orleans, LA"
    venue          = Column(String(200))
    show_date      = Column(String(10))                            # YYYY-MM-DD, if known
    lat            = Column(Float)
    lng            = Column(Float)
    miles          = Column(Integer, nullable=False, default=100)  # who it's offered to
    price_credits  = Column(Credits, nullable=False)
    goal           = Column(Integer, nullable=False)               # tickets needed to go ahead
    capacity       = Column(Integer)                               # most tickets it can sell
    deadline       = Column(DateTime(timezone=True), nullable=False)
    status         = Column(String(10), nullable=False, default="open")   # open | confirmed | refunded | cancelled
    note           = Column(Text)
    created_at     = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    settled_at     = Column(DateTime(timezone=True))


class MusicTourPledge(Base):
    __tablename__ = "music_tour_pledges"
    __table_args__ = (Index("ix_tour_pledge_presale", "presale_id", "state"),)

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    presale_id  = Column(String(36), ForeignKey("music_tour_presales.id", ondelete="CASCADE"), nullable=False)
    user_id     = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    tickets     = Column(Integer, nullable=False, default=1)
    credits     = Column(Credits, nullable=False)
    state       = Column(String(10), nullable=False, default="held")   # held | paid | refunded
    created_at  = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicFanReaction(Base):
    """A fan's one-tap reaction to an artist's message (❤️ 🔥 🙌). Artists see the totals, not a flood of replies."""
    __tablename__ = "music_fan_reactions"
    __table_args__ = (UniqueConstraint("blast_id", "user_id", name="uq_fan_reaction"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    blast_id   = Column(String(36), ForeignKey("music_fan_blasts.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False)
    emoji      = Column(String(8), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicFanReply(Base):
    """A fan's one short reply to an artist's message, when the artist allowed replies. Kept in the artist's
    Fan replies folder, never their inbox, and sorted superfans first."""
    __tablename__ = "music_fan_replies"
    __table_args__ = (UniqueConstraint("blast_id", "user_id", name="uq_fan_reply"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    blast_id   = Column(String(36), ForeignKey("music_fan_blasts.id", ondelete="CASCADE"), nullable=False, index=True)
    artist_id  = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False)
    text       = Column(String(300), nullable=False)
    starred    = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


# ── VIP: an artist's besties ───────────────────────────────────────────────────────────────────────────
# Fans are anonymous by default. An artist hands out VIP codes (one shared code for a group, or single-use
# personal codes), or approves superfans the site suggests. VIPs can message the artist directly (a VIP tab
# in the inbox), request songs during a show (the artist's stage screen), and ask to meet after the show
# (a one-night QR pass the door scans). Emails stay private throughout.

class MusicVipCode(Base):
    __tablename__ = "music_vip_codes"

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id  = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    code       = Column(String(40), nullable=False, unique=True, index=True)   # stored upper-case
    kind       = Column(String(10), nullable=False, default="personal")        # personal (one use) | shared
    label      = Column(String(120))                                           # "Greenhouse show", "Kira"
    max_uses   = Column(Integer)                                                # empty = no cap (shared)
    uses       = Column(Integer, nullable=False, default=0)
    expires_at = Column(DateTime(timezone=True))
    revoked    = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicVip(Base):
    __tablename__ = "music_vips"
    __table_args__ = (UniqueConstraint("artist_id", "user_id", name="uq_music_vip"),)

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id   = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id     = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    code_id     = Column(String(36), ForeignKey("music_vip_codes.id", ondelete="SET NULL"))
    source      = Column(String(10), nullable=False, default="code")      # code | superfan
    status      = Column(String(10), nullable=False, default="active")    # active | removed
    daily_limit = Column(Integer, nullable=False, default=5)              # messages a day to the artist
    created_at  = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicShowNight(Base):
    """Show mode: while it's on, VIPs can request songs and ask to meet after the show."""
    __tablename__ = "music_show_nights"

    id            = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id     = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    title         = Column(String(200))                                    # "The Greenhouse, Brooklyn"
    requests_open = Column(Boolean, nullable=False, default=True)
    meet_open     = Column(Boolean, nullable=False, default=True)
    door_code     = Column(String(8), nullable=False)                      # security enters it once to admit passes
    started_at    = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    ended_at      = Column(DateTime(timezone=True))


class MusicSongRequest(Base):
    __tablename__ = "music_song_requests"
    __table_args__ = (Index("ix_song_requests_night", "night_id", "state"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    night_id   = Column(String(36), ForeignKey("music_show_nights.id", ondelete="CASCADE"), nullable=False)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False)
    track_id   = Column(String(36), ForeignKey("music_tracks.id", ondelete="SET NULL"))
    song_key   = Column(String(200), nullable=False)          # the track id, or the typed title lower-cased
    song_title = Column(String(200), nullable=False)
    note       = Column(String(200))
    state      = Column(String(10), nullable=False, default="open")    # open | played | skipped
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicMeetRequest(Base):
    __tablename__ = "music_meet_requests"
    __table_args__ = (UniqueConstraint("night_id", "user_id", name="uq_meet_request"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    night_id   = Column(String(36), ForeignKey("music_show_nights.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False)
    note       = Column(String(200))
    state      = Column(String(10), nullable=False, default="pending")  # pending | accepted | declined | admitted
    pass_token = Column(String(40), unique=True)
    admitted_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicTeamMember(Base):
    """Someone on an artist's team (manager, tour manager, booking agent, lawyer, assistant) with admin access
    to the artist's back end. Invited by email; the invite links itself when they sign up or sign in with that
    email confirmed. access: full (everything the artist can do but the team, splits and payouts), shows (the
    heat map, fan messages, presales, VIP and the stage screen) or sync (the heat map and sync deals)."""
    __tablename__ = "music_team_members"
    __table_args__ = (UniqueConstraint("artist_id", "email", name="uq_music_team_email"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    artist_id  = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    email      = Column(String(255), nullable=False, index=True)
    name       = Column(String(200))
    role       = Column(String(60), nullable=False)
    access     = Column(String(10), nullable=False, default="shows")
    user_id    = Column(String(36), ForeignKey("users.id"), index=True)
    status     = Column(String(10), nullable=False, default="invited")    # invited | active
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicLabel(Base):
    """A label or distributor on Bazzy Music. Someone applies, Bazzy checks they are who they say, and then they
    can offer deals to artists. Its share of every sale goes to the owner's Bazzy earnings."""
    __tablename__ = "music_labels"

    id          = Column(String(36), primary_key=True, default=gen_uuid)
    owner_id    = Column(String(36), ForeignKey("users.id"), nullable=False, unique=True, index=True)
    name        = Column(String(200), nullable=False)
    kind        = Column(String(12), nullable=False, default="label")       # label | distributor
    website     = Column(String(500))
    about       = Column(Text)                                              # what they told us when applying
    status      = Column(String(12), nullable=False, default="pending")     # pending | approved | declined | suspended
    reviewed_by = Column(String(36), ForeignKey("users.id"))
    reviewed_at = Column(DateTime(timezone=True))
    created_at  = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicLabelMember(Base):
    """Someone who works at the label. access: admin (all but the staff list), catalog (the music) or accounting
    (statements only). Invited by email, linked when they sign in with that email confirmed."""
    __tablename__ = "music_label_members"
    __table_args__ = (UniqueConstraint("label_id", "email", name="uq_music_label_member"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    label_id   = Column(String(36), ForeignKey("music_labels.id", ondelete="CASCADE"), nullable=False, index=True)
    email      = Column(String(255), nullable=False, index=True)
    name       = Column(String(200))
    access     = Column(String(12), nullable=False, default="catalog")
    user_id    = Column(String(36), ForeignKey("users.id"), index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicLabelDeal(Base):
    """The split between a label and an artist. Nothing is paid by it until the artist accepts, and new terms are a
    new row that replaces the old one when they're accepted. scope: label (everything the label releases for them),
    release or track."""
    __tablename__ = "music_label_deals"

    id           = Column(String(36), primary_key=True, default=gen_uuid)
    label_id     = Column(String(36), ForeignKey("music_labels.id"), nullable=False, index=True)
    artist_id    = Column(String(36), ForeignKey("music_artists.id", ondelete="CASCADE"), nullable=False, index=True)
    email        = Column(String(255), index=True)                           # who may claim a page the label prepared
    scope        = Column(String(10), nullable=False, default="label")
    scope_id     = Column(String(36), index=True)                           # the release or song
    existing     = Column(JSON, default=list)                               # scope label: releases already on their page to bring in
    label_bp     = Column(Integer, nullable=False)                          # of what's left after publishing: 5000 = 50%
    pub_bp       = Column(Integer, nullable=False, default=1500)            # paid to the song's publishers first
    note         = Column(Text)
    status       = Column(String(10), nullable=False, default="offered")    # offered | active | declined | withdrawn | ended
    replaces_id  = Column(String(36), ForeignKey("music_label_deals.id"))
    offered_by   = Column(String(36), ForeignKey("users.id"))
    answered_by  = Column(String(36), ForeignKey("users.id"))
    answered_at  = Column(DateTime(timezone=True))
    ended_at     = Column(DateTime(timezone=True))
    created_at   = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicLabelRelease(Base):
    """A release that belongs to a label: one it added, or one the artist agreed to bring in."""
    __tablename__ = "music_label_releases"

    release_id = Column(String(36), ForeignKey("music_releases.id", ondelete="CASCADE"), primary_key=True)
    label_id   = Column(String(36), ForeignKey("music_labels.id"), nullable=False, index=True)
    added_by   = Column(String(8), nullable=False, default="label")         # label | deal
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class MusicLabelEarning(Base):
    """One sale under a deal, for both sides' statements. Titles are kept so a statement never changes. paid is false
    while a label is suspended: its share waits here and is paid if it's reinstated."""
    __tablename__ = "music_label_earnings"

    id             = Column(String(36), primary_key=True, default=gen_uuid)
    label_id       = Column(String(36), ForeignKey("music_labels.id"), nullable=False, index=True)
    deal_id        = Column(String(36), ForeignKey("music_label_deals.id", ondelete="SET NULL"))
    artist_id      = Column(String(36), nullable=False, index=True)
    release_id     = Column(String(36), nullable=False)
    track_id       = Column(String(36), nullable=False)
    release_title  = Column(String(300), nullable=False)
    track_title    = Column(String(300), nullable=False)
    kind           = Column(String(8), nullable=False)                      # play | buy | sync
    sale_ref       = Column(String(200), nullable=False)
    label_credits  = Column(Credits, nullable=False)
    artist_credits = Column(Credits, nullable=False)
    paid           = Column(Boolean, nullable=False, default=True)
    created_at     = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)


class Sponsor(Base):
    """Underwriting: a business's board in the strip along the bottom of Bazzy (music, films, live), like the
    boards around a pitch. Shown everywhere (national) or only to people in chosen cities."""
    __tablename__ = "sponsors"

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    name       = Column(String(120), nullable=False)                  # "Joe's Records"
    line       = Column(String(160), nullable=False, default="")      # "Vinyl & coffee on Frenchmen St."
    link       = Column(String(500))                                  # where a tap goes
    logo_key   = Column(String(500))
    scope      = Column(String(10), nullable=False, default="national")   # national | cities
    cities     = Column(JSON)                                         # [{"city": "New Orleans", "country": "US"}]
    sites      = Column(JSON)                                         # ["music", "video", "live"]; empty = all
    starts_on  = Column(String(10))                                   # YYYY-MM-DD, empty = now
    ends_on    = Column(String(10))                                   # YYYY-MM-DD, empty = open-ended
    active     = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class SponsorShow(Base):
    """How often a board was on screen (and tapped), per day and city."""
    __tablename__ = "sponsor_shows"
    __table_args__ = (UniqueConstraint("sponsor_id", "day", "site", "city", "country", name="uq_sponsor_show"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    sponsor_id = Column(String(36), ForeignKey("sponsors.id", ondelete="CASCADE"), nullable=False, index=True)
    day        = Column(String(10), nullable=False)
    site       = Column(String(10), nullable=False, default="music")
    city       = Column(String(120), nullable=False, default="")
    country    = Column(String(2), nullable=False, default="")
    lat        = Column(Float)
    lng        = Column(Float)
    shows      = Column(Integer, nullable=False, default=0)
    clicks     = Column(Integer, nullable=False, default=0)


class CityPrize(Base):
    """A city that passes 100,000 streams in a year unlocks its prize: the city anoints one artist and one
    filmmaker ($1,000 each), by the votes of people there."""
    __tablename__ = "city_prizes"
    __table_args__ = (UniqueConstraint("city", "country", "year", name="uq_city_prize"),)

    id           = Column(String(36), primary_key=True, default=gen_uuid)
    city         = Column(String(120), nullable=False)
    country      = Column(String(2), nullable=False, default="")
    year         = Column(Integer, nullable=False)
    streams      = Column(Integer, nullable=False, default=0)          # when it unlocked
    status       = Column(String(12), nullable=False, default="entries")   # entries | voting | decided
    presented_by = Column(String(120))                                 # a sponsor's name, optional
    created_at   = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    decided_at   = Column(DateTime(timezone=True))


class CityPrizeEntry(Base):
    __tablename__ = "city_prize_entries"
    __table_args__ = (UniqueConstraint("prize_id", "kind", "user_id", name="uq_city_prize_entry"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    prize_id   = Column(String(36), ForeignKey("city_prizes.id", ondelete="CASCADE"), nullable=False, index=True)
    kind       = Column(String(5), nullable=False)                     # music | film
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False)
    name       = Column(String(120), nullable=False)                   # artist or filmmaker name
    title      = Column(String(200), nullable=False)                   # the song or film to judge them by
    link       = Column(String(500))
    about      = Column(String(600), nullable=False, default="")
    status     = Column(String(10), nullable=False, default="pending")  # pending | approved | declined
    votes      = Column(Integer, nullable=False, default=0)
    winner     = Column(Boolean, nullable=False, default=False)
    paid_at    = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class CityPrizeVote(Base):
    __tablename__ = "city_prize_votes"
    __table_args__ = (UniqueConstraint("prize_id", "kind", "user_id", name="uq_city_prize_vote"),)

    id         = Column(String(36), primary_key=True, default=gen_uuid)
    prize_id   = Column(String(36), ForeignKey("city_prizes.id", ondelete="CASCADE"), nullable=False, index=True)
    kind       = Column(String(5), nullable=False)
    entry_id   = Column(String(36), ForeignKey("city_prize_entries.id", ondelete="CASCADE"), nullable=False)
    user_id    = Column(String(36), ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
