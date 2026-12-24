# BazzyBox Publish & Live Replays — build spec

_As of 2026-12-17 · Bassy Bob_

## Overview

BazzyBox gets a Publish button that sends songs to Bazzy Music and concert videos to a new Live Concerts category on Bazzy TV. Every Bazzy Live show saves to the band's BazzyBox automatically. The replay is available the moment the stream ends.

Decisions locked in:

- Publishing never copies files: a listing points to the file already in the creator's B2 bucket.
- Live Concerts is its own category on Bazzy TV, separate from Films.
- Every Bazzy Live show saves automatically by default; the band can erase it at any time.
- Replays go live as soon as possible after the show ends, with no export or processing wait for the band.

## Publish button in BazzyBox (`apps/box`)

A **Publish** button appears on every audio file, video file and Mazzy playlist in BazzyBox. It opens one sheet with three destinations.

| Destination | Accepts | Opens | Goes live when |
| --- | --- | --- | --- |
| Bazzy Music (`apps/music`) | Songs, Mazzy playlists, music videos | Song input card: ISRC, publishing splits, copyright, credits, artwork | Master and publishing rights are set |
| Bazzy TV · Live Concerts (`apps/video`) | Recorded Bazzy Live shows, concert films | Show card: artist, venue, date, setlist, collaborator splits | The band taps Publish |
| Bazzy TV · Films (`apps/video`) | Feature and short films | Existing rent/buy listing flow | Splits and pricing are set |

- Fields fill in automatically from whatever BazzyBox and Mazzy already know about the file.
- Every listing has **Unpublish**; the file stays in BazzyBox either way.
- One file can be published to more than one destination, for example a concert on Live Concerts and its songs on Bazzy Music.

## Live Concerts category on Bazzy TV

Live Concerts is a top-level category on Bazzy TV, with its own row on the bazzy.tv home page.

- Filters: artist, venue (The Greenhouse first), date, genre.
- Each listing shows the venue and date, and links to the artist's Bazzy Music page.
- Priced in fractional credits, like films; payouts follow the show's collaborator splits.
- **One listing for both sites.** A show published to Live Concerts also appears on Bazzy Live under Previous Livestreams. Both play the same files on B2 (`titles/<id>/`); nothing is uploaded or stored twice, and removing it takes it off both.
- Built so venue channels (white-label pages per venue brand) can be added on top later.

## Bazzy Live shows save automatically (`apps/live`)

When a Bazzy Live stream ends, the recording saves to the band's BazzyBox without anyone doing anything.

1. The stream ends and the recording finalizes from the ingest server.
2. The file lands in the band's BazzyBox under **Live Shows**, named `Artist – Venue – YYYY-MM-DD`.
3. The replay link is live immediately for everyone with replay access.
4. The band gets a one-tap prompt: **Publish to Live Concerts**, **Keep private** or **Erase**.
5. Erase deletes the file, takes down any listing and replay, and lowers the band's storage bill.

New recordings get a 30-day free hold before they count against BazzyBox storage credits.

## Instant replays: access rules

The replay can be watched as soon as the stream ends. The live recording itself plays as the replay, with no wait for re-encoding.

| Who | Access | How long |
| --- | --- | --- |
| Ticket holders | Included with the stream ticket | Replay window (length to be decided) |
| Band's private-link guests (friends, family) | Share link from BazzyBox | Until the band revokes it |
| Everyone in the show's splits (band, venue, producers) | Automatic | Permanent |
| Public | Only after the band publishes to Live Concerts | While listed |

- Private links work even when the show is set to Keep private.
- Ticket buyers get a push notification or email with the replay link as soon as the show ends.

## Data model and storage

Files stay in the creator's Backblaze B2 bucket. Publishing only creates records that point to them.

| Record | Key fields |
| --- | --- |
| `listing` | id, file_id, destination (music / live_concerts / films), status (draft, live, unpublished), price_credits, created_at |
| `live_show` | id, stream_id, artist_id, venue, date, recording_file_id, replay_window_ends_at, splits_id |
| `replay_access` | show_id, member_id or share_token, role (ticket, guest, crew), expires_at |
| `storage_hold` | file_id, free_until (recorded_at + 30 days) |

- Replays will be delivered through Bunny, like the live streams. **Bunny setup is scheduled for 2026-12-18.** Until then, build the replay player against B2 directly and switch the source URL to Bunny when it is ready.
- Erase removes the B2 object, all of the file's listings and all replay_access rows for that file.

## Open questions

- [ ] Replay window for ticket holders: one fixed length (e.g. 72 hours) or set by each band?
- [ ] Confirm the 30-day free storage hold for new recordings.
- [ ] Can guests on a private replay link watch without a Bazzy account?
