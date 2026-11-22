/**
 * Placement of scars, knotholes, burls and dead snags on the bole.
 *
 * Placement depends only on the seed, the skeleton and the bark sliders, never on mesh quality.
 * Every feature gets a footprint that clears the other features, forks, limbs and the root flare.
 */
import * as THREE from 'three';
import { RNG } from './rng.js';
import { createBole, radialAt } from './bole.js';

const { clamp, lerp } = THREE.MathUtils;
const TURN = Math.PI * 2;
const TRIES = 140;
/** Bark kept between two footprints. */
const GAP = 0.03;

const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));

function createPlacer(bole) {
  const taken = [];
  const point = new THREE.Vector3();
  const radial = new THREE.Vector3();

  function overlaps(site) {
    return taken.some((other) => {
      const dx = Math.abs(wrapAngle(site.angle - other.angle)) * Math.min(site.radius, other.radius);
      const dy = Math.abs(site.distance - other.distance);
      return (dx / (site.halfWidth + other.halfWidth + GAP)) ** 4 + (dy / (site.halfLength + other.halfLength + GAP)) ** 4 < 1;
    });
  }

  function clearOfBranches(site) {
    const { frame, halfWidth, halfLength, radius, reach = 0 } = site;
    radialAt(frame, site.angle, radial);
    const steps = Math.max(2, Math.ceil(halfLength / Math.max(0.05, halfWidth)));
    for (let i = -steps; i <= steps; i++) {
      point.copy(frame.origin).addScaledVector(frame.t, (halfLength * i) / steps).addScaledVector(radial, radius);
      if (!bole.isClear(point, halfWidth * (1 - 0.4 * Math.abs(i / steps)))) return false;
    }
    for (let i = 1; i <= 3 && reach > 0; i++) {
      point.copy(frame.origin).addScaledVector(radial, radius + (reach * i) / 3).addScaledVector(frame.t, (0.3 * reach * i) / 3);
      if (!bole.isClear(point, halfWidth * 0.5)) return false;
    }
    return true;
  }

  return {
    reserve: site => taken.push(site),
    /**
     * Find room for a feature. `design(radius, scale)` returns its sizes at a bole radius,
     * and `scale` shrinks as attempts fail.
     */
    place(rng, { from, to, design, angles = [0, TURN] }) {
      for (let i = 0; i < TRIES; i++) {
        const distance = lerp(from, to, rng.next());
        const angle = i < TRIES / 4 ? rng.range(angles[0], angles[1]) : rng.range(0, TURN);
        const frame = bole.frameAt(distance);
        const site = {
          ...design(frame.radius, 1 - 0.5 * Math.max(0, i / TRIES - 0.12)), distance, angle, radius: frame.radius,
        };
        if (distance - site.halfLength < bole.bottom || distance + site.halfLength > bole.top) continue;
        if (site.halfWidth > 1.45 * frame.radius || overlaps(site)) continue;
        if (!clearOfBranches({ ...site, frame })) continue;
        taken.push(site);
        return site;
      }
      return null;
    },
  };
}

/** Independent stream for one feature, so a slider adds features without moving the earlier ones. */
function streamFor(seed, kind, index) {
  return new RNG(Math.imul(seed ^ kind, 0x9e3779b1) ^ Math.imul(index + 1, 0x85ebca6b)).fork(index);
}

/**
 * Place dead snags. Returns the chain fields of each one.
 * A snag is either a long broken stub or a short nub that the collar has nearly healed over.
 */
export function placeSnags({ chains, trunkBaseRadius, params, count, rng }) {
  const bole = createBole(chains, trunkBaseRadius, params);
  const placer = createPlacer(bole);
  const snags = [];
  for (let i = 0; i < count; i++) {
    const own = rng.fork(i * 31 + 7);
    const nub = i % 2 === 1;
    const thickness = nub ? own.range(0.2, 0.27) : own.range(0.17, 0.24);
    // Some broken stubs snapped off close to the trunk.
    const stretch = nub ? own.range(0.5, 1.0) : own.next() < 0.3 ? own.range(1.6, 2.8) : own.range(3.2, 7.5);
    const tilt = nub ? own.range(0.05, 0.3) : own.range(0.15, 0.6);
    const bend = [own.range(-0.3, 0.3), own.range(-0.34, 0.16)];
    const seed = Math.floor(own.next() * 0x7fffffff);
    const site = placer.place(own, {
      from: Math.max(bole.bottom, bole.firstFork * 0.35),
      to: Math.min(bole.top, bole.firstFork + 0.9),
      design(radius, scale) {
        const stub = clamp(radius * thickness, 0.022, 0.075) * Math.max(0.75, scale);
        const collar = stub * (nub ? 1.35 : 1.8);
        return {
          stub,
          collar,
          length: stub * stretch,
          halfWidth: stub * 1.15 + 1.3 * collar,
          halfLength: (stub * 1.15) / Math.cos(tilt) + (nub ? 1.5 : 1.4) * collar,
          reach: stub * stretch,
        };
      },
    });
    if (!site) continue;

    const frame = bole.frameAt(site.distance);
    const radial = radialAt(frame, site.angle);
    const dir = radial.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(frame.t, Math.sin(tilt));
    const side = new THREE.Vector3().crossVectors(frame.t, radial);
    const endDir = dir.clone().addScaledVector(side, bend[0]).addScaledVector(frame.t, bend[1]).normalize();
    const base = frame.origin.clone().addScaledVector(radial, frame.radius);
    const end = base.clone().addScaledVector(dir, site.length * 0.5).addScaledVector(endDir, site.length * 0.5);
    snags.push({
      snag: { ...site, kind: nub ? 'nub' : 'broken', tilt, bend, seed },
      parentChainDist: site.distance,
      parentRadiusAtJoin: frame.radius,
      parentAxisAtJoin: frame.t.clone(),
      baseRadius: site.stub,
      length: frame.radius + base.distanceTo(end),
      sections: [
        { pos: frame.origin.clone(), tangent: radial.clone(), radius: site.stub, distance: 0, nodeId: -1 },
        { pos: base, tangent: dir, radius: site.stub, distance: frame.radius, nodeId: -1 },
        { pos: end, tangent: endDir, radius: site.stub * 0.7, distance: frame.radius + base.distanceTo(end), nodeId: -1 },
      ],
    });
  }
  return snags;
}

/*
 * Wound shapes. Sizes are fractions of the bole radius:
 * - width and length: half extents of the exposed face.
 * - callus and rise: width and height of the healing roll.
 * - depth: the step from the bark edge to the wood, in bark thicknesses.
 */
const WOUNDS = {
  healing: { width: [0.19, 0.28], length: [1.4, 2.2], callus: [0.24, 0.32], rise: [0.09, 0.12], depth: 1.5, ragged: 0.25, curl: 1 },
  peel: { width: [0.28, 0.42], length: [1.2, 1.9], callus: [0.12, 0.17], rise: [0.02, 0.04], depth: 1.05, ragged: 1, curl: 0 },
  crack: { width: [0.07, 0.11], length: [1.6, 2.6], callus: [0.15, 0.21], rise: [0.06, 0.09], depth: 2.1, ragged: 0.6, curl: 0.5 },
  chip: { width: [0.13, 0.19], length: [0.22, 0.4], callus: [0.07, 0.1], rise: [0.01, 0.025], depth: 0.45, ragged: 1, curl: 0 },
};

function woundDesign(kind, rng, damage) {
  const spec = WOUNDS[kind];
  const draw = ([lo, hi]) => rng.range(lo, hi);
  const [width, length, callus, rise] = [draw(spec.width), draw(spec.length), draw(spec.callus), draw(spec.rise)];
  // Light damage leaves small wounds, and heavy damage large ones.
  const amount = damage < 0.3 ? 0.5 + (0.4 / 0.3) * damage : 0.9 + 0.4 * (damage - 0.3);
  return (boleRadius, scale) => {
    // Chips stay small on a thick bole.
    const radius = kind === 'chip' ? Math.min(boleRadius, 0.22) : boleRadius;
    const halfSpan = Math.min(length * radius * amount, 0.8) * scale;
    const across = width * radius * amount * Math.sqrt(scale);
    const roll = callus * radius * Math.sqrt(scale);
    return {
      type: 'scar',
      kind,
      width: across,
      length: halfSpan,
      callus: roll,
      rise: rise * radius,
      depth: spec.depth * clamp(radius * 0.07, 0.008, 0.02),
      ragged: spec.ragged,
      curl: spec.curl,
      halfWidth: across * 1.3 + roll * 1.25,
      halfLength: halfSpan * 1.04 + roll * 0.6,
    };
  };
}

function holeDesign(rng, damage) {
  const width = rng.range(0.19, 0.25) * (0.85 + 0.3 * damage);
  const tall = rng.range(1.3, 1.65);
  const callus = rng.range(0.22, 0.29);
  return (radius, scale) => {
    const across = width * radius * scale;
    const roll = callus * radius * scale;
    return {
      type: 'hole',
      width: across,
      length: across * tall,
      callus: roll,
      rise: 0.14 * radius * scale,
      depth: Math.min(0.5 * radius, 2.2 * across),
      halfWidth: across * 1.15 + roll * 1.3,
      halfLength: across * tall * 1.15 + roll * 1.3,
    };
  };
}

function burlDesign(rng, strength, first) {
  const width = (first ? rng.range(0.72, 0.94) : rng.range(0.4, 0.6)) * (0.65 + 0.45 * strength);
  const tall = rng.range(0.92, 1.5);
  const rise = rng.range(0.26, 0.36);
  return (radius, scale) => {
    const across = width * radius * scale;
    return {
      type: 'burl',
      width: across,
      length: across * tall,
      rise: rise * across,
      halfWidth: across * 1.12,
      halfLength: across * tall * 1.12,
    };
  };
}

/** All features of a tree, in the order in which they are meshed. */
export function planTrunkFeatures(skeleton) {
  const { params, chains, trunkBaseRadius } = skeleton;
  const { seed } = params;
  const damage = clamp(params.bark.damage ?? 0.35, 0, 1);
  const burls = clamp(params.bark.burls ?? 0.58, 0, 1);
  const bole = createBole(chains, trunkBaseRadius, params);
  const placer = createPlacer(bole);
  const features = [];

  for (const chain of chains) {
    if (!chain.snag) continue;
    placer.reserve(chain.snag);
    features.push({ ...chain.snag, type: 'snag' });
  }

  const boleTop = Math.min(bole.top, Math.max(bole.bottom + 1.1, bole.firstFork + 0.15));
  const add = (kind, count, optionsFor) => {
    for (let i = 0; i < count; i++) {
      const rng = streamFor(seed, kind, i);
      const site = placer.place(rng, { from: bole.bottom, to: boleTop, ...optionsFor(rng, i) });
      if (site) features.push({ ...site, seed: Math.floor(rng.next() * 0x7fffffff) });
    }
  };

  // Species that share a seed still differ in their mix of wounds.
  let speciesSalt = 0;
  for (const char of String(params.id ?? '')) speciesSalt = Math.imul(speciesSalt ^ char.charCodeAt(0), 0x01000193);
  const woundOrder = new RNG(seed ^ speciesSalt ^ 0x2c1b3c6d).fork(3).pick([
    ['healing', 'peel', 'crack', 'healing'],
    ['peel', 'healing', 'crack', 'peel'],
    ['healing', 'crack', 'peel', 'healing'],
    ['crack', 'peel', 'healing', 'crack'],
  ]);
  const front = new RNG(seed ^ 0x51a7b3d1).range(0.2, 1.3);
  // The first wound faces the default three-quarter view and the rest spread around the trunk.
  const facing = i => [front + i * 2.2 - 0.35, front + i * 2.2 + 0.35];

  if (damage > 0) {
    add(0x1d872b41, 1, (rng, i) => ({ design: woundDesign(woundOrder[i], rng, damage), angles: facing(i) }));
    add(0x6f4e2a13, damage < 0.15 ? 0 : damage < 0.55 ? 1 : 2, (rng, i) => ({ design: holeDesign(rng, damage), angles: facing(i + 1.5) }));
    add(0x3a5f91c7, Math.min(3, Math.ceil(damage * 3.2) - 1), (rng, i) => ({
      design: woundDesign(woundOrder[i + 1], rng, damage), angles: facing(i + 1),
    }));
    add(0x4b7d1e95, Math.max(0, Math.ceil((damage - 0.1) * 3)), rng => ({ design: woundDesign('chip', rng, damage) }));
  }
  if (burls > 0) {
    add(0x27d4eb2f, Math.ceil(burls * burls * 2.6), (rng, i) => ({ design: burlDesign(rng, burls, i === 0) }));
  }
  return features;
}
