/**
 * The editable welded bark surface and the patches that features put into it.
 *
 * A patch works in feature space: x around the trunk and y along it, in meters, on the undamaged
 * surface. It brings its own grid. The surface removes the triangles under the patch's outer loop
 * and triangulates the ring between them, so no crack or T-junction can open.
 */
import * as THREE from 'three';
import { radialAt } from './bole.js';
import { improveEdges } from './planar-mesh.js';

const { clamp } = THREE.MathUtils;

/** How a triangle gets its material and UVs. */
export const SURFACE = Object.freeze({
  /** Bark that projects the undamaged position onto the host's cylindrical UVs. */
  bark: 0,
  /** Bark with UVs given per corner, as on a stub. */
  ownBark: 1,
  /** Exposed wood with atlas UVs given per corner. */
  exposed: 2,
});

const cross2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function segmentsCross(a, b, c, d) {
  return (cross2(a, b, c) > 0) !== (cross2(a, b, d) > 0) && (cross2(c, d, a) > 0) !== (cross2(c, d, b) > 0);
}

function inPolygon(polygon, p) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
}

function distanceToPolygon(polygon, p) {
  let best = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j];
    const dx = polygon[i][0] - a[0];
    const dy = polygon[i][1] - a[1];
    const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / Math.max(1e-12, dx * dx + dy * dy), 0, 1);
    best = Math.min(best, (a[0] + dx * t - p[0]) ** 2 + (a[1] + dy * t - p[1]) ** 2);
  }
  return Math.sqrt(best);
}

function polygonArea(polygon) {
  let sum = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    sum += polygon[j][0] * polygon[i][1] - polygon[i][0] * polygon[j][1];
  }
  return sum / 2;
}

/** Catmull-Rom weights at t in [0, 1]. */
function splineWeights(t, out) {
  const t2 = t * t;
  const t3 = t2 * t;
  out[0] = 0.5 * (-t3 + 2 * t2 - t);
  out[1] = 0.5 * (3 * t3 - 5 * t2 + 2);
  out[2] = 0.5 * (-3 * t3 + 4 * t2 + t);
  out[3] = 0.5 * (t3 - t2);
}

/**
 * Feature space around one site. The undamaged surface is sampled along rays from the local axis
 * and interpolated smoothly.
 */
export class FeatureSpace {
  constructor({ site, frame, field, spacing }) {
    this.site = site;
    this.frame = frame;
    this.radius = site.radius;
    this.angle = site.angle;
    const halfX = site.halfWidth * 1.15 + spacing;
    const halfY = site.halfLength * 1.15 + spacing;
    this.nx = clamp(Math.ceil((2 * halfX) / spacing) + 1, 5, 24);
    this.ny = clamp(Math.ceil((2 * halfY) / spacing) + 1, 5, 36);
    this.x0 = -halfX;
    this.y0 = -halfY;
    this.dx = (2 * halfX) / (this.nx - 1);
    this.dy = (2 * halfY) / (this.ny - 1);
    this.weightsX = new Float64Array(4);
    this.weightsY = new Float64Array(4);
    this.dir = new THREE.Vector3();
    this.rho = new Float64Array(this.nx * this.ny);
    this._sampleSurface(field);
  }

  _sampleSurface(field) {
    const { origin, t } = this.frame;
    const p = new THREE.Vector3();
    for (let iy = 0; iy < this.ny; iy++) {
      const y = this.y0 + iy * this.dy;
      let guess = this.radius;
      for (let ix = 0; ix < this.nx; ix++) {
        radialAt(this.frame, this.angle + (this.x0 + ix * this.dx) / this.radius, this.dir);
        const distanceAt = (rho) => {
          p.copy(origin).addScaledVector(t, y).addScaledVector(this.dir, rho);
          return field(p.x, p.y, p.z);
        };
        let rho = guess;
        let found = false;
        for (let i = 0; i < 7; i++) {
          const d = distanceAt(rho);
          if (Math.abs(d) < 0.0007) { found = true; break; }
          rho = Math.max(0.01, rho - d);
        }
        if (!found) {
          let inside = 0;
          let outside = this.radius * 3;
          for (let i = 0; i < 14; i++) {
            rho = (inside + outside) / 2;
            if (distanceAt(rho) < 0) inside = rho;
            else outside = rho;
          }
        }
        guess = rho;
        this.rho[iy * this.nx + ix] = rho;
      }
    }
  }

  surfaceRadius(x, y) {
    const { nx, ny, rho, weightsX, weightsY } = this;
    const fx = clamp((x - this.x0) / this.dx, 0, nx - 1);
    const fy = clamp((y - this.y0) / this.dy, 0, ny - 1);
    const ix = Math.min(nx - 2, Math.floor(fx));
    const iy = Math.min(ny - 2, Math.floor(fy));
    splineWeights(fx - ix, weightsX);
    splineWeights(fy - iy, weightsY);
    let sum = 0;
    for (let b = 0; b < 4; b++) {
      const row = clamp(iy + b - 1, 0, ny - 1) * nx;
      for (let a = 0; a < 4; a++) sum += weightsX[a] * weightsY[b] * rho[row + clamp(ix + a - 1, 0, nx - 1)];
    }
    return sum;
  }

  /** World position at (x, y), displaced outward by `height`. */
  point(x, y, height = 0) {
    radialAt(this.frame, this.angle + x / this.radius, this.dir);
    return this.frame.origin.clone()
      .addScaledVector(this.frame.t, y)
      .addScaledVector(this.dir, this.surfaceRadius(x, y) + height);
  }

  /** Feature space of a world position, or null away from this side of the trunk. */
  toLocal(px, py, pz) {
    const { origin, t, u, v } = this.frame;
    const dx = px - origin.x;
    const dy = py - origin.y;
    const dz = pz - origin.z;
    const a = dx * u.x + dy * u.y + dz * u.z;
    const b = dx * v.x + dy * v.y + dz * v.z;
    if (a * a + b * b > 9 * this.radius * this.radius) return null;
    const turn = Math.atan2(b, a) - this.angle;
    const angle = Math.atan2(Math.sin(turn), Math.cos(turn));
    if (Math.abs(angle) > 2.6) return null;
    return [angle * this.radius, dx * t.x + dy * t.y + dz * t.z];
  }
}

/** One feature's grid before it joins the surface. Rows are loops in counter-clockwise order. */
export class FeaturePatch {
  constructor(space) {
    this.space = space;
    this.positions = [];
    this.clean = [];
    this.shades = [];
    this.tris = [];
    this.kinds = [];
    this.uvs = [];
    this.outer = [];
    this.loop = [];
  }

  /**
   * Add a vertex. `clean` is the undamaged position that bark UVs and weathering read.
   * `shade` only adds occlusion and staining.
   */
  vertex(position, clean = position, shade = 1) {
    this.positions.push(position.x, position.y, position.z);
    this.clean.push(clean.x, clean.y, clean.z);
    this.shades.push(shade);
    return this.shades.length - 1;
  }

  /** Add a row on the undamaged surface and make it the loop that joins the bark. */
  outerRow(loop) {
    this.loop = loop;
    this.outer = loop.map(([x, y]) => this.vertex(this.space.point(x, y)));
    return this.outer;
  }

  /** Copies of a row at identical positions, for a hard edge or a material border. */
  duplicate(row, shade = 1) {
    const copies = new Map();
    return row.map((id, j) => {
      if (!copies.has(id)) {
        const p = 3 * id;
        const at = values => ({ x: values[p], y: values[p + 1], z: values[p + 2] });
        copies.set(id, this.vertex(at(this.positions), at(this.clean), typeof shade === 'function' ? shade(j) : shade));
      }
      return copies.get(id);
    });
  }

  triangle(a, b, c, kind, uv = null) {
    if (a === b || b === c || a === c) return;
    this.tris.push(a, b, c);
    this.kinds.push(kind);
    this.uvs.push(uv);
  }

  _distanceSq(a, b) {
    const p = this.positions;
    return (p[3 * a] - p[3 * b]) ** 2 + (p[3 * a + 1] - p[3 * b + 1]) ** 2 + (p[3 * a + 2] - p[3 * b + 2]) ** 2;
  }

  /** How well the two halves of a quad face the same way when split from a to c. */
  _splitAgreement(a, b, c, d) {
    const p = this.positions;
    const ax = p[3 * a], ay = p[3 * a + 1], az = p[3 * a + 2];
    const bx = p[3 * b] - ax, by = p[3 * b + 1] - ay, bz = p[3 * b + 2] - az;
    const cx = p[3 * c] - ax, cy = p[3 * c + 1] - ay, cz = p[3 * c + 2] - az;
    const dx = p[3 * d] - ax, dy = p[3 * d + 1] - ay, dz = p[3 * d + 2] - az;
    return (by * cz - bz * cy) * (cy * dz - cz * dy)
      + (bz * cx - bx * cz) * (cz * dx - cx * dz)
      + (bx * cy - by * cx) * (cx * dy - cy * dx);
  }

  /**
   * Quads between two rows, outer then inner. `uv(row, j, quad)` gives a corner's UV, where row is
   * 0 for outer and j runs one past the end at the seam.
   */
  strip(outer, inner, kind, uv = null) {
    const n = outer.length;
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      const ids = [outer[j], outer[k], inner[k], inner[j]];
      let uvs = null;
      if (uv) uvs = [uv(0, j, j), uv(0, j + 1, j), uv(1, j + 1, j), uv(1, j, j)];
      const collapsed = new Set(ids).size < 4;
      let acrossFirst;
      if (collapsed) {
        acrossFirst = ids[1] !== ids[2] && ids[0] !== ids[3];
      } else {
        // A concave quad only splits cleanly along one of its diagonals.
        const [a, b, c, d] = ids;
        const first = this._splitAgreement(a, b, c, d) > 0;
        const second = this._splitAgreement(b, c, d, a) > 0;
        acrossFirst = first !== second ? first : this._distanceSq(a, c) <= this._distanceSq(b, d);
      }
      for (const [a, b, c] of acrossFirst ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 3], [1, 2, 3]]) {
        this.triangle(ids[a], ids[b], ids[c], kind, uvs && [...uvs[a], ...uvs[b], ...uvs[c]]);
      }
    }
  }

  /** Close a row with a fan around a center vertex. */
  fan(row, center, kind, uv = null) {
    const n = row.length;
    for (let j = 0; j < n; j++) {
      this.triangle(row[j], row[(j + 1) % n], center, kind, uv && [...uv(0, j, j), ...uv(0, j + 1, j), ...uv(1, j, j)]);
    }
  }
}

/** A triangle mesh that patches can be stitched into. */
export class BarkSurface {
  constructor(positions, tris) {
    this.trunkVertexCount = positions.length / 3;
    this.positions = Array.from(positions);
    this.clean = Array.from(positions);
    this.shades = new Array(this.trunkVertexCount).fill(1);
    this.tris = tris;
    this.kinds = new Array(tris.length / 3).fill(SURFACE.bark);
    this.uvs = new Array(tris.length / 3).fill(null);
    this.removed = new Array(tris.length / 3).fill(false);
    // Patch grids are fixed, while plain bark and stitching can still be cut by a later patch.
    this.fixed = new Array(tris.length / 3).fill(false);
  }

  /** Stitch a patch in. Returns false and leaves the surface unchanged when there is no clean cut. */
  insert(patch, spacing) {
    for (const margin of [0.28, 0.5, 0.12, 0.8]) {
      const hole = this._findHole(patch, margin * spacing);
      if (!hole) continue;
      const ring = this._triangulateRing(patch, hole);
      if (!ring) continue;
      this._commit(patch, hole, ring);
      return true;
    }
    return false;
  }

  _findHole({ space, loop }, margin) {
    const { positions, tris } = this;
    let halfX = 0;
    let halfY = 0;
    for (const [x, y] of loop) {
      halfX = Math.max(halfX, Math.abs(x));
      halfY = Math.max(halfY, Math.abs(y));
    }
    // Nearby triangles only: a long edge can reach in from this far outside the loop.
    const pad = margin + 0.5;
    const { origin } = space.frame;
    const reach = Math.hypot(space.radius * 2 + halfX + pad, halfY + pad);
    const local = new Map();
    for (let i = 0; i < positions.length / 3; i++) {
      const x = positions[3 * i];
      const y = positions[3 * i + 1];
      const z = positions[3 * i + 2];
      if (Math.abs(y - origin.y) > halfY + pad || Math.abs(x - origin.x) > reach || Math.abs(z - origin.z) > reach) continue;
      const p = space.toLocal(x, y, z);
      if (p && Math.abs(p[0]) <= halfX + pad && Math.abs(p[1]) <= halfY + pad) local.set(i, p);
    }

    const nearby = [];
    const cut = new Set();
    const touches = new Map();
    const touchesLoop = (id, p) => {
      if (!touches.has(id)) {
        let hit = inPolygon(loop, p);
        if (!hit && id < this.trunkVertexCount && Math.abs(p[0]) <= halfX + margin && Math.abs(p[1]) <= halfY + margin) {
          hit = distanceToPolygon(loop, p) < margin;
        }
        touches.set(id, hit);
      }
      return touches.get(id);
    };
    for (let t = 0; t < tris.length; t += 3) {
      const index = t / 3;
      if (this.removed[index]) continue;
      const a = local.get(tris[t]);
      if (!a) continue;
      const b = local.get(tris[t + 1]);
      const c = local.get(tris[t + 2]);
      if (!b || !c) continue;
      nearby.push(index);
      const minX = Math.min(a[0], b[0], c[0]);
      const maxX = Math.max(a[0], b[0], c[0]);
      const minY = Math.min(a[1], b[1], c[1]);
      const maxY = Math.max(a[1], b[1], c[1]);
      if (minX > halfX + margin || maxX < -halfX - margin || minY > halfY + margin || maxY < -halfY - margin) continue;
      // A wrap across the back of the trunk is not a triangle in feature space.
      if (maxX - minX > 3 * space.radius) continue;
      let hit = touchesLoop(tris[t], a) || touchesLoop(tris[t + 1], b) || touchesLoop(tris[t + 2], c);
      for (let i = 0; i < loop.length && !hit; i++) {
        const p = loop[i];
        const q = loop[(i + 1) % loop.length];
        if ((p[0] < minX && q[0] < minX) || (p[0] > maxX && q[0] > maxX)) continue;
        if ((p[1] < minY && q[1] < minY) || (p[1] > maxY && q[1] > maxY)) continue;
        hit = segmentsCross(a, b, p, q) || segmentsCross(b, c, p, q) || segmentsCross(c, a, p, q)
          || (cross2(a, b, p) >= 0 && cross2(b, c, p) >= 0 && cross2(c, a, p) >= 0);
      }
      if (hit) cut.add(index);
    }
    if (!cut.size) return null;

    for (let pass = 0; pass < 8; pass++) {
      for (const t of cut) if (this.fixed[t]) return null;
      const edges = new Map();
      for (const t of cut) {
        for (let e = 0; e < 3; e++) {
          const from = tris[3 * t + e];
          const to = tris[3 * t + ((e + 1) % 3)];
          const back = `${to},${from}`;
          if (edges.has(back)) edges.delete(back);
          else edges.set(`${from},${to}`, [from, to]);
        }
      }
      const next = new Map();
      const pinched = new Set();
      for (const [from, to] of edges.values()) {
        if (next.has(from)) pinched.add(from);
        next.set(from, to);
      }
      if (pinched.size) {
        const before = cut.size;
        for (const t of nearby) {
          if (pinched.has(tris[3 * t]) || pinched.has(tris[3 * t + 1]) || pinched.has(tris[3 * t + 2])) cut.add(t);
        }
        if (cut.size === before) return null;
        continue;
      }
      const loops = [];
      const seen = new Set();
      for (const start of next.keys()) {
        if (seen.has(start)) continue;
        const ids = [];
        let v = start;
        while (!seen.has(v)) {
          if (!next.has(v)) return null;
          seen.add(v);
          ids.push(v);
          v = next.get(v);
        }
        if (v !== start) return null;
        const points = ids.map(id => local.get(id));
        loops.push({ ids, points, area: polygonArea(points) });
      }
      if (!loops.length) return null;
      const outline = loops.reduce((a, b) => (b.area > a.area ? b : a));
      if (loops.length === 1) {
        if (outline.area <= polygonArea(loop) || !loop.every(p => inPolygon(outline.points, p))) return null;
        return { cut, ids: outline.ids, points: outline.points };
      }
      // Islands inside the outline are cut as well.
      const before = cut.size;
      for (const t of nearby) {
        if (cut.has(t)) continue;
        const [a, b, c] = [0, 1, 2].map(k => local.get(tris[3 * t + k]));
        if (inPolygon(outline.points, [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3])) cut.add(t);
      }
      if (cut.size === before) return null;
    }
    return null;
  }

  _triangulateRing({ loop }, hole) {
    const toVector = p => new THREE.Vector2(p[0], p[1]);
    const points = hole.points.concat(loop);
    const tris = THREE.ShapeUtils.triangulateShape(hole.points.map(toVector), [loop.map(toVector)]);
    if (tris.length !== points.length) return null;
    for (const tri of tris) {
      if (cross2(points[tri[0]], points[tri[1]], points[tri[2]]) < 0) tri.reverse();
    }
    improveEdges(points, tris);
    let area = 0;
    for (const [a, b, c] of tris) {
      const twice = cross2(points[a], points[b], points[c]);
      if (twice <= 1e-10) return null;
      area += twice / 2;
    }
    const expected = polygonArea(hole.points) - polygonArea(loop);
    return Math.abs(area - expected) < 1e-4 * polygonArea(hole.points) ? tris : null;
  }

  _commit(patch, hole, ring) {
    const base = this.shades.length;
    for (const x of patch.positions) this.positions.push(x);
    for (const x of patch.clean) this.clean.push(x);
    for (const x of patch.shades) this.shades.push(x);
    for (const t of hole.cut) this.removed[t] = true;
    const n = hole.ids.length;
    const idOf = i => (i < n ? hole.ids[i] : base + patch.outer[i - n]);
    for (const [a, b, c] of ring) this._addTriangle(idOf(a), idOf(b), idOf(c), SURFACE.bark, null, false);
    for (let t = 0; t < patch.kinds.length; t++) {
      this._addTriangle(
        base + patch.tris[3 * t], base + patch.tris[3 * t + 1], base + patch.tris[3 * t + 2],
        patch.kinds[t], patch.uvs[t], true,
      );
    }
  }

  _addTriangle(a, b, c, kind, uv, fixed) {
    this.tris.push(a, b, c);
    this.kinds.push(kind);
    this.uvs.push(uv);
    this.removed.push(false);
    this.fixed.push(fixed);
  }
}
