# Bazzy Black Switcher

Switch a Bazzy Live show's ATEM from an iPad or iPhone, from anywhere: **switcher.bazzy.tv** (also live.bazzy.tv/switcher).

```
iPad / iPhone ─▶ switcher.bazzy.tv ─▶ Bazzy API (/api/v1/switcher) ◀── this bridge ──UDP 9910──▶ ATEM
                 (the Bazzy Live site)      Redis between API workers      (Mac mini, dials out)
4K cams ──HDMI──▶ ATEM inputs 1–4        Larix phones ──▶ Bazzy Live ──▶ tiles on the switcher (monitoring)
```

- **This folder** is the bridge (Node): `server.js` talks to the ATEM with atem-connection, dials the API
  with `SWITCHER_STATION_KEY`, and still serves the original LAN page on :8080 for when the internet is down.
- **The page** is `apps/live/web/src/app/switcher`. **The relay** is `apps/video/backend/app/api/routes/switcher.py`.
- Who can switch: Bazzy admins, plus the emails in `SWITCHER_OPERATORS` (apps/video/.env).

## On the Mac mini

```bash
bash ~/"Bazzy TV/bazzy-tv/apps/live/deploy/switcher-bridge.sh"          # asks for the ATEM's IP once
bash …/switcher-bridge.sh status | logs | stop
```

It installs the bridge as a login item (launchd `tv.bazzy.switcher`), creates the station key in
apps/video/.env, and adds switcher.bazzy.tv to the Cloudflare tunnel. Auto-update restarts the bridge
when this folder changes on main.

## Try it without hardware

```bash
npm install && npm start      # practice mode: a pretend ATEM, page on http://localhost:8080
```

## Bazzy Black · Phones (no ATEM)

For bands without a $20k Blackmagic setup: 2–8 phones and someone cutting the show from an iPhone.

```
band phones (Larix) ─▶ MediaMTX live/<show>_cam1…8 ─▶ phones/mixer.py (GStreamer, Apple's video encoder) ─▶ live/<show>
                                                       cut · mix · dip · fade to black · sound pinned to one phone
```

```bash
bash ~/"Bazzy TV/bazzy-tv/apps/live/deploy/switcher-bridge.sh" phones     # once: brew installs GStreamer + ffmpeg
```

On switcher.bazzy.tv pick **Phones · Bazzy Black**, pick the show, then **📱 Phones** shows a code per
phone: scan it with the phone's Camera, Larix opens set up, press its red button. **GO LIVE** sends the
mix to the show. The 🔊 SOUND row picks which phone carries the sound (plug one into the board or put it
by the PA); "Follows picture" switches the sound with the cut. If a phone drops, the show holds its last
picture for a moment, then a "back in a moment" slate, and comes back by itself when the phone does.

Phones reach this Mac at `PHONE_RTMP_URL` (the setup fills in the Mac's Wi-Fi address). For phones on
cellular, forward port 1935 on the router to the Mac mini and set a public address there.

## ATEM inputs and phones

An ATEM only switches its HDMI/SDI inputs. Larix phones streaming to Bazzy Live show up under the ATEM
switcher's Sources → "On air on Bazzy Live now" so their tiles play, but to put a phone on air through the
ATEM its picture has to reach an ATEM input (a streaming decoder, or a Mac's HDMI out).

## NDI out (phones into a YoloBox or any NDI switcher)

Set `MIX_NDI="Bazzy Phones"` in the phones service's environment and the mixer sends the program (the phone
picked live on the switcher page, with its sound) as an NDI source of that name. `MIX_NDI_EACH=1` also
sends every phone as its own source ("Bazzy Phones 1" … "8"). Resolution follows `MIX_WIDTH`/`MIX_HEIGHT`.
Needs NDI's runtime (libndi, free from ndi.video) on the Mac; without it the mixer keeps running and
retries NDI every 10 s.
