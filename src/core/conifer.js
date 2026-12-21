/**
 * TreeSong conifers: an excurrent leader with whorls of limbs, side shoots along every limb, and
 * needled shoot segments as leaf sites.
 *
 * Space colonization grows broadleaf crowns well but not the strict whorled frame of a spruce, so a
 * conifer's branches are laid out directly here and then go through the same pipe model, chains, roots,
 * snags and wood mesher as every other tree (growth.js). Its foliage is the needle template of
 * foliage.js: single opaque needle triangles round a thin core, one shoot segment per leaf site.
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
/** Side shoots grow third-order pairs only when longer than this many needle lengths. */
const THIRD_ORDER_MIN_NEEDLES = 4.5;
/** The needled leader shoot over the top, in whorl spacings. */
const LEADER_SHOOT = 1.9;

/** Whether these tree parameters describe a conifer (whorled frame and needled shoots). */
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
  const [kMin, kMax] = g.limbReach ?? [0.88, 1.12];
  // The skirt: the lowest limbs sag toward the ground but stay this far above it.
  const ground = H * (g.skirtFloor ?? 0.006);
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
      growLimb({ params, rng, addNode, host, az, t, profile, k: rng.range(kMin, kMax), ground, step });
    }
    // An occasional small limb between the whorls fills the gaps on the leader: shorter, nearly level
    // and stiffer than the whorl limbs, so the tiers stay apart.
    if (rng.next() < (g.interWhorl ?? 0.6)) {
      const yy = y + spacing * rng.range(0.3, 0.7);
      growLimb({
        params, rng, addNode, host: leaderAt(yy), az: rng.range(0, Math.PI * 2), t: yy / H,
        profile, k: rng.range(0.5, 0.8), ground, step, between: true,
      });
    }
    y += spacing * rng.range(0.85, 1.15);
    whorl++;
  }
  return { leader, trunkTopY: crownBase };
}

function growLimb({ params, rng, addNode, host, az, t, profile, k, ground, step, between = false }) {
  const g = params.growth;
  const out = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
  const side = new THREE.Vector3(-out.z, 0, out.x);
  // Low limbs leave the stem level or a little down, sag, and turn up at the tips; high limbs rise.
  const [p0, p1] = g.limbPitch ?? [-14, 34];
  const pitch0 = (between ? 2 + rng.signed() * 8 : p0 + (p1 - p0) * t + rng.signed() * 6) * DEG;
  const sag = (g.limbSag ?? 30) * (between ? 0.4 : 1 - 0.6 * t) * DEG * rng.range(0.8, 1.2);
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
  // The needles stick out past the shoot tips by about a needle length (half a leaf segment): the profile is
  // the outline of the needles, so the limb stops that much short of it (never below half its reach).
  const needle = (params.foliage?.leafSize ?? 0) * 0.5;
  const target = y => { const r = profile(y) * k; return Math.max(r * 0.5, r - needle); };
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
  // (Norway spruce side shoots hang from the limbs in a comb). Low limbs are bare near the stem (`bareLow` more
  // of their length at the ground, fading out by a third of the height), so the trunk shows under the skirt.
  const bare = (g.bareInner ?? 0.18) + (g.bareLow ?? 0.22) * Math.max(0, 1 - t / 0.33);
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
      // The shoot bends down along its length (`sideDroop`): long shoots hang as drooping strands.
      const droop = Math.sin(hang) * (g.sideDroop ?? 0.35) * rng.range(0.8, 1.2);
      for (let k = 1; k <= n2; k++) {
        d.y -= droop / n2;
        d.normalize();
        const p = sNode.pos.clone().addScaledVector(d, ls / n2);
        p.y = Math.max(p.y, ground);
        sNode = addNode(sNode, p, d, 2);
        shoot.push(sNode);
      }
      // Third-order pairs along the long side shoots only (over about 4.5 needle lengths), shorter toward
      // the shoot's tip: the fine herringbone that fills a spruce's sprays. Two pairs, three on shoots over
      // 7 needle lengths (`thirdPairs` at most). Shorter shoots get none: stubs would only make tufts.
      const pairs = ls > needle * THIRD_ORDER_MIN_NEEDLES
        ? Math.min(g.thirdPairs ?? 1, 2 + (ls > needle * 7 ? 1 : 0), Math.floor(ls / (step * 1.1)))
        : 0;
      for (let q = 0; q < pairs && shoot.length >= 2; q++) {
        const fq = pairs === 1 ? 0.5 : 0.3 + (0.48 * q) / (pairs - 1);
        const host3 = shoot[Math.min(shoot.length - 2, Math.max(0, Math.round(fq * shoot.length) - 1))];
        for (const s3 of [-1, 1]) {
          const lat3 = new THREE.Vector3().crossVectors(UP, host3.dir).normalize().multiplyScalar(s3);
          const d3 = host3.dir.clone().multiplyScalar(0.7).addScaledVector(lat3, 0.7);
          d3.y -= 0.15;
          d3.normalize();
          const l3 = ls * 0.38 * (1 - 0.5 * fq) * rng.range(0.8, 1.2);
          const p = host3.pos.clone().addScaledVector(d3, l3);
          p.y = Math.max(p.y, ground);
          addNode(host3, p, d3, 3);
        }
      }
    }
  }
}

/**
 * Needle leaf sites: every shoot is cut into segments about `foliage.leafSize` long (two needle lengths),
 * each one a site whose template (foliage.js, makeNeedleTemplate) clothes it in needles. A site's `size` is
 * that nominal segment, the same everywhere, so every needle has the same length whatever the density; its
 * `length` is its real stretch of shoot, so the sites tile each shoot exactly (a short shoot gets one short
 * site, not a whole segment) and its needle rings, set by the budget, are in proportion to it. The segment's
 * top faces up, so the shoots are bare underneath like a Norway spruce's. Limbs carry needles on their outer
 * part only; their side shoots cover the rest. The leader carries a needled shoot over the top. `site.order`
 * is the shoot's branch order (the leader's top shoot counts as 1). `site.needleTone` shifts the needle
 * palette: outer shoots and the young growth toward a shoot's tip are lighter, the inner crown darker.
 * `makeLeafQuat(axis, roll)` is growth.js' leaf frame.
 */
export function coniferLeafSites({ params, chains, crown, rng, makeLeafQuat }) {
  const f = params.foliage;
  const H = params.height;
  // Density sets how closely the needle rings sit (foliage.js), never the segment or the needle length.
  const segment = f.leafSize;
  const { crownBase, crownHeight, profile } = crown;
  const sites = [];
  // The leader: its top stretch is a needled shoot. The chain that reaches highest (the pipe model may end
  // the trunk chain below the top and carry the leader on as an order-0 branch).
  let leader = null;
  for (const c of chains) {
    if (c.isRoot || c.isSnag || c.order > 0 || c.sections.length < 2) continue;
    if (!leader || c.sections.at(-1).pos.y > leader.sections.at(-1).pos.y) leader = c;
  }
  const leaderShoot = LEADER_SHOOT * H * (params.growth.whorlSpacing ?? 0.035);

  for (const chain of chains) {
    if (chain.isRoot || chain.isSnag) continue;
    if (chain.isTrunk && chain !== leader) continue;
    const secs = chain.sections;
    if (secs.length < 2 || chain.length < 1e-3) continue;
    const tone = rng.next();
    const isLeader = chain === leader;
    const order = isLeader ? 1 : chain.order;
    const start = isLeader
      ? Math.max(0, 1 - leaderShoot / chain.length)
      : chain.order <= 1 ? 0.35 : 0;
    const len = chain.length * (1 - start);
    // (The leader's sites are never longer than a segment, so the last one starts within a segment of the top.)
    const n = Math.max(1, isLeader ? Math.ceil(len / segment) : Math.round(len / segment));
    const segLen = len / n;
    // The axis runs along the shoot for the site's length.
    let si = 0;
    for (let s = 0; s < n; s++) {
      const dist = chain.length * start + s * segLen;
      while (si < secs.length - 2 && secs[si + 1].distance < dist) si++;
      const a = secs[si], b = secs[si + 1];
      const fr = THREE.MathUtils.clamp((dist - a.distance) / Math.max(1e-6, b.distance - a.distance), 0, 1);
      const origin = a.pos.clone().lerp(b.pos, fr);
      // The segment's own direction, start to end (a chord follows the shoot's droop).
      const endDist = Math.min(chain.length, dist + segLen);
      let sj = si;
      while (sj < secs.length - 2 && secs[sj + 1].distance < endDist) sj++;
      const c = secs[sj], d = secs[sj + 1];
      const fe = THREE.MathUtils.clamp((endDist - c.distance) / Math.max(1e-6, d.distance - c.distance), 0, 1);
      const axis = c.pos.clone().lerp(d.pos, fe).sub(origin);
      if (axis.lengthSq() < 1e-10) axis.copy(a.tangent);
      axis.normalize();
      const r = Math.hypot(origin.x, origin.z);
      const R = Math.max(0.05, profile(origin.y));
      const radial = isLeader ? 1 : THREE.MathUtils.clamp(r / R, 0, 1);
      const heightFrac = THREE.MathUtils.clamp((origin.y - crownBase) / Math.max(1, crownHeight), 0, 1);
      const lin = (s + 0.5) / n;
      const depth = 1 - radial;
      sites.push({
        index: sites.length,
        origin,
        quat: makeLeafQuat(axis, rng.signed() * 0.2),
        size: segment,
        length: segLen,
        // where the site starts along the needled stretch of its shoot, and that stretch's length (the shoot
        // tip's taper, foliage.js)
        along: s * segLen,
        shootLength: len,
        order,
        canopyDepth: THREE.MathUtils.clamp(depth * 0.85 + (1 - heightFrac) * 0.1, 0, 1),
        heightFrac,
        isInnerCrown: depth > 0.6,
        pigment: (tone - 0.5) * 0.7 + (lin - 0.5) * 0.4,
        terminal: s === n - 1,
        chainId: chain.id,
        pairGroup: -1,
        // Palette shift: outer shoots lighter, limbs a little darker, the young tip growth lightest.
        needleTone: 0.2 * radial - 0.06 * (order <= 1 ? 1 : 0) + 0.3 * lin ** 1.5 - 0.16 + (tone - 0.5) * 0.06,
      });
    }
  }
  // Nothing below the ground.
  const kept = sites.filter(s => s.origin.y > H * 0.004);
  kept.forEach((s, i) => { s.index = i; });
  return kept;
}
