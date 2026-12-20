/**
 * TreeSong RTX Remix texture generator.
 * Builds the BC1/BC5 DDS files described in docs/remix-export-contract.md from the bundled source
 * images: per-species leaf albedo and transmittance atlases, per-shape leaf normal and roughness
 * atlases, per-preset bark maps, and the exposed wood atlas. The code runs unchanged in the
 * browser, in a worker and in Node; callers supply decoded RGBA images through `loadImage`.
 */
import { SPECIES, LeafShape, CONIFER_SHAPES } from '../core/species.js';
import { BARK_CATALOG, FOLIAGE_CATALOG, FOLIAGE_COLOR_MEAN, getExposedWoodUrls } from '../core/texture-catalog.js';

// DXGI formats from the contract.
export const DXGI_BC1_UNORM = 71;
export const DXGI_BC1_UNORM_SRGB = 72;
export const DXGI_BC5_UNORM = 83;
const BLOCK_BYTES = { [DXGI_BC1_UNORM]: 8, [DXGI_BC1_UNORM_SRGB]: 8, [DXGI_BC5_UNORM]: 16 };

// DDS header flags.
const DDSD_CAPS = 0x1;
const DDSD_HEIGHT = 0x2;
const DDSD_WIDTH = 0x4;
const DDSD_PIXELFORMAT = 0x1000;
const DDSD_MIPMAPCOUNT = 0x20000;
const DDSD_LINEARSIZE = 0x80000;
const DDPF_FOURCC = 0x4;
const DDSCAPS_COMPLEX = 0x8;
const DDSCAPS_TEXTURE = 0x1000;
const DDSCAPS_MIPMAP = 0x400000;
const D3D10_RESOURCE_DIMENSION_TEXTURE2D = 3;
const FOURCC_DX10 = 0x30315844;
export const DDS_HEADER_BYTES = 4 + 124 + 20;

// Leaf atlas layout: 4 columns x 2 rows, 8 texels of inset per 1024 texels of tile.
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;
const PAD_FRACTION = 8 / 1024;
const ALBEDO_TILE = 1024;
const DETAIL_TILE = 512;
// Sprays model their fold in the geometry, so their normal map has none baked in.
const NO_FOLD_SHAPES = new Set([LeafShape.Ginkgo, LeafShape.CherryBlossom, LeafShape.Spruce].map(s => FOLIAGE_CATALOG[s]));
const SURFACE_MAX_SIZE = 2048;

const FOLIAGE_DIR = 'foliage';
const BARK_DIR = 'bark';
const WOOD_DIR = 'wood';

// ---------------------------------------------------------------------------
// Float images: { width, height, channels, data: Float32Array } with interleaved channels.
// ---------------------------------------------------------------------------

function makeImage(width, height, channels) {
  return { width, height, channels, data: new Float32Array(width * height * channels) };
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const SRGB_U8_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) SRGB_U8_TO_LINEAR[i] = srgbToLinear(i / 255);

// Linear values at which the rounded 8-bit sRGB code steps up; code k covers [T[k-1], T[k]).
const LINEAR_TO_SRGB_STEPS = new Float64Array(255);
for (let k = 0; k < 255; k++) LINEAR_TO_SRGB_STEPS[k] = srgbToLinear((k + 0.5) / 255);

function linearToSrgbU8(x) {
  if (!(x > 0)) return 0;
  if (x >= 1) return 255;
  let lo = 0;
  let hi = 255;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (LINEAR_TO_SRGB_STEPS[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Rounds x * 255 half to even and clamps to [0, 255]. */
function unitToU8(x) {
  const v = x * 255;
  if (!(v > 0)) return 0;
  if (v >= 255) return 255;
  let r = Math.round(v);
  if (r - v === 0.5 && (r & 1)) r -= 1;
  return r;
}

function hexToLinear(h) {
  return [srgbToLinear(((h >> 16) & 0xff) / 255), srgbToLinear(((h >> 8) & 0xff) / 255), srgbToLinear((h & 0xff) / 255)];
}

function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Converts a decoded RGBA image to a float image. `mode` is 'RGB', 'L' (luma, as Pillow converts)
 * or 'linear' (sRGB-decoded RGB).
 */
function toFloat(img, mode) {
  const { width, height, data } = img;
  const n = width * height;
  if (mode === 'L') {
    const out = makeImage(width, height, 1);
    for (let i = 0; i < n; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      out.data[i] = ((r * 19595 + g * 38470 + b * 7471 + 0x8000) >> 16) / 255;
    }
    return out;
  }
  const out = makeImage(width, height, 3);
  const lut = mode === 'linear' ? SRGB_U8_TO_LINEAR : null;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = data[i * 4 + c];
      out.data[i * 3 + c] = lut ? lut[v] : v / 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Resampling with Pillow's separable convolution (horizontal pass first).
// ---------------------------------------------------------------------------

const FILTERS = {
  box: { support: 0.5, fn: x => (x > -0.5 && x <= 0.5 ? 1 : 0) },
  bicubic: {
    support: 2,
    fn: (x) => {
      const a = -0.5;
      if (x < 0) x = -x;
      if (x < 1) return ((a + 2) * x - (a + 3)) * x * x + 1;
      if (x < 2) return (((x - 5) * x + 8) * x - 4) * a;
      return 0;
    },
  },
  lanczos: {
    support: 3,
    fn: (x) => {
      if (!(x >= -3 && x < 3)) return 0;
      const sinc = v => (v === 0 ? 1 : Math.sin(v * Math.PI) / (v * Math.PI));
      return sinc(x) * sinc(x / 3);
    },
  },
};

function resampleCoeffs(inSize, outSize, filter) {
  const scale = inSize / outSize;
  const filterscale = Math.max(1, scale);
  const support = filter.support * filterscale;
  const ksize = Math.ceil(support) * 2 + 1;
  const bounds = new Int32Array(outSize * 2);
  const kk = new Float64Array(outSize * ksize);
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    const ss = 1 / filterscale;
    const xmin = Math.max(0, Math.trunc(center - support + 0.5));
    const xmax = Math.min(inSize, Math.trunc(center + support + 0.5)) - xmin;
    let ww = 0;
    for (let x = 0; x < xmax; x++) {
      const w = filter.fn((x + xmin - center + 0.5) * ss);
      kk[xx * ksize + x] = w;
      ww += w;
    }
    if (ww !== 0) for (let x = 0; x < xmax; x++) kk[xx * ksize + x] /= ww;
    bounds[xx * 2] = xmin;
    bounds[xx * 2 + 1] = xmax;
  }
  return { ksize, bounds, kk };
}

function resampleHorizontal(img, outW, filter) {
  const { width, height, channels: ch, data } = img;
  const { ksize, bounds, kk } = resampleCoeffs(width, outW, filter);
  const out = makeImage(outW, height, ch);
  const od = out.data;
  for (let y = 0; y < height; y++) {
    const row = y * width * ch;
    const orow = y * outW * ch;
    for (let xx = 0; xx < outW; xx++) {
      const xmin = bounds[xx * 2];
      const xmax = bounds[xx * 2 + 1];
      const k0 = xx * ksize;
      for (let c = 0; c < ch; c++) {
        let ss = 0;
        let p = row + xmin * ch + c;
        for (let x = 0; x < xmax; x++, p += ch) ss += data[p] * kk[k0 + x];
        od[orow + xx * ch + c] = ss;
      }
    }
  }
  return out;
}

function resampleVertical(img, outH, filter) {
  const { width, height, channels: ch, data } = img;
  const { ksize, bounds, kk } = resampleCoeffs(height, outH, filter);
  const out = makeImage(width, outH, ch);
  const od = out.data;
  const stride = width * ch;
  const acc = new Float64Array(stride);
  for (let yy = 0; yy < outH; yy++) {
    const ymin = bounds[yy * 2];
    const ymax = bounds[yy * 2 + 1];
    const k0 = yy * ksize;
    acc.fill(0);
    for (let y = 0; y < ymax; y++) {
      const w = kk[k0 + y];
      const row = (ymin + y) * stride;
      for (let i = 0; i < stride; i++) acc[i] += data[row + i] * w;
    }
    od.set(acc, yy * stride);
  }
  return out;
}

/** Resizes a float image; returns a copy when the size does not change. */
function resize(img, width, height, filterName = 'lanczos') {
  if (img.width === width && img.height === height) {
    return { ...img, data: img.data.slice() };
  }
  const filter = FILTERS[filterName];
  let out = img;
  if (width !== img.width) out = resampleHorizontal(out, width, filter);
  if (height !== img.height) out = resampleVertical(out, height, filter);
  return out;
}

// ---------------------------------------------------------------------------
// Mip chains
// ---------------------------------------------------------------------------

/** Counts levels from the top down to the last level whose smaller side is at least 4. */
export function mipCount(width, height) {
  let n = 0;
  let w = width;
  let h = height;
  while (Math.min(w, h) >= 4) {
    n++;
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  return n;
}

/** Halves an image with a box filter; odd sizes fall back to a resampled box filter. */
function downsample(img) {
  const { width, height, channels: ch, data } = img;
  const nw = Math.max(1, width >> 1);
  const nh = Math.max(1, height >> 1);
  if (width % 2 || height % 2) return resize(img, nw, nh, 'box');
  const out = makeImage(nw, nh, ch);
  const od = out.data;
  const stride = width * ch;
  for (let y = 0; y < nh; y++) {
    const r0 = 2 * y * stride;
    const r1 = r0 + stride;
    let o = y * nw * ch;
    for (let x = 0; x < nw; x++) {
      const p = 2 * x * ch;
      for (let c = 0; c < ch; c++) {
        od[o++] = (data[r0 + p + c] + data[r0 + p + ch + c] + data[r1 + p + c] + data[r1 + p + ch + c]) * 0.25;
      }
    }
  }
  return out;
}

function normalizeInPlace(img) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 3) {
    const len = Math.max(Math.hypot(d[i], d[i + 1], d[i + 2]), 1e-8);
    d[i] /= len;
    d[i + 1] /= len;
    d[i + 2] /= len;
  }
  return img;
}

/**
 * Calls `emit(level)` for each mip level of a float image, largest first. Each level is filtered
 * from the previous one in the space it is given in; normals are renormalized per level.
 */
function forEachMip(img, emit, renormalize = false) {
  const count = mipCount(img.width, img.height);
  let level = img;
  for (let i = 0; i < count; i++) {
    emit(level, i);
    if (i + 1 < count) {
      level = downsample(level);
      if (renormalize) normalizeInPlace(level);
    }
  }
}

// ---------------------------------------------------------------------------
// Block compression
// ---------------------------------------------------------------------------

const EXPAND5 = new Uint8Array(32);
const EXPAND6 = new Uint8Array(64);
for (let i = 0; i < 32; i++) EXPAND5[i] = (i << 3) | (i >> 2);
for (let i = 0; i < 64; i++) EXPAND6[i] = (i << 2) | (i >> 4);

/** Best (a, b) endpoint pair per 8-bit value so that (2a + b) / 3 reproduces it. */
function singleColorTable(expand, levels) {
  const table = new Uint8Array(256 * 2);
  for (let v = 0; v < 256; v++) {
    let best = Infinity;
    for (let a = 0; a < levels; a++) {
      for (let b = 0; b < levels; b++) {
        const c = (2 * expand[a] + expand[b]) / 3;
        const err = Math.abs(c - v) + Math.abs(expand[a] - expand[b]) * 1e-4;
        if (err < best) {
          best = err;
          table[v * 2] = a;
          table[v * 2 + 1] = b;
        }
      }
    }
  }
  return table;
}
const MATCH5 = singleColorTable(EXPAND5, 32);
const MATCH6 = singleColorTable(EXPAND6, 64);

const quant5 = v => Math.min(31, Math.max(0, Math.round(v * 31 / 255)));
const quant6 = v => Math.min(63, Math.max(0, Math.round(v * 63 / 255)));

// Scratch state shared by the BC1 encoder; the encoder is synchronous, so one set suffices.
const blk = new Float64Array(48);
const pal = new Float64Array(12);
const idxA = new Uint8Array(16);
const idxB = new Uint8Array(16);

/** Fills the 4-color palette from two 565 colors and returns indices and error into `idx`. */
function bc1Fit(c0, c1, idx) {
  const r0 = EXPAND5[c0 >> 11], g0 = EXPAND6[(c0 >> 5) & 63], b0 = EXPAND5[c0 & 31];
  const r1 = EXPAND5[c1 >> 11], g1 = EXPAND6[(c1 >> 5) & 63], b1 = EXPAND5[c1 & 31];
  pal[0] = r0; pal[1] = g0; pal[2] = b0;
  pal[3] = r1; pal[4] = g1; pal[5] = b1;
  pal[6] = (2 * r0 + r1) / 3; pal[7] = (2 * g0 + g1) / 3; pal[8] = (2 * b0 + b1) / 3;
  pal[9] = (r0 + 2 * r1) / 3; pal[10] = (g0 + 2 * g1) / 3; pal[11] = (b0 + 2 * b1) / 3;
  let total = 0;
  for (let i = 0; i < 16; i++) {
    const r = blk[i * 3], g = blk[i * 3 + 1], b = blk[i * 3 + 2];
    let best = Infinity;
    let bi = 0;
    for (let k = 0; k < 4; k++) {
      const dr = r - pal[k * 3], dg = g - pal[k * 3 + 1], db = b - pal[k * 3 + 2];
      const e = dr * dr + dg * dg + db * db;
      if (e < best) { best = e; bi = k; }
    }
    idx[i] = bi;
    total += best;
  }
  return total;
}

const pack565 = (r, g, b) => (quant5(r) << 11) | (quant6(g) << 5) | quant5(b);

/** Orders two 565 endpoints for 4-color mode; returns them as [c0, c1] with c0 > c1, or equal. */
function order565(a, b) {
  return a >= b ? [a, b] : [b, a];
}

/** Least-squares endpoints for the current indices; returns [c0, c1] or null. */
function bc1Refine(idx) {
  // Weights of endpoint 0 per index: 0 -> 1, 1 -> 0, 2 -> 2/3, 3 -> 1/3.
  let aa = 0, bb = 0, ab = 0;
  let axr = 0, axg = 0, axb = 0, bxr = 0, bxg = 0, bxb = 0;
  for (let i = 0; i < 16; i++) {
    const k = idx[i];
    const a = k === 0 ? 1 : k === 1 ? 0 : k === 2 ? 2 / 3 : 1 / 3;
    const b = 1 - a;
    aa += a * a; bb += b * b; ab += a * b;
    const r = blk[i * 3], g = blk[i * 3 + 1], bl = blk[i * 3 + 2];
    axr += a * r; axg += a * g; axb += a * bl;
    bxr += b * r; bxg += b * g; bxb += b * bl;
  }
  const det = aa * bb - ab * ab;
  if (Math.abs(det) < 1e-8) return null;
  const inv = 1 / det;
  const e0r = (axr * bb - bxr * ab) * inv, e0g = (axg * bb - bxg * ab) * inv, e0b = (axb * bb - bxb * ab) * inv;
  const e1r = (bxr * aa - axr * ab) * inv, e1g = (bxg * aa - axg * ab) * inv, e1b = (bxb * aa - axb * ab) * inv;
  return order565(pack565(e0r, e0g, e0b), pack565(e1r, e1g, e1b));
}

/** Encodes the 16 pixels in `blk` as one BC1 block (4-color mode) into `out` at `o`. */
function encodeBc1Block(out, o) {
  let minR = 255, minG = 255, minB = 255, maxR = 0, maxG = 0, maxB = 0;
  let mr = 0, mg = 0, mb = 0;
  for (let i = 0; i < 16; i++) {
    const r = blk[i * 3], g = blk[i * 3 + 1], b = blk[i * 3 + 2];
    mr += r; mg += g; mb += b;
    if (r < minR) minR = r; if (r > maxR) maxR = r;
    if (g < minG) minG = g; if (g > maxG) maxG = g;
    if (b < minB) minB = b; if (b > maxB) maxB = b;
  }

  let c0, c1, mask = 0;
  if (minR === maxR && minG === maxG && minB === maxB) {
    // One color: endpoints from the single-color tables, all pixels on index 2.
    let a = (MATCH5[maxR * 2] << 11) | (MATCH6[maxG * 2] << 5) | MATCH5[maxB * 2];
    let b = (MATCH5[maxR * 2 + 1] << 11) | (MATCH6[maxG * 2 + 1] << 5) | MATCH5[maxB * 2 + 1];
    let index = 2;
    if (a < b) { const t = a; a = b; b = t; index = 3; } else if (a === b) index = 0;
    c0 = a; c1 = b;
    for (let i = 0; i < 16; i++) mask |= index << (2 * i);
  } else {
    mr /= 16; mg /= 16; mb /= 16;
    // Principal axis of the block colors by power iteration on the covariance.
    let crr = 0, crg = 0, crb = 0, cgg = 0, cgb = 0, cbb = 0;
    for (let i = 0; i < 16; i++) {
      const r = blk[i * 3] - mr, g = blk[i * 3 + 1] - mg, b = blk[i * 3 + 2] - mb;
      crr += r * r; crg += r * g; crb += r * b; cgg += g * g; cgb += g * b; cbb += b * b;
    }
    let vr = maxR - minR, vg = maxG - minG, vb = maxB - minB;
    for (let it = 0; it < 6; it++) {
      const nr = crr * vr + crg * vg + crb * vb;
      const ng = crg * vr + cgg * vg + cgb * vb;
      const nb = crb * vr + cgb * vg + cbb * vb;
      const len = Math.max(Math.abs(nr), Math.abs(ng), Math.abs(nb));
      if (len < 1e-12) break;
      vr = nr / len; vg = ng / len; vb = nb / len;
    }
    let lo = Infinity, hi = -Infinity, iLo = 0, iHi = 0;
    for (let i = 0; i < 16; i++) {
      const d = blk[i * 3] * vr + blk[i * 3 + 1] * vg + blk[i * 3 + 2] * vb;
      if (d < lo) { lo = d; iLo = i; }
      if (d > hi) { hi = d; iHi = i; }
    }
    [c0, c1] = order565(
      pack565(blk[iHi * 3], blk[iHi * 3 + 1], blk[iHi * 3 + 2]),
      pack565(blk[iLo * 3], blk[iLo * 3 + 1], blk[iLo * 3 + 2]),
    );
    let err = bc1Fit(c0, c1, idxA);
    if (c0 === c1) {
      // Equal endpoints decode in 3-color mode, where only index 0 matches the 4-color palette.
      idxA.fill(0);
    }
    for (let pass = 0; pass < 2 && err > 0; pass++) {
      const refined = bc1Refine(idxA);
      if (!refined || (refined[0] === c0 && refined[1] === c1) || refined[0] === refined[1]) break;
      const e = bc1Fit(refined[0], refined[1], idxB);
      if (e >= err) break;
      err = e;
      [c0, c1] = refined;
      idxA.set(idxB);
    }
    for (let i = 0; i < 16; i++) mask |= idxA[i] << (2 * i);
  }
  out[o] = c0 & 0xff;
  out[o + 1] = c0 >> 8;
  out[o + 2] = c1 & 0xff;
  out[o + 3] = c1 >> 8;
  out[o + 4] = mask & 0xff;
  out[o + 5] = (mask >>> 8) & 0xff;
  out[o + 6] = (mask >>> 16) & 0xff;
  out[o + 7] = (mask >>> 24) & 0xff;
}

/**
 * Compresses 8-bit pixels to BC1 (opaque, 4-color mode). `channels` is 3 (RGB) or 1 (gray,
 * replicated). Edge blocks of sizes that are not multiples of 4 repeat the last row and column.
 */
export function encodeBC1(pixels, width, height, channels = 3) {
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  const out = new Uint8Array(bw * bh * 8);
  let o = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      for (let py = 0; py < 4; py++) {
        const y = Math.min(height - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const x = Math.min(width - 1, bx * 4 + px);
          const p = (y * width + x) * channels;
          const q = (py * 4 + px) * 3;
          if (channels === 1) {
            blk[q] = blk[q + 1] = blk[q + 2] = pixels[p];
          } else {
            blk[q] = pixels[p]; blk[q + 1] = pixels[p + 1]; blk[q + 2] = pixels[p + 2];
          }
        }
      }
      encodeBc1Block(out, o);
      o += 8;
    }
  }
  return out;
}

const bc4Vals = new Float64Array(16);
const bc4Idx = new Uint8Array(16);
const bc4IdxB = new Uint8Array(16);
const bc4Pal = new Float64Array(8);

/** Fits indices for 8-value mode endpoints (r0 > r1) and returns the squared error. */
function bc4Fit(r0, r1, idx) {
  bc4Pal[0] = r0;
  bc4Pal[1] = r1;
  for (let k = 1; k < 7; k++) bc4Pal[k + 1] = ((7 - k) * r0 + k * r1) / 7;
  let total = 0;
  for (let i = 0; i < 16; i++) {
    const v = bc4Vals[i];
    let best = Infinity;
    let bi = 0;
    for (let k = 0; k < 8; k++) {
      const d = v - bc4Pal[k];
      const e = d * d;
      if (e < best) { best = e; bi = k; }
    }
    idx[i] = bi;
    total += best;
  }
  return total;
}

/** Weight of endpoint 0 for each 8-value mode index. */
const BC4_WEIGHT = new Float64Array([1, 0, 6 / 7, 5 / 7, 4 / 7, 3 / 7, 2 / 7, 1 / 7]);

/** Encodes the 16 values in `bc4Vals` as one BC4 block into `out` at `o`. */
function encodeBc4Block(out, o) {
  let lo = 255, hi = 0;
  for (let i = 0; i < 16; i++) {
    const v = bc4Vals[i];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  let r0 = hi, r1 = lo;
  if (r0 === r1) {
    bc4Idx.fill(0);
  } else {
    let err = bc4Fit(r0, r1, bc4Idx);
    // One least-squares refinement of the endpoints, kept only when it lowers the error.
    let aa = 0, bb = 0, ab = 0, ax = 0, bx = 0;
    for (let i = 0; i < 16; i++) {
      const a = BC4_WEIGHT[bc4Idx[i]];
      const b = 1 - a;
      aa += a * a; bb += b * b; ab += a * b;
      ax += a * bc4Vals[i]; bx += b * bc4Vals[i];
    }
    const det = aa * bb - ab * ab;
    if (err > 0 && Math.abs(det) > 1e-8) {
      const n0 = Math.min(255, Math.max(0, Math.round((ax * bb - bx * ab) / det)));
      const n1 = Math.min(255, Math.max(0, Math.round((bx * aa - ax * ab) / det)));
      if (n0 > n1 && (n0 !== r0 || n1 !== r1)) {
        const e = bc4Fit(n0, n1, bc4IdxB);
        if (e < err) {
          err = e;
          r0 = n0;
          r1 = n1;
          bc4Idx.set(bc4IdxB);
        }
      }
    }
  }
  out[o] = r0;
  out[o + 1] = r1;
  let bits = 0;
  let nbits = 0;
  let p = o + 2;
  for (let i = 0; i < 16; i++) {
    bits |= bc4Idx[i] << nbits;
    nbits += 3;
    while (nbits >= 8) {
      out[p++] = bits & 0xff;
      bits >>>= 8;
      nbits -= 8;
    }
  }
}

/**
 * Compresses the first two channels of 8-bit pixels (`channels` per pixel) to BC5 (two BC4
 * blocks in 8-value mode). Edge blocks repeat the last row and column.
 */
export function encodeBC5(pixels, width, height, channels = 2) {
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  const out = new Uint8Array(bw * bh * 16);
  let o = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      for (let c = 0; c < 2; c++) {
        for (let py = 0; py < 4; py++) {
          const y = Math.min(height - 1, by * 4 + py);
          for (let px = 0; px < 4; px++) {
            const x = Math.min(width - 1, bx * 4 + px);
            bc4Vals[py * 4 + px] = pixels[(y * width + x) * channels + c];
          }
        }
        encodeBc4Block(out, o + c * 8);
      }
      o += 16;
    }
  }
  return out;
}

/** Decodes BC1 blocks to RGBA (4-color and 3-color modes). */
export function decodeBC1(blocks, width, height, offset = 0) {
  const out = new Uint8Array(width * height * 4);
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  const p = new Uint8Array(16);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const o = offset + (by * bw + bx) * 8;
      const c0 = blocks[o] | (blocks[o + 1] << 8);
      const c1 = blocks[o + 2] | (blocks[o + 3] << 8);
      const e = [EXPAND5[c0 >> 11], EXPAND6[(c0 >> 5) & 63], EXPAND5[c0 & 31], EXPAND5[c1 >> 11], EXPAND6[(c1 >> 5) & 63], EXPAND5[c1 & 31]];
      for (let c = 0; c < 3; c++) {
        p[c] = e[c];
        p[4 + c] = e[3 + c];
        if (c0 > c1) {
          p[8 + c] = Math.round((2 * e[c] + e[3 + c]) / 3);
          p[12 + c] = Math.round((e[c] + 2 * e[3 + c]) / 3);
        } else {
          p[8 + c] = Math.round((e[c] + e[3 + c]) / 2);
          p[12 + c] = 0;
        }
      }
      p[3] = p[7] = p[11] = 255;
      p[15] = c0 > c1 ? 255 : 0;
      const mask = (blocks[o + 4] | (blocks[o + 5] << 8) | (blocks[o + 6] << 16) | (blocks[o + 7] << 24)) >>> 0;
      for (let i = 0; i < 16; i++) {
        const x = bx * 4 + (i & 3);
        const y = by * 4 + (i >> 2);
        if (x >= width || y >= height) continue;
        const k = (mask >>> (2 * i)) & 3;
        out.set(p.subarray(k * 4, k * 4 + 4), (y * width + x) * 4);
      }
    }
  }
  return out;
}

/** Decodes BC5 blocks to two-channel 8-bit data (R, G interleaved). */
export function decodeBC5(blocks, width, height, offset = 0) {
  const out = new Uint8Array(width * height * 2);
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  const v = new Float64Array(8);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      for (let c = 0; c < 2; c++) {
        const o = offset + (by * bw + bx) * 16 + c * 8;
        const r0 = blocks[o];
        const r1 = blocks[o + 1];
        v[0] = r0;
        v[1] = r1;
        if (r0 > r1) {
          for (let k = 1; k < 7; k++) v[k + 1] = ((7 - k) * r0 + k * r1) / 7;
        } else {
          for (let k = 1; k < 5; k++) v[k + 1] = ((5 - k) * r0 + k * r1) / 5;
          v[6] = 0;
          v[7] = 255;
        }
        let bits = 0n;
        for (let i = 0; i < 6; i++) bits |= BigInt(blocks[o + 2 + i]) << BigInt(8 * i);
        for (let i = 0; i < 16; i++) {
          const x = bx * 4 + (i & 3);
          const y = by * 4 + (i >> 2);
          if (x >= width || y >= height) continue;
          const k = Number((bits >> BigInt(3 * i)) & 7n);
          out[(y * width + x) * 2 + c] = Math.round(v[k]);
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// DDS files
// ---------------------------------------------------------------------------

function levelBytes(width, height, dxgi) {
  return Math.ceil(width / 4) * Math.ceil(height / 4) * BLOCK_BYTES[dxgi];
}

/** Returns the DX10 DDS header for a 2D texture with `mips` levels. */
export function ddsHeader(width, height, mips, dxgi) {
  const buf = new ArrayBuffer(DDS_HEADER_BYTES);
  const dv = new DataView(buf);
  const u32 = (off, v) => dv.setUint32(off, v >>> 0, true);
  u32(0, 0x20534444);
  u32(4, 124);
  u32(8, DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT | DDSD_MIPMAPCOUNT | DDSD_LINEARSIZE);
  u32(12, height);
  u32(16, width);
  u32(20, levelBytes(width, height, dxgi));
  u32(24, 0);
  u32(28, mips);
  u32(76, 32);
  u32(80, DDPF_FOURCC);
  u32(84, FOURCC_DX10);
  u32(108, DDSCAPS_COMPLEX | DDSCAPS_MIPMAP | DDSCAPS_TEXTURE);
  u32(128, dxgi);
  u32(132, D3D10_RESOURCE_DIMENSION_TEXTURE2D);
  u32(136, 0);
  u32(140, 1);
  u32(144, 0);
  return new Uint8Array(buf);
}

/** Joins a header and compressed levels (largest first) into one DDS file. */
function assembleDds(width, height, dxgi, levels) {
  const header = ddsHeader(width, height, levels.length, dxgi);
  const total = header.length + levels.reduce((s, l) => s + l.length, 0);
  const out = new Uint8Array(total);
  out.set(header, 0);
  let o = header.length;
  for (const l of levels) {
    out.set(l, o);
    o += l.length;
  }
  return out;
}

/**
 * Parses and validates a DDS file written by this module.
 * Returns `{ width, height, mips, dxgi, levels: [{ width, height, offset, size }] }` or throws.
 */
export function parseDds(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < DDS_HEADER_BYTES || dv.getUint32(0, true) !== 0x20534444) throw new Error('bad magic');
  const size = dv.getUint32(4, true);
  const flags = dv.getUint32(8, true);
  const height = dv.getUint32(12, true);
  const width = dv.getUint32(16, true);
  const linearSize = dv.getUint32(20, true);
  const mips = dv.getUint32(28, true);
  const pfSize = dv.getUint32(76, true);
  const pfFlags = dv.getUint32(80, true);
  const fourcc = dv.getUint32(84, true);
  const caps = dv.getUint32(108, true);
  const dxgi = dv.getUint32(128, true);
  const dim = dv.getUint32(132, true);
  const arraySize = dv.getUint32(140, true);
  if (size !== 124 || pfSize !== 32 || !(pfFlags & DDPF_FOURCC) || fourcc !== FOURCC_DX10) throw new Error('bad header');
  const needFlags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT | DDSD_MIPMAPCOUNT | DDSD_LINEARSIZE;
  if ((flags & needFlags) !== needFlags) throw new Error('missing header flags');
  if (caps !== (DDSCAPS_COMPLEX | DDSCAPS_MIPMAP | DDSCAPS_TEXTURE)) throw new Error('bad caps');
  if (!BLOCK_BYTES[dxgi] || dim !== D3D10_RESOURCE_DIMENSION_TEXTURE2D || arraySize !== 1) throw new Error('bad DX10 header');
  if (mips !== mipCount(width, height)) throw new Error(`mip count ${mips}, expected ${mipCount(width, height)}`);
  if (linearSize !== levelBytes(width, height, dxgi)) throw new Error('bad linear size');
  const levels = [];
  let offset = DDS_HEADER_BYTES;
  let w = width;
  let h = height;
  for (let i = 0; i < mips; i++) {
    const s = levelBytes(w, h, dxgi);
    levels.push({ width: w, height: h, offset, size: s });
    offset += s;
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  if (bytes.length !== offset) throw new Error(`file size ${bytes.length}, expected ${offset}`);
  return { width, height, mips, dxgi, levels };
}

/** Writes color data as BC1; mips are filtered in linear space and converted per level. */
function encodeColor(linear, srgb) {
  const dxgi = srgb ? DXGI_BC1_UNORM_SRGB : DXGI_BC1_UNORM;
  return assembleDds(linear.width, linear.height, dxgi, colorLevels(linear, srgb));
}

function colorLevels(linear, srgb) {
  const levels = [];
  forEachMip(linear, (lvl) => {
    const n = lvl.width * lvl.height * 3;
    const u8 = new Uint8Array(n);
    const d = lvl.data;
    if (srgb) for (let i = 0; i < n; i++) u8[i] = linearToSrgbU8(d[i]);
    else for (let i = 0; i < n; i++) u8[i] = unitToU8(d[i]);
    levels.push(encodeBC1(u8, lvl.width, lvl.height, 3));
  });
  return levels;
}

/** Writes single-channel data as gray BC1 UNORM. */
function encodeGray(value) {
  const levels = [];
  forEachMip(value, (lvl) => {
    const n = lvl.width * lvl.height;
    const u8 = new Uint8Array(n);
    for (let i = 0; i < n; i++) u8[i] = unitToU8(lvl.data[i]);
    levels.push(encodeBC1(u8, lvl.width, lvl.height, 1));
  });
  return assembleDds(value.width, value.height, DXGI_BC1_UNORM, levels);
}

/** Writes unit DirectX tangent-space normals as unsigned octahedral BC5. */
function encodeNormal(normals) {
  const levels = [];
  forEachMip(normals, (lvl) => {
    const n = lvl.width * lvl.height;
    const u8 = new Uint8Array(n * 2);
    const d = lvl.data;
    for (let i = 0; i < n; i++) {
      const x = d[i * 3];
      const y = d[i * 3 + 1];
      const z = Math.max(d[i * 3 + 2], 0);
      const l1 = Math.max(Math.abs(x) + Math.abs(y) + z, 1e-8);
      const vx = x / l1;
      const vy = y / l1;
      u8[i * 2] = unitToU8((vx + vy) * 0.5 + 0.5);
      u8[i * 2 + 1] = unitToU8((vx - vy) * 0.5 + 0.5);
    }
    levels.push(encodeBC5(u8, lvl.width, lvl.height, 2));
  }, true);
  return assembleDds(normals.width, normals.height, DXGI_BC5_UNORM, levels);
}

/**
 * Encodes 8-bit pixels (`channels` per pixel: 1 or 3 for BC1, 2 for BC5) as a DDS file with a
 * full mip chain, filtered on the stored values.
 */
export function encodeDds(pixels, width, height, channels, dxgi) {
  const img = makeImage(width, height, channels);
  for (let i = 0; i < img.data.length; i++) img.data[i] = pixels[i] / 255;
  if (dxgi === DXGI_BC5_UNORM) {
    const levels = [];
    forEachMip(img, (lvl) => {
      const u8 = new Uint8Array(lvl.width * lvl.height * channels);
      for (let i = 0; i < u8.length; i++) u8[i] = unitToU8(lvl.data[i]);
      levels.push(encodeBC5(u8, lvl.width, lvl.height, channels));
    });
    return assembleDds(width, height, dxgi, levels);
  }
  if (channels === 1) return encodeGray(img);
  return assembleDds(width, height, dxgi, colorLevels(img, false));
}

// ---------------------------------------------------------------------------
// Deterministic noise: numpy's default_rng (PCG64 seeded through SeedSequence).
// ---------------------------------------------------------------------------

const M32 = 0xffffffff;

function seedSequenceState(seed, nWords32) {
  const INIT_A = 0x43b0d7e5, MULT_A = 0x931e8875, INIT_B = 0x8b51f9dd, MULT_B = 0x58f38ded;
  const MIX_MULT_L = 0xca01f9dd, MIX_MULT_R = 0x4973f715;
  const entropy = [];
  let s = BigInt(seed);
  do {
    entropy.push(Number(s & 0xffffffffn));
    s >>= 32n;
  } while (s > 0n);
  let hashConst = INIT_A;
  const hashmix = (value) => {
    value = (value ^ hashConst) >>> 0;
    hashConst = Math.imul(hashConst, MULT_A) >>> 0;
    value = Math.imul(value, hashConst) >>> 0;
    return (value ^ (value >>> 16)) >>> 0;
  };
  const mix = (x, y) => {
    const r = (Math.imul(MIX_MULT_L, x) - Math.imul(MIX_MULT_R, y)) >>> 0;
    return (r ^ (r >>> 16)) >>> 0;
  };
  const pool = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) pool[i] = hashmix(i < entropy.length ? entropy[i] : 0);
  for (let src = 0; src < 4; src++) {
    for (let dst = 0; dst < 4; dst++) if (src !== dst) pool[dst] = mix(pool[dst], hashmix(pool[src]));
  }
  for (let src = 4; src < entropy.length; src++) {
    for (let dst = 0; dst < 4; dst++) pool[dst] = mix(pool[dst], hashmix(entropy[src]));
  }
  let hb = INIT_B;
  const out = [];
  for (let i = 0; i < nWords32; i++) {
    let v = (pool[i % 4] ^ hb) >>> 0;
    hb = Math.imul(hb, MULT_B) >>> 0;
    v = Math.imul(v, hb) >>> 0;
    out.push((v ^ (v >>> 16)) >>> 0);
  }
  return out;
}

/** Float32 uniform generator equivalent to `numpy.random.default_rng(seed).random(dtype=float32)`. */
export class NumpyRng {
  constructor(seed) {
    const w = seedSequenceState(seed, 8);
    const u64 = i => (BigInt(w[i * 2 + 1]) << 32n) | BigInt(w[i * 2]);
    const initState = (u64(0) << 64n) | u64(1);
    const initSeq = (u64(2) << 64n) | u64(3);
    this.mask = (1n << 128n) - 1n;
    this.mult = 0x2360ed051fc65da44385df649fccf645n;
    this.inc = ((initSeq << 1n) | 1n) & this.mask;
    this.state = 0n;
    this.step();
    this.state = (this.state + initState) & this.mask;
    this.step();
    this.spare = -1;
  }

  step() {
    this.state = (this.state * this.mult + this.inc) & this.mask;
  }

  next32() {
    if (this.spare >= 0) {
      const v = this.spare;
      this.spare = -1;
      return v;
    }
    this.step();
    const hi = this.state >> 64n;
    const lo = this.state & 0xffffffffffffffffn;
    const rot = Number(this.state >> 122n);
    const x = hi ^ lo;
    const out = ((x >> BigInt(rot)) | (x << BigInt((64 - rot) & 63))) & 0xffffffffffffffffn;
    this.spare = Number(out >> 32n);
    return Number(out & 0xffffffffn);
  }

  /** Fills a Float32Array of `n` values in [0, 1). */
  random(n) {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = (this.next32() >>> 8) * (1 / 16777216);
    return out;
  }
}

/** Returns a (size x size) bicubic value-noise field in roughly [0, 1]. */
function smoothNoise(rng, size, grid) {
  const raw = { width: grid, height: grid, channels: 1, data: rng.random(grid * grid) };
  const img = resize(raw, size, size, 'bicubic');
  const d = img.data;
  for (let i = 0; i < d.length; i++) d[i] = Math.min(1, Math.max(0, d[i]));
  return d;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(text) {
  const bytes = new TextEncoder().encode(text);
  let c = M32;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ M32) >>> 0;
}

// ---------------------------------------------------------------------------
// Atlas helpers
// ---------------------------------------------------------------------------

function innerSize(tile) {
  return tile - 2 * Math.round(tile * PAD_FRACTION);
}

/** Writes an inner image into atlas tile `t`, edge-extending it to the full tile (the inset). */
function placeTile(atlas, inner, t, tile) {
  const ch = atlas.channels;
  const pad = (tile - inner.width) >> 1;
  const row = Math.floor(t / ATLAS_COLS);
  const col = t % ATLAS_COLS;
  const n = inner.width;
  for (let y = 0; y < tile; y++) {
    const sy = Math.min(n - 1, Math.max(0, y - pad));
    const dst = ((row * tile + y) * atlas.width + col * tile) * ch;
    for (let x = 0; x < tile; x++) {
      const sx = Math.min(n - 1, Math.max(0, x - pad));
      const s = (sy * n + sx) * ch;
      for (let c = 0; c < ch; c++) atlas.data[dst + x * ch + c] = inner.data[s + c];
    }
  }
}

function tiledAtlas(inner, tile) {
  const atlas = makeImage(ATLAS_COLS * tile, ATLAS_ROWS * tile, inner.channels);
  for (let t = 0; t < ATLAS_COLS * ATLAS_ROWS; t++) placeTile(atlas, inner, t, tile);
  return atlas;
}

// ---------------------------------------------------------------------------
// Leaf atlases
// ---------------------------------------------------------------------------

function leafSpeciesParams(speciesId) {
  const f = SPECIES[speciesId].foliage;
  return { baseHex: f.baseHex, remixTint: f.remixTint, remixSunTint: f.remixSunTint, autumnPalette: f.autumnPalette ?? [] };
}

/**
 * The leaf's diffuse transmission as one color: the summer tile's albedo through the transmittance rule
 * of the atlas (`min(1.5 R, 0.9 - R)`, times 0.8 for the average vein mask). The runtime weighs light
 * reaching a thin-opaque surface from behind by `subsurface_single_scattering_albedo` (shadow rays and
 * light sampling), so this must be the leaf's own small transmission, not a bright constant.
 */
export function leafTransmissionColor(speciesId) {
  const sp = leafSpeciesParams(speciesId);
  const key = FOLIAGE_CATALOG[SPECIES[speciesId].foliage.shape] ?? 'oak';
  // The summer tile: the color map, re-tinted by remixTint / base color when a tint is set.
  const map = FOLIAGE_COLOR_MEAN[key];
  const base = hexToLinear(sp.baseHex);
  const tint = sp.remixTint === undefined || sp.remixTint === null ? base : hexToLinear(sp.remixTint);
  return map.map((m, k) => {
    const r = m * tint[k] / base[k];
    return Math.round(Math.max(0, Math.min(r * TRANSMIT_RATIO, MAX_SCATTER - r)) * 0.8 * 1e4) / 1e4;
  });
}

// Autumn tiles match the average shading that the preview gives turned leaves.
const AUTUMN_SHADE = 0.88;
// A leaf transmits a little more light than it reflects, and never scatters more than it receives.
const TRANSMIT_RATIO = 1.5;
const MAX_SCATTER = 0.9;

/** Builds the albedo and transmittance atlases of one species. */
function buildLeafSpecies(speciesId, key, images) {
  const sp = leafSpeciesParams(speciesId);
  const size = innerSize(ALBEDO_TILE);

  // The color map is albedo. Dividing out the base color leaves the detail that each tile re-tints.
  // The detail keeps its brightness, so the summer tile has the albedo of the color map.
  // `foliage.remixTint` (optional) re-tints the exported atlas: the summer tile then has that colour times the
  // map's detail, and the other tiles follow it, so a species can match a scene without a new color map.
  const mapBase = hexToLinear(sp.baseHex);
  const src = toFloat(images[`${FOLIAGE_DIR}/${key}_Color.jpg`], 'linear');
  const detail = resize(src, size, size);
  for (let i = 0; i < detail.data.length; i++) detail.data[i] /= mapBase[i % 3];
  const base = sp.remixTint === undefined || sp.remixTint === null ? mapBase : hexToLinear(sp.remixTint);

  const coord = i => (i + 0.5) / size;
  const margin = new Float32Array(size);
  const tip = new Float32Array(size);
  const gradient = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    margin[i] = smoothstep(0.30, 0.49, Math.abs(coord(i) - 0.5));
    const v = 1 - coord(i);
    tip[i] = smoothstep(0.68, 1.0, v);
    gradient[i] = 0.90 + 0.14 * v;
  }

  const palette = sp.autumnPalette.map(hexToLinear);
  if (!palette.length) palette.push(base);
  while (palette.length < 3) palette.push(palette[0]);

  const atlas = makeImage(ATLAS_COLS * ALBEDO_TILE, ATLAS_ROWS * ALBEDO_TILE, 3);
  const tileImg = makeImage(size, size, 3);
  const td = tileImg.data;
  const dd = detail.data;
  // Writes clip(detail * target * gradient, 0, 0.8) for target(x, y, out3) into tile t.
  const emitTile = (t, target) => {
    const c = [0, 0, 0];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        target(x, y, i, c);
        for (let k = 0; k < 3; k++) td[i * 3 + k] = Math.min(0.8, Math.max(0, dd[i * 3 + k] * c[k] * gradient[y]));
      }
    }
    placeTile(atlas, tileImg, t, ALBEDO_TILE);
  };
  const flat = rgb => (x, y, i, c) => { c[0] = rgb[0]; c[1] = rgb[1]; c[2] = rgb[2]; };

  const rng = new NumpyRng(crc32(speciesId));
  const mottle = (strength) => {
    const n10 = smoothNoise(rng, size, 10);
    const n40 = smoothNoise(rng, size, 40);
    const hue = [smoothNoise(rng, size, 14), smoothNoise(rng, size, 14), smoothNoise(rng, size, 14)];
    return (i, k) => (1 + strength * ((n10[i] * 0.6 + n40[i] * 0.4) - 0.5) * 2) * (1 + 0.5 * strength * (hue[k][i] - 0.5));
  };

  // Sunlit (1) and shaded (2) variants. Sunlit needles are only a little lighter: a yellower outer shell
  // reads as a sick crown on a conifer. `foliage.remixSunTint` ([r, g, b] factors on the base, optional)
  // sets the sunlit tile of any species.
  const conifer = CONIFER_SHAPES.has(SPECIES[speciesId].foliage.shape);
  const sun = sp.remixSunTint ?? (conifer ? [1.1, 1.1, 1.1] : [1.15, 1.12, 0.80]);
  emitTile(0, flat(base));
  emitTile(1, flat(base.map((b, k) => b * sun[k])));
  emitTile(2, flat([base[0] * 0.78, base[1] * 0.88, base[2] * 0.95]));

  // Aged leaf: yellowed blade, small brown spots, browned tip and margins.
  // Evergreen needles age toward a dull olive with dark tips instead: a spruce never yellows
  // like a broadleaf in late summer, and an orange tile reads as dead branches across the crown.
  const aged = conifer
    ? base.map((b, k) => b * [0.9, 0.84, 0.72][k])
    : [0.35, 0.28, 0.08].map((a, k) => base[k] * 0.45 + a * 0.55);
  const brown = conifer ? base.map((b, k) => b * [0.75, 0.55, 0.4][k]) : [0.16, 0.09, 0.035];
  const spotA = smoothNoise(rng, size, 90);
  const spotB = smoothNoise(rng, size, 12);
  const edgeNoise = smoothNoise(rng, size, 24);
  emitTile(3, (x, y, i, c) => {
    const spots = smoothstep(0.74, 0.82, spotA[i]) * smoothstep(0.45, 0.70, spotB[i]);
    const edge = Math.min(1, Math.max(0, (tip[y] + margin[x]) * (0.55 + 0.9 * edgeNoise[i]))) * 0.9;
    const amount = Math.max(spots, edge);
    for (let k = 0; k < 3; k++) c[k] = aged[k] * (1 - amount) + brown[k] * amount;
  });

  for (let p = 0; p < 3; p++) {
    const col = palette[p];
    const m = mottle(0.12);
    emitTile(4 + p, (x, y, i, c) => {
      for (let k = 0; k < 3; k++) c[k] = col[k] * AUTUMN_SHADE * m(i, k);
    });
  }

  // Dead needles keep a darker rust than dead broadleaf blades.
  const dry = conifer ? [0.1, 0.058, 0.028] : [0.26, 0.16, 0.075];
  const m = mottle(0.10);
  emitTile(7, (x, y, i, c) => {
    const dark = 1 - 0.35 * Math.min(1, Math.max(0, margin[x] + 0.6 * tip[y]));
    for (let k = 0; k < 3; k++) c[k] = dry[k] * dark * m(i, k);
  });

  const albedoName = `leaf_${speciesId}_albedo.dds`;
  const albedo = encodeColor(atlas, true);

  // Transmittance at half resolution: the albedo box-filtered by 2 keeps the tile insets aligned.
  const small = downsample(atlas);
  const sssInner = innerSize(DETAIL_TILE);
  const thin = resize(toFloat(images[`${FOLIAGE_DIR}/${key}_Subsurface.png`], 'L'), sssInner, sssInner);
  const thinAtlas = tiledAtlas(thin, DETAIL_TILE);
  const sd = small.data;
  const thd = thinAtlas.data;
  for (let i = 0; i < thd.length; i++) {
    const s = 0.6 + 0.4 * thd[i];
    for (let k = 0; k < 3; k++) {
      const reflectance = Math.max(0, sd[i * 3 + k]);
      sd[i * 3 + k] = Math.max(0, Math.min(reflectance * TRANSMIT_RATIO, MAX_SCATTER - reflectance)) * s;
    }
  }
  return {
    [albedoName]: albedo,
    [`leaf_${speciesId}_transmittance.dds`]: encodeColor(small, false),
  };
}

function buildLeafNormal(key, images) {
  const size = innerSize(DETAIL_TILE);
  const n = toFloat(images[`${FOLIAGE_DIR}/${key}_NormalGL.jpg`], 'RGB');
  for (let i = 0; i < n.data.length; i++) n.data[i] = n.data[i] * 2 - 1;
  const r = resize(n, size, size);
  const d = r.data;
  const fold = !NO_FOLD_SHAPES.has(key);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 3;
      d[i + 1] = -d[i + 1];
      if (fold) {
        const du = (x + 0.5) / size - 0.5;
        d[i] -= 0.22 * Math.sign(du) * smoothstep(0, 0.03, Math.abs(du));
      }
    }
  }
  normalizeInPlace(r);
  return { [`leaf_${key}_normal.dds`]: encodeNormal(tiledAtlas(r, DETAIL_TILE)) };
}

function buildLeafRoughness(key, images) {
  const size = innerSize(DETAIL_TILE);
  const r = resize(toFloat(images[`${FOLIAGE_DIR}/${key}_Roughness.jpg`], 'L'), size, size);
  for (let i = 0; i < r.data.length; i++) r.data[i] = Math.min(1, Math.max(0.05, r.data[i] * 1.2));
  return { [`leaf_${key}_roughness.dds`]: encodeGray(tiledAtlas(r, DETAIL_TILE)) };
}

// ---------------------------------------------------------------------------
// Bark and exposed wood
// ---------------------------------------------------------------------------

function cappedSize(width, height) {
  const scale = Math.min(1, SURFACE_MAX_SIZE / Math.max(width, height));
  return [
    Math.max(4, Math.floor(Math.trunc(width * scale) / 4) * 4),
    Math.max(4, Math.floor(Math.trunc(height * scale) / 4) * 4),
  ];
}

function barkSource(entry, slot) {
  return `${BARK_DIR}/${entry.folder}/${entry[slot]}`;
}

/** Converts one color, normal or roughness map of an opaque surface to DDS. */
function buildSurfaceMap(name, slot, img) {
  if (slot === 'color') {
    const src = toFloat(img, 'linear');
    const [w, h] = cappedSize(src.width, src.height);
    const r = resize(src, w, h);
    for (let i = 0; i < r.data.length; i++) r.data[i] = Math.min(1, Math.max(0, r.data[i]));
    return { [name]: encodeColor(r, true) };
  }
  if (slot === 'normal') {
    const n = toFloat(img, 'RGB');
    for (let i = 0; i < n.data.length; i++) n.data[i] = n.data[i] * 2 - 1;
    const [w, h] = cappedSize(n.width, n.height);
    const r = resize(n, w, h);
    for (let i = 1; i < r.data.length; i += 3) r.data[i] = -r.data[i];
    return { [name]: encodeNormal(normalizeInPlace(r)) };
  }
  const g = toFloat(img, 'L');
  const [w, h] = cappedSize(g.width, g.height);
  const r = resize(g, w, h);
  for (let i = 0; i < r.data.length; i++) r.data[i] = Math.min(1, Math.max(0, r.data[i]));
  return { [name]: encodeGray(r) };
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

const LEAF_KEYS = new Set(Object.values(FOLIAGE_CATALOG));

/**
 * Describes how to build a contract DDS file: `{ key, sources, build(images) }`, where `sources`
 * are image paths relative to the bundled `textures/` folder and `build` returns
 * `{ [fileName]: Uint8Array }` (it may include sibling files built from the same work).
 * Returns null for names outside the contract.
 */
export function describeRemixTexture(fileName) {
  let m = /^leaf_(.+)_(albedo|transmittance)\.dds$/.exec(fileName);
  if (m && SPECIES[m[1]]) {
    const speciesId = m[1];
    const key = FOLIAGE_CATALOG[SPECIES[speciesId].foliage.shape] ?? 'oak';
    return {
      key: `leaf-species:${speciesId}`,
      sources: [`${FOLIAGE_DIR}/${key}_Color.jpg`, `${FOLIAGE_DIR}/${key}_Subsurface.png`],
      build: images => buildLeafSpecies(speciesId, key, images),
    };
  }
  m = /^leaf_(.+)_(normal|roughness)\.dds$/.exec(fileName);
  if (m && LEAF_KEYS.has(m[1])) {
    const key = m[1];
    if (m[2] === 'normal') {
      return { key: fileName, sources: [`${FOLIAGE_DIR}/${key}_NormalGL.jpg`], build: images => buildLeafNormal(key, images) };
    }
    return { key: fileName, sources: [`${FOLIAGE_DIR}/${key}_Roughness.jpg`], build: images => buildLeafRoughness(key, images) };
  }
  m = /^exposed_wood_(albedo|normal|roughness)\.dds$/.exec(fileName);
  if (m) {
    const slot = m[1] === 'albedo' ? 'color' : m[1];
    const source = getExposedWoodUrls(WOOD_DIR)[slot];
    return { key: fileName, sources: [source], build: images => buildSurfaceMap(fileName, slot, images[source]) };
  }
  m = /^bark_(.+)_(albedo|normal|roughness)\.dds$/.exec(fileName);
  if (m && BARK_CATALOG[m[1]]) {
    const preset = m[1];
    const slot = m[2] === 'albedo' ? 'color' : m[2];
    if (!BARK_CATALOG[preset][slot]) return null;
    const source = barkSource(BARK_CATALOG[preset], slot);
    return { key: fileName, sources: [source], build: images => buildSurfaceMap(fileName, slot, images[source]) };
  }
  return null;
}

/** Loads the sources of a job with `loadImage` and builds its files. */
export async function buildRemixTextureJob(fileName, loadImage) {
  const job = describeRemixTexture(fileName);
  if (!job) throw new Error(`${fileName} is not a Remix texture this exporter can build.`);
  const images = {};
  for (const src of job.sources) images[src] = await loadImage(src);
  return job.build(images);
}

/**
 * Creates a texture provider that builds contract DDS files on demand and caches them by file
 * name. Pass `loadImage(path)`, which resolves a source path relative to `textures/` to a decoded
 * RGBA image, or `buildFiles(fileName)`, which resolves to the `{ [fileName]: bytes }` of the job
 * that builds `fileName` (for example in a worker). `get(fileName)` resolves to the DDS bytes;
 * `has(fileName)` tells whether they are cached.
 */
export function createRemixTextureProvider({ loadImage = null, buildFiles = null }) {
  if (!buildFiles && !loadImage) throw new Error('createRemixTextureProvider needs loadImage or buildFiles.');
  const build = buildFiles ?? (fileName => buildRemixTextureJob(fileName, loadImage));
  const cache = new Map();
  const running = new Map();
  return {
    async get(fileName) {
      if (cache.has(fileName)) return cache.get(fileName);
      const job = describeRemixTexture(fileName);
      if (!job) throw new Error(`${fileName} is not a Remix texture this exporter can build.`);
      if (!running.has(job.key)) running.set(job.key, Promise.resolve().then(() => build(fileName)).finally(() => running.delete(job.key)));
      const files = await running.get(job.key);
      for (const [name, bytes] of Object.entries(files)) cache.set(name, bytes);
      if (!cache.has(fileName)) throw new Error(`Building ${fileName} produced no file.`);
      return cache.get(fileName);
    },
    has(fileName) {
      return cache.has(fileName);
    },
  };
}
