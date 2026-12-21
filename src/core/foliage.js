/**
 * TreeSong Sculpted 3D Opaque Foliage Mesher
 * - 100% opaque double-sided 3D geometry (zero alpha cards — RTX Remix path-tracing ready)
 * - Real 3D V-cupped midribs, rounded obcordate heart-notched 5-petal sakura flowers,
 *   5-lobed palmate Maple & Sycamore, bilobed cleft Ginkgo fans, pinnate Ash fronds
 * - Deterministic leaf wear/damage (insect bites, curls, creases, torn tips)
 * - High and ultra tiers with botanical margins, curved blades and petioles (leaf-highpoly.js)
 * - 5-view outer-crown-priority LOD site selection + canopy AO + linear-space autumnMix
 */
import * as THREE from 'three';
import { LeafShape, CONIFER_SHAPES } from './species.js';
import { buildHighPolyLeaf } from './leaf-highpoly.js';
import { RNG } from './rng.js';

/**
 * Every leaf tier:
 * - `inner`: the template tier for sites deep in the crown.
 * - `creasable`: whether the midrib crease option applies.
 * - `highPoly`: whether the template comes from leaf-highpoly.js.
 */
const TIER_INFO = Object.freeze({
  ultra: { inner: 'high', creasable: false, highPoly: true },
  high: { inner: 'high', creasable: false, highPoly: true },
  hero: { inner: 'mid', creasable: true, highPoly: false },
  mid: { inner: 'mid', creasable: false, highPoly: false },
  far: { inner: 'far', creasable: false, highPoly: false },
});

function leafTierInfo(tier) {
  if (!Object.hasOwn(TIER_INFO, tier)) throw new Error(`Unknown leaf tier: ${tier}`);
  return TIER_INFO[tier];
}

/** Template tier for the inner-crown sites of a tree built at `tier`. */
export function innerLeafTier(tier) {
  return leafTierInfo(tier).inner;
}

// Botanical half-width profiles: [axial distance y in (0,1), half-width]
const PROFILES = {
  oak: [
    [0.10, 0.015], [0.24, 0.155], [0.34, 0.085], [0.47, 0.250],
    [0.58, 0.275], [0.66, 0.118], [0.77, 0.230], [0.92, 0.125],
  ],
  aspen: [
    [0.18, 0.195], [0.38, 0.318], [0.62, 0.275], [0.84, 0.135],
  ],
  birch: [
    [0.18, 0.172], [0.38, 0.290], [0.62, 0.242], [0.83, 0.116],
  ],
  elm: [
    [0.16, 0.145], [0.38, 0.252], [0.64, 0.228], [0.85, 0.106],
  ],
  cherry: [
    [0.16, 0.120], [0.38, 0.212], [0.64, 0.190], [0.86, 0.088],
  ],
  willow: [
    [0.20, 0.068], [0.48, 0.092], [0.76, 0.060],
  ],
  leaflet: [
    [0.22, 0.118], [0.50, 0.158], [0.78, 0.095],
  ],
  stalk: [[0.06, 0.014], [0.88, 0.007]],
};

const OAK_OUTLINE = {
  // Smooth rounded thumb-lobes & broad rounded terminal apex (14 tris hero, 8 mid, 4 far)
  hero: [
    [0.24, 0.155], [0.34, 0.085], [0.47, 0.252],
    [0.58, 0.278], [0.66, 0.118], [0.77, 0.232], [0.92, 0.128],
  ],
  mid: [
    [0.28, 0.198], [0.42, 0.116], [0.60, 0.272], [0.86, 0.165],
  ],
  far: [
    [0.36, 0.228], [0.76, 0.238],
  ],
};

const PALMATE_MAPLE = {
  // Rounded basal shoulders + crisp 5-lobed palmate maple leaf (10 tris hero, 6 mid, 4 far)
  hero: [
    [0.24, 0.192], [0.38, 0.435], [0.49, 0.205], [0.68, 0.485], [0.79, 0.195],
  ],
  mid: [
    [0.38, 0.425], [0.50, 0.220], [0.70, 0.472],
  ],
  far: [
    [0.38, 0.415], [0.72, 0.432],
  ],
};

const PALMATE_SYCAMORE = {
  hero: [
    [0.24, 0.215], [0.39, 0.455], [0.50, 0.250], [0.67, 0.490], [0.80, 0.225],
  ],
  mid: [
    [0.39, 0.445], [0.51, 0.255], [0.69, 0.478],
  ],
  far: [
    [0.38, 0.430], [0.72, 0.445],
  ],
};

const HERO_STATIONS = {
  // 4 smooth rounded stations (8 tris) for ovate/cordate leaves — zero triangular diamonds!
  aspen: PROFILES.aspen,
  birch: PROFILES.birch,
  elm: PROFILES.elm,
  cherry: PROFILES.cherry,
  willow: PROFILES.willow,
  leaflet: PROFILES.leaflet,
};

const MID_STATIONS = {
  // 3 smooth rounded stations (6 tris) — still gracefully rounded for inner crown & LOD1!
  aspen: [[0.24, 0.265], [0.52, 0.312], [0.79, 0.185]],
  birch: [[0.24, 0.235], [0.52, 0.285], [0.78, 0.155]],
  elm: [[0.24, 0.205], [0.52, 0.252], [0.80, 0.145]],
  cherry: [[0.24, 0.172], [0.52, 0.212], [0.80, 0.122]],
  willow: [[0.32, 0.085], [0.72, 0.068]],
  leaflet: [[0.32, 0.142], [0.72, 0.112]],
};

const FAR_STATIONS = {
  // 2 rounded stations (4 tris) — soft rounded oval even at LOD2, NEVER a 2-tri diamond!
  aspen: [[0.34, 0.305], [0.72, 0.240]],
  birch: [[0.34, 0.278], [0.72, 0.202]],
  elm: [[0.34, 0.242], [0.72, 0.192]],
  cherry: [[0.34, 0.202], [0.72, 0.162]],
  willow: [[0.34, 0.086], [0.72, 0.066]],
  leaflet: [[0.34, 0.146], [0.72, 0.112]],
};

function applyDamageDeform(x, y, z, halfW, variant, damagePattern, broad) {
  let dry = 0;
  if (damagePattern < 0) return { x, y, z, dry };
  const side = damagePattern % 2 ? 1 : -1;
  const rolled = damagePattern >= 8 && damagePattern < 12;
  const creased = damagePattern >= 12;
  const tornTip = !broad || damagePattern % 4 >= 2;
  const biteY = (damagePattern >= 4 ? 0.62 : 0.48) + variant * 0.035;

  if (rolled) {
    const edge = Math.max(0, (side * x) / halfW);
    const roll = THREE.MathUtils.smoothstep(y, 0.16, 0.78) * (broad ? edge : 1);
    x *= 1 - 0.38 * roll;
    z -= (broad ? 0.88 * halfW : 0.10) * roll;
    dry = 0.82 * roll;
  } else if (creased) {
    const hinge = 0.50 + 0.08 * variant + (0.10 * side * x) / halfW;
    const reach = Math.max(0, y - hinge);
    const bend = 0.62 + 0.14 * variant;
    y -= (1 - Math.cos(bend)) * reach;
    z -= Math.sin(bend) * reach;
    dry = 0.46 * THREE.MathUtils.smoothstep(reach, 0, 0.24);
  } else if (tornTip) {
    const cut = 0.74 + (0.12 * side * x) / halfW;
    const missing = Math.max(0, y - cut);
    dry = THREE.MathUtils.smoothstep(y - cut, -0.06, 0.05);
    y -= 0.90 * missing;
    x += side * halfW * missing * 0.42;
    z -= missing * 0.16;
  } else if (x * side > 0) {
    const dist = Math.abs(y - biteY) / 0.26;
    const bite = Math.sqrt(Math.max(0, 1 - dist * dist));
    x *= 1 - 0.56 * bite;
    z -= 0.025 * bite;
    dry = 0.76 * bite;
  }
  return { x, y, z, dry };
}

// Midrib vertices used by the optional hero crease: two points split each leaf half
// into a left and a right panel that fold up from a sunken midrib.
const CREASE_MIDRIB_Y = [1 / 3, 2 / 3];
const CREASE_DEPTH = 0.30;

/** Half-width of a station profile at axial position y (0 at the root and tip). */
function profileWidthAt(stations, y) {
  let prevY = 0, prevW = 0;
  for (const [sy, sw] of stations) {
    if (y <= sy) return prevW + (sw - prevW) * ((y - prevY) / Math.max(1e-6, sy - prevY));
    prevY = sy; prevW = sw;
  }
  return prevW * (1 - (y - prevY) / Math.max(1e-6, 1 - prevY));
}

/**
 * Triangulate a creased leaf from n stations. Vertex numbering:
 * 0 = root, 1..n = right stations (ascending y), n+1 = tip,
 * n+2..2n+1 = left stations (descending y), 2n+2.. = midrib points.
 */
function creasedLeafTriangles(stations) {
  const n = stations.length;
  const mids = CREASE_MIDRIB_Y.map((_, k) => 2 * n + 2 + k);
  const right = [0, ...stations.map((_, i) => 1 + i), n + 1, ...mids.slice().reverse()];
  const left = [0, ...mids, n + 1, ...stations.map((_, i) => n + 2 + i)];
  const pt = (id) => {
    if (id === 0) return new THREE.Vector2(0, 0);
    if (id === n + 1) return new THREE.Vector2(0, 1);
    if (id >= 2 * n + 2) return new THREE.Vector2(0, CREASE_MIDRIB_Y[id - 2 * n - 2]);
    if (id <= n) return new THREE.Vector2(stations[id - 1][1], stations[id - 1][0]);
    const s = stations[2 * n + 1 - id];
    return new THREE.Vector2(-s[1], s[0]);
  };
  const out = [];
  for (const poly of [right, left]) {
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(poly.map(pt), [])) {
      out.push(poly[a], poly[b], poly[c]);
    }
  }
  return out;
}

function makeContourTemplate(stationsByTier, tier, baseHex, variant, damagePattern, opts = {}) {
  const stations = stationsByTier[tier];
  const maxW = opts.maxW ?? 0.49;
  const uvSpan = opts.uvSpan ?? 0.96;
  const arch = opts.arch ?? 0.042;
  const droop = opts.droop ?? 0.025;
  const cupAmt = opts.cup ?? 0.048;

  const crease = Boolean(opts.crease);
  const outline = [
    new THREE.Vector2(0, 0),
    ...stations.map(([y, x]) => new THREE.Vector2(x, y)),
    new THREE.Vector2(0, 1),
    ...stations.slice().reverse().map(([y, x]) => new THREE.Vector2(-x, y)),
  ];
  const tris = crease ? [] : THREE.ShapeUtils.triangulateShape(outline, []);
  if (crease) outline.push(...CREASE_MIDRIB_Y.map(y => new THREE.Vector2(0, y)));
  const color = new THREE.Color(1, 1, 1); // The albedo map already holds the base color.
  const positions = [], colors = [], uvs = [], indices = [];

  for (let pi = 0; pi < outline.length; pi++) {
    const p = outline[pi];
    const ox = p.x, oy = p.y;
    const wNorm = Math.abs(ox) / maxW;
    const cup = (tier === 'hero' ? cupAmt : cupAmt * 0.55) * wNorm * wNorm;
    let z = arch * Math.sin(Math.PI * oy) - droop * oy * oy + cup + variant * 0.040 * oy * oy;
    if (crease && pi >= 2 * stations.length + 2) z -= CREASE_DEPTH * profileWidthAt(stations, oy);
    const d = applyDamageDeform(ox, oy, z, maxW, variant, damagePattern, true);
    const x = d.x + variant * 0.024 * oy * oy;
    positions.push(x, d.y, d.z);
    uvs.push(0.5 + (ox / (2 * maxW)) * uvSpan, oy);
    const tone = 0.88 + 0.16 * oy;
    colors.push(
      color.r * tone * (1 + 0.62 * d.dry),
      color.g * tone * (1 - 0.54 * d.dry),
      color.b * tone * (1 - 0.55 * d.dry),
    );
  }
  if (crease) indices.push(...creasedLeafTriangles(stations));
  else for (const [a, b, c] of tris) indices.push(a, b, c);
  return finalizeTemplate(positions, colors, uvs, indices);
}

function makeGinkgoTemplate(tier, baseHex, variant, damagePattern) {
  const color = new THREE.Color(1, 1, 1); // The albedo map already holds the base color.
  const positions = [], colors = [], uvs = [], indices = [];

  const pushV = (ox, oy) => {
    const cup = tier === 'hero' ? 0.058 * (ox * ox * 2.2) : 0.032 * (ox * ox * 2.0);
    const z0 = 0.052 * Math.sin(Math.PI * oy) - 0.022 * oy * oy + cup + variant * 0.028 * ox;
    const d = applyDamageDeform(ox, oy, z0, 0.51, variant, damagePattern, true);
    positions.push(d.x + variant * 0.025 * oy, d.y, d.z);
    uvs.push(0.5 + ox * 0.94, oy);
    const tone = 0.88 + 0.15 * oy;
    colors.push(
      color.r * tone * (1 + 0.60 * d.dry),
      color.g * tone * (1 - 0.52 * d.dry),
      color.b * tone * (1 - 0.54 * d.dry),
    );
    return positions.length / 3 - 1;
  };

  if (tier === 'hero') {
    // Smooth 8-tri bilobed ginkgo fan with rounded twin arches & iconic central cleft.
    const cleft = pushV(0, 0.72);
    const root = pushV(0, 0);
    const l0 = pushV(-0.18, 0.35);
    const l1 = pushV(-0.42, 0.62);
    const l2 = pushV(-0.50, 0.80);
    const lTop = pushV(-0.25, 0.91);
    const rTop = pushV(0.25, 0.91);
    const r2 = pushV(0.50, 0.80);
    const r1 = pushV(0.42, 0.62);
    const r0 = pushV(0.18, 0.35);
    indices.push(
      root, cleft, l0,
      l0, cleft, l1,
      l1, cleft, l2,
      l2, cleft, lTop,
      root, r0, cleft,
      r0, r1, cleft,
      r1, r2, cleft,
      r2, rTop, cleft,
    );
  } else if (tier === 'mid') {
    // Smooth 6-tri bilobed fan.
    const cleft = pushV(0, 0.73);
    const root = pushV(0, 0);
    const lBase = pushV(-0.22, 0.40);
    const lTip = pushV(-0.49, 0.78);
    const lTop = pushV(-0.24, 0.90);
    const rTop = pushV(0.24, 0.90);
    const rTip = pushV(0.49, 0.78);
    const rBase = pushV(0.22, 0.40);
    indices.push(
      root, cleft, lBase,
      lBase, cleft, lTip,
      lTip, cleft, lTop,
      root, rBase, cleft,
      rBase, rTip, cleft,
      rTip, rTop, cleft,
    );
  } else {
    // 4-tri rounded bilobed fan (never a 2-tri wedge!).
    const cleft = pushV(0, 0.75);
    const root = pushV(0, 0);
    const lTip = pushV(-0.48, 0.78);
    const lTop = pushV(-0.22, 0.90);
    const rTop = pushV(0.22, 0.90);
    const rTip = pushV(0.48, 0.78);
    indices.push(
      root, cleft, lTip,
      lTip, cleft, lTop,
      root, rTip, cleft,
      rTip, rTop, cleft,
    );
  }
  return finalizeTemplate(positions, colors, uvs, indices);
}

// Conifer shoots: every leaf site is one segment of a shoot (up to about two needle lengths long) clothed in
// single needle triangles, five ranks round its top and sides (Norway spruce shoots are bare underneath),
// plus a thin three-sided core, the dense needle bases round the twig. Fine strips that read as a soft mass
// from afar and as needles up close; no cards, nothing cut out.
/** Needle stations (rings of NEEDLE_RANKS needles) per full segment at each tier, when no budget sets them. */
export const NEEDLE_STATIONS = Object.freeze({ ultra: 12, high: 8, hero: 4, mid: 2, far: 1 });
/** The most rings one leaf site carries (a site is at most 1.5 segments long, at density 2.5 about 44 rings). */
export const MAX_NEEDLE_STATIONS = 48;
/**
 * The closest needle rings sit at density 1, in needle lengths along the shoot. A full crown never gets there
 * (its budget spreads the rings far wider); a narrow crown with little shoot length can, and then still fills
 * a large budget.
 */
export const NEEDLE_MIN_SPACING = 0.08;
// Roll round the shoot from its left side over the top to its right side (0 left, pi / 2 up, pi right).
const NEEDLE_RANKS = [0, 0.85, 1.6, 2.3, Math.PI];
/** Needle length in segment units: a full segment is two needle lengths. */
export const NEEDLE_LENGTH = 0.5;
const NEEDLE_WIDTH = 0.17 * NEEDLE_LENGTH;
// With fewer than about 2.5 rings a full segment (the light presets, seen from afar) the needles are wider,
// to keep the crown closed.
const NEEDLE_WIDTH_SPARSE = 0.24 * NEEDLE_LENGTH;
const NEEDLE_CORE = 0.16 * NEEDLE_LENGTH;
const CORE_SIDES = 3;
const SPARSE_RINGS = 2.5;
// Shoot tips: the taper covers the last SHOOT_TAPER_NEEDLES needle lengths of a shoot (at most
// SHOOT_TAPER_SHARE of it); at the very tip the needles are SHOOT_TIP_SHORTEN shorter and fold
// SHOOT_TIP_FOLD of their spread in toward the shoot.
const SHOOT_TAPER_NEEDLES = 2.5;
const SHOOT_TAPER_SHARE = 0.7;
const SHOOT_TIP_SHORTEN = 0.6;
const SHOOT_TIP_FOLD = 0.45;

// Sparse segments (one or two rings) leave out the core: its triangles go to more needles instead.
const coreSides = stations => (stations <= 2 ? 0 : CORE_SIDES);

/** Triangles of one conifer shoot segment with `stations` needle rings. */
export function needleTrisPerSegment(stations) {
  return stations <= 0 ? 0 : stations * NEEDLE_RANKS.length + coreSides(stations) * 2;
}

/** A conifer's needle length in metres (half a shoot segment, `foliage.leafSize`). Density never changes it. */
export function coniferNeedleLength(params) {
  return params.foliage.leafSize * NEEDLE_LENGTH;
}

/** The conifer leaf density multiplier, 0.5 to 2.5: how closely the needle rings sit, not how long they are. */
export function coniferDensity(params) {
  const d = params.foliage.density;
  return Number.isFinite(d) ? THREE.MathUtils.clamp(d, 0.5, 2.5) : 1;
}

/** The closest needle-ring spacing (metres along a shoot) at this density. */
export function minNeedleSpacing(params) {
  return (NEEDLE_MIN_SPACING * coniferNeedleLength(params)) / coniferDensity(params);
}

/** Needle-ring spacing (metres) when no triangle budget sets it: the tier's rings per full segment. */
export function defaultNeedleSpacing(params, tier) {
  return params.foliage.leafSize / ((NEEDLE_STATIONS[tier] ?? NEEDLE_STATIONS.hero) * coniferDensity(params));
}

/** The light tiers leave out the stubby third-order shoots: their rings go to the main shoots. */
const LIGHT_NEEDLE_TIERS = new Set(['mid', 'far']);

/**
 * Needle rings of each conifer leaf site for a ring spacing (metres along the shoot): proportional to the
 * site's length, with a fixed per-site dither so the total follows the spacing smoothly (a short shoot gets
 * a ring now and then, not one each). A site with no ring is left out. Returns an Int32Array per site.
 */
export function needleRingsPerSite(sites, spacing, tier = 'hero') {
  const rings = new Int32Array(sites.length);
  const light = LIGHT_NEEDLE_TIERS.has(tier);
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i];
    if (light && s.order >= 3) continue;
    let h = Math.imul(s.index + 0x3c1, 0x9e3779b1);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    const dither = ((h ^ (h >>> 13)) >>> 0) / 4294967296;
    rings[i] = Math.min(MAX_NEEDLE_STATIONS, Math.floor((s.length ?? s.size) / spacing + dither));
  }
  return rings;
}

/** Whether needles at this ring spacing are the wide ones of the light presets. */
export function needlesAreSparse(params, spacing) {
  return params.foliage.leafSize / spacing < SPARSE_RINGS;
}

/**
 * One shoot segment along +y (0 to 1), its top toward +z. UVs address a needle palette (see
 * scripts/make_conifer_maps.py): u picks a colour column, v the tone, darker at the needle root than at
 * its tip; buildFoliageGeometry shifts v per segment (outer and younger shoots lighter).
 * `rootY` holds, per vertex, the height of its needle's root (of the core: its own height): the builder
 * stretches that along the site's real length and scales the rest by the needle size, so a short site keeps
 * full-length needles. Each needle has its own root height, in a spiral round the shoot, so a ring never
 * starts from one point.
 */
function makeNeedleTemplate(stations, variant, damagePattern, sparse = stations <= 2) {
  const rng = new RNG(0x51ee + stations * 977 + Math.round((variant + 1) * 8) * 131 + (damagePattern + 1) * 7919);
  const positions = [], normals = [], colors = [], uvs = [], indices = [], rootY = [];
  // A worn segment has a few dry needles hanging down (their colour comes from the atlas tile).
  const dry = damagePattern >= 0 ? 0.25 + 0.05 * (damagePattern % 4) : 0;
  const v3 = (x, y, z) => new THREE.Vector3(x, y, z);
  const vert = (p, n, u, v, ry) => {
    positions.push(p.x, p.y, p.z);
    normals.push(n.x, n.y, n.z);
    colors.push(1, 1, 1);
    uvs.push(u, Math.min(0.98, Math.max(0.02, v)));
    rootY.push(ry);
    return positions.length / 3 - 1;
  };
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nr = NEEDLE_RANKS.length;
  const width = sparse ? NEEDLE_WIDTH_SPARSE : NEEDLE_WIDTH;
  const shift = rng.int(0, nr - 1);
  for (let i = 0; i < stations; i++) {
    for (let r = 0; r < nr; r++) {
      const rank = NEEDLE_RANKS[r];
      // Its own place along the station: the ranks step up the shoot in a spiral (each ring starting at
      // another rank), with a little jitter.
      const slot = ((r * 2 + i * 3 + shift) % nr + 0.5) / nr;
      const y = THREE.MathUtils.clamp((i + slot + rng.range(-0.3, 0.3) / nr) / stations, 0.005, 0.995);
      const roll = rank + rng.gaussian() * 0.22;
      const radial = v3(-Math.cos(roll), 0, Math.sin(roll));
      const fwd = rng.range(0.85, 1.2);
      const dir = v3(0, Math.cos(fwd), 0).addScaledVector(radial, Math.sin(fwd));
      dir.z -= 0.08 + (rng.next() < dry ? 0.35 : 0);
      dir.normalize();
      const len = NEEDLE_LENGTH * rng.range(0.8, 1.1);
      const root = v3(0, y, 0).addScaledVector(radial, NEEDLE_CORE * 0.7);
      const side = new THREE.Vector3().crossVectors(dir, radial).normalize().multiplyScalar(width * 0.5);
      const p0 = root.clone().sub(side);
      const p1 = root.clone().add(side);
      const tip = root.clone().addScaledVector(dir, len);
      // A soft normal: the needle's way out from the shoot and a little up, not its thin face.
      const n = radial.clone().multiplyScalar(0.8).add(v3(0, 0, 0.35)).normalize();
      const u = rng.range(0.04, 0.96);
      const tone = 0.34 + 0.1 * y + rng.gaussian() * 0.04;
      const a = vert(p0, n, u, tone - 0.06, y);
      const b = vert(p1, n, u, tone - 0.06, y);
      const c = vert(tip, n, u, tone + 0.1, y);
      // Wind the front face toward the normal.
      e1.subVectors(p1, p0).cross(e2.subVectors(tip, p0));
      if (e1.dot(n) >= 0) indices.push(a, b, c);
      else indices.push(a, c, b);
    }
  }
  // The core: a thin prism through the segment, open at both ends (the next segment carries on).
  const sides = coreSides(stations);
  const ring = [];
  const u = rng.range(0.1, 0.9);
  for (let k = 0; k < sides; k++) {
    const ang = Math.PI / 2 + (k * 2 * Math.PI) / CORE_SIDES;
    const n = v3(Math.cos(ang), 0, Math.sin(ang));
    ring.push([
      vert(v3(n.x * NEEDLE_CORE, 0, n.z * NEEDLE_CORE), n, u, 0.22, 0),
      vert(v3(n.x * NEEDLE_CORE * 0.8, 1, n.z * NEEDLE_CORE * 0.8), n, u, 0.26, 1),
    ]);
  }
  for (let k = 0; k < sides; k++) {
    const [a0, a1] = ring[k];
    const [b0, b1] = ring[(k + 1) % sides];
    e1.fromArray(positions, a0 * 3);
    e2.fromArray(positions, b0 * 3);
    // Outward faces: check the winding against the side's own normal.
    const mid = e1.clone().add(e2).multiplyScalar(0.5);
    const pa1 = new THREE.Vector3().fromArray(positions, a1 * 3);
    const fn = new THREE.Vector3().subVectors(pa1, e1).cross(new THREE.Vector3().subVectors(e2, e1));
    if (fn.dot(mid) >= 0) indices.push(a0, a1, b0, b0, a1, b1);
    else indices.push(a0, b0, a1, b0, b1, a1);
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    colors: Float32Array.from(colors),
    uvs: Float32Array.from(uvs),
    indices: Uint16Array.from(indices),
    rootY: Float32Array.from(rootY),
    needleCount: stations * NEEDLE_RANKS.length,
  };
}

function finalizeTemplate(positions, colors, uvs, indices) {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(geom.attributes.normal.array),
    colors: Float32Array.from(colors),
    uvs: Float32Array.from(uvs),
    indices: Uint16Array.from(indices),
  };
}

function buildTemplate(shape, tier, baseHex, variant, damagePattern, creaseOpt = false, stations = undefined, sparse = undefined) {
  const { creasable, highPoly } = leafTierInfo(tier);
  // Conifer shoots are needles at every tier, high-poly included; the tier only sets how many.
  if (CONIFER_SHAPES.has(shape)) return makeNeedleTemplate(stations ?? NEEDLE_STATIONS[tier], variant, damagePattern, sparse);
  if (highPoly) {
    const { positions, colors, uvs, indices, bladeIndexCount } = buildHighPolyLeaf(shape, tier, baseHex, variant, damagePattern);
    return { ...finalizeTemplate(positions, colors, uvs, indices), bladeIndexCount };
  }
  const crease = creaseOpt && creasable;
  if (shape === LeafShape.Oak) {
    return makeContourTemplate(OAK_OUTLINE, tier, baseHex, variant, damagePattern, {
      maxW: 0.28, uvSpan: 0.96, arch: 0.075, droop: 0.050, cup: 0.036, crease,
    });
  }
  if (shape === LeafShape.Maple) {
    return makeContourTemplate(PALMATE_MAPLE, tier, baseHex, variant, damagePattern, {
      maxW: 0.49, uvSpan: 0.96, arch: 0.044, droop: 0.028, cup: 0.052, crease,
    });
  }
  if (shape === LeafShape.Sycamore) {
    return makeContourTemplate(PALMATE_SYCAMORE, tier, baseHex, variant, damagePattern, {
      maxW: 0.49, uvSpan: 0.96, arch: 0.042, droop: 0.026, cup: 0.048, crease,
    });
  }
  if (shape === LeafShape.Ginkgo) return makeGinkgoTemplate(tier, baseHex, variant, damagePattern);

  const color = new THREE.Color(1, 1, 1); // The albedo map already holds the base color.
  const positions = [], colors = [], uvs = [], indices = [];
  const pt = new THREE.Vector3();
  let bladeIdx = 0;

  function addStamenTuft(scale = 0.19, baseY = 0.032) {
    // Stamen colors are absolute, so they divide out the petal color held by the map.
    const petal = new THREE.Color(baseHex);
    // Crossed 3D golden-amber stamen & deep-rose receptacle tuft in the sakura flower center!
    const planes = tier === 'hero' ? [0, Math.PI * 0.5] : [0];
    for (const ang of planes) {
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const w = scale * 0.46;
      const h = scale * 0.85;
      const pushS = (lx, ly, u, v, cr, cg, cb) => {
        positions.push(lx * ca, baseY + ly, lx * sa);
        uvs.push(u, v);
        colors.push(cr / petal.r, cg / petal.g, cb / petal.b);
        return positions.length / 3 - 1;
      };
      // Deep carmine receptacle at base -> glowing golden pollen anthers at crown!
      const b0 = pushS(0, 0, 0.50, 0.02, 0.78, 0.22, 0.30);
      const tL = pushS(-w, h, 0.44, 0.13, 1.16, 0.86, 0.24);
      const tR = pushS(w, h, 0.56, 0.13, 1.16, 0.86, 0.24);
      indices.push(b0, tR, tL);
    }
  }

  function addBlade(profileKey, length = 1, base = 0, spread = 0, azimuth = 0) {
    const orient = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, azimuth, -spread, 'YXZ'));
    const isPetal = profileKey === 'petal';
    const isStalk = profileKey === 'stalk';
    const halfW = isPetal ? 0.262 : Math.max(...PROFILES[profileKey].map(r => r[1]));
    const partCount = shape === LeafShape.Ash ? (tier === 'far' ? 3 : 5)
      : shape === LeafShape.CherryBlossom ? (tier === 'far' ? 4 : 5) : 1;
    const dmg = damagePattern >= 0 && !isStalk && (bladeIdx++ === damagePattern % partCount) ? damagePattern : -1;

    const pushV = (ox, oy, oz, tone) => {
      const d = applyDamageDeform(ox, oy, oz, halfW, variant, dmg, !isStalk);
      let x = d.x, y = d.y, z = d.z;
      const curve = Math.sin(Math.PI * y);
      if (!isStalk && !isPetal) {
        const edge = x / halfW;
        const wave = Math.sin(7.0 * y + variant * 3.1 + 1.5 * Math.sign(x));
        const sweep = profileKey === 'aspen' ? -0.18 * (1 - y) : 0.08;
        y += sweep * Math.abs(x) + 0.018 * edge * wave;
        x *= 0.95 + 0.08 * variant + 0.06 * wave;
        z += 0.020 * edge * wave * curve;
      }
      x += variant * 0.09 * halfW * y * y;
      z += variant * (0.055 * y * y + 0.16 * x * curve);
      pt.set(x, y, z).multiplyScalar(length).applyQuaternion(orient);
      positions.push(pt.x, pt.y + base, pt.z);
      uvs.push(0.5 + (ox / (2 * halfW)) * (isStalk ? 0.03 : 0.96), oy);

      // Luminous Yoshino sakura blush (rich carmine-rose claw -> pearl blush rim).
      const br = isPetal ? (0.94 + 0.10 * oy) : 1;
      const bg = isPetal ? (0.76 + 0.28 * oy) : 1;
      const bb = isPetal ? (0.82 + 0.22 * oy) : 1;
      colors.push(
        color.r * tone * br * (1 + (isPetal ? 0.04 : 0.62) * d.dry),
        color.g * tone * bg * (1 - (isPetal ? 0.14 : 0.54) * d.dry),
        color.b * tone * bb * (1 - (isPetal ? 0.16 : 0.55) * d.dry),
      );
      return positions.length / 3 - 1;
    };

    if (crease && !isPetal && !isStalk) {
      // Creased blade: canonical vertex order from creasedLeafTriangles().
      const stations = HERO_STATIONS[profileKey];
      const bendAt = y => 0.090 * Math.sin(Math.PI * y) - 0.064 * y * y;
      const twistAt = (y, w) => w * (0.055 * Math.sin(Math.PI * y) * (variant * 0.7));
      const ids = [pushV(0, 0, 0, 0.74)];
      for (const [y, w] of stations) ids.push(pushV(w, y, bendAt(y) + twistAt(y, w), 0.96 + 0.06 * y));
      ids.push(pushV(0, 1, -0.064, 1.05));
      for (const [y, w] of stations.slice().reverse()) ids.push(pushV(-w, y, bendAt(y) - twistAt(y, w), 0.94 + 0.06 * y));
      for (const y of CREASE_MIDRIB_Y) {
        ids.push(pushV(0, y, bendAt(y) - CREASE_DEPTH * profileWidthAt(stations, y), 0.92 + 0.06 * y));
      }
      for (const id of creasedLeafTriangles(stations)) indices.push(ids[id]);
      return;
    }

    const root = pushV(0, 0, 0, 0.74);

    // Plump, silky-rounded obcordate Yoshino sakura petals at ALL tiers (soft pillowy arc, subtle heart cleft)!
    if (isPetal) {
      const bendAt = y => 0.13 * Math.sin(Math.PI * y) - 0.026 * y * y;
      if (tier === 'hero') {
        // 6-tri plump rounded sakura spoon petal with gentle 2.7% apical heart dimple (zero sharp spikes!)
        const b0 = bendAt(0.42), b1 = bendAt(0.75), bTip = bendAt(0.975);
        const l0 = pushV(-0.222, 0.42, b0 + 0.048, 0.89);
        const r0 = pushV(0.222, 0.42, b0 + 0.048, 0.90);
        const l1 = pushV(-0.268, 0.75, b1 + 0.068, 0.97);
        const r1 = pushV(0.268, 0.75, b1 + 0.068, 0.98);
        const lTip = pushV(-0.128, 0.975, bTip + 0.044, 1.04);
        const notch = pushV(0, 0.946, bendAt(0.946) + 0.012, 1.02);
        const rTip = pushV(0.128, 0.975, bTip + 0.044, 1.04);
        indices.push(
          root, r0, l0,
          l0, r0, r1,
          l0, r1, l1,
          l1, r1, notch,
          l1, notch, lTip,
          r1, rTip, notch,
        );
      } else {
        // Mid (inner crown & LOD1: 5 petals = 16 tris) & Far (LOD2: 4 petals = 13 tris):
        // Smooth rounded obovate pillow petal (zero pointy corners!)
        const b1 = bendAt(0.56), bTip = bendAt(0.96);
        const l1 = pushV(-0.262, 0.56, b1 + 0.056, 0.95);
        const r1 = pushV(0.262, 0.56, b1 + 0.056, 0.97);
        const lTip = pushV(-0.135, 0.96, bTip + 0.040, 1.04);
        const rTip = pushV(0.135, 0.96, bTip + 0.040, 1.04);
        indices.push(
          root, r1, l1,
          l1, r1, rTip,
          l1, rTip, lTip,
        );
      }
      return;
    }

    const tip = pushV(0, 1, isStalk ? 0 : -0.064, 1.05);
    const stations = isStalk
      ? [PROFILES.stalk[0]]
      : (tier === 'hero' ? HERO_STATIONS : tier === 'mid' ? MID_STATIONS : FAR_STATIONS)[profileKey];

    // Smooth curved botanical blade (NO harsh origami center V-crease! Crisp 1:1 PBR
    // normal map provides midrib & lateral venation while the 3D silhouette stays
    // gracefully arched, rounded, and botanically accurate!).
    let prev = null;
    for (const [y, w] of stations) {
      const bend = isStalk ? 0 : 0.090 * Math.sin(Math.PI * y) - 0.064 * y * y;
      const twist = isStalk ? 0 : w * (0.055 * Math.sin(Math.PI * y) * (variant * 0.7));
      const l = pushV(-w, y, bend - twist, 0.94 + 0.06 * y);
      const r = pushV(w, y, bend + twist, 0.96 + 0.06 * y);
      if (stations.length === 1) {
        indices.push(root, r, tip, root, tip, l);
        return;
      }
      if (prev) indices.push(prev.l, prev.r, r, prev.l, r, l);
      else indices.push(root, r, l);
      prev = { l, r };
    }
    indices.push(prev.l, prev.r, tip);
  }

  if (shape === LeafShape.Ash) {
    const sparse = tier === 'far';
    addBlade('stalk', sparse ? 0.64 : 0.76, 0, 0, 0);
    const pairs = sparse ? [[0.28, 0.54, 0.96]] : [[0.22, 0.48, 1.0], [0.46, 0.42, 0.88]];
    for (const [base, len, pitch] of pairs) {
      addBlade('leaflet', len, base, pitch, 0.12);
      addBlade('leaflet', len, base, -pitch, -0.12);
    }
    addBlade('leaflet', sparse ? 0.46 : 0.36, sparse ? 0.56 : 0.68, 0.06, 0);
  } else if (shape === LeafShape.CherryBlossom) {
    const petals = tier === 'far' ? 4 : 5;
    const step = (Math.PI * 2) / petals;
    for (let i = 0; i < petals; i++) {
      addBlade('petal', 0.70 + (i % 2) * 0.05, 0.025, 1.02 + (i % 2) * 0.07, i * step + 0.18 * variant);
    }
    addStamenTuft(0.22, 0.032);
  } else {
    addBlade(shape in PROFILES ? shape : 'birch');
  }

  return finalizeTemplate(positions, colors, uvs, indices);
}

const templateCache = new Map();

/**
 * The five pose variants of a leaf template. `stations` (conifer shapes only): needle rings per shoot
 * segment, 1 to MAX_NEEDLE_STATIONS; by default the tier's NEEDLE_STATIONS. `sparse` (conifer shapes only):
 * the wider needles of the light presets; by default with two rings or fewer.
 */
export function getLeafTemplates(shape, tier, baseHex, damagePattern = -1, crease = false, stations = undefined, sparse = undefined) {
  const { creasable, highPoly } = leafTierInfo(tier);
  const conifer = CONIFER_SHAPES.has(shape);
  const needles = conifer
    ? Math.max(1, Math.min(MAX_NEEDLE_STATIONS, Math.round(stations ?? NEEDLE_STATIONS[tier])))
    : undefined;
  const wide = conifer ? (sparse ?? needles <= 2) : undefined;
  // Of the high-poly templates only the blossom uses the base color.
  const colorKey = highPoly && shape !== LeafShape.CherryBlossom ? '' : baseHex;
  const key = `${shape}/${tier}/${colorKey}/${damagePattern}/${crease && creasable ? 'c' : ''}/${needles ?? ''}${wide ? 'w' : ''}`;
  if (!templateCache.has(key)) {
    templateCache.set(key, [-1, -0.5, 0, 0.5, 1].map(v => buildTemplate(shape, tier, baseHex, v, damagePattern, crease, needles, wide)));
  }
  return templateCache.get(key);
}

export function trisPerSite(shape, tier, baseHex, crease = false, stations = undefined) {
  return getLeafTemplates(shape, tier, baseHex, -1, crease, stations)[0].indices.length / 3;
}

/** Shapes whose blades have a midrib (no fold for ginkgo fans or blossom petals). */
export function hasMidrib(shape) {
  return shape !== LeafShape.Ginkgo && shape !== LeafShape.CherryBlossom && !CONIFER_SHAPES.has(shape);
}

/** Weight of the crown-clump normal blended into each leaf's own normal, per tier. */
export const CANOPY_NORMAL_BLEND = { ultra: 0.18, high: 0.25, hero: 0.45, mid: 0.6, far: 0.8 };
/** Lower blend for path-traced export, where bent shading normals lose energy. */
export const PATH_TRACED_NORMAL_BLEND = 0.3;
// The high-poly tiers model the blade curvature, so they need little of the crown-clump normal.
const PATH_TRACED_BLEND_BY_TIER = {
  ultra: 0.1,
  high: 0.1,
  hero: PATH_TRACED_NORMAL_BLEND,
  mid: PATH_TRACED_NORMAL_BLEND,
  far: PATH_TRACED_NORMAL_BLEND,
};
// Ultra leaves this deep in the crown are mostly hidden, so they use the high template.
const ULTRA_INNER_DEPTH = 0.625;

/**
 * 5-view outer-crown-priority site selector (front, side, 2 diagonals, top-down)
 * so reduced LODs retain maximum silhouette coverage and outer sunlit foliage pads.
 */
export function selectLeafSites(sites, targetCount, keepGroups = false) {
  if (targetCount >= sites.length) return sites;
  if (targetCount <= 0) return [];

  // Build spatial grid buckets across 5 orthographic views (4 horizontal + top-down)
  // to greedily prioritize sites covering distinct silhouette cells & outer crown!
  const views = [
    (p) => [p.x, p.y],
    (p) => [p.z, p.y],
    (p) => [(p.x + p.z) * 0.707, p.y],
    (p) => [(p.x - p.z) * 0.707, p.y],
    (p) => [p.x, p.z],
  ];

  // Score sites by outer crown visibility + terminal priority + spatial cell novelty.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const s of sites) {
    const p = s.origin;
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
  }
  const span = Math.max(1, maxX - minX, maxY - minY, maxZ - minZ);
  const res = Math.max(12, Math.min(44, Math.round(Math.sqrt(targetCount) * 0.75)));
  const invCell = res / span;
  const viewCounts = views.map(() => new Map());

  const cellKey = (vIdx, p) => {
    const [a, b] = views[vIdx](p);
    return (Math.floor(a * invCell) + 512) * 2048 + (Math.floor(b * invCell) + 512);
  };

  for (const s of sites) {
    for (let v = 0; v < views.length; v++) {
      const k = cellKey(v, s.origin);
      viewCounts[v].set(k, (viewCounts[v].get(k) ?? 0) + 1);
    }
  }

  // Group paired/clustered sites if requested (Maple/Ash opposite pairs, Ginkgo spur clusters).
  const units = [];
  if (keepGroups) {
    const groups = new Map();
    for (const s of sites) {
      const gid = s.pairGroup >= 0 ? s.pairGroup : -(s.index + 1);
      let g = groups.get(gid);
      if (!g) { g = []; groups.set(gid, g); }
      g.push(s);
    }
    for (const members of groups.values()) units.push(members);
  } else {
    for (const s of sites) units.push([s]);
  }

  const innerScored = [];
  const outerScored = [];
  for (const members of units) {
    let score = 0;
    let innerVotes = 0;
    for (const s of members) {
      let novelty = 0;
      for (let v = 0; v < views.length; v++) {
        novelty += 1 / Math.max(1, viewCounts[v].get(cellKey(v, s.origin)) ?? 1);
      }
      const isInner = Boolean(s.isInnerCrown || s.canopyDepth >= 0.44);
      if (isInner) innerVotes++;
      const hashJitter = (((Math.imul(s.index + 1, 0x9e3779b1) >>> 0) % 1000) / 1000) * 0.14;
      // Inner sites score by spatial gap-filling novelty + deep-core fill; outer sites by silhouette + tips.
      score += isInner
        ? (novelty * 1.55 + s.canopyDepth * 0.65 + (s.terminal ? 0.30 : 0) + hashJitter)
        : (novelty * 1.45 + (1 - s.canopyDepth) * 0.85 + (s.terminal ? 0.55 : 0) + hashJitter);
    }
    const entry = { members, score: score / members.length };
    if (innerVotes * 2 >= members.length) innerScored.push(entry);
    else outerScored.push(entry);
  }

  innerScored.sort((a, b) => b.score - a.score);
  outerScored.sort((a, b) => b.score - a.score);

  // Reserve 36% of leaf sites for the inner-crown shade-leaf framework so the middle
  // of the tree never turns hollow when fitting tight triangle budgets!
  const innerQuota = Math.round(targetCount * 0.36);
  const picked = [];
  let iIdx = 0;
  let oIdx = 0;
  let innerAdded = 0;
  while (iIdx < innerScored.length && innerAdded < innerQuota && picked.length < targetCount) {
    for (const m of innerScored[iIdx++].members) {
      picked.push(m);
      innerAdded++;
      if (picked.length >= targetCount) return picked;
    }
  }
  while (oIdx < outerScored.length && picked.length < targetCount) {
    for (const m of outerScored[oIdx++].members) {
      picked.push(m);
      if (picked.length >= targetCount) return picked;
    }
  }
  while (iIdx < innerScored.length && picked.length < targetCount) {
    for (const m of innerScored[iIdx++].members) {
      picked.push(m);
      if (picked.length >= targetCount) return picked;
    }
  }
  return picked;
}

/**
 * Decide whether a leaf site lies deep enough inside the shaded interior crown to use the
 * tier's leaner inner template (hero uses mid, ultra uses high). Other tiers use one template.
 */
export function isInnerVolumeSite(site, tier) {
  if (innerLeafTier(tier) === tier) return false;
  if (tier === 'ultra') return site.canopyDepth >= ULTRA_INNER_DEPTH;
  return site.isInnerCrown || (site.canopyDepth >= 0.42 && site.heightFrac >= 0.16);
}

/**
 * The needle layout of a conifer's leaf sites: the ring spacing (metres along the shoots) comes from
 * `detail.needleSpacing` (set by the budget fit) or else from the tier and density; every site gets rings
 * in proportion to its length (needleRingsPerSite) and sites without any are left out.
 */
export function coniferNeedleLayout(params, sites, detail = {}, tier = detail.leafTier ?? 'hero') {
  const spacing = detail.needleSpacing ?? defaultNeedleSpacing(params, tier);
  const all = needleRingsPerSite(sites, spacing, tier);
  const kept = [];
  const rings = [];
  let tris = 0;
  for (let i = 0; i < sites.length; i++) {
    if (all[i] <= 0) continue;
    kept.push(sites[i]);
    rings.push(all[i]);
    tris += needleTrisPerSegment(all[i]);
  }
  return { sites: kept, rings: Int32Array.from(rings), spacing, sparse: needlesAreSparse(params, spacing), tris };
}

/**
 * Build opaque 3D foliage BufferGeometry (or GPU-instanced group) for a TreeSong tree skeleton.
 */
export function buildFoliageGeometry(skeleton, detail = {}) {
  const { params, leafSites } = skeleton;
  const f = params.foliage;
  const seed = params.seed;
  const tier = detail.leafTier ?? 'hero';
  const leafScale = detail.leafScale ?? 1.0;
  const maxSites = detail.maxLeafSites ?? leafSites.length;
  const keepGroups = f.phyllotaxis === 'opposite' || f.phyllotaxis === 'cluster';
  const conifer = CONIFER_SHAPES.has(f.shape);
  // Conifer shoots use one template everywhere: the budget sets their needle rings instead.
  const innerTier = conifer ? tier : leafTierInfo(tier).inner;
  const { creasable } = leafTierInfo(tier);
  const crease = Boolean(detail.midribCrease ?? f.midribCrease) && creasable;

  let selected = maxSites < leafSites.length
    ? selectLeafSites(leafSites, maxSites, keepGroups)
    : leafSites;
  // Conifers: every site carries needle rings in proportion to its length at the budget's ring spacing
  // (coniferNeedleLayout); sites without a ring are left out.
  let siteRings = null;
  let sparseNeedles = false;
  if (conifer) {
    const layout = coniferNeedleLayout(params, selected, detail, tier);
    selected = layout.sites;
    siteRings = layout.rings;
    sparseNeedles = layout.sparse;
  }

  const outerOriginals = getLeafTemplates(f.shape, tier, f.baseHex, -1, crease);
  const innerOriginals = innerTier !== tier ? getLeafTemplates(f.shape, innerTier, f.baseHex, -1) : outerOriginals;
  const outerVerts = outerOriginals[0].positions.length / 3;
  const outerIdx = outerOriginals[0].indices.length;
  const innerVerts = innerOriginals[0].positions.length / 3;
  const innerIdx = innerOriginals[0].indices.length;
  const count = leafScale > 0 ? selected.length : 0;
  const needleTemplates = (k, damagePattern = -1) =>
    getLeafTemplates(f.shape, tier, f.baseHex, damagePattern, false, siteRings[k], sparseNeedles);

  // Exact mixed-tier allocation. Worn templates have the same size as whole ones.
  let totalVerts = 0;
  let totalIdx = 0;
  const siteIsInner = new Uint8Array(count);
  for (let k = 0; k < count; k++) {
    if (conifer) {
      const tpl = needleTemplates(k)[0];
      totalVerts += tpl.positions.length / 3;
      totalIdx += tpl.indices.length;
      continue;
    }
    const inner = isInnerVolumeSite(selected[k], tier);
    siteIsInner[k] = inner ? 1 : 0;
    totalVerts += inner ? innerVerts : outerVerts;
    totalIdx += inner ? innerIdx : outerIdx;
  }

  const verts = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const flex = new Float32Array(totalVerts);
  const localNormals = new Float32Array(totalVerts * 3);
  const canopyNormals = new Float32Array(totalVerts * 3);
  const leafAO = new Float32Array(totalVerts);
  const leafTile = new Float32Array(totalVerts);
  const IndexArr = totalVerts > 65535 ? Uint32Array : Uint16Array;
  const indices = new IndexArr(totalIdx);

  const wornOuterCache = new Map();
  const wornInnerCache = new Map();
  const baseLinear = new THREE.Color(f.baseHex);
  const autumnCols = (f.autumnPalette ?? [0xc85a20, 0xdd8c20]).map(hex => new THREE.Color(hex));
  const autumnMix = THREE.MathUtils.clamp(f.autumnMix ?? 0, 0, 1);
  const damage = THREE.MathUtils.clamp(f.damage ?? 0.20, 0, 1);
  const isBlossom = f.shape === LeafShape.CherryBlossom;
  const lobes = skeleton.crown?.lobes ?? [];
  const coneProfile = skeleton.crown?.profile ?? null;
  const crownCenter = new THREE.Vector3(0, skeleton.crown?.centerY ?? params.height * 0.65, 0);
  const pt = new THREE.Vector3();
  const lobeNorm = new THREE.Vector3();
  const localNorm = new THREE.Vector3();

  let vStart = 0;
  let iStart = 0;

  for (let k = 0; k < count; k++) {
    const site = selected[k];
    const id = site.index;
    const isInner = siteIsInner[k] === 1;
    const originals = conifer ? needleTemplates(k) : isInner ? innerOriginals : outerOriginals;
    const siteTier = isInner ? innerTier : tier;
    const wornCache = isInner ? wornInnerCache : wornOuterCache;
    const phase = (id * 0.61803398875 + site.size) % 1;
    const pose = Math.floor(phase * originals.length);
    let tpl = originals[pose];

    // Horizon Zero Dawn (GDC 2018, Slides 51–55): Compute smooth outward normal
    // from the nearest multi-lobe volumetric canopy cluster so foliage pads shade
    // softly and volumetrically instead of harsh, dark papery noise!
    if (lobes.length) {
      let bestLobe = lobes[0];
      let bestScore = Infinity;
      for (let li = 0; li < lobes.length; li++) {
        const lb = lobes[li];
        const dx = (site.origin.x - lb.center.x) / Math.max(0.2, lb.rx);
        const dy = (site.origin.y - lb.center.y) / Math.max(0.2, lb.ry);
        const dz = (site.origin.z - lb.center.z) / Math.max(0.2, lb.rz);
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestScore) { bestScore = d2; bestLobe = lb; }
      }
      lobeNorm.set(
        (site.origin.x - bestLobe.center.x) / Math.max(0.2, bestLobe.rx),
        (site.origin.y - bestLobe.center.y) / Math.max(0.2, bestLobe.ry) + 0.35,
        (site.origin.z - bestLobe.center.z) / Math.max(0.2, bestLobe.rz),
      );
      if (lobeNorm.lengthSq() < 1e-5) lobeNorm.set(0, 1, 0);
      else lobeNorm.normalize();
    } else if (coneProfile) {
      // Conifer: the cone's own surface normal, outward and up by the crown's slope there.
      const r = Math.hypot(site.origin.x, site.origin.z);
      const slope = Math.max(0.15, coneProfile(site.origin.y) / Math.max(1, params.height - site.origin.y));
      lobeNorm.set(r > 1e-4 ? site.origin.x / r : 0, slope + 0.35, r > 1e-4 ? site.origin.z / r : 0);
      if (lobeNorm.lengthSq() < 1e-5) lobeNorm.set(0, 1, 0);
      else lobeNorm.normalize();
    } else {
      lobeNorm.subVectors(site.origin, crownCenter);
      lobeNorm.y += 1.2;
      if (lobeNorm.lengthSq() < 1e-5) lobeNorm.set(0, 1, 0);
      else lobeNorm.normalize();
    }
    const canopyBlend = CANOPY_NORMAL_BLEND[siteTier] * (isBlossom ? 0.78 : 1);

    let worn = false;
    if (damage > 0) {
      let h = Math.imul(id + 1, 0x9e3779b1) ^ seed;
      h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
      h ^= h >>> 13;
      if ((h & 0xffff) < damage * 65536) {
        const pat = h >>> 28;
        if (conifer) {
          tpl = needleTemplates(k, pat)[pose];
        } else {
          if (!wornCache.has(pat)) wornCache.set(pat, getLeafTemplates(f.shape, siteTier, f.baseHex, pat, crease && !isInner));
          tpl = wornCache.get(pat)[pose];
        }
        worn = true;
      }
    }

    // Per-leaf natural pigment variation + 3D canopy AO + rare aged golden leaves.
    const tone = 0.5 + 0.45 * (phase - 0.5);
    const pigment = site.pigment * (isBlossom ? 0.25 : 1.0);
    const coreAoBoost = site.isInnerCrown ? 0.08 : 0.0;
    // Canopy occlusion goes mostly to the leafAO attribute, which only darkens sky and
    // bounce light; a small share stays in the albedo for exports without that attribute.
    const occlusion = (isBlossom ? 0.24 : 0.42) * Math.pow(site.canopyDepth, 0.90) + 0.12 * (1 - site.heightFrac) + coreAoBoost;
    const shade = 1 - 0.22 * occlusion;
    const ao = THREE.MathUtils.clamp(1 - 1.15 * occlusion, 0.22, 1);

    let ch = Math.imul(id + 17, 0x27d4eb2d) ^ seed;
    ch = Math.imul(ch ^ (ch >>> 15), 0x85ebca6b);
    const speck = ((ch ^ (ch >>> 13)) >>> 0) / 4294967296;
    const aged = !isBlossom && speck > 0.93 ? (speck - 0.93) / 0.07 : 0;

    const bright = (0.86 + 0.28 * tone) * shade * (1 + 0.06 * (site.heightFrac - 0.5));
    let r = bright * (isBlossom ? 0.98 + 0.08 * tone : 0.93 + 0.22 * tone) * (1 + (isBlossom ? 0.14 : 0.52) * pigment + 0.46 * aged);
    let g = bright * (1 + (isBlossom ? 0.18 : 0.25) * pigment + 0.16 * aged);
    let b = bright * (1 + (isBlossom ? 0.10 : -0.14) * pigment - 0.26 * aged);

    let prog = 0;
    if (autumnMix > 0) {
      prog = THREE.MathUtils.clamp(autumnMix * 1.45 - 0.35 * site.canopyDepth + 0.24 * (pigment + 0.35) + 0.22 * (speck - 0.5), 0, 1);
      const target = autumnCols[Math.floor(speck * autumnCols.length) % autumnCols.length];
      const ab = (0.88 + 0.24 * tone) * shade;
      r = THREE.MathUtils.lerp(r, ab * (target.r / Math.max(0.03, baseLinear.r)), prog);
      g = THREE.MathUtils.lerp(g, ab * (target.g / Math.max(0.03, baseLinear.g)), prog);
      b = THREE.MathUtils.lerp(b, ab * (target.b / Math.max(0.03, baseLinear.b)), prog);
    }

    // Leaf atlas tile for textured exports (see docs/remix-export-contract.md).
    let tile = 0;
    if (prog > 0.5) tile = worn ? 7 : 4 + (Math.floor(speck * 3) % 3);
    else if (worn || aged > 0) tile = 3;
    else if (tone < 0.38 || site.canopyDepth > 0.62) tile = 2;
    else if (pigment > 0.22 || site.canopyDepth < 0.18) tile = 1;

    // Opaque-geometry equivalent of AAA internal foliage shells (plus real botany:
    // shade leaves deeper inside a tree crown grow broader & larger to harvest dappled light!):
    const innerDepth = THREE.MathUtils.smoothstep(site.canopyDepth, 0.24, 0.78);
    const coreExtra = site.isInnerCrown ? 0.24 : 0.0;
    // Conifer segments tile their shoots end to end, so they keep their length.
    const innerVolumeBoost = conifer ? 1.0 : 1.0 + (isBlossom ? 0.56 : 0.85) * Math.min(1, innerDepth + coreExtra);
    const size = site.size * leafScale * 1.05 * innerVolumeBoost;

    const vCount = tpl.positions.length / 3;
    const iCount = tpl.indices.length;
    const rootY = tpl.rootY;
    const axial = site.length ?? site.size;
    // A conifer shoot tapers to a point: over its last stretch (most of a short shoot) the needles shorten
    // and lean forward along the shoot, so a shoot ends in a point, not a star of needles round its tip.
    const shootLen = site.shootLength ?? 0;
    const taperLen = Math.min(SHOOT_TAPER_SHARE * shootLen, SHOOT_TAPER_NEEDLES * site.size * NEEDLE_LENGTH);
    const taperFrom = shootLen - taperLen;
    for (let j = 0; j < vCount; j++) {
      const s3 = j * 3;
      const d3 = (vStart + j) * 3;
      pt.fromArray(tpl.positions, s3);
      if (rootY) {
        // Needle roots spread along the site's real length; the needles themselves keep the needle size.
        const ry = rootY[j];
        let k = 1, kr = 1;
        if (taperLen > 0) {
          const t = THREE.MathUtils.clamp(((site.along ?? 0) + ry * axial - taperFrom) / taperLen, 0, 1);
          k = 1 - SHOOT_TIP_SHORTEN * t;
          kr = 1 - SHOOT_TIP_FOLD * t;
        }
        pt.set(pt.x * k * kr * size, (pt.y - ry) * k * size + ry * axial, pt.z * k * kr * size);
        flex[vStart + j] = pt.y;
        pt.applyQuaternion(site.quat).add(site.origin);
      } else {
        pt.applyQuaternion(site.quat).multiplyScalar(size).add(site.origin);
        flex[vStart + j] = tpl.positions[s3 + 1] * size;
      }
      verts[d3] = pt.x; verts[d3 + 1] = pt.y; verts[d3 + 2] = pt.z;
      localNorm.fromArray(tpl.normals, s3).applyQuaternion(site.quat);
      localNormals[d3] = localNorm.x; localNormals[d3 + 1] = localNorm.y; localNormals[d3 + 2] = localNorm.z;
      canopyNormals[d3] = lobeNorm.x; canopyNormals[d3 + 1] = lobeNorm.y; canopyNormals[d3 + 2] = lobeNorm.z;
      leafAO[vStart + j] = ao;
      // Blend crisp 3D local normal with smooth Horizon Zero Dawn canopy-lobe normal.
      localNorm.lerp(lobeNorm, canopyBlend).normalize();
      normals[d3] = localNorm.x; normals[d3 + 1] = localNorm.y; normals[d3 + 2] = localNorm.z;
      colors[d3] = tpl.colors[s3] * r;
      colors[d3 + 1] = tpl.colors[s3 + 1] * g;
      colors[d3 + 2] = tpl.colors[s3 + 2] * b;
    }
    uvs.set(tpl.uvs, vStart * 2);
    if (site.needleTone !== undefined) {
      // Needle palette: the site's tone moves every v (outer and young shoots lighter).
      for (let j = 0; j < vCount; j++) {
        const iv = (vStart + j) * 2 + 1;
        uvs[iv] = THREE.MathUtils.clamp(uvs[iv] + site.needleTone, 0.02, 0.98);
      }
    }
    leafTile.fill(tile, vStart, vStart + vCount);
    for (let j = 0; j < iCount; j++) {
      indices[iStart + j] = vStart + tpl.indices[j];
    }
    vStart += vCount;
    iStart += iCount;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('leafFlex', new THREE.BufferAttribute(flex, 1));
  // Preview-only shading inputs (stripped from GLB; USD uses them to re-blend normals).
  geom.setAttribute('leafLocalNormal', new THREE.BufferAttribute(localNormals, 3));
  geom.setAttribute('leafCanopyNormal', new THREE.BufferAttribute(canopyNormals, 3));
  geom.setAttribute('leafAO', new THREE.BufferAttribute(leafAO, 1));
  geom.setAttribute('leafTile', new THREE.BufferAttribute(leafTile, 1));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  geom.userData.leafSites = count;
  geom.userData.doubleSided = true;
  geom.userData.leafTier = tier;
  geom.userData.midribCrease = crease;
  geom.userData.pathTracedNormalBlend = PATH_TRACED_BLEND_BY_TIER[tier];
  return geom;
}
