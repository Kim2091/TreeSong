import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { SPECIES_LIST, LeafShape } from '../src/core/species.js';
import { TreeSongTree, LOD_PRESETS, REALTIME_LOD_KEYS } from '../src/core/tree.js';
import { getLeafTemplates } from '../src/core/foliage.js';
import { BARK_CATALOG, classifyPbrFiles, getBundledBarkUrls, getBundledFoliageUrls } from '../src/core/texture-catalog.js';
import { exportGLB } from '../src/export/glb.js';
import { exportUSDA } from '../src/export/usd.js';
import { createZip } from '../src/export/zip.js';
import { leafColorScale, bakeLeafAlbedo } from '../src/export/leaf-albedo.js';
import { createNodeRemixTextureProvider, decodeImageFile } from '../src/cli/remix-images.js';
import { FOLIAGE_CATALOG } from '../src/core/texture-catalog.js';
import {
  buildRemixAssetUsda, buildRemixMod, leafAtlasTileBounds, normalizeAnchorHash, remixTextureSet,
} from '../src/export/remix.js';
import {
  DXGI_BC1_UNORM, DXGI_BC5_UNORM, buildRemixTextureJob, createRemixTextureProvider, decodeBC1, decodeBC5,
  encodeBC1, encodeBC5, encodeDds, mipCount, parseDds,
} from '../src/export/remix-textures.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');

function assertGeometryFinite(geom, label) {
  const pos = geom.attributes.position.array;
  const nor = geom.attributes.normal.array;
  const idx = geom.index.array;
  assert.ok(pos.length > 0, `${label}: empty positions`);
  assert.ok(idx.length >= 3 && idx.length % 3 === 0, `${label}: invalid index count`);
  const vertCount = pos.length / 3;
  for (let i = 0; i < pos.length; i++) {
    assert.ok(Number.isFinite(pos[i]), `${label}: non-finite position at ${i}`);
  }
  for (let i = 0; i < nor.length; i += 3) {
    const len = Math.hypot(nor[i], nor[i + 1], nor[i + 2]);
    assert.ok(len > 0.5 && len < 1.5, `${label}: non-unit normal (${len}) at ${i / 3}`);
  }
  for (let i = 0; i < idx.length; i++) {
    assert.ok(idx[i] >= 0 && idx[i] < vertCount, `${label}: index out of bounds ${idx[i]} >= ${vertCount}`);
  }
}

function assertOutwardWinding(geom, label, minFrac = 0.99) {
  const pos = geom.attributes.position.array;
  const nor = geom.attributes.normal.array;
  const idx = geom.index.array;
  let total = 0;
  let outward = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    const ax = pos[3 * a], ay = pos[3 * a + 1], az = pos[3 * a + 2];
    const bx = pos[3 * b], by = pos[3 * b + 1], bz = pos[3 * b + 2];
    const cx = pos[3 * c], cy = pos[3 * c + 1], cz = pos[3 * c + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const fnx = e1y * e2z - e1z * e2y;
    const fny = e1z * e2x - e1x * e2z;
    const fnz = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(fnx, fny, fnz);
    if (area2 < 1e-8) continue;
    total++;
    const vnx = nor[3 * a] + nor[3 * b] + nor[3 * c];
    const vny = nor[3 * a + 1] + nor[3 * b + 1] + nor[3 * c + 1];
    const vnz = nor[3 * a + 2] + nor[3 * b + 2] + nor[3 * c + 2];
    if (fnx * vnx + fny * vny + fnz * vnz > 0) outward++;
  }
  const frac = outward / Math.max(1, total);
  assert.ok(frac >= minFrac, `${label}: inverted backface winding detected! Only ${(frac * 100).toFixed(1)}% triangles face outward`);
}

test('determinism: identical species and seed produce identical wood and foliage geometry', () => {
  const a = new TreeSongTree('white_oak', { seed: 42424 });
  const b = new TreeSongTree('white_oak', { seed: 42424 });
  const sa = a.rebuild(LOD_PRESETS.lod1);
  const sb = b.rebuild(LOD_PRESETS.lod1);
  assert.equal(sa.totalTris, sb.totalTris);
  assert.equal(sa.woodTris, sb.woodTris);
  assert.equal(sa.foliageTris, sb.foliageTris);
  assert.deepEqual(Array.from(a.woodMesh.geometry.attributes.position.array.slice(0, 60)), Array.from(b.woodMesh.geometry.attributes.position.array.slice(0, 60)));
  a.dispose();
  b.dispose();
});

test('all 12 temperate deciduous species generate valid finite geometry and satisfy LOD0/LOD1/LOD2 budgets', () => {
  assert.equal(SPECIES_LIST.length, 12);
  for (const sp of SPECIES_LIST) {
    const tree = new TreeSongTree(sp.id);
    tree.grow();

    // Da Vinci pipe-model monotonicity, grounding, and ZERO floating child branches!
    const trunk = tree.skeleton.chains.find(c => c.isTrunk);
    assert.ok(trunk, `${sp.id}: missing trunk chain`);
    assert.ok(trunk.sections[0].radius > trunk.sections[trunk.sections.length - 1].radius, `${sp.id}: trunk should taper upward`);
    assert.ok(trunk.sections[0].pos.y <= 0.1, `${sp.id}: trunk base should be grounded`);
    for (const ch of tree.skeleton.chains) {
      if (ch.parentChainId < 0 || ch.isRoot || ch.isSnag) continue;
      const parent = tree.skeleton.chains[ch.parentChainId];
      let minDist = Infinity;
      for (const s of parent.sections) {
        const d = s.pos.distanceTo(ch.sections[0].pos);
        if (d < minDist) minDist = d;
      }
      assert.ok(minDist < 0.002, `${sp.id}: floating branch chain ${ch.id} detached by ${minDist.toFixed(4)}m from parent ${ch.parentChainId}`);
    }

    let prevTris = Infinity;
    for (const lodKey of REALTIME_LOD_KEYS) {
      const preset = LOD_PRESETS[lodKey];
      const stats = tree.rebuild(preset);
      assert.ok(stats.totalTris <= preset.targetTris * 1.02, `${sp.id} ${lodKey}: ${stats.totalTris} exceeds ${preset.targetTris}`);
      assert.ok(stats.totalTris <= prevTris, `${sp.id} ${lodKey}: non-monotonic LOD (${stats.totalTris} > ${prevTris})`);
      assert.ok(stats.woodTris > 200 && stats.foliageTris > 200, `${sp.id} ${lodKey}: missing wood or foliage`);
      assertGeometryFinite(tree.woodMesh.geometry, `${sp.id}/${lodKey}/wood`);
      assertOutwardWinding(tree.woodMesh.geometry, `${sp.id}/${lodKey}/wood`, lodKey === 'lod2' ? 0.985 : 0.992);
      assertGeometryFinite(tree.foliageMesh.geometry, `${sp.id}/${lodKey}/foliage`);
      if (lodKey === 'lod0') {
        assert.ok(stats.woodStats.activeWounds > 0, `${sp.id}: default tree must include 3D bark wounds`);
        assert.ok(stats.woodStats.activeHollows > 0, `${sp.id}: default tree must include 3D hollow knotholes`);
        assert.ok(stats.woodStats.burlCount > 0, `${sp.id}: default tree must include 3D burls`);
      }
      prevTris = stats.totalTris;
    }
    tree.dispose();
  }
});

test('organic bark damage, burls, and dead lower snags respond cleanly to parameters', () => {
  const clean = new TreeSongTree('white_oak', {
    bark: { damage: 0, burls: 0, deadSnags: 0 },
  });
  const sClean = clean.rebuild(LOD_PRESETS.lod0);
  assert.equal(sClean.woodStats.activeWounds, 0);
  assert.equal(sClean.woodStats.activeChips, 0);
  assert.equal(sClean.woodStats.burlCount, 0);
  assert.equal(sClean.woodStats.snagCount, 0);

  const worn = new TreeSongTree('white_oak', {
    bark: { damage: 0.75, burls: 0.85, deadSnags: 0.85 },
  });
  const sWorn = worn.rebuild(LOD_PRESETS.lod0);
  assert.ok(sWorn.woodStats.activeWounds > 0, 'expected multi-ring bark wounds when damage > 0');
  assert.ok(sWorn.woodStats.activeChips > 0, 'expected 3D recessed bark chips when damage > 0');
  assert.ok(sWorn.woodStats.burlCount > 0, 'expected 3D burls when burls > 0');
  assert.ok(sWorn.woodStats.snagCount > 0, 'expected dead lower snags when deadSnags > 0');

  // Verify snags carry zero leaf sites
  const snagIds = new Set(worn.skeleton.chains.filter(c => c.isSnag).map(c => c.id));
  for (const site of worn.skeleton.leafSites) {
    assert.ok(!snagIds.has(site.chainId), 'dead snags must remain leafless');
  }
  clean.dispose();
  worn.dispose();
});

test('foliage is 100% opaque 3D geometry across all shapes/tiers and autumnMix shifts canopy warmer', () => {
  const summer = new TreeSongTree('sugar_maple', { foliage: { autumnMix: 0 } });
  const autumn = new TreeSongTree('sugar_maple', { foliage: { autumnMix: 1 } });
  summer.rebuild(LOD_PRESETS.lod1);
  autumn.rebuild(LOD_PRESETS.lod1);

  assert.equal(summer.foliageMaterial.transparent, false);
  assert.equal(summer.foliageMaterial.alphaTest, 0);
  assert.equal(summer.foliageMaterial.side, THREE.DoubleSide);

  const meanRG = (geom) => {
    const c = geom.attributes.color.array;
    let r = 0, g = 0;
    for (let i = 0; i < c.length; i += 3) {
      r += c[i];
      g += c[i + 1];
    }
    return r / Math.max(1, g);
  };
  assert.ok(meanRG(autumn.foliageMesh.geometry) > meanRG(summer.foliageMesh.geometry) * 1.25, 'autumnMix=1 should shift leaves significantly redder/warmer');

  // Every leaf shape at hero/mid/far builds valid non-degenerate templates
  for (const shape of Object.values(LeafShape)) {
    for (const tier of ['hero', 'mid', 'far']) {
      const variants = getLeafTemplates(shape, tier, 0x5c7c40, -1);
      assert.equal(variants.length, 5);
      for (const tpl of variants) {
        assert.ok(tpl.indices.length >= 6, `${shape}/${tier} template too small`);
        assert.equal(tpl.positions.length, tpl.normals.length);
      }
    }
  }
  summer.dispose();
  autumn.dispose();
});

test('PolyHaven, FreePBR, and DirectX bark filename auto-classifier works accurately', () => {
  const ph = classifyPbrFiles([
    'bark_willow_02_diff_1k.jpg',
    'bark_willow_02_nor_gl_1k.jpg',
    'bark_willow_02_rough_1k.jpg',
    'bark_willow_02_disp_1k.png',
    'bark_willow_02_arm_1k.jpg',
  ]);
  assert.equal(ph.color, 'bark_willow_02_diff_1k.jpg');
  assert.equal(ph.normal, 'bark_willow_02_nor_gl_1k.jpg');
  assert.equal(ph.roughness, 'bark_willow_02_rough_1k.jpg');
  assert.equal(ph.arm, 'bark_willow_02_arm_1k.jpg');
  assert.equal(ph.height, 'bark_willow_02_disp_1k.png');
  assert.equal(ph.isDirectXNormal, false);

  const fpbr = classifyPbrFiles([
    'rough-oak-bark-albedo.png',
    'rough-oak-bark-normal-ogl.png',
    'rough-oak-bark-roughness.png',
    'rough-oak-bark-ao.png',
  ]);
  assert.equal(fpbr.color, 'rough-oak-bark-albedo.png');
  assert.equal(fpbr.normal, 'rough-oak-bark-normal-ogl.png');
  assert.equal(fpbr.roughness, 'rough-oak-bark-roughness.png');
  assert.equal(fpbr.ao, 'rough-oak-bark-ao.png');
  assert.equal(fpbr.isDirectXNormal, false);

  const dx = classifyPbrFiles(['bark_basecolor.png', 'bark_nor_dx_2k.png']);
  assert.equal(dx.color, 'bark_basecolor.png');
  assert.equal(dx.normal, 'bark_nor_dx_2k.png');
  assert.equal(dx.isDirectXNormal, true);
});

test('GLB binary exporter embeds PBR textures and RTX Remix USD ZIP bundles textures cleanly', async () => {
  const tree = new TreeSongTree('cherry_blossom');
  tree.rebuild(LOD_PRESETS.lod2);

  const barkUrls = getBundledBarkUrls(tree.params.bark.preset, path.join(PUBLIC_DIR, 'textures/bark'));
  const leafUrls = getBundledFoliageUrls(tree.params.foliage.shape, path.join(PUBLIC_DIR, 'textures/foliage'));
  const loadSlot = (p) => ({ bytes: new Uint8Array(fs.readFileSync(p)), mimeType: 'image/jpeg', name: path.basename(p, path.extname(p)) });
  const glbTextures = {
    bark: { color: loadSlot(barkUrls.color), normal: loadSlot(barkUrls.normal), roughness: loadSlot(barkUrls.roughness) },
    foliage: { color: loadSlot(leafUrls.color), normal: loadSlot(leafUrls.normal), roughness: loadSlot(leafUrls.roughness) },
  };

  // GLB binary check with all 6 PBR textures embedded
  const glbBuf = await exportGLB(tree, { binary: true, textures: glbTextures });
  const view = new DataView(glbBuf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  assert.equal(magic, 'glTF');
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true), glbBuf.byteLength);
  const jsonLen = view.getUint32(12, true);
  const jsonStr = new TextDecoder().decode(new Uint8Array(glbBuf, 20, jsonLen));
  const gltf = JSON.parse(jsonStr);
  assert.equal(gltf.meshes.length, 2, 'GLB should contain 2 meshes (Wood + Foliage)');
  assert.ok(gltf.nodes.some(n => n.name === 'Wood' && n.mesh !== undefined), 'GLB missing Wood node');
  assert.ok(gltf.nodes.some(n => n.name === 'Foliage' && n.mesh !== undefined), 'GLB missing Foliage node');
  assert.equal(gltf.images.length, 6, 'GLB should embed all 6 PBR texture images (3 bark + 3 foliage)');
  assert.equal(gltf.textures.length, 6, 'GLB should reference all 6 PBR textures');
  const barkMat = gltf.materials.find(m => m.name === 'BarkMaterial');
  const folMat = gltf.materials.find(m => m.name === 'FoliageMaterial');
  assert.ok(barkMat?.pbrMetallicRoughness?.baseColorTexture, 'BarkMaterial missing embedded baseColorTexture');
  assert.ok(barkMat?.normalTexture, 'BarkMaterial missing embedded normalTexture');
  assert.ok(barkMat?.pbrMetallicRoughness?.metallicRoughnessTexture, 'BarkMaterial missing embedded metallicRoughnessTexture');
  assert.ok(folMat?.pbrMetallicRoughness?.baseColorTexture, 'FoliageMaterial missing embedded baseColorTexture');
  assert.ok(folMat?.normalTexture, 'FoliageMaterial missing embedded normalTexture');
  assert.ok(folMat?.pbrMetallicRoughness?.metallicRoughnessTexture, 'FoliageMaterial missing embedded metallicRoughnessTexture');

  // USDA RTX Remix check + PKZIP bundle check (UsdPreviewSurface + surfaceTint + MaterialX SSS)
  const usda = exportUSDA(tree, {
    texturePaths: {
      bark: { color: 'textures/sakura_bark_diff_1k.jpg', normal: 'textures/sakura_bark_nor_gl_1k.jpg', roughness: 'textures/sakura_bark_rough_1k.jpg' },
      foliage: {
        color: 'textures/cherry_blossom_Color.jpg',
        normal: 'textures/cherry_blossom_NormalGL.jpg',
        roughness: 'textures/cherry_blossom_Roughness.jpg',
        subsurface: 'textures/cherry_blossom_Subsurface.png',
      },
    },
  });
  assert.ok(usda.startsWith('#usda 1.0'));
  assert.ok(usda.includes('metersPerUnit = 1.0'));
  assert.ok(usda.includes('upAxis = "Y"'));
  assert.ok(usda.includes('def Mesh "Wood"'));
  assert.ok(usda.includes('def Mesh "Foliage"'));
  assert.ok(usda.includes('uniform bool doubleSided = true'));
  assert.ok(usda.includes('UsdPreviewSurface'));
  assert.ok(usda.includes('primvars:displayColor'));
  assert.ok(usda.includes('primvars:surfaceTint'));
  assert.ok(usda.includes('primvars:st'));
  assert.ok(usda.includes('inputs:scale.connect = </TreeSongTree/Looks/FoliageMaterial/TintReader.outputs:result>'));
  assert.ok(usda.includes('outputs:mtlx:surface.connect'));
  assert.ok(usda.includes('bool inputs:thin_walled = true'));
  assert.ok(usda.includes('@textures/sakura_bark_diff_1k.jpg@'));
  assert.ok(usda.includes('@textures/cherry_blossom_Subsurface.png@'));

  const zipBytes = createZip([
    { name: 'cherry_blossom.usd', data: usda },
    { name: 'textures/sakura_bark_diff_1k.jpg', data: glbTextures.bark.color.bytes },
    { name: 'textures/cherry_blossom_Color.jpg', data: glbTextures.foliage.color.bytes },
  ]);
  const zv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  assert.equal(zv.getUint32(0, true), 0x04034b50, 'ZIP missing PK local file header');
  assert.equal(zv.getUint32(zipBytes.length - 22, true), 0x06054b50, 'ZIP missing end-of-central-directory signature');
  assert.equal(zv.getUint16(zipBytes.length - 12, true), 3, 'ZIP should contain 3 entries');

  tree.dispose();
});

test('all bundled PolyHaven, photo, and foliage PBR maps exist on disk', () => {
  const barkRoot = path.join(PUBLIC_DIR, 'textures/bark');
  const leafRoot = path.join(PUBLIC_DIR, 'textures/foliage');
  const barkKeys = Object.keys(BARK_CATALOG);
  assert.ok(barkKeys.length >= 21, `expected >= 21 bark sets, found ${barkKeys.length}`);
  for (const id of barkKeys) {
    const urls = getBundledBarkUrls(id, barkRoot);
    for (const slot of ['color', 'normal', 'roughness']) {
      assert.ok(urls[slot] && fs.existsSync(urls[slot]), `missing bark ${id} ${slot}: ${urls[slot]}`);
      assert.ok(fs.statSync(urls[slot]).size > 1000, `empty bark ${id} ${slot}`);
    }
  }
  for (const sp of SPECIES_LIST) {
    const barkUrls = getBundledBarkUrls(sp.bark.preset, barkRoot);
    assert.ok(fs.existsSync(barkUrls.color), `${sp.id} bark missing: ${barkUrls.color}`);
    const leafUrls = getBundledFoliageUrls(sp.foliage.shape, leafRoot);
    for (const slot of ['color', 'normal', 'roughness']) {
      assert.ok(fs.existsSync(leafUrls[slot]), `${sp.id} foliage ${slot} missing: ${leafUrls[slot]}`);
    }
  }
});

function parseUsdaArray(text, meshName, decl) {
  const meshStart = text.indexOf(`def Mesh "${meshName}"`);
  const start = text.indexOf(decl, meshStart);
  const open = text.indexOf('[', start + decl.length);
  const close = text.indexOf(']', open);
  return text.slice(open + 1, close);
}

function parseTuples(body) {
  return [...body.matchAll(/\(([^)]*)\)/g)].map(m => m[1].split(',').map(Number));
}

const fakeDds = { get: async () => new Uint8Array([0x44, 0x44, 0x53, 0x20, 0, 0, 0, 0]) };

test('RTX Remix asset: AperturePBR materials, right-handed meshes, atlas st inside leaf tiles, Z-up', () => {
  const tree = new TreeSongTree('sugar_maple', { foliage: { autumnMix: 0.6, damage: 0.4 } });
  const { wood, foliage } = tree.buildGeometries(LOD_PRESETS.lod1);
  const tiles = foliage.attributes.leafTile.array;
  assert.equal(tiles.length, foliage.attributes.position.count);
  const used = new Set(tiles);
  assert.ok(used.size >= 4, `expected several leaf atlas tiles, got ${[...used]}`);
  for (const t of used) assert.ok(Number.isInteger(t) && t >= 0 && t <= 7, `invalid tile ${t}`);

  const usda = buildRemixAssetUsda(tree, { wood, foliage }, { upAxis: 'Y', metersPerUnit: 1 });
  assert.ok(usda.startsWith('#usda 1.0'));
  assert.ok(usda.includes('defaultPrim = "TreeSongTree"'));
  assert.ok(usda.includes('uniform asset info:mdl:sourceAsset = @AperturePBR_Opacity.mdl@'));
  assert.ok(usda.includes('uniform token info:mdl:sourceAsset:subIdentifier = "AperturePBR_Opacity"'));
  assert.ok(usda.includes('token outputs:mdl:surface.connect = </TreeSongTree/Looks/Leaves/Shader.outputs:out>'));
  assert.ok(usda.includes('def Shader "Shader"'));
  assert.equal(usda.split('uniform token orientation = "rightHanded"').length - 1, 2);
  assert.ok(!usda.includes('displayColor'));
  assert.ok(usda.includes('@./textures/leaf_sugar_maple_albedo.dds@'));
  assert.ok(usda.includes('@./textures/leaf_sugar_maple_transmittance.dds@'));
  assert.ok(usda.includes('@./textures/leaf_maple_normal.dds@'));
  assert.ok(usda.includes(`@./textures/bark_${tree.params.bark.preset}_albedo.dds@`));
  assert.ok(usda.includes('float inputs:subsurface_measurement_distance = 0.01'));
  assert.ok(usda.includes('upAxis = "Y"'));

  const st = parseTuples(parseUsdaArray(usda, 'Foliage', 'texCoord2f[] primvars:st'));
  assert.equal(st.length, tiles.length);
  for (let i = 0; i < st.length; i++) {
    const [u, v] = st[i];
    assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1, `st out of range at ${i}: ${u}, ${v}`);
    const b = leafAtlasTileBounds(tiles[i]);
    assert.ok(u > b.uMin && u < b.uMax && v > b.vMin && v < b.vMax, `st ${u}, ${v} outside tile ${tiles[i]}`);
  }

  // Z-up in centimeters: the tree top moves to +Z and scales by 100.
  const yPts = parseTuples(parseUsdaArray(usda, 'Foliage', 'point3f[] points'));
  const topYm = Math.max(...yPts.map(p => p[1]));
  const zUp = buildRemixAssetUsda(tree, { wood, foliage }, { upAxis: 'Z', metersPerUnit: 0.01 });
  assert.ok(zUp.includes('upAxis = "Z"'));
  assert.ok(zUp.includes('metersPerUnit = 0.01'));
  const zPts = parseTuples(parseUsdaArray(zUp, 'Foliage', 'point3f[] points'));
  const topZ = Math.max(...zPts.map(p => p[2]));
  const maxAbsY = Math.max(...zPts.map(p => Math.abs(p[1])));
  assert.ok(Math.abs(topZ - topYm * 100) < 0.5, `Z-up top ${topZ} should be ${topYm * 100}`);
  assert.ok(topZ > maxAbsY, 'tree height should lie along +Z');

  wood.dispose();
  foliage.dispose();
  tree.dispose();
});

test('RTX Remix mod: mod.usda only with a valid anchor hash, custom bark falls back with a warning', async () => {
  assert.equal(normalizeAnchorHash('abcdef0123456789'), 'ABCDEF0123456789');
  assert.equal(normalizeAnchorHash('mesh_ABCDEF0123456789'), 'ABCDEF0123456789');
  assert.equal(normalizeAnchorHash('0xabcdef0123456789'), 'ABCDEF0123456789');
  assert.equal(normalizeAnchorHash('abcdef012345678'), null);
  assert.equal(normalizeAnchorHash('0000000000000000'), null);
  assert.equal(normalizeAnchorHash('ghijkl0123456789'), null);

  const tree = new TreeSongTree('ginkgo');
  const { wood, foliage } = tree.buildGeometries(LOD_PRESETS.lod2);
  const geometries = { wood, foliage };

  const plain = await buildRemixMod(tree, { textures: fakeDds, geometries, assetName: 'tree' });
  assert.ok(!plain.entries.some(e => e.name === 'mod.usda'));
  assert.equal(plain.modIncluded, false);
  assert.ok(plain.entries.some(e => e.name === 'assets/tree.usda'));
  assert.ok(plain.entries.some(e => e.name === 'assets/textures/leaf_ginkgo_albedo.dds'));
  assert.ok(plain.entries.some(e => e.name === 'assets/textures/leaf_ginkgo_normal.dds'), 'unfolded shapes still get a normal map');

  const bad = await buildRemixMod(tree, { textures: fakeDds, geometries, anchorHash: 'xyz' });
  assert.ok(!bad.entries.some(e => e.name === 'mod.usda'));
  assert.ok(bad.warnings.length > 0);

  const mod = await buildRemixMod(tree, { textures: fakeDds, geometries, assetName: 'tree', anchorHash: '0123456789abcdef', upAxis: 'Z' });
  const modUsda = mod.entries.find(e => e.name === 'mod.usda');
  assert.ok(modUsda, 'mod.usda expected with a valid hash');
  assert.ok(modUsda.data.includes('def "RootNode"'));
  assert.ok(modUsda.data.includes('def "mesh_0123456789ABCDEF"'));
  assert.ok(modUsda.data.includes('prepend references = @./assets/tree.usda@'));
  const zip = createZip(mod.entries);
  const zv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(zv.getUint16(zip.length - 12, true), mod.entries.length);

  await assert.rejects(
    buildRemixMod(tree, { textures: { get: async () => { throw new Error('no source'); } }, geometries }),
    /Could not build the Remix texture .*no source/,
  );

  tree.params.bark.preset = 'custom_dropped_bark_123';
  const set = remixTextureSet(tree.params);
  assert.equal(set.warnings.length, 1);
  assert.ok(set.bark.albedo.startsWith('bark_') && !set.bark.albedo.includes('custom'));

  wood.dispose();
  foliage.dispose();
  tree.dispose();
});

test('Remix presets keep nearly all leaf sites and build midrib crease templates', () => {
  const tree = new TreeSongTree('white_oak');
  tree.grow();
  const total = tree.skeleton.leafSites.length;
  const hero = tree.fitBudget(LOD_PRESETS.remix.targetTris, LOD_PRESETS.remix);
  assert.equal(hero.midribCrease, true);
  assert.equal(hero.maxLeafSites, total);
  const lite = tree.fitBudget(LOD_PRESETS.remixLite.targetTris, LOD_PRESETS.remixLite);
  assert.equal(lite.midribCrease, false);
  assert.ok(lite.maxLeafSites >= total * 0.7, `lite keeps ${lite.maxLeafSites}/${total} sites`);
  const { foliage, wood, stats } = tree.buildGeometries(LOD_PRESETS.remix);
  assert.equal(foliage.userData.midribCrease, true);
  assert.ok(stats.totalTris <= LOD_PRESETS.remix.targetTris);
  wood.dispose();
  foliage.dispose();
  tree.dispose();
});

/** A flat RGBA image of `width` x `height`. */
function flatImage(width, height, r, g, b) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([r, g, b, 255], i * 4);
  return { width, height, data };
}

test('Remix texture generator writes valid DX10 DDS files with full mip chains from small inputs', async () => {
  // Bark keeps the source size: 64x48 has mips down to the 8x6 level.
  const bark = await buildRemixTextureJob(`bark_${Object.keys(BARK_CATALOG)[0]}_roughness.dds`, async () => flatImage(64, 48, 128, 128, 128));
  const [barkName, barkBytes] = Object.entries(bark)[0];
  const h = parseDds(barkBytes);
  assert.ok(barkName.endsWith('_roughness.dds'));
  assert.deepEqual([h.width, h.height, h.mips, h.dxgi], [64, 48, 4, DXGI_BC1_UNORM]);
  assert.equal(mipCount(64, 48), 4);
  const dv = new DataView(barkBytes.buffer, barkBytes.byteOffset);
  assert.equal(dv.getUint32(20, true), 16 * 12 * 8, 'linear size is the top level size');
  assert.equal(barkBytes.length, 148 + (16 * 12 + 8 * 6 + 4 * 3 + 2 * 2) * 8);

  // Leaf normal atlas from a flat source: 2048x1024 BC5 with the midrib fold baked in.
  const provider = createRemixTextureProvider({ loadImage: async () => flatImage(32, 32, 128, 128, 255) });
  const normal = await provider.get('leaf_oak_normal.dds');
  assert.ok(provider.has('leaf_oak_normal.dds'));
  assert.equal(await provider.get('leaf_oak_normal.dds'), normal, 'built files are cached');
  const n = parseDds(normal);
  assert.deepEqual([n.width, n.height, n.mips, n.dxgi], [2048, 1024, 9, DXGI_BC5_UNORM]);
  const rg = decodeBC5(normal, 2048, 1024, n.levels[0].offset);
  const decodeX = (x, y) => {
    const px = rg[(y * 2048 + x) * 2] / 255 * 2 - 1;
    const py = rg[(y * 2048 + x) * 2 + 1] / 255 * 2 - 1;
    const tx = (px + py) / 2;
    const ty = (px - py) / 2;
    return tx / Math.hypot(tx, ty, 1 - Math.abs(tx) - Math.abs(ty));
  };
  for (const tile of [0, 5]) {
    const x0 = (tile % 4) * 512;
    const y0 = Math.floor(tile / 4) * 512 + 256;
    assert.ok(decodeX(x0 + 128, y0) > 0.15, `tile ${tile}: left half bends toward +x`);
    assert.ok(decodeX(x0 + 384, y0) < -0.15, `tile ${tile}: right half bends toward -x`);
  }
  await assert.rejects(provider.get('leaf_unknown_shape_normal.dds'), /not a Remix texture/);
});

test('BC1 and BC5 encoders round-trip flat colors and gradients within a small error', () => {
  const w = 8;
  const h = 8;
  for (const [r, g, b] of [[0, 0, 0], [255, 255, 255], [37, 140, 201], [128, 127, 126], [250, 3, 77]]) {
    const px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) px.set([r, g, b], i * 3);
    const out = decodeBC1(encodeBC1(px, w, h, 3), w, h);
    for (let i = 0; i < w * h; i++) {
      assert.ok(Math.abs(out[i * 4] - r) <= 2 && Math.abs(out[i * 4 + 1] - g) <= 1 && Math.abs(out[i * 4 + 2] - b) <= 2,
        `BC1 flat ${r},${g},${b} decoded as ${out.slice(i * 4, i * 4 + 3)}`);
      assert.equal(out[i * 4 + 3], 255, 'BC1 output is opaque');
    }
    const two = new Uint8Array(w * h * 2);
    for (let i = 0; i < w * h; i++) two.set([r, b], i * 2);
    const out5 = decodeBC5(encodeBC5(two, w, h, 2), w, h);
    for (let i = 0; i < w * h; i++) {
      assert.ok(Math.abs(out5[i * 2] - r) <= 0 && Math.abs(out5[i * 2 + 1] - b) <= 0, `BC5 flat ${r},${b}`);
    }
  }

  // A horizontal gradient stays close in both formats.
  const gw = 16;
  const grad = new Uint8Array(gw * 4 * 3);
  const grad2 = new Uint8Array(gw * 4 * 2);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < gw; x++) {
      const v = x * 16;
      grad.set([v, 255 - v, v >> 1], (y * gw + x) * 3);
      grad2.set([v, 255 - v], (y * gw + x) * 2);
    }
  }
  const g1 = decodeBC1(encodeBC1(grad, gw, 4, 3), gw, 4);
  const g5 = decodeBC5(encodeBC5(grad2, gw, 4, 2), gw, 4);
  let err1 = 0;
  let err5 = 0;
  for (let i = 0; i < gw * 4; i++) {
    for (let c = 0; c < 3; c++) err1 += Math.abs(g1[i * 4 + c] - grad[i * 3 + c]);
    for (let c = 0; c < 2; c++) err5 += Math.abs(g5[i * 2 + c] - grad2[i * 2 + c]);
  }
  assert.ok(err1 / (gw * 4 * 3) < 4, `BC1 gradient mean error ${err1 / (gw * 4 * 3)}`);
  assert.ok(err5 / (gw * 4 * 2) < 2, `BC5 gradient mean error ${err5 / (gw * 4 * 2)}`);

  // A whole-file encode keeps the header consistent.
  const dds = encodeDds(new Uint8Array(16 * 16 * 2).fill(200), 16, 16, 2, DXGI_BC5_UNORM);
  const hd = parseDds(dds);
  assert.deepEqual([hd.width, hd.height, hd.mips, hd.dxgi], [16, 16, 3, DXGI_BC5_UNORM]);
});

const linear = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const meanLinear = ({ data }) => {
  const sum = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += linear(data[i + c]);
  return sum.map(v => v / (data.length / 4));
};

test('green leaf albedo is physical in the color maps and in the GLB/USD bake', () => {
  for (const sp of SPECIES_LIST) {
    if (sp.foliage.shape === LeafShape.CherryBlossom) continue;
    const key = FOLIAGE_CATALOG[sp.foliage.shape];
    const image = decodeImageFile(path.join(PUBLIC_DIR, `textures/foliage/${key}_Color.jpg`));
    const source = luminance(meanLinear(image));
    assert.ok(source > 0.07 && source < 0.18, `${key} color map luminance ${source}`);
    if (sp.foliage.autumnMix > 0) continue;
    const tree = new TreeSongTree(sp.id);
    tree.rebuild(LOD_PRESETS.lod2);
    const baked = luminance(meanLinear(bakeLeafAlbedo(image, leafColorScale([tree.foliageMesh.geometry]))));
    assert.ok(baked > 0.06 && baked < 0.24, `${sp.id} baked albedo luminance ${baked}`);
    tree.dispose();
  }
});

test('Remix summer tile matches the color map, and leaves do not scatter more light than they get', async () => {
  const provider = createNodeRemixTextureProvider(path.join(PUBLIC_DIR, 'textures'));
  for (const id of ['white_oak', 'cherry_blossom']) {
    const species = SPECIES_LIST.find(s => s.id === id);
    const key = FOLIAGE_CATALOG[species.foliage.shape];
    const source = meanLinear(decodeImageFile(path.join(PUBLIC_DIR, `textures/foliage/${key}_Color.jpg`)));
    const readMip = async (name, level) => {
      const bytes = await provider.get(name);
      const { width, height, offset } = parseDds(bytes).levels[level];
      const pixels = decodeBC1(bytes, width, height, offset);
      return { width, height, pixels, stride: pixels.length / (width * height) };
    };
    const albedo = await readMip(`leaf_${id}_albedo.dds`, 4);
    const trans = await readMip(`leaf_${id}_transmittance.dds`, 3);
    assert.equal(albedo.width, trans.width);
    const tile = [0, 0, 0];
    let over = 0;
    for (let y = 0; y < albedo.height; y++) {
      for (let x = 0; x < albedo.width; x++) {
        const i = y * albedo.width + x;
        for (let c = 0; c < 3; c++) {
          const r = linear(albedo.pixels[i * albedo.stride + c]);
          if (r + trans.pixels[i * trans.stride + c] / 255 > 0.97) over++;
          if (x < albedo.width / 4 && y < albedo.height / 2) tile[c] += r / (albedo.width * albedo.height / 8);
        }
      }
    }
    assert.ok(Math.abs(luminance(tile) / luminance(source) - 1) < 0.15, `${id} summer tile ${tile} vs map ${source}`);
    assert.equal(over, 0, `${id}: reflectance + transmittance above 1`);
  }
});

test('GLB foliage vertex colors and roughness stay in the range glTF allows', async () => {
  for (const id of ['white_oak', 'red_maple_autumn']) {
    const tree = new TreeSongTree(id);
    tree.rebuild(LOD_PRESETS.lod2);
    const glb = await exportGLB(tree, { leafScale: leafColorScale([tree.foliageMesh.geometry]) });
    const jsonLength = new DataView(glb).getUint32(12, true);
    const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)));
    const primitive = gltf.meshes[gltf.nodes.find(n => n.name === 'Foliage').mesh].primitives[0];
    const accessor = gltf.accessors[primitive.attributes.COLOR_0];
    assert.ok(accessor.max.every(v => v <= 1), `${id} COLOR_0 max ${accessor.max}`);
    assert.ok((gltf.materials[primitive.material].pbrMetallicRoughness.roughnessFactor ?? 1) <= 1);
    assert.ok(!('_LEAFAO' in primitive.attributes));
    tree.dispose();
  }
});
