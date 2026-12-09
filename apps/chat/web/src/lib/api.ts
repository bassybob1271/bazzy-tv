/**
 * Bazzy Chat — API client
 */
const BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";

/** Bazzy TV: one account and one wallet across films, Bazzy Live and BazzyBox. */
export const BAZZY_TV_URL = (process.env.NEXT_PUBLIC_BAZZY_TV_URL || "http://localhost:3000").replace(/\/$/, "");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = typeof window !== "undefined" ? localStorage.getItem("bc_token") : null;
  const res = await fetch(`${BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  // A saved sign-in the server no longer accepts (expired, or signed with an older key):
  // clear it and go to sign-in, coming back here after, instead of failing with "Could not validate credentials".
  if (res.status === 401 && token && !path.startsWith("/auth/") && typeof window !== "undefined") {
    try {
      localStorage.removeItem("bc_token");
      localStorage.removeItem("bazzy-chat-store");
    } catch {}
    if (!window.location.pathname.startsWith("/auth/")) {
      const back = window.location.pathname + window.location.search;
      window.location.href = `/auth/login?expired=1&redirect=${encodeURIComponent(back)}`;
    }
    throw new Error("Your sign-in has expired. Please sign in again.");
  }
  if (!res.ok) {
    const error = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(error.detail ?? "API error");
  }
  return res.json();
}

// ── Auth ──────────────────────────────────────────────────────────────────────
export const api = {
  auth: {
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
    /** Which "Continue with…" buttons to show. One Bazzy account: same sign-in as Bazzy TV. */
    providers: () => request<{ google: boolean; apple: boolean }>("/auth/providers"),
    /** Google/Apple sign-in runs on Bazzy TV (the address registered with them) and comes back here. */
    socialStartUrl: (provider: "google" | "apple", next = "/") =>
      `${BAZZY_TV_URL}/api/v1/auth/oauth/${provider}/start?${new URLSearchParams({ next, site: "chat" })}`,
  },

  // ── Meetings ──────────────────────────────────────────────────────────────
  chat: {
    config: () => request<{ enabled: boolean; max_participants: number }>("/chat/config"),
    create: (data: { title?: string; starts_at?: string | null; guests_allowed?: boolean }) =>
      request<Meeting>("/chat/meetings", { method: "POST", body: JSON.stringify(data) }),
    mine: () => request<Meeting[]>("/chat/meetings/mine"),
    get: (code: string) => request<Meeting>(`/chat/meetings/${encodeURIComponent(code)}`),
    join: (code: string, name = "") =>
      request<JoinPass>(`/chat/meetings/${encodeURIComponent(code)}/join`, { method: "POST", body: JSON.stringify({ name }) }),
    update: (code: string, data: { title?: string; starts_at?: string; guests_allowed?: boolean; locked?: boolean }) =>
      request<Meeting>(`/chat/meetings/${encodeURIComponent(code)}`, { method: "PATCH", body: JSON.stringify(data) }),
    remove: (code: string, identity: string) =>
      request<{ removed: boolean }>(`/chat/meetings/${encodeURIComponent(code)}/remove`, { method: "POST", body: JSON.stringify({ identity }) }),
    end: (code: string) => request<{ ended: boolean }>(`/chat/meetings/${encodeURIComponent(code)}/end`, { method: "POST" }),
    clear: () => request<{ cleared: number }>("/chat/meetings/clear", { method: "POST" }),
    /** Time left in the meeting (everyone checks this; the room closes when time's up). */
    time: (code: string) => request<MeetingTime>(`/chat/meetings/${encodeURIComponent(code)}/time`),
    /** What 15 / 30 / 60 more minutes cost with the people in the room now. */
    quote: (code: string, people = 0) =>
      request<{ people: number; options: { minutes: number; credits: number }[] }>(`/chat/meetings/${encodeURIComponent(code)}/extend?people=${people}`),
    extend: (code: string, minutes: number, people = 0) =>
      request<{ charged: number; credit_balance?: number; time: MeetingTime }>(`/chat/meetings/${encodeURIComponent(code)}/extend`, {
        method: "POST", body: JSON.stringify({ minutes, people }),
      }),
    pass: () => request<ChatPassInfo>("/chat/pass"),
    buyPass: () => request<{ active: boolean; expires_at: string; credit_balance: number }>("/chat/pass", { method: "POST" }),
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
};

// ── Types ────────────────────────────────────────────────────────────────────
export interface WalletInfo { credit_balance: number; lifetime_credits: number; usd_equivalent: number; }
export interface CreditTier { usd: number; credits: number; bonus: number; }
export interface Transaction { id: string; transaction_type: string; credits_delta: number; usd_equivalent?: number; description?: string; created_at: string; }
export interface Meeting {
  code: string; title: string; host_name: string; starts_at: string | null;
  guests_allowed: boolean; locked: boolean; ended: boolean; is_host: boolean; link: string;
  viewer_name: string | null;
  opens_at: string | null;
}
export interface JoinPass { url: string; token: string; identity: string; name: string; is_host: boolean; meeting: Meeting; time?: MeetingTime; }
export interface MeetingTime {
  unlimited: boolean; pass_expires_at: string | null;
  session_started_at: string | null; paid_until: string | null; seconds_left: number | null;
  grace_minutes: number; free_minutes: number; free_session: boolean | null; credits_spent: number; closed?: boolean;
}
export interface ChatPassInfo {
  active: boolean; expires_at: string | null; credits: number; days: number; free_minutes: number; free_today_available: boolean;
  bands: { up_to: number | null; credits_per_hour: number }[];
}
