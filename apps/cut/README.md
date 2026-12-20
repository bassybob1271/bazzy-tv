# Bazzy Cut

A non-destructive editor for long show recordings. It runs on the Mac that holds the recordings (the old mini, with the NAS mounted).

- **The original is never written to.** An edit is a list of cuts saved next to the recording as `<file>.bazzycut.json`. Reopen it, change it or undo it at any time.
- **Bazzy marks likely junk** (black picture, frozen picture, a minute or more of silence) in one fast pass over the key pictures: about 9 minutes for a 9-hour show. Timeline pictures, the waveform and the marks are cached in `~/Bazzy TV/cut-cache`.
- **Preview plays the edit,** skipping the cuts.
- **Export** writes a new file to an `Edits` folder beside the original, and never overwrites anything:
  - *fast*: no re-encode, and each cut lands on the nearest key frame;
  - *exact*: re-encoded with the Mac's hardware encoder, cut to the frame.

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

Keys: Space play · ←/→ 5 s (⇧ 1 min) · drag to select · I / O · X cut · click a cut, then Delete to restore it · scroll to zoom · ⌘Z undo.
