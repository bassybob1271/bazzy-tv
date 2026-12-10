/**
 * Bazzy Music — the listener's own playlists, shared by every "+ Playlist" button on the site.
 */
import { create } from "zustand";
import { api, PlaylistCard } from "@/lib/api";

interface PlaylistsState {
  mine: PlaylistCard[] | null;
  load: (force?: boolean) => Promise<void>;
  create: (name: string, trackIds?: string[]) => Promise<PlaylistCard>;
  toggle: (playlistId: string, trackId: string) => Promise<boolean>; // true = now on the playlist
  clear: () => void;
}

export const usePlaylists = create<PlaylistsState>((set, get) => ({
  mine: null,
  load: async (force = false) => {
    if (get().mine && !force) return;
    set({ mine: await api.music.playlists() });
  },
  create: async (name, trackIds = []) => {
    const p = await api.music.createPlaylist({ name, track_ids: trackIds });
    const card: PlaylistCard = { ...p, track_ids: p.items.map((i) => i.track.id) };
    set({ mine: [card, ...(get().mine ?? [])] });
    return card;
  },
  toggle: async (playlistId, trackId) => {
    const p = get().mine?.find((x) => x.id === playlistId);
    const on = !!p?.track_ids?.includes(trackId);
    if (on) await api.music.removeFromPlaylist(playlistId, trackId);
    else await api.music.addToPlaylist(playlistId, trackId);
    set({
      mine: (get().mine ?? []).map((x) => x.id !== playlistId ? x : {
        ...x,
        track_ids: on ? (x.track_ids ?? []).filter((t) => t !== trackId) : [...(x.track_ids ?? []), trackId],
        song_count: x.song_count + (on ? -1 : 1),
      }),
    });
    return !on;
  },
  clear: () => set({ mine: null }),
}));
