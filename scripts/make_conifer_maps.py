#!/usr/bin/env python3
"""Procedural needle palettes for the conifer shapes (no source images).

Writes public/textures/foliage/<key>_Color.jpg, _NormalGL.jpg, _Roughness.jpg and _Subsurface.png for each
conifer shape key. Conifer foliage is geometry: every needle is its own triangle (src/core/foliage.js,
makeNeedleTemplate), so the map is not a picture of a spray but a palette the needles look their colour up
in. v (the image from bottom to top) is the tone, from the dark needle bases deep in a shoot to the light
young growth at its tips; u holds the spread of colours of one tone, in columns (one needle picks one
column). The needle template puts its root lower in v than its tip, and every shoot segment moves its v
(outer and young shoots lighter).

Conventions follow docs/remix-export-contract.md:
- Color: linear-light albedo stored as sRGB.
- NormalGL: flat (the needles' shape is geometry).
- Roughness: linear.
- Subsurface: how thin the tissue is (white = thin). Needles are thick, so the values stay low.

usage: python3 scripts/make_conifer_maps.py [--size 1024] [--only spruce]
Needs numpy and Pillow. Deterministic: each key has its own seed.
"""
import argparse
import os
import zlib

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public', 'textures', 'foliage')

# Per shape: tone stops (v, linear albedo) from the darkest needle base to the lightest tip. Norway spruce:
# a dark olive green (red about 0.8 of green, blue under half of it), mean luminance ~0.074, the low
# end of the 0.07-0.18 green-leaf range.
SHAPES = {
    'spruce': dict(
        stops=[
            (0.0, (0.007, 0.009, 0.004)),
            (0.25, (0.024, 0.032, 0.014)),
            (0.5, (0.055, 0.070, 0.030)),
            (0.75, (0.100, 0.122, 0.050)),
            (1.0, (0.162, 0.186, 0.074)),
        ],
        columns=64,
        spread=0.10,           # brightness spread between columns
        hue=0.06,              # red / blue spread between columns
        roughness=0.72,
        thin=0.30,
    ),
}


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def make(key, size, rng):
    s = SHAPES[key]
    vs = np.array([st[0] for st in s['stops']])
    cs = np.array([st[1] for st in s['stops']])
    v = 1 - (np.arange(size) + 0.5) / size                     # image rows top to bottom: v from 1 to 0
    tone = np.stack([np.interp(v, vs, cs[:, c]) for c in range(3)], -1)     # (size, 3)
    n = s['columns']
    bright = 1 + rng.normal(0, s['spread'], n)
    warm = rng.normal(0, s['hue'], n)
    col = np.stack([bright * (1 + warm), bright, bright * (1 - warm)], -1)  # (n, 3)
    cols = np.repeat(col, size // n, 0)                        # (size, 3)
    alb = tone[:, None, :] * cols[None, :, :]
    nrm = np.zeros((size, size, 3), np.uint8); nrm[:] = (128, 128, 255)
    rough = np.full((size, size), s['roughness'], np.float32) + rng.normal(0, 0.02, (size, size)).astype(np.float32)
    thin = np.full((size, size), s['thin'], np.float32)

    os.makedirs(OUT, exist_ok=True)
    Image.fromarray((srgb(alb) * 255).round().astype(np.uint8)).save(os.path.join(OUT, f'{key}_Color.jpg'), quality=95)
    Image.fromarray(nrm).save(os.path.join(OUT, f'{key}_NormalGL.jpg'), quality=95)
    Image.fromarray((np.clip(rough, 0, 1) * 255).round().astype(np.uint8)).save(os.path.join(OUT, f'{key}_Roughness.jpg'), quality=92)
    Image.fromarray((np.clip(thin, 0, 1) * 255).round().astype(np.uint8), 'L').save(os.path.join(OUT, f'{key}_Subsurface.png'))
    lin = alb.reshape(-1, 3).mean(0)
    print(f'{key}: mean albedo (linear) {lin.round(4).tolist()}, sRGB {(srgb(lin) * 255).round().tolist()}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--size', type=int, default=1024)
    ap.add_argument('--only')
    a = ap.parse_args()
    for key in SHAPES:
        if a.only and key not in a.only.split(','):
            continue
        make(key, a.size, np.random.default_rng(zlib.crc32(key.encode())))


if __name__ == '__main__':
    main()
