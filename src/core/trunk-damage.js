/**
 * Scars, knotholes and burls as grids on the undamaged trunk surface.
 *
 * Grid rows follow each feature's own outline, so edges are crisp at any voxel size. Hard edges
 * and material borders use coincident duplicate rows.
 */
import * as THREE from 'three';
import { RNG } from './rng.js';
import { exposedWoodUv } from './exposed-wood.js';
import { FeaturePatch, SURFACE } from './bark-surface.js';
import {
  TURN, addRoll, columnsFor, lineNoise, loopLengths, loopNoise, loopNormals, pathPoint, planeNoise, plateNoise,
  strandNoise, tornBarkUv,
} from './feature-shapes.js';

const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** A scar face: an asymmetric spindle along the grain with its own profile on each side. */
function scarOutline(feature, rng, columns) {
  const { width, length, kind, ragged, seed } = feature;
  const peel = kind === 'peel' || kind === 'chip';
  const crack = kind === 'crack';
  // Frost cracks wander along the grain and chips sit askew.
  const loose = crack ? 1.1 : kind === 'chip' ? 0.5 : 0.22;
  const lean = rng.range(-loose, loose) * width;
  const bow = rng.range(-loose, loose) * width;
  // Coarse outlines drop the meander, whose bends they cannot follow without folding.
  const meander = (crack ? 0.7 : 0.12) * Math.min(1, 0.045 / ((4 * length + 2 * width) / columns));
  // Plates differ in length between features, and some stretches of edge tore smoothly.
  const plateLength = Math.min(0.07, length / 2.6) * rng.range(0.6, 1.5);
  // A peel tears to a long tongue at one end and breaks off blunt at the other.
  const tongue = kind === 'chip' ? rng.range(0.4, 0.62) : rng.range(0.95, 1.5);
  const blunt = rng.range(0.3, 0.45);
  const tongueUp = rng.next() < 0.6;
  const sides = [0, 1].map(side => ({
    width: width * (peel ? rng.range(0.6, 1.12) : rng.range(0.78, 1.1)),
    // The power sets how pointed the ends are and the skew moves the widest place off center.
    power: rng.range(0.85, 1.15),
    skew: rng.range(0.72, 1.36),
    seed: seed + 101 * side,
  }));
  // The whole scar bends as a shear, so its outline and paths are built straight.
  const shiftAt = y => lean * (y / length) + bow * Math.cos((0.5 * Math.PI * y) / length)
    + meander * width * lineNoise(y / 0.16, seed + 7);
  const half = columns / 2;
  const base = [];
  const inner = [];
  const tears = [];
  const along = [];
  // Face paths fan around both ends of a spine that is shorter than the opening.
  const spine = 1 - Math.min(0.45, ((peel ? 0.8 : 0.5) * width) / length);
  const fiber = { down: seed + 61, up: seed + 67 };
  for (let j = 0; j < columns; j++) {
    const onLeft = j > half;
    const step = onLeft ? columns - j : j;
    const f = step / half;
    const q = lerp(f, 0.5 - 0.5 * Math.cos(Math.PI * f), 0.55);
    const y = length * (2 * q - 1);
    const side = sides[onLeft ? 1 : 0];
    const tip = step === 0 || step === half;
    const sign = onLeft ? -1 : 1;
    let reach = 0;
    if (!tip) {
      const varies = crack ? 0.5 : 0.22;
      const power = peel ? lerp(tongueUp ? blunt : tongue, tongueUp ? tongue : blunt, smoothstep(q, 0.15, 0.85)) : side.power;
      reach = side.width * Math.sin(Math.PI * q ** side.skew) ** power
        * (1 + varies * lineNoise(y / (length * 0.32), side.seed));
    }
    const x = sign * reach;

    // Sides break in plates along the grain. Both ends fray into tongues of fibers.
    const end = smoothstep(Math.abs(y) / length, 0.55, 0.96);
    const grain = (onLeft ? -y : y) / plateLength;
    const stepped = smoothstep(lineNoise(grain * 0.3, side.seed + 71), -0.35, 0.45);
    const broken = peel
      ? stepped * (0.85 * plateNoise(grain, side.seed + 13) + 0.3 * plateNoise(grain * 3.3, side.seed + 29) - 0.15)
        + (1 - stepped) * 0.7 * lineNoise(grain * 0.6, side.seed + 73)
      : lineNoise(grain * 1.5, side.seed + 13);
    const fiberSeed = y < 0 ? fiber.down : fiber.up;
    const strand = 0.75 * strandNoise(x / (0.36 * width), fiberSeed) + 0.25 * strandNoise(x / (0.15 * width), fiberSeed + 1);
    const plates = (1 - end) * Math.min(0.27 * width, 0.45 * reach) * broken;
    const fray = end * (peel ? 0.75 : 0.12) * width * -strand;
    const room = Math.hypot(x, y * (1 - spine));
    tears.push(Math.max(-0.55 * room, ragged * (plates + fray)));
    base.push([x, y]);
    inner.push([0, y * spine]);
    along.push({ q, step, room, swell: Math.sin(Math.PI * q) });
  }
  return { base, inner, tears, along, shiftAt };
}

function buildScar(space, feature, detail) {
  const { width, length, callus, rise, depth, curl, kind, seed } = feature;
  const rng = new RNG(seed);
  const perimeter = 4 * length + 2 * width;
  // Chips are small, so their outline gets finer edges.
  const columns = columnsFor(detail, kind === 'chip' ? 2.4 * perimeter : perimeter);
  const { base, inner, tears, along, shiftAt } = scarOutline(feature, rng, columns);
  const peel = kind === 'peel' || kind === 'chip';
  const normals = loopNormals(base, Math.max(2, Math.round(columns / 14)));
  const half = columns / 2;
  const patch = new FeaturePatch(space);
  const chip = kind === 'chip';
  // Parts of a chip's rim are crushed into a soft slope instead of a step.
  const softAt = j => (chip ? smoothstep(loopNoise(j / columns, 4, seed + 81), -0.1, 0.6) : 0);
  // The callus of an older wound has rolled over its torn edge in places.
  const age = rng.next();
  const overgrowth = j => 1 + 1.3 * age * Math.max(0, loopNoise(j / columns, 5, seed + 83));

  const { row: edgeRow, edges } = addRoll(patch, detail, columns, (j) => {
    const { swell, room } = along[j];
    const lump = loopNoise(j / columns, Math.max(5, Math.round((4 * length) / 0.12)), seed + 3);
    const fine = loopNoise(j / columns, Math.max(7, Math.round((4 * length) / 0.05)), seed + 5);
    const sides = swell ** 0.6;
    return {
      base: base[j],
      normal: normals[j],
      inner: inner[j],
      shiftAt,
      tear: tears[j],
      width: callus * (0.3 + 0.7 * sides) * (1 + 0.2 * lump),
      // Loose bark lifts in places, while a callus is only lumpy.
      rise: peel
        ? rise * Math.max(0.08, 0.6 + 2.2 * lump + 0.5 * fine)
        : rise * (0.22 + 0.78 * sides) * (1 + 0.34 * lump + 0.14 * fine),
      edge: peel ? 0.95 - 0.55 * softAt(j) : 0.42,
      curl: curl * Math.min(0.1 * callus * overgrowth(j), 0.25 * room) * sides,
      uvLimit: Math.min(0.5 * width, 0.6 * room),
    };
  });

  // The step through the bark narrows the face a little and is shallower at both ends.
  const rims = edges.map(({ distance, path }, j) => {
    const { room, swell } = along[j];
    const thickness = 1 + 0.35 * loopNoise(j / columns, Math.max(5, Math.round(columns / 11)), seed + 23);
    // Cambium shows as a band of uneven width, and broken outer bark leaves a wide fibrous bevel.
    const wide = Math.max(0, loopNoise(j / columns, Math.max(5, Math.round(columns / 8)), seed + 19));
    const fibers = Math.max(0, plateNoise(base[j][1] / 0.025, seed + (j > half ? 27 : 31)));
    const band = peel ? 0.15 + 2.6 * wide * wide + 0.8 * fibers * wide + 0.3 * fibers : 0.12 + 0.9 * wide;
    const left = room + Math.min(0, distance);
    const soft = softAt(j);
    // A crushed part of the rim keeps only a thin step, and the face rises to meet it.
    const inset = Math.min(band * depth * (chip ? 2 - 1.6 * soft : 1), 0.35 * left);
    const [x, y] = pathPoint(path, distance - inset);
    // A chip's face is not level: it tilts and dips with the flake that came off.
    const tilt = chip ? 1 + 0.55 * Math.sin(Math.atan2(y, x) + seed) + 0.35 * loopNoise(j / columns, 3, seed + 85) : 1;
    const height = -depth * (0.4 + 0.6 * Math.sqrt(swell)) * thickness * tilt * (1 - 0.75 * soft);
    return { x, y, path, distance: distance - inset, height };
  });
  const wallTop = patch.duplicate(edgeRow, 0.8);
  const wallBottom = rims.map(r => patch.vertex(space.point(r.x, r.y, r.height), undefined, 0.6));
  const edgeLengths = loopLengths(edges.map(e => [e.x, e.y]));
  patch.strip(wallTop, wallBottom, SURFACE.exposed, tornBarkUv(edgeLengths, 0.15));

  // The face keeps the tile's aspect and takes a random part of its width.
  let minX = Infinity;
  let maxX = -Infinity;
  for (const r of rims) {
    minX = Math.min(minX, r.x);
    maxX = Math.max(maxX, r.x);
  }
  const tileWidth = Math.max(maxX - minX, length, 0.16);
  const offsetS = rng.range(0, Math.max(0, 1 - (maxX - minX) / tileWidth));
  const offsetT = rng.range(0, Math.max(0, 1 - (2 * length) / (2 * tileWidth)));
  const faceUv = (x, y) => exposedWoodUv('scar', offsetS + (x - minX) / tileWidth, offsetT + (y + length) / (2 * tileWidth));

  const checks = [-1, 0, 1].map(() => ({ from: rng.range(0.1, 0.5), span: rng.range(0.2, 0.4), depth: rng.range(0.35, 1) }));
  const checkWindow = (index, q) => {
    const { from, span, depth: amount } = checks[index + 1];
    const middle = from + span / 2;
    return amount * Math.max(0, 1 - Math.abs(q - middle) / (span / 2)) ** 0.6;
  };
  const faceRows = [{ c: 1, points: rims, ids: patch.duplicate(wallBottom, 0.62) }];
  for (const c of [...detail.face, 0]) {
    const points = [];
    const ids = [];
    for (let j = 0; j < columns; j++) {
      const { q, step, room } = along[j];
      if (c === 0 && j > half) {
        points.push(points[step]);
        ids.push(ids[step]);
        continue;
      }
      const rim = rims[j];
      const mirror = rims[(columns - j) % columns];
      const side = j < half ? 1 : -1;
      // A check wanders a little as it follows the grain.
      const wander = c === 0 ? 0 : 0.05 * Math.sin(Math.PI * c) * lineNoise(base[j][1] / 0.17, seed + (side > 0 ? 41 : 43));
      const [x, y] = pathPoint(rim.path, c === 0 ? -room : lerp(-room, rim.distance, c + wander));
      let check = 0;
      if (detail.face.length >= 4) {
        if (Math.abs(c - 0.5) < 0.02) check = checkWindow(side, q);
        else if (c === 0) check = 0.8 * checkWindow(0, q);
      }
      const grain = planeNoise(x / 0.04, y / 0.4, seed + 47);
      const height = lerp(0.5 * (rim.height + mirror.height), rim.height, c)
        + depth * (0.16 * (1 - c * c) * along[j].swell + 0.07 * grain * (1 - c) - 0.75 * check);
      const point = { x, y, height };
      points.push(point);
      ids.push(patch.vertex(space.point(x, y, height), undefined, (0.88 + 0.12 * (1 - c)) * (1 - 0.4 * check)));
    }
    faceRows.push({ c, points, ids });
  }
  for (let i = 1; i < faceRows.length; i++) {
    const rows = [faceRows[i - 1], faceRows[i]];
    patch.strip(rows[0].ids, rows[1].ids, SURFACE.exposed, (row, j) => {
      const { x, y } = rows[row].points[j % columns];
      return faceUv(x, y);
    });
  }
  return patch;
}

function buildKnothole(space, feature, detail) {
  const { width, length, callus, rise, depth, seed } = feature;
  const rng = new RNG(seed);
  const columns = Math.max(8, Math.round(columnsFor(detail, Math.PI * (width + length) + 2 * callus) * 0.9));
  const base = [];
  const tears = [];
  const lean = rng.range(-0.2, 0.2);
  const age = rng.next();
  for (let j = 0; j < columns; j++) {
    const theta = (TURN * j) / columns;
    const sin = Math.sin(theta);
    const cos = Math.cos(theta);
    const uneven = 1 + 0.12 * loopNoise(j / columns, 5, seed + 1);
    // The eye closes a little toward its top and bottom.
    const x = width * sin * Math.abs(sin) ** 0.22 * uneven;
    const y = -length * cos * uneven;
    base.push([x + lean * y, y]);
    tears.push(width * (0.1 * loopNoise(j / columns, 13, seed + 9) + 0.05 * loopNoise(j / columns, 31, seed + 11)));
  }
  const normals = loopNormals(base, Math.max(2, Math.round(columns / 12)));
  const patch = new FeaturePatch(space);
  const { row: edgeRow, edges } = addRoll(patch, detail, columns, (j) => {
    const theta = (TURN * j) / columns;
    const lump = loopNoise(j / columns, 6, seed + 15);
    const fine = loopNoise(j / columns, 17, seed + 17);
    // The donut is fattest at the sides and over the top.
    const body = 0.72 + 0.28 * Math.abs(Math.sin(theta)) - 0.12 * Math.cos(theta);
    return {
      base: base[j],
      normal: normals[j],
      tear: tears[j],
      width: callus * body * (1 + 0.22 * lump),
      rise: rise * body * (1 + 0.38 * lump + 0.16 * fine),
      edge: 0.35,
      // An older eye has rolled its callus over the torn lip in places.
      curl: width * (0.1 + 0.2 * age * Math.max(0, loopNoise(j / columns, 5, seed + 18) + 0.3)),
      uvLimit: 0.5 * width,
    };
  });

  let centerX = 0;
  let centerY = 0;
  for (const e of edges) {
    centerX += e.x / columns;
    centerY += e.y / columns;
  }
  const scaled = (j, c) => [lerp(centerX, edges[j].x, c), lerp(centerY, edges[j].y, c)];
  const wallTop = patch.duplicate(edgeRow, 0.72);
  const lipHeight = -0.012;
  const wallBottom = edges.map((_, j) => {
    // The cut through the lip varies from hidden to a broad band.
    const broad = Math.max(0, loopNoise(j / columns, 4, seed + 19) + 0.25 * loopNoise(j / columns, 11, seed + 21));
    const inset = 0.97 - 0.13 * broad;
    const height = lipHeight * (0.45 + 1.4 * broad);
    return patch.vertex(space.point(...scaled(j, inset), height), undefined, 0.5);
  });
  patch.strip(wallTop, wallBottom, SURFACE.exposed, tornBarkUv(loopLengths(edges.map(e => [e.x, e.y])), 0.12));

  // The cavity undercuts the lip and deepens off center, toward the bottom.
  const deepY = centerY - 0.2 * length;
  const deepX = centerX + rng.range(-0.12, 0.12) * width;
  const cavityUv = (j, c) => {
    const theta = (TURN * j) / columns;
    const radius = 0.5 * Math.min(1, c);
    return exposedWoodUv('rot', 0.5 + radius * Math.sin(theta), 0.5 - radius * Math.cos(theta));
  };
  let previous = patch.duplicate(wallBottom, 0.5);
  let previousC = 1;
  for (let i = 0; i < detail.cavity.length; i++) {
    const c = detail.cavity[i];
    const fraction = (i + 1) / (detail.cavity.length + 1);
    const profile = c < 1 ? 1 - 0.9 * c * c : 0.12;
    const row = edges.map((_, j) => {
      const rot = loopNoise(j / columns, 9, seed + 21 + i) * 0.7 + 0.3 * loopNoise(j / columns, 23, seed + 51 + i);
      const [x0, y0] = scaled(j, c * (1 + 0.1 * rot));
      const x = lerp(deepX, x0, Math.min(1, 0.4 + c * 0.6));
      const y = lerp(deepY, y0, Math.min(1, 0.4 + c * 0.6));
      return patch.vertex(space.point(x, y, lipHeight - depth * profile * (1 + 0.16 * rot)), undefined, 0.5 - 0.25 * fraction);
    });
    const outerC = previousC;
    // The map radius falls evenly with depth, so the cavity walls do not smear.
    const innerC = 1 - fraction;
    patch.strip(previous, row, SURFACE.exposed, (side, j) => cavityUv(j % columns, side ? innerC : outerC));
    previous = row;
    previousC = innerC;
  }
  const bottom = patch.vertex(space.point(deepX, deepY, lipHeight - depth), undefined, 0.22);
  patch.fan(previous, bottom, SURFACE.exposed, (side, j) => cavityUv(j % columns, side ? 0 : previousC));
  return patch;
}

function buildBurl(space, feature, detail) {
  const { width, length, rise, seed } = feature;
  const rng = new RNG(seed);
  const columns = detail.burlColumns;
  const rows = detail.burl;
  const patch = new FeaturePatch(space);
  const offX = rng.range(-0.1, 0.1);
  const offY = rng.range(-0.12, 0.06);
  // A cluster is a few broad lobes with many small knobs over them.
  const lobes = [];
  const lobeCount = rng.int(3, 5);
  const around = rng.range(0, TURN);
  for (let i = 0; i < lobeCount; i++) {
    const angle = around + (TURN * i) / lobeCount + rng.range(-0.4, 0.4);
    const out = rng.range(0.14, 0.3);
    lobes.push({
      x: offX + out * Math.cos(angle),
      y: offY + out * Math.sin(angle),
      radius: rng.range(0.36, 0.52),
      height: rng.range(0.3, 0.58),
      squash: rng.range(0.8, 1.25),
    });
  }
  const knobs = [];
  const knobCount = rng.int(10, 16);
  for (let i = 0; i < knobCount; i++) {
    const lobe = lobes[i % lobeCount];
    const angle = i * 2.399963 + rng.range(-0.4, 0.4);
    const out = lobe.radius * rng.range(0.15, 0.95);
    knobs.push({
      x: lobe.x + out * Math.cos(angle),
      y: lobe.y + out * Math.sin(angle),
      radius: rng.range(0.15, 0.27),
      height: rng.range(0.4, 0.72),
      squash: rng.range(0.75, 1.3),
    });
  }
  // Rounded caps join as a union, so creases stay between them.
  const unionOfCaps = (caps, u, v, blend) => {
    let top = 0;
    for (const cap of caps) {
      const d2 = ((u - cap.x) ** 2 * cap.squash + (v - cap.y) ** 2 / cap.squash) / (cap.radius * cap.radius);
      if (d2 >= 1.44) continue;
      // Skirts flare out, so a cap never meets the bark as a cut sphere.
      const value = cap.height * (1 - d2 / 1.44) ** 1.8 * (1 + 1.1 * d2);
      const h = Math.max(blend - Math.abs(top - value), 0) / blend;
      top = Math.max(top, value) + h * h * blend * 0.25 * Math.min(1, value / blend);
    }
    return top;
  };
  const outline = [];
  for (let j = 0; j < columns; j++) {
    const theta = (TURN * j) / columns;
    const uneven = 1 + 0.1 * loopNoise(j / columns, 6, seed + 1);
    outline.push([width * uneven * Math.sin(theta), -length * uneven * Math.cos(theta)]);
  }

  function heightAt(u, v) {
    const fromCenter = Math.min(1, Math.hypot(u, v));
    const edge = 1 - smoothstep(fromCenter, 0.38, 1);
    const dome = (1 - fromCenter ** 2) ** 2 * (1 + offX * u + 0.5 * offY * v);
    const body = unionOfCaps(lobes, u, v, 0.12);
    const detailCaps = unionOfCaps(knobs, u, v, 0.04);
    const gnarl = 0.05 * planeNoise(u * 6, v * 6, seed + 3) + 0.03 * planeNoise(u * 13, v * 13, seed + 5);
    const raised = 0.5 * dome + edge * (body + detailCaps * (0.5 + 0.5 * Math.min(1, body * 2)) + gnarl * (0.3 + body));
    return { height: rise * raised, crease: edge * clamp(1 - detailCaps * 7, 0, 1) * smoothstep(body, 0.15, 0.5) };
  }

  // The grain swirls around a burl, so the bark UVs turn slightly toward its middle.
  const swirl = rng.range(0.1, 0.22) * (rng.next() < 0.5 ? -1 : 1);
  const steps = [];
  for (let i = 0; i <= rows; i++) steps.push((i / rows) ** 0.85);
  const rings = steps.map(c => outline.map(([x, y]) => ({ x: x * c, y: y * c, ...heightAt((x * c) / width, (y * c) / length) })));
  // Along each ray the bark UVs follow the arc length, so steep knobs do not smear.
  const arcs = [new Float64Array(columns)];
  for (let i = 1; i <= rows; i++) {
    arcs.push(Float64Array.from(rings[i], ({ x, y, height }, j) => {
      const inner = rings[i - 1][j];
      return arcs[i - 1][j] + Math.hypot(x - inner.x, y - inner.y, height - inner.height);
    }));
  }
  let previous = patch.outerRow(outline);
  for (let i = rows - 1; i >= 1; i--) {
    const row = rings[i].map(({ x, y, height, crease }, j) => {
      const c = arcs[i][j] / Math.max(1e-6, arcs[rows][j]);
      const turn = swirl * (1 - smoothstep(c, 0, 0.95));
      const [ox, oy] = outline[j];
      const cleanX = c * (ox * Math.cos(turn) - oy * Math.sin(turn));
      const cleanY = c * (ox * Math.sin(turn) + oy * Math.cos(turn));
      return patch.vertex(space.point(x, y, height), space.point(cleanX, cleanY), 1 - 0.22 * crease);
    });
    patch.strip(previous, row, SURFACE.bark);
    previous = row;
  }
  const top = heightAt(0, 0);
  patch.fan(previous, patch.vertex(space.point(0, 0, top.height), space.point(0, 0), 1 - 0.22 * top.crease), SURFACE.bark);
  return patch;
}

/** Build the patch of one scar, knothole or burl. */
export function buildDamagePatch(space, feature, detail) {
  if (feature.type === 'scar') return feature.kind === 'chip' && !detail.chips ? null : buildScar(space, feature, detail);
  if (feature.type === 'hole') return buildKnothole(space, feature, detail);
  if (feature.type === 'burl') return buildBurl(space, feature, detail);
  throw new Error(`Unknown trunk feature: ${feature.type}`);
}
