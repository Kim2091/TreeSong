import test from 'node:test';
import assert from 'node:assert/strict';
import { SPECIES_LIST } from '../src/core/species.js';
import { TreeSongTree, LOD_PRESETS } from '../src/core/tree.js';
import { TWIG_RADIUS } from '../src/core/twig-habit.js';
import { exportGLB } from '../src/export/glb.js';
import { exportUSDA } from '../src/export/usd.js';
import { buildRemixMod } from '../src/export/remix.js';

const grow = (id, growth = {}, foliage = {}) => new TreeSongTree(id, { growth, foliage }).grow();
const degrees = (radians) => (radians * 180) / Math.PI;

function assertFinite(geometry, label) {
  for (const name of ['position', 'normal', 'uv']) {
    assert.ok(geometry.attributes[name].array.every(Number.isFinite), `${label}: non-finite ${name}`);
  }
}

test('twig settings at 0 leave the tree as it is without them', () => {
  for (const id of ['sugar_maple', 'weeping_willow', 'silver_birch']) {
    const tree = new TreeSongTree(id);
    delete tree.params.growth.twigBends;
    delete tree.params.growth.fineTwigs;
    delete tree.params.foliage.leafless;
    const before = tree.grow();
    const after = grow(id, { twigBends: 0, fineTwigs: 0 }, { leafless: false });
    assert.deepEqual(after.chains, before.chains, `${id}: branches`);
    assert.deepEqual(after.leafSites, before.leafSites, `${id}: leaf sites`);
  }
});

test('bends follow the old course, leave thick wood alone and keep every branch attached', () => {
  for (const { id } of SPECIES_LIST) {
    const plain = grow(id);
    const bent = grow(id, { twigBends: 1 });
    assert.deepEqual(bent.chains, grow(id, { twigBends: 1 }).chains, `${id}: not deterministic`);
    assert.equal(bent.chains.length, plain.chains.length, `${id}: chain count`);
    assert.equal(bent.leafSites.length, plain.leafSites.length, `${id}: leaf count`);
    let added = 0;
    for (const chain of bent.chains) {
      const old = plain.chains[chain.id];
      const { sections } = chain;
      const label = `${id}/${chain.id}`;
      added += sections.length - old.sections.length;
      assert.ok(Math.abs(sections.at(-1).distance - old.sections.at(-1).distance) < 1e-9, `${label}: length`);
      assert.ok(sections.at(-1).pos.distanceTo(old.sections.at(-1).pos) < 1.2, `${label}: tip left its place`);
      for (let i = 1; i < sections.length; i++) {
        assert.ok(sections[i].distance > sections[i - 1].distance, `${label}: distances out of order`);
      }
      for (const index of chain.pinnedIndices ?? []) assert.ok(sections[index], `${label}: lost a branch section`);
      if (chain.isRoot || chain.isSnag) continue;
      old.sections.forEach((sec, i) => {
        if (chain.isTrunk && sec.radius >= TWIG_RADIUS) assert.ok(sections[i].pos.equals(sec.pos), `${label}: thick wood moved`);
      });
      const parent = bent.chains[chain.parentChainId];
      if (!parent) continue;
      const gap = Math.min(...parent.pinnedIndices.map(i => parent.sections[i].pos.distanceTo(sections[0].pos)));
      assert.ok(gap < 1e-6, `${label}: ${gap} m off its parent`);
    }
    assert.ok(added > 200, `${id}: only ${added} buds`);
  }
});

test('more bends make crookeder shoots, without sharp kinks', () => {
  const typicalTurn = (twigBends) => {
    const turns = [];
    for (const { sections, order, isWeeping, isRoot, isSnag } of grow('sugar_maple', { twigBends }).chains) {
      if (isWeeping || isRoot || isSnag || order < 1 || sections[0].radius >= TWIG_RADIUS) continue;
      for (let i = 2; i < sections.length; i++) {
        const a = sections[i - 1].pos.clone().sub(sections[i - 2].pos);
        turns.push(degrees(a.angleTo(sections[i].pos.clone().sub(sections[i - 1].pos))));
      }
    }
    turns.sort((a, b) => a - b);
    assert.ok(turns.at(-1) < 50, `kink of ${turns.at(-1)} degrees`);
    return turns[turns.length >> 1];
  };
  const [low, mid, high] = [0.3, 0.65, 1].map(typicalTurn);
  assert.ok(low < mid && mid < high && high > 12, `${low}, ${mid}, ${high}`);
});

test('fine twigs are bare, stand on their branch, and distant presets drop them', () => {
  for (const id of ['sugar_maple', 'white_oak', 'weeping_willow']) {
    const plain = grow(id);
    const tree = new TreeSongTree(id, { growth: { fineTwigs: 1 } });
    const { chains, leafSites } = tree.grow();
    const twigs = chains.filter(chain => chain.isFineTwig);
    assert.ok(twigs.length > 300, `${id}: ${twigs.length} fine twigs`);
    assert.equal(chains.length - twigs.length, plain.chains.length, `${id}: other branches`);
    assert.equal(leafSites.length, plain.leafSites.length, `${id}: leaf count`);
    const ownTwigs = new Set(twigs.map(twig => twig.id));
    assert.ok(leafSites.every(site => !ownTwigs.has(site.chainId)), `${id}: leaf on a fine twig`);
    for (const twig of twigs) {
      const host = chains[twig.parentChainId];
      assert.ok(host.twigIndices.some(i => host.sections[i].pos.equals(twig.sections[0].pos)), `${id}: loose twig`);
      assert.ok(twig.baseRadius < host.baseRadius, `${id}: twig thicker than its branch`);
    }
    const { wood, foliage } = tree.buildGeometries(LOD_PRESETS.remix);
    assertFinite(wood, id);
    const without = new TreeSongTree(id).buildGeometries(LOD_PRESETS.remix);
    assert.ok(wood.index.count > without.wood.index.count, `${id}: twigs are not built`);
    for (const geometry of [wood, foliage, without.wood, without.foliage]) geometry.dispose();

    const far = tree.buildGeometries(LOD_PRESETS.lod1);
    assert.ok(far.stats.totalTris <= LOD_PRESETS.lod1.targetTris * 1.02, `${id}: LOD1 budget`);
    far.wood.dispose();
    far.foliage.dispose();
  }
});

test('opposite species get pairs of fine twigs, other species single ones', () => {
  const perBud = (id) => {
    const twigs = grow(id, { fineTwigs: 1 }).chains.filter(chain => chain.isFineTwig);
    const buds = new Set(twigs.map(twig => `${twig.parentChainId}:${twig.parentChainDist}`));
    return twigs.length / buds.size;
  };
  assert.ok(perBud('sugar_maple') > 1.4);
  assert.equal(perBud('white_oak'), 1);
});

test('a leafless tree keeps its wood and has no leaves in any export', async (t) => {
  const tree = new TreeSongTree('red_maple_autumn', { foliage: { leafless: true } });
  assert.deepEqual(tree.grow().chains, grow('red_maple_autumn').chains);
  for (const key of ['lod0', 'lod2', 'high']) {
    const { wood, foliage, stats } = tree.buildGeometries(LOD_PRESETS[key]);
    assert.equal(stats.foliageTris, 0, key);
    assert.ok(stats.woodTris > 1000, key);
    assertFinite(wood, key);
    wood.dispose();
    foliage.dispose();
  }

  tree.rebuild(LOD_PRESETS.lod0);
  const usd = new TextDecoder().decode(exportUSDA(tree));
  assert.ok(usd.includes('def Mesh "Wood"') && !usd.includes('Foliage'), 'USD');

  const logged = t.mock.method(console, 'error', () => {});
  const glb = await exportGLB(tree, { leafScale: [1, 1, 1] });
  assert.equal(logged.mock.callCount(), 0, 'GLB export logs an error');
  const length = new DataView(glb).getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, length)));
  assert.ok(gltf.nodes.some(node => node.name === 'Wood') && !gltf.nodes.some(node => node.name === 'Foliage'), 'GLB nodes');
  assert.ok(gltf.materials.every(material => material.name !== 'FoliageMaterial'), 'GLB materials');

  const asked = [];
  const { entries } = await buildRemixMod(tree, {
    textures: { get: async (file) => { asked.push(file); return Uint8Array.of(0x44, 0x44, 0x53, 0x20); } },
  });
  assert.ok(asked.length > 0 && asked.every(file => !file.startsWith('leaf_')), `Remix textures: ${asked}`);
  assert.ok(entries.every(({ name }) => !name.includes('leaf_')), 'Remix files');
});
