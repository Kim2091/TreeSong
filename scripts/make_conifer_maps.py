#!/usr/bin/env python3
"""Procedural needle-spray maps for the conifer shapes (no source images).

Writes public/textures/foliage/<key>_Color.jpg, _NormalGL.jpg, _Roughness.jpg and _Subsurface.png for each
conifer shape key. A tile is one spray seen from above: the shoot runs up the middle (u = 0.5, base at the
bottom of the image, tip at the top), side shoots leave it forward at about 50 degrees, and every shoot is
covered in short needles. The spray's outline is geometry (src/core/foliage.js, the serrated spray template), so
the map fills the whole tile: needles over a dark, shaded shoot interior.

Conventions follow docs/remix-export-contract.md:
- Color: linear-light albedo stored as sRGB.
- NormalGL: OpenGL tangent space (green up = toward the tip).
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

# Per shape: needle look. Albedo values are linear-light.
SHAPES = {
    'spruce': dict(
        # the whole spray (needles and the gaps between them) averages ~0.075 luminance, the low end of the
        # 0.07-0.18 green-leaf range: a spruce crown reads darker than a broadleaf one
        needle=(0.070, 0.126, 0.052),      # mature needle
        tip=(0.112, 0.180, 0.066),         # new growth at the shoot ends, a little lighter
        twig=(0.140, 0.088, 0.047),        # orange-brown shoot bark
        gap=(0.016, 0.022, 0.012),         # shaded shoot interior between needles
        needle_len=(0.050, 0.068),         # fraction of the tile
        needle_w=0.0048,
        needle_step=0.0095,                # along a shoot
        needle_angle=(40, 68),             # degrees from the shoot, toward its tip
        side_step=0.062,
        side_angle=52,
        side_reach=0.60,
        roughness=0.52,
        thin=0.30,
    ),
}


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def draw_capsule(H, C, ID, p0, p1, w, col, nid, height, size):
    """Max-combine a round-topped capsule (p0 -> p1, half width w, all in tile units) into the height field,
    keeping the colour and id of whatever is on top."""
    x0 = int(max(0, (min(p0[0], p1[0]) - w) * size - 1)); x1 = int(min(size, (max(p0[0], p1[0]) + w) * size + 2))
    y0 = int(max(0, (min(p0[1], p1[1]) - w) * size - 1)); y1 = int(min(size, (max(p0[1], p1[1]) + w) * size + 2))
    if x1 <= x0 or y1 <= y0:
        return
    ys, xs = np.mgrid[y0:y1, x0:x1]
    px = (xs + 0.5) / size; py = (ys + 0.5) / size
    d = np.array(p1) - np.array(p0)
    L2 = max(1e-12, float(d @ d))
    t = np.clip(((px - p0[0]) * d[0] + (py - p0[1]) * d[1]) / L2, 0, 1)
    cx = p0[0] + t * d[0]; cy = p0[1] + t * d[1]
    r = np.hypot(px - cx, py - cy) / w
    # tapered toward the tip: the half width shrinks to 35% at t = 1
    taper = 1 - 0.65 * t
    inside = r < taper
    h = height + np.sqrt(np.clip(1 - (r / np.maximum(taper, 1e-3)) ** 2, 0, 1)) * w * taper
    sub = H[y0:y1, x0:x1]
    top = inside & (h > sub)
    sub[top] = h[top]
    C[y0:y1, x0:x1][top] = col
    ID[y0:y1, x0:x1][top] = nid


def make(key, size, rng):
    s = SHAPES[key]
    H = np.full((size, size), -0.02, np.float32)
    C = np.zeros((size, size, 3), np.float32); C[:] = s['gap']
    ID = np.zeros((size, size), np.int32)
    nid = [1]

    def shoot(p0, ang, length, level, width, dark=1.0, lift=0.0):
        """A shoot from p0 (image coords, y down) at angle ang (radians, 0 = toward the tip = up in the image),
        covered in needles; level 0 is the main shoot."""
        d = np.array([np.sin(ang), -np.cos(ang)])
        p1 = np.array(p0) + d * length
        tw = np.array(s['twig']) * rng.uniform(0.85, 1.15)
        draw_capsule(H, C, ID, p0, p1, width, tw * dark, 0, lift, size)
        n = int(length / s['needle_step'])
        side = np.array([d[1], -d[0]])
        for i in range(n):
            f = (i + rng.uniform(0.2, 0.8)) / max(1, n)
            base = np.array(p0) + d * length * f
            for sg in (-1, 1):
                for layer in range(2):          # an upper and a lower rank: needles all round the shoot
                    a = np.radians(rng.uniform(*s['needle_angle'])) * sg
                    a += rng.normal(0, 0.12)
                    nd = d * np.cos(a) + side * np.sin(a)
                    ln = rng.uniform(*s['needle_len']) * (0.7 + 0.3 * (1 - f) if level else 1.0)
                    tipness = max(0.0, (f - 0.72) / 0.28)
                    col = np.array(s['needle']) * (1 - tipness) + np.array(s['tip']) * tipness
                    col = dark * col * rng.uniform(0.78, 1.22) * np.array([rng.uniform(0.92, 1.08), 1, rng.uniform(0.9, 1.1)])
                    h0 = lift + (0.004 if layer == 0 else 0.0)
                    draw_capsule(H, C, ID, base + side * sg * width * 0.5, base + nd * ln, s['needle_w'] * rng.uniform(0.8, 1.2),
                                 col.astype(np.float32), nid[0], h0 + rng.uniform(0, 0.002), size)
                    nid[0] += 1

    # a deeper layer of side shoots under the spray (seen through its gaps, darker), then the spray's own side
    # shoots, then the main shoot on top
    y = 0.99
    k = 1
    while y > 0.04:
        sg = 1 if k % 2 == 0 else -1
        ang = np.radians(s['side_angle'] + 14 + rng.normal(0, 8)) * sg
        shoot((0.5 + sg * rng.uniform(0.0, 0.12), y), ang, s['side_reach'] * rng.uniform(0.6, 0.9), 1, 0.003, dark=0.6, lift=-0.012)
        y -= s['side_step'] * rng.uniform(0.8, 1.2)
        k += 1
    y = 0.97
    k = 0
    while y > 0.06:
        sg = 1 if k % 2 == 0 else -1
        ang = np.radians(s['side_angle'] + rng.normal(0, 6)) * sg
        reach = s['side_reach'] * (0.75 + 0.35 * (y - 0.06) / 0.91) * rng.uniform(0.85, 1.1)
        shoot((0.5, y), ang, reach, 1, 0.0035)
        y -= s['side_step'] * rng.uniform(0.85, 1.15)
        k += 1
    shoot((0.5, 1.0), 0.0, 0.98, 0, 0.0055)

    # tile seamlessly in neither direction (the atlas clamps): fade nothing, the edges are inside the outline
    # albedo: a little ambient darkening in the deep gaps
    depth = np.clip((H + 0.02) / 0.012, 0, 1)
    alb = C * (0.55 + 0.45 * depth[..., None])

    # normals from the height field (tile units), OpenGL: +y up the image (toward the tip)
    gy, gx = np.gradient(H * size)
    n = np.stack([-gx, gy, np.ones_like(H) * 1.0], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    nrm = ((n * 0.5 + 0.5) * 255).round().astype(np.uint8)

    rough = np.where(ID > 0, s['roughness'], 0.82).astype(np.float32)
    rough += rng.normal(0, 0.02, rough.shape).astype(np.float32)
    thin = np.where(ID > 0, s['thin'], 0.0).astype(np.float32)

    os.makedirs(OUT, exist_ok=True)
    Image.fromarray((srgb(alb) * 255).round().astype(np.uint8)).save(os.path.join(OUT, f'{key}_Color.jpg'), quality=92)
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
