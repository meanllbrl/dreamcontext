#!/usr/bin/env python3
"""Measure a reference track: duration, RMS, estimated tempo, band energy.

Usage: python3 audio_profile.py <video-or-audio-file>
Needs ffmpeg on PATH and numpy.
"""
import os, subprocess, sys, tempfile, wave
import numpy as np

if len(sys.argv) != 2:
    sys.exit(__doc__)
src = sys.argv[1]
tmp = os.path.join(tempfile.mkdtemp(), "a.wav")
subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "22050", "-f", "wav", tmp], check=True)

w = wave.open(tmp); sr = w.getframerate()
a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(float) / 32768
print("duration %.2f s  RMS %.4f" % (len(a) / sr, np.sqrt((a ** 2).mean())))

hop = 512
frames = np.array([np.sqrt((a[i:i + hop] ** 2).mean()) for i in range(0, len(a) - hop, hop)])
onset = np.diff(frames); onset[onset < 0] = 0
ac = np.correlate(onset - onset.mean(), onset - onset.mean(), "full")[len(onset) - 1:]
lags = np.arange(1, len(ac)); bpm = 60 * sr / hop / lags; m = (bpm > 60) & (bpm < 180)
if m.any():
    print("tempo ~%.0f BPM" % bpm[m][np.argmax(ac[1:][m])])

spec = np.abs(np.fft.rfft(a * np.hanning(len(a)))); f = np.fft.rfftfreq(len(a), 1 / sr)
for lo, hi, name in [(20, 120, "sub/bass"), (120, 500, "low-mid"), (500, 2000, "mid"), (2000, 8000, "high")]:
    print("  %-9s %.1f%%" % (name, 100 * spec[(f >= lo) & (f < hi)].sum() / spec.sum()))
