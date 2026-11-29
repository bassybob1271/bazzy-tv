"""Original synth score for the 5 s Bazzy opener: riser into a hit when the neon lights (1.12 s), long tail.
Writes 48 kHz 24-bit stereo WAV to argv[1]."""
import sys
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt

SR, DUR = 48000, 5.0
n = int(SR * DUR); t = np.arange(n) / SR
rng = np.random.default_rng(42)
HIT = 1.12

def saw(f, phase=0.0):
    ph = np.cumsum(f) / SR + phase
    return 2 * (ph % 1) - 1

def env(a, d, start, length=None):
    e = np.zeros(n); s = int(start * SR)
    seg = t[s:] - start
    e[s:] = np.minimum(1, seg / max(a, 1e-4)) * np.exp(-seg / d)
    return e

def lowpass_sweep(x, f0, f1, t0, t1, steps=64):
    """Block-wise lowpass whose cutoff glides from f0 to f1 between t0 and t1."""
    out = np.zeros_like(x); edges = np.linspace(0, n, steps + 1).astype(int)
    zi = None
    for a, b in zip(edges[:-1], edges[1:]):
        tm = (a + b) / 2 / SR
        k = np.clip((tm - t0) / (t1 - t0), 0, 1)
        fc = f0 * (f1 / f0) ** (k ** 1.6)
        sos = butter(2, min(fc, SR / 2.2), "low", fs=SR, output="sos")
        out[a:b] = sosfilt(sos, x[a:b])
    return out

L = np.zeros(n); R = np.zeros(n)

# 1) Smooth riser: warm detuned saw pad through a steep, slowly opening filter, a sine sub, and an airy
#    noise swell, all on an exponential volume curve that peaks right on the hit.
rise = np.clip(t / HIT, 0, 1)
swell = (np.exp(3.2 * rise) - 1) / (np.exp(3.2) - 1) * (t < HIT + 0.01)
f = 55 * 2 ** (rise ** 1.5)                        # A1 -> A2, gentle curve
pad = np.zeros(n)
for det in [-0.09, -0.04, 0.0, 0.035, 0.08, 0.12]:
    pad += saw(f * 2 ** (det / 12), rng.random()) + 0.5 * saw(2 * f * 2 ** (det / 12), rng.random())
pad = lowpass_sweep(pad, 140, 3200, 0.0, HIT, steps=120)
pad = lowpass_sweep(pad, 140, 3200, 0.0, HIT, steps=120)   # twice = 4-pole, smoother top
sub = np.sin(2 * np.pi * np.cumsum(f / 2) / SR) * 0.6
air = lowpass_sweep(rng.standard_normal(n), 600, 9000, 0.0, HIT, steps=120)
air = sosfilt(butter(2, 400, "high", fs=SR, output="sos"), air)
riser = (pad * 0.05 + sub * 0.12 + air * 0.05) * swell
L += riser; R += np.roll(riser, 120)

# 2) Neon "tink" crackles on the flicker steps.
for at, amp in [(0.55, 0.45), (0.62, 0.2), (0.70, 0.35), (0.74, 0.2), (0.80, 0.45), (0.86, 0.25), (1.02, 0.4), (1.06, 0.25), (1.12, 0.5)]:
    e = env(0.0005, 0.018, at)
    c = sosfilt(butter(2, [2500, 9000], "band", fs=SR, output="sos"), rng.standard_normal(n)) * e * amp
    L += c; R += c * 0.8

# Neon transformer buzz: 120 Hz hum with harmonics, stuttering with the flicker, then a steady low hum.
on = np.zeros(n)
for a, b, v in [(0.55, 0.62, 0.9), (0.70, 0.74, 0.6), (0.80, 0.86, 1.0), (1.02, 1.06, 0.85), (1.12, DUR, 0.55)]:
    on[int(a * SR):int(b * SR)] = v
on = np.convolve(on, np.ones(96) / 96, mode="same")
buzz = sum(np.sign(np.sin(2 * np.pi * 120 * k * t)) / k for k in (1, 2, 3))
buzz = sosfilt(butter(2, [100, 3000], "band", fs=SR, output="sos"), buzz) * on * 0.03
buzz *= 1 - 0.6 * np.clip((t - 1.4) / 1.5, 0, 1)          # settles under the chord
L += buzz; R += buzz * 0.9

# 3) The stinger on the hit: punchy kick + sub drop, a bright "shing", and a short wide chord stab.
kick_f = 140 * np.exp(-np.clip(t - HIT, 0, None) * 22) + 42
kick = np.sin(2 * np.pi * np.cumsum(kick_f) / SR) * env(0.001, 0.55, HIT) * 0.7
L += kick; R += kick
shing = sosfilt(butter(2, [3500, 14000], "band", fs=SR, output="sos"), rng.standard_normal(n)) * env(0.001, 0.22, HIT) * 0.22
L += shing; R += np.roll(shing, 60)
chord = [110.0, 164.81, 220.0, 246.94, 329.63, 440.0, 659.26]   # A2 E3 A3 B3 E4 A4 E5
stab = np.zeros(n)
for fq in chord:
    for det in (-0.07, 0.07):
        stab += saw(np.full(n, fq * 2 ** (det / 12)), rng.random())
stab = lowpass_sweep(stab, 9000, 700, HIT, HIT + 1.6) * env(0.003, 0.55, HIT) * 0.04
pad2 = sum(np.sin(2 * np.pi * fq * t + rng.random() * 6) for fq in chord[:5]) * env(0.08, 1.8, HIT) * 0.035
L += stab + pad2; R += np.roll(stab, 240) + pad2
# Title chime as "BAZZY TV" lands: soft bell, E5 + A5 + B5.
ch_t = 2.25
bell = sum(np.sin(2 * np.pi * fq * t) * amp for fq, amp in [(659.26, 1), (880, 0.8), (987.77, 0.5), (1760, 0.25)])
bell *= env(0.02, 0.9, ch_t) * 0.06
L += bell * 0.85; R += bell

# 4) Simple stereo reverb: a few feedback delays, then a gentle master fade.
def verb(x, delays, fb):
    y = x.copy()
    for d in delays:
        s = int(d * SR); buf = np.zeros(n)
        for k in range(1, 6):
            off = s * k
            if off >= n: break
            buf[off:] += x[:n - off] * (fb ** k)
        y += buf * 0.18
    return y
L = verb(L, [0.029, 0.047, 0.071], 0.62); R = verb(R, [0.033, 0.053, 0.077], 0.62)
fade = np.clip((DUR - t) / 0.6, 0, 1) ** 1.5
L *= fade; R *= fade
mix = np.stack([L, R], axis=1)
mix = np.tanh(mix * 1.6) / np.tanh(1.6)               # soft limit
mix *= 0.89 / np.max(np.abs(mix))                     # about -1 dBFS peak
wavfile.write(sys.argv[1], SR, (mix * 2147483647).astype(np.int32))
print("peak ok, seconds:", DUR)
