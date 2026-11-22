/**
 * TreeSong Seamless Wood Mesher
 * - Parallel-transport (Bishop) ring frames (zero Euler gimbal twist)
 * - Parent-side anatomical junction swells + child-side swept under-shoulder saddles & normal blending
 * - Multi-ring peeled-bark wounds with rolled callus rims + 3D recessed splintered bark chips
 * - Sculpted 3D multi-lobed burls & healed branch-knot eyes
 * - World-space anti-tiling weathering (moss, chartreuse/silver lichen, crotch rainwater runoff)
 * - Curvature-adaptive ring simplification & radius-adaptive twig side clamping
 */
import * as THREE from 'three';
import { RNG, noise3D } from './rng.js';
import { buildSeamlessSdfWood } from './sdf-wood.js';

const TURN = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);

const CHIP_OUTLINES = {
  sliver: [[-0.60, -0.48], [-0.97, 0.14], [0.08, 1], [0.85, 0.45], [0.65, -0.24], [-0.16, -1]],
  split: [[-0.32, -0.58], [-0.90, 0.16], [0.27, 1], [0.22, 0.28], [0.86, -0.14], [-0.21, -1]],
  scrape: [[-0.61, -0.76], [-1, 0.18], [-0.37, 0.83], [0.69, 0.64], [0.95, -0.32], [0.22, -0.91]],
};

/**
 * Cut a recessed 3D bark-chip cavity into a quad with darkened callus lip and exposed wood floor.
 */
function cutBarkChip(buffers, corners, u, v, width, height, depth, chip) {
  const positions = corners.map(i => new THREE.Vector3().fromArray(buffers.verts, 3 * i));
  const uvs = corners.map(i => new THREE.Vector2().fromArray(buffers.uvs, 2 * i));
  const sample = (quad, x, y) => quad[0].clone().lerp(quad[3], x).lerp(quad[1].clone().lerp(quad[2], x), y);
  const normal = positions[1].clone().sub(positions[0]).cross(positions[3].clone().sub(positions[0])).normalize();
  const lip = CHIP_OUTLINES[chip.kind].map(([x, y]) => [u + width * (0.76 * x + 0.33 * chip.lean * y), v + height * y]);
  const crest = lip.map(([x, y]) => sample(positions, x, y));
  const grain = lip.map(([x, y]) => sample(uvs, x, y));

  const pushVert = (point, uv, n, tint) => {
    const idx = buffers.verts.length / 3;
    buffers.verts.push(point.x, point.y, point.z);
    buffers.uvs.push(uv.x, uv.y);
    buffers.normals.push(n.x, n.y, n.z);
    buffers.colors.push(...tint);
    return idx;
  };

  const barkNormals = corners.map(i => new THREE.Vector3().fromArray(buffers.normals, 3 * i));
  const rim = crest.map((p, i) => pushVert(p, grain[i], sample(barkNormals, ...lip[i]).normalize(), [154, 144, 136]));
  const floor = sample(positions, u + width * chip.lean * 0.23, v).addScaledVector(normal, -depth);
  const centerUV = sample(uvs, u + width * chip.lean * 0.23, v);

  const fresh = chip.kind === 'split' ? [210, 156, 102] : [255, 224, 170];
  const aged = chip.kind === 'split' ? [146, 126, 108] : [214, 186, 146];
  const edge = fresh.map((c, i) => Math.round(c + (aged[i] - c) * chip.age));
  const shade = chip.kind === 'split' ? 0.45 : chip.kind === 'scrape' ? 0.86 : 0.70;
  const inner = edge.map(c => Math.round(c * shade));

  const boundary = [new THREE.Vector2(0, 0), new THREE.Vector2(0, 1), new THREE.Vector2(1, 1), new THREE.Vector2(1, 0)];
  const surface = corners.concat(rim);
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(boundary, [lip.map(([x, y]) => new THREE.Vector2(x, y))])) {
    // Outward CCW winding: flip 2D (t, tangU) orientation to (+tangU) x (+t) = +radDir.
    buffers.indices.push(surface[a], surface[c], surface[b]);
  }
  for (let i = 0; i < rim.length; i++) {
    const j = (i + 1) % rim.length;
    const facet = crest[i].clone().sub(floor).cross(crest[j].clone().sub(floor)).normalize();
    const strip = uv => new THREE.Vector2(centerUV.x + (uv.x - centerUV.x) * 0.16, uv.y);
    if (facet.dot(normal) >= 0) {
      buffers.indices.push(
        pushVert(crest[i], strip(grain[i]), facet, edge),
        pushVert(crest[j], strip(grain[j]), facet, edge),
        pushVert(floor, centerUV, facet, inner),
      );
    } else {
      facet.negate();
      buffers.indices.push(
        pushVert(crest[j], strip(grain[j]), facet, edge),
        pushVert(crest[i], strip(grain[i]), facet, edge),
        pushVert(floor, centerUV, facet, inner),
      );
    }
  }
}

/**
 * Curvature-adaptive ring simplification (Ramer-Douglas-Peucker style)
 * while protecting trunk rings, surface roots, major junctions, and emergence collars.
 * Weeping whips use `weepingTolerance` when it is given.
 */
function selectRings(chain, tolerance, minStride = 1, weepingTolerance = Math.max(tolerance, 0.088)) {
  const secs = chain.sections;
  if (secs.length < 3 || (tolerance <= 0 && minStride <= 1)) return secs;
  // Never decimate trunk bole (preserves concave root flare, burls, wounds, junction swells).
  if (chain.isTrunk) return secs;
  if (chain.isRoot) return secs;

  const last = secs.length - 1;
  const pinned = new Set([0, last]);
  // Protect emergence collar rings on visible lateral limbs so branch saddles stay sculpted.
  if (chain.parentChainId >= 0 && chain.baseRadius > 0.032) {
    if (last >= 2) pinned.add(1);
    if (last >= 3) pinned.add(2);
  }
  // Protect ALL parent rings where any child branch attaches so ring simplification
  // can NEVER pull a parent twig away from a child branch's origin!
  if (chain.pinnedIndices) {
    for (const idx of chain.pinnedIndices) {
      if (idx > 0 && idx < last) pinned.add(idx);
    }
  }
  for (const j of chain.junctions) {
    if (j.sectionIndex > 0 && j.sectionIndex < last) pinned.add(j.sectionIndex);
  }

  const ids = [...pinned].sort((a, b) => a - b);
  const effTol = chain.isWeeping ? weepingTolerance : tolerance * (chain.order >= 2 ? 1.45 : 1.0);
  const tolSq = effTol * effTol;
  const maxRings = minStride > 1 ? Math.max(ids.length, Math.ceil(last / minStride) + 1) : secs.length;
  const pt = new THREE.Vector3();

  while (ids.length < maxRings) {
    let bestErr = -1;
    let bestIdx = -1;
    let insertAt = -1;
    for (let k = 1; k < ids.length; k++) {
      const a = ids[k - 1];
      const b = ids[k];
      for (let i = a + 1; i < b; i++) {
        pt.lerpVectors(secs[a].pos, secs[b].pos, (i - a) / (b - a));
        const err = pt.distanceToSquared(secs[i].pos);
        if (err > bestErr) {
          bestErr = err;
          bestIdx = i;
          insertAt = k;
        }
      }
    }
    if (bestIdx < 0 || (tolSq > 0 && bestErr <= tolSq)) break;
    ids.splice(insertAt, 0, bestIdx);
  }
  return ids.map(i => secs[i]);
}

/**
 * Radius-adaptive circumferential segment count for AAA triangle efficiency.
 */
function segmentCountForChain(chain, segmentScale = 1) {
  let base;
  if (chain.isTrunk) base = 18;
  else if (chain.isRoot) base = 7;
  else if (chain.isSnag) base = 5;
  else if (chain.isWeeping) base = 3;
  else if (chain.baseRadius >= 0.14) base = 10;
  else if (chain.baseRadius >= 0.07) base = 7;
  else if (chain.baseRadius >= 0.032) base = 5;
  else if (chain.baseRadius >= 0.015) base = 4;
  else base = 3;
  return Math.max(3, Math.round(base * segmentScale));
}

/**
 * Compute twist-free Bishop (parallel-transport) frames along a sampled spline chain.
 */
function computeBishopFrames(sampled) {
  const frames = [];
  const t0 = sampled[0].tangent.clone().normalize();
  const ref = Math.abs(t0.y) < 0.92 ? UP : new THREE.Vector3(1, 0, 0);
  let uAxis = new THREE.Vector3().crossVectors(ref, t0).normalize();
  let vAxis = new THREE.Vector3().crossVectors(t0, uAxis).normalize();
  frames.push({ t: t0, u: uAxis.clone(), v: vAxis.clone() });

  const q = new THREE.Quaternion();
  for (let i = 1; i < sampled.length; i++) {
    const prevT = frames[i - 1].t;
    const curT = sampled[i].tangent.clone().normalize();
    q.setFromUnitVectors(prevT, curT);
    uAxis = frames[i - 1].u.clone().applyQuaternion(q);
    // Re-orthonormalize against curT for numerical stability.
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
 * Generate seeded burls, healed branch-knot eyes, and multi-ring wounds per thick chain.
 */
function generateChainFeatures(chain, seed, bark) {
  const rng = new RNG(seed ^ Math.imul(chain.id + 1, 0x45d9f3b));
  const burls = [];
  const wounds = [];
  let chip = null;

  if ((chain.isTrunk || (chain.order <= 1 && chain.baseRadius >= 0.065)) && !chain.isRoot && !chain.isSnag && chain.length > 0.9) {
    const burlCount = chain.isTrunk ? rng.int(3, 6) : (rng.next() < 0.65 ? rng.int(1, 3) : 0);
    for (let i = 0; i < burlCount; i++) {
      const isKnot = rng.next() < 0.48;
      burls.push({
        t: rng.range(0.14, 0.86),
        angle: rng.range(0, TURN),
        widthT: isKnot ? rng.range(0.032, 0.062) : rng.range(0.055, 0.115),
        widthA: isKnot ? rng.range(0.36, 0.62) : rng.range(0.55, 1.02),
        height: isKnot ? rng.range(0.16, 0.30) : rng.range(0.20, 0.42),
        phase: rng.range(0, TURN),
        isKnot,
      });
    }

    const woundCount = chain.isTrunk ? 2 : (rng.next() < 0.50 ? 1 : 0);
    for (let i = 0; i < woundCount; i++) {
      wounds.push({
        threshold: chain.isTrunk ? (i === 0 ? 0.08 : 0.26) : rng.range(0.16, 0.82),
        t: chain.isTrunk ? (i === 0 ? rng.range(0.20, 0.54) : rng.range(0.48, 0.82)) : rng.range(0.20, 0.76),
        angle: rng.range(0, TURN),
        widthT: rng.range(0.065, 0.125),
        widthA: rng.range(0.34, 0.58),
        depth: rng.range(0.065, 0.11),
        age: rng.next(),
        phase: rng.range(0, TURN),
      });
    }

    chip = {
      threshold: chain.isTrunk ? rng.range(0, 0.14) : rng.range(0, 0.72),
      height: rng.range(0.18, 0.76),
      angle: rng.next(),
      lean: rng.range(-0.62, 0.62),
      kind: rng.pick(['sliver', 'split', 'scrape']),
      age: rng.next(),
    };
  }
  return { burls, wounds, chip, barkOffset: chain.isTrunk ? 0 : rng.next() };
}

/**
 * Build the complete seamless wood BufferGeometry for a TreeSong tree skeleton.
 */
export function buildWoodGeometry(skeleton, detail = {}) {
  const { params, chains, trunkBaseRadius } = skeleton;
  const bark = params.bark;
  const seed = params.seed;
  const tolerance = detail.meshTolerance ?? 0.010;
  const segmentScale = detail.segmentScale ?? 1.0;
  const minStride = detail.ringStride ?? 1;
  const dropTinyTwigs = detail.dropTinyTwigs ?? false;
  const capTips = detail.capTips ?? false;
  // A refined trunk has no beads at its joints, so continuation tubes start deeper inside it.
  const handoverRadius = (detail.sdfVoxelScale ?? 1) < 1 ? 0.92 : 0.96;

  const barkShading = THREE.MathUtils.clamp(bark.weathering ?? 0.75, 0, 1);
  const barkDamage = THREE.MathUtils.clamp(bark.damage ?? 0.35, 0, 1);
  const burlStrength = THREE.MathUtils.clamp(bark.burls ?? 0.58, 0, 1);
  const mossStrength = THREE.MathUtils.clamp(bark.moss ?? 0.60, 0, 1);
  const lichenStrength = THREE.MathUtils.clamp(bark.lichen ?? 0.55, 0, 1);
  const fluteCount = params.buttressFlutes ?? 5;
  const buttressStrength = params.buttressStrength ?? 0.48;
  const uvScale = bark.uvScale ?? { x: 1, y: 1 };
  const phase = (seed % 571) * 0.11;

  // 1. Build 100% watertight, zero-seam SDF welded bole, root buttresses, major forks,
  //    carved 3D bark wounds, hollow knotholes, and multi-lobed burls!
  const sdf = buildSeamlessSdfWood(skeleton, detail);
  const buffers = sdf.buffers;
  const sdfCoverage = sdf.sdfCoverage;
  const radDir = new THREE.Vector3();
  const stats = {
    activeChips: sdf.stats.activeHollows,
    activeWounds: sdf.stats.activeWounds,
    activeHollows: sdf.stats.activeHollows,
    burlCount: sdf.stats.burlCount,
    snagCount: 0,
    weldedForks: sdf.stats.weldedForks,
  };

  // 2. Mesh fine outer branches, twigs, weeping whips & dead lower snags with outward CCW winding.
  for (const chain of chains) {
    if (chain.sections.length < 2) continue;
    const coveredEnd = sdfCoverage.get(chain.id);
    if (coveredEnd !== undefined && coveredEnd >= chain.sections.length - 1) continue;

    if (dropTinyTwigs && !chain.isTrunk && !chain.isRoot && !chain.isSnag && chain.baseRadius < 0.012 && chain.order >= 3) {
      continue;
    }
    if (chain.isSnag) stats.snagCount++;

    let chainToMesh = chain;
    let isSdfContinuation = false;
    if (coveredEnd !== undefined && coveredEnd > 0) {
      // Seamlessly continue outer limb/root tucked 1 ring inside the welded SDF tip
      // with zero fake trunk-collar flare so there is never an hourglass pinch or step!
      isSdfContinuation = true;
      const startSec = Math.max(0, coveredEnd - 1);
      const subSecs = chain.sections.slice(startSec).map((s, idx) => (
        idx === 0 ? { ...s, radius: s.radius * handoverRadius } : s
      ));
      if (subSecs.length < 2) continue;
      const baseDist = subSecs[0].distance;
      const normSecs = subSecs.map(s => ({ ...s, distance: s.distance - baseDist }));
      chainToMesh = {
        ...chain,
        isTrunk: false,
        isSdfContinuation: true,
        parentChainId: -1,
        parentRadiusAtJoin: 0,
        sections: normSecs,
        baseRadius: normSecs[0].radius,
        length: Math.max(1e-4, normSecs[normSecs.length - 1].distance),
        junctions: [],
        pinnedIndices: (chain.pinnedIndices ?? []).map(idx => idx - startSec).filter(idx => idx > 0 && idx < normSecs.length - 1),
      };
    }

    const sampled = selectRings(chainToMesh, tolerance, minStride, detail.weepingTolerance);
    if (sampled.length < 2) continue;
    const segments = segmentCountForChain(chainToMesh, segmentScale);
    const frames = computeBishopFrames(sampled);
    const features = generateChainFeatures(chainToMesh, seed, bark);

    const activeBurls = burlStrength > 0 ? features.burls : [];
    const activeWounds = barkDamage > 0 ? features.wounds.filter(w => w.threshold <= barkDamage) : [];
    stats.burlCount += activeBurls.length;
    stats.activeWounds += activeWounds.length;

    const totalLen = Math.max(1e-4, chainToMesh.length);
    const baseR = Math.max(0.004, chainToMesh.baseRadius);
    const wrapsX = Math.max(1, Math.round(TURN * baseR * uvScale.x * 1.15));
    const tileH = Math.max(0.18, (TURN * baseR) / wrapsX) * Math.max(0.1, uvScale.y);

    const flareHeight = Math.max(0.12, 1.8 * baseR);
    const flareAmp = chain.isTrunk ? buttressStrength * 1.25 : 0;
    const fluteStrength = burlStrength > 0 && (chain.isTrunk || (chain.order === 1 && baseR > 0.08))
      ? burlStrength * (chain.isTrunk ? 0.075 : 0.048) : 0;

    const lateral = chain.parentChainId >= 0 && !chain.isRoot;
    const parentR = chain.parentRadiusAtJoin || 0;
    const parentAxis = chain.parentAxisAtJoin || UP;
    const collarSpan = Math.max(0.05, Math.min(baseR * (chain.isMajorFork ? 4.2 : 3.2), totalLen * 0.34));
    const exitSpan = Math.max(0.05, parentR * 0.88);
    const youngTwig = !chain.isTrunk && !chain.isRoot && !chain.isSnag && (chain.order >= 2 || baseR < 0.025);

    const evalBurl = (t, angle) => {
      let bump = 0, dBumpDa = 0, burlShade = 0, knotEye = 0, burlCrest = 0;
      if (fluteStrength > 0) {
        const twist = t * 1.35;
        const env = THREE.MathUtils.smoothstep(t, 0.03, 0.16) * (1 - 0.48 * t);
        const f1 = Math.cos(3 * angle + phase + twist);
        const f2 = Math.cos(5 * angle - phase * 0.7 - twist * 0.6);
        bump += fluteStrength * env * (0.65 * f1 + 0.35 * f2);
        dBumpDa += fluteStrength * env * (-1.95 * Math.sin(3 * angle + phase + twist) - 1.75 * Math.sin(5 * angle - phase * 0.7 - twist * 0.6));
      }
      if (activeBurls.length) {
        const endFade = THREE.MathUtils.smoothstep(t, 0.04, 0.12) * (1 - THREE.MathUtils.smoothstep(t, 0.90, 0.98));
        if (endFade > 0) {
          for (let b = 0; b < activeBurls.length; b++) {
            const item = activeBurls[b];
            const dt = (t - item.t) / item.widthT;
            if (Math.abs(dt) > 3.0) continue;
            let da = angle - item.angle;
            da = ((da + Math.PI) % TURN + TURN) % TURN - Math.PI;
            const na = da / item.widthA;
            if (Math.abs(na) > 3.0) continue;
            const g = Math.exp(-0.5 * (dt * dt + na * na)) * endFade;
            const gnarl = 1 + 0.28 * Math.cos(3 * da + item.phase) + 0.12 * Math.sin(5 * dt - item.phase);
            const h = burlStrength * item.height * g * gnarl;
            if (item.isKnot) {
              const eye = Math.exp(-2.8 * (dt * dt + na * na));
              bump += h * (1.20 - 0.90 * eye);
              dBumpDa += h * (-na / item.widthA) * (1.20 - 0.90 * eye);
              burlShade = Math.max(burlShade, g * (0.45 + 0.55 * eye));
              knotEye = Math.max(knotEye, eye * endFade * burlStrength);
            } else {
              bump += h * 1.18;
              dBumpDa += h * 1.18 * (-na / item.widthA - 0.84 * Math.sin(3 * da + item.phase) / Math.max(0.3, gnarl));
              burlShade = Math.max(burlShade, g * 0.65);
              burlCrest = Math.max(burlCrest, g * g * endFade * burlStrength);
            }
          }
        }
      }
      return { bump, dBumpDa, burlShade, knotEye, burlCrest };
    };

    const evalWound = (t, angle) => {
      let disp = 0, dDispDa = 0, exposed = 0, callusLip = 0, woundAge = 0;
      if (!activeWounds.length) return { disp, dDispDa, exposed, callusLip, woundAge };
      const endFade = THREE.MathUtils.smoothstep(t, 0.05, 0.14) * (1 - THREE.MathUtils.smoothstep(t, 0.90, 0.98));
      if (endFade <= 0) return { disp, dDispDa, exposed, callusLip, woundAge };
      const intensity = THREE.MathUtils.clamp(0.58 + 0.65 * barkDamage, 0, 1.18);
      for (let w = 0; w < activeWounds.length; w++) {
        const item = activeWounds[w];
        const dt = (t - item.t) / item.widthT;
        if (Math.abs(dt) > 2.4) continue;
        let da = angle - item.angle;
        da = ((da + Math.PI) % TURN + TURN) % TURN - Math.PI;
        const na = da / item.widthA;
        if (Math.abs(na) > 2.4) continue;
        const r2 = dt * dt + na * na + 0.20 * Math.sin(3 * da + item.phase) * dt;
        const r = Math.sqrt(Math.max(0, r2));
        const inner = (1 - THREE.MathUtils.smoothstep(r, 0.55, 1.05)) * endFade;
        const rim = Math.exp(-Math.pow((r - 1.06) / 0.34, 2)) * endFade;
        disp += (-item.depth * inner + item.depth * 0.78 * rim) * intensity;
        if (r > 1e-4) {
          dDispDa += (item.depth * (inner * 1.4 - rim * 1.6)) * (na / (item.widthA * r)) * intensity;
        }
        if (inner > exposed) {
          exposed = inner;
          woundAge = item.age;
        }
        callusLip = Math.max(callusLip, rim);
      }
      return { disp, dDispDa, exposed, callusLip, woundAge };
    };

    const evalParentJunctions = (t, worldRadDir) => {
      let swell = 0, runoff = 0, crotchAO = 0;
      if (!chain.junctions.length) return { swell, runoff, crotchAO };
      const endFade = THREE.MathUtils.smoothstep(t, 0.03, 0.10);
      if (endFade <= 0) return { swell, runoff, crotchAO };
      for (let m = 0; m < chain.junctions.length; m++) {
        const junc = chain.junctions[m];
        const spanT = Math.max(0.038, Math.min(0.20, (junc.childRadius * (junc.isMajor ? 2.8 : 2.1)) / totalLen));
        const rawDt = t - junc.t;
        // Swell reaches smoothly downward beneath the limb to form a continuous load-bearing saddle.
        const dt = rawDt / (rawDt < 0 ? spanT * 1.55 : spanT * 0.85);
        const align = worldRadDir.dot(junc.worldDir);
        if (align > 0.08 && Math.abs(dt) < 3.0) {
          const ang = Math.pow(Math.max(0, (align - 0.08) / 0.92), 1.45);
          const g = Math.exp(-0.5 * dt * dt) * ang * endFade;
          swell += (junc.isMajor ? 0.34 : 0.24) * junc.ratio * g;
          crotchAO = Math.max(crotchAO, g * 0.45 * junc.ratio);
        }
        // Subtle dark vertical rainwater stain dripping down the trunk beneath the branch crotch.
        if (rawDt < 0.02 && rawDt > -spanT * 4.0 && align > 0.22) {
          const drip = Math.exp(-Math.max(0, -rawDt) / (spanT * 1.75)) * THREE.MathUtils.smoothstep(align, 0.22, 0.80);
          runoff = Math.max(runoff, drip * 0.65 * junc.ratio);
        }
      }
      return { swell, runoff, crotchAO };
    };

    const indexOffset = buffers.verts.length / 3;
    const N = segments + 1;

    for (let k = 0; k < sampled.length; k++) {
      const sec = sampled[k];
      const before = sampled[Math.max(0, k - 1)];
      const after = sampled[Math.min(sampled.length - 1, k + 1)];
      const run = Math.max(1e-5, after.distance - before.distance);
      const frame = frames[k];
      const tCur = sec.distance / totalLen;
      const tBefore = before.distance / totalLen;
      const tAfter = after.distance / totalLen;

      const flare = flareAmp * Math.exp(-sec.distance / flareHeight);
      const flareBefore = flareAmp * Math.exp(-before.distance / flareHeight);
      const flareAfter = flareAmp * Math.exp(-after.distance / flareHeight);

      // Lateral emergence collar: stays flared past parent bark surface & tapers organically.
      const cDist = lateral ? Math.max(0, sec.distance - parentR * 0.50) : sec.distance;
      const cDistB = lateral ? Math.max(0, before.distance - parentR * 0.50) : before.distance;
      const cDistA = lateral ? Math.max(0, after.distance - parentR * 0.50) : after.distance;
      const collarAmp = chain.isMajorFork ? 0.42 : 0.30;
      const collar = lateral ? collarAmp * Math.exp(-cDist / collarSpan) : 0;
      const collarB = lateral ? collarAmp * Math.exp(-cDistB / collarSpan) : 0;
      const collarA = lateral ? collarAmp * Math.exp(-cDistA / collarSpan) : 0;

      // Swept under-shoulder saddle + upper branch bark ridge peaking at parent bark exit
      // (only on substantial limbs; fine twigs stay crisp & never fold over short segments).
      const hasSaddle = lateral && baseR >= 0.022 && !chain.isInnerTwig;
      const saddleEnv = hasSaddle
        ? Math.sin(Math.min(1, sec.distance / exitSpan) * Math.PI * 0.5) * Math.exp(-cDist / (collarSpan * 1.25))
        : 0;
      const saddleEnvB = hasSaddle
        ? Math.sin(Math.min(1, before.distance / exitSpan) * Math.PI * 0.5) * Math.exp(-cDistB / (collarSpan * 1.25))
        : 0;
      const saddleEnvA = hasSaddle
        ? Math.sin(Math.min(1, after.distance / exitSpan) * Math.PI * 0.5) * Math.exp(-cDistA / (collarSpan * 1.25))
        : 0;

      // Axial base shading (soil collar, crotch AO, dead snag silvering, young shoot tint).
      let baseFactor = 1;
      let baseWarmth = 0;
      if (barkShading > 0) {
        if (chain.isTrunk || chain.isRoot) {
          const groundH = Math.max(0.18, trunkBaseRadius * 2.4);
          const soil = 1 - THREE.MathUtils.smoothstep(sec.pos.y, -0.05, groundH);
          baseFactor *= 1 - barkShading * 0.36 * soil;
          baseWarmth += barkShading * 0.045 * soil;
        }
        if (lateral) {
          const depth = chain.isMajorFork ? 0.14 : 0.22;
          const crotch = Math.exp(-cDist / (collarSpan * 1.6));
          baseFactor *= 1 - barkShading * depth * crotch;
        }
        if (chain.isSnag) {
          baseFactor *= 0.80 + 0.22 * tCur;
          baseWarmth -= barkShading * 0.05 * (0.4 + 0.6 * tCur);
        } else if (youngTwig) {
          baseFactor *= 1 + barkShading * (0.04 + 0.08 * tCur);
          baseWarmth -= barkShading * 0.025 * tCur;
        }
      }

      let firstVert = null;
      for (let j = 0; j < segments; j++) {
        const angle = (TURN * j) / segments;
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        radDir.set(
          frame.u.x * ca + frame.v.x * sa,
          frame.u.y * ca + frame.v.y * sa,
          frame.u.z * ca + frame.v.z * sa,
        ).normalize();

        // Deep organic root buttress flutes aligned with surface roots.
        const lobe = 0.72 + 0.32 * Math.cos(fluteCount * angle + phase) + 0.15 * Math.cos(Math.max(2, fluteCount - 2) * angle - phase);
        const dLobeDa = -0.32 * fluteCount * Math.sin(fluteCount * angle + phase)
          - 0.15 * Math.max(2, fluteCount - 2) * Math.sin(Math.max(2, fluteCount - 2) * angle - phase);

        const burl = (activeBurls.length || fluteStrength > 0)
          ? evalBurl(tCur, angle) : { bump: 0, dBumpDa: 0, burlShade: 0, knotEye: 0, burlCrest: 0 };
        const wound = activeWounds.length
          ? evalWound(tCur, angle) : { disp: 0, dDispDa: 0, exposed: 0, callusLip: 0, woundAge: 0 };
        const junc = chain.junctions.length
          ? evalParentJunctions(tCur, radDir) : { swell: 0, runoff: 0, crotchAO: 0 };

        // Asymmetric child branch saddle (sweeping load-bearing under-shoulder + tucked upper ridge).
        let saddleR = 0, saddleRB = 0, saddleRA = 0, saddleShift = 0;
        if (saddleEnv > 0.001) {
          const alignP = radDir.dot(parentAxis);
          const under = Math.max(0, -alignP);
          const over = Math.max(0, alignP);
          const asym = (chain.isMajorFork ? 0.44 : 0.34) * under * under + (chain.isMajorFork ? 0.22 : 0.16) * over * over;
          saddleR = asym * saddleEnv;
          saddleRB = asym * saddleEnvB;
          saddleRA = asym * saddleEnvA;
          const maxShift = 0.28 * Math.max(0.02, Math.min(after.distance - sec.distance || totalLen, sec.distance - before.distance || totalLen));
          saddleShift = THREE.MathUtils.clamp(
            baseR * ((chain.isMajorFork ? -0.38 : -0.30) * under + 0.14 * over) * saddleEnv,
            -maxShift,
            maxShift,
          );
        }

        const scaleCur = Math.max(0.25, 1 + flare * lobe + collar + saddleR + burl.bump + wound.disp + junc.swell);
        const radius = sec.radius * scaleCur;
        const vertex = sec.pos.clone().addScaledVector(radDir, radius);
        if (saddleShift) vertex.addScaledVector(parentAxis, saddleShift);
        if (chain.isRoot) {
          // Buttress roots flatten slightly against the soil plane.
          vertex.y = sec.pos.y + (vertex.y - sec.pos.y) * 0.72;
        }
        if (k === 0 && isSdfContinuation) sdf.tuckInside?.(vertex, sec.pos);

        // Analytical surface normal incorporating taper, root flutes, burls, wounds, and junction swells.
        const burlB = (activeBurls.length || fluteStrength > 0) ? evalBurl(tBefore, angle).bump : 0;
        const burlA = (activeBurls.length || fluteStrength > 0) ? evalBurl(tAfter, angle).bump : 0;
        const woundB = activeWounds.length ? evalWound(tBefore, angle).disp : 0;
        const woundA = activeWounds.length ? evalWound(tAfter, angle).disp : 0;
        const juncB = chain.junctions.length ? evalParentJunctions(tBefore, radDir).swell : 0;
        const juncA = chain.junctions.length ? evalParentJunctions(tAfter, radDir).swell : 0;
        const rBefore = before.radius * Math.max(0.25, 1 + flareBefore * lobe + collarB + saddleRB + burlB + woundB + juncB);
        const rAfter = after.radius * Math.max(0.25, 1 + flareAfter * lobe + collarA + saddleRA + burlA + woundA + juncA);
        const axialSlope = THREE.MathUtils.clamp((rBefore - rAfter) / run, -1.6, 1.6);
        const dAng = (flare * dLobeDa + burl.dBumpDa + wound.dDispDa) / scaleCur;

        // Tangent along ring circumference = -u*sa + v*ca
        const tangU = new THREE.Vector3(
          -frame.u.x * sa + frame.v.x * ca,
          -frame.u.y * sa + frame.v.y * ca,
          -frame.u.z * sa + frame.v.z * ca,
        );
        const normal = radDir.clone()
          .addScaledVector(tangU, -dAng)
          .addScaledVector(frame.t, axialSlope);
        // Smooth seam normal transfer right where a lateral limb exits its parent bark.
        if (lateral && sec.distance < exitSpan * 1.1) {
          const blend = (1 - sec.distance / (exitSpan * 1.1)) * 0.35;
          normal.lerp(radDir.clone().addScaledVector(parentAxis, -0.25).normalize(), blend);
        }
        if (chain.isRoot) normal.y /= 0.72;
        normal.normalize();

        // World-space bark weathering + moss + chartreuse/silver lichen + knot eyes + wounds.
        let shadeR = 255, shadeG = 255, shadeB = 255;
        if (barkShading > 0) {
          let factor = baseFactor;
          let rMul = 1 + baseWarmth;
          let gMul = 1 + baseWarmth * 0.4;
          let bMul = 1 - baseWarmth * 0.9;
          if (chain.isTrunk || chain.isRoot || chain.order <= 1) {
            const broad = noise3D(vertex.x * 0.72, vertex.y * 0.42, vertex.z * 0.72, seed ^ 0x1a2b3c4d);
            const med = noise3D(vertex.x * 2.3, vertex.y * 1.8, vertex.z * 2.3, seed ^ 0x7f4a7c15);
            const fine = noise3D(vertex.x * 5.0, vertex.y * 4.2, vertex.z * 5.0, seed ^ 0x4e35f7a1);
            factor *= 1 + barkShading * (broad - 0.5) * 0.26;

            // Damp north-facing & lower-bole olive moss + root-flute crevice darkening.
            const lowW = 1 - THREE.MathUtils.smoothstep(vertex.y, 0.2, Math.max(3.5, totalLen * 0.85));
            const mossSide = Math.max(0, -normal.z * 0.65 + normal.y * 0.75);
            const moss = barkShading * mossStrength * THREE.MathUtils.smoothstep(broad * 0.58 + med * 0.42, 0.46, 0.78) * mossSide * (0.40 + 0.60 * lowW);
            if (moss > 0.001) {
              rMul *= 1 - 0.28 * moss;
              gMul *= 1 + 0.16 * moss;
              bMul *= 1 - 0.44 * moss;
              factor *= 1 - 0.14 * moss;
            }
            // Clustered pale silver-sage lichen colonies.
            const silverL = barkShading * lichenStrength * THREE.MathUtils.smoothstep(med * 0.65 + fine * 0.35, 0.68, 0.88) * Math.max(0, 0.35 + normal.y * 0.65);
            if (silverL > 0.001) {
              factor *= 1 + 0.22 * silverL;
              gMul *= 1 + 0.08 * silverL;
              bMul *= 1 - 0.02 * silverL;
            }
            // Golden-chartreuse sunburst lichen colonies (Xanthomendoza-style) on mature bark.
            const goldL = barkShading * lichenStrength * THREE.MathUtils.smoothstep(broad * 0.45 + fine * 0.55, 0.76, 0.92) * (0.45 + 0.55 * lowW);
            if (goldL > 0.001) {
              rMul *= 1 + 0.30 * goldL;
              gMul *= 1 + 0.36 * goldL;
              bMul *= 1 - 0.48 * goldL;
              factor *= 1 + 0.10 * goldL;
            }
            if (junc.crotchAO > 0.001) factor *= 1 - barkShading * 0.22 * junc.crotchAO;
            if (junc.runoff > 0.001) {
              factor *= 1 - barkShading * 0.26 * junc.runoff;
              rMul *= 1 - 0.06 * junc.runoff;
              gMul *= 1 + 0.04 * junc.runoff;
              bMul *= 1 - 0.10 * junc.runoff;
            }
            if (burl.knotEye > 0.001) {
              factor *= 1 - barkShading * 0.44 * burl.knotEye;
              rMul *= 1 + 0.24 * burl.knotEye;
              gMul *= 1 - 0.08 * burl.knotEye;
              bMul *= 1 - 0.22 * burl.knotEye;
            } else if (burl.burlCrest > 0.001) {
              factor *= 1 + barkShading * 0.12 * burl.burlCrest;
              rMul *= 1 + 0.24 * burl.burlCrest;
              gMul *= 1 + 0.04 * burl.burlCrest;
              bMul *= 1 - 0.22 * burl.burlCrest;
            } else if (burl.burlShade > 0.001) {
              factor *= 1 - barkShading * 0.24 * burl.burlShade;
              rMul *= 1 + barkShading * 0.05 * burl.burlShade;
            }
          }
          shadeR = Math.round(THREE.MathUtils.clamp(255 * factor * rMul, 72, 255));
          shadeG = Math.round(THREE.MathUtils.clamp(255 * factor * gMul, 72, 255));
          shadeB = Math.round(THREE.MathUtils.clamp(255 * factor * bMul, 64, 255));
        }

        // Multi-ring peeled bark wound shading (dark callus lip + warm exposed sapwood).
        if (wound.callusLip > 0.05 || wound.exposed > 0.05) {
          const lip = THREE.MathUtils.clamp(wound.callusLip * 0.65, 0, 0.65);
          shadeR = Math.round(shadeR * (1 - lip) + 104 * lip);
          shadeG = Math.round(shadeG * (1 - lip) + 92 * lip);
          shadeB = Math.round(shadeB * (1 - lip) + 84 * lip);
          if (wound.exposed > 0.05) {
            const exp = THREE.MathUtils.clamp(wound.exposed * 0.90, 0, 0.90);
            const woodR = THREE.MathUtils.lerp(255, 212, wound.woundAge);
            const woodG = THREE.MathUtils.lerp(216, 180, wound.woundAge);
            const woodB = THREE.MathUtils.lerp(158, 140, wound.woundAge);
            shadeR = Math.round(shadeR * (1 - exp) + woodR * exp);
            shadeG = Math.round(shadeG * (1 - exp) + woodG * exp);
            shadeB = Math.round(shadeB * (1 - exp) + woodB * exp);
          }
        }

        const uCoord = (j / segments) * wrapsX;
        const vCoord = sec.distance / tileH + features.barkOffset;
        buffers.verts.push(vertex.x, vertex.y, vertex.z);
        buffers.normals.push(normal.x, normal.y, normal.z);
        buffers.uvs.push(uCoord, vCoord);
        buffers.colors.push(shadeR, shadeG, shadeB);
        if (j === 0) firstVert = { vertex, normal, uCoord, vCoord, shadeR, shadeG, shadeB };
      }

      // Seam-closing duplicate vertex at u = wrapsX.
      buffers.verts.push(firstVert.vertex.x, firstVert.vertex.y, firstVert.vertex.z);
      buffers.normals.push(firstVert.normal.x, firstVert.normal.y, firstVert.normal.z);
      buffers.uvs.push(firstVert.uCoord + wrapsX, firstVert.vCoord);
      buffers.colors.push(firstVert.shadeR, firstVert.shadeG, firstVert.shadeB);
    }

    // Emit triangle indices + optional 3D recessed bark chip cavity.
    const chip = features.chip;
    const cut = Boolean(chip && chip.threshold < barkDamage);
    const chipHeight = cut ? chip.height * totalLen : -1;
    const chipCol = cut ? Math.floor(chip.angle * segments) : -1;
    if (cut) stats.activeChips++;

    for (let i = 0; i < sampled.length - 1; i++) {
      const chipOnSpan = cut && sampled[i].distance <= chipHeight && chipHeight < sampled[i + 1].distance;
      const tipCone = !capTips && !chipOnSpan && !chain.isSnag && i === sampled.length - 2 && sampled[i + 1].radius <= 0.0055;
      for (let j = 0; j < segments; j++) {
        const v1 = indexOffset + i * N + j;
        const v2 = indexOffset + i * N + j + 1;
        const v3 = v1 + N;
        const v4 = v2 + N;
        if (chipOnSpan && j === chipCol) {
          const span = Math.max(1e-4, sampled[i + 1].distance - sampled[i].distance);
          const r = sampled[i].radius;
          const u = THREE.MathUtils.clamp(chip.angle * segments - j, 0.28, 0.72);
          const v = THREE.MathUtils.clamp((chipHeight - sampled[i].distance) / span, 0.24, 0.76);
          const wide = chip.kind === 'scrape';
          const w = Math.min((wide ? 0.16 : chip.kind === 'split' ? 0.055 : 0.095) * segments, 0.88 * Math.min(u, 1 - u));
          const h = Math.min((wide ? 0.95 : 1.75) * r / span, 0.90 * Math.min(v, 1 - v));
          cutBarkChip(buffers, [v1, v2, v4, v3], u, v, w, h, Math.min((wide ? 0.08 : 0.16) * r, 0.28 * h * span), chip);
        } else if (tipCone) {
          // Outward CCW winding: (v2 - v1) x (v3 - v1) = (+tangU) x (+t) = +radDir!
          buffers.indices.push(v1, v2, v3);
        } else {
          buffers.indices.push(v1, v2, v3, v2, v4, v3);
        }
      }
    }

    // Closed pointed bud on every live tip (outward CCW along +tangent).
    if (capTips && !chain.isSnag) {
      const ringStart = indexOffset + (sampled.length - 1) * N;
      const budIdx = buffers.verts.length / 3;
      const end = sampled[sampled.length - 1];
      const axis = frames[frames.length - 1].t;
      buffers.verts.push(end.pos.x + axis.x * end.radius, end.pos.y + axis.y * end.radius, end.pos.z + axis.z * end.radius);
      buffers.normals.push(axis.x, axis.y, axis.z);
      buffers.uvs.push(0.5 * wrapsX, (end.distance + end.radius) / tileH + features.barkOffset);
      buffers.colors.push(...buffers.colors.slice(3 * ringStart, 3 * ringStart + 3));
      for (let j = 0; j < segments; j++) buffers.indices.push(budIdx, ringStart + j, ringStart + j + 1);
    }

    // Closed snapped pale-wood end cap on dead lower snags (outward CCW along +tangent).
    if (chain.isSnag && segments >= 3) {
      const tipStart = indexOffset + (sampled.length - 1) * N;
      const capCenterIdx = buffers.verts.length / 3;
      const tipSec = sampled[sampled.length - 1];
      buffers.verts.push(tipSec.pos.x, tipSec.pos.y, tipSec.pos.z);
      buffers.normals.push(tipSec.tangent.x, tipSec.tangent.y, tipSec.tangent.z);
      buffers.uvs.push(0.5, 0.5);
      buffers.colors.push(218, 202, 176);
      for (let j = 0; j < segments; j++) {
        buffers.indices.push(capCenterIdx, tipStart + j, tipStart + j + 1);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(buffers.verts, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(buffers.normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(buffers.uvs, 2));
  geom.setAttribute('color', new THREE.Uint8BufferAttribute(buffers.colors, 3, true));
  geom.setIndex(buffers.indices);
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  geom.userData.woodStats = stats;
  return geom;
}
