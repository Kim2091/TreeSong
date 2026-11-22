/**
 * Shared shapes for trunk features: quality levels, noise along outlines and the healing roll.
 */
import * as THREE from 'three';
import { hash3 } from './rng.js';
import { exposedWoodUv } from './exposed-wood.js';
import { SURFACE } from './bark-surface.js';

const { clamp, lerp, smoothstep } = THREE.MathUtils;
export const TURN = Math.PI * 2;

/*
 * Detail per quality level, from LOD2 to Ultra:
 * - spacing: edge length along outlines, with the column count between minColumns and maxColumns.
 * - roll: rows across a healing roll.
 * - face: rows across a scar face, as fractions from the rim to the spine.
 * - cavity: rows down a knothole.
 * - burl: rows across a burl, with burlColumns around it.
 * - stub: columns and rows of a snag.
 */
const DETAIL = [
  { spacing: 0.4, minColumns: 8, maxColumns: 10, roll: 1, face: [], cavity: [0.75], burl: 2, burlColumns: 8, stub: { columns: 6, collar: 1, bark: 1, wood: 1, end: 0 }, chips: false },
  { spacing: 0.16, minColumns: 10, maxColumns: 16, roll: 2, face: [], cavity: [1.02, 0.6], burl: 3, burlColumns: 12, stub: { columns: 8, collar: 2, bark: 1, wood: 1, end: 1 }, chips: true },
  { spacing: 0.06, minColumns: 12, maxColumns: 32, roll: 3, face: [0.55], cavity: [1.03, 0.8, 0.4], burl: 5, burlColumns: 20, stub: { columns: 12, collar: 3, bark: 2, wood: 2, end: 1 }, chips: true },
  { spacing: 0.032, minColumns: 18, maxColumns: 56, roll: 5, face: [0.86, 0.56, 0.5, 0.44], cavity: [1.04, 0.92, 0.7, 0.38, 0.16], burl: 8, burlColumns: 32, stub: { columns: 22, collar: 5, bark: 3, wood: 3, end: 2 }, chips: true },
  { spacing: 0.018, minColumns: 24, maxColumns: 100, roll: 8, face: [0.94, 0.8, 0.62, 0.555, 0.5, 0.445, 0.25, 0.07], cavity: [1.05, 0.98, 0.88, 0.72, 0.52, 0.32, 0.14], burl: 14, burlColumns: 56, stub: { columns: 36, collar: 8, bark: 6, wood: 7, end: 3 }, chips: true },
  { spacing: 0.0125, minColumns: 32, maxColumns: 144, roll: 11, face: [0.96, 0.88, 0.76, 0.65, 0.58, 0.54, 0.5, 0.46, 0.42, 0.32, 0.18, 0.1, 0.05], cavity: [1.06, 1.02, 0.95, 0.86, 0.74, 0.6, 0.46, 0.31, 0.16, 0.07], burl: 20, burlColumns: 78, stub: { columns: 48, collar: 11, bark: 9, wood: 10, end: 4 }, chips: true },
];

/** Feature detail for a wood detail object. */
export function featureDetail(detail = {}) {
  const voxelScale = detail.sdfVoxelScale ?? 1;
  const segments = detail.segmentScale ?? 1;
  const tolerance = detail.meshTolerance ?? 0.01;
  let level = 0;
  if (voxelScale <= 0.4) level = 5;
  else if (voxelScale < 1) level = 4;
  else if (segments >= 0.9 && tolerance <= 0.009) level = 3;
  else if (segments >= 0.75) level = 2;
  else if (segments >= 0.65) level = 1;
  return DETAIL[level];
}

/** Even column count for an outline of the given perimeter. */
export function columnsFor(detail, perimeter) {
  const half = Math.ceil(perimeter / detail.spacing / 2);
  return 2 * clamp(half, detail.minColumns / 2, detail.maxColumns / 2);
}

/** Smooth noise along a line, in [-1, 1]. */
export function lineNoise(x, seed) {
  const i = Math.floor(x);
  const f = x - i;
  return lerp(hash3(i, 3, 0, seed), hash3(i + 1, 3, 0, seed), f * f * (3 - 2 * f)) * 2 - 1;
}

/**
 * A torn edge along a line, in [-1, 1]. Bark breaks in plates: straight runs along the grain with
 * short slanted steps between them.
 */
export function plateNoise(x, seed) {
  const shifted = x + 0.35 * lineNoise(x * 0.7, seed + 1);
  const i = Math.floor(shifted);
  const f = shifted - i;
  const from = hash3(i, 11, 0, seed);
  const to = hash3(i + 1, 11, 0, seed);
  const slant = 0.12 * lineNoise(x * 3.1, seed + 2);
  return lerp(from, to, Math.max(0, (f - 0.78) / 0.22)) * 2 - 1 + slant;
}

/** Fibers along a line, in [0, 1]: narrow points of uneven height. */
export function strandNoise(x, seed) {
  const i = Math.floor(x);
  const f = x - i;
  return (0.25 + 0.75 * hash3(i, 13, 0, seed)) * (1 - Math.abs(2 * f - 1)) ** 1.3;
}

/** Smooth noise around a closed loop, in [-1, 1]. `cells` is the number of lumps in one turn. */
export function loopNoise(fraction, cells, seed) {
  const x = (((fraction % 1) + 1) % 1) * cells;
  const i = Math.floor(x);
  const f = x - i;
  return lerp(hash3(i % cells, 7, 0, seed), hash3((i + 1) % cells, 7, 0, seed), f * f * (3 - 2 * f)) * 2 - 1;
}

/** Smooth noise over a plane, in [-1, 1]. */
export function planeNoise(x, y, seed) {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = (x - i) * (x - i) * (3 - 2 * (x - i));
  const v = (y - j) * (y - j) * (3 - 2 * (y - j));
  const low = lerp(hash3(i, j, 5, seed), hash3(i + 1, j, 5, seed), u);
  const high = lerp(hash3(i, j + 1, 5, seed), hash3(i + 1, j + 1, 5, seed), u);
  return lerp(low, high, v) * 2 - 1;
}

/** Outward unit normals of a counter-clockwise loop, smoothed around pointed ends. */
export function loopNormals(loop, passes) {
  const n = loop.length;
  let normals = loop.map((_, j) => {
    const a = loop[(j + n - 1) % n];
    const b = loop[(j + 1) % n];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / length, (a[0] - b[0]) / length];
  });
  for (let pass = 0; pass < passes; pass++) {
    normals = normals.map((normal, j) => {
      const a = normals[(j + n - 1) % n];
      const b = normals[(j + 1) % n];
      const x = normal[0] * 2 + a[0] + b[0];
      const y = normal[1] * 2 + a[1] + b[1];
      const length = Math.hypot(x, y) || 1;
      return [x / length, y / length];
    });
  }
  return normals;
}

export function loopLengths(loop) {
  const lengths = [0];
  for (let j = 1; j <= loop.length; j++) {
    const a = loop[j - 1];
    const b = loop[j % loop.length];
    lengths.push(lengths[j - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  return lengths;
}

const CREST = 0.64;

/** Height across a healing roll, from the flat bark (t = 0) over the crest to its inner edge (t = 1). */
function rollHeight(t, edge) {
  if (t <= CREST) return smoothstep(t, 0, CREST);
  const u = (t - CREST) / (1 - CREST);
  return edge + (1 - edge) * Math.sqrt(Math.max(0, 1 - u * u));
}

/** Row positions across a roll, with one on the crest and denser rows where it turns down. */
function rollSteps(count) {
  if (count <= 1) return [0, 1];
  const before = Math.max(1, Math.round(count * 0.45));
  const after = count - before;
  const steps = [];
  for (let i = 0; i <= before; i++) steps.push((CREST * i) / before);
  for (let i = 1; i <= after; i++) steps.push(CREST + (1 - CREST) * Math.sin((Math.PI * i) / (2 * after)));
  return steps;
}

/**
 * A point on a column's path. The path runs out from the outline along its normal and, when it
 * has an `inner` point, straight in to that point. Positive distances are outside the outline.
 * Paths are straight in a space without the feature's bend, which `shiftAt` adds as a shear across
 * the grain. A shear cannot make two paths cross.
 */
export function pathPoint({ base, normal, inner, shiftAt }, distance) {
  let x = base[0] + normal[0] * distance;
  let y = base[1] + normal[1] * distance;
  if (distance < 0 && inner) {
    const f = Math.min(1, -distance / Math.max(1e-9, Math.hypot(inner[0] - base[0], inner[1] - base[1])));
    x = lerp(base[0], inner[0], f);
    y = lerp(base[1], inner[1], f);
  }
  return [shiftAt ? x + shiftAt(y) : x, y];
}

/**
 * The bark roll around an opening.
 *
 * `column(j)` describes one column: its path (see `pathPoint`), the width, height and edge height
 * of the roll, how far its edge is torn along the path, how far the lip curls inward, and how far
 * bark UVs may reach into the opening. Points only slide along their paths, so a torn edge never
 * folds.
 * Bark UVs advance by the arc length of the displaced profile, so steep sides do not smear.
 * Returns the edge row with each column's point, height, distance and path.
 */
export function addRoll(patch, detail, count, column) {
  const { space } = patch;
  const steps = rollSteps(detail.roll);
  const columns = [];
  for (let j = 0; j < count; j++) {
    const spec = column(j);
    const { width, rise, edge, curl, uvLimit } = spec;
    // An outward tear stays below half the width, which keeps the rows in order.
    const tear = Math.min(spec.tear, 0.42 * width);
    const samples = steps.map((t) => {
      const distance = width * (1 - t) - curl * smoothstep(t, CREST, 1) + tear * t * t;
      const [x, y] = pathPoint(spec, distance);
      return { x, y, distance, path: spec, height: rise * rollHeight(t, steps.length === 2 ? Math.max(edge, 0.7) : edge) };
    });
    const arcs = [0];
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      arcs.push(arcs[i - 1] + Math.hypot(b.x - a.x, b.y - a.y, b.height - a.height));
    }
    const squeeze = Math.min(1, (width + Math.max(uvLimit, -tear + curl)) / Math.max(1e-6, arcs[arcs.length - 1]));
    samples.forEach((sample, i) => {
      [sample.cleanX, sample.cleanY] = pathPoint(spec, width - arcs[i] * squeeze);
    });
    columns.push(samples);
  }

  let previous = patch.outerRow(columns.map(samples => [samples[0].x, samples[0].y]));
  for (let i = 1; i < steps.length; i++) {
    const row = columns.map((samples) => {
      const { x, y, height, cleanX, cleanY } = samples[i];
      // The bark darkens where the roll turns into the opening.
      const shade = 1 - 0.3 * smoothstep(steps[i], 0.75, 1);
      return patch.vertex(space.point(x, y, height), space.point(cleanX, cleanY), shade);
    });
    patch.strip(previous, row, SURFACE.bark);
    previous = row;
  }
  return { row: previous, edges: columns.map(samples => samples[samples.length - 1]) };
}

/**
 * UVs for a wall through torn bark: outer bark to cambium along u, repeating around the loop.
 * Each repeat spans whole quads, so no triangle leaves its tile.
 */
export function tornBarkUv(lengths, tileLength) {
  const count = lengths.length - 1;
  const repeats = clamp(Math.round(lengths[count] / tileLength), 1, count);
  const bounds = [];
  for (let n = 0; n <= repeats; n++) bounds.push(Math.round((n * count) / repeats));
  const spanOf = [];
  for (let n = 0; n < repeats; n++) for (let j = bounds[n]; j < bounds[n + 1]; j++) spanOf.push(n);
  return (row, j, quad) => {
    const from = lengths[bounds[spanOf[quad]]];
    const to = lengths[bounds[spanOf[quad] + 1]];
    return exposedWoodUv('tornBark', row, (lengths[j] - from) / Math.max(1e-6, to - from));
  };
}
