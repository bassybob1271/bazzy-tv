/**
 * Bazzy Music — the player. One queue for the whole site; the bar at the bottom plays it.
 *
 * Signed in: pressing play on a song calls /play, which charges its price (replays are free for 24 hours,
 * bought songs and the artist's own songs are always free) and returns the full song.
 * Signed out: a free preview of the first seconds, then a prompt to join.
 */
import { create } from "zustand";
import { api, ApiError, ArtistCard, Track } from "@/lib/api";
import { useStore } from "@/store/useStore";

export interface QueueItem {
  track: Track;
  artist: ArtistCard;
  artwork: string | null;
  releaseTitle: string;
}

interface PlayerState {
  queue: QueueItem[];
  index: number;
  src: string | null;
  previewSeconds: number | null; // set while playing a preview
  loading: boolean;
  playing: boolean;
  error: string | null;
  notice: string | null;
  /** Ask before the first paid listen in this browser. */
  pendingCharge: { item: QueueItem; queue: QueueItem[]; index: number } | null;
  playQueue: (queue: QueueItem[], index: number, confirmed?: boolean) => Promise<void>;
  confirmCharge: (remember: boolean) => void;
  cancelCharge: () => void;
  next: () => void;
  prev: () => void;
  setPlaying: (p: boolean) => void;
  clearNotice: () => void;
}

const OK_KEY = "bm_pay_ok";

export const usePlayer = create<PlayerState>((set, get) => ({
  queue: [],
  index: 0,
  src: null,
  previewSeconds: null,
  loading: false,
  playing: false,
  error: null,
  notice: null,
  pendingCharge: null,

  playQueue: async (queue, index, confirmed = false) => {
    const item = queue[index];
    if (!item) return;
    const { isAuthenticated, fetchWallet } = useStore.getState();
    set({ error: null, notice: null });
    if (!item.track.has_audio) {
      set({ error: "This song isn't uploaded yet." });
      return;
    }
    const k = item.track.access?.kind;
    const free = k === "owner" || k === "buy" || k === "play" || item.track.play_credits === 0;
    // First paid listen in this browser: say what it costs, once.
    if (isAuthenticated && !free && !confirmed) {
      let ok = false;
      try { ok = localStorage.getItem(OK_KEY) === "1"; } catch {}
      if (!ok) {
        set({ pendingCharge: { item, queue, index } });
        return;
      }
    }
    set({ queue, index, loading: true, playing: false, src: null });
    try {
      if (isAuthenticated) {
        const r = await api.music.play(item.track.id);
        const q = [...get().queue];
        if (q[index]?.track.id === item.track.id) {
          q[index] = { ...item, track: { ...item.track, access: { kind: (r.access as any) || "play", expires_at: r.expires_at ?? undefined } } };
        }
        set({ queue: q, src: r.url, previewSeconds: null, loading: false, playing: true,
              notice: r.charged ? `${r.charged} credits · replays free for 24 hours` : null });
        if (r.charged) fetchWallet();
      } else {
        const p = await api.music.preview(item.track.id);
        set({ src: p.url, previewSeconds: p.preview_seconds, loading: false, playing: true });
      }
    } catch (e) {
      const err = e as ApiError;
      set({ loading: false, playing: false, error: err.status === 402 ? "Not enough credits for this song." : err.message });
    }
  },

  confirmCharge: (remember) => {
    const p = get().pendingCharge;
    if (!p) return;
    if (remember) {
      try { localStorage.setItem(OK_KEY, "1"); } catch {}
    }
    set({ pendingCharge: null });
    get().playQueue(p.queue, p.index, true);
  },
  cancelCharge: () => set({ pendingCharge: null }),

  next: () => {
    const { queue, index } = get();
    if (index + 1 < queue.length) get().playQueue(queue, index + 1);
    else set({ playing: false });
  },
  prev: () => {
    const { queue, index } = get();
    if (index > 0) get().playQueue(queue, index - 1);
  },
  setPlaying: (p) => set({ playing: p }),
  clearNotice: () => set({ notice: null, error: null }),
}));

export function fmtTime(sec?: number | null) {
  if (!sec || !isFinite(sec)) return "–:––";
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
