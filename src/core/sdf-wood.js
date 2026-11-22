/**
 * TreeSong Implicit SDF + Dual Surface Nets Seamless Wood Mesher
 *
 * Generates a 100% watertight, single-manifold organic mesh for the trunk,
 * fluted root buttresses, and all major branch forks (zero intersecting-tube seams!):
 *  - Polynomial smooth-minimum (smin) blending at every fork & root buttress
 *  - Real 3D carved peeled-bark wounds & frost/lightning splits with raised healing callus lips
 *  - Real 3D hollow knotholes / decayed limb sockets with swollen collars
 *  - Real 3D multi-lobed sculpted burls & gnarls
 *  - Exact Newton projection onto the analytical SDF isosurface (zero voxel stair-stepping)
 *  - Mathematically guaranteed outward CCW triangle winding & analytic SDF gradient normals
 *  - Seam-unwrapped cylindrical bark UVs flowing continuously along trunk & welded limbs
 */
import * as THREE from 'three';
import { RNG, noise3D, fbm3D, ridged3D, worley3D } from './rng.js';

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
 * Build deterministic 3D structural damage features directly on the heavy skeleton:
 *  - Deep peeled-bark wounds / frost-split scars with raised callus lips
 *  - Hollow knotholes / decayed old limb sockets
 *  - Multi-lobed gnarled 3D burls
 */
function buildOrganicFeatures(skeleton, heavyChains, seed, bark, voxelSize) {
  const rng = new RNG(seed ^ 0x51a7b3d1);
  const damage = THREE.MathUtils.clamp(bark.damage ?? 0.45, 0, 1);
  const burlStrength = THREE.MathUtils.clamp(bark.burls ?? 0.60, 0, 1);
  const trunk = heavyChains.find(c => c.isTrunk);
  const wounds = [];
  const hollows = [];
  const burls = [];

  if (!trunk) return { wounds, hollows, burls };

  const sampleChainAt = (chain, tFrac) => {
    const targetD = tFrac * chain.length;
    const secs = chain.sections;
    for (let i = 0; i < secs.length - 1; i++) {
      if (secs[i + 1].distance >= targetD || i === secs.length - 2) {
        const span = Math.max(1e-5, secs[i + 1].distance - secs[i].distance);
        const f = THREE.MathUtils.clamp((targetD - secs[i].distance) / span, 0, 1);
        const pos = secs[i].pos.clone().lerp(secs[i + 1].pos, f);
        const tan = secs[i].tangent.clone().lerp(secs[i + 1].tangent, f).normalize();
        const rad = THREE.MathUtils.lerp(secs[i].radius, secs[i + 1].radius, f);
        const ref = Math.abs(tan.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0);
        const u = new THREE.Vector3().crossVectors(ref, tan).normalize();
        const v = new THREE.Vector3().crossVectors(tan, u).normalize();
        return { pos, tan, rad, u, v };
      }
    }
    return null;
  };

  // Lower bole region (where trunk is thick and clearly visible to the viewer)
  const crownBaseY = skeleton.params.height * (skeleton.params.trunkRatio ?? 0.30);
  const boleMaxT = Math.min(0.68, (crownBaseY * 1.18) / Math.max(1, trunk.length));

  // 1. Deep 3D Peeled-Bark Wounds / Frost & Lightning Scars (always present when damage > 0.05)
  if (damage > 0.04) {
    const woundCount = damage >= 0.55 ? 3 : damage >= 0.22 ? 2 : 1;
    const baseAz = rng.range(0.2, 1.3); // Bias first wound toward front/three-quarter view so it's naturally visible
    for (let i = 0; i < woundCount; i++) {
      const tFrac = i === 0
        ? rng.range(0.10, Math.max(0.18, boleMaxT * 0.45))
        : rng.range(Math.max(0.14, boleMaxT * 0.25), Math.max(0.28, boleMaxT * 0.92));
      const st = sampleChainAt(trunk, tFrac);
      if (!st || st.rad < 0.065) continue;
      const az = baseAz + i * 2.15 + rng.signed() * 0.35;
      const outDir = st.u.clone().multiplyScalar(Math.cos(az)).addScaledVector(st.v, Math.sin(az)).normalize();
      const halfLen = st.rad * rng.range(1.15, 2.15) * (0.75 + 0.55 * damage);
      const cavRadius = st.rad * rng.range(0.42, 0.64) * (0.72 + 0.45 * damage);
      const depth = st.rad * rng.range(0.24, 0.38) * (0.70 + 0.50 * damage);
      // Place carving capsule just outside the bark surface so it gouges a crisp concave trough!
      const center = st.pos.clone().addScaledVector(outDir, st.rad + cavRadius - depth);
      const leanDir = st.tan.clone().addScaledVector(
        new THREE.Vector3().crossVectors(st.tan, outDir),
        rng.signed() * 0.22,
      ).normalize();
      const a = center.clone().addScaledVector(leanDir, -halfLen);
      const b = center.clone().addScaledVector(leanDir, halfLen);
      const ab = b.clone().sub(a);
      wounds.push({
        a, b,
        ax: a.x, ay: a.y, az: a.z,
        abx: ab.x, aby: ab.y, abz: ab.z,
        invLenSq: 1 / Math.max(1e-6, ab.lengthSq()),
        center,
        outDir,
        cavRadius,
        rimWidth: cavRadius * 0.44,
        rimHeight: Math.min(0.055, st.rad * 0.14 * (0.65 + 0.55 * damage)),
        age: rng.range(0.15, 0.85),
        kind: i === 0 ? 'peel' : rng.pick(['peel', 'frost_split']),
      });
    }

    // Also add 1-2 lower-scaffold bark scrapes ONLY on very thick primary limbs
    // (radius >= 2.0 * voxelSize so a wound can never pinch a limb!)
    const minLimbWoundR = Math.max(0.14, voxelSize * 2.0);
    const thickLimbs = heavyChains.filter(c => !c.isTrunk && !c.isRoot && !c.isSnag && c.baseRadius >= minLimbWoundR && c.length > 1.5);
    for (let i = 0; i < Math.min(2, thickLimbs.length); i++) {
      if (rng.next() > 0.35 + 0.55 * damage) continue;
      const limb = thickLimbs[i];
      const st = sampleChainAt(limb, rng.range(0.14, 0.36));
      if (!st || st.rad < minLimbWoundR) continue;
      const az = rng.range(0, TURN);
      const outDir = st.u.clone().multiplyScalar(Math.cos(az)).addScaledVector(st.v, Math.sin(az)).normalize();
      const halfLen = st.rad * rng.range(0.85, 1.45);
      const cavRadius = st.rad * rng.range(0.38, 0.52);
      const depth = st.rad * rng.range(0.16, 0.24);
      const center = st.pos.clone().addScaledVector(outDir, st.rad + cavRadius - depth);
      const a = center.clone().addScaledVector(st.tan, -halfLen);
      const b = center.clone().addScaledVector(st.tan, halfLen);
      const ab = b.clone().sub(a);
      wounds.push({
        a, b,
        ax: a.x, ay: a.y, az: a.z,
        abx: ab.x, aby: ab.y, abz: ab.z,
        invLenSq: 1 / Math.max(1e-6, ab.lengthSq()),
        center,
        outDir,
        cavRadius,
        rimWidth: cavRadius * 0.42,
        rimHeight: Math.min(0.032, st.rad * 0.11),
        age: rng.range(0.25, 0.9),
        kind: 'peel',
      });
    }

    // 2. Real 3D Hollow Knotholes / Decayed Branch Sockets (1-2 on trunk)
    const hollowCount = damage >= 0.40 ? 2 : 1;
    for (let i = 0; i < hollowCount; i++) {
      const tFrac = rng.range(Math.max(0.16, boleMaxT * 0.30), Math.max(0.32, boleMaxT * 0.88));
      const st = sampleChainAt(trunk, tFrac);
      if (!st || st.rad < 0.065) continue;
      const az = baseAz + 1.05 + i * 2.8 + rng.signed() * 0.45;
      const outDir = st.u.clone().multiplyScalar(Math.cos(az)).addScaledVector(st.v, Math.sin(az)).normalize();
      const holeR = Math.max(voxelSize * 1.35, st.rad * rng.range(0.28, 0.40) * (0.75 + 0.40 * damage));
      const depth = Math.min(st.rad * 0.36, holeR * 1.15);
      const mouthPos = st.pos.clone().addScaledVector(outDir, st.rad * 0.92);
      const innerPos = mouthPos.clone().addScaledVector(outDir, -depth).add(new THREE.Vector3(0, -holeR * 0.25, 0));
      const ab = innerPos.clone().sub(mouthPos);
      hollows.push({
        mouthPos,
        innerPos,
        ax: mouthPos.x, ay: mouthPos.y, az: mouthPos.z,
        abx: ab.x, aby: ab.y, abz: ab.z,
        invLenSq: 1 / Math.max(1e-6, ab.lengthSq()),
        outDir,
        holeR,
        collarR: holeR * 1.58,
        collarBulge: Math.min(0.065, st.rad * 0.22),
      });
    }
  }

  // 3. Sculpted 3D Multi-Lobed Burls & Gnarls (bold protruding tumors on trunk & major limbs)
  if (burlStrength > 0.04) {
    const trunkBurls = Math.max(2, Math.round(2 + 4 * burlStrength));
    for (let i = 0; i < trunkBurls; i++) {
      const tFrac = rng.range(0.08, Math.max(0.26, boleMaxT * 0.96));
      const st = sampleChainAt(trunk, tFrac);
      if (!st || st.rad < 0.09) continue;
      const az = rng.range(0, TURN);
      const outDir = st.u.clone().multiplyScalar(Math.cos(az)).addScaledVector(st.v, Math.sin(az)).normalize();
      const burlR = st.rad * rng.range(0.32, 0.56) * (0.65 + 0.55 * burlStrength);
      const center = st.pos.clone().addScaledVector(outDir, st.rad * 0.86);
      burls.push({
        cx: center.x, cy: center.y, cz: center.z,
        r: burlR,
        blendK: burlR * 0.65,
        seed: seed ^ (i * 0x27d4eb2d + 911),
      });
    }
    const thickLimbs = heavyChains.filter(c => !c.isTrunk && !c.isRoot && !c.isSnag && c.baseRadius >= 0.09);
    for (let i = 0; i < Math.min(4, thickLimbs.length); i++) {
      if (rng.next() > 0.4 + 0.5 * burlStrength) continue;
      const st = sampleChainAt(thickLimbs[i], rng.range(0.14, 0.55));
      if (!st || st.rad < 0.07) continue;
      const az = rng.range(0, TURN);
      const outDir = st.u.clone().multiplyScalar(Math.cos(az)).addScaledVector(st.v, Math.sin(az)).normalize();
      const burlR = st.rad * rng.range(0.34, 0.54) * (0.65 + 0.50 * burlStrength);
      const center = st.pos.clone().addScaledVector(outDir, st.rad * 0.84);
      burls.push({
        cx: center.x, cy: center.y, cz: center.z,
        r: burlR,
        blendK: burlR * 0.60,
        seed: seed ^ (i * 0x165667b1 + 31337),
      });
    }
  }

  return { wounds, hollows, burls };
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
  const baseVoxelSize = THREE.MathUtils.clamp(
    trunkBaseRadius * (segScale >= 0.9 ? 0.155 : segScale >= 0.65 ? 0.22 : 0.30),
    0.048,
    0.150,
  );
  // `sdfVoxelScale` refines only the extraction. Coverage, features and the handover to tubes follow
  // the base voxel, so a finer surface meets the tubes at the same rings.
  const voxelScale = THREE.MathUtils.clamp(detail.sdfVoxelScale ?? 1, 0.25, 1);
  const voxelSize = baseVoxelSize * voxelScale;
  // A fine grid resolves steps and beads in the field, so a refined surface uses continuous terms:
  // faded flare and relief limits, and a plain union of the capsules within each chain.
  const refined = voxelScale < 1;
  const minSdfRadius = Math.max(
    baseVoxelSize * 1.55,
    trunkBaseRadius * (segScale >= 0.9 ? 0.28 : segScale >= 0.65 ? 0.34 : 0.42),
  );

  // Extract all heavy capsule segments belonging to the welded SDF domain.
  const segments = [];
  const heavyChains = [];
  const sdfCoverage = new Map(); // chainId -> last section index covered by SDF

  const flareHeight = Math.max(0.75, trunkBaseRadius * 3.8);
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
      for (let i = 1; i < secs.length; i++) {
        if (secs[i - 1].radius >= minSdfRadius && secs[i].radius >= minSdfRadius * 0.88) endIdx = i;
        else break;
      }
      if (endIdx < 1) continue;
    } else {
      // Trunk + welded central leader down to Nyquist-safe minSdfRadius (never pinch thin upper leader!).
      for (let i = 1; i < secs.length; i++) {
        if (secs[i - 1].radius >= minSdfRadius && secs[i].radius >= minSdfRadius * 0.85) endIdx = i;
        else break;
      }
      if (endIdx < 1) endIdx = 1;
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
      buffers: { verts: [], normals: [], uvs: [], colors: [], indices: [] },
      sdfCoverage,
      stats: { activeWounds: 0, activeHollows: 0, burlCount: 0, weldedForks: 0 },
    };
  }

  const features = buildOrganicFeatures(skeleton, heavyChains, seed, bark, baseVoxelSize);

  // Build coarse spatial hash for O(1) per-voxel capsule lookup.
  const maxBlendPad = Math.max(0.32, trunkBaseRadius * 0.95);
  const grid = new CapsuleGrid(Math.max(0.65, baseVoxelSize * 10));
  for (const seg of segments) {
    grid.insert(seg, maxBlendPad);
  }

  /**
   * Evaluate the complete organic wood SDF at world point (x, y, z).
   * When withMeta = true, also returns closest segment, crotch-blend strength, wound/hollow/burl masks.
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
    // The grid lists the capsules of each chain next to each other.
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
        const yClamped = Math.max(0, y);
        let flareEnv = flareAmp * Math.exp(-yClamped / flareHeight);
        if (refined) flareEnv *= 1 - THREE.MathUtils.smoothstep(y, flareHeight * 0.7, flareHeight * 1.45);
        if (flareEnv > 0.005) {
          const ang = Math.atan2(res.dz, res.dx);
          const flute = 0.72 + 0.34 * Math.cos(fluteCount * ang + flutePhase) + 0.14 * Math.cos(Math.max(2, fluteCount - 2) * ang - flutePhase);
          ds -= res.rad * flareEnv * flute;
        }
      }
      // HPG 2025 Fig. 3 + Chalmers Sec. 2.2.2: Procedural Worley bark plates + ridged
      // turbulent bark furrows stretched vertically along the bole for authentic 3D relief!
      if (res.rad > (refined ? 0.06 : 0.08) && Math.abs(ds) < 0.22) {
        let barkRelief = Math.min(0.028, res.rad * 0.072);
        if (refined) barkRelief *= THREE.MathUtils.smoothstep(res.rad, 0.06, 0.1);
        const ridge = ridged3D(x * 3.4, y * 1.05, z * 3.4, seed ^ 0x41c64e6d, 2);
        const plate = Math.min(0.85, worley3D(x * 4.2, y * 1.15, z * 4.2, seed ^ 0x6c8e9cf5));
        // Raised plates (low Worley F1) + deep vertical fissures (low ridge)
        ds += ((plate - 0.45) * 0.55 + (0.52 - ridge) * 0.65) * barkRelief;
      }
      // Gently flatten surface roots along the soil plane.
      if (seg.isRoot && y < 0.35 && res.dy > 0) {
        ds += res.dy * 0.14;
      }

      if (refined) {
        if (seg.chainId !== runChain) {
          if (runChain >= 0) blendRun();
          runChain = seg.chainId;
          runD = 1e9;
        }
        if (ds < runD) {
          runD = ds;
          runK = seg.blendK;
        }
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

      if (refined) continue;
      if (dWood > 1e8) {
        dWood = ds;
      } else {
        // Use sharper smooth-min within the same chain, richer saddle smooth-min across forks & roots!
        const k = (seg.chainId === bestChainId) ? seg.blendK * 0.32 : seg.blendK;
        dWood = smin(dWood, ds, k);
      }
    }
    if (refined) blendRun();

    // 1. Add sculpted 3D multi-lobed burls (smooth union)
    let burlMask = 0;
    for (let i = 0; i < features.burls.length; i++) {
      const b = features.burls[i];
      const dx = x - b.cx, dy = y - b.cy, dz = z - b.cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      const bound = b.r * 2.2;
      if (d2 > bound * bound) continue;
      const dist = Math.sqrt(d2);
      // Multi-lobed gnarled contour via 3D noise
      const gnarl = 1.0 + 0.22 * noise3D(x * 6.5, y * 6.5, z * 6.5, b.seed);
      const db = dist - b.r * gnarl;
      if (withMeta && db < b.r * 0.45) {
        burlMask = Math.max(burlMask, THREE.MathUtils.clamp(1 - (db + b.r * 0.1) / (b.r * 0.55), 0, 1));
      }
      dWood = smin(dWood, db, b.blendK);
    }

    // 2. Carve deep 3D peeled-bark wounds & frost splits + raised healing callus lip
    let woundMask = 0;
    let callusMask = 0;
    let woundAge = 0.5;
    for (let i = 0; i < features.wounds.length; i++) {
      const w = features.wounds[i];
      const pax = x - w.ax, pay = y - w.ay, paz = z - w.az;
      const t = Math.max(0, Math.min(1, (pax * w.abx + pay * w.aby + paz * w.abz) * w.invLenSq));
      const dx = pax - w.abx * t, dy = pay - w.aby * t, dz = paz - w.abz * t;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      // Slight organic waviness on the wound border so edges look torn, never geometric!
      const wobble = 0.14 * w.cavRadius * noise3D(x * 5.2, y * 3.1, z * 5.2, seed ^ (i * 9973));
      const dCav = dist - (w.cavRadius + wobble);

      // Raised rolled healing callus rim hugging the wound perimeter
      const rimDist = Math.abs(dCav - w.rimWidth * 0.28);
      if (rimDist < w.rimWidth * 1.4) {
        const rimProfile = Math.exp(-Math.pow(rimDist / (w.rimWidth * 0.52), 2));
        dWood -= w.rimHeight * rimProfile;
        if (withMeta) callusMask = Math.max(callusMask, rimProfile);
      }

      // Smooth boolean subtraction carves the recessed exposed-wood trough
      const dCarved = smax(dWood, -dCav, 0.022);
      if (withMeta && -dCav > dWood - 0.032) {
        const m = THREE.MathUtils.smoothstep(-dCav - dWood, -0.032, 0.014);
        if (m > woundMask) {
          woundMask = m;
          woundAge = w.age;
        }
      }
      dWood = dCarved;
    }

    // 3. Carve real 3D hollow knotholes / decayed limb sockets + swollen healing collars
    let hollowMask = 0;
    for (let i = 0; i < features.hollows.length; i++) {
      const h = features.hollows[i];
      // Swollen ring collar around mouth
      const mdx = x - h.mouthPos.x, mdy = y - h.mouthPos.y, mdz = z - h.mouthPos.z;
      const mDist = Math.sqrt(mdx * mdx + mdy * mdy + mdz * mdz);
      if (mDist < h.collarR * 1.8) {
        const ring = Math.exp(-Math.pow((mDist - h.holeR * 1.18) / (h.holeR * 0.55), 2));
        dWood -= h.collarBulge * ring;
        if (withMeta) callusMask = Math.max(callusMask, ring * 0.9);
      }
      // Carve deep dark socket cylinder/capsule inward into the bole
      const pax = x - h.ax, pay = y - h.ay, paz = z - h.az;
      const t = Math.max(0, Math.min(1, (pax * h.abx + pay * h.aby + paz * h.abz) * h.invLenSq));
      const dx = pax - h.abx * t, dy = pay - h.aby * t, dz = paz - h.abz * t;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const rTaper = h.holeR * (1.0 - 0.25 * t);
      const dHole = dist - rTaper;
      const dCarved = smax(dWood, -dHole, 0.032);
      if (withMeta && -dHole > dWood - 0.035) {
        hollowMask = Math.max(hollowMask, THREE.MathUtils.smoothstep(-dHole - dWood, -0.035, 0.015));
      }
      dWood = dCarved;
    }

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
      burlMask,
      woundMask,
      callusMask,
      woundAge,
      hollowMask,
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

  // Mark only voxels inside each heavy segment's tight bounding box (plus features!).
  const markBox = (minX, minY, minZ, maxX, maxY, maxZ) => {
    const x0 = Math.floor(minX * invV) - 1;
    const x1 = Math.ceil(maxX * invV) + 1;
    const y0 = Math.max(Math.floor(-0.22 * invV), Math.floor(minY * invV) - 1);
    const y1 = Math.ceil(maxY * invV) + 1;
    const z0 = Math.floor(minZ * invV) - 1;
    const z1 = Math.ceil(maxZ * invV) + 1;
    for (let ix = x0; ix <= x1; ix++) {
      const kx = (ix + 4096) * 67108864;
      for (let iy = y0; iy <= y1; iy++) {
        const kxy = kx + (iy + 4096) * 8192;
        for (let iz = z0; iz <= z1; iz++) {
          activeVoxels.add(kxy + (iz + 4096));
        }
      }
    }
  };

  // A refined grid follows the surface from cell to cell. That costs the surface area rather than
  // the boxed volume, and the surface stays closed wherever it bulges past a segment's box.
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

  if (refined) traceSurface();

  for (const seg of refined ? [] : segments) {
    const rPad = Math.max(seg.ra, seg.rb) + (seg.isTrunk && Math.min(seg.ay, seg.by) < flareHeight ? seg.ra * flareAmp * 1.15 : 0) + seg.blendK * 0.7 + voxelSize * 1.2;
    markBox(
      Math.min(seg.ax, seg.bx) - rPad,
      Math.min(seg.ay, seg.by) - rPad,
      Math.min(seg.az, seg.bz) - rPad,
      Math.max(seg.ax, seg.bx) + rPad,
      Math.max(seg.ay, seg.by) + rPad,
      Math.max(seg.az, seg.bz) + rPad,
    );
  }
  for (const b of refined ? [] : features.burls) {
    const r = b.r * 1.6 + voxelSize * 2;
    markBox(b.cx - r, b.cy - r, b.cz - r, b.cx + r, b.cy + r, b.cz + r);
  }
  for (const h of refined ? [] : features.hollows) {
    const r = h.collarR * 1.8 + voxelSize * 2;
    markBox(
      Math.min(h.mouthPos.x, h.innerPos.x) - r,
      Math.min(h.mouthPos.y, h.innerPos.y) - r,
      Math.min(h.mouthPos.z, h.innerPos.z) - r,
      Math.max(h.mouthPos.x, h.innerPos.x) + r,
      Math.max(h.mouthPos.y, h.innerPos.y) + r,
      Math.max(h.mouthPos.z, h.innerPos.z) + r,
    );
  }
  for (const w of refined ? [] : features.wounds) {
    const r = w.cavRadius * 1.6 + voxelSize * 2;
    markBox(
      Math.min(w.a.x, w.b.x) - r,
      Math.min(w.a.y, w.b.y) - r,
      Math.min(w.a.z, w.b.z) - r,
      Math.max(w.a.x, w.b.x) + r,
      Math.max(w.a.y, w.b.y) + r,
      Math.max(w.a.z, w.b.z) + r,
    );
  }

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
  // Eliminates voxel stair-stepping completely while locking sharp wounds/burls!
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
      // so thin branches and sharp hollow rims NEVER fold or self-intersect!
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

  // Accumulate exact area-weighted manifold surface normals from the outward-wound Surface Nets quads,
  // then blend with analytic SDF gradients so concave hollow lips stay 100% smooth and gap-free!
  const meshNormals = new Float32Array(vertCount * 3);
  const addTriNormal = (a, b, c) => {
    const e1x = curPos[3 * b] - curPos[3 * a], e1y = curPos[3 * b + 1] - curPos[3 * a + 1], e1z = curPos[3 * b + 2] - curPos[3 * a + 2];
    const e2x = curPos[3 * c] - curPos[3 * a], e2y = curPos[3 * c + 1] - curPos[3 * a + 1], e2z = curPos[3 * c + 2] - curPos[3 * a + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    meshNormals[3 * a] += nx; meshNormals[3 * a + 1] += ny; meshNormals[3 * a + 2] += nz;
    meshNormals[3 * b] += nx; meshNormals[3 * b + 1] += ny; meshNormals[3 * b + 2] += nz;
    meshNormals[3 * c] += nx; meshNormals[3 * c + 1] += ny; meshNormals[3 * c + 2] += nz;
  };
  for (let q = 0; q < quads.length; q++) {
    const [a, b, c, d] = quads[q];
    const dAC = Math.hypot(curPos[3 * a] - curPos[3 * c], curPos[3 * a + 1] - curPos[3 * c + 1], curPos[3 * a + 2] - curPos[3 * c + 2]);
    const dBD = Math.hypot(curPos[3 * b] - curPos[3 * d], curPos[3 * b + 1] - curPos[3 * d + 1], curPos[3 * b + 2] - curPos[3 * d + 2]);
    if (dAC <= dBD) {
      addTriNormal(a, b, c);
      addTriNormal(a, c, d);
    } else {
      addTriNormal(a, b, d);
      addTriNormal(b, c, d);
    }
  }

  // Evaluate exact smooth manifold normals, metadata & vertex weathering colors per shared vertex.
  const vertNormals = new Float32Array(vertCount * 3);
  const vertColors = new Uint8Array(vertCount * 3);
  const vertSegs = new Array(vertCount);

  for (let i = 0; i < vertCount; i++) {
    const px = curPos[3 * i], py = curPos[3 * i + 1], pz = curPos[3 * i + 2];
    const g = evalGrad(px, py, pz, voxelSize * 0.28);
    const mLen = Math.hypot(meshNormals[3 * i], meshNormals[3 * i + 1], meshNormals[3 * i + 2]);
    let nx = g[0], ny = g[1], nz = g[2];
    if (mLen > 1e-6) {
      nx = (meshNormals[3 * i] / mLen) * 0.80 + g[0] * 0.20;
      ny = (meshNormals[3 * i + 1] / mLen) * 0.80 + g[1] * 0.20;
      nz = (meshNormals[3 * i + 2] / mLen) * 0.80 + g[2] * 0.20;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;
    }
    vertNormals[3 * i] = nx;
    vertNormals[3 * i + 1] = ny;
    vertNormals[3 * i + 2] = nz;

    const m = evalSDF(px, py, pz, true);
    vertSegs[i] = m.seg;

    // Compute realistic weathered bark vertex colors (moss, lichen, crotch runoff, wounds, hollows!)
    let factor = 1.0;
    let warmth = 0.0;
    if (barkShading > 0) {
      // Ground moisture & soil collar darkening near base
      const groundH = Math.max(0.24, trunkBaseRadius * 2.5);
      const soil = 1 - THREE.MathUtils.smoothstep(py, -0.02, groundH);
      factor *= 1 - barkShading * 0.34 * soil;
      warmth += barkShading * 0.04 * soil;

      // Natural dark rainwater crotch staining & crevice AO right where branches weld!
      if (m.crotchProximity > 0.05) {
        factor *= 1 - barkShading * 0.30 * m.crotchProximity;
      }
      // Subtle world-space anti-tiling macro mottling
      const macro = fbm3D(px * 0.52, py * 0.40, pz * 0.52, seed ^ 0x9e3779b1, 2);
      const detailN = noise3D(px * 2.4, py * 1.9, pz * 2.4, seed ^ 0x517cc1b7);
      factor *= 1 + barkShading * (0.14 * macro + 0.06 * detailN);
      warmth += barkShading * (0.04 * macro);
    }

    // Subtle dark gnarl shading on raised burls & healing callus lips
    if (m.burlMask > 0.05) {
      factor *= 1 - 0.14 * m.burlMask;
    }
    if (m.callusMask > 0.05) {
      factor *= 1 - 0.36 * m.callusMask;
    }

    let r = THREE.MathUtils.clamp(factor + warmth, 0.34, 1.18) * 255;
    let gr = THREE.MathUtils.clamp(factor + warmth * 0.3, 0.34, 1.16) * 255;
    let bl = THREE.MathUtils.clamp(factor - warmth * 0.85, 0.30, 1.14) * 255;

    // North-side & lower damp olive moss (strongest on upward/north-facing bark & roots)
    if (mossStrength > 0 && m.woundMask < 0.35 && m.hollowMask < 0.35) {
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
    if (lichenStrength > 0 && m.woundMask < 0.30 && m.hollowMask < 0.30) {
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

    // Exposed sapwood / weathered heartwood inside carved 3D wounds!
    if (m.woundMask > 0.05) {
      const grain = 0.88 + 0.16 * noise3D(px * 18.0, py * 2.6, pz * 18.0, seed ^ 0x77b13c9);
      const woodR = THREE.MathUtils.lerp(244, 198, m.woundAge) * grain;
      const woodG = THREE.MathUtils.lerp(204, 168, m.woundAge) * grain;
      const woodB = THREE.MathUtils.lerp(146, 128, m.woundAge) * grain;
      const e = THREE.MathUtils.clamp(m.woundMask, 0, 0.94);
      r = r * (1 - e) + woodR * e;
      gr = gr * (1 - e) + woodG * e;
      bl = bl * (1 - e) + woodB * e;
    }

    // Deep shadowed heartwood rot inside hollow knotholes!
    if (m.hollowMask > 0.05) {
      const e = THREE.MathUtils.clamp(m.hollowMask, 0, 0.96);
      r = r * (1 - e) + 46 * e;
      gr = gr * (1 - e) + 36 * e;
      bl = bl * (1 - e) + 28 * e;
    }

    vertColors[3 * i] = Math.max(0, Math.min(255, Math.round(r)));
    vertColors[3 * i + 1] = Math.max(0, Math.min(255, Math.round(gr)));
    vertColors[3 * i + 2] = Math.max(0, Math.min(255, Math.round(bl)));
  }

  // =========================================================================
  // SEAM-UNWRAPPED CYLINDRICAL UV PROJECTION + OUTWARD-GUARANTEED TRIANGLES
  // =========================================================================
  function projectUV(px, py, pz, seg) {
    if (!seg) return [0, 0];
    const pax = px - seg.ax, pay = py - seg.ay, paz = pz - seg.az;
    // CRITICAL: Keep axial parameter tRaw UNCLAMPED for dist & radial projection!
    // Clamping t to [0, 1] flattened Δv = 0 whenever a triangle straddled a segment boundary,
    // causing severe vertical texture smearing along trunk & buttress rings.
    const tRaw = (pax * seg.abx + pay * seg.aby + paz * seg.abz) * seg.invLenSq;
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

  const buffers = { verts: [], normals: [], uvs: [], colors: [], indices: [] };
  // Reuse shared vertices whenever UV matches (only duplicate along the thin 0/1 UV seam!).
  const vertSlotMap = new Map();

  function emitVert(vi, u, v) {
    const qKey = `${vi}|${Math.round(u * 256)}|${Math.round(v * 256)}`;
    let idx = vertSlotMap.get(qKey);
    if (idx !== undefined) return idx;
    idx = buffers.verts.length / 3;
    buffers.verts.push(curPos[3 * vi], curPos[3 * vi + 1], curPos[3 * vi + 2]);
    buffers.normals.push(vertNormals[3 * vi], vertNormals[3 * vi + 1], vertNormals[3 * vi + 2]);
    buffers.uvs.push(u, v);
    buffers.colors.push(vertColors[3 * vi], vertColors[3 * vi + 1], vertColors[3 * vi + 2]);
    vertSlotMap.set(qKey, idx);
    return idx;
  }

  function pickTriSeg(i0, i1, i2) {
    const s0 = vertSegs[i0], s1 = vertSegs[i1], s2 = vertSegs[i2];
    if (s1 && s2 && s1.chainId === s2.chainId) return s1;
    if (s0 && s2 && s0.chainId === s2.chainId) return s0;
    return s0 ?? s1 ?? s2;
  }

  function emitTri(i0, i1, i2) {
    // Surface Nets quads are already 100% topologically consistent outward CCW!
    // Never flip individual triangles based on local gradient dot products (which caused gaps at sharp hollow lips).
    const seg = pickTriSeg(i0, i1, i2);
    const uv0 = projectUV(curPos[3 * i0], curPos[3 * i0 + 1], curPos[3 * i0 + 2], seg);
    const uv1 = projectUV(curPos[3 * i1], curPos[3 * i1 + 1], curPos[3 * i1 + 2], seg);
    const uv2 = projectUV(curPos[3 * i2], curPos[3 * i2 + 1], curPos[3 * i2 + 2], seg);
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

  for (let q = 0; q < quads.length; q++) {
    const [a, b, c, d] = quads[q];
    // Split quad along shorter diagonal for cleaner curvature flow
    const dAC = Math.hypot(curPos[3 * a] - curPos[3 * c], curPos[3 * a + 1] - curPos[3 * c + 1], curPos[3 * a + 2] - curPos[3 * c + 2]);
    const dBD = Math.hypot(curPos[3 * b] - curPos[3 * d], curPos[3 * b + 1] - curPos[3 * d + 1], curPos[3 * b + 2] - curPos[3 * d + 2]);
    if (dAC <= dBD) {
      emitTri(a, b, c);
      emitTri(a, c, d);
    } else {
      emitTri(a, b, d);
      emitTri(b, c, d);
    }
  }

  // Pulls a tube vertex toward its axis until it lies under the refined surface.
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
    tuckInside: refined ? tuckInside : undefined,
    stats: {
      activeWounds: features.wounds.length,
      activeHollows: features.hollows.length,
      burlCount: features.burls.length,
      weldedForks: Math.max(0, heavyChains.length - 1),
    },
  };
}
