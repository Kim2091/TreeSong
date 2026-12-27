/**
 * Twig habit: how thin wood stands.
 *
 * Space colonization and the smoothing after it leave thin branches as soft curves. Real shoots are
 * straight between their buds and change direction a little at every bud, now to one side, now to the
 * other. `bendTwigs` lays thin branches anew that way along the course they had. `growFineTwigs` adds
 * the last order of short twigs at the buds. Both are off unless `growth.twigBends` or
 * `growth.fineTwigs` is above 0, and they draw from random streams of their own.
 *
 * Distances along a chain never change, so everything that refers to them stays valid.
 */
import * as THREE from 'three';

const { clamp, lerp, degToRad } = THREE.MathUtils;
const UP = new THREE.Vector3(0, 1, 0);
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Wood below this radius (m) gets buds. The welded surface ends well above it, see woodResolution. */
export const TWIG_RADIUS = 0.03;
/** Turn at a bud with `twigBends` at 1, in degrees. */
const BEND_ANGLE = [10, 32];
/** A shoot that left its course turns up to this far to get back to it, in degrees. */
const COURSE_ANGLE = 32;
/** How far along the old course a shoot aims (m). Much less and it circles its course instead of following it. */
const LOOK_AHEAD = 0.8;
/** Directions tried round the shoot at every bud. */
const BEND_CHOICES = 18;
/** Fine twigs stand on wood up to this radius (m). */
const FINE_TWIG_HOST_RADIUS = 0.024;
/** Share of the buds that carry fine twigs with `fineTwigs` at 1. */
const FINE_TWIG_SHARE = 0.6;
const FINE_TWIG_LENGTH = [0.1, 0.55];
const FINE_TWIG_ANGLE = [32, 58];
const FINE_TWIG_TIP_RADIUS = 0.0015;

/** Distance (m) to the next bud. Thicker wood grew faster and has longer pieces. */
const budSpacing = (radius, rng) => (0.06 + 4.2 * radius) * rng.range(0.68, 1.45);

/** Two unit vectors that span the plane across `dir`. */
function across(dir) {
  const a = new THREE.Vector3().crossVectors(dir, Math.abs(dir.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0)).normalize();
  return [a, new THREE.Vector3().crossVectors(dir, a)];
}

/** `dir` turned by `angle` towards the azimuth `turn` round it, and the side it turned to. */
function leaning(dir, [a, b], angle, turn) {
  const side = a.clone().multiplyScalar(Math.cos(turn)).addScaledVector(b, Math.sin(turn));
  return { dir: dir.clone().multiplyScalar(Math.cos(angle)).addScaledVector(side, Math.sin(angle)), side };
}

/**
 * The next direction at a bud: turned by `angle`, to the side that follows `course` best and mostly
 * goes against the turn before.
 */
function turnAtBud(dir, course, lastSide, angle, rng) {
  const plane = across(dir);
  const start = rng.range(0, Math.PI * 2);
  let best = null;
  let bestCost = Infinity;
  for (let i = 0; i < BEND_CHOICES; i++) {
    const option = leaning(dir, plane, angle, start + (i * Math.PI * 2) / BEND_CHOICES);
    const cost = option.dir.angleTo(course) + 0.24 * option.side.dot(lastSide) + 0.09 * rng.gaussian();
    if (cost < bestCost) {
      bestCost = cost;
      best = option;
    }
  }
  best.dir.normalize();
  return best;
}

/** Position, tangent and radius at a distance along the sections. */
export function sampleSections(sections, distance) {
  let i = 1;
  while (i < sections.length - 1 && sections[i].distance < distance) i++;
  const a = sections[i - 1];
  const b = sections[i];
  const f = clamp((distance - a.distance) / Math.max(1e-6, b.distance - a.distance), 0, 1);
  return {
    pos: a.pos.clone().lerp(b.pos, f),
    tangent: a.tangent.clone().lerp(b.tangent, f).normalize(),
    radius: lerp(a.radius, b.radius, f),
    nodeId: (f < 0.5 ? a : b).nodeId,
  };
}

/** Recomputes the tangents from section `from` on. */
function updateTangents(sections, from) {
  for (let i = Math.max(0, from); i < sections.length; i++) {
    const run = sections[Math.min(sections.length - 1, i + 1)].pos.clone().sub(sections[Math.max(0, i - 1)].pos);
    if (run.lengthSq() > 1e-12) sections[i].tangent = run.normalize();
  }
}

/** The part of a chain that gets buds, as section indices, or null. Hanging whips keep their curve. */
function thinRange(chain, nodes) {
  if (chain.isRoot || chain.isSnag || chain.isWeeping) return null;
  const { sections } = chain;
  let from = 0;
  for (let i = 0; i < sections.length; i++) if (sections[i].radius >= TWIG_RADIUS) from = i;
  let to = from;
  while (to + 1 < sections.length && !nodes[sections[to + 1].nodeId]?.isWeeping) to++;
  return to > from ? { from, to } : null;
}

/** Splits the thin part of a chain at its buds, and bends it there. */
function layBuds(chain, { from, to }, bends, rng) {
  const old = chain.sections;
  // Sections that carry a branch stay where they are along the chain: branches stand at buds.
  // Without bends every old section stays, so the line keeps its shape.
  const fixed = new Set(chain.pinnedIndices);
  const stops = [];
  for (let i = from + 1; i <= to; i++) if (!bends || i === to || fixed.has(i)) stops.push(i);

  const laid = old.slice(0, from + 1);
  const buds = [];
  const indexOf = new Map();
  for (let i = 0; i <= from; i++) indexOf.set(i, i);

  let pos = old[from].pos.clone();
  let dir = old[from + 1].pos.clone().sub(old[from].pos).normalize();
  let side = new THREE.Vector3();
  let s = old[from].distance;
  for (const stop of stops) {
    const end = old[stop].distance;
    while (s < end - 1e-6) {
      const { radius } = sampleSections(old, s);
      let next = s + budSpacing(radius, rng);
      // No short leftovers before a stop.
      if (end - next < 0.45 * (next - s)) next = end;
      const at = sampleSections(old, next);
      if (bends) {
        if (s > old[from].distance) {
          const target = sampleSections(old, Math.min(old[to].distance, next + LOOK_AHEAD));
          const course = target.pos.addScaledVector(target.tangent, Math.max(0, next + LOOK_AHEAD - old[to].distance))
            .sub(pos).normalize();
          const stiffness = lerp(1, 0.5, clamp((radius - 0.005) / (TWIG_RADIUS - 0.005), 0, 1));
          const angle = degToRad(rng.range(...BEND_ANGLE)) * bends * stiffness;
          const back = Math.min(dir.angleTo(course), degToRad(COURSE_ANGLE));
          ({ dir, side } = turnAtBud(dir, course, side, Math.max(angle, back), rng));
        }
        pos = pos.clone().addScaledVector(dir, next - s);
      } else {
        pos = at.pos;
      }
      s = next;
      const last = next === end;
      if (!last) buds.push(laid.length);
      laid.push({ pos, tangent: dir.clone(), radius: at.radius, distance: last ? end : next, nodeId: last ? old[stop].nodeId : at.nodeId });
    }
    indexOf.set(stop, laid.length - 1);
  }

  const shift = pos.clone().sub(old[to].pos);
  for (let i = to + 1; i < old.length; i++) {
    laid.push({ ...old[i], pos: old[i].pos.clone().add(shift) });
    indexOf.set(i, laid.length - 1);
  }

  chain.grownSections = old.length;
  chain.sections = laid;
  chain.pinnedIndices = chain.pinnedIndices.map(i => indexOf.get(i));
  updateTangents(laid, from);
  return buds;
}

/**
 * Lays the thin wood of all branches anew, in place. `bends` (0 to 1) is how far it turns at its buds;
 * at 0 the buds are only marked. Parents come before their children in `chains`, and children move
 * along. Returns the free buds (section indices) of each chain by chain id.
 */
export function bendTwigs({ chains, nodes, bends, rng }) {
  const buds = new Map();
  for (const chain of chains) {
    const parent = chains[chain.parentChainId];
    if (parent) {
      // The place along the parent did not change, but the parent may have moved there.
      const foot = sampleSections(parent.sections, chain.parentChainDist).pos;
      const shift = foot.sub(chain.sections[0].pos);
      if (shift.lengthSq() > 1e-16) chain.sections = chain.sections.map(sec => ({ ...sec, pos: sec.pos.clone().add(shift) }));
    }
    // Junctions are only on thicker wood, so their section indices stay valid.
    const range = thinRange(chain, nodes);
    if (range) buds.set(chain.id, layBuds(chain, range, bends, rng));
  }
  for (const chain of chains) {
    if (!buds.has(chain.parentChainId)) continue;
    const joint = chains[chain.parentChainId].sections.find(sec => sec.distance >= chain.parentChainDist - 1e-9);
    if (joint) chain.parentAxisAtJoin = joint.tangent.clone();
  }
  return buds;
}

/**
 * Short bare twigs at the free buds of thin wood, as new chains without ids. Species with opposite
 * leaves get opposite pairs, each a quarter turn from the pair before; the others get single twigs
 * in a spiral. They carry no leaves, so the foliage does not depend on them.
 */
export function growFineTwigs({ chains, buds, amount, bends, opposite, rng }) {
  const twigs = [];
  for (const [chainId, places] of buds) {
    const host = chains[chainId];
    const { sections } = host;
    const total = sections[sections.length - 1].distance;
    let turn = rng.range(0, Math.PI * 2);
    host.twigIndices = [];
    for (const index of places) {
      const bud = sections[index];
      turn += (opposite ? Math.PI / 2 : GOLDEN_ANGLE) + 0.2 * rng.signed();
      if (bud.radius > FINE_TWIG_HOST_RADIUS || rng.next() >= amount * FINE_TWIG_SHARE) continue;
      const plane = across(bud.tangent);
      // One of the two buds of a pair often died.
      const sides = opposite && rng.next() < 0.62 ? [0, Math.PI] : [0];
      for (const offset of sides) {
        const length = Math.min(
          FINE_TWIG_LENGTH[0] * (FINE_TWIG_LENGTH[1] / FINE_TWIG_LENGTH[0]) ** rng.next(),
          0.75 * (total - bud.distance) + 0.04,
        );
        const start = leaning(bud.tangent, plane, degToRad(rng.range(...FINE_TWIG_ANGLE)), turn + offset);
        twigs.push(fineTwig(host, bud, start, length, bends, rng));
      }
      host.twigIndices.push(index);
    }
  }
  return twigs;
}

function fineTwig(host, bud, { dir, side }, length, bends, rng) {
  const course = dir.clone().addScaledVector(UP, 0.25).normalize();
  const baseRadius = Math.max(FINE_TWIG_TIP_RADIUS, Math.min(0.62 * bud.radius, 0.003 + 0.01 * length));
  const section = (pos, tangent, distance) => ({
    pos, tangent, distance, radius: lerp(baseRadius, FINE_TWIG_TIP_RADIUS, distance / length), nodeId: -1,
  });
  const sections = [section(bud.pos.clone(), dir.clone(), 0)];
  let pos = bud.pos;
  let s = 0;
  while (s < length - 1e-6) {
    let next = s + 0.7 * budSpacing(0, rng);
    if (length - next < 0.45 * (next - s)) next = length;
    if (s > 0 && bends) ({ dir, side } = turnAtBud(dir, course, side, degToRad(rng.range(...BEND_ANGLE)) * bends, rng));
    pos = pos.clone().addScaledVector(dir, next - s);
    s = next;
    sections.push(section(pos, dir.clone(), s));
  }
  updateTangents(sections, 1);
  return {
    parentChainId: host.id,
    parentChainDist: bud.distance,
    parentRadiusAtJoin: bud.radius,
    parentAxisAtJoin: bud.tangent.clone(),
    // Third order at least, so the distant presets that drop tiny twigs drop these.
    order: Math.max(3, host.order + 1),
    baseRadius,
    length,
    sections,
  };
}
