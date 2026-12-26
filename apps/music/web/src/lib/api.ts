/**
 * Bazzy Music — API client
 */
const BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";

/** Bazzy TV: one account and one wallet across films, Bazzy Live and BazzyBox. */
export const BAZZY_TV_URL = (process.env.NEXT_PUBLIC_BAZZY_TV_URL || "http://localhost:3000").replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  detail: any;
  constructor(message: string, status: number, detail: any) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

/** Set only by the label pages: which label, and which of its artists, the next requests are for. Kept in memory, so
 *  leaving those pages (or reloading) always goes back to being yourself. */
let actingLabel: { label: string; artist?: string } | null = null;
export const workAsLabel = (label: string | null, artist?: string) => { actingLabel = label ? { label, artist } : null; };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = typeof window !== "undefined" ? localStorage.getItem("bm_token") : null;
  // A team member working for an artist: which one (their slug), picked in the studio
  const actingFor = actingLabel ? actingLabel.artist : typeof window !== "undefined" ? localStorage.getItem("bm_artist") : null;
  const isForm = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      ...(isForm ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(actingFor ? { "X-Bazzy-Artist": actingFor } : {}),
      ...(actingLabel ? { "X-Bazzy-Label": actingLabel.label } : {}),
      ...(init?.headers ?? {}),
    },
  });
  // A saved sign-in the server no longer accepts: clear it and go to sign-in, coming back here after.
  if (res.status === 401 && token && !path.startsWith("/auth/") && typeof window !== "undefined") {
    try {
      localStorage.removeItem("bm_token");
      localStorage.removeItem("bazzy-music-store");
    } catch {}
    if (!window.location.pathname.startsWith("/auth/")) {
      const back = window.location.pathname + window.location.search;
      window.location.href = `/auth/login?expired=1&redirect=${encodeURIComponent(back)}`;
    }
    throw new ApiError("Your sign-in has expired. Please sign in again.", 401, null);
  }
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: res.statusText }));
    const d = body.detail;
    const msg = typeof d === "string" ? d
      : d?.error === "insufficient credits" ? "Not enough credits. Top up your wallet to keep listening."
      : Array.isArray(d) ? (d[0]?.msg ?? "Check the form and try again.")
      : "Something went wrong. Try again.";
    throw new ApiError(msg, res.status, d);
  }
  return res.json();
}

function form(fields: Record<string, string | Blob>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
}

// ── Auth ──────────────────────────────────────────────────────────────────────
export const api = {
  auth: {
    register: (data: { email: string; password: string; display_name: string; is_filmmaker?: boolean; bio?: string; mobile?: string; site?: "music"; invite?: string }) =>
      request<{ access_token: string; user_id: string; role: string }>("/auth/register", {
        method: "POST", body: JSON.stringify(data),
      }),
    login: (email: string, password: string) => {
      const form = new URLSearchParams({ username: email, password });
      return request<{ access_token: string; user_id: string; role: string }>("/auth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
    },
    mobile: () => request<MyMobile>("/auth/me/mobile"),
    setMobile: (mobile: string) => request<MyMobile & { texts_ended: number }>("/auth/me/mobile", { method: "PUT", body: JSON.stringify({ mobile }) }),
    /** Which "Continue with…" buttons to show. One Bazzy account: same sign-in as Bazzy TV. */
    providers: () => request<{ google: boolean; apple: boolean }>("/auth/providers"),
    /** Google/Apple sign-in runs on Bazzy TV (the address registered with them) and comes back here. */
    socialStartUrl: (provider: "google" | "apple", next = "/") =>
      `${BAZZY_TV_URL}/api/v1/auth/oauth/${provider}/start?${new URLSearchParams({ next, site: "music" })}`,
  },

  // ── Music ─────────────────────────────────────────────────────────────────
  music: {
    config: () => request<MusicConfig>("/music/config"),
    home: () => request<MusicHome>("/music/home"),
    artists: (q = "") => request<ArtistCard[]>(`/music/artists?q=${encodeURIComponent(q)}`),
    artist: (slug: string) => request<ArtistPage>(`/music/artists/${encodeURIComponent(slug)}`),
    setPick: (pick: { kind?: "release" | "video"; id?: string; note?: string }) =>
      request<{ pick: ArtistPage["pick"] }>("/music/me/pick", { method: "PUT", body: JSON.stringify(pick) }),
    release: (id: string) => request<Release>(`/music/releases/${encodeURIComponent(id)}`),
    preview: (trackId: string) => request<{ url: string; preview_seconds: number; type?: string }>(`/music/tracks/${trackId}/preview`),
    play: (trackId: string) => request<PlayResult>(`/music/tracks/${trackId}/play`, { method: "POST" }),
    buy: (trackId: string, terms: string) => request<{ status: string; charged: number; credits: number }>(`/music/tracks/${trackId}/buy`, { method: "POST", body: JSON.stringify({ terms }) }),
    library: () => request<LibraryItem[]>("/music/library"),

    // Artist studio
    role: () => request<{ industry: boolean; artist_slug: string | null; teams: TeamOf[]; staff: boolean; demo?: boolean; label?: boolean }>("/music/me/role"),
    studio: () => request<{ artist: ArtistPage | null; suggested_name?: string; earned_credits?: number; access: TeamAccess | null; teams: TeamOf[]; staff?: boolean; demo?: boolean }>("/music/me"),
    saveArtist: (data: ArtistIn) => request<{ artist: ArtistPage }>("/music/me", { method: "PUT", body: JSON.stringify(data) }),
    artistImage: (which: "photo" | "banner", file: File) =>
      request<{ url: string }>(`/music/me/${which}`, { method: "POST", body: form({ file }) }),
    createRelease: (data: { title: string; kind: string; release_date?: string | null }) =>
      request<Release>("/music/releases", { method: "POST", body: JSON.stringify(data) }),
    editRelease: (id: string, data: Partial<{ title: string; kind: string; release_date: string; description: string; label: string; upc: string; track_order: string[] }>) =>
      request<Release>(`/music/releases/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    deleteRelease: (id: string) => request<void>(`/music/releases/${id}`, { method: "DELETE" }),
    artwork: (id: string, file: File) => request<{ artwork_url: string }>(`/music/releases/${id}/artwork`, { method: "POST", body: form({ file }) }),
    publish: (id: string, on = true) => request<{ status: string; artist_published: boolean }>(`/music/releases/${id}/publish?on=${on}`, { method: "POST" }),
    addTrack: (releaseId: string, file: File, title = "", songwriting = "") =>
      request<Track>(`/music/releases/${releaseId}/tracks`, { method: "POST", body: form({ file, title, songwriting }) }),
    /** Who wrote these songs. Only fully owned songs can be released; "others" also takes a released one down. */
    songwriting: (releaseId: string, track_ids: string[], answer: "own" | "others", terms: string) =>
      request<{ status: string; taken_down: boolean }>(`/music/releases/${releaseId}/songwriting`, { method: "PUT", body: JSON.stringify({ track_ids, answer, terms }) }),
    editTrack: (id: string, data: Partial<TrackEdit>) => request<Track & { split_sheet_id: string | null }>(`/music/tracks/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    /** Send a song file in pieces (one request can't be over 100 MB). Each answer says how much has arrived, so a
        dropped connection carries on from there. */
    catalogUpload: async (id: string, file: File, onSent: (bytes: number) => void) => {
      const PIECE = 4 * 1024 * 1024;      // small, so slow home internet still gets each one through in time
      let at = 0;
      for (let misses = 0; at < file.size; ) {
        try {
          const r = await request<{ received: number }>(`/music/catalog/uploads/${id}?offset=${at}`, {
            method: "PUT", body: file.slice(at, at + PIECE), headers: { "Content-Type": "application/octet-stream" } });
          misses = r.received > at ? 0 : misses + 1;
          at = r.received;
          onSent(Math.min(at, file.size));
          if (misses > 4) throw new ApiError("The upload got stuck. Try again.", 409, null);
        } catch (e) {
          if ((e instanceof ApiError && e.status < 500) || ++misses > 4) throw e;
          await new Promise((ok) => setTimeout(ok, 1500 * misses));
        }
      }
    },
    catalogSong: (data: { upload_id: string; name: string; folder: string; size: number; release: string; kind: "auto" | "single"; rights: boolean }) =>
      request<CatalogSong>("/music/catalog/songs", { method: "POST", body: JSON.stringify(data) }),
    creditRelease: (id: string, data: { credits: CreditLine[]; p_line?: string; c_line?: string; master_owner?: string }) =>
      request<Release>(`/music/releases/${id}/credits`, { method: "POST", body: JSON.stringify(data) }),
    deleteTrack: (id: string) => request<void>(`/music/tracks/${id}`, { method: "DELETE" }),
    importMazzy: (url: string, title: string, kind: string) =>
      request<{ release_id: string; status: string; songs: number }>("/music/import/mazzy", { method: "POST", body: JSON.stringify({ url, title, kind }) }),
    addReview: (data: Partial<Review>) => request<Review>("/music/reviews", { method: "POST", body: JSON.stringify(data) }),
    deleteReview: (id: string) => request<void>(`/music/reviews/${id}`, { method: "DELETE" }),
    addVideo: (data: { title: string; kind: string; url: string; thumbnail?: string }) =>
      request<Video>("/music/videos", { method: "POST", body: JSON.stringify(data) }),
    deleteVideo: (id: string) => request<void>(`/music/videos/${id}`, { method: "DELETE" }),

    // Reaching someone credited on a song
    memberContact: (memberId: string) => request<MemberContact>(`/music/members/${encodeURIComponent(memberId)}/contact`),
    messageMember: (memberId: string, text: string, trackId?: string, kind: "message" | "hire" = "message", subject = "") =>
      request<{ status: string; to: string }>(`/music/members/${encodeURIComponent(memberId)}/message`, {
        method: "POST", body: JSON.stringify({ text, track_id: trackId, kind, subject }) }),
    inbox: () => request<InboxItem[]>("/music/inbox"),
    unread: () => request<{ unread: number }>("/music/inbox/unread"),
    conversation: (memberId: string) => request<Conversation>(`/music/inbox/${encodeURIComponent(memberId)}`),
    sendInInbox: (memberId: string, data: { text: string; kind?: "message" | "hire"; subject?: string }) =>
      request<{ status: string }>(`/music/inbox/${encodeURIComponent(memberId)}`, { method: "POST", body: JSON.stringify(data) }),
    creditInvites: () => request<CreditInvitee[]>("/music/credit-invites"),
    inviteCredit: (name: string, email: string) =>
      request<{ status: "sent" | "linked" }>("/music/credit-invites", { method: "POST", body: JSON.stringify({ name, email }) }),
    stopInvites: (token: string) => request<{ stopped: boolean }>("/music/credit-invites/stop", { method: "POST", body: JSON.stringify({ token }) }),
    creditMatches: () => request<CreditMatch[]>("/music/credit-matches"),
    linkCreditMatch: (trackId: string, name: string, memberId: string) =>
      request<{ linked: number }>("/music/credit-matches", { method: "POST", body: JSON.stringify({ track_id: trackId, name, member_id: memberId }) }),
    myContact: () => request<MyContact>("/music/contact/me"),
    setMyContact: (data: Partial<Pick<MyContact, "contact_pref" | "contact_daily_limit" | "artist_messages">>) =>
      request<MyContact>("/music/contact/me", { method: "PUT", body: JSON.stringify(data) }),
    replyView: (token: string) => request<ReplyView>(`/music/reply?t=${encodeURIComponent(token)}`),
    reply: (token: string, text: string) =>
      request<{ status: string; to: string }>(`/music/reply?t=${encodeURIComponent(token)}`, { method: "POST", body: JSON.stringify({ text }) }),

    // Listener playlists
    playlists: () => request<PlaylistCard[]>("/music/playlists"),
    playlist: (id: string) => request<Playlist>(`/music/playlists/${encodeURIComponent(id)}`),
    createPlaylist: (data: { name: string; description?: string; is_public?: boolean; track_ids?: string[] }) =>
      request<Playlist>("/music/playlists", { method: "POST", body: JSON.stringify(data) }),
    editPlaylist: (id: string, data: Partial<{ name: string; description: string; is_public: boolean; track_order: string[] }>) =>
      request<Playlist>(`/music/playlists/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    deletePlaylist: (id: string) => request<void>(`/music/playlists/${id}`, { method: "DELETE" }),
    addToPlaylist: (id: string, trackId: string) =>
      request<{ status: string; song_count: number }>(`/music/playlists/${id}/tracks`, { method: "POST", body: JSON.stringify({ track_id: trackId }) }),
    removeFromPlaylist: (id: string, trackId: string) => request<void>(`/music/playlists/${id}/tracks/${trackId}`, { method: "DELETE" }),
  },

  // ── Sync licensing ─────────────────────────────────────────────────────────
  sync: {
    config: () => request<{ use_types: { value: string; label: string }[]; instant: InstantTier[] }>("/music/sync/config"),
    instant: (trackId: string, data: { tier: InstantTierKey; project: string; company?: string; agree: boolean }) =>
      request<SyncDeal>(`/music/sync/tracks/${encodeURIComponent(trackId)}/instant`, { method: "POST", body: JSON.stringify(data) }),
    setInstant: (trackId: string, tiers: InstantTierKey[], confirm: boolean, direct: boolean) =>
      request<{ instant: InstantTierKey[] }>(`/music/sync/tracks/${encodeURIComponent(trackId)}/instant`, { method: "PUT", body: JSON.stringify({ tiers, confirm, direct }) }),
    verify: (code: string) => request<LicenseCheck>(`/music/sync/verify/${encodeURIComponent(code)}`),
    ask: (trackId: string, data: SyncQueryIn) =>
      request<SyncDeal>(`/music/sync/tracks/${encodeURIComponent(trackId)}`, { method: "POST", body: JSON.stringify(data) }),
    deals: () => request<SyncDeal[]>("/music/sync/deals"),
    deal: (id: string) => request<SyncDeal>(`/music/sync/deals/${encodeURIComponent(id)}`),
    act: (id: string, action: "respond" | "offer" | "counter" | "accept" | "decline" | "withdraw" | "approve", body: Record<string, any> = {}) =>
      request<SyncDeal>(`/music/sync/deals/${encodeURIComponent(id)}/${action}`, { method: "POST", body: JSON.stringify(body) }),
    download: (id: string) => request<{ url: string; type?: string; filename: string }>(`/music/sync/deals/${encodeURIComponent(id)}/download`),
  },

  // ── Fans: heat map, messages, tour presales ─────────────────────────────
  fans: {
    map: (p: { days?: number; track_id?: string; lat?: number; lng?: number; miles?: number } = {}) => {
      const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
      return request<FanMap>(`/music/fans/map?${q}`);
    },
    live: () => request<LiveCounter>("/music/fans/live"),
    audience: (p: { track_id?: string; lat?: number; lng?: number; miles?: number }) => {
      const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
      return request<Audience>(`/music/fans/audience?${q}`);
    },
    message: (data: { text: string; track_id?: string; lat?: number; lng?: number; miles?: number; area?: string; ask_tour: boolean; allow_replies?: boolean }) =>
      request<{ id: string; recipients: number; few: boolean; tour_url: string | null }>("/music/fans/message", { method: "POST", body: JSON.stringify(data) }),
    blasts: () => request<FanBlast[]>("/music/fans/blasts"),
    replies: (blastId: string, p: { offset?: number; starred?: boolean } = {}) =>
      request<{ total: number; offset: number; replies: FanReply[] }>(`/music/fans/blasts/${encodeURIComponent(blastId)}/replies?offset=${p.offset ?? 0}${p.starred ? "&starred=true" : ""}`),
    star: (replyId: string, on: boolean) => request<{ starred: boolean }>(`/music/fans/replies/${encodeURIComponent(replyId)}/star?on=${on}`, { method: "POST" }),
    mine: (blastId: string) => request<FanMessageMine>(`/music/fans/blasts/${encodeURIComponent(blastId)}/mine`),
    react: (blastId: string, emoji: string) =>
      request<{ my_reaction: string | null; counts: Record<string, number> }>(`/music/fans/blasts/${encodeURIComponent(blastId)}/react`, { method: "POST", body: JSON.stringify({ emoji }) }),
    reply: (blastId: string, text: string) =>
      request<{ my_reply: string }>(`/music/fans/blasts/${encodeURIComponent(blastId)}/reply`, { method: "POST", body: JSON.stringify({ text }) }),
    tour: (blastId: string) => request<TourPage>(`/music/tour/${encodeURIComponent(blastId)}`),
    vote: (blastId: string) => request<{ voted: boolean; city: string | null }>(`/music/tour/${encodeURIComponent(blastId)}/vote`, { method: "POST" }),
    createPresale: (data: PresaleIn) => request<Presale>("/music/fans/presales", { method: "POST", body: JSON.stringify(data) }),
    presale: (id: string) => request<Presale>(`/music/presales/${encodeURIComponent(id)}`),
    artistPresales: (slug: string) => request<Presale[]>(`/music/artists/${encodeURIComponent(slug)}/presales`),
    commit: (id: string, tickets: number) =>
      request<Presale & { charged: number; credits: number }>(`/music/presales/${encodeURIComponent(id)}/commit`, { method: "POST", body: JSON.stringify({ tickets }) }),
    release: (id: string) => request<Presale>(`/music/presales/${encodeURIComponent(id)}/release`, { method: "POST" }),
    confirm: (id: string) => request<Presale>(`/music/fans/presales/${encodeURIComponent(id)}/confirm`, { method: "POST" }),
    cancel: (id: string) => request<Presale>(`/music/fans/presales/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  },

  // ── Stay in touch: a fan shares their email with one artist, or gets texts about them ─────
  stay: {
    get: (slug: string) => request<StayInfo>(`/music/stay/${encodeURIComponent(slug)}`),
    set: (slug: string, data: { email: boolean; text: boolean; mobile?: string; source: StaySource; version: string }) =>
      request<{ demo: boolean; email: boolean; text: boolean }>(`/music/stay/${encodeURIComponent(slug)}`, { method: "PUT", body: JSON.stringify(data) }),
    mine: () => request<StayArtist[]>("/music/stay"),
    mute: (slug: string, data: { on: boolean; report?: boolean }) =>
      request<{ muted: boolean }>(`/music/stay/${encodeURIComponent(slug)}/mute`, { method: "POST", body: JSON.stringify(data) }),
    // artist
    contacts: (p: { q?: string; channel?: "" | "email" | "text"; offset?: number } = {}) =>
      request<FanContacts>(`/music/fans/contacts?${new URLSearchParams({ q: p.q ?? "", channel: p.channel ?? "", offset: String(p.offset ?? 0) })}`),
    /** The CSV needs the sign-in header, so it's fetched and then saved, not linked. */
    csv: async () => {
      const actingFor = localStorage.getItem("bm_artist");
      const res = await fetch(`${BASE}/music/fans/contacts.csv`, { headers: {
        Authorization: `Bearer ${localStorage.getItem("bm_token") ?? ""}`, ...(actingFor ? { "X-Bazzy-Artist": actingFor } : {}) } });
      if (!res.ok) throw new ApiError("The export didn't work. Try again.", res.status, null);
      return res.blob();
    },
    unpause: () => request<{ paused: boolean }>("/music/fans/unpause", { method: "POST" }),
  },

  // ── Waitlist, before Bazzy opens ──────────────────────────────────────────
  waitlist: {
    config: () => request<{ waitlist_only: boolean; text_wording: string }>("/waitlist/config"),
    join: (data: { email: string; mobile: string; text_ok: boolean }) => request<{ joined: boolean }>("/waitlist", { method: "POST", body: JSON.stringify(data) }),
    invite: (token: string) => request<{ email: string; mobile: string | null }>(`/waitlist/invite/${encodeURIComponent(token)}`),
    stats: () => request<WaitlistStats>("/waitlist/stats"),
    csv: async () => {
      const res = await fetch(`${BASE}/waitlist/export.csv`, { headers: { Authorization: `Bearer ${localStorage.getItem("bm_token") ?? ""}` } });
      if (!res.ok) throw new ApiError("The download didn't work. Try again.", res.status, null);
      return res.blob();
    },
    send: (count: number) => request<{ sent: number; failed: number }>("/waitlist/invite", { method: "POST", body: JSON.stringify({ count }) }),
  },

  // ── Bazzy's own texts (staff) ─────────────────────────────────────────────
  texts: {
    get: () => request<TextsOverview>("/texts"),
    preview: (message: string) => request<TextPreview>("/texts/preview", { method: "POST", body: JSON.stringify({ message }) }),
    test: (message: string) => request<{ sent: boolean }>("/texts/test", { method: "POST", body: JSON.stringify({ message }) }),
    send: (id: string, message: string, people: number) => request<{ id: string }>("/texts/send", { method: "POST", body: JSON.stringify({ id, message, people }) }),
    stop: (id: string) => request<{ stopped: boolean }>(`/texts/${encodeURIComponent(id)}/stop`, { method: "POST" }),
    resume: (id: string) => request<{ resumed: boolean }>(`/texts/${encodeURIComponent(id)}/resume`, { method: "POST" }),
    optOut: (mobile: string) => request<{ stopped: boolean }>("/texts/opt-out", { method: "POST", body: JSON.stringify({ mobile }) }),
  },

  // ── VIP: an artist's besties ──────────────────────────────────────────────
  vip: {
    redeem: (code: string) => request<{ vip: boolean; artist: ArtistCard; already: boolean }>("/music/vip/redeem", { method: "POST", body: JSON.stringify({ code }) }),
    mine: (slug: string) => request<VipMine>(`/music/vip/artists/${encodeURIComponent(slug)}`),
    message: (slug: string, text: string) => request<{ status: string }>(`/music/vip/artists/${encodeURIComponent(slug)}/message`, { method: "POST", body: JSON.stringify({ text }) }),
    request: (slug: string, data: { track_id?: string; title?: string; note?: string }) =>
      request<{ status: string; song_title: string }>(`/music/vip/artists/${encodeURIComponent(slug)}/request`, { method: "POST", body: JSON.stringify(data) }),
    meet: (slug: string, note = "") => request<{ status: string }>(`/music/vip/artists/${encodeURIComponent(slug)}/meet`, { method: "POST", body: JSON.stringify({ note }) }),
    pass: (token: string) => request<VipPass>(`/music/vip/pass/${encodeURIComponent(token)}`),
    admit: (token: string, door_code: string) => request<VipPass>(`/music/vip/pass/${encodeURIComponent(token)}/admit`, { method: "POST", body: JSON.stringify({ door_code }) }),
    // artist
    codes: () => request<VipCode[]>("/music/vip/codes"),
    makeCodes: (data: { kind: "personal" | "shared"; label?: string; count?: number; code?: string; max_uses?: number | null; days?: number | null }) =>
      request<VipCode[]>("/music/vip/codes", { method: "POST", body: JSON.stringify(data) }),
    revoke: (id: string) => request<VipCode>(`/music/vip/codes/${encodeURIComponent(id)}`, { method: "DELETE" }),
    members: () => request<{ paused: boolean; members: VipMember[] }>("/music/vip/members"),
    editMember: (id: string, data: { daily_limit?: number; remove?: boolean }) =>
      request<{ id: string; status: string; daily_limit: number }>(`/music/vip/members/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) }),
    pause: (paused: boolean) => request<{ paused: boolean }>("/music/vip/pause", { method: "PUT", body: JSON.stringify({ paused }) }),
    suggestions: () => request<{ member_id: string; first_name: string; city: string | null; spent: number }[]>("/music/vip/suggestions"),
    approve: (member_id: string) => request<{ status: string }>("/music/vip/suggestions/approve", { method: "POST", body: JSON.stringify({ member_id }) }),
    startShow: (title: string) => request<VipShow>("/music/vip/show", { method: "POST", body: JSON.stringify({ title }) }),
    editShow: (data: { requests_open?: boolean; meet_open?: boolean; end?: boolean }) =>
      request<VipShow | null>("/music/vip/show", { method: "PATCH", body: JSON.stringify(data) }),
    stage: () => request<VipStage>("/music/vip/stage"),
    songDone: (song_key: string, state: "played" | "skipped") =>
      request<{ updated: number }>("/music/vip/stage/song", { method: "POST", body: JSON.stringify({ song_key, state }) }),
    decideMeet: (id: string, accept: boolean) =>
      request<{ id: string; state: string }>(`/music/vip/stage/meet/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ accept }) }),
  },

  // ── An artist's team (managers, crew) ─────────────────────────────────────
  team: {
    config: () => request<{ roles: string[]; access: { value: string; label: string }[]; defaults: Record<string, string> }>("/music/team/config"),
    list: () => request<TeamMember[]>("/music/team"),
    invite: (data: { email: string; name?: string; role: string; access?: string }) =>
      request<TeamMember>("/music/team", { method: "POST", body: JSON.stringify(data) }),
    edit: (id: string, data: { role?: string; access?: string }) =>
      request<TeamMember>(`/music/team/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) }),
    remove: (id: string) => request<void>(`/music/team/${encodeURIComponent(id)}`, { method: "DELETE" }),
    platform: () => request<PlatformData>("/music/team/platform"),
    platformMap: (days = 30) => request<PlatformMapData>(`/music/team/platform/map?days=${days}`),
    platformLive: () => request<PlatformLive>("/music/team/platform/live"),
  },

  // ── Labels and distributors ───────────────────────────────────────────────
  labels: {
    me: () => request<LabelHome>("/music/labels/me"),
    apply: (data: { name: string; kind: LabelKind; website: string; about: string }) => request<LabelInfo>("/music/labels", { method: "POST", body: JSON.stringify(data) }),
    find: (q: string) => request<FoundArtist[]>(`/music/labels/artists?q=${encodeURIComponent(q)}`),
    covers: (artistId: string) => request<Coverable[]>(`/music/labels/artists/${artistId}/covers`),
    offer: (data: DealOffer) => request<LabelDeal>("/music/labels/deals", { method: "POST", body: JSON.stringify(data) }),
    withdraw: (id: string) => request<{ status: string }>(`/music/labels/deals/${id}/withdraw`, { method: "POST" }),
    end: (id: string, music: "artist" | "down") => request<{ status: string; taken_down: number }>(`/music/labels/deals/${id}/end`, { method: "POST", body: JSON.stringify({ music }) }),
    music: (artistId: string) => request<LabelMusic>(`/music/labels/artists/${artistId}/music`),
    statement: (month: string) => request<LabelStatement>(`/music/labels/statement?month=${month}`),
    addStaff: (data: { email: string; name: string; access: string }) => request<LabelStaff>("/music/labels/staff", { method: "POST", body: JSON.stringify(data) }),
    removeStaff: (id: string) => request<void>(`/music/labels/staff/${id}`, { method: "DELETE" }),
    // the artist's side
    offers: () => request<{ email: string; confirmed: boolean; deals: ArtistDeal[] }>("/music/labels/offers"),
    answer: (id: string, yes: boolean) => request<{ status: string; page_public?: boolean }>(`/music/labels/offers/${id}/${yes ? "accept" : "decline"}`, { method: "POST" }),
    myStatement: (month: string) => request<LabelStatement>(`/music/labels/offers/statement?month=${month}`),
    // Bazzy's team
    review: () => request<LabelReview[]>("/music/labels/review"),
    decide: (id: string, status: "approved" | "declined" | "suspended") => request<LabelInfo>(`/music/labels/review/${id}`, { method: "POST", body: JSON.stringify({ status }) }),
  },

  // ── Split sheets (shared with Bazzy TV and Bazzy Live) ────────────────────
  splits: {
    mine: () => request<SplitSheet[]>("/splits"),
    create: (data: { name: string; app: "music"; source_ref: string; shares: SplitShareIn[] }) =>
      request<SplitSheet>("/splits", { method: "POST", body: JSON.stringify(data) }),
    edit: (id: string, data: { name?: string; shares?: SplitShareIn[] }) =>
      request<SplitSheet>(`/splits/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    statement: (id: string) => request<any>(`/splits/${id}/statement`),
  },

  wallet: {
    get: () => request<WalletInfo>("/wallet/"),
    tiers: () => request<Record<string, CreditTier>>("/wallet/tiers"),
    checkout: (tier: string) => request<{ checkout_url: string }>("/wallet/checkout", {
      method: "POST", body: JSON.stringify({ tier, return_to: typeof window !== "undefined" ? window.location.origin : undefined }),
    }),
    transactions: (limit = 50) => request<Transaction[]>(`/wallet/transactions?limit=${limit}`),
  },

  // ── Filmmaker ─────────────────────────────────────────────────────────────

  // ── Sponsor boards (staff) ─────────────────────────────────────────────────
  sponsors: {
    list: () => request<SponsorRow[]>("/sponsors"),
    create: (data: SponsorIn) => request<SponsorRow>("/sponsors", { method: "POST", body: JSON.stringify(data) }),
    edit: (id: string, data: SponsorIn) => request<SponsorRow>(`/sponsors/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(data) }),
    remove: (id: string) => request<void>(`/sponsors/${encodeURIComponent(id)}`, { method: "DELETE" }),
    logo: (id: string, file: File) => { const f = new FormData(); f.append("file", file); return request<{ logo: string }>(`/sponsors/${encodeURIComponent(id)}/logo`, { method: "POST", body: f }); },
    stats: (id: string, days = 30) => request<SponsorStats>(`/sponsors/${encodeURIComponent(id)}/stats?days=${days}`),
  },

  // ── City Prizes ────────────────────────────────────────────────────────────
  prizes: {
    list: () => request<PrizesData>("/prizes"),
    enter: (id: string, data: { kind: PrizeKind; name: string; title: string; link: string; about: string; local: boolean }) =>
      request<PrizeEntry>(`/prizes/${encodeURIComponent(id)}/enter`, { method: "POST", body: JSON.stringify(data) }),
    vote: (id: string, entry_id: string) => request<{ ok: boolean }>(`/prizes/${encodeURIComponent(id)}/vote`, { method: "POST", body: JSON.stringify({ entry_id }) }),
    review: (id: string, entry: string, status: "approved" | "declined" | "pending") =>
      request<PrizeEntry>(`/prizes/${encodeURIComponent(id)}/entries/${encodeURIComponent(entry)}/review`, { method: "POST", body: JSON.stringify({ status }) }),
    run: (id: string, data: { status?: PrizeRound["status"]; presented_by?: string }) =>
      request<PrizeRound>(`/prizes/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify(data) }),
    pay: (id: string, entry: string) => request<{ ok: boolean }>(`/prizes/${encodeURIComponent(id)}/entries/${encodeURIComponent(entry)}/pay`, { method: "POST" }),
  },
};

// ── Types ────────────────────────────────────────────────────────────────────
export interface WalletInfo { credit_balance: number; lifetime_credits: number; usd_equivalent: number; }
export interface CreditTier { usd: number; credits: number; bonus: number; }
export interface Transaction { id: string; transaction_type: string; credits_delta: number; usd_equivalent?: number; description?: string; created_at: string; }

export interface MusicConfig {
  preview_seconds: number; play_hours: number; default_play_credits: number; default_buy_credits: number;
  live_site_url: string; rep_roles: string[]; socials: string[];
}
export interface ArtistCard { id: string; name: string; slug: string; tagline?: string | null; hometown?: string | null; genres: string[]; photo_url?: string | null; banner_url?: string | null; }
/** email: the artist's private note of who it is (only the artist sees it). member_id: they're on Bazzy. */
export interface CreditLine { name: string; role: string; email?: string; member_id?: string; }
export interface MemberContact { member_id: string; name: string; via: "message" | "email" | "none"; email?: string; artist_slug: string | null; open: boolean; reason: "busy" | "sent_today" | null; }
export interface InboxPerson { member_id: string; name: string; artist_slug: string | null; demo: boolean; }
export interface InboxMessage { id: string; from_me: boolean; text: string; kind: "message" | "hire" | "sync" | "fans" | "vip"; subject: string | null; track_id: string | null; track_title: string | null; at: string | null; read: boolean; blast_id?: string | null; }
export interface InboxItem { with: InboxPerson; last: InboxMessage; unread: number; hire: boolean; vip?: boolean; track_title: string | null; }
export interface Conversation { with: InboxPerson; messages: InboxMessage[]; can_reply: boolean; contact: MemberContact | null; vip?: boolean; }
export interface MyContact { contact_pref: ContactPref; contact_daily_limit: number; email: string; limits: number[]; artist_messages: boolean; }
export interface ReplyView { from_name: string; to_name: string; text: string; track_title: string | null; sent_at: string | null; }
export interface CreditInvitee { name: string; email: string | null; songs: { track_id: string; title: string; role: string }[]; invited_at: string | null; }
export interface CreditMatch {
  name: string; songs: { track_id: string; title: string; role: string }[];
  candidates: { member_id: string; name: string; artist_slug: string | null }[];
}
export type ContactPref = "message" | "email" | "none";
export interface PlaylistCard {
  id: string; name: string; description: string; is_public: boolean; song_count: number; covers: string[];
  mine: boolean; owner_name: string | null; updated_at: string | null; track_ids?: string[];
}
export interface Playlist extends PlaylistCard { items: LibraryItem[]; minutes: number; }
export interface PublishingLine { publisher: string; company?: string; pro?: string; ipi?: string; percent: number; email?: string; }
/** Who owns the recording. email is private (who approves sync deals); percent is the master side of a sync fee. */
export interface MasterRights { owner?: string; email?: string; percent?: number; }
export interface SplitLine { name: string; role: string; percent: number; }
export interface Track {
  id: string; release_id: string; position: number; title: string; duration_sec: number | null; isrc: string | null;
  iswc: string | null; p_line: string | null; c_line: string | null; explicit: boolean;
  play_credits: number; buy_credits: number; credits: CreditLine[]; publishing: PublishingLine[]; splits: SplitLine[];
  has_audio: boolean; plays: number; access: { kind: "owner" | "buy" | "play" | null; expires_at?: string };
  earned_credits?: number; gross_credits?: number;
  master: MasterRights; sync_ready: boolean;
  instant?: InstantTierKey[];          // instant licenses on sale for this song
  // artist only
  songwriting?: { answer: "own" | "others" | "earlier"; side?: "artist" | "label" } | null;
  sync_missing?: string[]; publishing_share?: number; publishers_paid?: boolean;
  deal?: { label: string; kind: LabelKind; label_percent: number; artist_percent: number };   // under a label deal: the money terms are fixed
}
export type InstantTierKey = "campaign" | "indie_film";
export interface LicenseCheck {
  valid: boolean; code: string; number: string; date: string; royalty_free: boolean; tier: string | null;
  song: { title: string; artist: string; isrc: string | null };
  licensee: { name: string; company: string | null };
  grant: { project: string; use: string; media: string | null; territory: string; term: string };
}
export interface InstantTier {
  key: InstantTierKey; name: string; usd: number; credits: number; for: string; use: string;
  media: string; territory: string; term: string; not_covered: string;
}
export interface Release {
  id: string; title: string; kind: string; release_date: string | null; description?: string | null; label?: string | null; upc?: string | null;
  status: string; artwork_url: string | null; tracks: Track[]; track_count: number; artist?: ArtistCard;
  label_release?: string | null;   // artist only: the label this release belongs to
}
export interface Review { id: string; release_id: string | null; outlet: string; author?: string; headline?: string; excerpt?: string; url?: string; rating?: string; published_on?: string | null; }
export interface Rep { role: string; name: string; company?: string; email?: string; phone?: string; territory?: string; }
export interface Video {
  picked?: boolean;   // set in the page when someone clicks it: play straight away
  id: string; title: string; kind: "music_video" | "concert"; source: "link" | "bazzy_live"; url: string | null; thumbnail: string | null;
  performer?: string | null; venue?: string | null; starts_at?: string | null; live_state?: string | null; preview_hls_url?: string | null;
  replay_state?: string | null; artist?: ArtistCard;
}
export interface ArtistPage extends ArtistCard {
  bio?: string | null; banner_url?: string | null; is_published: boolean; owner: boolean;
  socials: Record<string, string>; representation: Rep[]; releases: Release[]; reviews: Review[]; videos: Video[];
  pick?: { kind: "release" | "video"; id: string; note?: string } | null;
}
export interface MusicHome { artists: ArtistCard[]; releases: Release[]; shows: Video[]; videos: Video[]; }
export interface PlayResult { url: string; type?: string; charged: number; credits: number; access: string; expires_at: string | null; }
export interface LibraryItem { track: Track; artist: ArtistCard; release: { id: string; title: string; artwork_url: string | null }; }
export interface ArtistIn {
  name: string; slug?: string; tagline: string; bio: string; hometown: string; genres: string[];
  socials: Record<string, string>; representation: Rep[]; is_published: boolean;
}
export interface CatalogSong {
  status: "added" | "already_here"; release_id: string; release_title: string; track_id: string; title: string;
  order: number | null; has_artwork: boolean; draft: boolean; tagged_artist: string | null;
}
export interface TrackEdit { title: string; isrc: string; iswc: string; p_line: string; c_line: string; explicit: boolean; play_credits: number; buy_credits: number; credits: CreditLine[]; publishing: PublishingLine[]; master: { owner: string; email?: string; percent: number }; publishing_share: number; }
export interface SplitShareIn { email: string; name?: string; role: string; percent: number; }
export interface SplitSheet { id: string; name: string; app: string; source_ref: string; owner: boolean; shares: SplitShareIn[]; }

// ── Sync licensing ─────────────────────────────────────────────────────────
export interface SyncQueryIn { project: string; company?: string; use_type: string; use_detail?: string; media?: string; territory?: string; term?: string; note?: string; }
export type SyncStatus = "query" | "open" | "passed" | "offered" | "countered" | "accepted" | "licensed" | "declined" | "withdrawn";
export interface SyncLicense {
  number: string; date: string;
  licensor: { artist: string; master_owner: string | null; publishers: { publisher: string; company?: string; pro?: string; ipi?: string; percent: number }[] };
  licensee: { name: string; company: string | null };
  song: { title: string; artist: string; release: string | null; isrc: string | null; iswc: string | null; p_line: string | null; c_line: string | null; duration_sec: number | null; writers: { name: string; role: string }[] };
  grant: { project: string; use: string; use_detail: string | null; media: string | null; territory: string; term: string };
  fee_credits: number; fee_usd: number; rights: string; approved_by: { side: string; name: string; at: string | null }[];
  royalty_free?: boolean; clearance?: { code: string; verify_url: string };
}
export interface SyncDeal {
  id: string; number: string; status: SyncStatus; role: "client" | "artist" | "approver";
  song: { id: string; title: string; isrc: string | null; artwork_url: string | null; release_title: string | null };
  artist: { name: string; slug: string }; client: { name: string; company: string | null };
  project: string; use_type: string; use_label: string; use_detail: string | null; media: string | null; territory: string; term: string;
  fee_credits: number | null; offer_by: "client" | "artist" | null; held_credits?: number;
  approvals: { side: "master" | "publishing"; name: string; state: "waiting" | "approved" | "declined"; mine: boolean }[];
  history: { at: string; by: string; event: string; fee?: number; note?: string }[];
  created_at: string | null; licensed_at: string | null; license?: SyncLicense; actions: string[];
}

// ── Fans ───────────────────────────────────────────────────────────────────
export interface FanCity { city: string; region: string | null; country: string | null; lat: number; lng: number; listeners: number; listens: number; credits: number; earned: number; votes: number; }
export interface FanTotals { cities: number; listeners: number; listens: number; credits: number; earned: number; votes: number; }
export interface Audience { listeners: number; few: boolean; paused: boolean; a_week: number; sent_this_week: number; left_this_week: number; }
export interface MyMobile { mobile: string | null; ask: boolean; email: string; email_confirmed: boolean; }
export type StaySource = "artist_page" | "purchase" | "show";
export interface StayInfo {
  artist: ArtistCard; wording: { email: string; text: string }; version: string; demo: boolean; email: boolean; text: boolean; muted: boolean;
  my_email?: string; email_confirmed?: boolean; mobile?: string | null;
}
export interface StayArtist { artist: ArtistCard; email: boolean; text: boolean; muted: boolean; }
export interface FanContact {
  id: string; name: string; email: string | null; texts: boolean; city: string | null; bought: string[];
  email_since: string | null; text_since: string | null; since: string;
}
export interface FanContacts { slug: string; total: number; email: number; text: number; matching: number; fans: FanContact[]; }
export interface TextPreview { text: string; parts: number; people: number; cost_usd: number; }
export interface TextCampaign {
  id: string; body: string; status: "sending" | "paused" | "stopped" | "done"; note: string | null; created_at: string;
  counts: Partial<Record<"queued" | "sending" | "sent" | "delivered" | "failed" | "skipped" | "unknown", number>>;
}
export interface TextsOverview {
  on: boolean; open_now: boolean; people: number; stopped: number; my_mobile: string | null; campaigns: TextCampaign[];
  replies: { id: string; mobile: string; body: string; at: string; stopped: boolean }[];
}
export interface WaitlistStats { total: number; waiting: number; invited: number; joined: number; want_text: number; }
export interface FanMap {
  hidden?: { cities: number; under: number };
  artist: ArtistCard; days: number; cities: FanCity[]; totals: FanTotals;
  area?: FanTotals & { lat: number; lng: number; miles: number; reachable: number; reachable_few?: boolean };
  presales: Presale[];
}
export interface LiveCounter {
  gross_credits: number; paid_credits: number; plays: number; today: { credits: number; earned: number; listens: number };
  listening_now: number; last: { city: string | null; at: string } | null; at: string;
  now_playing?: { song: string; city: string | null; country: string | null; lat: number | null; lng: number | null; credits: number; at: string }[];
}
export interface PresaleIn { city: string; venue?: string; show_date?: string; lat: number; lng: number; miles: number; price_credits: number; goal: number; capacity?: number | null; days: number; note?: string; }
export interface Presale {
  id: string; city: string; venue: string | null; show_date: string | null; lat: number | null; lng: number | null; miles: number;
  price_credits: number; goal: number; capacity: number | null; committed: number; deadline: string;
  status: "open" | "confirmed" | "refunded" | "cancelled"; note: string | null; artist: ArtistCard; url: string; my_tickets?: number;
}
export interface TourPage { artist: ArtistCard; text: string; area: string | null; voted: boolean; voted_city: string | null; votes: number; presales: Presale[]; }
export interface FanBlast {
  id: string; text: string; area: string | null; miles: number | null; ask_tour: boolean; allow_replies: boolean; recipients: number; few?: boolean; at: string | null;
  reactions: Record<string, number>; replies: number; votes: number; unstarred_replies: number;
}
export interface FanReply {
  id: string; text: string; starred: boolean; at: string | null;
  fan: { first_name: string; city: string | null; spent: number; listens: number; superfan: boolean };
}
export interface FanMessageMine { blast_id: string; reactions: string[]; my_reaction: string | null; allow_replies: boolean; my_reply: string | null; reply_max: number; ask_tour: boolean; tour_url: string | null; artist: ArtistCard; muted: boolean; }

// ── VIP ────────────────────────────────────────────────────────────────────
export interface VipShow { id: string; title: string | null; requests_open: boolean; meet_open: boolean; door_code: string; started_at: string | null; }
export interface VipMine {
  artist: ArtistCard; vip: boolean; paused?: boolean; daily_limit?: number; artist_member_id?: string;
  show: null | { id: string; title: string | null; requests_open: boolean; meet_open: boolean; songs: { id: string; title: string }[];
    my_requests: { id: string; song_title: string; state: "open" | "played" | "skipped" }[];
    meet: { state: "pending" | "accepted" | "declined" | "admitted"; pass_url: string | null } | null };
}
export interface VipPass { artist: ArtistCard; show: string | null; first_name: string; state: string; valid: boolean; expired: boolean; admitted_at: string | null; }
export interface VipCode { id: string; code: string; kind: "personal" | "shared"; label: string | null; max_uses: number | null; uses: number; expires_at: string | null; revoked: boolean; live: boolean; }
export interface VipMember { id: string; member_id: string; first_name: string; city: string | null; spent: number; source: "code" | "superfan"; code_label: string | null; daily_limit: number; since: string | null; }
export interface VipStage {
  show: VipShow | null; vips: number;
  requests: { song_key: string; title: string; count: number; first: { first_name: string; city: string | null } | null; notes: string[]; on_bazzy: boolean }[];
  done?: { song_key: string; title: string; state: "played" | "skipped" }[];
  meet: { id: string; first_name: string; city: string | null; spent: number; note: string | null; state: string }[];
}

// ── Team ───────────────────────────────────────────────────────────────────
export type TeamAccess = "owner" | "full" | "shows" | "sync" | "staff" | "demo" | "label";

// ── Labels and distributors ────────────────────────────────────────────────
export type LabelKind = "label" | "distributor";
export type DealScope = "label" | "release" | "track";
export interface LabelInfo { id: string; name: string; kind: LabelKind; website: string; about: string; status: "pending" | "approved" | "declined" | "suspended"; access?: "owner" | "admin" | "catalog" | "accounting"; }
export interface LabelTerms { label_percent: number; artist_percent: number; publishing_percent: number; }
export interface LabelDeal extends LabelTerms {
  id: string; scope: DealScope; scope_id: string | null; covers: string; status: "offered" | "active" | "declined" | "withdrawn" | "ended"; note: string;
  existing: { id: string; title: string }[]; before: LabelTerms | null; created_at: string | null; answered_at: string | null; ended_at: string | null;
}
export interface ArtistDeal extends LabelDeal { label: { name: string; kind: LabelKind; website: string }; artist_name: string; new_page: boolean; joins_page: string | null; }
export interface RosterRow {
  artist: ArtistCard & { id: string }; joined: boolean; email: string; deals: LabelDeal[]; active: boolean; can_add: boolean;
  releases: number; label_credits: number; artist_credits: number;
}
export interface LabelStaff { id: string; email: string; name: string; access: string; joined: boolean; }
export interface LabelHome { label: LabelInfo | null; labels: { id: string; name: string }[]; roster: RosterRow[]; staff: LabelStaff[]; name: string; }
export interface Coverable { id: string; title: string; ours: boolean; tracks: { id: string; title: string }[]; }
export interface FoundArtist extends ArtistCard { id: string; releases: Coverable[]; }
export interface LabelMusic extends ArtistPage { public: boolean; joined: boolean; }
export interface DealOffer { artist_id?: string; name?: string; email?: string; scope: DealScope; scope_id?: string; existing?: string[]; label_percent: number; publishing_percent: number; note?: string; }
export interface LabelStatement {
  month: string; label_credits: number; artist_credits: number; waiting_credits?: number;
  lines: { artist: string; release: string; song: string; plays: number; sales: number; licenses: number; label_credits: number; artist_credits: number }[];
}
export interface LabelReview extends LabelInfo { owner: { name: string | null; email: string }; artists: number; created_at: string | null; }
export interface TeamOf { artist: ArtistCard; role: string; access: TeamAccess; access_label: string; }
export interface TeamMember { id: string; email: string; name: string | null; role: string; access: "full" | "shows" | "sync"; access_label: string; status: "invited" | "active"; }
export interface PlatformData {
  artists: { artist: ArtistCard; published: boolean; gross_credits: number; paid_credits: number; plays: number; listeners: number; vips: number; sync_credits: number }[];
  totals: { artists: number; published: number; gross_credits: number; paid_credits: number; plays: number; sync_credits: number; today_listens: number; today_credits: number };
}
export interface PlatformMapData {
  days: number;
  cities: { city: string; region: string | null; country: string | null; lat: number; lng: number; listeners: number; listens: number; credits: number; earned: number; artists: number; top_artist: string | null }[];
  countries: { country: string; listeners: number; listens: number; credits: number }[];
  totals: { cities: number; countries: number; listeners: number; listens: number; credits: number; earned: number };
}
export interface PlatformLive {
  gross_credits: number; paid_credits: number; plays: number;
  today: { credits: number; earned: number; listens: number; sync_credits: number };
  listening_now: number; at: string;
  now_playing: { song: string; artist: string; artist_slug: string; city: string | null; country: string | null; lat: number | null; lng: number | null; credits: number; at: string }[];
}


export type SponsorSite = "music" | "video" | "live";
export interface SponsorIn {
  name: string; line: string; link: string; scope: "national" | "cities"; cities: { city: string; country: string }[];
  sites: SponsorSite[]; starts_on: string; ends_on: string; active: boolean;
}
export interface SponsorRow extends SponsorIn { id: string; logo: string | null; local: boolean; running: boolean; shows: number; taps: number; }
export interface SponsorStats {
  sponsor: SponsorRow; days: number;
  cities: { city: string; country: string | null; lat: number | null; lng: number | null; shows: number; taps: number }[];
  by_day: { day: string; shows: number; taps: number }[]; by_site: Record<string, number>;
  totals: { shows: number; taps: number; cities: number };
}

export type PrizeKind = "music" | "film";
export interface PrizeEntry { id: string; kind: PrizeKind; name: string; title: string; link: string | null; about: string; winner: boolean; paid: boolean; mine: boolean; votes?: number; status?: "pending" | "approved" | "declined"; }
export interface PrizeRound {
  id: string; city: string; country: string | null; year: number; streams: number; status: "entries" | "voting" | "decided";
  presented_by: string | null; entries: Record<PrizeKind, PrizeEntry[]>; my_votes: Partial<Record<PrizeKind, string>>; here: boolean; prize_usd: number;
}
export interface PrizesData {
  unlock_streams: number; prize_usd: number; year: number; rounds: PrizeRound[];
  race: { city: string; country: string | null; streams: number }[]; you: { city?: string; country?: string }; staff: boolean;
}
