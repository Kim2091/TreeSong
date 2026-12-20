import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SPECIES_LIST, LeafShape, CONIFER_SHAPES } from '../src/core/species.js';
import { TreeSongTree, LOD_PRESETS, HIGH_POLY_LOD_KEYS } from '../src/core/tree.js';
import {
  CANOPY_NORMAL_BLEND, PATH_TRACED_NORMAL_BLEND, buildFoliageGeometry, getLeafTemplates,
  innerLeafTier, isInnerVolumeSite, trisPerSite,
} from '../src/core/foliage.js';
import { buildSeamlessSdfWood } from '../src/core/sdf-wood.js';

const BASE_HEX = 0xf8dce4;
const BLADES = { [LeafShape.Ash]: 7, [LeafShape.CherryBlossom]: 5 };
const PATTERNS = [-1, ...Array(16).keys()];

/** Calls `visit` with each triangle's corner ids. */
function forEachTriangle(indices, count, visit) {
  for (let i = 0; i < count; i += 3) visit(indices[i], indices[i + 1], indices[i + 2]);
}

/** Directed edge counts, keyed by the undirected edge. */
function edgeUses(indices, count, id = v => v) {
  const edges = new Map();
  const add = (p, q) => {
    const a = id(p);
    const b = id(q);
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (!edges.has(key)) edges.set(key, { a, b, forward: 0, back: 0 });
    if (a < b) edges.get(key).forward++;
    else edges.get(key).back++;
  };
  forEachTriangle(indices, count, (a, b, c) => { add(a, b); add(b, c); add(c, a); });
  return [...edges.values()];
}

function forEachTemplate(visit, patterns = PATTERNS) {
  for (const shape of Object.values(LeafShape)) {
    for (const tier of HIGH_POLY_LOD_KEYS) {
      for (const pattern of patterns) {
        getLeafTemplates(shape, tier, BASE_HEX, pattern).forEach((tpl, variant) => {
          visit(tpl, { shape, tier, pattern, label: `${shape}/${tier}/damage ${pattern}/variant ${variant}` });
        });
      }
    }
  }
}

test('high-poly templates are finite, inside UV range and the same size worn or whole', () => {
  forEachTemplate((tpl, { shape, tier, label }) => {
    const whole = getLeafTemplates(shape, tier, BASE_HEX)[0];
    assert.equal(tpl.positions.length, whole.positions.length, `${label}: vertex count`);
    assert.equal(tpl.indices.length, whole.indices.length, `${label}: index count`);
    for (const key of ['positions', 'normals', 'colors', 'uvs']) {
      assert.ok(tpl[key].every(Number.isFinite), `${label}: non-finite ${key}`);
    }
    assert.ok(tpl.uvs.every(x => x >= 0 && x <= 1), `${label}: UV outside [0, 1]`);
    const vertices = tpl.positions.length / 3;
    assert.ok(tpl.indices.every(i => i < vertices), `${label}: index out of range`);
    for (let i = 0; i < tpl.normals.length; i += 3) {
      const length = Math.hypot(tpl.normals[i], tpl.normals[i + 1], tpl.normals[i + 2]);
      assert.ok(Math.abs(length - 1) < 1e-3, `${label}: normal ${i / 3} has length ${length}`);
    }
  });
});

test('undamaged blades face the front without slivers, and no outline folds over, worn or whole', () => {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const front = new THREE.Vector3();
  forEachTemplate((tpl, { shape, pattern, label }) => {
    const { positions, uvs, indices, bladeIndexCount } = tpl;
    forEachTriangle(indices, bladeIndexCount, (i, j, k) => {
      const uvArea = (uvs[2 * j] - uvs[2 * i]) * (uvs[2 * k + 1] - uvs[2 * i + 1])
        - (uvs[2 * j + 1] - uvs[2 * i + 1]) * (uvs[2 * k] - uvs[2 * i]);
      assert.ok(uvArea > 0, `${label}: flipped triangle ${i},${j},${k}`);
      if (pattern >= 0) return;
      a.fromArray(positions, 3 * i);
      b.fromArray(positions, 3 * j);
      c.fromArray(positions, 3 * k);
      new THREE.Triangle(a, b, c).getNormal(front);
      const facing = shape === LeafShape.CherryBlossom ? front.y : front.z;
      assert.ok(facing > 0, `${label}: triangle faces away from the front`);
      const smallest = Math.min(
        b.clone().sub(a).angleTo(c.clone().sub(a)),
        c.clone().sub(b).angleTo(a.clone().sub(b)),
        a.clone().sub(c).angleTo(b.clone().sub(c)),
      );
      assert.ok(smallest > THREE.MathUtils.degToRad(4), `${label}: sliver of ${THREE.MathUtils.radToDeg(smallest)} degrees`);
    });
  });
});

test('each blade is one sheet without holes, T-junctions or non-manifold edges', () => {
  forEachTemplate((tpl, { shape, label }) => {
    const { indices, bladeIndexCount, uvs } = tpl;
    const edges = edgeUses(indices, bladeIndexCount);
    const used = new Set(indices.subarray(0, bladeIndexCount));
    const next = new Map();
    for (const { a, b, forward, back } of edges) {
      assert.ok(forward <= 1 && back <= 1, `${label}: non-manifold edge`);
      if (forward + back === 2) continue;
      const [from, to] = (a < b) === (forward === 1) ? [a, b] : [b, a];
      assert.ok(!next.has(from), `${label}: pinched outline`);
      next.set(from, to);
    }
    const blades = BLADES[shape] ?? 1;
    assert.equal(used.size - edges.length + bladeIndexCount / 3, blades, `${label}: holes or extra sheets`);

    let loops = 0;
    const seen = new Set();
    for (const start of next.keys()) {
      if (seen.has(start)) continue;
      loops++;
      for (let v = start; !seen.has(v); v = next.get(v)) {
        assert.ok(next.has(v), `${label}: open outline`);
        seen.add(v);
      }
    }
    assert.equal(loops, blades, `${label}: outline loops`);

    if (blades > 1) return; // Blades of a compound leaf share their UVs.
    // A vertex lying on someone else's outline edge is a T-junction.
    for (const [p, q] of next) {
      const ex = uvs[2 * q] - uvs[2 * p];
      const ey = uvs[2 * q + 1] - uvs[2 * p + 1];
      const lengthSq = ex * ex + ey * ey;
      for (const v of used) {
        if (v === p || v === q) continue;
        const dx = uvs[2 * v] - uvs[2 * p];
        const dy = uvs[2 * v + 1] - uvs[2 * p + 1];
        const t = (dx * ex + dy * ey) / lengthSq;
        if (t <= 0 || t >= 1) continue;
        assert.ok(Math.hypot(dx - t * ex, dy - t * ey) > 1e-6, `${label}: T-junction at vertex ${v}`);
      }
    }
  }, [-1, 0, 2, 5, 7]);
});

test('high-poly leaves stay attached at the root and reach their detail targets', () => {
  forEachTemplate((tpl, { shape, tier, label }) => {
    let nearest = Infinity;
    for (let i = 0; i < tpl.positions.length; i += 3) {
      nearest = Math.min(nearest, Math.hypot(tpl.positions[i], tpl.positions[i + 1], tpl.positions[i + 2]));
    }
    assert.ok(nearest < 0.03, `${label}: root is ${nearest} from the origin`);
    const tris = tpl.indices.length / 3;
    // A conifer has several times as many leaf sites (needle sprays) as a broadleaf has leaves, so its
    // sprays stay lighter for the trees to fit the presets.
    const [min, max] = BLADES[shape] ? (tier === 'high' ? [100, 220] : [300, 600])
      : CONIFER_SHAPES.has(shape) ? (tier === 'high' ? [40, 90] : [90, 200])
        : (tier === 'high' ? [50, 90] : [150, 260]);
    assert.ok(tris >= min && tris <= max, `${label}: ${tris} triangles`);
  }, [-1, 2]);
});

test('every tier lookup handles the high-poly tiers and rejects unknown ones', () => {
  assert.deepEqual(HIGH_POLY_LOD_KEYS, ['high', 'ultra']);
  for (const key of HIGH_POLY_LOD_KEYS) {
    assert.equal(LOD_PRESETS[key].leafTier, key);
    assert.ok(CANOPY_NORMAL_BLEND[key] < CANOPY_NORMAL_BLEND.hero);
  }
  const site = { isInnerCrown: true, canopyDepth: 0.95, heightFrac: 0.5 };
  assert.equal(innerLeafTier('high'), 'high');
  assert.equal(isInnerVolumeSite(site, 'high'), false);
  assert.equal(innerLeafTier('ultra'), 'high');
  assert.equal(isInnerVolumeSite(site, 'ultra'), true);
  assert.throws(() => getLeafTemplates(LeafShape.Oak, 'extreme', BASE_HEX), /Unknown leaf tier/);
});

test('foliage density changes the site count and leaves the branches identical', () => {
  const grow = foliage => new TreeSongTree('white_ash', { foliage }).grow();
  const base = grow({});
  assert.equal(base.params.foliage.density, 1);
  assert.deepEqual(grow({ density: 1 }).leafSites, base.leafSites);
  const branches = skeleton => skeleton.chains.map(chain => ({
    radius: chain.baseRadius,
    sections: chain.sections.map(s => [s.pos.x, s.pos.y, s.pos.z, s.radius]),
  }));
  for (const density of [0.5, 1.5, 2.5]) {
    const dense = grow({ density });
    assert.deepEqual(branches(dense), branches(base));
    const ratio = dense.leafSites.length / base.leafSites.length;
    assert.ok(Math.abs(ratio - density) < density * 0.12, `density ${density} gave ${ratio}x sites`);
  }
  // Values outside the range clamp.
  assert.equal(grow({ density: 9 }).leafSites.length, grow({ density: 2.5 }).leafSites.length);
});

test('both presets have room for every leaf site of every species at density 1', () => {
  // More wood than any species builds at these presets.
  const woodAllowance = { high: 150000, ultra: 260000 };
  for (const species of SPECIES_LIST) {
    const { leafSites } = new TreeSongTree(species.id).grow();
    const { shape, baseHex } = species.foliage;
    for (const key of HIGH_POLY_LOD_KEYS) {
      const inner = leafSites.filter(site => isInnerVolumeSite(site, key)).length;
      const leafTris = (leafSites.length - inner) * trisPerSite(shape, key, baseHex)
        + inner * trisPerSite(shape, innerLeafTier(key), baseHex);
      assert.ok(leafTris + woodAllowance[key] < LOD_PRESETS[key].targetTris, `${species.id}/${key} does not fit`);
    }
  }
});

test('high and ultra builds keep all sites at full size and carry their normal blend', () => {
  const tree = new TreeSongTree('quaking_aspen');
  tree.grow();
  const sites = tree.skeleton.leafSites.length;
  let previous = 0;
  for (const key of HIGH_POLY_LOD_KEYS) {
    const { wood, foliage, stats } = tree.buildGeometries(LOD_PRESETS[key]);
    assert.equal(stats.leafSites, sites);
    assert.equal(stats.detail.leafScale, 1);
    assert.ok(stats.totalTris > previous && stats.totalTris <= LOD_PRESETS[key].targetTris);
    assert.ok(stats.woodTris < (key === 'high' ? 150000 : 260000));
    assert.equal(foliage.userData.pathTracedNormalBlend, 0.1);
    assert.ok(foliage.attributes.position.array.every(Number.isFinite));
    assert.ok(wood.attributes.position.array.every(Number.isFinite));
    previous = stats.totalTris;
    wood.dispose();
    foliage.dispose();
  }
  const mid = buildFoliageGeometry(tree.skeleton, { leafTier: 'mid', maxLeafSites: 20 });
  assert.equal(mid.userData.pathTracedNormalBlend, PATH_TRACED_NORMAL_BLEND);
  mid.dispose();
  tree.dispose();
});

test('the triangle caps hold for dense foliage', () => {
  const tree = new TreeSongTree('white_ash', { foliage: { density: 2.5 } });
  tree.grow();
  for (const key of HIGH_POLY_LOD_KEYS) {
    const preset = LOD_PRESETS[key];
    const { wood, foliage, stats } = tree.buildGeometries(preset);
    assert.ok(stats.totalTris <= preset.targetTris, `${key}: ${stats.totalTris} triangles`);
    assert.ok(stats.totalTris > preset.targetTris * 0.97, `${key}: the cap left ${stats.totalTris} triangles`);
    assert.ok(stats.leafSites < tree.skeleton.leafSites.length);
    wood.dispose();
    foliage.dispose();
  }
  tree.dispose();
});

test('refined trunk extraction stays closed and hands over to tubes at the same rings', () => {
  const skeleton = new TreeSongTree('quaking_aspen').grow();
  const coarse = buildSeamlessSdfWood(skeleton, LOD_PRESETS.lod0);
  for (const key of HIGH_POLY_LOD_KEYS) {
    const fine = buildSeamlessSdfWood(skeleton, LOD_PRESETS[key]);
    assert.deepEqual(fine.sdfCoverage, coarse.sdfCoverage);
    const { verts, indices } = fine.buffers;
    assert.ok(indices.length > coarse.buffers.indices.length * 2);
    // Weld the UV seam before counting edges.
    const welded = new Map();
    const id = (v) => {
      const position = `${verts[3 * v]},${verts[3 * v + 1]},${verts[3 * v + 2]}`;
      if (!welded.has(position)) welded.set(position, welded.size);
      return welded.get(position);
    };
    // Exposed wood closes the openings that trunk features cut into the bark.
    const surface = indices.concat(fine.buffers.exposed);
    const open = edgeUses(surface, surface.length, id).filter(e => e.forward + e.back === 1);
    assert.equal(open.length, 0, `${key}: open edges`);
  }
});
