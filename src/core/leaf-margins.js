/**
 * Margin curves for the high-poly leaf templates.
 *
 * A margin is the right half of a blade outline, from the blade base on the midrib to the apex.
 * Control points use the canonical leaf space of the textures: x across from the midrib, y up the blade.
 */

const SPLINE_STEPS = 14;

const lerp = (a, b, t) => a + (b - a) * t;
export const mix2 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
export const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq)) : 0;
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
}

/** Centripetal Catmull-Rom through the control points. A truthy third component marks a corner. */
export function sampleSpline(controls) {
  const points = [];
  const corners = [0];
  let start = 0;
  for (let end = 1; end < controls.length; end++) {
    if (!controls[end][2] && end < controls.length - 1) continue;
    const run = controls.slice(start, end + 1);
    for (let i = 0; i < run.length - 1; i++) {
      const p1 = run[i];
      const p2 = run[i + 1];
      const p0 = run[i - 1] ?? [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
      const p3 = run[i + 2] ?? [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];
      const d1 = Math.sqrt(dist2(p0, p1));
      const d2 = Math.sqrt(dist2(p1, p2));
      const d3 = Math.sqrt(dist2(p2, p3));
      const tangentIn = [0, 1].map(c => (p1[c] - p0[c]) / d1 - (p2[c] - p0[c]) / (d1 + d2) + (p2[c] - p1[c]) / d2);
      const tangentOut = [0, 1].map(c => (p2[c] - p1[c]) / d2 - (p3[c] - p1[c]) / (d2 + d3) + (p3[c] - p2[c]) / d3);
      for (let s = 0; s < SPLINE_STEPS; s++) {
        const t = s / SPLINE_STEPS;
        points.push([0, 1].map(c => (
          p1[c] * (2 * t * t * t - 3 * t * t + 1)
          + p2[c] * (-2 * t * t * t + 3 * t * t)
          + tangentIn[c] * d2 * (t * t * t - 2 * t * t + t)
          + tangentOut[c] * d2 * (t * t * t - t * t)
        )));
      }
    }
    corners.push(points.length);
    start = end;
  }
  const last = controls[controls.length - 1];
  points.push([last[0], last[1]]);
  return { points, corners };
}

/** Keep `count` points of a dense curve by dropping the point that changes the silhouette area least. */
export function reduceCurve({ points, corners }, count) {
  if (count < corners.length) throw new Error(`A margin with ${corners.length} corners needs more than ${count} points`);
  const fixed = new Set(corners);
  const ids = points.map((_, i) => i);
  // Long edges count slightly against a removal, so flat stretches still get a vertex now and then.
  const cost = (k) => {
    const a = points[ids[k - 1]];
    const b = points[ids[k]];
    const c = points[ids[k + 1]];
    const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    return area + 0.004 * dist2(a, c) ** 2;
  };
  while (ids.length > count) {
    let drop = -1;
    let least = Infinity;
    for (let k = 1; k < ids.length - 1; k++) {
      if (fixed.has(ids[k])) continue;
      const c = cost(k);
      if (c < least) { least = c; drop = k; }
    }
    ids.splice(drop, 1);
  }
  return ids.map(i => points[i]);
}

/** Returns a function that samples a polyline by arc-length fraction as `{ point, tangent }`. */
export function arcSampler(points) {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + dist2(points[i - 1], points[i]));
  const total = lengths[lengths.length - 1];
  return (fraction) => {
    const s = fraction * total;
    let i = 1;
    while (i < points.length - 1 && lengths[i] < s) i++;
    const a = points[i - 1];
    const b = points[i];
    const len = Math.max(1e-9, lengths[i] - lengths[i - 1]);
    return { point: mix2(a, b, Math.min(1, (s - lengths[i - 1]) / len)), tangent: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] };
  };
}

/**
 * A toothed margin along a smooth envelope.
 * `teeth.pattern` lists `[position within the tooth, outward offset]` with offsets in units of `depth`.
 */
export function serrateMargin(envelope, teeth) {
  const { count, pattern, depth, from, to, basePoints, tipPoints } = teeth;
  const at = arcSampler(sampleSpline(envelope).points);
  const out = [];
  // The base points bunch toward the petiole, where the margin turns most.
  for (let i = 0; i < basePoints; i++) out.push(at(from * (i / basePoints) ** 1.2).point);
  for (let i = 0; i < count; i++) {
    for (const [offset, height] of pattern) {
      const f = (i + offset) / count;
      const { point, tangent } = at(lerp(from, to, f));
      const size = depth * height * (0.5 + 0.5 * Math.sqrt(Math.sin(Math.PI * (0.06 + 0.88 * f))));
      out.push([point[0] + tangent[1] * size, point[1] - tangent[0] * size]);
    }
  }
  for (let i = 0; i <= tipPoints; i++) out.push(at(lerp(to, 1, i / tipPoints)).point);
  return out;
}

/** Control points of a margin with rounded finger lobes that point along their veins. */
export function lobedMargin({ base, lobes, apex }) {
  const out = [...base];
  for (const { vein, tip, radius, sinus } of lobes) {
    const len = dist2([0, vein], tip);
    const dx = tip[0] / len;
    const dy = (tip[1] - vein) / len;
    const around = (back, up) => [tip[0] - dx * back - dy * up, tip[1] - dy * back + dx * up];
    out.push(
      around(1.4 * radius, -radius),
      around(0.38 * radius, -0.82 * radius),
      tip,
      around(0.38 * radius, 0.82 * radius),
      around(1.4 * radius, radius),
      sinus,
    );
  }
  out.push(...apex);
  return out;
}
