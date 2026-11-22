/**
 * TreeSong Implicit SDF + Dual Surface Nets Seamless Wood Mesher
 *
 * Generates the welded mesh of the trunk, fluted root buttresses and major branch forks:
 *  - Polynomial smooth-minimum (smin) blending at every fork & root buttress
 *  - Newton projection onto the analytical SDF isosurface (no voxel stair-stepping)
 *  - Scars, knotholes, burls and snags stitched in afterwards as patches on the undamaged surface
 *  - Outward CCW triangle winding & smooth normals across bark UV seams
 *  - Seam-unwrapped cylindrical bark UVs, always projected from the undamaged surface
 */
import * as THREE from 'three';
import { noise3D, fbm3D, ridged3D, worley3D } from './rng.js';
import { createBole, flareEnvelope, flareHeightOf, weldedEnd, woodResolution } from './bole.js';
import { planTrunkFeatures } from './trunk-features.js';
import { BarkSurface, FeatureSpace, SURFACE } from './bark-surface.js';
import { featureDetail } from './feature-shapes.js';
import { buildDamagePatch } from './trunk-damage.js';
import { buildSnagPatch } from './dead-snag.js';

const TURN = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);

function smin(a, b, k) {
  if (k <= 1e-6) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function smax(a, b, k) {
  return -smin(-a, -b, k);
}

const NO_FEATURES = Object.freeze({ activeWounds: 0, activeChips: 0, activeHollows: 0, burlCount: 0, snagCount: 0 });

function statKeyOf(feature) {
  if (feature.type === 'snag') return 'snagCount';
  if (feature.type === 'hole') return 'activeHollows';
  if (feature.type === 'burl') return 'burlCount';
  return feature.kind === 'chip' ? 'activeChips' : 'activeWounds';
}

/**
 * Signed distance to a tapered capsule from a (radius ra) to b (radius rb),
 * plus parametric t in [0, 1] along the segment.
 */
function sdTaperedCapsule(px, py, pz, seg) {
  const pax = px - seg.ax, pay = py - seg.ay, paz = pz - seg.az;
  const t = Math.max(0, Math.min(1, (pax * seg.abx + pay * seg.aby + paz * seg.abz) * seg.invLenSq));
  const dx = pax - seg.abx * t;
  const dy = pay - seg.aby * t;
  const dz = paz - seg.abz * t;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const rad = seg.ra + (seg.rb - seg.ra) * t;
  return { d: dist - rad, t, dist, rad, dx, dy, dz };
}

/**
 * Spatial hash grid over heavy SDF capsules so every voxel only evaluates nearby segments.
 */
class CapsuleGrid {
  constructor(cellSize) {
    this.cellSize = cellSize;
    this.inv = 1 / cellSize;
    this.cells = new Map();
  }
  _key(ix, iy, iz) {
    return ((ix + 4096) * 67108864) + ((iy + 4096) * 8192) + (iz + 4096);
  }
  insert(seg, pad) {
    const rMax = Math.max(seg.ra, seg.rb) + pad;
    const x0 = Math.floor((Math.min(seg.ax, seg.bx) - rMax) * this.inv);
    const x1 = Math.floor((Math.max(seg.ax, seg.bx) + rMax) * this.inv);
    const y0 = Math.floor((Math.min(seg.ay, seg.by) - rMax) * this.inv);
    const y1 = Math.floor((Math.max(seg.ay, seg.by) + rMax) * this.inv);
    const z0 = Math.floor((Math.min(seg.az, seg.bz) - rMax) * this.inv);
    const z1 = Math.floor((Math.max(seg.az, seg.bz) + rMax) * this.inv);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        for (let iz = z0; iz <= z1; iz++) {
          const k = this._key(ix, iy, iz);
          let arr = this.cells.get(k);
          if (!arr) { arr = []; this.cells.set(k, arr); }
          arr.push(seg);
        }
      }
    }
  }
  getAt(x, y, z) {
    const k = this._key(Math.floor(x * this.inv), Math.floor(y * this.inv), Math.floor(z * this.inv));
    return this.cells.get(k);
  }
}

/**
 * Compute per-chain Bishop frames so cylindrical UV projection along every SDF segment
 * is smooth and twist-free.
 */
function buildChainFrames(chain) {
  const secs = chain.sections;
  const frames = [];
  const t0 = secs[0].tangent.clone().normalize();
  const ref = Math.abs(t0.y) < 0.92 ? UP : new THREE.Vector3(1, 0, 0);
  let uAxis = new THREE.Vector3().crossVectors(ref, t0).normalize();
  let vAxis = new THREE.Vector3().crossVectors(t0, uAxis).normalize();
  frames.push({ t: t0, u: uAxis.clone(), v: vAxis.clone() });

  const q = new THREE.Quaternion();
  for (let i = 1; i < secs.length; i++) {
    const prevT = frames[i - 1].t;
    const curT = secs[i].tangent.clone().normalize();
    q.setFromUnitVectors(prevT, curT);
    uAxis = frames[i - 1].u.clone().applyQuaternion(q);
    uAxis.addScaledVector(curT, -uAxis.dot(curT));
    if (uAxis.lengthSq() < 1e-8) {
      const alt = Math.abs(curT.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0);
      uAxis.crossVectors(alt, curT);
    }
    uAxis.normalize();
    vAxis = new THREE.Vector3().crossVectors(curT, uAxis).normalize();
    frames.push({ t: curT, u: uAxis, v: vAxis });
  }
  return frames;
}

/**
 * Build the seamless SDF wood BufferGeometry for all heavy wood (trunk, buttress roots,
 * major primary/secondary forks) and return which chain section prefixes were covered by SDF
 * so the fine-twig tube mesher seamlessly continues only from the SDF tips outward.
 */
export function buildSeamlessSdfWood(skeleton, detail = {}) {
  const { params, chains, trunkBaseRadius } = skeleton;
  const bark = params.bark;
  const seed = params.seed;

  // Nyquist-safe SDF resolution & minimum radius:
  // Every cylinder meshed by Dual Surface Nets MUST have radius >= 1.55 * voxelSize
  // (diameter >= 3.1 voxels) so limbs NEVER alias into pinched hourglasses or sawtooth beads!
  // Thinner outer branches seamlessly continue as smooth analytical Bishop-frame tubes.
  const segScale = detail.segmentScale ?? 1.0;
  const { voxel: baseVoxelSize, minRadius: minSdfRadius } = woodResolution(trunkBaseRadius, segScale);
  // `sdfVoxelScale` refines only the extraction. Coverage and the handover to tubes follow the base
  // voxel, so a finer surface meets the tubes at the same rings.
  const voxelScale = THREE.MathUtils.clamp(detail.sdfVoxelScale ?? 1, 0.25, 1);
  const voxelSize = baseVoxelSize * voxelScale;

  // Extract all heavy capsule segments belonging to the welded SDF domain.
  const segments = [];
  const heavyChains = [];
  const sdfCoverage = new Map(); // chainId -> last section index covered by SDF

  const flareHeight = flareHeightOf(trunkBaseRadius);
  const flareAmp = params.buttressStrength ?? 0.52;
  const fluteCount = params.buttressFlutes ?? 5;
  const flutePhase = (seed % 571) * 0.11;
  const barkShading = THREE.MathUtils.clamp(bark.weathering ?? 0.75, 0, 1);
  const mossStrength = THREE.MathUtils.clamp(bark.moss ?? 0.60, 0, 1);
  const lichenStrength = THREE.MathUtils.clamp(bark.lichen ?? 0.55, 0, 1);
  const uvScale = bark.uvScale ?? { x: 1, y: 1 };

  for (const chain of chains) {
    if (chain.isWeeping || chain.isSnag) continue;
    const isHeavy = chain.isTrunk || chain.isRoot || (chain.order <= 2 && chain.baseRadius >= minSdfRadius);
    if (!isHeavy) continue;

    const secs = chain.sections;
    if (secs.length < 2) continue;

    let endIdx = 0;
    if (chain.isRoot) {
      // Stop roots in SDF while still >= 1.35 * voxelSize (tube mesher continues tapered tips cleanly underground!)
      const minRootR = Math.max(0.055, baseVoxelSize * 1.35);
      for (let i = 1; i < secs.length; i++) {
        if (secs[i].radius >= minRootR) endIdx = i;
        else break;
      }
      if (endIdx < 1) continue;
    } else if (!chain.isTrunk) {
      // Strictly enforce Nyquist radius >= minSdfRadius on BOTH endpoints of every SDF branch segment!
      endIdx = weldedEnd(secs, minSdfRadius, 0.88);
      if (endIdx < 1) continue;
    } else {
      // Trunk + welded central leader down to Nyquist-safe minSdfRadius (never pinch thin upper leader!).
      endIdx = Math.max(1, weldedEnd(secs, minSdfRadius, 0.85));
    }

    const frames = buildChainFrames(chain);
    heavyChains.push(chain);
    sdfCoverage.set(chain.id, endIdx);

    const wrapsX = Math.max(1, Math.round((TURN * chain.baseRadius / 1.55) * (uvScale.x ?? 1)));
    const tileH = Math.max(0.45, 1.55 / (uvScale.y ?? 1));
    const barkOffset = chain.isTrunk ? 0 : (((chain.id * 2654435761) >>> 0) / 0x100000000);

    for (let i = 0; i < endIdx; i++) {
      const sa = secs[i];
      const sb = secs[i + 1];
      // Embed roots & trunk base cleanly below ground plane so no gap ever shows at soil line.
      const ax = sa.pos.x, ay = (chain.isTrunk && i === 0) ? Math.min(sa.pos.y, -0.14) : sa.pos.y, az = sa.pos.z;
      const bx = sb.pos.x, by = sb.pos.y, bz = sb.pos.z;
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const lenSq = abx * abx + aby * aby + abz * abz;
      if (lenSq < 1e-7) continue;

      const ra = sa.radius * (chain.isRoot ? 1.15 : 1.0);
      const rb = sb.radius * (chain.isRoot ? 1.05 : 1.0);
      segments.push({
        chainId: chain.id,
        isTrunk: chain.isTrunk,
        isRoot: chain.isRoot,
        order: chain.order,
        ax, ay, az,
        bx, by, bz,
        abx, aby, abz,
        invLenSq: 1 / lenSq,
        ra, rb,
        da: sa.distance,
        db: sb.distance,
        fa: frames[i],
        fb: frames[i + 1],
        wrapsX,
        tileH,
        barkOffset,
        // Larger smooth-min radius at major junctions & root buttresses -> silky organic saddles!
        blendK: chain.isRoot ? Math.min(0.24, trunkBaseRadius * 0.55) : Math.max(0.055, Math.min(0.24, Math.max(ra, rb) * 0.65)),
      });
    }
  }

  if (segments.length === 0) {
    return {
      buffers: { verts: [], normals: [], uvs: [], colors: [], indices: [], exposed: [] },
      sdfCoverage,
      stats: { ...NO_FEATURES, weldedForks: 0 },
    };
  }

  // Build coarse spatial hash for O(1) per-voxel capsule lookup.
  const maxBlendPad = Math.max(0.32, trunkBaseRadius * 0.95);
  const grid = new CapsuleGrid(Math.max(0.65, baseVoxelSize * 10));
  for (const seg of segments) {
    grid.insert(seg, maxBlendPad);
  }

  /**
   * Evaluate the complete organic wood SDF at world point (x, y, z).
   * When withMeta = true, also returns the closest segment and the crotch-blend strength.
   */
  function evalSDF(x, y, z, withMeta = false) {
    const nearby = grid.getAt(x, y, z);
    if (!nearby || nearby.length === 0) return withMeta ? { d: 10.0 } : 10.0;

    let dWood = 1e9;
    let bestSeg = null;
    let bestT = 0;
    let bestRawD = 1e9;
    let secondRawD = 1e9;
    let bestChainId = -1;
    let bestIsTrunk = false;
    let bestIsRoot = false;
    // The grid lists the capsules of each chain next to each other. Within a chain they join as a
    // plain union, so no bead forms at a section joint.
    let runChain = -1;
    let runD = 1e9;
    let runK = 0;
    const blendRun = () => {
      const k = runChain === bestChainId ? runK * 0.32 : runK;
      dWood = dWood > 1e8 ? runD : smin(dWood, runD, k);
    };

    for (let i = 0; i < nearby.length; i++) {
      const seg = nearby[i];
      const res = sdTaperedCapsule(x, y, z, seg);
      let ds = res.d;

      // Sculpted fluted buttress flare on lower trunk bole.
      if (seg.isTrunk && y < flareHeight * 1.45) {
        const flareEnv = flareEnvelope(y, flareAmp, flareHeight);
        if (flareEnv > 0.005) {
          const ang = Math.atan2(res.dz, res.dx);
          const flute = 0.72 + 0.34 * Math.cos(fluteCount * ang + flutePhase) + 0.14 * Math.cos(Math.max(2, fluteCount - 2) * ang - flutePhase);
          ds -= res.rad * flareEnv * flute;
        }
      }
      // HPG 2025 Fig. 3 + Chalmers Sec. 2.2.2: Procedural Worley bark plates + ridged
      // turbulent bark furrows stretched vertically along the bole for authentic 3D relief!
      if (res.rad > 0.06 && Math.abs(ds) < 0.22) {
        // Relief fades in with the radius, so no step rings a tapering limb.
        const barkRelief = Math.min(0.028, res.rad * 0.072) * THREE.MathUtils.smoothstep(res.rad, 0.06, 0.1);
        const ridge = ridged3D(x * 3.4, y * 1.05, z * 3.4, seed ^ 0x41c64e6d, 2);
        const plate = Math.min(0.85, worley3D(x * 4.2, y * 1.15, z * 4.2, seed ^ 0x6c8e9cf5));
        // Raised plates (low Worley F1) + deep vertical fissures (low ridge)
        ds += ((plate - 0.45) * 0.55 + (0.52 - ridge) * 0.65) * barkRelief;
      }
      // Gently flatten surface roots along the soil plane.
      if (seg.isRoot && y < 0.35 && res.dy > 0) {
        ds += res.dy * 0.14;
      }

      if (seg.chainId !== runChain) {
        if (runChain >= 0) blendRun();
        runChain = seg.chainId;
        runD = 1e9;
      }
      if (ds < runD) {
        runD = ds;
        runK = seg.blendK;
      }

      if (ds < bestRawD) {
        if (seg.chainId !== bestChainId) secondRawD = bestRawD;
        bestRawD = ds;
        bestSeg = seg;
        bestT = res.t;
        bestChainId = seg.chainId;
        bestIsTrunk = seg.isTrunk;
        bestIsRoot = seg.isRoot;
      } else if (seg.chainId !== bestChainId && ds < secondRawD) {
        secondRawD = ds;
      }
    }
    blendRun();

    // Clip cleanly below ground plane so bottom caps close cleanly underground (y = -0.14).
    const dGround = -0.14 - y;
    dWood = smax(dWood, dGround, 0.03);

    if (!withMeta) return dWood;

    // Concave fork-valley / junction blend factor (peaks right where two chains smooth-merge!)
    const crotchProximity = secondRawD < 1e6
      ? THREE.MathUtils.clamp(1 - Math.abs(secondRawD - bestRawD) / Math.max(0.08, (bestSeg?.blendK ?? 0.12) * 1.45), 0, 1)
      : 0;

    return {
      d: dWood,
      seg: bestSeg,
      t: bestT,
      isTrunk: bestIsTrunk,
      isRoot: bestIsRoot,
      crotchProximity,
    };
  }

  function evalGrad(x, y, z, eps = voxelSize * 0.35) {
    const gx = evalSDF(x + eps, y, z) - evalSDF(x - eps, y, z);
    const gy = evalSDF(x, y + eps, z) - evalSDF(x, y - eps, z);
    const gz = evalSDF(x, y, z + eps) - evalSDF(x, y, z - eps);
    const len = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
    return [gx / len, gy / len, gz / len];
  }

  // =========================================================================
  // SPARSE DUAL SURFACE NETS EXTRACTION (Integer-Packed Voxel Keys)
  // =========================================================================
  const activeVoxels = new Set();
  const invV = 1 / voxelSize;
  const pack = (ix, iy, iz) => ((ix + 4096) * 67108864) + ((iy + 4096) * 8192) + (iz + 4096);

  const cornerCache = new Map();
  const getCorner = (ix, iy, iz) => {
    const k = pack(ix, iy, iz);
    let val = cornerCache.get(k);
    if (val === undefined) {
      val = evalSDF(ix * voxelSize, iy * voxelSize, iz * voxelSize, false);
      cornerCache.set(k, val);
    }
    return val;
  };

  // The extraction follows the surface from cell to cell. That costs the surface area rather than
  // the boxed volume, and the surface stays closed wherever it bulges past a segment.
  function traceSurface() {
    const open = [];
    const visit = (ix, iy, iz) => {
      const key = pack(ix, iy, iz);
      if (activeVoxels.has(key)) return;
      activeVoxels.add(key);
      open.push(ix, iy, iz);
    };
    // Seeds are the first surface crossings along both directions of each axis from inside every segment.
    const maxSteps = Math.ceil((4 * trunkBaseRadius + 2) * invV);
    for (const seg of segments) {
      const start = [seg.ax + 0.5 * seg.abx, seg.ay + 0.5 * seg.aby, seg.az + 0.5 * seg.abz].map(c => Math.round(c * invV));
      if (getCorner(...start) >= 0) continue;
      for (let axis = 0; axis < 3; axis++) {
        for (const dir of [1, -1]) {
          const at = start.slice();
          for (let step = 0; step < maxSteps; step++) {
            at[axis] += dir;
            if (getCorner(...at) < 0) continue;
            // The crossing cell has the lower end of the crossing edge as its first corner.
            if (dir > 0) at[axis] -= 1;
            visit(...at);
            break;
          }
        }
      }
    }
    while (open.length) {
      const iz = open.pop();
      const iy = open.pop();
      const ix = open.pop();
      let mask = 0;
      for (let c = 0; c < 8; c++) {
        if (getCorner(ix + (c & 1), iy + ((c >> 1) & 1), iz + (c >> 2)) < 0) mask |= 1 << c;
      }
      // The surface continues across every face whose corners differ in sign.
      const crosses = face => (mask & face) !== 0 && (mask & face) !== face;
      if (crosses(0x55)) visit(ix - 1, iy, iz);
      if (crosses(0xaa)) visit(ix + 1, iy, iz);
      if (crosses(0x33)) visit(ix, iy - 1, iz);
      if (crosses(0xcc)) visit(ix, iy + 1, iz);
      if (crosses(0x0f)) visit(ix, iy, iz - 1);
      if (crosses(0xf0)) visit(ix, iy, iz + 1);
    }
  }

  traceSurface();

  // Edge table for 8 voxel corners (bit 0=x, bit 1=y, bit 2=z)
  const CUBE_EDGES = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  const voxelToVert = new Map();
  const rawPositions = []; // [x, y, z] per Surface Nets dual vertex
  const voxelCoords = [];  // [ix, iy, iz]

  for (const key of activeVoxels) {
    const iz = (key % 8192) - 4096;
    const rem = Math.floor(key / 8192);
    const iy = (rem % 8192) - 4096;
    const ix = Math.floor(rem / 8192) - 4096;
    const vals = [
      getCorner(ix, iy, iz),
      getCorner(ix + 1, iy, iz),
      getCorner(ix, iy + 1, iz),
      getCorner(ix + 1, iy + 1, iz),
      getCorner(ix, iy, iz + 1),
      getCorner(ix + 1, iy, iz + 1),
      getCorner(ix, iy + 1, iz + 1),
      getCorner(ix + 1, iy + 1, iz + 1),
    ];
    let mask = 0;
    for (let c = 0; c < 8; c++) if (vals[c] < 0) mask |= (1 << c);
    if (mask === 0 || mask === 255) continue;

    // Average all sign-changing edge intersections -> Dual Surface Nets vertex!
    let sx = 0, sy = 0, sz = 0, hits = 0;
    for (let e = 0; e < 12; e++) {
      const a = CUBE_EDGES[e][0], b = CUBE_EDGES[e][1];
      const va = vals[a], vb = vals[b];
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      const ax = (a & 1), ay = (a >> 1) & 1, az = (a >> 2) & 1;
      const bx = (b & 1), by = (b >> 1) & 1, bz = (b >> 2) & 1;
      sx += ax + (bx - ax) * t;
      sy += ay + (by - ay) * t;
      sz += az + (bz - az) * t;
      hits++;
    }
    if (hits === 0) continue;
    const vid = rawPositions.length / 3;
    rawPositions.push(
      (ix + sx / hits) * voxelSize,
      (iy + sy / hits) * voxelSize,
      (iz + sz / hits) * voxelSize,
    );
    voxelToVert.set(key, vid);
    voxelCoords.push(ix, iy, iz);
  }

  // Emit quads across every sign-changing interior grid edge connecting 4 dual vertices.
  const quads = [];
  for (let v = 0; v < voxelCoords.length; v += 3) {
    const ix = voxelCoords[v], iy = voxelCoords[v + 1], iz = voxelCoords[v + 2];
    const v000 = voxelToVert.get(pack(ix, iy, iz));
    const c000 = getCorner(ix, iy, iz);

    // Edge along +X: (ix, iy, iz) -> (ix+1, iy, iz), shared by 4 voxels in Y,Z
    const c100 = getCorner(ix + 1, iy, iz);
    if ((c000 < 0) !== (c100 < 0)) {
      const a = v000;
      const b = voxelToVert.get(pack(ix, iy - 1, iz));
      const c = voxelToVert.get(pack(ix, iy - 1, iz - 1));
      const d = voxelToVert.get(pack(ix, iy, iz - 1));
      if (b !== undefined && c !== undefined && d !== undefined) {
        if (c000 < 0) quads.push([a, b, c, d]);
        else quads.push([a, d, c, b]);
      }
    }

    // Edge along +Y: (ix, iy, iz) -> (ix, iy+1, iz), shared by 4 voxels in X,Z
    const c010 = getCorner(ix, iy + 1, iz);
    if ((c000 < 0) !== (c010 < 0)) {
      const a = v000;
      const b = voxelToVert.get(pack(ix, iy, iz - 1));
      const c = voxelToVert.get(pack(ix - 1, iy, iz - 1));
      const d = voxelToVert.get(pack(ix - 1, iy, iz));
      if (b !== undefined && c !== undefined && d !== undefined) {
        if (c000 < 0) quads.push([a, b, c, d]);
        else quads.push([a, d, c, b]);
      }
    }

    // Edge along +Z: (ix, iy, iz) -> (ix, iy, iz+1), shared by 4 voxels in X,Y
    const c001 = getCorner(ix, iy, iz + 1);
    if ((c000 < 0) !== (c001 < 0)) {
      const a = v000;
      const b = voxelToVert.get(pack(ix - 1, iy, iz));
      const c = voxelToVert.get(pack(ix - 1, iy - 1, iz));
      const d = voxelToVert.get(pack(ix, iy - 1, iz));
      if (b !== undefined && c !== undefined && d !== undefined) {
        if (c000 < 0) quads.push([a, b, c, d]);
        else quads.push([a, d, c, b]);
      }
    }
  }

  // =========================================================================
  // TANGENTIAL SMOOTHING + EXACT NEWTON PROJECTION ONTO SDF ISOSURFACE
  // This removes voxel stair-stepping.
  // =========================================================================
  const vertCount = rawPositions.length / 3;
  const neighbors = Array.from({ length: vertCount }, () => []);
  for (let q = 0; q < quads.length; q++) {
    const [a, b, c, d] = quads[q];
    neighbors[a].push(b, d);
    neighbors[b].push(a, c);
    neighbors[c].push(b, d);
    neighbors[d].push(c, a);
  }

  let curPos = Float32Array.from(rawPositions);
  const nextPos = new Float32Array(curPos.length);
  const maxDrift = voxelSize * 0.44;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < vertCount; i++) {
      const nb = neighbors[i];
      if (!nb.length) {
        nextPos[3 * i] = curPos[3 * i];
        nextPos[3 * i + 1] = curPos[3 * i + 1];
        nextPos[3 * i + 2] = curPos[3 * i + 2];
        continue;
      }
      let ax = 0, ay = 0, az = 0;
      for (let k = 0; k < nb.length; k++) {
        const j = nb[k];
        ax += curPos[3 * j];
        ay += curPos[3 * j + 1];
        az += curPos[3 * j + 2];
      }
      const inv = 1 / nb.length;
      const px = curPos[3 * i] * 0.62 + ax * inv * 0.38;
      const py = curPos[3 * i + 1] * 0.62 + ay * inv * 0.38;
      const pz = curPos[3 * i + 2] * 0.62 + az * inv * 0.38;
      // Snap back smoothly onto SDF = 0 while clamping inside the dual voxel cell
      // so thin branches never fold or self-intersect.
      const d = evalSDF(px, py, pz, false);
      const g = evalGrad(px, py, pz, voxelSize * 0.25);
      const step = THREE.MathUtils.clamp(d, -voxelSize * 0.35, voxelSize * 0.35);
      const rx = rawPositions[3 * i], ry = rawPositions[3 * i + 1], rz = rawPositions[3 * i + 2];
      nextPos[3 * i] = THREE.MathUtils.clamp(px - g[0] * step, rx - maxDrift, rx + maxDrift);
      nextPos[3 * i + 1] = THREE.MathUtils.clamp(py - g[1] * step, ry - maxDrift, ry + maxDrift);
      nextPos[3 * i + 2] = THREE.MathUtils.clamp(pz - g[2] * step, rz - maxDrift, rz + maxDrift);
    }
    curPos.set(nextPos);
  }

  const trunkTris = [];
  const distSq = (i, j) => (curPos[3 * i] - curPos[3 * j]) ** 2 + (curPos[3 * i + 1] - curPos[3 * j + 1]) ** 2
    + (curPos[3 * i + 2] - curPos[3 * j + 2]) ** 2;
  for (const [a, b, c, d] of quads) {
    // Split each quad along its shorter diagonal for cleaner curvature flow.
    if (distSq(a, c) <= distSq(b, d)) trunkTris.push(a, b, c, a, c, d);
    else trunkTris.push(a, b, d, b, c, d);
  }

  // =========================================================================
  // TRUNK FEATURES: PATCHES STITCHED INTO THE UNDAMAGED SURFACE
  // =========================================================================
  const surface = new BarkSurface(curPos, trunkTris);
  const featureStats = { ...NO_FEATURES };
  const trunkEnd = sdfCoverage.has(0) ? chains[0].sections[sdfCoverage.get(0)].distance : 0;
  const features = planTrunkFeatures(skeleton).filter(f => f.distance + f.halfLength < trunkEnd - 0.04);
  if (features.length) {
    const bole = createBole(chains, trunkBaseRadius, params);
    const steps = featureDetail(detail);
    for (const feature of features) {
      const frame = bole.frameAt(feature.distance);
      const space = new FeatureSpace({ site: feature, frame, field: evalSDF, spacing: Math.max(voxelSize, 0.04) });
      let patch;
      if (feature.type === 'snag') {
        const base = space.point(0, 0);
        const host = evalSDF(base.x, base.y, base.z, true).seg;
        if (!host) continue;
        patch = buildSnagPatch(space, feature, steps, {
          u: host.wrapsX / (TURN * Math.max(0.03, space.surfaceRadius(0, 0))),
          v: 1 / host.tileH,
        });
      } else {
        patch = buildDamagePatch(space, feature, steps);
      }
      if (patch && surface.insert(patch, voxelSize)) featureStats[statKeyOf(feature)]++;
    }
  }

  const positions = Float32Array.from(surface.positions);
  const { clean, shades, tris, kinds, removed } = surface;
  const totalVerts = positions.length / 3;
  const ON_BARK = 1;
  const PROJECTED = 2;
  const ON_WOOD = 4;
  const vertUse = new Uint8Array(totalVerts);
  const meshNormals = new Float32Array(totalVerts * 3);
  for (let t = 0; t < kinds.length; t++) {
    if (removed[t]) continue;
    const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
    const use = kinds[t] === SURFACE.exposed ? ON_WOOD : kinds[t] === SURFACE.bark ? ON_BARK | PROJECTED : ON_BARK;
    vertUse[a] |= use; vertUse[b] |= use; vertUse[c] |= use;
    const abx = positions[3 * b] - positions[3 * a], aby = positions[3 * b + 1] - positions[3 * a + 1], abz = positions[3 * b + 2] - positions[3 * a + 2];
    const acx = positions[3 * c] - positions[3 * a], acy = positions[3 * c + 1] - positions[3 * a + 1], acz = positions[3 * c + 2] - positions[3 * a + 2];
    const bcx = acx - abx, bcy = acy - aby, bcz = acz - abz;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const twice = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (twice === 0) continue;
    for (let k = 0; k < 3; k++) {
      const v = k === 0 ? a : k === 1 ? b : c;
      let weight = 1;
      if (v >= vertCount) {
        // Patch grids mix long and short edges, so their vertices weigh faces by corner angle.
        const along = k === 0 ? abx * acx + aby * acy + abz * acz
          : k === 1 ? -(abx * bcx + aby * bcy + abz * bcz) : acx * bcx + acy * bcy + acz * bcz;
        weight = Math.atan2(twice, along) / twice;
      }
      meshNormals[3 * v] += nx * weight; meshNormals[3 * v + 1] += ny * weight; meshNormals[3 * v + 2] += nz * weight;
    }
  }

  // Evaluate smooth manifold normals, metadata & vertex weathering colors per shared vertex.
  const vertNormals = new Float32Array(totalVerts * 3);
  const vertColors = new Uint8Array(totalVerts * 3);
  const vertSegs = new Array(totalVerts);

  for (let i = 0; i < totalVerts; i++) {
    const use = vertUse[i];
    if (!use) continue;
    const onTrunk = i < vertCount;
    const px = clean[3 * i], py = clean[3 * i + 1], pz = clean[3 * i + 2];
    const mLen = Math.hypot(meshNormals[3 * i], meshNormals[3 * i + 1], meshNormals[3 * i + 2]);
    let nx = meshNormals[3 * i] / (mLen || 1);
    let ny = mLen ? meshNormals[3 * i + 1] / mLen : 1;
    let nz = meshNormals[3 * i + 2] / (mLen || 1);
    let g = [nx, ny, nz];
    if (onTrunk) {
      g = evalGrad(px, py, pz, voxelSize * 0.28);
      nx = nx * 0.80 + g[0] * 0.20;
      ny = ny * 0.80 + g[1] * 0.20;
      nz = nz * 0.80 + g[2] * 0.20;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;
    }
    vertNormals[3 * i] = nx;
    vertNormals[3 * i + 1] = ny;
    vertNormals[3 * i + 2] = nz;

    const shade = shades[i];
    if (use & ON_WOOD) {
      // Exposed wood gets its colors from the atlas and only shading from the vertices.
      vertColors.fill(Math.round(255 * THREE.MathUtils.clamp(shade, 0, 1)), 3 * i, 3 * i + 3);
      continue;
    }
    const m = use & PROJECTED ? evalSDF(px, py, pz, true) : null;
    vertSegs[i] = m?.seg;
    const crotch = m?.crotchProximity ?? 0;

    // Compute weathered bark vertex colors (moss, lichen, crotch runoff).
    let factor = 1.0;
    let warmth = 0.0;
    if (barkShading > 0) {
      // Ground moisture & soil collar darkening near base
      const groundH = Math.max(0.24, trunkBaseRadius * 2.5);
      const soil = 1 - THREE.MathUtils.smoothstep(py, -0.02, groundH);
      factor *= 1 - barkShading * 0.34 * soil;
      warmth += barkShading * 0.04 * soil;

      // Natural dark rainwater crotch staining & crevice AO right where branches weld!
      if (crotch > 0.05) {
        factor *= 1 - barkShading * 0.30 * crotch;
      }
      // Subtle world-space anti-tiling macro mottling
      const macro = fbm3D(px * 0.52, py * 0.40, pz * 0.52, seed ^ 0x9e3779b1, 2);
      const detailN = noise3D(px * 2.4, py * 1.9, pz * 2.4, seed ^ 0x517cc1b7);
      factor *= 1 + barkShading * (0.14 * macro + 0.06 * detailN);
      warmth += barkShading * (0.04 * macro);
    }

    let r = THREE.MathUtils.clamp(factor + warmth, 0.34, 1.18) * 255;
    let gr = THREE.MathUtils.clamp(factor + warmth * 0.3, 0.34, 1.16) * 255;
    let bl = THREE.MathUtils.clamp(factor - warmth * 0.85, 0.30, 1.14) * 255;

    // North-side & lower damp olive moss (strongest on upward/north-facing bark & roots)
    if (mossStrength > 0) {
      const north = THREE.MathUtils.smoothstep(-g[2], -0.15, 0.65);
      const upCatch = THREE.MathUtils.smoothstep(g[1], 0.08, 0.72);
      const lowBias = 1 - THREE.MathUtils.smoothstep(py, 0.2, params.height * 0.45);
      const mossN = fbm3D(px * 1.65, py * 1.25, pz * 1.65, seed ^ 0x3b8f21d5, 2) * 0.5 + 0.5;
      const mossAmt = THREE.MathUtils.clamp(
        mossStrength * (0.48 * north * lowBias + 0.36 * upCatch) * THREE.MathUtils.smoothstep(mossN, 0.36, 0.76),
        0, 0.65,
      );
      if (mossAmt > 0.01) {
        r = r * (1 - mossAmt) + 96 * mossAmt;
        gr = gr * (1 - mossAmt) + 128 * mossAmt;
        bl = bl * (1 - mossAmt) + 64 * mossAmt;
      }
    }

    // Chartreuse-gold & pale silver-sage lichen colonies
    if (lichenStrength > 0) {
      const upFacing = THREE.MathUtils.smoothstep(g[1], -0.15, 0.62);
      const ln = noise3D(px * 2.5, py * 2.1, pz * 2.5, seed ^ 0x6f1a2d79) * 0.5 + 0.5;
      const lichenAmt = THREE.MathUtils.clamp(
        lichenStrength * (0.35 + 0.65 * upFacing) * THREE.MathUtils.smoothstep(ln, 0.64, 0.86),
        0, 0.52,
      );
      if (lichenAmt > 0.01) {
        const gold = noise3D(px * 0.85, py * 0.85, pz * 0.85, seed ^ 0x1a9d4e7) > 0.25;
        r = r * (1 - lichenAmt) + (gold ? 186 : 168) * lichenAmt;
        gr = gr * (1 - lichenAmt) + (gold ? 196 : 184) * lichenAmt;
        bl = bl * (1 - lichenAmt) + (gold ? 96 : 162) * lichenAmt;
      }
    }

    vertColors[3 * i] = Math.max(0, Math.min(255, Math.round(r * shade)));
    vertColors[3 * i + 1] = Math.max(0, Math.min(255, Math.round(gr * shade)));
    vertColors[3 * i + 2] = Math.max(0, Math.min(255, Math.round(bl * shade)));
  }

  // =========================================================================
  // SEAM-UNWRAPPED CYLINDRICAL UV PROJECTION + OUTWARD-GUARANTEED TRIANGLES
  // =========================================================================
  function projectUV(px, py, pz, seg) {
    if (!seg) return [0, 0];
    const pax = px - seg.ax, pay = py - seg.ay, paz = pz - seg.az;
    const ta = seg.fa.t, tb = seg.fb.t;
    const dtx = tb.x - ta.x, dty = tb.y - ta.y, dtz = tb.z - ta.z;
    // The axial parameter puts the point on the plane of the interpolated tangent. Neighboring
    // segments share that plane at their joint, so UVs run through bends without a seam.
    // It stays unclamped past both ends, where clamping would smear the texture along a ring.
    let tRaw = (pax * seg.abx + pay * seg.aby + paz * seg.abz) * seg.invLenSq;
    for (let i = 0; i < 2; i++) {
      const inside = tRaw > 0 && tRaw < 1;
      const at = Math.max(0, Math.min(1, tRaw));
      const tx = ta.x + dtx * at, ty = ta.y + dty * at, tz = ta.z + dtz * at;
      const rx = pax - seg.abx * tRaw, ry = pay - seg.aby * tRaw, rz = paz - seg.abz * tRaw;
      let slope = seg.abx * tx + seg.aby * ty + seg.abz * tz;
      if (inside) slope -= rx * dtx + ry * dty + rz * dtz;
      if (Math.abs(slope) < 1e-6) break;
      tRaw += (rx * tx + ry * ty + rz * tz) / slope;
    }
    const tFrame = Math.max(0, Math.min(1, tRaw));
    const dx = pax - seg.abx * tRaw;
    const dy = pay - seg.aby * tRaw;
    const dz = paz - seg.abz * tRaw;
    // Interpolate smooth Bishop frame along segment
    const ux = seg.fa.u.x + (seg.fb.u.x - seg.fa.u.x) * tFrame;
    const uy = seg.fa.u.y + (seg.fb.u.y - seg.fa.u.y) * tFrame;
    const uz = seg.fa.u.z + (seg.fb.u.z - seg.fa.u.z) * tFrame;
    const vx = seg.fa.v.x + (seg.fb.v.x - seg.fa.v.x) * tFrame;
    const vy = seg.fa.v.y + (seg.fb.v.y - seg.fa.v.y) * tFrame;
    const vz = seg.fa.v.z + (seg.fb.v.z - seg.fa.v.z) * tFrame;
    const lu = dx * ux + dy * uy + dz * uz;
    const lv = dx * vx + dy * vy + dz * vz;
    let ang = Math.atan2(lv, lu);
    if (ang < 0) ang += TURN;
    const dist = seg.da + (seg.db - seg.da) * tRaw;
    return [(ang / TURN) * seg.wrapsX, dist / seg.tileH + seg.barkOffset];
  }

  const buffers = { verts: [], normals: [], uvs: [], colors: [], indices: [], exposed: [] };
  // A vertex is duplicated only where its UV differs, so normals stay smooth across UV seams.
  const firstSlot = new Int32Array(totalVerts).fill(-1);
  const nextSlot = [];
  const slotU = [];
  const slotV = [];

  function emitVert(vi, u, v, scale = 256) {
    const qu = Math.round(u * scale);
    const qv = Math.round(v * scale);
    for (let slot = firstSlot[vi]; slot >= 0; slot = nextSlot[slot]) {
      if (slotU[slot] === qu && slotV[slot] === qv) return slot;
    }
    const idx = nextSlot.length;
    buffers.verts.push(positions[3 * vi], positions[3 * vi + 1], positions[3 * vi + 2]);
    buffers.normals.push(vertNormals[3 * vi], vertNormals[3 * vi + 1], vertNormals[3 * vi + 2]);
    buffers.uvs.push(u, v);
    buffers.colors.push(vertColors[3 * vi], vertColors[3 * vi + 1], vertColors[3 * vi + 2]);
    nextSlot.push(firstSlot[vi]);
    slotU.push(qu);
    slotV.push(qv);
    firstSlot[vi] = idx;
    return idx;
  }

  function pickTriSeg(i0, i1, i2) {
    const s0 = vertSegs[i0], s1 = vertSegs[i1], s2 = vertSegs[i2];
    if (s1 && s2 && s1.chainId === s2.chainId) return s1;
    if (s0 && s2 && s0.chainId === s2.chainId) return s0;
    return s0 ?? s1 ?? s2;
  }

  // Each vertex projects on its own segment of the triangle's chain, so shared vertices agree.
  function segmentOn(vi, seg) {
    const own = vertSegs[vi];
    return own && seg && own.chainId === seg.chainId ? own : seg;
  }

  function emitTri(i0, i1, i2) {
    // Surface Nets quads are already 100% topologically consistent outward CCW!
    // Individual triangles are never flipped by gradient tests, which would break that consistency.
    const seg = pickTriSeg(i0, i1, i2);
    const uv0 = projectUV(clean[3 * i0], clean[3 * i0 + 1], clean[3 * i0 + 2], segmentOn(i0, seg));
    const uv1 = projectUV(clean[3 * i1], clean[3 * i1 + 1], clean[3 * i1 + 2], segmentOn(i1, seg));
    const uv2 = projectUV(clean[3 * i2], clean[3 * i2 + 1], clean[3 * i2 + 2], segmentOn(i2, seg));
    const w = seg ? seg.wrapsX : 1;
    if (uv1[0] - uv0[0] > w * 0.5) uv1[0] -= w;
    else if (uv1[0] - uv0[0] < -w * 0.5) uv1[0] += w;
    if (uv2[0] - uv0[0] > w * 0.5) uv2[0] -= w;
    else if (uv2[0] - uv0[0] < -w * 0.5) uv2[0] += w;

    buffers.indices.push(
      emitVert(i0, uv0[0], uv0[1]),
      emitVert(i1, uv1[0], uv1[1]),
      emitVert(i2, uv2[0], uv2[1]),
    );
  }

  for (let t = 0; t < kinds.length; t++) {
    if (removed[t]) continue;
    const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
    if (kinds[t] === SURFACE.bark) {
      emitTri(a, b, c);
      continue;
    }
    const exposed = kinds[t] === SURFACE.exposed;
    const [ua, va, ub, vb, uc, vc] = surface.uvs[t];
    // Atlas coordinates are fine, so their corners only merge when they really match.
    const scale = exposed ? 65536 : 4096;
    (exposed ? buffers.exposed : buffers.indices).push(
      emitVert(a, ua, va, scale), emitVert(b, ub, vb, scale), emitVert(c, uc, vc, scale),
    );
  }

  // Pulls a tube vertex toward its axis until it lies under the welded surface.
  function tuckInside(vertex, axisPoint) {
    const margin = voxelSize * 0.35;
    if (evalSDF(vertex.x, vertex.y, vertex.z) <= -margin) return;
    let outside = 1;
    let inside = 0;
    const p = new THREE.Vector3();
    for (let i = 0; i < 10; i++) {
      const t = (outside + inside) / 2;
      p.lerpVectors(axisPoint, vertex, t);
      if (evalSDF(p.x, p.y, p.z) <= -margin) inside = t;
      else outside = t;
    }
    vertex.lerpVectors(axisPoint, vertex, inside);
  }

  return {
    buffers,
    sdfCoverage,
    tuckInside,
    stats: {
      ...featureStats,
      weldedForks: Math.max(0, heavyChains.length - 1),
    },
  };
}
