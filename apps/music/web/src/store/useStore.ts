/**
 * Bazzy Music — Zustand global store
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api, WalletInfo } from "@/lib/api";
import { usePlaylists } from "@/store/usePlaylists";

interface AuthState {
  token: string | null;
  userId: string | null;
  role: string | null;
  displayName: string | null;
  isAuthenticated: boolean;
  login: (token: string, userId: string, role: string) => void;
  logout: () => void;
}

interface WalletState {
  wallet: WalletInfo | null;
  fetchWallet: () => Promise<void>;
}

interface BazzyStore extends AuthState, WalletState {
  hydrated: boolean;   // true once the saved session has loaded from localStorage
  setHydrated: (v: boolean) => void;
}

/** Shared "signed in somewhere on Bazzy" marker on .bazzy.tv (no account data), read by the other sites. */
function setMemberMarker(on: boolean) {
  if (typeof document === "undefined") return;
  const host = location.hostname;
  if (host !== "bazzy.tv" && !host.endsWith(".bazzy.tv")) return;
  document.cookie = on
    ? "bazzy_member=music; Domain=.bazzy.tv; Path=/; Max-Age=31536000; SameSite=Lax; Secure"
    : "bazzy_member=; Domain=.bazzy.tv; Path=/; Max-Age=0; SameSite=Lax; Secure";
}

export const useStore = create<BazzyStore>()(
  persist(
    (set, get) => ({
      hydrated: false,
      setHydrated: (v) => set({ hydrated: v }),

      // Auth
      token: null, userId: null, role: null, displayName: null,
      isAuthenticated: false,

      login: (token, userId, role) => {
        localStorage.setItem("bm_token", token);
        setMemberMarker(true);
        set({ token, userId, role, isAuthenticated: true });
      },
      logout: () => {
        localStorage.removeItem("bm_token");
        setMemberMarker(false);
        usePlaylists.getState().clear();
        set({ token: null, userId: null, role: null, isAuthenticated: false, wallet: null });
      },

      // Wallet
      wallet: null,
      fetchWallet: async () => {
        if (!get().isAuthenticated) return;
        try {
          const w = await api.wallet.get();
          set({ wallet: w });
        } catch {}
      },

    }),
    {
      name: "bazzy-music-store",
      partialize: (s) => ({ token: s.token, userId: s.userId, role: s.role, isAuthenticated: s.isAuthenticated }),
      onRehydrateStorage: () => (state) => state?.setHydrated(true),
    }
  )
);
