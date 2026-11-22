/**
 * Wear for the high-poly leaf templates.
 *
 * The 16 damage patterns match the other tiers: 0, 1, 4, 5 are bites, 2, 3, 6, 7 are torn tips,
 * 8-11 are curls and 12-15 are creases. Odd patterns act on the right side of the blade.
 * Bites and tears cut the outline and keep its point count, so a worn leaf costs the same as a whole one.
 */
import * as THREE from 'three';
import { arcSampler, dist2, distToSegment, mix2 } from './leaf-margins.js';

const { smoothstep } = THREE.MathUtils;
const TURN = Math.PI * 2;

const sideOf = pattern => (pattern % 2 ? 1 : -1);

/** Patterns that change the outline. The others only bend the blade. */
export const cutsOutline = pattern => pattern >= 0 && pattern < 8;

function crossing(a, b, inside) {
  // `a` and `b` lie on opposite sides of the cut.
  const aInside = inside(a);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inside(mix2(a, b, mid)) === aInside) lo = mid;
    else hi = mid;
  }
  return mix2(a, b, (lo + hi) / 2);
}

/**
 * Replace the margin inside the cut with as many points along the cut edge.
 * Each edge ends where the cut next leaves the blade, so pieces that the cut separates are dropped.
 */
function applyCut(margin, cut) {
  const out = margin.slice();
  const edges = [];
  const last = margin.length - 1;
  const runs = [];
  for (let i = 1; i <= last; i++) {
    if (!cut.inside(margin[i])) continue;
    let end = i;
    while (end < last && cut.inside(margin[end + 1])) end++;
    runs.push({
      first: i,
      end,
      a: crossing(margin[i - 1], margin[i], cut.inside),
      // A cut through the apex ends on the midrib.
      b: end === last ? cut.onMidrib() : crossing(margin[end], margin[end + 1], cut.inside),
    });
    i = end;
  }
  for (let r = 0; r < runs.length; r++) {
    const { first: i, a } = runs[r];
    let exit = r;
    for (let k = r + 1; k < runs.length; k++) {
      if (cut.travel(a, runs[k].b) < cut.travel(a, runs[exit].b)) exit = k;
    }
    const { end, b } = runs[exit];
    r = exit;
    const count = end - i + 1;
    const toMidrib = end === last;
    const edge = cut.edge(a, b);
    edges.push(edge);
    const at = arcSampler(edge);
    let length = 0;
    for (let k = 1; k < edge.length; k++) length += dist2(edge[k - 1], edge[k]);
    const margins = Math.min(0.3, 0.004 / Math.max(1e-6, length));
    // Points keep clear of the neighbors, so no edge of the cut collapses.
    const from = dist2(margin[i - 1], a) < 0.006 ? Math.max(margins, 0.5 / (count + 1)) : margins;
    let to = 1;
    if (!toMidrib) to = dist2(margin[end + 1], b) < 0.006 ? 1 - Math.max(margins, 0.5 / (count + 1)) : 1 - margins;
    for (let k = 0; k < count; k++) {
      const f = count > 1 ? k / (count - 1) : toMidrib ? 1 : 0.5;
      out[i + k] = at(from + (to - from) * f).point;
    }
    if (toMidrib) out[last][0] = 0;
  }
  return { margin: out, edges };
}

/** A scalloped bite centered on the margin, in the right-half space of the bitten side. */
function biteCut(margin, pattern, { biteAt }) {
  const big = pattern >= 4;
  const y = biteAt[big ? 1 : 0];
  let halfWidth = 0;
  for (let i = 1; i < margin.length; i++) {
    const a = margin[i - 1];
    const b = margin[i];
    if ((a[1] <= y) !== (b[1] <= y)) halfWidth = Math.max(halfWidth, a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]));
  }
  const rx = halfWidth * (big ? 0.55 : 0.47);
  const ry = THREE.MathUtils.clamp(rx * (big ? 1.3 : 1.15), 0.075, 0.15);
  const scallops = big ? 4 : 3;
  const radius = angle => 1 + 0.16 * Math.abs(Math.sin(scallops * angle));
  const angleOf = p => Math.atan2((p[1] - y) / ry, (p[0] - halfWidth) / rx);
  // The bite runs clockwise around its center, so the blade stays on its left.
  const travel = (a, b) => ((angleOf(a) - angleOf(b)) % TURN + TURN) % TURN;
  return {
    travel,
    inside: p => Math.hypot((p[0] - halfWidth) / rx, (p[1] - y) / ry) < radius(angleOf(p)),
    edge(a, b) {
      const start = angleOf(a);
      const sweep = travel(a, b);
      // A cut that only grazes the margin is a straight chord.
      if (sweep > 1.8 * Math.PI) return [a, b];
      const points = [a];
      for (let k = 1; k < 32; k++) {
        const angle = start - (sweep * k) / 32;
        const r = radius(angle);
        points.push([halfWidth + rx * r * Math.cos(angle), y + ry * r * Math.sin(angle)]);
      }
      points.push(b);
      return points;
    },
  };
}

/** A jagged, slanted tear across the top of the blade. `side` is the half being cut. */
function tearCut(side, pattern, { tearAt, halfWidth }) {
  const base = tearAt + (pattern >= 4 ? 0.035 : 0);
  const height = (x) => {
    const signed = side * x;
    const jag = 2 * Math.abs(((signed / halfWidth) * 3.3 + 10.25) % 1 - 0.5) - 0.5;
    return base + (0.1 * sideOf(pattern) * signed) / halfWidth + 0.034 * jag;
  };
  return {
    // The tear runs from the margin toward the midrib.
    travel: (a, b) => (a[0] >= b[0] ? a[0] - b[0] : Infinity),
    inside: p => p[1] > height(p[0]),
    onMidrib: () => [0, height(0)],
    edge(a, b) {
      const points = [a];
      for (let k = 1; k < 32; k++) {
        const x = a[0] + ((b[0] - a[0]) * k) / 32;
        points.push([x, height(x)]);
      }
      points.push(b);
      return points;
    },
  };
}

/**
 * Cut both margins of a blade. Both are given with positive x.
 * Returns the new margins and the cut edges in signed blade space.
 */
export function cutMargins(right, left, pattern, shape) {
  const out = { right, left, edges: [] };
  if (!cutsOutline(pattern)) return out;
  const tear = pattern % 4 >= 2;
  for (const [key, side] of [['right', 1], ['left', -1]]) {
    if (!tear && side !== sideOf(pattern)) continue;
    const cut = tear ? tearCut(side, pattern, shape) : biteCut(out[key], pattern, shape);
    const { margin, edges } = applyCut(out[key], cut);
    out[key] = margin;
    for (const edge of edges) out.edges.push(edge.map(([x, y]) => [side * x, y]));
  }
  return out;
}

/** Browning next to a cut. */
export function cutDryness(point, edges) {
  let distance = Infinity;
  for (const edge of edges) {
    for (let i = 1; i < edge.length; i++) distance = Math.min(distance, distToSegment(point, edge[i - 1], edge[i]));
  }
  return 0.76 * (1 - smoothstep(distance, 0.004, 0.05));
}

/**
 * Curl or crease one blade vertex.
 * `point` has x across and y along the blade from its base, `frame` has the half width and length.
 * Returns the dryness of the vertex.
 */
export function bendWorn(point, { halfWidth, length }, variant, pattern) {
  if (pattern < 8) return 0;
  const side = sideOf(pattern);
  const t = point.y / length;
  if (pattern < 12) {
    const bothMargins = pattern >= 10;
    if (!bothMargins && point.x * side <= 0) return 0;
    const start = 0.22 * halfWidth;
    const over = Math.abs(point.x) - start;
    const along = smoothstep(t, 0.04, 0.6);
    let dry = 0;
    if (over > 0 && along > 0) {
      const span = halfWidth - start;
      const maxAngle = (bothMargins ? 1.45 : 2.1) * along * (1 + 0.12 * variant);
      const angle = Math.min(Math.PI, (over / span) * maxAngle);
      const radius = span / maxAngle;
      point.x = Math.sign(point.x) * (start + radius * Math.sin(angle));
      point.z -= radius * (1 - Math.cos(angle));
      dry = 0.82 * along * Math.min(1, over / span);
    }
    if (bothMargins) point.z -= 0.16 * length * smoothstep(t, 0.6, 1) ** 2;
    return dry;
  }
  const slant = pattern >= 14 ? 0.15 : 0.08;
  const hinge = length * (0.52 + 0.07 * variant + slant * THREE.MathUtils.clamp((side * point.x) / halfWidth, -1, 1));
  const reach = point.y - hinge;
  if (reach <= 0) return 0;
  const bend = (pattern >= 14 ? 0.82 : 0.62) + 0.14 * variant;
  // The crease has a small radius, so dense blades fold without a stair step.
  const band = 0.07 * length;
  const radius = band / bend;
  const angle = bend * Math.min(1, reach / band);
  const past = Math.max(0, reach - band);
  const lift = point.z;
  point.y = hinge + radius * Math.sin(angle) + past * Math.cos(angle) + lift * Math.sin(angle);
  point.z = lift * Math.cos(angle) - radius * (1 - Math.cos(angle)) - past * Math.sin(angle);
  return 0.46 * smoothstep(reach / length, 0, 0.24);
}
