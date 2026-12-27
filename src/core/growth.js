/**
 * TreeSong Biological Growth Engine
 * Hybrid Guided Scaffold Architecture + 3D Space Colonization (Runions 2007 / Palubicki 2009)
 * + Leonardo da Vinci Pipe Model + Buttress Roots + Weathered Dead Snags + Botanical Phyllotaxis.
 */
import * as THREE from 'three';
import { RNG, curlNoise3D, fbm3D } from './rng.js';
import { placeSnags } from './trunk-features.js';
import { TWIG_RADIUS, bendTwigs, growFineTwigs, sampleSections } from './twig-habit.js';

const UP = new THREE.Vector3(0, 1, 0);
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * How shoots hold their heading. Each shoot keeps the heading it set off with (`home`). Without these limits
 * a tip chases the next free light round the edge of the crown, and limbs end in arches, loops and hooks.
 */
const SHOOT = Object.freeze({
  /** Light further off a shoot's heading than this is left to other shoots (cosine). */
  ahead: Math.cos(1.22),
  /** Largest turn of a leading shoot in one step (radians). */
  turn: 0.24,
  /** Largest angle between a leading shoot and its home heading (radians). */
  stray: 0.62,
  /** Angle between a side shoot and its parent (radians). */
  fork: [0.52, 1.0],
  /** Lowest heading of a shoot (y of a unit vector), and how far it may point back to the trunk axis. */
  hang: -0.12,
  inward: -0.12,
  /** Most steps that a shoot goes on after its last fork. */
  whip: 5,
});

/** Turns the unit vector `dir` towards the unit vector `axis` until it is at most `limit` radians away. */
function limitAngle(dir, axis, limit) {
  const angle = dir.angleTo(axis);
  if (angle <= limit) return dir;
  const side = dir.clone().addScaledVector(axis, -dir.dot(axis));
  if (side.lengthSq() < 1e-10) return dir.copy(axis);
  side.normalize();
  return dir.copy(axis).multiplyScalar(Math.cos(limit)).addScaledVector(side, Math.sin(limit));
}

/**
 * Spatial hash grid for O(1) average nearest-neighbor queries during space colonization.
 */
class SpatialGrid {
  constructor(cellSize) {
    this.cellSize = Math.max(0.1, cellSize);
    this.inv = 1 / this.cellSize;
    this.cells = new Map();
  }

  _key(ix, iy, iz) {
    return `${ix},${iy},${iz}`;
  }

  insert(item, pos) {
    const ix = Math.floor(pos.x * this.inv);
    const iy = Math.floor(pos.y * this.inv);
    const iz = Math.floor(pos.z * this.inv);
    const k = this._key(ix, iy, iz);
    let bucket = this.cells.get(k);
    if (!bucket) {
      bucket = [];
      this.cells.set(k, bucket);
    }
    bucket.push(item);
  }

  queryRadius(pos, radius, callback) {
    const r = Math.ceil(radius * this.inv);
    const cx = Math.floor(pos.x * this.inv);
    const cy = Math.floor(pos.y * this.inv);
    const cz = Math.floor(pos.z * this.inv);
    const rSq = radius * radius;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dz = -r; dz <= r; dz++) {
          const bucket = this.cells.get(this._key(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const item = bucket[i];
            const dSq = item.pos.distanceToSquared(pos);
            if (dSq <= rSq) callback(item, dSq);
          }
        }
      }
    }
  }
}

/**
 * Sample 3D sunlight attractors arranged into multi-lobe organic foliage clouds
 * matching the species' botanical silhouette (with natural sky gaps between pads).
 */
function sampleCrownAttractors(params, rng) {
  const { height, trunkRatio, crown } = params;
  const crownBase = height * Math.max(0.20, trunkRatio - 0.04);
  const crownH = height - crownBase;
  const crownR = crownH * crown.widthRatio * 0.54;
  const centerY = crownBase + crownH * 0.52;

  // Build organic multi-lobe sub-crown clouds so the tree has sculptural foliage
  // pads and authentic negative-space breathing room rather than a smooth ball.
  const lobes = [];
  const lobeCount = crown.lobeCount ?? 8;
  const phase = rng.range(0, Math.PI * 2);

  // One apical summit lobe + surrounding asymmetrical lobes.
  lobes.push({
    center: new THREE.Vector3(
      rng.signed() * crownR * 0.14 * crown.asymmetry,
      crownBase + crownH * (crown.shape === 'spreading_umbrella' ? 0.80 : 0.84),
      rng.signed() * crownR * 0.14 * crown.asymmetry,
    ),
    rx: crownR * (crown.shape === 'cathedral_vase' ? 0.62 : 0.48),
    ry: crownH * 0.28,
    rz: crownR * (crown.shape === 'cathedral_vase' ? 0.62 : 0.48),
  });

  for (let i = 0; i < lobeCount - 1; i++) {
    const frac = (i + rng.range(0.15, 0.85)) / (lobeCount - 1);
    const az = phase + GOLDEN_ANGLE * i + rng.signed() * 0.35;
    let hNorm, radialFrac, lobeRx, lobeRy;
    switch (crown.shape) {
      case 'cathedral_vase':
        // High sweeping wide top umbrella tapering down to vase neck.
        hNorm = 0.42 + 0.48 * Math.pow(frac, 0.65);
        radialFrac = (0.38 + 0.62 * Math.pow(hNorm, 0.9)) * rng.range(0.84, 1.12);
        lobeRx = crownR * rng.range(0.42, 0.56);
        lobeRy = crownH * rng.range(0.24, 0.34);
        break;
      case 'spreading_umbrella':
        // Broad layered horizontal sakura/cherry blossom pads.
        hNorm = 0.24 + 0.58 * frac;
        radialFrac = (0.48 + 0.52 * Math.sin(Math.PI * Math.min(1, hNorm * 1.05))) * rng.range(0.84, 1.14);
        lobeRx = crownR * rng.range(0.44, 0.58);
        lobeRy = crownH * rng.range(0.22, 0.30);
        break;
      case 'pyramidal_tiered':
        // Ginkgo: wider lower/mid tiers tapering to an irregular spire.
        hNorm = 0.18 + 0.72 * frac;
        radialFrac = (0.88 - 0.58 * hNorm) * rng.range(0.78, 1.14);
        lobeRx = crownR * rng.range(0.42, 0.58) * (1.1 - 0.45 * hNorm);
        lobeRy = crownH * rng.range(0.22, 0.32);
        break;
      case 'airy_oval':
      case 'columnar_oval':
        // Birch & Aspen: taller airy tiered oval.
        hNorm = 0.18 + 0.70 * frac;
        radialFrac = (0.35 + 0.58 * Math.sin(Math.PI * hNorm)) * rng.range(0.78, 1.12);
        lobeRx = crownR * rng.range(0.48, 0.64);
        lobeRy = crownH * rng.range(0.24, 0.36);
        break;
      case 'weeping_dome':
        // Willow: wide arched upper scaffold dome from which curtains drop.
        hNorm = 0.34 + 0.52 * frac;
        radialFrac = (0.46 + 0.54 * Math.sin(Math.PI * Math.min(1, hNorm))) * rng.range(0.84, 1.12);
        lobeRx = crownR * rng.range(0.42, 0.56);
        lobeRy = crownH * rng.range(0.24, 0.32);
        break;
      case 'broad_dome':
      case 'rounded_oval':
      default:
        // Classic Oak / Maple / Ash / Sycamore billowing multi-pad dome.
        hNorm = 0.22 + 0.64 * frac;
        radialFrac = (0.42 + 0.56 * Math.sin(Math.PI * Math.min(0.95, hNorm * 1.08))) * rng.range(0.82, 1.14);
        lobeRx = crownR * rng.range(0.42, 0.56);
        lobeRy = crownH * rng.range(0.24, 0.35);
        break;
    }

    const r = crownR * radialFrac * 0.62;
    lobes.push({
      center: new THREE.Vector3(
        Math.cos(az) * r * (1 + crown.asymmetry * rng.signed()),
        crownBase + crownH * hNorm,
        Math.sin(az) * r * (1 + crown.asymmetry * rng.signed()),
      ),
      rx: lobeRx,
      ry: lobeRy,
      rz: lobeRx * rng.range(0.86, 1.14),
    });
  }

  // Add 2 interior core lobes in the heart of the crown so space colonization
  // naturally weaves living branches & foliage through the middle (no hollow donut!).
  for (let ic = 0; ic < 2; ic++) {
    const az = phase + ic * Math.PI + rng.signed() * 0.6;
    const hNorm = ic === 0 ? 0.42 : 0.64;
    const r = crownR * rng.range(0.08, 0.24);
    lobes.push({
      center: new THREE.Vector3(
        Math.cos(az) * r,
        crownBase + crownH * hNorm,
        Math.sin(az) * r,
      ),
      rx: crownR * rng.range(0.36, 0.48),
      ry: crownH * rng.range(0.22, 0.30),
      rz: crownR * rng.range(0.36, 0.48),
      isInnerCore: true,
    });
  }

  const attractors = [];
  const count = crown.attractorCount ?? 1800;
  const tightness = crown.padTightness ?? 0.58;
  for (let i = 0; i < count; i++) {
    const lobe = lobes[i % lobes.length];
    // Mix ~32% volume-filling interior attractors with ~68% outer-pad attractors
    // so the mid-crown develops rich interior branchlets & shade foliage alongside outer pads.
    const u = rng.next();
    const cosTheta = rng.range(-1, 1);
    const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
    const phi = rng.range(0, Math.PI * 2);
    const isCoreSample = lobe.isInnerCore || (i % 3 === 0);
    const shell = isCoreSample
      ? Math.pow(u, 0.58)
      : Math.pow(u, 1 / (2.0 + tightness * 1.2));
    const x = lobe.center.x + sinTheta * Math.cos(phi) * lobe.rx * shell;
    const y = lobe.center.y + cosTheta * lobe.ry * shell;
    const z = lobe.center.z + sinTheta * Math.sin(phi) * lobe.rz * shell;

    // Keep only the bare lower trunk fork clear while letting the mid-crown fill richly.
    const radial = Math.hypot(x, z);
    if (y < crownBase * 0.90) continue;
    if (y < crownBase + crownH * 0.16 && radial < crownR * 0.14) continue;
    // Slight 3D organic silhouette perturbation so edges read organic.
    const warp = (fbm3D(x * 0.35, y * 0.35, z * 0.35, params.seed ^ 0x41c6, 2) - 0.5) * crownR * 0.16;
    attractors.push({
      pos: new THREE.Vector3(x + warp, Math.max(crownBase * 0.85, y + warp * 0.5), z - warp * 0.7),
      alive: true,
    });
  }

  return {
    attractors,
    crownBase,
    crownHeight: crownH,
    crownRadius: crownR,
    centerY,
    lobes,
  };
}

/**
 * Grow the full biological tree skeleton:
 *  1) Architectural trunk & primary scaffolds
 *  2) 3D Space Colonization crown filling
 *  3) Pendulous weeping shoots (Willow / Birch / Elm)
 *  4) Da Vinci pipe-model radii
 *  5) Buttress surface roots & weathered dead lower snags
 *  6) Smooth spline chains + weld-fork metadata + botanical leaf sites
 */
export function generateTreeSkeleton(params) {
  const rng = new RNG(params.seed);
  const g = params.growth;
  const crownData = sampleCrownAttractors(params, rng.fork(11));
  const { attractors, crownBase, crownHeight, crownRadius, lobes } = crownData;

  const nodes = [];
  const addNode = (parent, pos, dir, order, flags = {}) => {
    const node = {
      id: nodes.length,
      parentId: parent ? parent.id : -1,
      children: [],
      pos: pos.clone(),
      dir: dir.clone().normalize(),
      order,
      radius: g.tipRadius,
      leafLoad: 0,
      distFromRoot: parent ? parent.distFromRoot + parent.pos.distanceTo(pos) : 0,
      isTrunk: Boolean(flags.isTrunk),
      isScaffold: Boolean(flags.isScaffold),
      isWeeping: Boolean(flags.isWeeping),
      isInnerTwig: Boolean(flags.isInnerTwig),
      isRoot: Boolean(flags.isRoot),
      isSnag: Boolean(flags.isSnag),
      age: flags.age ?? 0,
      home: flags.home ?? dir.clone().normalize(),
    };
    nodes.push(node);
    if (parent) parent.children.push(node.id);
    return node;
  };

  // =========================================================================
  // STAGE 1: Architectural Trunk & Primary Scaffold Armature
  // =========================================================================
  const trunkTopY = params.height * params.trunkRatio;
  const trunkSteps = Math.max(12, Math.round(trunkTopY / Math.max(0.24, g.stepLength * 0.68)));
  const trunkStepLen = trunkTopY / trunkSteps;
  const leanAz = rng.range(0, Math.PI * 2);
  const leanVec = new THREE.Vector3(Math.cos(leanAz), 0, Math.sin(leanAz)).multiplyScalar(params.trunkLean);
  const curl = { x: 0, y: 0, z: 0 };

  let cur = addNode(null, new THREE.Vector3(0, 0, 0), UP, 0, { isTrunk: true });
  const trunkNodes = [cur];
  const trunkDir = UP.clone().add(leanVec).normalize();

  for (let i = 1; i <= trunkSteps; i++) {
    const t = i / trunkSteps;
    curlNoise3D(cur.pos.x * 0.35, cur.pos.y * 0.28, cur.pos.z * 0.35, params.seed ^ 0x101, curl);
    const stepDir = trunkDir.clone();
    // Subtle natural S-sweep along the bole, gently straightening toward the main fork.
    const sway = params.trunkSinuosity * (0.4 + 0.6 * Math.sin(Math.PI * t));
    stepDir.x += curl.x * sway * 0.36 - leanVec.x * t * 0.45;
    stepDir.z += curl.z * sway * 0.36 - leanVec.z * t * 0.45;
    stepDir.y = Math.max(0.75, stepDir.y);
    stepDir.normalize();
    const nextPos = cur.pos.clone().addScaledVector(stepDir, trunkStepLen);
    cur = addNode(cur, nextPos, stepDir, 0, { isTrunk: true });
    trunkNodes.push(cur);
  }

  // Excurrent trees (Birch, Ginkgo, Aspen) continue a central leader higher into the crown.
  const isExcurrent = g.forkStyle === 'excurrent';
  const leaderNodes = [...trunkNodes];
  if (isExcurrent) {
    const leaderTop = params.height * 0.84;
    const leaderSteps = Math.max(6, Math.round((leaderTop - trunkTopY) / (g.stepLength * 1.1)));
    const lStepLen = (leaderTop - trunkTopY) / leaderSteps;
    let lCur = cur;
    for (let i = 1; i <= leaderSteps; i++) {
      const t = i / leaderSteps;
      curlNoise3D(lCur.pos.x * 0.4, lCur.pos.y * 0.3, lCur.pos.z * 0.4, params.seed ^ 0x202, curl);
      const lDir = lCur.dir.clone()
        .lerp(UP, 0.35)
        .add(new THREE.Vector3(curl.x * 0.14, 0, curl.z * 0.14))
        .normalize();
      lCur = addNode(lCur, lCur.pos.clone().addScaledVector(lDir, lStepLen), lDir, 0, { isTrunk: true });
      leaderNodes.push(lCur);
    }
  }

  // Grow curved primary scaffold arms reaching into the lower/mid crown lobes so
  // space colonization builds on an authentic botanical skeleton.
  const scaffoldCount = g.primaryCount;
  const azBase = rng.range(0, Math.PI * 2);
  const scaffoldLength = Math.min(crownRadius * 0.72, params.height * (isExcurrent ? 0.24 : 0.34));
  const scaffoldSteps = Math.max(4, Math.round(scaffoldLength / g.stepLength));

  for (let s = 0; s < scaffoldCount; s++) {
    let host;
    let az;
    // Dichotomous / vase / weeping: primary scaffolds diverge in a real botanical
    // bouquet from the upper trunk (no vertical pole + 90-degree ladder rungs).
    if (isExcurrent) {
      const frac = 0.28 + 0.62 * ((s + rng.range(0.15, 0.85)) / scaffoldCount);
      const idx = Math.min(leaderNodes.length - 2, Math.max(Math.floor(trunkNodes.length * 0.85), Math.floor(frac * leaderNodes.length)));
      host = leaderNodes[idx];
      az = azBase + GOLDEN_ANGLE * s + rng.signed() * 0.32;
    } else if (g.forkStyle === 'opposite' && s < scaffoldCount - 1) {
      // Opposite / sub-opposite scaffold pairs near upper trunk.
      const pairIdx = Math.floor(s / 2);
      const pairCount = Math.ceil(scaffoldCount / 2);
      const tTrunk = 0.78 + 0.22 * (pairIdx / Math.max(1, pairCount - 1));
      host = trunkNodes[Math.min(trunkNodes.length - 1, Math.max(2, Math.round(tTrunk * (trunkNodes.length - 1))))];
      az = azBase + pairIdx * (Math.PI * 0.55) + (s % 2) * Math.PI + rng.signed() * 0.24;
    } else {
      // Top 3 co-leaders fan cleanly from the trunk apex; remaining lower scaffolds
      // emerge slightly below at natural acute fork angles.
      if (s < 3) {
        host = trunkNodes[trunkNodes.length - 1];
        az = azBase + (s * Math.PI * 2) / 3 + rng.signed() * 0.32;
      } else {
        const tTrunk = rng.range(0.76, 0.96);
        host = trunkNodes[Math.min(trunkNodes.length - 1, Math.max(2, Math.round(tTrunk * (trunkNodes.length - 1))))];
        az = azBase + GOLDEN_ANGLE * s + rng.signed() * 0.35;
      }
    }

    const [pMin, pMax] = g.primaryPitch;
    const pitch = s < 3 && !isExcurrent ? rng.range(pMin * 0.84, (pMin + pMax) * 0.68) : rng.range(pMin, pMax);
    const armDir = new THREE.Vector3(
      Math.sin(pitch) * Math.cos(az),
      Math.cos(pitch),
      Math.sin(pitch) * Math.sin(az),
    ).normalize();

    const armSteps = Math.max(3, Math.round(scaffoldSteps * rng.range(0.76, 1.15) * (isExcurrent ? (1.15 - 0.55 * (s / scaffoldCount)) : 1)));
    let pCur = host;
    let curDir = armDir.clone();

    for (let k = 0; k < armSteps; k++) {
      const f = (k + 1) / armSteps;
      curlNoise3D(pCur.pos.x * 0.42, pCur.pos.y * 0.42, pCur.pos.z * 0.42, params.seed ^ (0x300 + s * 31), curl);
      // Graceful outward bow then upward sweep toward overhead light (or cathedral arch for elm).
      curDir.x += curl.x * g.curlStrength * 0.42;
      curDir.z += curl.z * g.curlStrength * 0.42;
      curDir.y += (g.forkStyle === 'vase' ? (0.14 - 0.24 * f) : (g.phototropism * (0.35 + 0.85 * f) - g.gravitropism * 0.4));
      curDir.y = Math.max(0.10, curDir.y);
      curDir.normalize();
      const nextPos = pCur.pos.clone().addScaledVector(curDir, g.stepLength * 1.05);
      pCur = addNode(pCur, nextPos, curDir, 1, { isScaffold: true });
    }
  }

  // =========================================================================
  // STAGE 2: 3D Space Colonization (Self-Organizing Bud Competition)
  // =========================================================================
  const grid = new SpatialGrid(g.influenceRadius * 0.55);
  // Only scaffold/crown nodes participate in space colonization so the lower
  // bole stays clean (and deliquescent trunks don't sprout 90° ladder rungs).
  const activeNodes = [];
  for (const n of nodes) {
    if (n.order >= 1 || (isExcurrent && n.pos.y >= crownBase * 0.96)) {
      grid.insert(n, n.pos);
      activeNodes.push(n);
    }
  }

  const influenceSq = g.influenceRadius * g.influenceRadius;
  const killSq = g.killRadius * g.killRadius;
  const maxNodes = 2600;
  const accMap = new Map();
  // The crown's axis: the leader where there is one, else straight up from the main fork.
  const axisAt = (y) => {
    let i = leaderNodes.length - 1;
    while (i > 0 && leaderNodes[i].pos.y > y) i--;
    return leaderNodes[i].pos;
  };
  /** Keeps a heading from hanging or pointing back to the trunk. Returns false if it cannot. */
  const keepOutward = (dir, pos) => {
    if (dir.y < SHOOT.hang) dir.y = SHOOT.hang;
    const axis = axisAt(pos.y);
    const x = pos.x - axis.x;
    const z = pos.z - axis.z;
    const r = Math.hypot(x, z);
    if (r > 0.5) {
      const out = (dir.x * x + dir.z * z) / r;
      if (out < -0.6) return false;
      if (out < SHOOT.inward) {
        dir.x += (SHOOT.inward - out) * x / r;
        dir.z += (SHOOT.inward - out) * z / r;
      }
    }
    dir.normalize();
    return true;
  };
  const tmpDir = new THREE.Vector3();

  for (let iter = 0; iter < g.maxIterations && nodes.length < maxNodes; iter++) {
    accMap.clear();
    let aliveCount = 0;

    for (let a = 0; a < attractors.length; a++) {
      const att = attractors[a];
      if (!att.alive) continue;
      let bestNode = null;
      let bestDistSq = influenceSq;
      grid.queryRadius(att.pos, g.influenceRadius, (node, dSq) => {
        if (dSq >= bestDistSq) return;
        // Light beside or behind a shoot belongs to another one, unless it is reached already.
        if (dSq > killSq && tmpDir.subVectors(att.pos, node.pos).dot(node.dir) < SHOOT.ahead * Math.sqrt(dSq)) return;
        bestDistSq = dSq;
        bestNode = node;
      });
      if (!bestNode) continue;
      if (bestDistSq <= killSq) {
        att.alive = false;
        continue;
      }
      aliveCount++;
      let acc = accMap.get(bestNode.id);
      if (!acc) {
        acc = { node: bestNode, sum: new THREE.Vector3(), count: 0 };
        accMap.set(bestNode.id, acc);
      }
      tmpDir.subVectors(att.pos, bestNode.pos).normalize();
      acc.sum.add(tmpDir);
      acc.count++;
    }

    if (aliveCount === 0 || accMap.size === 0) break;

    let spawned = 0;
    for (const { node, sum } of accMap.values()) {
      if (nodes.length >= maxNodes) break;
      if (node.children.length >= 3) continue;

      const avgDir = sum.normalize();
      // Blend space-colonization vector with parent inertia + 3D curl noise + tropism
      // so shoots curve fluidly instead of zig-zagging or shooting laser-straight.
      const inertia = node.children.length === 0 ? 0.42 : 0.14;
      const newDir = avgDir.clone().multiplyScalar(1 - inertia).addScaledVector(node.dir, inertia);

      curlNoise3D(node.pos.x * 0.65, node.pos.y * 0.65, node.pos.z * 0.65, params.seed ^ (iter * 97 + node.id), curl);
      newDir.x += curl.x * g.curlStrength * 0.34;
      newDir.y += curl.y * g.curlStrength * 0.20 + g.phototropism * 0.14 - g.gravitropism * 0.16;
      newDir.z += curl.z * g.curlStrength * 0.34;

      newDir.normalize();
      const leads = node.children.length === 0;
      if (leads) {
        limitAngle(newDir, node.dir, SHOOT.turn);
        limitAngle(newDir, node.home, SHOOT.stray);
      } else {
        // A side shoot leaves at an angle of its own, on the side where it found light.
        const side = newDir.clone().addScaledVector(node.dir, -newDir.dot(node.dir));
        if (side.lengthSq() < 0.01) continue;
        const angle = rng.range(...SHOOT.fork);
        newDir.copy(node.dir).multiplyScalar(Math.cos(angle)).addScaledVector(side.normalize(), Math.sin(angle));
      }
      if (!keepOutward(newDir, node.pos)) continue;

      // Prevent duplicating an existing child heading on the same node.
      let tooClose = false;
      for (const cid of node.children) {
        if (nodes[cid].dir.dot(newDir) > 0.88) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const childOrder = node.children.length === 0 ? node.order : Math.min(g.maxBranchOrder, node.order + 1);
      const step = g.stepLength * (childOrder >= 3 ? 0.84 : 1.0) * rng.range(0.88, 1.12);
      const nextPos = node.pos.clone().addScaledVector(newDir, step);
      if (nextPos.y < Math.max(0.75, crownBase * 0.68)) continue;

      const child = addNode(node, nextPos, newDir, childOrder, leads ? { home: node.home } : {});
      grid.insert(child, child.pos);
      spawned++;

      // For strictly opposite species (Maple, Ash), occasionally mirror a young
      // lateral fork on the opposite side of the node.
      if (g.forkStyle === 'opposite' && node.children.length === 2 && childOrder >= 2 && rng.next() < 0.42 && nodes.length < maxNodes) {
        // The other bud of the pair: the same angle on the opposite side.
        const oppDir = node.dir.clone().multiplyScalar(2 * newDir.dot(node.dir)).sub(newDir).normalize();
        if (keepOutward(oppDir, node.pos)) {
          const oppPos = node.pos.clone().addScaledVector(oppDir, step * rng.range(0.78, 0.96));
          if (oppPos.y >= crownBase * 0.72) {
            const oppChild = addNode(node, oppPos, oppDir, childOrder);
            grid.insert(oppChild, oppChild.pos);
            spawned++;
          }
        }
      }
    }
    if (spawned === 0) break;
  }

  // A bare whip that outgrew the crown on its own ends a few steps after its last fork.
  for (const tip of nodes) {
    if (tip.children.length || tip.order < 1) continue;
    const whip = [tip];
    while (whip.at(-1).parentId >= 0 && nodes[whip.at(-1).parentId].children.length === 1) whip.push(nodes[whip.at(-1).parentId]);
    if (whip.length <= SHOOT.whip || whip.at(-1).isTrunk) continue;
    whip[whip.length - SHOOT.whip].children.length = 0;
    for (const node of whip.slice(0, whip.length - SHOOT.whip)) node.isCut = true;
  }

  // =========================================================================
  // STAGE 2b: Pendulous Outer Curtains (Weeping Willow, Silver Birch, Elm)
  // =========================================================================
  if (g.weepingStrength > 0) {
    const tips = nodes.filter(n => !n.isCut && n.children.length === 0 && n.order >= 1 && n.pos.y > crownBase * 0.9);
    const isFullWillow = g.forkStyle === 'weeping';
    for (const tip of tips) {
      if (isFullWillow ? rng.next() > 0.64 : rng.next() > g.weepingStrength * 0.85) continue;
      const whipCount = 1;
      for (let w = 0; w < whipCount; w++) {
        const [minLen, maxLen] = g.curtainLength ?? [0.65, 1.45];
        const totalLen = rng.range(minLen, maxLen) * (isFullWillow ? 1 : g.weepingStrength * 1.4);
        const wStep = isFullWillow ? 0.52 : 0.30;
        const steps = Math.max(3, Math.round(totalLen / wStep));
        let wCur = tip;
        const outward = new THREE.Vector3(tip.pos.x, 0, tip.pos.z);
        if (outward.lengthSq() < 1e-4) outward.set(rng.signed(), 0, rng.signed());
        outward.normalize();
        const wDir = tip.dir.clone().addScaledVector(outward, 0.35).add(new THREE.Vector3(rng.signed() * 0.25, 0.08, rng.signed() * 0.25)).normalize();
        for (let k = 0; k < steps; k++) {
          const frac = (k + 1) / steps;
          const downPull = isFullWillow ? (0.38 + 0.95 * frac) : (0.28 + 0.55 * frac);
          wDir.y -= downPull * 0.55;
          wDir.x += rng.signed() * 0.08;
          wDir.z += rng.signed() * 0.08;
          wDir.normalize();
          const nextPos = wCur.pos.clone().addScaledVector(wDir, wStep);
          if (nextPos.y < (isFullWillow ? 0.55 : 1.4)) break;
          wCur = addNode(wCur, nextPos, wDir, Math.min(g.maxBranchOrder, tip.order + 1), { isWeeping: true });
        }
      }
    }
  }

  // Prune short barren epicormic thorn stubs (1-segment spikes) ONLY on the very
  // lowest trunk collar so primary limbs fork cleanly while mid-crown twigs thrive.
  const subSize = new Int32Array(nodes.length);
  for (let i = nodes.length - 1; i >= 0; i--) {
    let cnt = 1;
    for (const cid of nodes[i].children) cnt += subSize[cid];
    subSize[i] = cnt;
  }
  for (const n of nodes) {
    if (n.order <= 1 && n.pos.y < crownBase + crownHeight * 0.22 && n.children.length >= 2) {
      n.children = n.children.filter(cid => {
        const c = nodes[cid];
        if (c.isWeeping || c.isScaffold || c.isTrunk) return true;
        return subSize[cid] >= 2;
      });
    }
  }

  // =========================================================================
  // STAGE 2c: Inner-Crown Lateral Twiglets (Shade Foliage Framework)
  // Real deciduous trees sprout fine curved lateral shoots along mid/upper
  // scaffolds in the heart of the crown to carry larger shade leaves.
  // =========================================================================
  const innerRng = rng.fork(613);
  const innerHosts = [];
  for (const n of nodes) {
    if (n.isRoot || n.isSnag || n.isWeeping || n.isCut) continue;
    if (n.pos.y < crownBase + crownHeight * 0.14) continue;
    if (n.order < 1 || n.order > 2) continue;
    const radDist = Math.hypot(n.pos.x, n.pos.z);
    if (radDist > crownRadius * 0.78) continue;
    if (n.children.length >= 3) continue;
    innerHosts.push(n);
  }
  // Shuffle deterministically & sprout ~40-58 curved interior lateral shoots
  for (let i = innerHosts.length - 1; i > 0; i--) {
    const j = innerRng.int(0, i);
    const tmp = innerHosts[i]; innerHosts[i] = innerHosts[j]; innerHosts[j] = tmp;
  }
  const desiredInnerTwigs = Math.min(innerHosts.length, 54);
  const twigStep = Math.max(0.24, g.stepLength * 0.72);
  for (let i = 0; i < desiredInnerTwigs && nodes.length < maxNodes + 240; i++) {
    const host = innerHosts[i];
    const sideAxis = new THREE.Vector3().crossVectors(host.dir, UP);
    if (sideAxis.lengthSq() < 1e-4) sideAxis.set(1, 0, 0);
    sideAxis.normalize();
    const sideSign = i % 2 === 0 ? 1 : -1;
    const shootDir = host.dir.clone().multiplyScalar(0.62)
      .addScaledVector(sideAxis, sideSign * innerRng.range(0.32, 0.62))
      .add(new THREE.Vector3(innerRng.signed() * 0.18, innerRng.range(0.08, 0.34), innerRng.signed() * 0.18))
      .normalize();
    if (!keepOutward(shootDir, host.pos)) continue;

    // Avoid overlapping an existing child on this node
    let clash = false;
    for (const cid of host.children) {
      if (nodes[cid].dir.dot(shootDir) > 0.86) { clash = true; break; }
    }
    if (clash) continue;

    const segs = innerRng.int(2, 4);
    let curN = host;
    const curDir = shootDir.clone();
    const twigOrder = Math.min(g.maxBranchOrder, Math.max(2, host.order + 1));
    for (let k = 0; k < segs; k++) {
      curlNoise3D(curN.pos.x * 0.8, curN.pos.y * 0.8, curN.pos.z * 0.8, params.seed ^ (0x910 + i * 17 + k), curl);
      curDir.x += curl.x * 0.24;
      curDir.y += 0.10 + curl.y * 0.16;
      curDir.z += curl.z * 0.24;
      curDir.normalize();
      const nextPos = curN.pos.clone().addScaledVector(curDir, twigStep * innerRng.range(0.82, 1.15));
      if (nextPos.y < crownBase * 0.90) break;
      curN = addNode(curN, nextPos, curDir, twigOrder, { isInnerTwig: true });
    }
  }

  // =========================================================================
  // STAGE 3: Leonardo da Vinci Pipe Model (r^p = sum(r_child^p))
  // =========================================================================
  const pExp = g.pipeExponent ?? 2.48;
  // Post-order traversal (children always have higher index than parents).
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.children.length === 0) {
      n.leafLoad = 1;
      n.radius = g.tipRadius * (n.isWeeping ? 0.72 : 1.0);
    } else {
      let sumPow = 0;
      let load = 0;
      for (const cid of n.children) {
        const c = nodes[cid];
        sumPow += Math.pow(c.radius, pExp);
        load += c.leafLoad;
      }
      n.leafLoad = load;
      n.radius = Math.pow(sumPow, 1 / pExp);
      // Slight gentle thickening on lower bole for realistic structural mass.
      if (n.isTrunk && n.pos.y < trunkTopY) {
        const boleFrac = 1 - Math.min(1, n.pos.y / Math.max(0.5, trunkTopY));
        n.radius *= 1 + 0.16 * boleFrac * boleFrac;
      }
    }
  }

  // Normalize overall wood scale so trunk base radius matches real botanical proportions
  // (~height / 24..34 depending on species baseRadiusScale).
  const targetBaseR = (params.height / 28.0) * (g.baseRadiusScale ?? 1.0);
  const rootR = Math.max(0.02, nodes[0].radius);
  const radScale = THREE.MathUtils.clamp(targetBaseR / rootR, 0.65, 1.85);
  for (const n of nodes) {
    n.radius = Math.max(0.0045, n.radius * radScale);
  }
  const trunkBaseRadius = nodes[0].radius;

  // =========================================================================
  // STAGE 4: Decompose Graph into Smooth Continuous Spline Chains + Forks
  // =========================================================================
  const chains = [];
  const nodeToChain = new Map();

  function buildChain(startNode, parentChainId, parentChainDist, parentRadiusAtJoin, parentAxisAtJoin, isMajorFork, parentAnchorPos = null) {
    const chainNodes = [];
    let curNode = startNode;
    // If this chain branches off a parent, start cleanly at the parent's SMOOTHED section position
    // so zero floating branch gaps can ever occur at curved bends!
    if (startNode.parentId >= 0) {
      chainNodes.push(nodes[startNode.parentId]);
    }
    while (curNode) {
      chainNodes.push(curNode);
      if (curNode.children.length === 0) break;
      // The branch goes on in the child that is heaviest and straightest ahead.
      let bestChild = null;
      let bestScore = -1;
      for (const cid of curNode.children) {
        const cand = nodes[cid];
        const score = cand.radius * (0.3 + 0.7 * Math.max(0, cand.dir.dot(curNode.dir)) ** 2);
        if (score > bestScore) {
          bestScore = score;
          bestChild = cand;
        }
      }
      curNode = bestChild;
    }

    const chainId = chains.length;
    const rawPts = chainNodes.map((n, idx) => (idx === 0 && parentAnchorPos) ? parentAnchorPos.clone() : n.pos.clone());
    // Use the child's own base radius (not the parent trunk's!) at the anchor index 0
    // so side limbs nest cleanly inside the parent and flare organically through the collar.
    const rawRads = chainNodes.map((n, idx) => {
      if (idx === 0 && startNode.parentId >= 0) {
        return Math.min(n.radius * 0.92, startNode.radius * 1.10);
      }
      return n.radius;
    });

    // Smooth centerline with a 2-pass Chaikin-like corner softening (keeping endpoints fixed)
    // so space-colonization segments turn into silky organic natural wood curves.
    const smoothPts = rawPts.map(p => p.clone());
    for (let pass = 0; pass < 2; pass++) {
      const prev = smoothPts.map(p => p.clone());
      for (let i = 1; i < smoothPts.length - 1; i++) {
        smoothPts[i].copy(prev[i - 1]).multiplyScalar(0.22)
          .addScaledVector(prev[i], 0.56)
          .addScaledVector(prev[i + 1], 0.22);
      }
    }

    // Compute cumulative arc length & smooth tangents.
    const sections = [];
    let dist = 0;
    for (let i = 0; i < smoothPts.length; i++) {
      if (i > 0) dist += smoothPts[i].distanceTo(smoothPts[i - 1]);
      const pBefore = smoothPts[Math.max(0, i - 1)];
      const pAfter = smoothPts[Math.min(smoothPts.length - 1, i + 1)];
      const tangent = pAfter.clone().sub(pBefore);
      if (tangent.lengthSq() < 1e-8) tangent.copy(chainNodes[i].dir);
      else tangent.normalize();
      // Gently taper very final tip toward a living shoot bud.
      const rad = (i === smoothPts.length - 1 && chainNodes[i].children.length === 0)
        ? Math.min(rawRads[i], 0.004)
        : rawRads[i];
      sections.push({
        pos: smoothPts[i],
        tangent,
        radius: rad,
        distance: dist,
        nodeId: chainNodes[i].id,
      });
    }

    const chain = {
      id: chainId,
      parentChainId,
      parentChainDist,
      parentRadiusAtJoin,
      parentAxisAtJoin,
      isMajorFork,
      isTrunk: startNode.id === 0,
      isRoot: false,
      isSnag: false,
      isWeeping: startNode.isWeeping,
      isInnerTwig: Boolean(startNode.isInnerTwig),
      order: startNode.order,
      baseRadius: sections[0].radius,
      length: dist,
      sections,
      junctions: [],
      pinnedIndices: [],
      weldForks: [],
    };
    chains.push(chain);

    for (let i = 0; i < chainNodes.length; i++) {
      if (!nodeToChain.has(chainNodes[i].id)) {
        nodeToChain.set(chainNodes[i].id, { chain, sectionIndex: i });
      }
    }

    // Recurse on all non-continuation side children of this chain (skip index 0
    // when it is the shared parent anchor node already owned by the parent chain).
    const firstOwned = startNode.parentId >= 0 ? 1 : 0;
    for (let i = firstOwned; i < chainNodes.length; i++) {
      const n = chainNodes[i];
      const nextInChain = i + 1 < chainNodes.length ? chainNodes[i + 1].id : -1;
      for (const cid of n.children) {
        if (cid === nextInChain) continue;
        const childNode = nodes[cid];
        const sec = sections[i];
        chain.pinnedIndices.push(i);
        const ratio = childNode.radius / Math.max(0.01, sec.radius);
        // Thick forks on trunk/primary scaffolds get true welded saddle metadata!
        const major = (chain.isTrunk || chain.order <= 1) && sec.radius > 0.06 && ratio >= 0.42;
        const childDir = childNode.pos.clone().sub(sec.pos).normalize();
        const childChain = buildChain(childNode, chainId, sec.distance, sec.radius, sec.tangent.clone(), major, sec.pos);
        if (sec.radius > 0.035 && childNode.radius > 0.018) {
          chain.junctions.push({
            t: dist > 1e-4 ? sec.distance / dist : 0,
            dist: sec.distance,
            sectionIndex: i,
            worldDir: childDir,
            childRadius: childNode.radius,
            ratio: Math.min(1, ratio),
            isMajor: major,
            childChainId: childChain.id,
          });
        }
      }
    }
    return chain;
  }

  buildChain(nodes[0], -1, 0, 0, UP.clone(), false);

  // Buds on thin wood. They have their own random stream, and without them the tree stays as it was.
  const twigBends = THREE.MathUtils.clamp(g.twigBends ?? 0, 0, 1);
  const fineTwigs = THREE.MathUtils.clamp(g.fineTwigs ?? 0, 0, 1);
  // Where the trunk line gets thin. Taken before the buds are laid, which adds sections.
  const trunkLine = chains.find(chain => chain.isTrunk).sections;
  const trunkThick = Math.max(0, trunkLine.findLastIndex(sec => sec.radius >= TWIG_RADIUS));
  const trunkThickEnd = trunkLine[trunkThick].distance;
  const trunkThickShare = trunkThick / (trunkLine.length - 1);
  const buds = twigBends > 0 || fineTwigs > 0
    ? bendTwigs({ chains, nodes, bends: twigBends, rng: rng.fork(821) }) : null;

  // =========================================================================
  // STAGE 5: Grounded Fluted Buttress Surface Roots + Dead Lower Snags
  // =========================================================================
  const rootRng = rng.fork(701);
  const fluteCount = params.buttressFlutes ?? 5;
  const rootPhase = (params.seed % 571) * 0.11;
  const rootCount = fluteCount + rootRng.int(0, 1);
  const rootTs = [0, 0.14, 0.32, 0.52, 0.72, 0.88, 1.0];
  const rootHeights = [0.46, 0.24, 0.09, 0.01, -0.06, -0.16, -0.32];
  const rootTapers = [1.0, 0.84, 0.64, 0.44, 0.26, 0.12, 0.025];

  for (let i = 0; i < rootCount; i++) {
    const az = -rootPhase / Math.max(1, fluteCount) + (Math.PI * 2 * (i + rootRng.range(-0.12, 0.12))) / rootCount;
    const dir = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    const rLen = trunkBaseRadius * (params.rootSpread ?? 2.5) * rootRng.range(0.82, 1.24);
    const rRad = trunkBaseRadius * rootRng.range(0.38, 0.54);
    const bend = rootRng.range(-0.24, 0.24);
    const pts = rootTs.map((t, j) => new THREE.Vector3(0, 0, 0)
      .addScaledVector(dir, trunkBaseRadius * 0.24 + rLen * t)
      .addScaledVector(side, bend * rLen * Math.sin(Math.PI * 0.8 * t) * t)
      .addScaledVector(UP, trunkBaseRadius * rootHeights[j]));
    let d = 0;
    const sections = pts.map((pos, j) => {
      if (j > 0) d += pos.distanceTo(pts[j - 1]);
      const a = pts[Math.max(0, j - 1)];
      const b = pts[Math.min(pts.length - 1, j + 1)];
      return {
        pos,
        tangent: b.clone().sub(a).normalize(),
        radius: rRad * rootTapers[j],
        distance: d,
        nodeId: -1,
      };
    });
    chains.push({
      id: chains.length,
      parentChainId: 0,
      parentChainDist: 0,
      parentRadiusAtJoin: trunkBaseRadius,
      parentAxisAtJoin: UP.clone(),
      isMajorFork: false,
      isTrunk: false,
      isRoot: true,
      isSnag: false,
      isWeeping: false,
      order: 1,
      baseRadius: rRad,
      length: d,
      sections,
      junctions: [],
      weldForks: [],
    });
  }

  // Dead lower snags on the bole. They are appended last and grown from their own random stream,
  // so branches and leaves do not depend on them.
  const snagStrength = THREE.MathUtils.clamp(params.bark.deadSnags ?? 0.45, 0, 1);
  if (snagStrength > 0) {
    const count = Math.max(1, Math.round(snagStrength * 5));
    for (const snag of placeSnags({ chains, trunkBaseRadius, params, count, rng: rng.fork(909) })) {
      chains.push({
        id: chains.length,
        parentChainId: 0,
        isMajorFork: false,
        isTrunk: false,
        isRoot: false,
        isSnag: true,
        isWeeping: false,
        order: 2,
        junctions: [],
        weldForks: [],
        ...snag,
      });
    }
  }

  // Fine bare twigs at the buds, appended last like the snags.
  if (fineTwigs > 0) {
    const twigs = growFineTwigs({
      chains, buds, amount: fineTwigs, bends: twigBends, opposite: params.foliage.phyllotaxis === 'opposite', rng: rng.fork(827),
    });
    for (const twig of twigs) {
      chains.push({
        id: chains.length,
        isMajorFork: false,
        isTrunk: false,
        isRoot: false,
        isSnag: false,
        isWeeping: false,
        isFineTwig: true,
        junctions: [],
        weldForks: [],
        ...twig,
      });
    }
  }

  // =========================================================================
  // STAGE 6: Botanical Leaf / Blossom Site Generation with True Phyllotaxis
  // =========================================================================
  const leafRng = rng.fork(1237);
  const f = params.foliage;
  // Density only scales the leaf nodes per shoot, and the branches are complete before this stage.
  const leafDensity = Number.isFinite(f.density) ? THREE.MathUtils.clamp(f.density, 0.5, 2.5) : 1;
  const leafSites = [];

  // Precompute crown center & max radius for accurate 3D canopy AO depth!
  const crownCenter = new THREE.Vector3(0, crownBase + crownHeight * 0.52, 0);
  const maxCrownSpan = Math.max(1.0, Math.hypot(crownRadius, crownHeight * 0.52));

  const makeLeafQuat = (axis, roll) => {
    const a = axis.clone().normalize();
    const side = new THREE.Vector3().crossVectors(a, UP);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize().applyAxisAngle(a, roll);
    const norm = new THREE.Vector3().crossVectors(side, a).normalize();
    const m = new THREE.Matrix4().makeBasis(side, a, norm);
    return new THREE.Quaternion().setFromRotationMatrix(m);
  };

  for (const chain of f.leafless ? [] : chains) {
    if (chain.isRoot || chain.isSnag || chain.isFineTwig) continue;
    // Leaves populate all outer twig zones (order >= 2, weeping curtains, and the
    // outer sunlit 45% of primary scaffolds so foliage pads coalesce richly).
    const isPrimaryOuter = chain.order === 1 && (chain.grownSections ?? chain.sections.length) >= 4;
    const isOuterChain = chain.isTrunk || chain.order >= 2 || chain.isWeeping || chain.isInnerTwig || isPrimaryOuter;
    if (!isOuterChain) continue;

    const secs = chain.sections;
    if (secs.length < 2) continue;
    // The trunk line ends in a shoot at the top of the crown, which has leaves on its thin end only.
    if (chain.isTrunk && trunkThickShare === 1) continue;
    const leafyLength = chain.isTrunk ? chain.length - trunkThickEnd : chain.length;
    const startFrac = chain.isTrunk
      ? (buds?.has(chain.id) ? trunkThickEnd / chain.length : trunkThickShare)
      : chain.isWeeping ? 0.10
      : chain.isInnerTwig ? 0.14
      : isPrimaryOuter ? 0.36
      : Math.max(0.14, 1 - (f.branchLeafCoverage ?? 0.62));
    const shootTone = leafRng.next();
    const lenFactor = chain.isInnerTwig ? 1.32
      : isPrimaryOuter ? 1.18
      : (1.05 + 0.72 * Math.min(1.6, leafyLength / 1.1));
    const sitesCount = Math.max(8, Math.round(f.leavesPerTip * (chain.isWeeping ? 2.15 : 2.10) * lenFactor));
    const phase = leafRng.range(0, Math.PI * 2);

    const sampleChain = (u) => {
      // Sections stand closer where a branch has buds, so its leaves go by distance.
      if (buds?.has(chain.id)) return sampleSections(secs, THREE.MathUtils.clamp(u, 0, 1) * chain.length);
      const p = THREE.MathUtils.clamp(u, 0, 1) * (secs.length - 1);
      const idx = Math.floor(p);
      const frac = p - idx;
      const a = secs[idx];
      const b = secs[Math.min(secs.length - 1, idx + 1)];
      return {
        pos: a.pos.clone().lerp(b.pos, frac),
        tangent: a.tangent.clone().lerp(b.tangent, frac).normalize(),
        radius: THREE.MathUtils.lerp(a.radius, b.radius, frac),
      };
    };

    const perNode = f.phyllotaxis === 'opposite' ? 2
      : f.phyllotaxis === 'cluster' ? 4
      : f.phyllotaxis === 'umbel' ? 3
      : 2;
    const baseNodeSteps = Math.max(3, Math.ceil(sitesCount / perNode));
    const nodeSteps = Math.max(1, Math.round(baseNodeSteps * leafDensity));

    for (let s = 0; s < nodeSteps; s++) {
      // Gently cluster leaves toward outer tips so pads read dense & layered.
      const lin = (s + leafRng.range(0.15, 0.85)) / nodeSteps;
      const u = startFrac + (1 - startFrac) * (chain.isWeeping ? lin : Math.pow(lin, 0.78));
      const { pos, tangent, radius } = sampleChain(u);
      const frameQ = new THREE.Quaternion().setFromUnitVectors(UP, tangent);

      for (let k = 0; k < perNode; k++) {
        const az = f.phyllotaxis === 'opposite'
          ? phase + s * (Math.PI * 0.5) + k * Math.PI + leafRng.signed() * 0.18
          : f.phyllotaxis === 'cluster'
            ? phase + s * GOLDEN_ANGLE + (k * Math.PI * 2) / perNode + leafRng.signed() * 0.28
            : phase + (s * perNode + k) * GOLDEN_ANGLE + leafRng.signed() * 0.35;
        const pitch = f.phyllotaxis === 'pendulous'
          ? leafRng.range(0.55, 1.15)
          : f.phyllotaxis === 'umbel'
            ? leafRng.range(0.45, 1.40)
            : leafRng.range(0.58, 1.30);

        const axis = new THREE.Vector3(
          Math.sin(pitch) * Math.cos(az),
          Math.cos(pitch),
          Math.sin(pitch) * Math.sin(az),
        ).applyQuaternion(frameQ);

        // Broadleaf blades open naturally toward sky light with subtle petiole droop;
        // weeping willow blades hang along the curtain.
        if (f.phyllotaxis === 'pendulous') {
          axis.y = axis.y * 0.45 - leafRng.range(0.18, 0.52);
        } else {
          axis.y = axis.y * 0.62 - leafRng.range(0.02, 0.22);
        }

        // Anchor every leaf petiole physically into the twig bark (zero floating leaf confetti!).
        const sprayOut = Math.max(0.002, radius * 0.62);
        const origin = pos.clone().addScaledVector(axis.clone().normalize(), sprayOut);
        const size = f.leafSize * 1.18 * (1 + leafRng.signed() * f.leafVariance) * (0.88 + 0.24 * lin);
        const distNorm = THREE.MathUtils.clamp(origin.distanceTo(crownCenter) / maxCrownSpan, 0, 1);
        const heightFrac = THREE.MathUtils.clamp((origin.y - crownBase) / Math.max(1, crownHeight), 0, 1);
        // Canopy depth: 0 on sunlit outer top shell, 1 deep in shaded crown interior.
        const rawDepth = THREE.MathUtils.clamp((1 - distNorm) * 0.76 + (1 - heightFrac) * 0.24, 0, 1);
        const canopyDepth = chain.isInnerTwig ? Math.max(rawDepth, 0.58) : rawDepth;

        // Sun leaves on the outer shell lie flatter toward the sky than shade leaves inside.
        const roll = leafRng.range(-0.78, 0.78) * (0.4 + 0.6 * canopyDepth);
        leafSites.push({
          index: leafSites.length,
          origin,
          quat: makeLeafQuat(axis, roll),
          size,
          canopyDepth,
          heightFrac,
          isInnerCrown: Boolean(chain.isInnerTwig || distNorm < 0.56),
          pigment: (shootTone - 0.5) * 0.9 + (lin - 0.5) * 0.45,
          terminal: s === nodeSteps - 1,
          chainId: chain.id,
          pairGroup: f.phyllotaxis === 'opposite' || f.phyllotaxis === 'cluster' ? chain.id * 1000 + s : -1,
        });
      }
    }
  }

  return {
    params,
    nodes,
    chains,
    leafSites,
    crown: { crownBase, crownHeight, crownRadius, centerY: crownCenter.y, lobes },
    trunkBaseRadius,
  };
}
