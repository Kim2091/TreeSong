import test from 'node:test';
import assert from 'node:assert/strict';
import { SPECIES_LIST } from '../src/core/species.js';
import { TreeSongTree, LOD_PRESETS } from '../src/core/tree.js';
import { buildWoodGeometry } from '../src/core/wood-mesh.js';
import { buildSeamlessSdfWood } from '../src/core/sdf-wood.js';
import { planTrunkFeatures } from '../src/core/trunk-features.js';
import { EXPOSED_WOOD_TILES, WOOD_GROUP } from '../src/core/exposed-wood.js';

const NO_DAMAGE = { damage: 0, burls: 0, deadSnags: 0 };
const FULL_DAMAGE = { damage: 1, burls: 1, deadSnags: 1 };
const STAT_KEYS = ['activeWounds', 'activeChips', 'activeHollows', 'burlCount', 'snagCount'];

const grow = (id, bark = {}, more = {}) => new TreeSongTree(id, { ...more, bark }).grow();

/** Edges of the welded surface that are open, or whose two triangles disagree on winding. */
function badEdges({ verts, indices, exposed }) {
  const welded = new Map();
  const id = (v) => {
    const key = `${verts[3 * v]},${verts[3 * v + 1]},${verts[3 * v + 2]}`;
    if (!welded.has(key)) welded.set(key, welded.size);
    return welded.get(key);
  };
  const edges = new Map();
  for (const list of [indices, exposed]) {
    for (let t = 0; t < list.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = id(list[t + e]);
        const b = id(list[t + ((e + 1) % 3)]);
        assert.notEqual(a, b, 'collapsed triangle');
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!edges.has(key)) edges.set(key, [0, 0]);
        edges.get(key)[a < b ? 0 : 1]++;
      }
    }
  }
  let open = 0;
  let reversed = 0;
  for (const [forward, back] of edges.values()) {
    if (forward + back === 1) open++;
    else if (forward + back === 2 && forward !== 1) reversed++;
  }
  return { open, reversed };
}

function checkWood(geometry, label) {
  const { position, normal, uv, color } = geometry.attributes;
  const index = geometry.index.array;
  const [bark, exposed] = geometry.groups;
  assert.equal(geometry.groups.length, 2, `${label}: group count`);
  assert.deepEqual([bark.materialIndex, exposed.materialIndex], [WOOD_GROUP.bark, WOOD_GROUP.exposed], `${label}: materials`);
  assert.deepEqual([bark.start, exposed.start, exposed.start + exposed.count], [0, bark.count, index.length], `${label}: ranges`);

  const onBark = new Uint8Array(position.count);
  for (let i = 0; i < bark.count; i++) onBark[index[i]] = 1;
  const tiles = Object.values(EXPOSED_WOOD_TILES);
  for (let t = exposed.start; t < index.length; t += 3) {
    const corners = [index[t], index[t + 1], index[t + 2]];
    for (const v of corners) {
      assert.equal(onBark[v], 0, `${label}: a vertex is shared between materials`);
      const red = color.array[3 * v];
      assert.ok(red === color.array[3 * v + 1] && red === color.array[3 * v + 2], `${label}: exposed wood is tinted`);
    }
    const inOneTile = tiles.some(({ u0, v0, u1, v1 }) => corners.every(v => (
      uv.getX(v) > u0 && uv.getX(v) < u1 && uv.getY(v) > v0 && uv.getY(v) < v1
    )));
    assert.ok(inOneTile, `${label}: exposed triangle at ${t} leaves its atlas tile`);
  }
  for (let i = 0; i < position.array.length; i++) {
    assert.ok(Number.isFinite(position.array[i]) && Number.isFinite(normal.array[i]), `${label}: non-finite vertex`);
  }
}

test('wood has a bark group then an exposed group, with separate vertices and UVs inside atlas tiles', () => {
  for (const species of SPECIES_LIST) {
    const geometry = buildWoodGeometry(grow(species.id), LOD_PRESETS.lod0);
    checkWood(geometry, species.id);
    assert.ok(geometry.groups[1].count > 0, `${species.id}: no exposed wood`);
    geometry.dispose();
  }
});

test('trunk features are stitched without cracks or reversed triangles at every quality', () => {
  const cases = [grow('wild_cherry'), grow('white_oak', FULL_DAMAGE, { seed: 777 })];
  for (const skeleton of cases) {
    for (const key of ['lod2', 'lod1', 'lod0', 'remix', 'high', 'ultra']) {
      const { buffers } = buildSeamlessSdfWood(skeleton, LOD_PRESETS[key]);
      assert.deepEqual(badEdges(buffers), { open: 0, reversed: 0 }, `${skeleton.params.id}/${key}`);
    }
  }
});

test('every planned feature is built from LOD1 up, and the stats count what was built', () => {
  for (const id of ['wild_cherry', 'silver_birch', 'american_sycamore']) {
    const skeleton = grow(id);
    const planned = planTrunkFeatures(skeleton).length;
    for (const key of ['lod1', 'remix']) {
      const { stats } = buildSeamlessSdfWood(skeleton, LOD_PRESETS[key]);
      assert.equal(STAT_KEYS.reduce((sum, stat) => sum + stats[stat], 0), planned, `${id}/${key}`);
    }
  }
});

test('trunk features keep apart from each other', () => {
  for (const species of SPECIES_LIST) {
    const plan = planTrunkFeatures(grow(species.id, FULL_DAMAGE));
    for (let i = 0; i < plan.length; i++) {
      for (let j = i + 1; j < plan.length; j++) {
        const a = plan[i];
        const b = plan[j];
        const turn = a.angle - b.angle;
        const across = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * Math.min(a.radius, b.radius);
        const apart = (across / (a.halfWidth + b.halfWidth)) ** 4
          + (Math.abs(a.distance - b.distance) / (a.halfLength + b.halfLength)) ** 4;
        assert.ok(apart >= 1, `${species.id}: ${a.type} overlaps ${b.type}`);
      }
    }
  }
});

test('each bark slider only drives its own features, and 0 builds none', () => {
  const none = buildWoodGeometry(grow('white_oak', NO_DAMAGE), LOD_PRESETS.lod0);
  for (const key of STAT_KEYS) assert.equal(none.userData.woodStats[key], 0, key);
  assert.equal(none.groups[1].count, 0, 'exposed wood without damage');
  none.dispose();

  const driven = {
    damage: ['activeWounds', 'activeChips', 'activeHollows'],
    burls: ['burlCount'],
    deadSnags: ['snagCount'],
  };
  for (const [slider, keys] of Object.entries(driven)) {
    let previous = 0;
    for (const value of [0.02, 0.4, 1]) {
      const geometry = buildWoodGeometry(grow('white_oak', { ...NO_DAMAGE, [slider]: value }), LOD_PRESETS.lod0);
      const stats = geometry.userData.woodStats;
      const count = keys.reduce((sum, key) => sum + stats[key], 0);
      assert.ok(count > 0 && count >= previous, `${slider} ${value}: built ${count} after ${previous}`);
      for (const key of STAT_KEYS) if (!keys.includes(key)) assert.equal(stats[key], 0, `${slider} built ${key}`);
      previous = count;
      geometry.dispose();
    }
  }
});

test('branches and leaves do not depend on trunk damage', () => {
  for (const id of ['wild_cherry', 'weeping_willow']) {
    const clean = grow(id, NO_DAMAGE);
    const worn = grow(id, FULL_DAMAGE);
    assert.deepEqual(worn.leafSites, clean.leafSites, `${id}: leaf sites`);
    assert.deepEqual(worn.chains.filter(chain => !chain.isSnag), clean.chains, `${id}: branches`);
  }
});
