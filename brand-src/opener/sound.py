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

# 1) Riser: detuned supersaw gliding up an octave, filter opening, into the hit.
rise = np.clip(t / HIT, 0, 1)
f = 55 * 2 ** (rise ** 2)                       # A1 -> A2
for i, det in enumerate([-0.12, -0.05, 0, 0.06, 0.11]):
    v = saw(f * 2 ** (det / 12), rng.random())
    v = lowpass_sweep(v, 180, 6000, 0.0, HIT)
    g = 0.11 * np.clip(t / 0.3, 0, 1) * (t < HIT + 0.02)
    (L if i % 2 else R)[:] += v * g * (1.0 if det else 0.7)
    (R if i % 2 else L)[:] += v * g * 0.6
# Noise whoosh riding up with it.
noise = rng.standard_normal(n)
wh = lowpass_sweep(noise, 300, 12000, 0.0, HIT) * 0.05 * (rise ** 2) * (t < HIT + 0.02)
L += wh; R += np.roll(wh, 90)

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
buzz = sosfilt(butter(2, [100, 3000], "band", fs=SR, output="sos"), buzz) * on * 0.045
buzz *= 1 - 0.6 * np.clip((t - 1.4) / 1.5, 0, 1)          # settles under the chord
L += buzz; R += buzz * 0.9

# 3) The hit: sub drop + wide chord stab (A minor add9, open voicing) with a long tail.
sub_f = 70 * np.exp(-np.clip(t - HIT, 0, None) * 3) + 38
sub = np.sin(2 * np.pi * np.cumsum(sub_f) / SR) * env(0.003, 0.9, HIT) * 0.55
L += sub; R += sub
chord = [110.0, 164.81, 220.0, 246.94, 329.63, 440.0]       # A2 E3 A3 B3 E4 A4
stab = np.zeros(n)
for i, fq in enumerate(chord):
    for det in (-0.08, 0.08):
        stab += saw(np.full(n, fq * 2 ** (det / 12)), rng.random())
stab = lowpass_sweep(stab, 7000, 900, HIT, DUR) * env(0.004, 1.6, HIT) * 0.035
L += stab * 1.0; R += np.roll(stab, 240) * 1.0
# Shimmer: high sine bell an octave up, slow fade.
bell = (np.sin(2 * np.pi * 880 * t) + 0.5 * np.sin(2 * np.pi * 1318.5 * t)) * env(0.01, 1.2, HIT) * 0.05
L += bell * 0.8; R += bell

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
