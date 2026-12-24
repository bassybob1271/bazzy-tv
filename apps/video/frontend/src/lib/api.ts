/**
 * Bazzy Video — API client
 */
const BASE = process.env.NEXT_PUBLIC_API_URL || "/api/v1";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = typeof window !== "undefined" ? localStorage.getItem("bv_token") : null;
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    // After ...init, so a call that sets its own headers still sends the sign-in token
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  // A saved sign-in the server no longer accepts (expired, or signed with an older key):
  // clear it and go to sign-in, coming back here after, instead of failing with "Could not validate credentials".
  if (res.status === 401 && token && !path.startsWith("/auth/") && typeof window !== "undefined") {
    try {
      localStorage.removeItem("bv_token");
      localStorage.removeItem("bazzy-video-store");
    } catch {}
    if (!window.location.pathname.startsWith("/auth/")) {
      const back = window.location.pathname + window.location.search;
      window.location.href = `/auth/login?expired=1&redirect=${encodeURIComponent(back)}`;
    }
    throw new Error("Your sign-in has expired. Please sign in again.");
  }
  if (!res.ok) {
    const error = await res.json().catch(() => ({ detail: res.statusText }));
    const d = error.detail;
    throw new Error(typeof d === "string" ? d : d?.error ?? "API error");
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

// ── Auth ──────────────────────────────────────────────────────────────────────
export const api = {
  auth: {
    verifyEmail: (token: string) => request<{ verified: boolean; claimed_credits: number }>("/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) }),
    resendVerification: () => request<{ sent: boolean }>("/auth/verify-email/resend", { method: "POST" }),
    forgotPassword: (email: string) => request<{ sent: boolean }>("/auth/password/forgot", { method: "POST", body: JSON.stringify({ email }) }),
    resetPassword: (token: string, password: string) =>
      request<{ access_token: string; user_id: string; role: string }>("/auth/password/reset", { method: "POST", body: JSON.stringify({ token, password }) }),
    register: (data: { email: string; password: string; display_name: string; is_filmmaker?: boolean; bio?: string }) =>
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
    /** Which social sign-in buttons are configured on the server. */
    providers: () => request<{ google: boolean; apple: boolean }>("/auth/providers"),
    /** Full URL that starts Google/Apple sign-in; `next` is where to land afterwards. */
    socialStartUrl: (provider: "google" | "apple", next = "/") =>
      `${BASE}/auth/oauth/${provider}/start?next=${encodeURIComponent(next)}`,
  },

  // ── Sign in with Bazzy TV (apps like BazzyBox) ──────────────────────────
  oauth: {
    client: (clientId: string, redirectUri: string) =>
      request<{ client_id: string; name: string; trusted: boolean }>(
        `/oauth/clients/${encodeURIComponent(clientId)}?redirect_uri=${encodeURIComponent(redirectUri)}`
      ),
    authorize: (body: { client_id: string; redirect_uri: string; state: string; code_challenge: string; code_challenge_method: string; scope: string }) =>
      request<{ redirect: string }>("/oauth/authorize", { method: "POST", body: JSON.stringify(body) }),
  },

  // ── Titles ────────────────────────────────────────────────────────────────
  titles: {
    homeRails: () => request<HomeRails>("/titles/home-rails"),
    /** A few Bazzy Live shows (on air, coming up, replays) for the Live concerts bar */
    liveShowcase: (limit = 5) => request<LiveShow[]>(`/live/showcase?limit=${limit}`),
    /** BazzyBox's Publish button: copy a shared video in as a pending title (Live Concerts or Films). */
    publishFromBox: (body: BoxPublishIn) =>
      request<BoxPublishResult>("/titles/import/box", { method: "POST", body: JSON.stringify(body) }),
    discover: (params: DiscoverParams) =>
      request<Title[]>(`/titles/discover?${new URLSearchParams(params as any)}`),
    get: (slug: string) => request<Title>(`/titles/${slug}`),
    /** A show cut up by song: the show and its songs in set order */
    collection: (showId: string) => request<ShowCollection>(`/titles/collections/${showId}`),
    /** The videos in a BazzyBox link, for the publish form */
    boxVideos: (url: string) => request<BoxVideo[]>("/titles/import/box/videos", { method: "POST", body: JSON.stringify({ url }) }),
    retryImport: (id: string) => request<{ restarted: number }>(`/titles/${id}/import/retry`, { method: "POST" }),
    /** Alias so watch/[slug]/page.tsx can call api.titles.detail(slug) */
    detail: (slug: string) => request<Title>(`/titles/${slug}`),
    /** Signed playback link for a title stored in B2 (checks access) */
    play: (id: string) => request<{ hls_url: string }>(`/titles/${id}/play`),
    /** Signed-in viewer's access to a title (free / rented / bought) */
    access: (id: string) =>
      request<{ has_access: boolean; access_type: "free" | "rent" | "buy" | null; expires_at: string | null }>(`/titles/${id}/access`),
    becauseYouWatched: (id: string) => request<Title[]>(`/titles/${id}/because-you-watched`),
    /** What autoplay plays next: next episode, or next free film in the category (null if none) */
    upNext: (id: string) => request<Title | null>(`/titles/${id}/up-next`),
    rent: (id: string) => request<{ status: string }>(`/titles/${id}/rent`, { method: "POST" }),
    buy: (id: string) => request<{ status: string }>(`/titles/${id}/buy`, { method: "POST" }),
    streamPing: (id: string, sessionId: string) =>
      request<{ credits_remaining: number }>(`/titles/${id}/stream-ping?session_id=${sessionId}`, { method: "POST" }),
    vote: (id: string, stars: number) =>
      request<{ voted: number }>(`/titles/${id}/vote?stars=${stars}`, { method: "POST" }),
    addWatchlist: (id: string) =>
      request<{ added: boolean }>(`/titles/${id}/watchlist`, { method: "POST" }),
    /** Alias used in watch/[slug]/page.tsx */
    watchlist: (id: string) =>
      request<{ added: boolean }>(`/titles/${id}/watchlist`, { method: "POST" }),
  },

  // ── Vintage TV Series, by show and season ──────────────────────────────────
  series: {
    list: () => request<SeriesSummary[]>("/titles/series"),
    get: (show: string) => request<SeriesDetail>(`/titles/series/${encodeURIComponent(show)}`),
  },

  // ── Wallet ────────────────────────────────────────────────────────────────
  wallet: {
    get: () => request<WalletInfo>("/wallet/"),
    tiers: () => request<Record<string, CreditTier>>("/wallet/tiers"),
    checkout: (tier: string) => request<{ checkout_url: string }>("/wallet/checkout", {
      method: "POST", body: JSON.stringify({ tier, return_to: typeof window !== "undefined" ? window.location.origin : undefined }),
    }),
    transactions: (limit = 50) => request<Transaction[]>(`/wallet/transactions?limit=${limit}`),
  },

  // ── Filmmaker ─────────────────────────────────────────────────────────────
  splits: {
    /** Your shows and films (as a creator), to pick what a split is for. Viewers get []. */
    myTitles: () => request<{ id: string; title: string; live_state: string | null; starts_at: string | null }[]>("/live/mine").catch(() => []),
    list: () => request<SplitSheet[]>("/splits"),
    create: (s: SplitSheetIn) => request<SplitSheet>("/splits", { method: "POST", body: JSON.stringify(s) }),
    update: (id: string, s: Partial<SplitSheetIn>) => request<SplitSheet>(`/splits/${id}`, { method: "PUT", body: JSON.stringify(s) }),
    remove: (id: string) => request<void>(`/splits/${id}`, { method: "DELETE" }),
    resend: (id: string) => request<{ sent: number }>(`/splits/${id}/resend`, { method: "POST" }),
    statement: (id: string) => request<SplitStatement>(`/splits/${id}/statement`),
  },
  filmmaker: {
    dashboard: () => request<FilmmakerDashboard>("/filmmaker/dashboard"),
    analytics: (titleId: string) => request<TitleAnalytics>(`/filmmaker/analytics/${titleId}`),
    requestPayout: () => request<PayoutResult>("/filmmaker/request-payout", { method: "POST" }),
    payoutHistory: () => request<Payout[]>("/filmmaker/payout-history"),
    payoutsSession: () => request<{ client_secret: string; publishable_key: string }>("/filmmaker/payouts/session", { method: "POST" }),
    payoutsStatus: () => request<{ status: string }>("/filmmaker/payouts/status"),
    payoutsDashboardLink: () => request<{ url: string }>("/filmmaker/payouts/dashboard-link", { method: "POST" }),
    earningsToWallet: (credits?: number) =>
      request<{ moved_credits: number; credit_balance: number; earnings_left: number }>("/filmmaker/earnings-to-wallet", { method: "POST", body: JSON.stringify(credits ? { credits } : {}) }),
    connectStripe: (code: string) =>
      request<{ stripe_connected: boolean }>(`/filmmaker/connect-stripe?code=${code}`, { method: "POST" }),
  },

  // ── Admin ─────────────────────────────────────────────────────────────────
  admin: {
    queue: (status = "review") => request<Title[]>(`/admin/content/queue?status=${status}`),
    approve: (id: string, score = 0) =>
      request(`/admin/content/${id}/approve?editorial_score=${score}`, { method: "POST" }),
    reject: (id: string, reason: string) =>
      request(`/admin/content/${id}/reject?reason=${encodeURIComponent(reason)}`, { method: "POST" }),
    setEditorialScore: (id: string, score: number) =>
      request(`/admin/content/${id}/editorial-score?score=${score}`, { method: "POST" }),
    metrics: () => request<PlatformMetrics>("/admin/metrics"),
    ledger: () => request<Transaction[]>("/admin/ledger"),
    grantCredits: (userId: string, credits: number, reason: string) =>
      request(`/admin/users/${userId}/grant-credits?credits=${credits}&reason=${encodeURIComponent(reason)}`, {
        method: "POST",
      }),
  },
};

// ── Types ─────────────────────────────────────────────────────────────────────
export interface Title {
  id: string; title: string; slug: string; synopsis?: string;
  tags?: string[] | null;
  category: string; year?: number; runtime_minutes?: number;
  poster_url?: string; backdrop_url?: string; trailer_url?: string;
  /** Backend field name */
  hls_manifest_url?: string;
  /** Alias used by VideoPlayer — same value */
  hls_master_url?: string;
  rent_credits: number; buy_credits: number; is_free: boolean;
  view_count: number; completion_rate: number; fan_vote_score: number; status: string;
  has_access?: boolean;
  performer_name?: string | null; venue?: string | null; starts_at?: string | null;
  /** A show cut up by song: how many songs */
  track_count?: number | null;
  /** A song: the show it's in, and its place in the set */
  collection_id?: string | null; track_no?: number | null;
}
export interface ShowCollection { show: Title; tracks: Title[]; }
export interface BoxVideo { index: number; name: string; size: number; title: string; iso: boolean; }
export interface HomeRails { hero: Title[]; trending: Title[]; new_arrivals: Title[];
  documentary: Title[]; romance: Title[]; crime: Title[]; horror: Title[];
  new_releases: Title[]; fan_picks: Title[]; comedy: Title[]; vintage_tv: Title[]; classics: Title[];
  live_concerts?: Title[]; anime?: Title[]; }
export interface BoxPublishIn { url: string; title: string; synopsis?: string; destination: "live_concerts" | "films";
  category?: string; performer_name?: string; venue?: string; show_date?: string;
  rent_credits?: number; buy_credits?: number; is_free?: boolean;
  /** A show cut up by song, in set order */
  songs?: { index: number; title: string }[]; first_song_free?: boolean; }
export interface BoxPublishResult { title_id: string; slug: string; status: string; destination: "live_concerts" | "films"; category: string; }
export interface SeriesSummary { show: string; name: string; years: string; blurb: string;
  episodes: number; seasons: number; poster_url: string | null; }
export interface SeriesEpisode extends Title { episode: number; }
export interface SeriesDetail { show: string; name: string; years: string; blurb: string;
  seasons: { season: number; label: string; episodes: SeriesEpisode[] }[]; }
export interface DiscoverParams { mood?: string; category?: string; min_runtime?: number; max_runtime?: number; limit?: number; }
export interface WalletInfo { credit_balance: number; lifetime_credits: number; usd_equivalent: number; }
export interface CreditTier { usd: number; credits: number; bonus: number; }
export interface Transaction { id: string; transaction_type: string; credits_delta: number; usd_equivalent?: number; description?: string; created_at: string; }
export interface FilmmakerDashboard { filmmaker_id: string; display_name: string; stripe_connected: boolean; kyc_verified: boolean; total_earned_credits: number; total_paid_out_usd: number; unsettled_credits: number; unsettled_usd: number; payout_ready: boolean; payable_usd: number; hold_days: number; wallet_credits?: number; titles: any[]; }
export interface TitleAnalytics { title_id: string; title_name: string; view_count: number; completion_rate: number; fan_vote_score: number; revenue_velocity_7d: number; total_earned_credits: number; total_earned_usd: number; }
export interface PayoutResult { payout_id: string; amount_usd: number; stripe_transfer_id: string; }
export interface Payout { id: string; amount_usd: number; status: string; created_at: string; paid_at?: string; }
export interface PlatformMetrics { total_users: number; live_titles: number; total_transactions: number; total_credits_sold: number; total_filmmaker_paid_usd: number; }

export interface SplitShareRow { email: string; name?: string | null; role: string; percent: number }
export interface SplitSheetIn { name: string; app: "live" | "tv"; source_ref: string; shares: SplitShareRow[] }
export interface SplitSheet extends SplitSheetIn { id: string; owner: boolean; updated_at: string | null }
export interface SplitStatement {
  sheet: SplitSheet; total_credits: number; sales: number;
  people: { email: string; role: string; credits: number; held_credits: number; join_url: string | null }[];
  recent: { sale_ref: string; email: string; role: string; credits: number; held: boolean; at: string | null }[];
}

export interface LiveShow { id: string; slug: string; title: string; performer_name: string | null; venue: string | null;
  poster_url: string | null; starts_at: string | null; is_free: boolean; live_state: "on_air" | "scheduled" | "ended"; url: string;
  /** public silent preview while on air */
  preview_hls_url?: string | null; }
