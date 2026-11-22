/**
 * Dead branch stubs.
 *
 * A snag is one grid with its host. A broken stub rises out of a swollen branch collar, with bark
 * up to a torn edge, bare wood beyond it and a splintered fracture. A nub is nearly healed: the
 * collar has rolled over the dead wood and leaves an uneven plug in its middle.
 */
import * as THREE from 'three';
import { RNG } from './rng.js';
import { exposedWoodUv } from './exposed-wood.js';
import { FeaturePatch, SURFACE } from './bark-surface.js';
import { TURN, addRoll, loopLengths, loopNoise, loopNormals, tornBarkUv } from './feature-shapes.js';

const { clamp, lerp, smoothstep } = THREE.MathUtils;

const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * UVs on the fracture tile for a column angle and a distance from the center. Each end turns the
 * tile and takes an off-center part of it, so no two ends show the same rings.
 */
function fractureMapping(rng) {
  const turn = rng.range(0, TURN);
  const scale = rng.range(0.7, 0.86);
  const room = 0.5 * (1 - scale);
  const offset = [rng.range(-room, room), rng.range(-room, room)];
  return (angle, c) => exposedWoodUv(
    'fracture',
    0.5 + offset[0] + 0.5 * scale * c * Math.sin(angle + turn),
    0.5 + offset[1] - 0.5 * scale * c * Math.cos(angle + turn),
  );
}

/*
 * How a stub broke. Splinters are [height, count] ranges in stub radii, `slant` tilts the break
 * and `recess` sinks the fracture face.
 */
const BREAKS = [
  // Torn off in a ragged blunt end.
  { weight: 0.3, tall: [0.1, 0.32], tallCount: 7, short: [0.04, 0.14], shortCount: 6, slant: [0.15, 0.4], recess: 0.22 },
  // Two or three splinters of middling length.
  { weight: 0.32, tall: [0.35, 0.7], tallCount: 3, short: [0.08, 0.2], shortCount: 4, slant: [0.3, 0.6], recess: 0.34 },
  // Snapped at an angle, with a short lip on the long side.
  { weight: 0.28, tall: [0.12, 0.3], tallCount: 2, short: [0.04, 0.12], shortCount: 4, slant: [0.85, 1.3], recess: 0.28 },
  // One long splinter.
  { weight: 0.1, tall: [0.8, 1.05], tallCount: 1, short: [0.1, 0.38], shortCount: 5, slant: [0.4, 0.65], recess: 0.36 },
];

function pickBreak(rng) {
  let roll = rng.next();
  for (const style of BREAKS) {
    roll -= style.weight;
    if (roll < 0) return style;
  }
  return BREAKS[0];
}

function buildNub(space, feature, detail, rng) {
  const { stub: radius, collar, seed } = feature;
  const columns = Math.round(detail.stub.columns * 1.2);
  const patch = new FeaturePatch(space);
  const angles = Array.from({ length: columns }, (_, j) => (TURN * j) / columns);
  const lean = rng.range(-0.3, 0.3);
  const plug = rng.range(0.58, 0.8);
  const fractureUv = fractureMapping(rng);
  // The older a nub, the more of its torn bark the collar has rolled over.
  const age = rng.next();
  const foot = angles.map((a, j) => {
    const uneven = 1 + 0.16 * loopNoise(j / columns, 5, seed + 1);
    const y = -radius * 1.08 * Math.cos(a) * uneven;
    return [radius * 0.82 * Math.sin(a) * uneven + lean * y, y];
  });
  const normals = loopNormals(foot, 1);
  const { row: edgeRow, edges } = addRoll(patch, detail, columns, (j) => {
    const a = angles[j];
    const lump = loopNoise(j / columns, 5, seed + 3);
    const fine = loopNoise(j / columns, 13, seed + 5);
    // The collar sags thick below and pinches into a ridge above.
    const below = Math.cos(a);
    return {
      base: foot[j],
      normal: normals[j],
      tear: 0.08 * radius * fine,
      width: collar * (1 + 0.22 * below + 0.2 * lump),
      rise: radius * 0.62 * (1 + 0.28 * below + 0.28 * lump + 0.12 * fine),
      edge: 0.58,
      curl: radius * (0.1 + 0.22 * age * Math.max(0, loopNoise(j / columns, 4, seed + 6) + 0.4)),
      uvLimit: 0.55 * radius,
    };
  });

  let centerX = 0;
  let centerY = 0;
  let edgeHeight = 0;
  for (const e of edges) {
    centerX += e.x / columns;
    centerY += e.y / columns;
    edgeHeight += e.height / columns;
  }
  const inward = (j, c) => [lerp(centerX, edges[j].x, c), lerp(centerY, edges[j].y, c)];
  const wallTop = patch.duplicate(edgeRow, 0.75);
  const wallBottom = edges.map((e, j) => {
    // The torn bark is deep in places and nearly closed in others.
    const deep = 0.5 + 0.5 * loopNoise(j / columns, 4, seed + 7) + 0.2 * loopNoise(j / columns, 11, seed + 8);
    const drop = radius * (0.12 + 0.32 * Math.max(0, deep));
    return patch.vertex(space.point(...inward(j, 0.9 + 0.07 * (1 - deep)), e.height - drop), undefined, 0.5);
  });
  const edgeLengths = loopLengths(edges.map(e => [e.x, e.y]));
  patch.strip(wallTop, wallBottom, SURFACE.exposed, tornBarkUv(edgeLengths, 0.1));

  // The plug is the weathered end of the old branch, off center and lower than the collar.
  const slantAt = rng.range(0, TURN);
  const plugHeight = angles.map((a, j) => edgeHeight + radius * (
    -0.08 + 0.16 * Math.cos(a - slantAt) + 0.3 * Math.max(0, loopNoise(j / columns, 9, seed + 9)) ** 1.5
  ));
  const plugSide = angles.map((a, j) => patch.vertex(space.point(...inward(j, plug), plugHeight[j]), undefined, 0.85));
  const faceRim = plug / 0.93;
  patch.strip(patch.duplicate(wallBottom, 0.55), plugSide, SURFACE.exposed, (side, j) => (
    fractureUv((TURN * j) / columns, side ? faceRim : 1)
  ));
  let face = patch.duplicate(plugSide, 0.8);
  let faceC = faceRim;
  for (let i = 1; i <= detail.stub.end; i++) {
    const c = 1 - i / (detail.stub.end + 1);
    const row = angles.map((_, j) => {
      const splinter = loopNoise(j / columns, 8, seed + 20 + i);
      const height = lerp(edgeHeight - 0.22 * radius, plugHeight[j], c * c) + 0.07 * radius * splinter;
      return patch.vertex(space.point(...inward(j, plug * c), height), undefined, 0.7 + 0.1 * splinter);
    });
    const outerC = faceC;
    const innerC = faceRim * c;
    patch.strip(face, row, SURFACE.exposed, (side, j) => fractureUv((TURN * j) / columns, side ? innerC : outerC));
    face = row;
    faceC = innerC;
  }
  const heart = patch.vertex(space.point(centerX, centerY, edgeHeight - 0.24 * radius), undefined, 0.6);
  patch.fan(face, heart, SURFACE.exposed, (side, j) => fractureUv((TURN * j) / columns, side ? 0 : faceC));
  return patch;
}

function buildBrokenStub(space, feature, detail, barkScale, rng) {
  const { stub: radius, collar, length, tilt, bend, seed } = feature;
  const steps = detail.stub;
  const fractureUv = fractureMapping(new RNG(seed ^ 0x5bd1e995));
  const style = pickBreak(new RNG(seed ^ 0x27d4eb2f));
  const columns = steps.columns;
  const patch = new FeaturePatch(space);
  const { t } = space.frame;

  const base = space.point(0, 0);
  const radial = base.clone().sub(space.frame.origin);
  radial.addScaledVector(t, -radial.dot(t)).normalize();
  const acrossX = new THREE.Vector3().crossVectors(t, radial).normalize();
  const axis = radial.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(t, Math.sin(tilt));
  const acrossY = new THREE.Vector3().crossVectors(axis, acrossX).normalize();

  // Columns start under the stub, where the bark seam is least visible.
  const angles = Array.from({ length: columns }, (_, j) => (TURN * j) / columns);
  const ringDir = angles.map(a => acrossX.clone().multiplyScalar(Math.sin(a)).addScaledVector(acrossY, -Math.cos(a)));
  const under = angles.map(a => Math.max(0, Math.cos(a)));
  const over = angles.map(a => Math.max(0, -Math.cos(a)));

  const collarHeight = radius * 0.78;
  const collarEnd = over.map(o => (collarHeight + o * radius * Math.sin(tilt)) / Math.cos(tilt));
  const topOfCollar = Math.max(...collarEnd);
  const stubLength = Math.max(length, topOfCollar + radius * 1.3);

  const knots = [0, 1, 2].map(() => ({
    at: rng.range(0.3, 0.72), angle: rng.range(0, TURN), size: rng.range(0.14, 0.3), wide: rng.range(0.45, 0.8),
  }));
  function centerAt(s) {
    const past = Math.max(0, s - topOfCollar);
    // The crook settles before the break, so the end stays straight under the fracture.
    const swing = past * smoothstep(s, topOfCollar, stubLength * 0.6);
    const wiggle = 0.13 * radius * Math.sin((past / radius) * 1.3 + (seed % 7))
      * smoothstep(past, 0, radius) * (1 - smoothstep(s, stubLength * 0.5, stubLength * 0.7));
    return base.clone()
      .addScaledVector(axis, s)
      .addScaledVector(acrossX, bend[0] * 0.75 * swing + wiggle)
      .addScaledVector(t, bend[1] * 0.75 * swing + 0.5 * wiggle);
  }
  function radiusAt(s, j) {
    const past = clamp((s - topOfCollar) / Math.max(1e-6, stubLength - topOfCollar), 0, 1.1);
    let r = radius * (0.92 - 0.3 * past);
    r *= 1 + 0.07 * loopNoise(j / columns, 5, seed + 2) + 0.04 * Math.sin(past * 9 + 2 * loopNoise(j / columns, 3, seed + 4));
    for (const k of knots) {
      const da = wrapAngle(angles[j] - k.angle) / k.wide;
      const ds = (s - k.at * stubLength) / (radius * 0.8);
      r += radius * k.size * Math.exp(-da * da - ds * ds);
    }
    return r;
  }
  const atRadius = (s, j, r) => centerAt(s).addScaledVector(ringDir[j], r);

  // The collar is thick below and a narrow wrinkled ridge above.
  const footY = radius / Math.cos(tilt);
  const foot = angles.map(a => [radius * 1.05 * Math.sin(a), -footY * Math.cos(a)]);
  const normals = loopNormals(foot, 1);
  const spread = angles.map((_, j) => (
    collar * (1 + 0.22 * under[j] - 0.12 * over[j]) * (1 + 0.1 * loopNoise(j / columns, 5, seed + 8))
  ));
  const offFoot = (j, out) => [foot[j][0] + normals[j][0] * out, foot[j][1] + normals[j][1] * out];
  let previous = patch.outerRow(angles.map((_, j) => offFoot(j, spread[j])));
  const starts = previous.map(id => new THREE.Vector3().fromArray(patch.positions, 3 * id));
  const nearFoot = angles.map((_, j) => space.point(...offFoot(j, spread[j] * 0.36), radius * (0.1 + 0.12 * under[j])));
  const tops = angles.map((_, j) => atRadius(collarEnd[j], j, radiusAt(collarEnd[j], j) + radius * (0.09 + 0.1 * under[j])));
  const handles = angles.map((_, j) => tops[j].clone().addScaledVector(axis, -0.6 * collarHeight));
  // Above a steep stub the crotch is tight, and the collar stays flat there so it cannot fold.
  const roomAbove = over.map(o => 1 - 0.85 * o * Math.min(1, tilt / 0.5));
  const last = starts.map(p => p.clone());
  const collarArc = new Float64Array(columns);
  const collarRows = [];
  for (let i = 1; i <= steps.collar; i++) {
    const f = i / steps.collar;
    const weights = [(1 - f) ** 3, 3 * f * (1 - f) ** 2, 3 * f * f * (1 - f), f ** 3];
    collarRows.push(angles.map((_, j) => {
      const p = starts[j].clone().multiplyScalar(weights[0])
        .addScaledVector(nearFoot[j], weights[1])
        .addScaledVector(handles[j], weights[2])
        .addScaledVector(tops[j], weights[3]);
      const lump = loopNoise(j / columns, 6, seed + 11);
      // The bark ridge over a branch is wrinkled.
      const wrinkle = Math.sin(f * Math.PI * 4 + 2 * lump) * smoothstep(f, 0.25, 0.5) * over[j] ** 2;
      const bulge = 0.3 * (1 + 0.5 * under[j] + 0.4 * lump) + 0.07 * wrinkle;
      const swell = radius * Math.sin(Math.PI * f ** 0.8) * bulge * roomAbove[j];
      p.addScaledVector(ringDir[j].clone().multiplyScalar(f).addScaledVector(radial, 1 - f).normalize(), swell);
      collarArc[j] += p.distanceTo(last[j]);
      last[j].copy(p);
      return { p, arc: collarArc[j], shade: 1 - 0.14 * Math.max(0, wrinkle) };
    }));
  }
  // Host UVs continue up the collar by arc length and stop before they converge under the stub.
  const squeeze = angles.map((_, j) => Math.min(1, (spread[j] + 0.65 * radius) / Math.max(1e-6, collarArc[j])));
  for (const rowPoints of collarRows) {
    const row = rowPoints.map(({ p, arc, shade }, j) => (
      patch.vertex(p, space.point(...offFoot(j, spread[j] - arc * squeeze[j])), shade)
    ));
    patch.strip(previous, row, SURFACE.bark);
    previous = row;
  }

  // Stub bark has its own cylindrical UVs, with the seam underneath. It survives in uneven tongues.
  const around = TURN * radius * 0.9 * barkScale.u;
  const offsetU = rng.next();
  const offsetV = rng.next();
  const barkTo = angles.map((_, j) => {
    const torn = 0.3 * loopNoise(j / columns, 4, seed + 16) + 0.12 * loopNoise(j / columns, 11, seed + 18)
      + 0.07 * loopNoise(j / columns, 23, seed + 19);
    return collarEnd[j] + clamp(0.33 + 0.16 * under[j] + torn, 0.07, 0.72) * (stubLength - topOfCollar);
  });
  let stations = collarEnd.slice();
  for (let i = 1; i <= steps.bark; i++) {
    const f = i / steps.bark;
    const next = angles.map((_, j) => lerp(collarEnd[j], barkTo[j], f));
    const row = angles.map((_, j) => patch.vertex(atRadius(next[j], j, radiusAt(next[j], j)), undefined, 1 - 0.1 * f));
    const rowStations = [stations, next];
    patch.strip(previous, row, SURFACE.ownBark, (side, j) => [
      offsetU + (j / columns) * around, offsetV + rowStations[side][j % columns] * barkScale.v,
    ]);
    previous = row;
    stations = next;
  }

  // The bark varies in thickness and in places has pulled back from the wood.
  const barkThickness = angles.map((_, j) => (
    radius * (0.08 + 0.12 * Math.max(0, 0.5 + loopNoise(j / columns, 5, seed + 21) + 0.3 * loopNoise(j / columns, 13, seed + 22)))
  ));
  const wallTop = patch.duplicate(previous, 0.8);
  const woodStart = barkTo.map((s, j) => s + radius * (0.02 + 0.1 * Math.max(0, loopNoise(j / columns, 7, seed + 23))));
  const wallBottom = angles.map((_, j) => {
    const r = radiusAt(woodStart[j], j) - barkThickness[j];
    return patch.vertex(atRadius(woodStart[j], j, r), undefined, 0.65);
  });
  const ringLengths = [];
  for (let j = 0; j <= columns; j++) ringLengths.push((TURN * radius * j) / columns);
  patch.strip(wallTop, wallBottom, SURFACE.exposed, tornBarkUv(ringLengths, 0.12));

  // The break is oblique, with splinters that each lean to one side.
  const slantAt = rng.range(0, TURN);
  const breakRng = new RNG(seed ^ 0x165667b1);
  const tall = breakRng.int(1, style.tallCount);
  const splinters = [];
  for (let i = 0; i < tall + style.shortCount; i++) {
    const [lo, hi] = i < tall ? style.tall : style.short;
    // Tall splinters stand on the long side of the break.
    const angle = i < tall ? slantAt + breakRng.range(-0.9, 0.9) : breakRng.range(0, TURN);
    splinters.push({
      angle, height: breakRng.range(lo, hi), before: breakRng.range(0.18, 0.7), after: breakRng.range(0.18, 0.55),
    });
  }
  const slant = breakRng.range(...style.slant);
  const spikes = angles.map((a) => {
    let height = 0;
    for (const s of splinters) {
      const da = wrapAngle(a - s.angle);
      height = Math.max(height, s.height * (1 - Math.abs(da) / (da < 0 ? s.before : s.after)));
    }
    return radius * height;
  });
  const breakAt = angles.map((a, j) => (
    Math.max(woodStart[j] + 0.16 * radius, stubLength + slant * radius * Math.cos(a - slantAt))
  ));
  const woodEnd = breakAt.map((s, j) => s + spikes[j]);

  // Deadwood keeps its aspect: the tile is four times as tall as it is wide.
  const grainFrom = Math.min(...woodStart);
  const longest = Math.max(...woodEnd) - grainFrom;
  const grainLength = Math.max(longest, 4 * TURN * radius * 0.75);
  const grainOffset = rng.range(0, 1 - longest / grainLength);
  const endRadius = new Float64Array(columns);
  previous = patch.duplicate(wallBottom, 0.75);
  stations = woodStart;
  for (let i = 1; i <= steps.wood; i++) {
    const f = i / steps.wood;
    const next = angles.map((_, j) => lerp(woodStart[j], woodEnd[j], f));
    const row = angles.map((_, j) => {
      const groove = Math.max(0, loopNoise(j / columns, 11, seed + 26));
      // Splinters thin a little toward their points.
      const thin = 0.14 * spikes[j] * smoothstep(f, 0.55, 1);
      const r = Math.max(0.2 * radius, radiusAt(next[j], j) - barkThickness[j] - 0.07 * radius * groove - thin);
      endRadius[j] = r;
      return patch.vertex(atRadius(next[j], j, r), undefined, 1 - 0.2 * groove);
    });
    const rowStations = [stations, next];
    patch.strip(previous, row, SURFACE.exposed, (side, j) => exposedWoodUv(
      'deadwood', j / columns, grainOffset + (rowStations[side][j % columns] - grainFrom) / grainLength,
    ));
    previous = row;
    stations = next;
  }

  let face = patch.duplicate(previous, 0.85);
  let faceC = 1;
  for (let i = 1; i <= steps.end; i++) {
    const c = 1 - i / (steps.end + 1);
    const row = angles.map((_, j) => {
      const splinter = Math.max(0, loopNoise(j / columns, 9, seed + 30 + i)) ** 2;
      const s = Math.max(
        woodStart[j] + 0.05 * radius,
        breakAt[j] - radius * (style.recess * (1 - 0.5 * c) - 0.4 * splinter),
      );
      return patch.vertex(atRadius(s, j, endRadius[j] * c * 0.9), undefined, 0.65 + 0.2 * splinter);
    });
    const outerC = faceC;
    patch.strip(face, row, SURFACE.exposed, (side, j) => fractureUv((TURN * j) / columns, side ? c : outerC));
    face = row;
    faceC = c;
  }
  const middle = breakAt.reduce((sum, s) => sum + s, 0) / columns - style.recess * radius;
  const heart = patch.vertex(centerAt(middle), undefined, 0.6);
  patch.fan(face, heart, SURFACE.exposed, (side, j) => fractureUv((TURN * j) / columns, side ? 0 : faceC));
  return patch;
}

/** Build the patch of one snag. `barkScale` is the host bark's UV units per meter. */
export function buildSnagPatch(space, feature, detail, barkScale) {
  const rng = new RNG(feature.seed);
  return feature.kind === 'nub'
    ? buildNub(space, feature, detail, rng)
    : buildBrokenStub(space, feature, detail, barkScale, rng);
}
