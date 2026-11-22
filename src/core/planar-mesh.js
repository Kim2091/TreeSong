/**
 * Triangulation of a simple polygon with a fixed number of interior points.
 *
 * Every loop vertex is kept, also on straight runs, so neighboring regions share edges without
 * T-junctions. The triangle count is always `loop.length + 2 * interiorCount - 2`.
 */
import { distToSegment } from './leaf-margins.js';

const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const MIN_AREA = 1e-9;

function minAngle(a, b, c) {
  const corner = (p, q, r) => Math.atan2(Math.abs(cross(p, q, r)), (q[0] - p[0]) * (r[0] - p[0]) + (q[1] - p[1]) * (r[1] - p[1]));
  return Math.min(corner(a, b, c), corner(b, c, a), corner(c, a, b));
}

/** Clip ears best first, so straight runs never produce zero-area triangles. */
function clipEars(points) {
  const ring = points.map((_, i) => i);
  const tris = [];
  while (ring.length > 2) {
    let best = -1;
    let bestQuality = 0;
    for (let i = 0; i < ring.length; i++) {
      const ia = ring[(i + ring.length - 1) % ring.length];
      const ib = ring[i];
      const ic = ring[(i + 1) % ring.length];
      const a = points[ia];
      const b = points[ib];
      const c = points[ic];
      if (cross(a, b, c) <= MIN_AREA) continue;
      const quality = minAngle(a, b, c);
      if (quality <= bestQuality) continue;
      const blocked = ring.some(j => j !== ia && j !== ib && j !== ic
        && cross(a, b, points[j]) >= -1e-12 && cross(b, c, points[j]) >= -1e-12 && cross(c, a, points[j]) >= -1e-12);
      if (blocked) continue;
      best = i;
      bestQuality = quality;
    }
    if (best < 0) throw new Error('Leaf outline is not a simple counter-clockwise polygon');
    const n = ring.length;
    tris.push([ring[(best + n - 1) % n], ring[best], ring[(best + 1) % n]]);
    ring.splice(best, 1);
  }
  return tris;
}

/** Flip interior edges wherever that improves the smallest angle, which yields a constrained Delaunay mesh. */
export function improveEdges(points, tris) {
  for (let pass = 0; pass < 64; pass++) {
    const edges = new Map();
    tris.forEach((tri, t) => {
      for (let e = 0; e < 3; e++) edges.set(tri[e] * 65536 + tri[(e + 1) % 3], t);
    });
    const dirty = new Uint8Array(tris.length);
    let changed = false;
    for (const [key, t] of edges) {
      const b = key % 65536;
      const a = (key - b) / 65536;
      if (a > b || dirty[t]) continue;
      const u = edges.get(b * 65536 + a);
      if (u === undefined || dirty[u]) continue;
      const c = tris[t].find(v => v !== a && v !== b);
      const d = tris[u].find(v => v !== a && v !== b);
      const [A, B, C, D] = [points[a], points[b], points[c], points[d]];
      if (cross(A, D, C) <= MIN_AREA || cross(B, C, D) <= MIN_AREA) continue;
      const before = Math.min(minAngle(A, B, C), minAngle(B, A, D));
      const after = Math.min(minAngle(A, D, C), minAngle(B, C, D));
      if (after <= before + 1e-7) continue;
      tris[t] = [a, d, c];
      tris[u] = [b, c, d];
      dirty[t] = 1;
      dirty[u] = 1;
      changed = true;
    }
    if (!changed) return;
  }
}

function contains(loop, p) {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i];
    const b = loop[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
}

/** Spread points over the region, each as far as possible from the others and from the boundary. */
function placeInterior(loop, count) {
  const xs = loop.map(p => p[0]);
  const ys = loop.map(p => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let step = Math.sqrt(((x1 - x0) * (y1 - y0)) / (500 + 24 * count));
  let candidates = [];
  while (candidates.length < count * 8) {
    candidates = [];
    for (let row = 0, y = y0 + 0.5 * step; y < y1; row++, y += step) {
      for (let x = x0 + (row % 2 ? 0.25 : 0.75) * step; x < x1; x += step) {
        const p = [x, y];
        if (!contains(loop, p)) continue;
        let room = Infinity;
        for (let i = 0; i < loop.length; i++) room = Math.min(room, distToSegment(p, loop[i], loop[(i + 1) % loop.length]));
        if (room > 1e-4) candidates.push({ p, room: 1.5 * room });
      }
    }
    step *= 0.7;
  }
  const picked = [];
  while (picked.length < count) {
    let k = 0;
    for (let i = 1; i < candidates.length; i++) if (candidates[i].room > candidates[k].room) k = i;
    const { p } = candidates[k];
    picked.push(p);
    candidates.splice(k, 1);
    for (const c of candidates) c.room = Math.min(c.room, Math.hypot(c.p[0] - p[0], c.p[1] - p[1]));
  }
  return picked;
}

/** Triangulate a counter-clockwise loop. Returns all points (loop first) and the triangles. */
export function triangulateRegion(loop, interiorCount) {
  const points = loop.slice();
  const tris = clipEars(points);
  improveEdges(points, tris);
  if (!interiorCount) return { points, tris };

  for (const p of placeInterior(loop, interiorCount)) {
    let host = 0;
    let hostRoom = -Infinity;
    tris.forEach(([a, b, c], t) => {
      const [A, B, C] = [points[a], points[b], points[c]];
      const room = Math.min(cross(A, B, p), cross(B, C, p), cross(C, A, p)) / cross(A, B, C);
      if (room > hostRoom) { hostRoom = room; host = t; }
    });
    const [a, b, c] = tris[host];
    // A point on an edge moves slightly inward, so the three new triangles have area.
    const inserted = hostRoom > 1e-4 ? p : [0, 1].map(i => p[i] + ((points[a][i] + points[b][i] + points[c][i]) / 3 - p[i]) * 0.02);
    const id = points.push(inserted) - 1;
    tris[host] = [a, b, id];
    tris.push([b, c, id], [c, a, id]);
    improveEdges(points, tris);
  }

  // Interior points relax toward their neighbors while every incident triangle stays well formed.
  for (let pass = 0; pass < 3; pass++) {
    for (let v = loop.length; v < points.length; v++) {
      const incident = tris.filter(tri => tri.includes(v));
      const ring = [...new Set(incident.flat())].filter(i => i !== v);
      const center = [0, 1].map(c => ring.reduce((sum, i) => sum + points[i][c], 0) / ring.length);
      const worst = () => Math.min(...incident.map(([a, b, c]) => (
        cross(points[a], points[b], points[c]) > MIN_AREA ? minAngle(points[a], points[b], points[c]) : -1
      )));
      const old = points[v];
      const before = worst();
      points[v] = center;
      if (worst() < before) points[v] = old;
    }
    improveEdges(points, tris);
  }
  return { points, tris };
}
