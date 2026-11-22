/**
 * Leaf templates for the `high` and `ultra` tiers.
 *
 * Each blade is two triangulated halves that share the midrib vertices. Outlines follow the veins
 * painted in each shape's textures, and the midrib fold, cup, arch, droop and margin waves are real geometry.
 *
 * Coordinates:
 * - Canonical blade space matches the textures: u = 0.5 + x * uPerX and v = y.
 * - Template space stretches x by `aspect` and shifts the blade up past its petiole.
 * - `size` then scales the template, so a leaf covers about the same area as in the hero tier.
 */
import * as THREE from 'three';
import { LeafShape } from './species.js';
import { lobedMargin, reduceCurve, sampleSpline, serrateMargin } from './leaf-margins.js';
import { triangulateRegion } from './planar-mesh.js';
import { bendWorn, cutDryness, cutMargins, cutsOutline } from './leaf-wear.js';

const { clamp, smoothstep } = THREE.MathUtils;
const TURN = Math.PI * 2;
const VARIANTS = [-1, -0.5, 0, 0.5, 1];

/** How each of the five pose variants scales a shape's curvature. */
const POSES = [
  { fold: 0.75, cup: 1.2, arch: 0.6, droop: 0.6, sweep: -1, twist: -1, pitch: 0.14, phase: 0 },
  { fold: 1.2, cup: 0.4, arch: 1.3, droop: 0.9, sweep: 0.5, twist: 0.45, pitch: 0.04, phase: 2.1 },
  { fold: 1, cup: 1, arch: 1, droop: 1, sweep: -0.15, twist: 0.15, pitch: -0.03, phase: 4 },
  { fold: 0.85, cup: 1.4, arch: 1.4, droop: 1.4, sweep: -0.5, twist: -0.6, pitch: -0.1, phase: 1.2 },
  { fold: 1.3, cup: 0.1, arch: 0.8, droop: 1.8, sweep: 1, twist: 0.9, pitch: -0.18, phase: 5.1 },
];

// A doubly serrate tooth is a rising run of small teeth that ends in a large one.
const DOUBLE_SERRATE = [[0, -1], [0.3, 0.2], [0.46, -0.25], [0.8, 1]];
const DOUBLE_SERRATE_FINE = [[0, -1], [0.2, 0], [0.29, -0.4], [0.46, 0.5], [0.56, 0.05], [0.82, 1]];
const SERRATE = [[0, -1], [0.7, 1]];
const ROUND_TOOTH = [[0, -1], [0.34, 0.4], [0.72, 1]];
const ROUND_TOOTH_FINE = [[0, -1], [0.2, 0], [0.42, 0.7], [0.65, 1], [0.84, 0.35]];

/** UV scale of the hero tier for a profile with the given half width. */
const acrossBlade = halfWidth => 0.96 / (2 * halfWidth);

const BLADES = {
  oak: {
    uPerX: acrossBlade(0.28),
    aspect: 1.1,
    margins: [
      // The right and left lobes alternate, as the painted veins do.
      lobedMargin({
        base: [[0, 0], [0.022, 0.035], [0.06, 0.11]],
        lobes: [
          { vein: 0.09, tip: [0.15, 0.235], radius: 0.036, sinus: [0.078, 0.305] },
          { vein: 0.29, tip: [0.235, 0.43], radius: 0.05, sinus: [0.094, 0.49] },
          { vein: 0.49, tip: [0.262, 0.64], radius: 0.053, sinus: [0.092, 0.712] },
          { vein: 0.71, tip: [0.176, 0.835], radius: 0.042, sinus: [0.078, 0.878] },
        ],
        apex: [[0.095, 0.935], [0.068, 0.982], [0, 1]],
      }),
      lobedMargin({
        base: [[0, 0], [0.022, 0.03], [0.058, 0.095]],
        lobes: [
          { vein: 0.057, tip: [0.142, 0.205], radius: 0.036, sinus: [0.072, 0.275] },
          { vein: 0.264, tip: [0.228, 0.395], radius: 0.05, sinus: [0.09, 0.458] },
          { vein: 0.46, tip: [0.265, 0.6], radius: 0.053, sinus: [0.1, 0.672] },
          { vein: 0.66, tip: [0.19, 0.795], radius: 0.044, sinus: [0.076, 0.855] },
        ],
        apex: [[0.09, 0.925], [0.07, 0.98], [0, 1]],
      }),
    ],
    shape: { fold: 0.15, cup: 0.1, arch: 0.07, droop: 0.06, wave: 0.07, waves: 2.6, lobeDroop: 0 },
    biteAt: [0.43, 0.63],
    tearAt: 0.8,
    detail: {
      high: { margin: 29, midrib: 4, interior: 1 },
      ultra: { margin: 56, midrib: 10, interior: 12 },
    },
  },

  maple: {
    uPerX: acrossBlade(0.49),
    aspect: 1,
    margins: [[
      [0, 0.2], [0.055, 0.142], [0.12, 0.138], [0.185, 0.18], [0.225, 0.2],
      [0.295, 0.205, 1], [0.305, 0.258], [0.35, 0.31], [0.425, 0.365, 1],
      [0.34, 0.385], [0.285, 0.385], [0.225, 0.4], [0.222, 0.43], [0.275, 0.465], [0.35, 0.485],
      [0.44, 0.48, 1], [0.41, 0.54], [0.438, 0.6], [0.5, 0.672, 1],
      [0.42, 0.655], [0.375, 0.68], [0.35, 0.745, 1],
      [0.31, 0.675], [0.25, 0.632], [0.185, 0.6], [0.143, 0.612], [0.14, 0.67], [0.168, 0.73],
      [0.225, 0.805, 1], [0.15, 0.805], [0.095, 0.84], [0.06, 0.91], [0, 1],
    ]],
    shape: { fold: 0.11, cup: 0.07, arch: 0.04, droop: 0.04, wave: 0.045, waves: 2.2, lobeDroop: 0.07 },
    biteAt: [0.36, 0.64],
    tearAt: 0.83,
    detail: {
      high: { margin: 27, midrib: 4, interior: 2 },
      ultra: { margin: 52, midrib: 9, interior: 20 },
    },
  },

  sycamore: {
    uPerX: acrossBlade(0.49),
    aspect: 1.02,
    margins: [[
      [0, 0.2], [0.06, 0.168], [0.16, 0.168], [0.24, 0.2],
      [0.34, 0.205, 1], [0.365, 0.285], [0.47, 0.365, 1],
      [0.4, 0.39], [0.36, 0.43], [0.385, 0.47],
      [0.455, 0.49, 1], [0.425, 0.56], [0.505, 0.68, 1],
      [0.435, 0.67], [0.395, 0.695], [0.385, 0.765, 1],
      [0.325, 0.71], [0.265, 0.705], [0.23, 0.74], [0.262, 0.825, 1],
      [0.195, 0.815], [0.16, 0.84], [0.152, 0.905, 1],
      [0.09, 0.905], [0.04, 0.94], [0, 1],
    ]],
    shape: { fold: 0.1, cup: 0.08, arch: 0.04, droop: 0.035, wave: 0.05, waves: 2.5, lobeDroop: 0.055 },
    biteAt: [0.37, 0.65],
    tearAt: 0.84,
    detail: {
      high: { margin: 26, midrib: 4, interior: 2 },
      ultra: { margin: 50, midrib: 9, interior: 20 },
    },
  },

  birch: {
    uPerX: acrossBlade(0.29),
    aspect: 1.3,
    margins: [[
      [0, 0], [0.09, 0.005], [0.2, 0.05], [0.268, 0.16], [0.28, 0.29],
      [0.24, 0.45], [0.168, 0.63], [0.085, 0.81], [0.03, 0.93], [0, 1],
    ]],
    shape: { fold: 0.15, cup: 0.07, arch: 0.06, droop: 0.06, wave: 0.045, waves: 3.2, lobeDroop: 0 },
    biteAt: [0.36, 0.52],
    tearAt: 0.72,
    detail: {
      high: { teeth: { count: 6, pattern: DOUBLE_SERRATE, depth: 0.015, from: 0.17, to: 0.93, basePoints: 4, tipPoints: 1 }, midrib: 4, interior: 2 },
      ultra: { teeth: { count: 8, pattern: DOUBLE_SERRATE_FINE, depth: 0.015, from: 0.16, to: 0.94, basePoints: 7, tipPoints: 2 }, midrib: 10, interior: 14 },
    },
  },

  elm: {
    uPerX: acrossBlade(0.252),
    aspect: 1.12,
    margins: [
      // The broad half starts lower on the midrib and rounds past the petiole.
      [
        [0, 0.035], [0.07, 0.008], [0.15, 0.035], [0.215, 0.14], [0.244, 0.33],
        [0.24, 0.53], [0.19, 0.72], [0.094, 0.865], [0.036, 0.925], [0.016, 0.97], [0, 1],
      ],
      [
        [0, 0.095], [0.05, 0.118], [0.12, 0.195], [0.18, 0.31], [0.21, 0.46],
        [0.203, 0.62], [0.155, 0.77], [0.075, 0.885], [0.032, 0.932], [0.016, 0.97], [0, 1],
      ],
    ],
    shape: { fold: 0.17, cup: 0.06, arch: 0.05, droop: 0.055, wave: 0.05, waves: 3.5, lobeDroop: 0 },
    biteAt: [0.44, 0.62],
    tearAt: 0.77,
    detail: {
      high: { teeth: { count: 6, pattern: DOUBLE_SERRATE, depth: 0.013, from: 0.15, to: 0.95, basePoints: 4, tipPoints: 1 }, midrib: 3, interior: 1 },
      ultra: { teeth: { count: 9, pattern: DOUBLE_SERRATE_FINE, depth: 0.013, from: 0.13, to: 0.955, basePoints: 6, tipPoints: 1 }, midrib: 9, interior: 8 },
    },
  },

  cherry: {
    uPerX: acrossBlade(0.212),
    aspect: 1.12,
    margins: [[
      [0, 0], [0.06, 0.028], [0.136, 0.12], [0.19, 0.3], [0.208, 0.5],
      [0.184, 0.68], [0.106, 0.815], [0.043, 0.882], [0.019, 0.955], [0, 1],
    ]],
    shape: { fold: 0.19, cup: 0.05, arch: 0.06, droop: 0.075, wave: 0.05, waves: 3, lobeDroop: 0 },
    biteAt: [0.46, 0.64],
    tearAt: 0.76,
    detail: {
      high: { teeth: { count: 12, pattern: SERRATE, depth: 0.0075, from: 0.12, to: 0.93, basePoints: 3, tipPoints: 2 }, midrib: 4, interior: 1 },
      ultra: { teeth: { count: 23, pattern: SERRATE, depth: 0.006, from: 0.09, to: 0.94, basePoints: 6, tipPoints: 3 }, midrib: 10, interior: 14 },
    },
  },

  aspen: {
    uPerX: acrossBlade(0.318),
    aspect: 1.55,
    margins: [[
      [0, 0], [0.085, 0.009], [0.2, 0.065], [0.285, 0.205], [0.308, 0.4],
      [0.28, 0.6], [0.195, 0.78], [0.085, 0.895], [0.028, 0.95], [0, 1],
    ]],
    shape: { fold: 0.1, cup: 0.08, arch: 0.035, droop: 0.045, wave: 0.04, waves: 3.4, lobeDroop: 0 },
    biteAt: [0.4, 0.56],
    tearAt: 0.74,
    detail: {
      high: { teeth: { count: 8, pattern: ROUND_TOOTH, depth: 0.013, from: 0.13, to: 0.94, basePoints: 3, tipPoints: 1 }, midrib: 4, interior: 3 },
      ultra: { teeth: { count: 10, pattern: ROUND_TOOTH_FINE, depth: 0.013, from: 0.12, to: 0.95, basePoints: 7, tipPoints: 2 }, midrib: 10, interior: 25 },
    },
  },

  willow: {
    uPerX: acrossBlade(0.092),
    aspect: 0.84,
    margins: [[
      [0, 0], [0.028, 0.03], [0.065, 0.12], [0.087, 0.27], [0.087, 0.43],
      [0.07, 0.62], [0.046, 0.79], [0.022, 0.925], [0, 1],
    ]],
    shape: { fold: 0.22, cup: 0.02, arch: 0.07, droop: 0.1, wave: 0.06, waves: 4, lobeDroop: 0, sweep: 0.075 },
    biteAt: [0.4, 0.58],
    tearAt: 0.78,
    detail: {
      high: { teeth: { count: 9, pattern: SERRATE, depth: 0.005, from: 0.1, to: 0.95, basePoints: 2, tipPoints: 1 }, midrib: 5, interior: 0 },
      ultra: { teeth: { count: 22, pattern: SERRATE, depth: 0.004, from: 0.08, to: 0.96, basePoints: 4, tipPoints: 1 }, midrib: 14, interior: 3 },
    },
  },

  leaflet: {
    uPerX: acrossBlade(0.158),
    aspect: 1.12,
    margins: [[
      [0, 0], [0.04, 0.035], [0.105, 0.15], [0.148, 0.35], [0.146, 0.53],
      [0.112, 0.73], [0.055, 0.89], [0.022, 0.955], [0, 1],
    ]],
    shape: { fold: 0.17, cup: 0.04, arch: 0.07, droop: 0.07, wave: 0.05, waves: 2.6, lobeDroop: 0 },
    biteAt: [0.42, 0.58],
    tearAt: 0.74,
    detail: {
      high: { teeth: { count: 4, pattern: SERRATE, depth: 0.012, from: 0.17, to: 0.92, basePoints: 1, tipPoints: 1 }, midrib: 2, interior: 0 },
      ultra: { teeth: { count: 9, pattern: SERRATE, depth: 0.009, from: 0.16, to: 0.94, basePoints: 4, tipPoints: 1 }, midrib: 6, interior: 3 },
    },
  },

  ginkgo: {
    uPerX: 0.94,
    aspect: 1.08,
    margins: [[
      [0, 0.143], [0.03, 0.18], [0.14, 0.31], [0.3, 0.47], [0.44, 0.62], [0.49, 0.695, 1],
      [0.485, 0.74], [0.456, 0.775], [0.452, 0.81], [0.412, 0.85], [0.365, 0.862], [0.335, 0.895],
      [0.275, 0.922], [0.228, 0.912], [0.19, 0.942], [0.13, 0.95], [0.085, 0.925], [0.06, 0.935],
      [0.04, 0.885], [0.022, 0.8], [0, 0.69],
    ]],
    shape: { fold: 0, cup: 0.16, arch: 0.035, droop: 0.05, wave: 0.06, waves: 1.6, lobeDroop: 0 },
    biteAt: [0.64, 0.8],
    tearAt: 0.84,
    detail: {
      high: { margin: 22, midrib: 3, interior: 4 },
      ultra: { margin: 50, midrib: 8, interior: 26 },
    },
  },

  petal: {
    uPerX: acrossBlade(0.262),
    aspect: 1.36,
    margins: [[
      [0, 0], [0.03, 0.025], [0.06, 0.12], [0.145, 0.3], [0.232, 0.5],
      [0.262, 0.68], [0.236, 0.84], [0.165, 0.955], [0.085, 0.99, 1], [0, 0.905],
    ]],
    shape: { fold: 0, cup: 0.3, arch: 0.05, droop: 0.035, wave: 0.07, waves: 1.8, lobeDroop: 0 },
    biteAt: [0.6, 0.72],
    tearAt: 0.83,
    detail: {
      high: { margin: 8, midrib: 2, interior: 1 },
      ultra: { margin: 16, midrib: 4, interior: 5 },
    },
  },
};

/** Simple leaves: overall size, petiole length below the blade space, petiole radius and flattening. */
const LEAVES = {
  [LeafShape.Oak]: { size: 1.01, petiole: 0.07, radius: 0.008 },
  [LeafShape.Maple]: { size: 1.04, petiole: 0.16, radius: 0.007 },
  [LeafShape.Sycamore]: { size: 0.98, petiole: 0.1, radius: 0.009 },
  [LeafShape.Birch]: { size: 0.86, petiole: 0.22, radius: 0.007 },
  [LeafShape.Elm]: { size: 0.94, petiole: 0.06, radius: 0.008 },
  [LeafShape.Cherry]: { size: 0.9, petiole: 0.17, radius: 0.007 },
  [LeafShape.Aspen]: { size: 0.76, petiole: 0.56, radius: 0.011, flatten: 0.4 },
  [LeafShape.Willow]: { size: 1.05, petiole: 0.06, radius: 0.006 },
  [LeafShape.Ginkgo]: { size: 0.93, petiole: 0.3, radius: 0.009 },
};

const ASH = {
  size: 0.87,
  rachisRadius: 0.008,
  // Leaflet pairs along the rachis, then the terminal leaflet.
  pairs: [
    { at: 0.21, length: 0.37, angle: 0.98 },
    { at: 0.4, length: 0.4, angle: 0.88 },
    { at: 0.58, length: 0.385, angle: 0.74 },
  ],
  petiolule: 0.035,
  terminal: { at: 0.725, length: 0.4 },
};

const BLOSSOM = { size: 1.06, center: 0.16, petal: 0.6, spread: 1.2 };

/** Absolute colors of flower parts. They divide out the petal color held by the map. */
const FLOWER_COLORS = {
  calyx: [0.38, 0.32, 0.17],
  filament: [1.12, 1.04, 1.02],
  anther: [1.1, 1.08, 0.2],
};

function bladeMargins(spec, detail) {
  const margins = spec.margins.map(m => (detail.teeth ? serrateMargin(m, detail.teeth) : reduceCurve(sampleSpline(m), detail.margin)));
  const stretch = ([x, y]) => [x * spec.aspect, y];
  return { right: margins[0].map(stretch), left: (margins[1] ?? margins[0]).map(stretch) };
}

/** Triangulated flat blade in stretched canonical space, optionally with a cut outline. */
function meshBlade(spec, detail, pattern) {
  const whole = bladeMargins(spec, detail);
  const halfWidth = Math.max(...whole.right.map(p => p[0]), ...whole.left.map(p => p[0]));
  const top = whole.right[whole.right.length - 1][1];
  const { right, left, edges } = cutMargins(whole.right, whole.left, pattern, {
    biteAt: spec.biteAt, tearAt: spec.tearAt, halfWidth,
  });

  const rightBase = right[0][1];
  const leftBase = left[0][1];
  const tip = right[right.length - 1][1];
  const sharedStart = Math.max(rightBase, leftBase);
  const ribs = [...new Set([rightBase, leftBase])].sort((a, b) => a - b);
  for (let i = 1; i <= detail.midrib; i++) {
    // Midrib vertices are denser at the narrow base and apex.
    const f = i / (detail.midrib + 1);
    ribs.push(sharedStart + (tip - sharedStart) * (f - 0.055 * Math.sin(TURN * f)));
  }
  ribs.push(tip);

  const points = [];
  const tris = [];
  const ribIds = new Map(ribs.map(y => [y, points.push([0, y]) - 1]));

  for (const [margin, side] of [[right, 1], [left, -1]]) {
    const loop = margin.map(([x, y], i) => (i === 0 || i === margin.length - 1 ? [0, y] : [x, y]));
    loop[loop.length - 1] = [0, tip];
    const inner = ribs.filter(y => y > margin[0][1] && y < tip).reverse();
    for (const y of inner) loop.push([0, y]);
    const region = triangulateRegion(loop, detail.interior);
    const onRib = i => i === 0 || (i >= margin.length - 1 && i < loop.length);
    const ids = region.points.map(([x, y], i) => (onRib(i) ? ribIds.get(y) : points.push([side * x, y]) - 1));
    for (const [a, b, c] of region.tris) {
      if (side > 0) tris.push(ids[a], ids[b], ids[c]);
      else tris.push(ids[a], ids[c], ids[b]);
    }
  }
  return {
    points,
    tris,
    dry: points.map(p => (edges.length ? cutDryness(p, edges) : 0)),
    junction: rightBase,
    halfWidth,
    length: top - rightBase,
  };
}

const bladeCache = new Map();

function getBlade(key, tier, pattern) {
  const cut = cutsOutline(pattern) ? pattern : -1;
  const id = `${key}/${tier}/${cut}`;
  if (!bladeCache.has(id)) bladeCache.set(id, meshBlade(BLADES[key], BLADES[key].detail[tier], cut));
  return bladeCache.get(id);
}

function createBuffers() {
  return { positions: [], colors: [], uvs: [], indices: [] };
}

function addVertex(out, position, u, v, color) {
  out.positions.push(position.x, position.y, position.z);
  out.uvs.push(u, v);
  out.colors.push(color[0], color[1], color[2]);
  return out.positions.length / 3 - 1;
}

/**
 * Add a curved blade. `place` maps blade space, with the blade base at the origin, into the template.
 * Returns the blade vertex index of the midrib base.
 */
function addBlade(out, key, tier, poseIndex, pattern, place, { phase = 0, pitch = 0, petal = false } = {}) {
  const spec = BLADES[key];
  const { shape } = spec;
  const mesh = getBlade(key, tier, pattern);
  const { junction, halfWidth: w, length } = mesh;
  const pose = POSES[poseIndex];
  const variant = VARIANTS[poseIndex];
  const wavePhase = pose.phase + phase;
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  const foldWidth = 0.18 * w;
  const first = out.positions.length / 3;
  const point = new THREE.Vector3();

  mesh.points.forEach(([ox, oy], i) => {
    const t = clamp((oy - junction) / length, 0, 1);
    const across = ox / w;
    const absAcross = Math.abs(across);
    const side = Math.sign(ox);
    let z = shape.fold * pose.fold * (Math.hypot(ox, foldWidth) - foldWidth) * (1 - 0.35 * t);
    z += shape.cup * pose.cup * w * across * across * Math.sin(Math.PI * (0.12 + 0.76 * t));
    z += shape.arch * pose.arch * length * Math.sin(Math.PI * t);
    z -= shape.droop * pose.droop * length * t * t;
    z -= shape.lobeDroop * pose.droop * (Math.hypot(ox, oy - junction) / length) ** 3;
    z += shape.wave * w * absAcross * absAcross * Math.sin(TURN * shape.waves * t + wavePhase + 1.7 * side);
    // Each half differs a little in width, so a leaf is never a mirror image of itself.
    point.set(ox * (1 + 0.03 * side * pose.sweep + 0.02 * Math.sin(3 * t + wavePhase)), oy - junction, z);
    const bent = bendWorn(point, { halfWidth: w, length }, variant, pattern);
    const dry = Math.max(bent, mesh.dry[i]);

    const twist = 0.2 * pose.twist * t;
    const { x } = point;
    point.x = x * Math.cos(twist) - point.z * Math.sin(twist) + (shape.sweep ?? 0.035) * pose.sweep * length * t * t;
    point.z = x * Math.sin(twist) + point.z * Math.cos(twist);
    const y = point.y;
    point.y = y * cosPitch - point.z * sinPitch;
    point.z = y * sinPitch + point.z * cosPitch;
    place(point);

    let r = 0.88 + 0.16 * clamp(oy, 0, 1);
    let g = r;
    let b = r;
    if (petal) {
      // The claw is carmine and the rim is pale.
      r *= (0.94 + 0.1 * oy) * (1 + 0.04 * dry);
      g *= (0.76 + 0.28 * oy) * (1 - 0.14 * dry);
      b *= (0.82 + 0.22 * oy) * (1 - 0.16 * dry);
    } else {
      r *= 1 + 0.62 * dry;
      g *= 1 - 0.54 * dry;
      b *= 1 - 0.55 * dry;
    }
    addVertex(out, point, 0.5 + (ox / spec.aspect) * spec.uPerX, oy, [r, g, b]);
  });
  for (const id of mesh.tris) out.indices.push(first + id);
  return first;
}

/**
 * Add a tube along `path`. The last point closes into a cone.
 * The ring frame has x across the leaf and z out of it, for a path that runs up the leaf.
 */
function addTube(out, path, radii, sides, { uv, color, flatten = 1 }) {
  const axis = new THREE.Vector3();
  const across = new THREE.Vector3();
  const up = new THREE.Vector3();
  const point = new THREE.Vector3();
  const reference = new THREE.Vector3(0, 0, 1);
  const last = path.length - 1;
  const first = out.positions.length / 3;
  for (let i = 0; i < last; i++) {
    axis.subVectors(path[i + 1], path[Math.max(0, i - 1)]).normalize();
    reference.set(0, 0, 1);
    if (Math.abs(axis.z) > 0.9) reference.set(0, 1, 0);
    across.crossVectors(axis, reference).normalize();
    up.crossVectors(across, axis);
    for (let k = 0; k < sides; k++) {
      const angle = (TURN * k) / sides - Math.PI / 2;
      point.copy(path[i])
        .addScaledVector(across, radii[i] * flatten * Math.cos(angle))
        .addScaledVector(up, radii[i] * Math.sin(angle));
      addVertex(out, point, uv.u + uv.width * (k / (sides - 1) - 0.5), uv.v + (uv.height * i) / last, color);
    }
  }
  const apex = addVertex(out, path[last], uv.u + 0.21 * uv.width, uv.v + uv.height, color);
  for (let i = 0; i < last; i++) {
    for (let k = 0; k < sides; k++) {
      const a = first + i * sides + k;
      const b = first + i * sides + ((k + 1) % sides);
      if (i === last - 1) out.indices.push(a, apex, b);
      else out.indices.push(a, a + sides, b, b, a + sides, b + sides);
    }
  }
}

// Stalks sample a narrow patch on the midrib near v = 0.
const STALK_UV = { u: 0.5, width: 0.012, v: 0.002, height: 0.04 };
const STALK_COLOR = [1.02, 1.0, 0.92];

function buildSimpleLeaf(out, shape, tier, poseIndex, pattern) {
  const leaf = LEAVES[shape];
  const pose = POSES[poseIndex];
  const { junction } = getBlade(shape, tier, -1);
  const baseY = leaf.petiole + junction;
  const scale = leaf.size;
  addBlade(out, shape, tier, poseIndex, pattern, (p) => {
    p.y += baseY;
    p.multiplyScalar(scale);
  }, { pitch: pose.pitch });
  const bladeIndexCount = out.indices.length;

  const r = leaf.radius;
  const sag = 0.035 * baseY;
  const bend = 0.03 * baseY * pose.sweep;
  // The tip runs just under the midrib, where a real petiole continues into it.
  const reach = 0.035;
  const stalk = [
    [0, 0, 0],
    [bend, baseY * 0.5, -sag],
    [0, baseY, -0.7 * r],
    [0, baseY + reach * Math.cos(pose.pitch), reach * Math.sin(pose.pitch) - 0.7 * r],
  ];
  const radii = [1.4 * r, 0.85 * r, 0.8 * r, 0];
  if (tier === 'high') {
    stalk.splice(2, 1);
    radii.splice(2, 1);
  }
  addTube(out, stalk.map(([x, y, z]) => new THREE.Vector3(x, y, z).multiplyScalar(scale)), radii.map(v => v * scale),
    tier === 'high' ? 3 : 4, { uv: STALK_UV, color: STALK_COLOR, flatten: leaf.flatten });
  return bladeIndexCount;
}

function buildAshLeaf(out, tier, poseIndex, pattern) {
  const { size, pairs, petiolule, terminal, rachisRadius: r } = ASH;
  const pose = POSES[poseIndex];
  const rachis = y => new THREE.Vector3(
    0.035 * pose.sweep * y * y,
    y,
    0.05 * pose.arch * Math.sin((Math.PI * y) / terminal.at) - 0.06 * pose.droop * y * y,
  );
  const leaflets = [];
  pairs.forEach(({ at, length, angle }, i) => {
    for (const side of [1, -1]) {
      leaflets.push({
        attach: rachis(at + 0.012 * side * pose.sweep),
        length: length * (1 + 0.035 * side * pose.twist),
        turn: -side * (angle + 0.05 * Math.sin(pose.phase + i + side)),
        roll: side * (0.12 + 0.08 * pose.twist),
        pitch: 0.1 * Math.sin(pose.phase + 2 * i + side),
        stalk: petiolule,
      });
    }
  });
  leaflets.push({ attach: rachis(terminal.at), length: terminal.length, turn: 0.05 * pose.sweep, roll: 0.05 * pose.twist, pitch: 0.5 * pose.pitch, stalk: 0 });

  const damaged = pattern >= 0 ? pattern % leaflets.length : -1;
  const orient = new THREE.Quaternion();
  const euler = new THREE.Euler();
  for (let i = 0; i < leaflets.length; i++) {
    const leaflet = leaflets[i];
    orient.setFromEuler(euler.set(0, leaflet.roll, leaflet.turn, 'ZYX'));
    const base = new THREE.Vector3(0, leaflet.stalk, 0).applyQuaternion(orient).add(leaflet.attach);
    leaflet.tip = new THREE.Vector3(0, leaflet.stalk + 0.025, -0.35 * r).applyQuaternion(orient).add(leaflet.attach);
    addBlade(out, 'leaflet', tier, poseIndex, i === damaged ? pattern : -1, (p) => {
      p.multiplyScalar(leaflet.length).applyQuaternion(orient).add(base).multiplyScalar(size);
    }, { phase: 1.9 * i, pitch: leaflet.pitch });
  }
  const bladeIndexCount = out.indices.length;

  const sides = tier === 'high' ? 3 : 4;
  const stops = tier === 'high' ? [0, 0.4, terminal.at] : [0, 0.12, 0.3, 0.46, 0.6, terminal.at];
  const path = stops.map(y => rachis(y));
  path.push(rachis(terminal.at + 0.03));
  const radii = stops.map(y => r * (1.4 - 0.9 * (y / terminal.at)) * size).concat(0);
  for (const p of path) {
    p.z -= 0.35 * r;
    p.multiplyScalar(size);
  }
  addTube(out, path, radii, sides, { uv: STALK_UV, color: STALK_COLOR });
  for (const { attach, tip, stalk } of leaflets) {
    if (!stalk) continue;
    addTube(out, [attach.clone().multiplyScalar(size), tip.clone().multiplyScalar(size)], [0.6 * r * size, 0], 3,
      { uv: STALK_UV, color: STALK_COLOR });
  }
  return bladeIndexCount;
}

/** Basis for a flower part that radiates at `azimuth`, `spread` away from the flower axis (+y). */
function flowerBasis(azimuth, spread, target) {
  const ca = Math.cos(azimuth);
  const sa = Math.sin(azimuth);
  const along = new THREE.Vector3(ca * Math.sin(spread), Math.cos(spread), sa * Math.sin(spread));
  const front = new THREE.Vector3(-ca * Math.cos(spread), Math.sin(spread), -sa * Math.cos(spread));
  return target.makeBasis(new THREE.Vector3().crossVectors(along, front), along, front);
}

function addSepal(out, matrix, center, tier, color) {
  const size = BLOSSOM.size;
  const outline = tier === 'high'
    ? [[0, 0], [0.055, 0.12], [0, 0.29], [-0.055, 0.12]]
    : [[0, 0], [0.045, 0.06], [0.05, 0.16], [0, 0.29], [-0.05, 0.16], [-0.045, 0.06], [0, 0.12]];
  const first = out.positions.length / 3;
  const point = new THREE.Vector3();
  for (const [x, y] of outline) {
    point.set(x, y, 0.8 * Math.abs(x) - 0.4 * y * y).applyMatrix4(matrix).add(center).multiplyScalar(size);
    // Flower parts sample the pale upper part of the petal map.
    addVertex(out, point, 0.5 + 0.4 * x, 0.78 + 0.2 * y, color);
  }
  if (tier === 'high') out.indices.push(first, first + 1, first + 3, first + 1, first + 2, first + 3);
  else for (let i = 0; i < 6; i++) out.indices.push(first + 6, first + i, first + ((i + 1) % 6));
}

function addAnther(out, center, radius, tier, color) {
  const corners = tier === 'high'
    ? [[0, 1.2, 0], [0.95, -0.5, 0], [-0.5, -0.5, 0.8], [-0.5, -0.5, -0.8]]
    : [[0, 1.2, 0], [0, -1.2, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]];
  const faces = tier === 'high'
    ? [0, 2, 1, 0, 3, 2, 0, 1, 3, 1, 2, 3]
    : [0, 3, 2, 0, 4, 3, 0, 5, 4, 0, 2, 5, 1, 2, 3, 1, 3, 4, 1, 4, 5, 1, 5, 2];
  const first = out.positions.length / 3;
  const point = new THREE.Vector3();
  for (const [x, y, z] of corners) {
    point.set(x, y, z).multiplyScalar(radius).add(center);
    addVertex(out, point, 0.5 + 0.004 * (x + 0.3 * z), 0.86 + 0.004 * (y + 0.2 * z), color);
  }
  for (const id of faces) out.indices.push(first + id);
}

function buildBlossom(out, tier, baseHex, poseIndex, pattern) {
  const { size, center: height, petal, spread } = BLOSSOM;
  const pose = POSES[poseIndex];
  const turn = pose.phase;
  const step = TURN / 5;
  const center = new THREE.Vector3(0, height, 0);
  const matrix = new THREE.Matrix4();
  const damaged = pattern >= 0 ? pattern % 5 : -1;
  for (let i = 0; i < 5; i++) {
    const wobble = Math.sin(pose.phase + 2.4 * i);
    const azimuth = turn + i * step;
    flowerBasis(azimuth, spread + 0.07 * wobble + 0.1 * pose.twist, matrix);
    const claw = new THREE.Vector3(0.035 * Math.cos(azimuth), height, 0.035 * Math.sin(azimuth));
    const length = petal * (1 + 0.04 * wobble);
    addBlade(out, 'petal', tier, poseIndex, i === damaged ? pattern : -1, (p) => {
      p.multiplyScalar(length).applyMatrix4(matrix).add(claw).multiplyScalar(size);
    }, { phase: 2 * i, pitch: 0.08 * wobble, petal: true });
  }
  const bladeIndexCount = out.indices.length;

  const base = new THREE.Color(baseHex);
  const absolute = ([r, g, b]) => [r / base.r, g / base.g, b / base.b];
  const calyx = absolute(FLOWER_COLORS.calyx);
  const filament = absolute(FLOWER_COLORS.filament);
  const anther = absolute(FLOWER_COLORS.anther);
  const high = tier === 'high';

  // The pedicel widens into the cup that holds the flower.
  const path = high ? [0, height - 0.02, height + 0.025] : [0, height * 0.6, height - 0.02, height + 0.025];
  const radii = high ? [0.018, 0.05, 0] : [0.018, 0.016, 0.05, 0];
  addTube(out, path.map(y => new THREE.Vector3(0, y * size, 0)), radii.map(r => r * size), high ? 3 : 5,
    { uv: { u: 0.5, width: 0.02, v: 0.78, height: 0.03 }, color: calyx });

  const under = center.clone().setY(height - 0.018);
  for (let i = 0; i < 5; i++) {
    flowerBasis(turn + (i + 0.5) * step, 1.62, matrix);
    addSepal(out, matrix, under, tier, calyx);
  }

  const stamens = high ? 7 : 12;
  for (let i = 0; i < stamens; i++) {
    const azimuth = turn + i * 2.399963;
    const lean = 0.28 + 0.55 * Math.sqrt((i + 0.5) / stamens);
    const length = 0.22 + 0.07 * Math.abs(Math.sin(1.7 * i + pose.phase));
    const direction = new THREE.Vector3(Math.sin(lean) * Math.cos(azimuth), Math.cos(lean), Math.sin(lean) * Math.sin(azimuth));
    const root = new THREE.Vector3(0.025 * Math.cos(azimuth), height + 0.008, 0.025 * Math.sin(azimuth)).multiplyScalar(size);
    const end = root.clone().addScaledVector(direction, length * size);
    addTube(out, [root, end], [0.0085 * size, 0], 3,
      { uv: { u: 0.5, width: 0.02, v: 0.8, height: 0.06 }, color: filament });
    addAnther(out, end, (high ? 0.028 : 0.024) * size, tier, anther);
  }
  return bladeIndexCount;
}

/**
 * Raw vertex arrays for one high-poly leaf.
 * The first `bladeIndexCount` indices are blades. Before damage they face +z, and petals face up the flower axis (+y).
 */
export function buildHighPolyLeaf(shape, tier, baseHex, variant, damagePattern) {
  if (tier !== 'high' && tier !== 'ultra') throw new Error(`Not a high-poly leaf tier: ${tier}`);
  const poseIndex = VARIANTS.indexOf(variant);
  if (poseIndex < 0) throw new Error(`Unknown leaf variant: ${variant}`);
  const out = createBuffers();
  let bladeIndexCount;
  if (shape === LeafShape.Ash) bladeIndexCount = buildAshLeaf(out, tier, poseIndex, damagePattern);
  else if (shape === LeafShape.CherryBlossom) bladeIndexCount = buildBlossom(out, tier, baseHex, poseIndex, damagePattern);
  else if (LEAVES[shape]) bladeIndexCount = buildSimpleLeaf(out, shape, tier, poseIndex, damagePattern);
  else throw new Error(`Unknown leaf shape: ${shape}`);
  return { ...out, bladeIndexCount };
}
