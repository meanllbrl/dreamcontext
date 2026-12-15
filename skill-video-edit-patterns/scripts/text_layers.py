#!/usr/bin/env python3
"""Render title + subtitle + numbered list + CTA as transparent PNG layers for a 1080x1920 listed video,
and verify them: zero overlap between neighbouring layers, everything (glow included) inside the safe zone.

Usage:  python3 text_layers.py content.json      (writes ov_base.png + ov_rowNN.png in the current folder)
Exits 1 when the overlap scan or the safe-zone check fails. Prints the measured numbers for your report.

content.json:
{
  "title": "30 BOOKS",
  "subtitle": "one a day, 15 minutes",
  "rows": ["Atomic Habits", "Deep Work", "..."],
  "row_label": "{n}.",            # optional, "{n}" = row number; "" = no label
  "row_right": "15 min",          # optional right-aligned tag with dotted leader
  "cta": "TAKE THE TEST →",
  "font_dir": "~/Library/Fonts/",
  "title_font": "Anton-Regular.ttf",
  "body_font": "Archivo.ttf",     # variable font; weights by name when supported
  "accent": [232, 124, 26, 255], "accent_light": [255, 160, 60, 255],
  "text_margin": [140, 940], "title_top": 560, "title_gap": 30,
  "list_top": 930, "row_pitch": 45, "cta_top": 1488, "cta_height": 108, "cta_glow": 14, "cta_size": 42, "label_width": 116
}
"""
import json, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

if len(sys.argv) != 2:
    sys.exit(__doc__)
cfg = json.load(open(sys.argv[1], encoding="utf-8"))

W, H = 1080, 1920
SX0, SX1, SY0, SY1 = 80, 1000, 285, 1635            # 9:16 safe zone
MX0, MX1 = cfg.get("text_margin", [140, 940])       # text's own inner margin
BW = MX1 - MX0
TITLE_GAP = cfg.get("title_gap", 30)                # >= 28 px between real ink edges
PITCH = cfg.get("row_pitch", 45)
TOP = cfg.get("list_top", 930)
HY = cfg.get("title_top", 560)

FONTS = os.path.expanduser(cfg.get("font_dir", "~/Library/Fonts/"))
def title_font(size):
    return ImageFont.truetype(os.path.join(FONTS, cfg.get("title_font", "Anton-Regular.ttf")), size)
def body_font(size, weight="SemiBold"):
    f = ImageFont.truetype(os.path.join(FONTS, cfg.get("body_font", "Archivo.ttf")), size)
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f

WHITE = (255, 255, 255, 255)
SOFT = (255, 255, 255, 225)
DOT = (255, 255, 255, 120)
ACC = tuple(cfg.get("accent", [232, 124, 26, 255]))
ACC_HI = tuple(cfg.get("accent_light", [255, 160, 60, 255]))

def canvas():
    return Image.new("RGBA", (W, H), (0, 0, 0, 0))

def shadow(layer, blur=5, opacity=0.62):
    s = layer.filter(ImageFilter.GaussianBlur(blur))
    a = np.array(s); a[:, :, 0:3] = 0; a[:, :, 3] = (a[:, :, 3] * opacity).astype("uint8")
    return Image.alpha_composite(Image.fromarray(a), layer)

def ink(layer):
    a = np.array(layer)[:, :, 3]; ys, xs = np.where(a > 8)
    return None if not len(ys) else (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))

def overlap(a, b):
    return int(((np.array(a)[:, :, 3] > 8) & (np.array(b)[:, :, 3] > 8)).sum())

probe = ImageDraw.Draw(canvas())
def fit(text, maker, target, lo=20, hi=280):
    """Largest size whose rendered width fits the target width (binary search)."""
    best = lo
    while lo <= hi:
        mid = (lo + hi) // 2
        if probe.textlength(text, font=maker(mid)) <= target:
            best, lo = mid, mid + 1
        else:
            hi = mid - 1
    return best

# ---- title and subtitle: fit to list width, centred ----
hs = fit(cfg["title"], title_font, BW)
ss = fit(cfg["subtitle"], lambda s: body_font(s, "Bold"), BW)
f_h, f_s = title_font(hs), body_font(ss, "Bold")

L_h = canvas(); d = ImageDraw.Draw(L_h)
hw = d.textlength(cfg["title"], font=f_h)
d.text((MX0 + (BW - hw) / 2, HY), cfg["title"], font=f_h, fill=WHITE)
bh = ink(L_h)

# place the subtitle against the title's REAL bottom edge, never estimated from font size
L_s = canvas(); ds = ImageDraw.Draw(L_s)
sw = ds.textlength(cfg["subtitle"], font=f_s)
tmp = canvas(); ImageDraw.Draw(tmp).text((MX0 + (BW - sw) / 2, 0), cfg["subtitle"], font=f_s, fill=WHITE)
SY = bh[3] + TITLE_GAP - ink(tmp)[1] + 1
ds.text((MX0 + (BW - sw) / 2, SY), cfg["subtitle"], font=f_s, fill=WHITE)
bs = ink(L_s)

c = overlap(L_h, L_s)
print(f"title ink y{bh[1]}-{bh[3]} | subtitle y{bs[1]}-{bs[3]} | real gap {bs[1] - bh[3] - 1} px")
print(f"title {hs}px ({hw:.0f}/{BW}) | subtitle {ss}px ({sw:.0f}/{BW})")
if c:
    sys.exit(f"ERROR: title and subtitle overlap by {c} px. Increase title_gap.")

# ---- CTA pill (its glow counts as ink) ----
L_c = canvas(); dc = ImageDraw.Draw(L_c)
f_c = body_font(cfg.get("cta_size", 42), "ExtraBold")
tw = dc.textlength(cfg["cta"], font=f_c)
pw, ph = int(tw) + 160, cfg.get("cta_height", 108)
px, py = (W - pw) // 2, cfg.get("cta_top", 1488)
GB = cfg.get("cta_glow", 14)
glow = canvas()
ImageDraw.Draw(glow).rounded_rectangle([px - 8, py - 8, px + pw + 8, py + ph + 8], radius=(ph + 16) // 2, fill=ACC_HI)
glow = glow.filter(ImageFilter.GaussianBlur(GB))
ga = np.array(glow); ga[:, :, 3] = (ga[:, :, 3] * 0.55).astype("uint8")
L_c = Image.alpha_composite(L_c, Image.fromarray(ga))
dc = ImageDraw.Draw(L_c)
dc.rounded_rectangle([px, py, px + pw, py + ph], radius=ph // 2, fill=ACC)
dc.rounded_rectangle([px, py, px + pw, py + ph], radius=ph // 2, outline=ACC_HI, width=3)
dc.text((px + (pw - tw) / 2, py + ph / 2 - 27), cfg["cta"], font=f_c, fill=WHITE)

Image.alpha_composite(Image.alpha_composite(shadow(L_h), shadow(L_s)), L_c).save("ov_base.png")

# ---- list rows, one layer each so they can appear in sequence ----
f_n, f_t, f_m = body_font(29, "Bold"), body_font(29, "Medium"), body_font(27, "SemiBold")
label = cfg.get("row_label", "")
right = cfg.get("row_right", "")
layers, prev = [], None
for i, row in enumerate(cfg["rows"]):
    lay = canvas(); dd = ImageDraw.Draw(lay); y = TOP + i * PITCH
    x0 = MX0
    if label:
        dd.text((MX0, y), label.format(n=i + 1), font=f_n, fill=WHITE)
        x0 = MX0 + cfg.get("label_width", 116)
    dd.text((x0, y), row, font=f_t, fill=WHITE)
    tw2 = dd.textlength(row, font=f_t)
    if right:
        rw = dd.textlength(right, font=f_m)
        dd.text((MX1 - rw, y + 1), right, font=f_m, fill=SOFT)
        dx, stop = x0 + tw2 + 22, MX1 - rw - 22
        while dx < stop:                              # sparse leader: 2 px dot every 22 px
            dd.ellipse([dx, y + 21, dx + 2, y + 23], fill=DOT); dx += 22
    if prev is not None and overlap(prev, lay):
        sys.exit(f"ERROR: rows {i} and {i + 1} overlap. Increase row_pitch.")
    prev = lay; layers.append(lay)
    shadow(lay, 4, 0.65).save(f"ov_row{i + 1:02d}.png")

c1 = overlap(L_s, layers[0]); c2 = overlap(layers[-1], L_c)
print(f"subtitle<->row 1 intersection={c1} | last row<->CTA intersection={c2}")
if c1:
    sys.exit("ERROR: subtitle overlaps the first row. Increase list_top.")
if c2:
    sys.exit("ERROR: last row overlaps the CTA. Reduce list_top/row_pitch or increase cta_top.")

comp = canvas()
for f in ["ov_base.png"] + [f"ov_row{i + 1:02d}.png" for i in range(len(layers))]:
    comp = Image.alpha_composite(comp, Image.open(f))
b = ink(comp)
print(f"ALL INK BBOX: x {b[0]}-{b[2]}  y {b[1]}-{b[3]}")
if not (b[0] >= SX0 and b[2] <= SX1 and b[1] >= SY0 and b[3] <= SY1):
    sys.exit(f"ERROR: outside safe zone ({SX0}-{SX1}/{SY0}-{SY1}). The button glow is ink too.")
print(f"safe zone {SX0}-{SX1}/{SY0}-{SY1} -> PASS")
print(f"{len(layers)} rows + title + CTA rendered.")
