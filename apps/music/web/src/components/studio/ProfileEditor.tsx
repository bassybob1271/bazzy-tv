"use client";
import { useState } from "react";
import { api, ArtistIn, ArtistPage, MusicConfig, Rep } from "@/lib/api";
import { Btn, Card, Field, inputCls, RowsEditor } from "./ui";

const SOCIAL_LABEL: Record<string, string> = {
  instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", x: "X (Twitter)", facebook: "Facebook", threads: "Threads",
  spotify: "Spotify", apple_music: "Apple Music", bandcamp: "Bandcamp", soundcloud: "SoundCloud", website: "Website",
};

export function ProfileEditor({ artist, suggested, cfg, onSaved }: {
  artist: ArtistPage | null; suggested?: string; cfg: MusicConfig; onSaved: () => void;
}) {
  const [f, setF] = useState<ArtistIn>({
    name: artist?.name ?? suggested ?? "", slug: artist?.slug ?? "", tagline: artist?.tagline ?? "", bio: artist?.bio ?? "",
    hometown: artist?.hometown ?? "", genres: artist?.genres ?? [], socials: artist?.socials ?? {},
    representation: artist?.representation ?? [], is_published: artist?.is_published ?? false,
  });
  const [genres, setGenres] = useState((artist?.genres ?? []).join(", "));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  async function save(publish?: boolean) {
    setSaving(true);
    setMsg("");
    try {
      await api.music.saveArtist({
        ...f, slug: f.slug || undefined, is_published: publish ?? f.is_published,
        genres: genres.split(",").map((g) => g.trim()).filter(Boolean),
        representation: f.representation.filter((r) => r.name.trim() && r.role.trim()),
      });
      if (publish !== undefined) setF({ ...f, is_published: publish });
      setMsg("Saved");
      onSaved();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function upload(which: "photo" | "banner", file?: File) {
    if (!file) return;
    try {
      await api.music.artistImage(which, file);
      onSaved();
    } catch (e: any) {
      alert(e.message);
    }
  }

  return (
    <div className="space-y-6">
      <Card title="Artist page" sub={artist ? `music.bazzy.tv/a/${artist.slug}` : "Set up your page to start releasing."}
            right={artist && (
              <span className={`text-xs rounded-full px-3 py-1 ${f.is_published ? "bg-[#3DCC7E]/15 text-[#3DCC7E]" : "bg-white/10 text-[#A0A8C0]"}`}>
                {f.is_published ? "Public" : "Hidden"}
              </span>
            )}>
        <div className="grid md:grid-cols-2 gap-4">
          <Field label="Artist or band name"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Page address" hint="music.bazzy.tv/a/…"><input className={inputCls} value={f.slug} placeholder="your-name" onChange={(e) => setF({ ...f, slug: e.target.value })} /></Field>
          <Field label="Tagline"><input className={inputCls} value={f.tagline} maxLength={300} onChange={(e) => setF({ ...f, tagline: e.target.value })} /></Field>
          <Field label="Hometown"><input className={inputCls} value={f.hometown} onChange={(e) => setF({ ...f, hometown: e.target.value })} /></Field>
          <Field label="Genres" hint="Separate with commas"><input className={inputCls} value={genres} onChange={(e) => setGenres(e.target.value)} /></Field>
          {artist && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Photo"><input type="file" accept="image/jpeg,image/png,image/webp" className="text-xs" onChange={(e) => upload("photo", e.target.files?.[0])} /></Field>
              <Field label="Banner (photo or a short muted video loop)"><input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" className="text-xs" onChange={(e) => upload("banner", e.target.files?.[0])} /></Field>
            </div>
          )}
        </div>
        <div className="mt-4">
          <Field label="Bio"><textarea className={`${inputCls} min-h-[120px]`} value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} /></Field>
        </div>
      </Card>

      <Card title="Team" sub="Booking agent, management, lawyer, touring agent… shown under “Team” on your page.">
        <datalist id="rep-roles">{cfg.rep_roles.map((r) => <option key={r} value={r} />)}</datalist>
        <RowsEditor<Rep>
          rows={f.representation} setRows={(r) => setF({ ...f, representation: r })}
          blank={{ role: "", name: "", company: "", email: "", phone: "", territory: "" }} addLabel="Add someone"
          cols={[
            { key: "role", placeholder: "Role", width: "md:w-40", list: "rep-roles" },
            { key: "name", placeholder: "Name" },
            { key: "company", placeholder: "Company" },
            { key: "email", placeholder: "Email", type: "email" },
            { key: "phone", placeholder: "Phone", width: "md:w-32" },
            { key: "territory", placeholder: "Territory", width: "md:w-28" },
          ]}
        />
      </Card>

      <Card title="Links" sub="Every account fans can follow. Shown under “Links”.">
        <div className="grid md:grid-cols-2 gap-3">
          {cfg.socials.map((k) => (
            <Field key={k} label={SOCIAL_LABEL[k] ?? k}>
              <input className={inputCls} value={f.socials[k] ?? ""} placeholder="https://…"
                     onChange={(e) => setF({ ...f, socials: { ...f.socials, [k]: e.target.value } })} />
            </Field>
          ))}
        </div>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Btn onClick={() => save()} disabled={saving || !f.name.trim()}>{saving ? "Saving…" : artist ? "Save" : "Create my page"}</Btn>
        {artist && (f.is_published
          ? <Btn kind="ghost" onClick={() => save(false)}>Hide page</Btn>
          : <Btn kind="ghost" onClick={() => save(true)}>Make page public</Btn>)}
        {artist && <a href={`/a/${artist.slug}`} className="text-sm text-[#A0A8C0] hover:text-white underline">View page</a>}
        {msg && <span className={`text-sm ${msg === "Saved" ? "text-[#3DCC7E]" : "text-[#FF8C8C]"}`}>{msg}</span>}
      </div>
    </div>
  );
}
