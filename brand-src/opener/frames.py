"""Bazzy TV opener: 5 s, 1920x1080, 30 fps. Writes raw RGB frames to stdout, or stills with --still t1 t2 ..."""
import sys, math
import numpy as np
from PIL import Image, ImageFilter, ImageDraw, ImageFont

W, H, FPS, DUR = 1920, 1080, 30, 5.0
SRC = Image.open(sys.argv[1]).convert("RGB")
S = SRC.size[0]

# Soft round mask: the wall texture fades into pure black at the edges.
yy, xx = np.mgrid[0:S, 0:S]
r = np.hypot(xx - S / 2, yy - S / 2) / (S / 2)
MASK = np.clip((1.04 - r) / 0.16, 0, 1) ** 1.5
base = np.asarray(SRC, dtype=np.float32) / 255.0
# Separate the neon (bright, blue/white) from the body: lit = how "tube" a pixel is.
lum = base.mean(axis=2)
blue = base[..., 2] - base[..., 0]
TUBE = np.clip((lum - 0.55) / 0.35, 0, 1) * np.clip((blue + 0.15) / 0.3, 0, 1)
TUBE = np.maximum(TUBE, np.clip((lum - 0.82) / 0.15, 0, 1))
DARK = base * (1 - TUBE[..., None] * 0.92) * 0.55   # tubes off: unlit glass, body barely lit
GLOW = np.asarray(SRC.filter(ImageFilter.GaussianBlur(28)), dtype=np.float32) / 255.0
GLOW = GLOW * (0.35 + TUBE[..., None])

# Title: BAZZY (Poppins Bold, white) + TV (Poppins Light, Bazzy blue), wide tracking, soft blue glow.
def title_layer(track):
    fb = ImageFont.truetype("/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf", 92)
    fl = ImageFont.truetype("/usr/share/fonts/truetype/google-fonts/Poppins-Light.ttf", 92)
    parts = [(c, fb, (255, 255, 255)) for c in "BAZZY"] + [(" ", fl, None)] + [(c, fl, (110, 170, 255)) for c in "TV"]
    widths = [ImageDraw.Draw(Image.new("L", (1, 1))).textlength(c, font=f) for c, f, _ in parts]
    total = sum(widths) + track * (len(parts) - 1)
    layer = Image.new("RGBA", (W, 200), (0, 0, 0, 0)); d = ImageDraw.Draw(layer)
    x = (W - total) / 2
    for (c, f, col), w in zip(parts, widths):
        if col: d.text((x, 30), c, font=f, fill=col + (255,))
        x += w + track
    glow = layer.filter(ImageFilter.GaussianBlur(14))
    g = np.asarray(glow, dtype=np.float32) / 255.0
    g[..., :3] = np.array([0.35, 0.6, 1.0]); g[..., 3] *= 0.85
    out = Image.alpha_composite(Image.fromarray((g * 255).astype(np.uint8)), layer)
    return out
TITLES = {}
def title(track):
    k = int(round(track))
    if k not in TITLES: TITLES[k] = title_layer(k)
    return TITLES[k]
T_IN, LOGO_Y = 2.25, 0.40   # title arrives; logo sits above centre to leave room

def flicker(t):
    """Neon power-on: 0 = off, 1 = fully lit."""
    if t < 0.55: return 0.0
    seq = [(0.55, 0.9), (0.62, 0.0), (0.70, 0.6), (0.74, 0.1), (0.80, 1.0), (0.86, 0.25),
           (0.92, 0.0), (1.02, 0.85), (1.06, 0.4), (1.12, 1.0)]
    v = 0.0
    for at, val in seq:
        if t >= at: v = val
    if t >= 1.12:
        v = 1.0 - 0.06 * max(0, math.sin(t * 47) * math.sin(t * 13))  # living hum
    return v

def frame(t):
    on = flicker(t)
    body = min(1.0, max(0.0, (t - 0.45) / 0.9)) * 0.55 + 0.45 * on       # body lights with the tubes
    img = DARK * (1 - on) + base * on
    img = img * (0.25 + 0.75 * body) if on < 1 else img
    hit = math.exp(-max(0.0, t - 1.12) * 2.2) if t >= 1.12 else 0.0       # bloom on the hit
    img = img + GLOW * (0.55 * on + 0.9 * hit)
    img = img * MASK[..., None]
    fade = min(1.0, max(0.0, (5.0 - t) / 0.7))                             # out to black
    fin = min(1.0, t / 0.35) if t < 0.35 else 1.0
    img = np.clip(img * fade * fin, 0, 1)
    # Slow push-in: 0.62 -> 0.70 of the frame height, eased, centred a little above the middle.
    k = min(1.0, t / DUR); ease = 1 - (1 - k) ** 2
    size = int(H * (0.58 + 0.07 * ease))
    tile = Image.fromarray((img * 255).astype(np.uint8)).resize((size, size), Image.LANCZOS)
    out = Image.new("RGB", (W, H), (0, 0, 0))
    out.paste(tile, ((W - size) // 2, int(H * LOGO_Y - size / 2)))
    if t >= T_IN:
        a = min(1.0, (t - T_IN) / 0.6); ea = 1 - (1 - a) ** 3          # ease-out
        tr = 46 - 28 * ea                                                # tracking tightens 46 -> 18 px
        lay = title(tr)
        alpha = np.asarray(lay, dtype=np.float32)
        alpha[..., 3] *= ea * fade
        lay = Image.fromarray(alpha.astype(np.uint8))
        y = int(H * 0.845 + 18 * (1 - ea)) - 100
        out.paste(lay, (0, y), lay)
    return out

if "--still" in sys.argv:
    for s in sys.argv[sys.argv.index("--still") + 1:]:
        frame(float(s)).save(f"/tmp/still_{s}.jpg", quality=90)
else:
    out = sys.stdout.buffer
    for i in range(int(DUR * FPS)):
        out.write(frame(i / FPS).tobytes())
