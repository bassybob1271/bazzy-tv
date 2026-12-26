# Bazzy Music

**music.bazzy.tv**: artists release finished music; fans listen with the one Bazzy wallet, and every listen pays
everyone on the record the moment it happens. Same account, wallet, sign-in and storage as Bazzy TV, Bazzy Live,
BazzyBox and Bazzy Chat.

| Folder | What |
|---|---|
| `web/` | The Bazzy Music site (Next.js): home, artist pages, release pages, videos & concerts, My music, artist studio |
| `apps/video/backend/app/api/routes/music.py` | Music API: artist pages, releases, songs, credits, publishing, reviews, videos, listens, purchases, Mazzy import |
| `apps/video/backend/tests/test_music.py` | Tests: pages, uploads, paying per listen, splits, Mazzy import |

## What's on an artist page (carried over from the original Bazzy TV build)

- **Expanded credits** under every song: artists, musicians, producers, engineers, writers
- **Publishing** per song: writer/publisher, publishing company, PRO (ASCAP, BMI…), IPI number, share
- **Splits** per song: who's paid from every listen (names, roles and percentages; emails stay private)
- **Team** dropdown: booking agent, management, lawyer, touring agent, publicist, label…
- **Reviews** dropdown: recent press on singles and albums, with links to the full reviews
- **Links** dropdown: Instagram, TikTok, YouTube, X, Spotify, Apple Music, Bandcamp, SoundCloud, website…
- **Videos & concerts**: music videos (YouTube, Vimeo, .mp4, .m3u8), plus the artist's Bazzy Live shows, added on their own
  (a free preview while on air, then tickets or the replay on Bazzy Live)

## Credits link to people on Bazzy

In the studio, each credit can carry an email (optional, private). If it belongs to a Bazzy member, their name in
the song's **Credits** dropdown becomes a link. It opens a card to reach them the way they chose under
**My music → When you're in a song's credits**: a private message (the default), their email shown, or no contact.

Messages are anonymous both ways: Bazzy emails them on, neither side ever sees the other's address, and each email
has a "Reply privately" link (`music.bazzy.tv/reply?t=…`, no sign-in, valid 60 days) that keeps the conversation
going the same way. Starting a conversation needs a sign-in.

Limits so well-known people aren't swamped (they count new conversations only; replies always get through):
- each member picks how many new messages a day they take: 3, 10 (default) or 25. Once reached, their link says to try tomorrow;
- one new message a day from the same person to the same person;
- each sender can start 10 conversations a day;
- a reply link allows 20 messages an hour, so a leaked link can't be used to flood anyone.

Colleagues who join later: a credit saved with someone's email turns into a link by itself as soon as they sign up
and confirm that address (or sign in with Google/Apple). A credit with only a name is matched to Bazzy members with
that name, but never linked automatically: the artist sees "People from your credits are on Bazzy" in the studio
and confirms "That's them" (or "Not them"). Either way the link stands in for the colleague's email.

## Messages and work inquiries (like LinkedIn messages)

`music.bazzy.tv/messages`: every conversation in one inbox, with an unread badge on **Messages** in the menu.
From a blue name in a song's credits you can send a **Message** or a **Hire / book** request (with a subject);
work inquiries are tagged in both inboxes. Writing back in a conversation the other person started is a reply
(no daily limits). Messages are also emailed with the private reply link, except to demo people.

**Demo:** every invented player, producer, engineer and writer in the demo catalog is a member (77 people, password
`bazzydemo`, email `first.last@demo.bazzy.tv`, e.g. `dorian.batiste@demo.bazzy.tv`), and their credits are blue links.
Most take private messages; the producers and mastering engineers take 3 a day; Nia Broussard, Tess Marlow and
Kai Morales show their email; Imogen Price and Remy Guidry take none. `demo@bazzy.tv` starts with an answered work
inquiry. To try both sides: sign in as `demo@bazzy.tv`, hire someone from a song's credits, then sign in as them.

## Listener playlists

Anyone signed in can make playlists: **+** next to any song (release pages, My music, other people's playlists),
or **My music → Your playlists**. A playlist is private until its owner taps **Share**, which makes it open to anyone
with the link (`music.bazzy.tv/p/<id>`). Owners rename, describe, reorder, remove songs and delete. Playing from a
playlist charges and pays exactly like playing the song anywhere else; songs that get unpublished drop out of view.
Up to 200 playlists of 1,000 songs each.

## Money

One wallet, 1 credit = $0.01. Nothing renews.

| | Default | Notes |
|---|---|---|
| Preview | free | first 30 seconds (`MUSIC_PREVIEW_SEC`), no account needed |
| Listen | ◈ 3 ($0.03) | the whole song; replays free for 24 hours. Artist sets 0–100 per song, fractions allowed |
| Keep it | ◈ 99 ($0.99) | forever. Artist sets 0–5,000 per song |

Credits are kept to the **millicredit** (0.001 credit, a thousandth of a cent) across the wallet, earnings
and splits. The creator share is the same as films and Bazzy Live tickets (3% + 7% fees off the top, 80% of
the rest): a 3-credit listen pays the artist **2.16**, in the same transaction as the listen. It goes to the
song's split sheet (`app: "music"`, `source_ref: <song id>`) if it has one, otherwise to the artist; a ten-way
split pays 0.216 to each person. Artists can price a listen in fractions too (1.5 = 1½¢). Cuts land in Bazzy
earnings: spend them from the wallet, or cash out with Stripe Connect on Bazzy TV. Payouts move whole cents;
the fraction of a cent stays in earnings until it adds up. Collaborators not on Bazzy get an email and their
cut waits for them.

## Bring your catalog

Studio → Releases: drop in folders (or pick songs on a phone) and get draft releases back.
- Files go up in 4 MB pieces (`PUT /music/catalog/uploads/{id}?offset=`), then `POST /music/catalog/songs` makes the song.
  Unfinished uploads are cleared after a day.
- The release comes from the title the artist typed, then the file's album tag, then its folder ("CD 1" folders join the
  album above), then the song title. Title, track order, date, label, UPC, ISRC, ℗/©, credits and the cover are read from
  the file with ffprobe (`app/services/song_tags.py`). A year with no day becomes January 1.
- Only drafts are added to, never a published release. The same song (ISRC, or title and length) on a release of the same
  name is skipped, so an import that stopped can simply be run again.
- The artist must tick that they own the recordings; files tagged with another artist's name are pointed out.
- **Credit the whole release** (`POST /music/releases/{id}/credits`) adds people, ℗/© and the master owner to every song
  without changing anything already filled in. Publishing shares and splits stay song by song.
- Not included: Spotify (it can't hand over audio), playlists, and songwriter lookup (MusicBrainz needs a commercial agreement).

## Pushing a release from Mazzy

In BazzyBox, sequence the release as a Mazzy playlist with its cover, and turn on its share link. In the studio,
choose **New release → From Mazzy** and paste the link. The songs (audio only; videos stay in Mazzy) copy over in
order, the cover becomes the artwork, and the release waits as a draft for credits, publishing and splits.
Only links on `MAZZY_HOSTS` (box.bazzy.tv, box.bazzy.io) are accepted.

Faster: in Mazzy, tick **Release ready**, then **Send to Bazzy Music**. BazzyBox turns on the share link and opens
`music.bazzy.tv/studio?mazzy=<link>&title=<name>&kind=single|ep|album`; the studio fills in the form (signing in
first if needed keeps the link) and the artist taps **Bring it over**. The type is BazzyBox's guess from the number
of songs and can be changed.

## Files

Songs and artwork go to Backblaze B2 (the `B2_BUCKET`, under `music/<artist>/…`) and play from short-lived
presigned links. Without B2 keys they go to `MUSIC_LOCAL_DIR` and play from signed links on the API.

## Switching it on (Mac mini)

1. Merge to `main`. Auto-update rebuilds everything because `docker-compose.yml` changed, which starts `music-web` on port **3003**.
2. In `apps/video/.env`: `MUSIC_SITE_URL=https://music.bazzy.tv` (compose sets this by default).
3. Cloudflare tunnel: on the mini run `curl -fsSL https://raw.githubusercontent.com/bassybob1271/bazzy-tv/main/apps/video/deploy/mac-mini/music-on-bazzy-tv.sh | bash` (adds `music.bazzy.tv → :3003` and its DNS record).
4. In `apps/hub/index.html`, flip `music.open` to `true` so the homepage door says **Open**.

## Not done yet

- Previews stop at 30 seconds in the player, but the preview link is the full file. To lock that down, cut a
  30-second preview file at upload (ffmpeg is in the API image).
- Songs stream as the uploaded file (WAV/FLAC can be large). A transcode to AAC/Opus for streaming, keeping the master, is the next step.
- BazzyBox's header (Stowage repo) needs the Music link (`https://music.bazzy.tv`, label "Music").

## Rights holders are paid first

Every listen and purchase pays the song's rights holders directly, at the moment of the sale, with nobody in
the middle: the **publishing side** (15% of the creator share by default; the artist sets it per song in the
studio) goes to the song's publishers by their percentages, then the **master side** goes to the song's split
sheet (or the artist). Publishers are paid automatically once each has an email and the shares add up to 100%;
anyone not on Bazzy yet has their cut held under their email until they join. A song the artist wrote and
publishes keeps it all.

## Sync licensing ("Sync this song")

The button shows on songs with the master owner, ISRC and publishing (with emails) filled in.
`music.bazzy.tv/sync` lists every request; `/sync/<id>` is one deal.

1. **Query:** the client says what it's for (project, use, media, territory, term). No price.
2. **Response:** the artist says they're interested, or passes.
3. **Offer:** the client offers a fee in credits, **held** from their wallet. The artist can counter; the client accepts or offers again.
4. **Approvals:** once a price is agreed, every master and publishing holder approves (the artist already has).
5. **Licensed:** the fee's creator share is paid out (master side 50% by default, by the song's split; publishing side by
   the publishing shares). The client gets the license (printable), the cue sheet and the master download.

Anyone can walk away before it's licensed; held credits go straight back. API: `app/api/routes/music_sync.py`.

## Fans & tours (artist studio → Fans & tours)

- **Heat map:** listens by city, with listener counts on hover, what each city has earned, and "want a show" votes;
  a live counter of credits under the map. Locations come from Cloudflare's visitor-location headers, rounded to the
  city: turn on **Rules → Settings → Managed Transforms → "Add visitor location headers"** for bazzy.tv in Cloudflare,
  or no cities show up.
- **Message your listeners:** pick a radius (100 miles and up) or everywhere, or one song's listeners. Goes to their
  Bazzy inbox only (never email), two a week. Listeners can mute one artist, report a message, or turn them all off in My music.
- **"Should I tour your city?":** a one-tap "Come to my city" vote (`/tour/<id>`).
- **Tour presales:** fans commit credits (held). Goal met by the deadline: the show is on and the artist is paid.
  Missed: everyone is refunded automatically (`/presale/<id>`). API: `app/api/routes/music_fans.py`.

### Fan messages are one-way (no inbox floods)

An artist's message to their listeners works like a broadcast channel. Fans answer with a one-tap reaction
(❤️ 🔥 🙌, shown to the artist as totals) or "Come to my city". Only when the artist ticks **Let fans reply**
can each fan send **one** reply of up to 300 characters. Replies go to the **Fan replies** folder under
Fans & tours, never the inbox, sorted **superfans first** (by what each fan has spent on the artist's music)
with a star to mark the ones to answer. The artist's own broadcasts don't show in their inbox, and a fan
writing back in the thread goes through the normal daily contact limits.

### Stay in touch and My fans

Fans are anonymous until they say otherwise, artist by artist. **Stay in touch** (artist page, after buying a song, or the
show link and QR code, `/a/<slug>?stay=show`) offers email, texts (through Bazzy), or both; both boxes start unticked.

- Each yes is a row in `music_fan_consents`: the exact words shown, the address or number, where, when, and when it ended.
  Changing the words means changing `WORDING_VERSION` in `music_contacts.py`.
- **My fans** (studio) lists fans with a live yes, with a CSV export. Only the artist and their full-access team can open
  it; Bazzy staff can't. Demo artists never receive a real fan's details, because their logins are public.
- Only confirmed emails can be shared. Changing a mobile ends its text opt-ins.
- **Artists never see a mobile number,** only that a fan gets texts. Carriers reject programs that pass numbers or text
  consent to anyone else, even with permission. Don't add the number back to the list, the CSV or search.
- **Texts aren't sent yet.** The opt-in is live.
- Cities with fewer than `MUSIC_MAP_MIN_LISTENERS` (10) listeners never show on the heat map.
- Fan messages may link only to Bazzy and known music, ticket and social sites (`MUSIC_LINK_HOSTS` adds more). An artist is
  paused when, in a week, 3+ fans (and 1% of those reached) report them or 10+ (and 5%) mute them; staff can lift it.

### Sign-up and the waitlist

**bazzy.tv/list** (`apps/hub/list`) is the short "Get on the list" page for Instagram: name, email, optional mobile and an
unticked texts box, no sign-in. It fills the same list as `/waitlist`. `?from=story` on the link is saved as where they came
from. Staff download the list from Admin → Platform; only rows with "Agreed to texts: yes" may be texted.

Google/Apple first, then email with an optional mobile. New Google/Apple members are asked for a mobile once (`/welcome`).
The welcome email goes out when the email is confirmed. `/waitlist` collects people before launch; staff send invites from
Admin → Platform. `MUSIC_WAITLIST_ONLY=true` in the server's `.env` puts the waitlist in place of Bazzy Music sign-up.

## VIP (an artist's besties)

Fans are anonymous by default; the artist lets VIPs in (Studio → **VIP & shows**):

- **Codes:** personal codes (one use, `VIP-XXXX-XXXX`) or a shared code for a group (`GREENHOUSE-7K2Q`, with a cap and
  an expiry). Fans enter them on the artist's page. **Superfans** (who've spent ◈100+ on the artist) are suggested;
  the artist taps **Make VIP**.
- **A direct line:** VIPs message the artist straight from their page or the inbox (a **★ VIP** tab), two-way, emails
  private. Up to 5 a day each (artist can change it), **Pause VIP messages**, **Remove**.
- **Show mode:** the artist starts it at the show, or whoever is switching taps **★ SHOW MODE** on
  switcher.bazzy.tv, which appears while the stream is rolling. VIPs **request songs** (from the catalog or typed) and ask to
  **meet after the show**. The **stage screen** (`/stage`, for a phone or iPad by the monitors) stacks requests by
  song with **Played / Not tonight** (requesters hear back) and lists meet requests. An accepted VIP gets a
  **one-night QR pass** (`/pass/<token>`); the door scans it and admits with tonight's 4-digit door code (on the
  stage screen). Passes stop working when the show ends. All free.

## Admin: artists, their teams, and Bazzy staff

**Admin** in the menu shows only for industry. Fans never see it.

- **The artist** (owns the page): everything, plus the **Team** tab.
- **Their team**: the artist adds people by email with a role and access. **Full admin**: everything but the team,
  splits and payouts. **Shows & fans**: heat map, fan messages, presales, VIP, stage screen. **Sync**: heat map
  and sync deals. The invite links itself when they sign up or sign in with that email confirmed (Google/Apple
  count). Someone working for several artists picks which one at the top of Admin.
- **Bazzy staff** (the upper-level team): accounts with the admin role, or emails in `BAZZY_STAFF_EMAILS` on the
  server (comma-separated, set in the server's `.env`, never in the repo). They get a **Platform** overview (every
  artist's numbers and the totals) and can open any artist's back end.

## Bazzy for Labels

A label or distributor applies at `/label`; Bazzy staff approve it under Studio → Platform. It then offers artists a deal: the split, what it
covers (everything the label releases for them, one release or one song) and the songwriters' share that comes off the top. Nothing about the
money changes until the artist accepts at `/label/offers` from their own confirmed account. For an artist who isn't on Bazzy yet, the label can
prepare a page of drafts that becomes the artist's when they accept.

- Rules: `apps/video/backend/app/services/labels.py`. Endpoints: `app/api/routes/music_labels.py`. Tests: `tests/test_music_labels.py`.
- A sale pays publishers, then the label, then the artist (whose own split sheet divides the artist's part).
- Under a deal the publishing share is fixed, the label sets the price and releases or removes the music, and the artist's other music is untouched.
- A label is listed as master owner and approves sync licenses. A distributor isn't, and only shares listens and purchases.
- Suspended labels' shares wait and are paid if they're reinstated. Artists are paid throughout.
- Not here: advances and recoupment, a label and a distributor on the same recording, and tax or legal documents.

## Songwriter check

A release can go out only when every song on it is confirmed as **fully owned**: the artist wrote all of it, owns all of it, and lets Bazzy
stream and sell it. "Someone else is involved" keeps it a draft, and takes it down if it's already out. Each answer is stored on the song with
who gave it, when, and the wording version (`SONGWRITING_TERMS`, in both `web/src/lib/terms.ts` and `routes/music.py`). A label can't overrule
an artist who says someone else is involved. Songs that were out before the check are marked `earlier` and stay up.
