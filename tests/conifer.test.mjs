import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { SPECIES, SPECIES_LIST, LeafShape, CONIFER_SHAPES } from '../src/core/species.js';
import { TreeSongTree, LOD_PRESETS, REALTIME_LOD_KEYS } from '../src/core/tree.js';
import {
  getLeafTemplates, NEEDLE_STATIONS, NEEDLE_LENGTH, needleTrisPerSegment, coniferNeedleLayout, coniferNeedleLength,
  minNeedleSpacing,
} from '../src/core/foliage.js';
import { isConifer, coniferCrown } from '../src/core/conifer.js';
import { buildRemixAsset, remixTextureSet } from '../src/export/remix.js';
import { createNodeRemixTextureProvider } from '../src/cli/remix-images.js';
import { decodeBC1, parseDds } from '../src/export/remix-textures.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const linear = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);

function findSpec(layer, usdPath) {
  const [primPath, property] = usdPath.split('.');
  let prim = { children: layer.prims };
  for (const name of primPath.split('/').filter(Boolean)) prim = prim?.children?.find(p => p.name === name);
  return property ? prim?.properties?.find(p => p.name === property) : prim;
}

/** Mean linear color of one atlas tile (4 x 2 tiles, tile 0 top left) at a small mip. */
async function tileMean(provider, file, tile, level = 4) {
  const bytes = await provider.get(file);
  const { width, height, offset } = parseDds(bytes).levels[level];
  const px = decodeBC1(bytes, width, height, offset);
  const stride = px.length / (width * height);
  const tw = width / 4, th = height / 2;
  const x0 = (tile % 4) * tw, y0 = Math.floor(tile / 4) * th;
  const sum = [0, 0, 0];
  let n = 0;
  // the inner half of the tile: clear of the inset bleed
  for (let y = y0 + th / 4; y < y0 + (3 * th) / 4; y++) {
    for (let x = x0 + tw / 4; x < x0 + (3 * tw) / 4; x++) {
      const i = y * width + x;
      for (let c = 0; c < 3; c++) sum[c] += linear(px[i * stride + c]);
      n++;
    }
  }
  return sum.map(v => v / n);
}

test('Norway spruce is a conifer: whorled frame, grounded leader, no floating shoots, LOD budgets', () => {
  const sp = SPECIES.norway_spruce;
  assert.ok(sp, 'norway_spruce species exists');
  assert.ok(SPECIES_LIST.some(s => s.id === 'norway_spruce'));
  assert.ok(isConifer(sp));
  assert.ok(CONIFER_SHAPES.has(sp.foliage.shape));
  for (const s of SPECIES_LIST) if (s.id !== 'norway_spruce') assert.ok(!isConifer(s), `${s.id} is not a conifer`);

  const tree = new TreeSongTree('norway_spruce');
  tree.grow();
  const { chains } = tree.skeleton;
  const trunk = chains.find(c => c.isTrunk);
  assert.ok(trunk.sections[0].pos.y <= 0.1, 'leader starts at the ground');
  // (the pipe model may end the trunk chain below the top and carry the leader on as an order-0 branch)
  const leaderTop = Math.max(...chains.filter(c => !c.isRoot && c.order === 0).map(c => c.sections.at(-1).pos.y));
  assert.ok(leaderTop > sp.height * 0.98, `the leader reaches the top (${leaderTop.toFixed(2)} m)`);
  assert.ok(trunk.sections[0].radius > trunk.sections.at(-1).radius, 'the leader tapers');
  for (const ch of chains) {
    if (ch.parentChainId < 0 || ch.isRoot || ch.isSnag) continue;
    const parent = chains[ch.parentChainId];
    const d = Math.min(...parent.sections.map(s => s.pos.distanceTo(ch.sections[0].pos)));
    assert.ok(d < 0.002, `shoot chain ${ch.id} floats ${d.toFixed(4)} m from its parent`);
  }
  assert.ok(chains.length > 500, `a spruce has many limbs and shoots (${chains.length} chains)`);
  assert.ok(tree.skeleton.leafSites.length > 1200, `needled segments along every shoot (${tree.skeleton.leafSites.length})`);

  let prev = Infinity;
  for (const key of REALTIME_LOD_KEYS) {
    const preset = LOD_PRESETS[key];
    const stats = tree.rebuild(preset);
    assert.ok(stats.totalTris <= preset.targetTris, `${key}: ${stats.totalTris} over ${preset.targetTris}`);
    assert.ok(stats.totalTris <= prev, `${key}: LODs must not grow`);
    assert.ok(stats.foliageTris > stats.totalTris * 0.3, `${key}: most of the budget goes to needles`);
    for (const geom of [tree.woodMesh.geometry, tree.foliageMesh.geometry]) {
      const pos = geom.attributes.position.array;
      for (let i = 0; i < pos.length; i++) assert.ok(Number.isFinite(pos[i]), `${key}: non-finite position`);
    }
    prev = stats.totalTris;
  }
  tree.dispose();
});

test('spruce tiers: the skirt stays off the ground, third-order pairs only on long shoots, shoot tips taper', () => {
  const tree = new TreeSongTree('norway_spruce');
  tree.grow();
  const H = tree.params.height;
  const floor = H * tree.params.growth.skirtFloor;
  const needle = coniferNeedleLength(tree.params);
  const { chains, leafSites } = tree.skeleton;
  let low = Infinity;
  const perOrder = [0, 0, 0, 0];
  const len3 = [];
  for (const c of chains) {
    if (c.isRoot || c.isSnag || c.isTrunk) continue;
    perOrder[c.order]++;
    if (c.order === 3) len3.push(c.length);
    for (const s of c.sections) low = Math.min(low, s.pos.y);
  }
  assert.ok(low >= floor - 1e-3, `lowest shoot ${low.toFixed(2)} m, skirt floor ${floor.toFixed(2)} m`);
  assert.ok(low < floor + 0.3, `the lowest limbs reach down to the skirt floor (${low.toFixed(2)} m)`);
  // Third-order pairs grow on the long side shoots only: no stubs shorter than a needle.
  assert.ok(perOrder[3] > 0, `third-order shoots ${perOrder[3]}, side shoots ${perOrder[2]}`);
  const mean3 = len3.reduce((a, b) => a + b, 0) / len3.length;
  assert.ok(mean3 > needle, `third-order shoots ${mean3.toFixed(2)} m long on average, needles ${needle.toFixed(2)} m`);
  // The light presets leave them out.
  for (const tier of ['mid', 'far']) {
    const { sites } = coniferNeedleLayout(tree.params, leafSites, { needleSpacing: 0.2 }, tier);
    assert.ok(sites.length > 0 && sites.every(s => s.order < 3), `${tier}: no third-order needles`);
  }
  assert.ok(coniferNeedleLayout(tree.params, leafSites, { needleSpacing: 0.2 }, 'hero').sites.some(s => s.order === 3));

  // A shoot's last segment is narrower than the one before it: its needles lie closer in toward the tip.
  // The geometry holds the sites of coniferNeedleLayout in order, each its template's vertex count.
  const detail = tree.fitBudget(LOD_PRESETS.remixLite.targetTris, LOD_PRESETS.remixLite);
  const { foliage } = tree.buildGeometries(detail);
  const layout = coniferNeedleLayout(tree.params, leafSites, detail, detail.leafTier);
  const pos = foliage.attributes.position.array;
  const spread = { tip: [], inner: [] };
  const p = new THREE.Vector3();
  const axis = new THREE.Vector3();
  let v0 = 0;
  layout.sites.forEach((site, k) => {
    const V = getLeafTemplates(tree.params.foliage.shape, detail.leafTier, tree.params.foliage.baseHex, -1, false, layout.rings[k], layout.sparse)[0].positions.length / 3;
    axis.set(0, 1, 0).applyQuaternion(site.quat);
    let sum = 0, n = 0;
    for (let j = 0; j < V; j++) {
      p.fromArray(pos, (v0 + j) * 3).sub(site.origin);
      const along = p.dot(axis) / site.length;
      if (along < 0.75) continue;
      sum += p.addScaledVector(axis, -p.dot(axis)).length() / site.size;
      n++;
    }
    v0 += V;
    if (n && site.length > site.size * 0.5) (site.terminal ? spread.tip : spread.inner).push(sum / n);
  });
  assert.equal(v0, pos.length / 3, 'every vertex belongs to a site of the layout');
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  assert.ok(spread.tip.length > 100 && spread.inner.length > 100);
  assert.ok(mean(spread.tip) < mean(spread.inner) * 0.8,
    `tip segments ${mean(spread.tip).toFixed(3)} vs inner ${mean(spread.inner).toFixed(3)} wide at their far end`);
  foliage.dispose();
  tree.dispose();
});

test('a conifer crown follows crown.profile, skirt included', () => {
  const profile = [[0, 0.3], [0.15, 0.32], [0.5, 0.18], [0.8, 0.07], [1, 0]];
  const tree = new TreeSongTree('norway_spruce', { crown: { profile } });
  const H = tree.params.height;
  const crown = coniferCrown(tree.params);
  assert.ok(Math.abs(crown.profile(0.5 * H) - 0.18 * H) < 1e-6);
  assert.equal(crown.profile(H), 0);

  // remixLite keeps every shoot segment at its own size
  const { foliage } = tree.buildGeometries(LOD_PRESETS.remixLite);
  const pos = foliage.attributes.position.array;
  const bands = [[0.04, 0.12], [0.2, 0.3], [0.45, 0.55], [0.7, 0.8]];
  for (const [lo, hi] of bands) {
    const r = [];
    for (let i = 0; i < pos.length; i += 3) {
      const h = pos[i + 1] / H;
      if (h >= lo && h < hi) r.push(Math.hypot(pos[i], pos[i + 2]));
    }
    assert.ok(r.length > 100, `needles between ${lo} and ${hi} of the height`);
    r.sort((a, b) => a - b);
    const p95 = r[Math.floor(r.length * 0.95)];
    const want = crown.profile(((lo + hi) / 2) * H);
    assert.ok(p95 > want * 0.75 && p95 < want * 1.35, `band ${lo}-${hi}: radius ${p95.toFixed(2)} vs profile ${want.toFixed(2)}`);
  }
  // the skirt: needles close to the ground
  let low = Infinity;
  for (let i = 1; i < pos.length; i += 3) low = Math.min(low, pos[i]);
  assert.ok(low < 0.05 * H, `lowest needles at ${low.toFixed(2)} m`);
  foliage.dispose();
  tree.dispose();
});

test('conifer shoots are single needle triangles, opaque, round the top and sides of the shoot', () => {
  const tree = new TreeSongTree('norway_spruce');
  tree.rebuild(LOD_PRESETS.lod1);
  assert.equal(tree.foliageMaterial.transparent, false);
  assert.equal(tree.foliageMaterial.alphaTest, 0);
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
  for (const tier of ['ultra', 'high', 'hero', 'mid', 'far']) {
    for (const stations of [undefined, 1, 6]) {
      for (const tpl of getLeafTemplates(LeafShape.Spruce, tier, 0x464d31, -1, false, stations)) {
        const want = stations ?? NEEDLE_STATIONS[tier];
        assert.equal(tpl.indices.length / 3, needleTrisPerSegment(want), `${tier}/${want}: triangles`);
        assert.equal(tpl.needleCount, want * 5);
        // Every needle has its own root height: the five of a ring never start from one point.
        const roots = [];
        for (let t = 0; t < tpl.needleCount; t++) roots.push(tpl.rootY[tpl.indices[t * 3]]);
        for (let r = 0; r < want; r++) {
          const ring = roots.filter(y => Math.floor(y * want) === r).sort((x, y) => x - y);
          if (ring.length < 2) continue;
          assert.ok((ring.at(-1) - ring[0]) * want > 0.4, `${tier}/${want}: ring ${r} spans ${(ring.at(-1) - ring[0]).toFixed(3)}`);
          for (let i = 1; i < ring.length; i++) assert.ok((ring[i] - ring[i - 1]) * want > 0.05, `${tier}/${want}: two needles of ring ${r} start together`);
        }
        assert.ok(tpl.uvs.every(x => x >= 0 && x <= 1), 'UVs inside the palette');
        const p = tpl.positions;
        let tipZ = 0;
        for (let t = 0; t < tpl.needleCount; t++) {
          const [a, b, c] = tpl.indices.slice(t * 3, t * 3 + 3);
          // a needle: a narrow triangle about NEEDLE_LENGTH long, its front toward its normal
          const tip = [a, b, c].reduce((m, i) => (p[i * 3 + 1] > p[m * 3 + 1] ? i : m), a);
          e1.set(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]);
          e2.set(p[c * 3] - p[a * 3], p[c * 3 + 1] - p[a * 3 + 1], p[c * 3 + 2] - p[a * 3 + 2]);
          const area = e1.clone().cross(e2);
          n.fromArray(tpl.normals, a * 3);
          assert.ok(area.dot(n) > 0, `${tier}: needle ${t} faces away from its normal`);
          const len = Math.max(e1.length(), e2.length());
          assert.ok(len > NEEDLE_LENGTH * 0.6 && len < NEEDLE_LENGTH * 1.25, `${tier}: needle ${t} is ${len.toFixed(3)} long`);
          assert.ok(area.length() / 2 < len * NEEDLE_LENGTH * 0.15, `${tier}: needle ${t} is a strip, not a card`);
          // bare underneath: the side ranks may dip a little, no needle points down from the underside
          assert.ok(p[tip * 3 + 2] > -0.5 * NEEDLE_LENGTH, `${tier}: needle ${t} hangs under the shoot`);
          tipZ += p[tip * 3 + 2];
          // v: the root darker than the tip
          assert.ok(tpl.uvs[tip * 2 + 1] >= Math.min(tpl.uvs[a * 2 + 1], tpl.uvs[b * 2 + 1], tpl.uvs[c * 2 + 1]));
        }
        assert.ok(tipZ / tpl.needleCount > 0.2 * NEEDLE_LENGTH, `${tier}: the needles cover the top of the shoot`);
      }
    }
  }
  tree.dispose();
});

test('a conifer spends its budget on needle-ring spacing and keeps every shoot', () => {
  const tree = new TreeSongTree('norway_spruce');
  tree.grow();
  const sites = tree.skeleton.leafSites.length;
  const rich = tree.fitBudget(120000, { leafTier: 'hero' });
  const lean = tree.fitBudget(60000, { leafTier: 'hero' });
  assert.equal(rich.maxLeafSites, sites, 'a big budget keeps every segment');
  assert.equal(lean.maxLeafSites, sites, 'a smaller one too');
  assert.ok(rich.needleSpacing < lean.needleSpacing, `rings every ${rich.needleSpacing.toFixed(3)} m against ${lean.needleSpacing.toFixed(3)} m`);
  // Sites tile the shoots: their lengths add up to the shoot length outside the bare limb bases, plus the
  // leader's top shoot (no whole segment on a short shoot).
  let shootLength = 0;
  for (const ch of tree.skeleton.chains) {
    if (ch.isRoot || ch.isSnag || ch.isTrunk || ch.order === 0) continue;
    shootLength += ch.length * (ch.order <= 1 ? 0.65 : 1);
  }
  const covered = tree.skeleton.leafSites.reduce((sum, s) => sum + s.length, 0);
  assert.ok(covered > shootLength * 0.95 && covered <= shootLength * 1.1, `${covered.toFixed(1)} m of ${shootLength.toFixed(1)} m`);
  for (const s of tree.skeleton.leafSites) assert.ok(s.length <= s.size * 1.5 + 1e-9, `site ${s.index}: ${s.length} m`);
  const sizes = new Set(tree.skeleton.leafSites.map(site => site.size));
  assert.equal(sizes.size, 1, 'every segment (so every needle) has the same length');
  tree.dispose();
});

test('conifer budgets: the triangles follow the budget smoothly, the LODs stay inside theirs', () => {
  const tree = new TreeSongTree('norway_spruce');
  tree.grow();
  const cap = minNeedleSpacing(tree.params);
  let capped = 0;
  for (let budget = 20000; budget <= 250000; budget += 10000) {
    const { wood, foliage, stats } = tree.buildGeometries({ targetTris: budget, leafTier: 'hero' });
    assert.ok(stats.totalTris <= budget, `${budget}: ${stats.totalTris}`);
    if (stats.detail.needleSpacing <= cap * (1 + 1e-9)) capped++;
    else assert.ok(stats.totalTris >= budget * 0.92, `${budget}: only ${stats.totalTris} used`);
    wood.dispose();
    foliage.dispose();
  }
  assert.equal(capped, 0, `the density cap stops ${capped} of the budgets`);
  for (const key of [...REALTIME_LOD_KEYS, 'remixLite', 'remix']) {
    const { wood, foliage, stats } = tree.buildGeometries(LOD_PRESETS[key]);
    assert.ok(stats.totalTris <= LOD_PRESETS[key].targetTris, `${key}: ${stats.totalTris}`);
    wood.dispose();
    foliage.dispose();
  }
  tree.dispose();
});

test('spruce skirt: open under the lowest limbs, no bare-wood patches on the bole', () => {
  const tree = new TreeSongTree('norway_spruce');
  const H = tree.params.height;
  const { wood, foliage } = tree.buildGeometries({ ...LOD_PRESETS.remixLite, targetTris: 160000 });
  const pos = foliage.attributes.position.array;
  let low = Infinity, below = 0;
  const n = pos.length / 3;
  for (let i = 1; i < pos.length; i += 3) {
    low = Math.min(low, pos[i]);
    if (pos[i] < 0.08 * H) below++;
  }
  // nothing hangs to the ground, and only the skirt's drooping tips reach under 2 m (of a 24 m tree)
  assert.ok(low > 0.035 * H, `lowest needles at ${low.toFixed(2)} m`);
  assert.ok(below / n < 0.03, `${(100 * below / n).toFixed(1)}% of the needles below ${(0.08 * H).toFixed(1)} m`);
  // the bole carries no wounds, chips or knotholes (their bare wood reads as a pale patch under the skirt);
  // the dead snags keep their broken ends
  const { activeWounds, activeChips, activeHollows } = wood.userData.woodStats;
  assert.deepEqual([activeWounds, activeChips, activeHollows], [0, 0, 0]);
  wood.dispose(); foliage.dispose(); tree.dispose();
});

test('a spruce fills a 160k budget, a narrow crown too', () => {
  const narrow = [[0, 0.17], [0.15, 0.19], [0.35, 0.15], [0.6, 0.1], [0.85, 0.04], [1, 0]];
  for (const overrides of [{}, { crown: { profile: narrow } }]) {
    const tree = new TreeSongTree('norway_spruce', overrides);
    const { wood, foliage, stats } = tree.buildGeometries({ ...LOD_PRESETS.remixLite, targetTris: 160000 });
    assert.ok(stats.totalTris <= 160000 && stats.totalTris >= 160000 * 0.98,
      `${overrides.crown ? 'narrow crown' : 'default'}: ${stats.totalTris} of 160000`);
    wood.dispose(); foliage.dispose(); tree.dispose();
  }
});

test('spruce shoots end in a point: the last needles are shorter and lie along the shoot', () => {
  const tree = new TreeSongTree('norway_spruce');
  tree.grow();
  const detail = tree.fitBudget(160000, { ...LOD_PRESETS.remixLite });
  const { foliage } = tree.buildGeometries(detail);
  const layout = coniferNeedleLayout(tree.params, tree.skeleton.leafSites, detail, detail.leafTier);
  const tpl = (rings) => getLeafTemplates(tree.params.foliage.shape, detail.leafTier, tree.params.foliage.baseHex, -1, false, rings, layout.sparse)[0];
  const pos = foliage.attributes.position.array;
  const idx = foliage.index.array;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), axis = new THREE.Vector3();
  const groups = { tip: { len: [], spread: [] }, mid: { len: [], spread: [] } };
  let i0 = 0;
  layout.sites.forEach((site, k) => {
    const rings = layout.rings[k];
    const t = tpl(rings);
    axis.set(0, 1, 0).applyQuaternion(site.quat);
    for (let n = 0; n < rings * 5; n++) {
      const i = i0 + n * 3;
      const fr = (site.along + t.rootY[t.indices[n * 3]] * site.length) / site.shootLength;
      const g = fr > 0.95 ? groups.tip : fr > 0.25 && fr < 0.55 ? groups.mid : null;
      if (!g) continue;
      a.fromArray(pos, idx[i] * 3); b.fromArray(pos, idx[i + 1] * 3); c.fromArray(pos, idx[i + 2] * 3);
      const root = a.clone().add(b).multiplyScalar(0.5);
      const tipV = c.clone().sub(root);
      g.len.push(tipV.length());
      // how far the needle reaches out from the shoot, per unit of its length
      g.spread.push(tipV.clone().addScaledVector(axis, -tipV.dot(axis)).length() / tipV.length());
    }
    i0 += needleTrisPerSegment(rings) * 3;
  });
  const median = v => v.sort((x, y) => x - y)[v.length >> 1];
  assert.ok(groups.tip.len.length > 200 && groups.mid.len.length > 200);
  const lenRatio = median(groups.tip.len) / median(groups.mid.len);
  const spreadRatio = median(groups.tip.spread) / median(groups.mid.spread);
  assert.ok(lenRatio < 0.6, `tip needles ${lenRatio.toFixed(2)} of the mid-shoot length`);
  assert.ok(spreadRatio < 0.85, `tip needles spread ${spreadRatio.toFixed(2)} of the mid-shoot spread`);
  foliage.dispose();
  tree.dispose();
});

test('conifer density sets how closely the needles sit, never their length', () => {
  const needleLengths = (density) => {
    const tree = new TreeSongTree('norway_spruce', { foliage: { density } });
    const detail = tree.fitBudget(LOD_PRESETS.remix.targetTris, LOD_PRESETS.remix);
    const { wood, foliage } = tree.buildGeometries(detail);
    const sizes = new Set(tree.skeleton.leafSites.map(s => s.size));
    // the longest edge of each needle triangle: per site of the layout its first rings * 5 triangles are
    // needles (the core follows); the tapered last segments of the shoots are left out
    const layout = coniferNeedleLayout(tree.params, tree.skeleton.leafSites, detail, detail.leafTier);
    const pos = foliage.attributes.position.array;
    const idx = foliage.index.array;
    const lens = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    let i0 = 0;
    layout.sites.forEach((site, k) => {
      const rings = layout.rings[k];
      if (!site.terminal) {
        for (let t = 0; t < rings * 5; t++) {
          const i = i0 + t * 3;
          a.fromArray(pos, idx[i] * 3); b.fromArray(pos, idx[i + 1] * 3); c.fromArray(pos, idx[i + 2] * 3);
          lens.push(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)));
        }
      }
      i0 += needleTrisPerSegment(rings) * 3;
    });
    assert.equal(i0, idx.length);
    lens.sort((x, y) => x - y);
    const out = { sizes, median: lens[Math.floor(lens.length * 0.9)], spacing: detail.needleSpacing, tris: foliage.index.count / 3 };
    wood.dispose(); foliage.dispose(); tree.dispose();
    return out;
  };
  const thin = needleLengths(0.5);
  const thick = needleLengths(2.5);
  assert.deepEqual([...thin.sizes], [...thick.sizes], 'the same segment size');
  assert.ok(Math.abs(thin.median / thick.median - 1) < 0.03, `needles ${thin.median.toFixed(3)} m vs ${thick.median.toFixed(3)} m`);
  assert.ok(thick.spacing < thin.spacing, `rings every ${thick.spacing.toFixed(3)} m at 2.5, ${thin.spacing.toFixed(3)} m at 0.5`);
  assert.ok(thick.tris > thin.tris * 1.5, `${thick.tris} needle triangles at 2.5, ${thin.tris} at 0.5`);
});

test('the leader carries needles to the top', () => {
  const tree = new TreeSongTree('norway_spruce');
  tree.grow();
  const { chains, leafSites } = tree.skeleton;
  let top = null;
  for (const c of chains) for (const s of c.sections) if (!c.isRoot && (!top || s.pos.y > top.y)) top = s.pos;
  const segment = tree.params.foliage.leafSize;
  const near = Math.min(...leafSites.map(s => s.origin.distanceTo(top)));
  assert.ok(near <= segment, `nearest needle site ${near.toFixed(2)} m from the top (${top.y.toFixed(2)} m)`);
  const { foliage } = tree.buildGeometries(LOD_PRESETS.lod0);
  let high = 0;
  const pos = foliage.attributes.position.array;
  for (let i = 1; i < pos.length; i += 3) high = Math.max(high, pos[i]);
  assert.ok(high > top.y - 0.1, `needles reach ${high.toFixed(2)} m of ${top.y.toFixed(2)} m`);
  foliage.dispose();
  tree.dispose();
});

test('Remix export of a spruce: spruce maps, opaque leaves, evergreen atlas', async () => {
  const tree = new TreeSongTree('norway_spruce');
  const { wood, foliage } = tree.buildGeometries(LOD_PRESETS.lod2);
  const textures = remixTextureSet(tree.params);
  assert.equal(textures.leaf.albedo, 'leaf_norway_spruce_albedo.dds');
  assert.equal(textures.leaf.normal, 'leaf_spruce_normal.dds');
  const layer = buildRemixAsset(tree, { wood, foliage }, { upAxis: 'Y', metersPerUnit: 1, textures });
  const get = p => findSpec(layer, `/TreeSongTree/${p}`);
  assert.equal(get('Looks/Leaves/Shader.inputs:opacity_constant').value, 1);
  assert.equal(get('Looks/Leaves/Shader.inputs:blend_enabled').value, false);
  assert.equal(get('Looks/Leaves/Shader.inputs:use_legacy_alpha_state').value, false);
  assert.equal(get('Looks/Leaves/Shader.inputs:normalmap_texture').value, './textures/leaf_spruce_normal.dds');

  // Aged and dead needles stay evergreen-dark, not a broadleaf's yellow and orange.
  const provider = createNodeRemixTextureProvider(path.join(PUBLIC_DIR, 'textures'));
  const summer = await tileMean(provider, 'leaf_norway_spruce_albedo.dds', 0);
  const aged = await tileMean(provider, 'leaf_norway_spruce_albedo.dds', 3);
  const dead = await tileMean(provider, 'leaf_norway_spruce_albedo.dds', 7);
  const oakDead = await tileMean(provider, 'leaf_white_oak_albedo.dds', 7);
  const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  assert.ok(summer[1] > summer[0] && summer[1] > summer[2], `summer needles are green ${summer}`);
  assert.ok(aged[1] >= aged[0], `aged needles stay olive ${aged}`);
  assert.ok(lum(dead) < lum(oakDead) * 0.8, `dead needles ${dead} darker than dead oak leaves ${oakDead}`);
  wood.dispose();
  foliage.dispose();
  tree.dispose();
});

test('foliage.remixTint re-tints the exported leaf atlas', async () => {
  const provider = createNodeRemixTextureProvider(path.join(PUBLIC_DIR, 'textures'));
  const id = 'test_tinted_spruce';
  SPECIES[id] = { ...structuredClone(SPECIES.norway_spruce), id, foliage: { ...SPECIES.norway_spruce.foliage, remixTint: 0x606060 } };
  try {
    const plain = await tileMean(provider, 'leaf_norway_spruce_albedo.dds', 0);
    const tinted = await tileMean(provider, `leaf_${id}_albedo.dds`, 0);
    // a grey tint: the green of the plain tile becomes neutral, each channel scaled by grey / base
    const base = new THREE.Color(SPECIES.norway_spruce.foliage.baseHex);       // three.js: linear
    const grey = new THREE.Color(0x606060);
    for (const [c, k] of [['r', 0], ['g', 1], ['b', 2]]) {
      const want = plain[k] * grey[c] / base[c];
      assert.ok(Math.abs(tinted[k] / want - 1) < 0.12, `channel ${c}: ${tinted[k]} vs ${want}`);
    }
  } finally {
    delete SPECIES[id];
  }
});

test('the sunlit leaf tile: only lighter on a conifer, foliage.remixSunTint sets it for any species', async () => {
  const provider = createNodeRemixTextureProvider(path.join(PUBLIC_DIR, 'textures'));
  const ratio = (a, b) => a.map((v, k) => v / b[k]);
  const spruce = ratio(await tileMean(provider, 'leaf_norway_spruce_albedo.dds', 1), await tileMean(provider, 'leaf_norway_spruce_albedo.dds', 0));
  for (const r of spruce) assert.ok(Math.abs(r / spruce[1] - 1) < 0.05, `spruce sunlit tile keeps the hue ${spruce}`);
  assert.ok(spruce[1] > 1.03, `spruce sunlit tile is lighter ${spruce}`);
  const id = 'test_sun_oak';
  SPECIES[id] = { ...structuredClone(SPECIES.white_oak), id, foliage: { ...SPECIES.white_oak.foliage, remixSunTint: [1, 1, 1] } };
  try {
    const oak = ratio(await tileMean(provider, `leaf_${id}_albedo.dds`, 1), await tileMean(provider, `leaf_${id}_albedo.dds`, 0));
    for (const r of oak) assert.ok(Math.abs(r - 1) < 0.05, `remixSunTint [1, 1, 1]: tile 1 equals tile 0 ${oak}`);
  } finally {
    delete SPECIES[id];
  }
});
