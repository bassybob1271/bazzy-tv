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

## Phones as inputs

An ATEM only switches its HDMI/SDI inputs. Larix phones streaming to Bazzy Live show up under
Sources → "On air on Bazzy Live now", so their tiles play here, but to put a phone *on air* its picture
also has to reach an ATEM input (a streaming decoder, or the Mac mini's HDMI out). Next: a phones-only
mode for bands without an ATEM, mixing the Larix streams on the Mac mini.
