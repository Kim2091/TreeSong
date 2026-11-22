/**
 * The bole: the lower trunk that is meshed as one welded surface and carries damage and snags.
 *
 * Positions on it are the distance along the trunk chain and the angle around a local straight axis.
 * Placement and meshing share these frames, so a feature sits in the same place at every quality.
 */
import * as THREE from 'three';

const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** Voxel size and smallest welded radius for a segment scale. */
export function woodResolution(trunkBaseRadius, segmentScale) {
  const voxel = clamp(trunkBaseRadius * (segmentScale >= 0.9 ? 0.155 : segmentScale >= 0.65 ? 0.22 : 0.30), 0.048, 0.150);
  const minRadius = Math.max(voxel * 1.55, trunkBaseRadius * (segmentScale >= 0.9 ? 0.28 : segmentScale >= 0.65 ? 0.34 : 0.42));
  return { voxel, minRadius };
}

/** Last section of a chain that the welded surface covers. */
export function weldedEnd(sections, minRadius, tailFactor) {
  let end = 0;
  for (let i = 1; i < sections.length; i++) {
    if (sections[i - 1].radius < minRadius || sections[i].radius < minRadius * tailFactor) break;
    end = i;
  }
  return end;
}

export function flareHeightOf(trunkBaseRadius) {
  return Math.max(0.75, trunkBaseRadius * 3.8);
}

/** Strength of the fluted root flare at height y. */
export function flareEnvelope(y, amount, flareHeight) {
  if (y >= flareHeight * 1.45) return 0;
  return amount * Math.exp(-Math.max(0, y) / flareHeight) * (1 - smoothstep(y, flareHeight * 0.7, flareHeight * 1.45));
}

// Features use the part of the trunk that LOD1 welds, so every quality from LOD1 up can show all of them.
const PLANNING_SEGMENT_SCALE = 0.72;

/** Describe the bole of a tree from its chains. */
export function createBole(chains, trunkBaseRadius, params) {
  const trunk = chains[0];
  const secs = trunk.sections;
  const flareHeight = flareHeightOf(trunkBaseRadius);
  const flareAmount = params.buttressStrength ?? 0.52;

  function sampleAt(distance) {
    let i = 1;
    while (i < secs.length - 1 && secs[i].distance < distance) i++;
    const a = secs[i - 1];
    const b = secs[i];
    const t = clamp((distance - a.distance) / Math.max(1e-6, b.distance - a.distance), 0, 1);
    return { pos: a.pos.clone().lerp(b.pos, t), radius: lerp(a.radius, b.radius, t) };
  }

  /** Straight local axis at a distance along the trunk: origin, axis t and the (u, v) around it. */
  function frameAt(distance) {
    const { pos, radius } = sampleAt(distance);
    const t = sampleAt(distance + 0.4).pos.sub(sampleAt(Math.max(0, distance - 0.4)).pos).normalize();
    const u = new THREE.Vector3(1, 0, 0).addScaledVector(t, -t.x).normalize();
    const v = new THREE.Vector3().crossVectors(t, u);
    return { origin: pos, t, u, v, radius: radius * (1 + 0.72 * flareEnvelope(pos.y, flareAmount, flareHeight)) };
  }

  const { minRadius } = woodResolution(trunkBaseRadius, PLANNING_SEGMENT_SCALE);
  // A sapling whose welded trunk is shorter than the root flare has no room for features.
  const top = secs[Math.max(1, weldedEnd(secs, minRadius, 0.85))].distance - 0.12;
  let firstFork = top;
  for (const chain of chains) {
    if (chain.parentChainId === 0 && !chain.isRoot && !chain.isSnag && chain.baseRadius > 0.03) {
      firstFork = Math.min(firstFork, chain.parentChainDist);
    }
  }

  // Everything else that touches the bole: limbs, twigs and roots.
  const reach = trunkBaseRadius + 0.8;
  const obstacles = [];
  for (const chain of chains) {
    if (chain.isTrunk || chain.isSnag) continue;
    for (let i = 1; i < chain.sections.length; i++) {
      const a = chain.sections[i - 1];
      const b = chain.sections[i];
      if (Math.min(a.pos.y, b.pos.y) > top + 0.8) continue;
      if (Math.min(Math.hypot(a.pos.x, a.pos.z), Math.hypot(b.pos.x, b.pos.z)) > reach + trunk.length * 0.1) continue;
      obstacles.push({ a: a.pos, ab: b.pos.clone().sub(a.pos), radius: Math.max(a.radius, b.radius) * 1.15 });
    }
  }

  const rel = new THREE.Vector3();
  /** Whether a sphere stays clear of every other chain. */
  function isClear(point, radius) {
    for (const { a, ab, radius: other } of obstacles) {
      rel.subVectors(point, a);
      const t = clamp(rel.dot(ab) / Math.max(1e-9, ab.lengthSq()), 0, 1);
      if (rel.addScaledVector(ab, -t).length() < radius + other) return false;
    }
    return true;
  }

  return { bottom: Math.max(0.32, trunkBaseRadius * 1.15), top, firstFork, frameAt, isClear };
}

/** Outward direction of a frame at an angle. */
export function radialAt(frame, angle, target = new THREE.Vector3()) {
  return target.copy(frame.u).multiplyScalar(Math.cos(angle)).addScaledVector(frame.v, Math.sin(angle));
}
