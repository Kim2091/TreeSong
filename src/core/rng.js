/**
 * Deterministic PRNG (Mulberry32) and 3D continuous noise / curl fields.
 * Every seed reproduces bit-identical skeletons, welds, wounds, and foliage.
 */

export class RNG {
  constructor(seed = 1337) {
    this.state = (seed >>> 0) || 1;
  }

  /** Uniform float in [0, 1). */
  next() {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform float in [min, max). */
  range(min, max) {
    return min + (max - min) * this.next();
  }

  /** Integer in [min, max] inclusive. */
  int(min, max) {
    return Math.floor(this.range(min, max + 1));
  }

  /** Signed float in [-1, 1). */
  signed() {
    return this.next() * 2 - 1;
  }

  /** Approximate Gaussian with mean 0, std 1 (sum of 3 uniforms). */
  gaussian() {
    return (this.next() + this.next() + this.next() - 1.5) * 1.1547005;
  }

  /** Pick an item from an array. */
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length) % arr.length];
  }

  /** Fork an independent deterministic child stream. */
  fork(salt) {
    return new RNG((this.state ^ Math.imul((salt >>> 0) + 1, 0x9e3779b1)) >>> 0);
  }
}

export function hash3(ix, iy, iz, seed = 0) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647) + Math.imul(seed, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 3D value noise in [0, 1]. */
export function noise3D(x, y, z, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const w = fz * fz * (3 - 2 * fz);
  const lerp = (a, b, t) => a + (b - a) * t;
  const n00 = lerp(hash3(ix, iy, iz, seed), hash3(ix + 1, iy, iz, seed), u);
  const n10 = lerp(hash3(ix, iy + 1, iz, seed), hash3(ix + 1, iy + 1, iz, seed), u);
  const n01 = lerp(hash3(ix, iy, iz + 1, seed), hash3(ix + 1, iy, iz + 1, seed), u);
  const n11 = lerp(hash3(ix, iy + 1, iz + 1, seed), hash3(ix + 1, iy + 1, iz + 1, seed), u);
  return lerp(lerp(n00, n10, v), lerp(n01, n11, v), w);
}

/** Multi-octave 3D fractional Brownian motion in [0, 1]. */
export function fbm3D(x, y, z, seed = 0, octaves = 3) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise3D(x * freq, y * freq, z * freq, seed + i * 1013);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

/** Smooth 3D vector turbulence in [-1, 1]^3 for organic limb meandering. */
export function curlNoise3D(x, y, z, seed = 0, out = { x: 0, y: 0, z: 0 }) {
  out.x = noise3D(x, y, z, seed) * 2 - 1;
  out.y = noise3D(x + 17.3, y - 9.1, z + 5.7, seed ^ 0x51a7) * 2 - 1;
  out.z = noise3D(x - 11.4, y + 23.8, z - 13.2, seed ^ 0x9e37) * 2 - 1;
  return out;
}

/**
 * Ridged / turbulent 3D noise (Chalmers Sec. 2.2.2) in [0, 1].
 * Produces crisp interconnected fissure ridges ideal for gnarled bark crevices.
 */
export function ridged3D(x, y, z, seed = 0, octaves = 2) {
  let sum = 0;
  let amp = 0.6;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = noise3D(x * freq, y * freq, z * freq, seed + i * 2029) * 2 - 1;
    const r = 1 - Math.abs(n);
    sum += amp * r * r;
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return sum / norm;
}

/**
 * Fast 3D Worley cellular distance in [0, 1] (HPG 2025 Fig. 3 bark plate displacement).
 * Returns clamped F1 distance to nearest jittered cell feature point.
 */
export function worley3D(x, y, z, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  let minD2 = 4.0;
  for (let dx = -1; dx <= 1; dx++) {
    const cx = ix + dx;
    for (let dy = -1; dy <= 1; dy++) {
      const cy = iy + dy;
      for (let dz = -1; dz <= 1; dz++) {
        const cz = iz + dz;
        const fx = cx + hash3(cx, cy, cz, seed);
        const fy = cy + hash3(cx, cy, cz, seed ^ 0x45d9f3b);
        const fz = cz + hash3(cx, cy, cz, seed ^ 0x119de1f3);
        const rx = fx - x, ry = fy - y, rz = fz - z;
        const d2 = rx * rx + ry * ry + rz * rz;
        if (d2 < minD2) minD2 = d2;
      }
    }
  }
  return Math.min(1, Math.sqrt(minD2));
}
