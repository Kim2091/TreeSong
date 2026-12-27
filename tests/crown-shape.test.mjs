import test from 'node:test';
import assert from 'node:assert/strict';
import { SPECIES_LIST } from '../src/core/species.js';
import { TreeSongTree } from '../src/core/tree.js';

const SEEDS = [777, 4242, 90001];
const degrees = (radians) => (radians * 180) / Math.PI;

/** Straight pieces of a branch up to where it starts to hang on purpose. */
function pieces(chain, nodes) {
  const out = [];
  for (let i = 1; i < chain.sections.length; i++) {
    const { pos, distance, nodeId } = chain.sections[i];
    if (nodes[nodeId]?.isWeeping) break;
    const dir = pos.clone().sub(chain.sections[i - 1].pos);
    const length = dir.length();
    if (length > 1e-6) out.push({ dir: dir.divideScalar(length), length, pos, distance });
  }
  return out;
}

const widestTurn = (list) => {
  let widest = 0;
  for (const a of list) for (const b of list) widest = Math.max(widest, degrees(a.dir.angleTo(b.dir)));
  return widest;
};

/** Arches, hooked ends, and the shares of branch length that head back to the trunk or down. */
function crownFaults({ chains, nodes }) {
  // The trunk with its central leader. The first chain can run on into a leaning limb instead.
  const trunk = nodes.filter(node => node.isTrunk);
  let arches = 0;
  let hooks = 0;
  let total = 0;
  let back = 0;
  let down = 0;
  for (const chain of chains) {
    if (chain.isRoot || chain.isSnag || chain.isTrunk) continue;
    const list = pieces(chain, nodes);
    if (!list.length) continue;
    if (widestTurn(list) > 95) arches++;
    if (widestTurn(list.filter(piece => piece.distance > list.at(-1).distance - 1.3)) > 60) hooks++;
    for (const { dir, length, pos } of list) {
      const axis = (trunk.find(sec => sec.pos.y >= pos.y) ?? trunk.at(-1)).pos;
      const x = pos.x - axis.x;
      const z = pos.z - axis.z;
      const r = Math.hypot(x, z);
      total += length;
      if (r > 0.6 && (dir.x * x + dir.z * z) / r < -0.3) back += length;
      if (dir.y < -0.35) down += length;
    }
  }
  return { arches, hooks, back: back / total, down: down / total };
}

test('branches grow outward without arches, hooked ends or turning back to the trunk', () => {
  for (const { id } of SPECIES_LIST) {
    for (const seed of SEEDS) {
      const skeleton = new TreeSongTree(id, { seed }).grow();
      const { arches, hooks, back, down } = crownFaults(skeleton);
      const label = `${id}/${seed}`;
      assert.ok(arches <= 1, `${label}: ${arches} arches`);
      assert.ok(hooks <= 2, `${label}: ${hooks} hooked ends`);
      assert.ok(back < 0.06, `${label}: ${(100 * back).toFixed(1)}% heads back to the trunk`);
      assert.ok(down < 0.01, `${label}: ${(100 * down).toFixed(1)}% heads down`);
    }
  }
});

test('species that hang on purpose still do, and the others do not', () => {
  for (const { id } of SPECIES_LIST) {
    const hanging = new TreeSongTree(id).grow().nodes.filter(node => node.isWeeping).length;
    if (['weeping_willow', 'silver_birch', 'american_elm'].includes(id)) assert.ok(hanging > 100, `${id}: ${hanging}`);
    else assert.equal(hanging, 0, id);
  }
});

test('the top of the trunk line has leaves on its thin end only', () => {
  for (const id of ['ginkgo', 'quaking_aspen', 'white_ash']) {
    const { chains, leafSites } = new TreeSongTree(id).grow();
    const sites = leafSites.filter(site => site.chainId === 0);
    assert.ok(sites.length > 0, `${id}: bare top`);
    const thin = chains[0].sections.find(sec => sec.radius < 0.05);
    assert.ok(sites.every(site => site.origin.y > thin.pos.y - 0.1), `${id}: leaves on the bole`);
  }
});
