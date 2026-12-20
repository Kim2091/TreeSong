/**
 * TreeSong conifers: an excurrent leader with whorls of limbs, side shoots along every limb, and
 * needle sprays as leaf sites.
 *
 * Space colonization grows broadleaf crowns well but not the strict whorled frame of a spruce, so a
 * conifer's branches are laid out directly here and then go through the same pipe model, chains, roots,
 * snags and wood mesher as every other tree (growth.js). Its foliage is the spray template of
 * foliage.js: opaque geometry with a serrated outline, one spray per leaf site.
 *
 * Crown shape: `crown.profile` lists [height fraction, radius / height] points (the widest point, a skirt
 * reaching the ground, a narrow spire), so a crown can follow a measured silhouette. Without it the crown is
 * a cone of base radius `crown.widthRatio * height`.
 */
import * as THREE from 'three';
import { curlNoise3D } from './rng.js';

const UP = new THREE.Vector3(0, 1, 0);
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const DEG = Math.PI / 180;

/** Whether these tree parameters describe a conifer (whorled frame and needle sprays). */
export function isConifer(params) {
  return params?.growth?.forkStyle === 'whorled';
}

/** The default cone: radius / height at height fraction h (widest just above the ground). */
function defaultProfile(widthRatio) {
  return [[0, widthRatio * 0.9], [0.06, widthRatio], [0.35, widthRatio * 0.74], [0.7, widthRatio * 0.36], [1, 0]];
}

/**
 * Crown radius as a function of height (metres), from `crown.profile` points or the default cone.
 * The radius never grows above the widest point, so the crown stays a cone above it.
 */
export function coniferCrown(params) {
  const H = params.height;
  const pts = (params.crown.profile ?? defaultProfile(params.crown.widthRatio ?? 0.3))
    .map(([h, r]) => [THREE.MathUtils.clamp(h, 0, 1), Math.max(0, r)])
    .sort((a, b) => a[0] - b[0]);
  if (pts[0][0] > 0) pts.unshift([0, pts[0][1]]);
  if (pts[pts.length - 1][0] < 1) pts.push([1, 0]);
  pts[pts.length - 1][1] = 0;
  let widest = 0;
  for (let i = 1; i < pts.length; i++) if (pts[i][1] > pts[widest][1]) widest = i;
  for (let i = widest + 1; i < pts.length; i++) pts[i][1] = Math.min(pts[i][1], pts[i - 1][1]);
  const profile = (y) => {
    const h = THREE.MathUtils.clamp(y / H, 0, 1);
    for (let i = 1; i < pts.length; i++) {
      if (h <= pts[i][0]) {
        const [h0, r0] = pts[i - 1];
        const [h1, r1] = pts[i];
        return H * (r0 + (r1 - r0) * ((h - h0) / Math.max(1e-6, h1 - h0)));
      }
    }
    return 0;
  };
  const crownBase = H * THREE.MathUtils.clamp(params.trunkRatio ?? 0.05, 0.01, 0.6);
  const crownRadius = pts.reduce((m, p) => Math.max(m, p[1]), 0) * H;
  return {
    attractors: [],
    crownBase,
    crownHeight: H - crownBase,
    crownRadius,
    centerY: crownBase + (H - crownBase) * 0.4,
    lobes: [],
    profile,
  };
}

/**
 * Grow the conifer frame into `nodes` through `addNode` (growth.js):
 * leader (order 0), whorled limbs (order 1), side shoots along the limbs (order 2) and short pairs on the
 * longer side shoots (order 3). Returns the leader nodes.
 */
export function growWhorledFrame({ params, rng, addNode, crown }) {
  const g = params.growth;
  const H = params.height;
  const { crownBase, profile } = crown;
  const step = g.stepLength;
  const curl = { x: 0, y: 0, z: 0 };

  // Leader: nearly straight, a slight sweep, up to the very top.
  const leanAz = rng.range(0, Math.PI * 2);
  const lean = new THREE.Vector3(Math.cos(leanAz), 0, Math.sin(leanAz)).multiplyScalar(params.trunkLean ?? 0.02);
  const leaderSteps = Math.max(12, Math.round(H / step));
  let cur = addNode(null, new THREE.Vector3(0, 0, 0), UP, 0, { isTrunk: true });
  const leader = [cur];
  for (let i = 1; i <= leaderSteps; i++) {
    const t = i / leaderSteps;
    curlNoise3D(cur.pos.x * 0.3, cur.pos.y * 0.2, cur.pos.z * 0.3, params.seed ^ 0x5101, curl);
    const sway = (params.trunkSinuosity ?? 0.05) * Math.sin(Math.PI * t);
    const dir = UP.clone().addScaledVector(lean, 1 - t);
    dir.x += curl.x * sway * 0.3;
    dir.z += curl.z * sway * 0.3;
    dir.normalize();
    cur = addNode(cur, cur.pos.clone().addScaledVector(dir, H / leaderSteps), dir, 0, { isTrunk: true });
    leader.push(cur);
  }
  const leaderAt = (y) => leader[Math.min(leader.length - 1, Math.max(0, Math.round((y / H) * leaderSteps)))];

  const spacing = H * (g.whorlSpacing ?? 0.035);
  const [nMin, nMax] = g.limbsPerWhorl ?? [5, 7];
  const ground = H * 0.006;
  let y = crownBase;
  let whorl = 0;
  while (y < H - spacing * 0.9) {
    const t = y / H;
    const n = rng.int(nMin, nMax);
    const host = leaderAt(y);
    for (let b = 0; b < n; b++) {
      // A few missing limbs make the irregular gaps of a real crown.
      if (rng.next() < (g.limbGap ?? 0.1)) continue;
      const az = whorl * GOLDEN_ANGLE + (2 * Math.PI * b) / n + rng.signed() * 0.3;
      growLimb({ params, rng, addNode, host, az, t, profile, k: rng.range(0.88, 1.12), ground, step });
    }
    // An occasional small limb between the whorls fills the gaps on the leader.
    if (rng.next() < (g.interWhorl ?? 0.6)) {
      const yy = y + spacing * rng.range(0.3, 0.7);
      growLimb({
        params, rng, addNode, host: leaderAt(yy), az: rng.range(0, Math.PI * 2), t: yy / H,
        profile, k: rng.range(0.45, 0.75), ground, step,
      });
    }
    y += spacing * rng.range(0.85, 1.15);
    whorl++;
  }
  return { leader, trunkTopY: crownBase };
}

function growLimb({ params, rng, addNode, host, az, t, profile, k, ground, step }) {
  const g = params.growth;
  const out = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
  const side = new THREE.Vector3(-out.z, 0, out.x);
  // Low limbs leave the stem level or a little down, sag, and turn up at the tips; high limbs rise.
  const [p0, p1] = g.limbPitch ?? [-14, 34];
  const pitch0 = (p0 + (p1 - p0) * t + rng.signed() * 6) * DEG;
  const sag = (g.limbSag ?? 30) * (1 - 0.6 * t) * DEG * rng.range(0.8, 1.2);
  const upturn = (g.tipUpturn ?? 24) * (1 - 0.5 * t) * DEG;
  const angAt = s => pitch0 - sag * s * s + (s > 0.68 ? upturn * (s - 0.68) / 0.32 : 0);
  // Length so that the tip reaches the crown profile at the height the tip sags to (the profile
  // measured at the limb's base would pull drooping crowns in below their widest point).
  let horiz = 0;
  let rise = 0;
  for (let i = 0; i < 8; i++) {
    horiz += Math.cos(angAt((i + 0.5) / 8)) / 8;
    rise += Math.sin(angAt((i + 0.5) / 8)) / 8;
  }
  horiz = Math.max(0.3, horiz);
  const y0 = host.pos.y;
  // The needle sprays stick out past the shoot tips by about a spray length: the profile is the outline
  // of the needles, so the limb stops that much short of it (never below half its reach).
  const spray = (params.foliage?.leafSize ?? 0) * 0.9;
  const target = y => { const r = profile(y) * k; return Math.max(r * 0.5, r - spray); };
  let reach = target(y0);
  for (let i = 0; i < 3; i++) {
    const tipY = Math.max(ground, y0 + rise * (reach / horiz));
    reach = Math.max(target(y0), target(tipY));
  }
  if (reach < step * 0.8) return;
  const L = reach / horiz;
  const segs = Math.max(3, Math.round(L / step));
  const pts = [host.pos.clone()];
  let node = host;
  const limb = [];
  for (let i = 1; i <= segs; i++) {
    const s = i / segs;
    const a = angAt(s);
    const dir = out.clone().multiplyScalar(Math.cos(a)).addScaledVector(UP, Math.sin(a)).normalize();
    const p = pts[pts.length - 1].clone().addScaledVector(dir, L / segs);
    p.y = Math.max(p.y, ground + 0.02 * i * step);
    pts.push(p);
    node = addNode(node, p, dir, 1, { isScaffold: true });
    limb.push(node);
  }

  // Side shoots: alternate left and right along the outer part of the limb, forward and hanging a little
  // (Norway spruce side shoots hang from the limbs in a comb). Low limbs are bare near the stem.
  const bare = (g.bareInner ?? 0.18) + 0.25 * Math.max(0, 1 - t / 0.3);
  const hang = (g.sideHang ?? 22) * (1 - 0.5 * t) * DEG;
  const fwd = (g.sideAngle ?? 52) * DEG;
  for (let i = 0; i < limb.length - 1; i++) {
    const f = (i + 1) / limb.length;
    if (f < bare) continue;
    for (const sg of (rng.next() < (g.sidePairs ?? 0.35) ? [-1, 1] : [i % 2 ? 1 : -1])) {
      const along = limb[i].dir;
      const lat = new THREE.Vector3().crossVectors(UP, along);
      if (lat.lengthSq() < 1e-6) lat.copy(side);
      lat.normalize().multiplyScalar(sg);
      const ls = L * (g.sideLength ?? 0.34) * (1 - 0.6 * f) * rng.range(0.75, 1.15);
      if (ls < step * 0.35) continue;
      const a = fwd + rng.signed() * 0.15;
      const d0 = along.clone().multiplyScalar(Math.cos(a)).addScaledVector(lat, Math.sin(a));
      d0.y -= Math.sin(hang) * 0.6;
      d0.normalize();
      const n2 = Math.max(2, Math.round(ls / (step * 0.7)));
      let sNode = limb[i];
      let d = d0.clone();
      const shoot = [];
      for (let k = 1; k <= n2; k++) {
        d.y -= Math.sin(hang) * 0.35 / n2;
        d.normalize();
        const p = sNode.pos.clone().addScaledVector(d, ls / n2);
        p.y = Math.max(p.y, ground);
        sNode = addNode(sNode, p, d, 2);
        shoot.push(sNode);
      }
      // Short third-order pairs on the longer side shoots.
      if (ls > step * 2.2 && shoot.length >= 2) {
        const mid = shoot[Math.floor(shoot.length / 2) - 1];
        for (const s3 of [-1, 1]) {
          const lat3 = new THREE.Vector3().crossVectors(UP, mid.dir).normalize().multiplyScalar(s3);
          const d3 = mid.dir.clone().multiplyScalar(0.7).addScaledVector(lat3, 0.7);
          d3.y -= 0.12;
          d3.normalize();
          const l3 = ls * 0.36 * rng.range(0.8, 1.2);
          const p = mid.pos.clone().addScaledVector(d3, l3);
          p.y = Math.max(p.y, ground);
          addNode(mid, p, d3, 3);
        }
      }
    }
  }
}

/**
 * Needle-spray leaf sites along every limb and shoot: pairs of sprays leaving the shoot forward at
 * `foliage.sprayAngle` degrees, alternately tilted up and down round the shoot (a bottlebrush, not a flat
 * frond), one spray along each shoot tip. `makeLeafQuat(axis, roll)` is growth.js' leaf frame.
 */
export function coniferLeafSites({ params, chains, crown, rng, makeLeafQuat }) {
  const f = params.foliage;
  const H = params.height;
  const density = Number.isFinite(f.density) ? THREE.MathUtils.clamp(f.density, 0.5, 2.5) : 1;
  const spacing = f.leafSize * (f.sprayStep ?? 0.45) / density;
  const spread = (f.sprayAngle ?? 48) * DEG;
  const { crownBase, crownHeight, profile } = crown;
  const sites = [];
  const tmp = new THREE.Vector3();

  const push = (origin, axis, roll, size, chain, terminal, lin) => {
    const r = Math.hypot(origin.x, origin.z);
    const R = Math.max(0.05, profile(origin.y));
    const depth = THREE.MathUtils.clamp(1 - r / R, 0, 1);
    const heightFrac = THREE.MathUtils.clamp((origin.y - crownBase) / Math.max(1, crownHeight), 0, 1);
    sites.push({
      index: sites.length,
      origin,
      quat: makeLeafQuat(axis, roll),
      size,
      canopyDepth: THREE.MathUtils.clamp(depth * 0.85 + (1 - heightFrac) * 0.1, 0, 1),
      heightFrac,
      isInnerCrown: depth > 0.6,
      pigment: (chain.tone - 0.5) * 0.7 + (lin - 0.5) * 0.4,
      terminal,
      chainId: chain.id,
      pairGroup: -1,
    });
  };

  for (const chain of chains) {
    if (chain.isRoot || chain.isSnag || chain.isTrunk) continue;
    const secs = chain.sections;
    if (secs.length < 2 || chain.length < 1e-3) continue;
    chain.tone = rng.next();
    // Limbs carry sprays on their outer part only; their side shoots cover the rest.
    const start = chain.order <= 1 ? 0.45 : 0.08;
    const len = chain.length * (1 - start);
    const n = Math.max(1, Math.round(len / spacing));
    let si = 0;
    for (let s = 0; s < n; s++) {
      const lin = (s + rng.range(0.2, 0.8)) / n;
      const dist = chain.length * (start + (1 - start) * lin);
      while (si < secs.length - 2 && secs[si + 1].distance < dist) si++;
      const a = secs[si], b = secs[si + 1];
      const fr = THREE.MathUtils.clamp((dist - a.distance) / Math.max(1e-6, b.distance - a.distance), 0, 1);
      const pos = a.pos.clone().lerp(b.pos, fr);
      const tan = a.tangent.clone().lerp(b.tangent, fr).normalize();
      const radius = THREE.MathUtils.lerp(a.radius, b.radius, fr);
      const lat = tmp.crossVectors(UP, tan);
      if (lat.lengthSq() < 1e-6) lat.set(1, 0, 0);
      lat.normalize();
      const up = new THREE.Vector3().crossVectors(tan, lat).normalize();
      const tilt = (s % 2 ? 1 : -1) * (f.sprayTilt ?? 0.5);
      for (const sg of [-1, 1]) {
        const ang = spread * rng.range(0.8, 1.15);
        const axis = tan.clone().multiplyScalar(Math.cos(ang))
          .addScaledVector(lat, sg * Math.sin(ang) * Math.cos(tilt))
          .addScaledVector(up, Math.sin(ang) * Math.sin(tilt) * 0.6);
        axis.y -= rng.range(0.05, 0.25) * (f.sprayDroop ?? 1);
        axis.normalize();
        const origin = pos.clone().addScaledVector(axis, Math.max(0.002, radius * 0.6));
        const size = f.leafSize * (1 + rng.signed() * f.leafVariance) * (0.8 + 0.3 * lin) * (chain.order >= 3 ? 0.8 : 1);
        // Spray faces roll with the tilt, so the shoot is covered from above and the sides.
        push(origin, axis, sg * tilt * 0.8 + rng.signed() * 0.25, size, chain, false, lin);
      }
    }
    // The shoot tip: one spray straight on.
    const tip = secs[secs.length - 1];
    const tAxis = tip.tangent.clone();
    tAxis.y -= 0.1;
    tAxis.normalize();
    push(tip.pos.clone(), tAxis, rng.signed() * 0.3, f.leafSize * 0.95 * (1 + rng.signed() * f.leafVariance * 0.5), chain, true, 1);
  }
  // Nothing below the ground.
  const kept = sites.filter(s => s.origin.y > H * 0.004);
  kept.forEach((s, i) => { s.index = i; });
  return kept;
}
