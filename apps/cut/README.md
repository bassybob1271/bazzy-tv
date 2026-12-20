# Bazzy Cut

A non-destructive editor for long show recordings. It runs on the Mac that holds the recordings (the old mini, with the NAS mounted).

- **The original is never written to.** An edit is a list of cuts saved next to the recording as `<file>.bazzycut.json`. Reopen it, change it or undo it at any time.
- **Bazzy marks likely junk** (black picture, frozen picture, a minute or more of silence) in one fast pass over the key pictures: about 9 minutes for a 9-hour show. Timeline pictures, the waveform and the marks are cached in `~/Bazzy TV/cut-cache`.
- **Black is cut automatically** the first time a recording is opened (undoable), and there are one-click *Cut all black / frozen / silence* buttons.
- **Preview plays the edit,** skipping the cuts, at 1× to 16× (muted above 2×). Double-click the picture for full screen, Esc to come back. There's a sound panel with L/R meters, volume up to 200% and mute.
- **A smooth preview copy** (540p, a key frame every second) is made after the scan, in a hidden `.bazzycut` folder beside the recording. Joined recordings change encoder settings where runs meet; Chrome copes, but Safari only plays the sound, so the editor switches to the copy once it's ready. Exports never use it.
- **Clock times:** a `<file>.clock.json` beside the recording (`[{offset, clock, length}]`, from the timed pieces it was joined from) puts real times on the timeline and enables "go to 8:00 pm".
- **Export** writes a new file to an `Edits` folder beside the original, and never overwrites anything:
  - *fast*: no re-encode, and each cut lands on the nearest key frame;
  - *exact*: re-encoded with the Mac's hardware encoder, cut to the frame.

On the old mini it runs as the launchd service `tv.bazzy.cut` (`~/Library/LaunchAgents/tv.bazzy.cut.plist`), listening on this Mac and its Tailscale address. The log is `~/Library/Logs/bazzy-cut.log`.

## Run

```
node server.js                # http://127.0.0.1:8090
```

| Env | Default | |
|---|---|---|
| `CUT_LIBRARY` | `/Volumes/Greenhouse (Not LFTG)/Bazzy Live` | folders to list, separated by `:` |
| `CUT_HOST` | `127.0.0.1` | addresses to listen on, comma-separated (e.g. `127.0.0.1,<tailscale ip>`) |
| `CUT_PORT` | `8090` | |
| `CUT_CACHE` | `~/Bazzy TV/cut-cache` | |

There are no npm dependencies: it needs Node, plus ffmpeg and ffprobe (Homebrew).

Keys: Space play · J / K / L and 1–5 speed · M mute · ←/→ 5 s (⇧ 1 min) · drag to select · I / O · X cut · click a cut, then Delete to restore it · scroll to zoom · ⌘Z undo.
