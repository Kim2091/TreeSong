/**
 * TreeSong Studio Web Application Entrypoint
 */
import * as THREE from 'three';
import { DEFAULT_SPECIES_ID } from '../core/species.js';
import { TreeSongTree, LOD_PRESETS, REALTIME_LOD_KEYS, HIGH_POLY_LOD_KEYS } from '../core/tree.js';
import { exportGLB } from '../export/glb.js';
import { exportUSDA } from '../export/usd.js';
import { buildRemixMod, REMIX_UNITS, REMIX_QUALITY } from '../export/remix.js';
import { createZip } from '../export/zip.js';
import { leafColorScale } from '../export/leaf-albedo.js';
import { hasExposedWood } from '../export/wood-parts.js';
import { createBrowserRemixTextureProvider } from './remix-textures-browser.js';
import { StudioScene } from './scene.js';
import { TextureManager } from './textures.js';
import { buildSidebarUI } from './ui.js';

const canvas = document.getElementById('viewport');
const studio = new StudioScene(canvas);
const textures = new TextureManager(studio.renderer);

const tree = new TreeSongTree(DEFAULT_SPECIES_ID);
studio.scene.add(tree);

const state = {
  speciesId: DEFAULT_SPECIES_ID,
  params: tree.params,
  lod: 'lod0',
  targetTris: LOD_PRESETS.lod0.targetTris,
  leafTier: LOD_PRESETS.lod0.leafTier,
  sunElevation: studio.sunElevation,
  sunAzimuth: studio.sunAzimuth,
  bareWood: false,
  wireframe: false,
  windEnabled: true,
  barkLabel: 'Furrowed Hardwood (Photo)',
};

const hud = {
  species: document.getElementById('hud-species'),
  latin: document.getElementById('hud-latin'),
  tris: document.getElementById('hud-tris'),
  split: document.getElementById('hud-split'),
  sites: document.getElementById('hud-sites'),
  organic: document.getElementById('hud-organic'),
  ms: document.getElementById('hud-ms'),
  bark: document.getElementById('hud-bark'),
};

let toastTimer = null;
function showToast(msg, ms = 2600) {
  const node = document.getElementById('toast');
  node.textContent = msg;
  node.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('hidden'), ms);
}

function formatTris(n) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : `${(n / 1000).toFixed(1)}k`;
}

/** Lets the browser paint before a long synchronous build. */
function nextPaint() {
  return new Promise(resolve => setTimeout(resolve, 50));
}

function setNested(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
  cur[parts[parts.length - 1]] = value;
}

function updateHud(stats, growMs = 0) {
  const ws = stats.woodStats ?? {};
  hud.species.textContent = tree.params.name;
  hud.latin.textContent = tree.params.latin;
  hud.tris.textContent = `${formatTris(stats.totalTris)} (${stats.totalVerts.toLocaleString()} v)`;
  hud.split.textContent = `${formatTris(stats.woodTris)} / ${formatTris(stats.foliageTris)}`;
  hud.sites.textContent = `${stats.leafSites.toLocaleString()} / ${stats.totalSkeletonSites.toLocaleString()}`;
  hud.organic.textContent = `W:${ws.activeWounds ?? 0} C:${ws.activeChips ?? 0} B:${ws.burlCount ?? 0} S:${ws.snagCount ?? 0}`;
  hud.ms.textContent = `${(growMs + stats.buildMs).toFixed(0)} ms`;
  hud.bark.textContent = state.barkLabel;
}

let texturesReady = Promise.resolve();
function applySpeciesTextures() {
  texturesReady = (async () => {
    const [barkLabel] = await Promise.all([
      textures.applyBark(tree.woodMaterial, tree.params.bark.preset),
      textures.applyExposedWood(tree.exposedWoodMaterial),
      textures.applyFoliage(tree.foliageMaterial, tree.params.foliage.shape),
    ]);
    state.barkLabel = barkLabel;
    hud.bark.textContent = barkLabel;
  })();
  return texturesReady;
}

let rebuildTimer = null;
let pendingRegrow = false;
let pendingFrame = false;

const isHighPoly = () => HIGH_POLY_LOD_KEYS.includes(state.lod);

function flushRebuild() {
  if (rebuildTimer === null) return;
  clearTimeout(rebuildTimer);
  rebuildTimer = null;
  const regrow = pendingRegrow;
  const frame = pendingFrame;
  pendingRegrow = false;
  pendingFrame = false;
  try {
    const stats = runRebuild(regrow, frame);
    if (isHighPoly()) showToast(`${LOD_PRESETS[state.lod].label}: ${formatTris(stats.totalTris)} triangles`);
  } catch (err) {
    showToast(`Build failed: ${err.message}`, 9000);
  }
}

function requestRebuild(regrow, frameCamera, delay) {
  pendingRegrow = pendingRegrow || regrow;
  pendingFrame = pendingFrame || frameCamera;
  clearTimeout(rebuildTimer);
  if (isHighPoly()) showToast(`Building ${LOD_PRESETS[state.lod].label} tree...`, 60000);
  rebuildTimer = setTimeout(flushRebuild, delay);
}

/** Rebuilds after a control settles. High-poly builds take seconds, so they wait for a pause. */
function scheduleRebuild(regrow = false, frameCamera = false) {
  requestRebuild(regrow, frameCamera, isHighPoly() ? 350 : regrow ? 40 : 18);
}

function rebuildNow(regrow = false, frameCamera = false) {
  requestRebuild(regrow, frameCamera, 50);
  if (!isHighPoly()) flushRebuild();
}

/** Shows an export's progress, then finishes any pending rebuild so the export matches the controls. */
async function beginExport(message) {
  showToast(message, 60000);
  await nextPaint();
  if (rebuildTimer !== null) {
    flushRebuild();
    showToast(message, 60000);
    await nextPaint();
  }
}

function applyWireframe() {
  for (const material of [...tree.woodMaterials, tree.foliageMaterial]) material.wireframe = state.wireframe;
}

function runRebuild(regrow = false, frameCamera = false) {
  let growMs = 0;
  if (regrow || !tree.skeleton) {
    const t0 = performance.now();
    tree.grow();
    growMs = performance.now() - t0;
  }
  const preset = state.lod && LOD_PRESETS[state.lod] ? LOD_PRESETS[state.lod] : null;
  const detail = preset
    ? preset
    : { targetTris: state.targetTris, leafTier: state.leafTier };
  const stats = tree.rebuild(detail, false);
  tree.foliageMesh.visible = !state.bareWood;
  applyWireframe();
  updateHud(stats, growMs);
  if (frameCamera) studio.focusPreset('full', tree);
  return stats;
}

const ui = buildSidebarUI(document.getElementById('controls'), {
  state,
  getBarkOptions: () => textures.listBarkOptions(),
  onSpeciesChange: async (speciesId) => {
    state.speciesId = speciesId;
    tree.setSpecies(speciesId);
    state.params = tree.params;
    ui.syncFromState(state);
    rebuildNow(true, true);
    await applySpeciesTextures();
  },
  onSeedChange: (seed) => {
    tree.params.seed = seed;
    scheduleRebuild(true, false);
  },
  onLodSelect: (lodKey) => {
    state.lod = lodKey;
    state.targetTris = LOD_PRESETS[lodKey].targetTris;
    state.leafTier = LOD_PRESETS[lodKey].leafTier;
    ui.syncFromState(state);
    rebuildNow(false, false);
  },
  onBudgetChange: (targetTris, leafTier) => {
    state.lod = null;
    state.targetTris = targetTris;
    state.leafTier = leafTier;
    ui.syncFromState(state);
    scheduleRebuild(false, false);
  },
  onParamChange: (path, val, regrow) => {
    setNested(tree.params, path, val);
    scheduleRebuild(regrow, false);
  },
  onBarkChange: async (presetId) => {
    tree.params.bark.preset = presetId;
    texturesReady = (async () => {
      state.barkLabel = await textures.applyBark(tree.woodMaterial, presetId);
      hud.bark.textContent = state.barkLabel;
    })();
    await texturesReady;
  },
  onBarkFilesPicked: async (files) => {
    const added = textures.registerCustomBark(files);
    if (!added) {
      showToast('No recognized PBR bark maps found (.jpg/.png/.webp with _diff/_albedo/_nor_gl/_rough).');
      return;
    }
    tree.params.bark.preset = added.id;
    ui.syncFromState(state);
    texturesReady = (async () => {
      state.barkLabel = await textures.applyBark(tree.woodMaterial, added.id);
      hud.bark.textContent = state.barkLabel;
    })();
    await texturesReady;
    showToast(`Loaded custom bark: ${added.label}${added.isDirectXNormal ? ' (DX→GL normal)' : ''}`);
  },
  onRemixExport: exportRemixMod,
  onLightChange: ({ elevation, azimuth }) => {
    if (elevation !== undefined) state.sunElevation = elevation;
    if (azimuth !== undefined) state.sunAzimuth = azimuth;
    studio.updateSun(state.sunElevation, state.sunAzimuth);
  },
});

// Camera & inspection toolbar
const camButtons = [...document.querySelectorAll('#toolbar [data-cam]')];
for (const btn of camButtons) {
  btn.addEventListener('click', () => {
    camButtons.forEach(b => b.classList.toggle('active', b === btn));
    studio.focusPreset(btn.dataset.cam, tree);
  });
}

const btnBareWood = document.getElementById('btn-bare-wood');
btnBareWood.addEventListener('click', () => {
  state.bareWood = !state.bareWood;
  tree.foliageMesh.visible = !state.bareWood;
  btnBareWood.classList.toggle('active', state.bareWood);
});

const btnWireframe = document.getElementById('btn-wireframe');
btnWireframe.addEventListener('click', () => {
  state.wireframe = !state.wireframe;
  applyWireframe();
  btnWireframe.classList.toggle('active', state.wireframe);
});

const btnWind = document.getElementById('btn-wind');
btnWind.addEventListener('click', () => {
  state.windEnabled = !state.windEnabled;
  btnWind.classList.toggle('active', state.windEnabled);
});

// Drag & drop PolyHaven / FreePBR bark maps anywhere on the viewport
const vpWrap = document.getElementById('viewport-wrap');
const dropOverlay = document.getElementById('drop-overlay');
let dragDepth = 0;

vpWrap.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropOverlay.classList.remove('hidden');
});
vpWrap.addEventListener('dragover', (e) => e.preventDefault());
vpWrap.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.classList.add('hidden');
});
vpWrap.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.add('hidden');
  if (e.dataTransfer?.files?.length) {
    const added = textures.registerCustomBark(e.dataTransfer.files);
    if (!added) {
      showToast('Drop PolyHaven or FreePBR bark maps (_diff/_albedo, _nor_gl/_normal-ogl, _rough).');
      return;
    }
    tree.params.bark.preset = added.id;
    ui.syncFromState(state);
    state.barkLabel = await textures.applyBark(tree.woodMaterial, added.id);
    hud.bark.textContent = state.barkLabel;
    showToast(`Applied custom bark: ${added.label}`);
  }
});

// Downloads & Exports
let remixTextures = null;

async function exportRemixMod({ quality, upAxis, units, anchorHash }) {
  try {
    const presetKey = REMIX_QUALITY[quality] ?? 'remix';
    await beginExport(`Building ${LOD_PRESETS[presetKey].label} Remix mod...`);
    remixTextures ??= createBrowserRemixTextureProvider();
    const stem = `${tree.params.id}_s${tree.params.seed}_${presetKey}`;
    const result = await buildRemixMod(tree, {
      quality,
      upAxis,
      metersPerUnit: REMIX_UNITS[units] ?? 1,
      anchorHash,
      assetName: stem,
      textures: remixTextures,
      onTextureProgress: ({ index, total, cached }) => {
        if (!cached) showToast(`Building Remix textures (${index + 1}/${total})...`, 60000);
      },
    });
    const zipBytes = createZip(result.entries);
    downloadBlob(new Blob([zipBytes], { type: 'application/zip' }), `${stem}.zip`);
    const tris = result.stats ? ` (${formatTris(result.stats.totalTris)} tris)` : '';
    const what = result.modIncluded ? 'mod.usda + asset' : 'asset only';
    const warn = result.warnings.length ? ` Note: ${result.warnings.join(' ')}` : '';
    showToast(`Exported ${stem}.zip, ${what}${tris}.${warn}`, result.warnings.length ? 9000 : 4000);
  } catch (err) {
    showToast(`Remix export failed: ${err.message}`, 9000);
  }
}

function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

document.getElementById('btn-export-glb').addEventListener('click', async () => {
  try {
    await beginExport('Exporting GLB with embedded PBR textures...');
    await texturesReady;
    tree.foliageMesh.visible = true;
    const leafScale = leafColorScale([tree.foliageMesh.geometry]);
    const { glbTextures } = await textures.collectExportTextures(tree.params, leafScale, {
      exposedWood: hasExposedWood(tree.woodMesh.geometry),
      leaves: !tree.params.foliage.leafless,
    });
    const buf = await exportGLB(tree, { binary: true, textures: glbTextures, leafScale });
    const tag = state.lod ?? `${Math.round(state.targetTris / 1000)}k`;
    downloadBlob(new Blob([buf], { type: 'model/gltf-binary' }), `${tree.params.id}_s${tree.params.seed}_${tag}.glb`);
    showToast('GLB exported with embedded wood & foliage PBR textures!');
  } catch (err) {
    showToast(`GLB export failed: ${err.message}`);
  } finally {
    tree.foliageMesh.visible = !state.bareWood;
  }
});

document.getElementById('btn-export-usd').addEventListener('click', async () => {
  try {
    await beginExport(isHighPoly()
      ? 'Packaging text USD. At this triangle count the page can freeze for up to a minute...'
      : 'Packaging USD + bound PBR textures (.zip)...');
    await texturesReady;
    const tag = state.lod ? state.lod.toUpperCase() : `${Math.round(state.targetTris / 1000)}k`;
    const stem = `${tree.params.id}_s${tree.params.seed}_${tag}`;
    const leafScale = leafColorScale([tree.foliageMesh.geometry]);
    const { zipEntries, usdPaths } = await textures.collectExportTextures(tree.params, leafScale, {
      exposedWood: hasExposedWood(tree.woodMesh.geometry),
      leaves: !tree.params.foliage.leafless,
    });
    const usdBytes = exportUSDA(tree, { texturePaths: usdPaths, leafScale });
    const zipBytes = createZip([
      { name: `${stem}.usd`, data: usdBytes },
      ...zipEntries,
    ]);
    downloadBlob(new Blob([zipBytes], { type: 'application/zip' }), `${stem}_usd.zip`);
    showToast(`Exported ${stem}_usd.zip (.usd + ${zipEntries.length} bound PBR textures)!`);
  } catch (err) {
    showToast(`USD export failed: ${err.message}`);
  }
});

document.getElementById('btn-export-usd-lods').addEventListener('click', async () => {
  try {
    await beginExport('Packaging LOD0 + LOD1 + LOD2 USD + textures (.zip)...');
    await texturesReady;
    const stem = `${tree.params.id}_s${tree.params.seed}`;
    // All LODs share one albedo texture, so they share one scale.
    const lods = REALTIME_LOD_KEYS.map(key => ({ key, ...tree.buildGeometries(LOD_PRESETS[key]) }));
    const leafScale = leafColorScale(lods.map(l => l.foliage));
    const { zipEntries, usdPaths } = await textures.collectExportTextures(tree.params, leafScale, {
      exposedWood: lods.some(l => hasExposedWood(l.wood)),
      leaves: !tree.params.foliage.leafless,
    });
    const entries = [];
    for (const { key, wood, foliage } of lods) {
      const usdBytes = exportUSDA(tree, { texturePaths: usdPaths, geometries: { wood, foliage }, leafScale });
      wood.dispose();
      foliage.dispose();
      entries.push({ name: `${stem}_${key.toUpperCase()}.usd`, data: usdBytes });
    }
    entries.push(...zipEntries);
    const zipBytes = createZip(entries);
    downloadBlob(new Blob([zipBytes], { type: 'application/zip' }), `${stem}_usd_lods.zip`);
    showToast(`Exported 3-LOD USD package (${zipEntries.length} shared PBR textures)!`);
  } catch (err) {
    showToast(`USD 3-LOD export failed: ${err.message}`);
  }
});

document.getElementById('btn-export-lods').addEventListener('click', async () => {
  try {
    await beginExport('Building textured LOD0 + LOD1 + LOD2 GLB...');
    await texturesReady;
    const lods = REALTIME_LOD_KEYS.map(key => ({ key, ...tree.buildGeometries(LOD_PRESETS[key]) }));
    const leafScale = leafColorScale(lods.map(l => l.foliage));
    const { glbTextures } = await textures.collectExportTextures(tree.params, leafScale, {
      exposedWood: lods.some(l => hasExposedWood(l.wood)),
      leaves: !tree.params.foliage.leafless,
    });
    const root = new THREE.Group();
    root.name = `${tree.params.id}_LODs`;
    const tempGeos = [];
    for (const { key, wood, foliage } of lods) {
      tempGeos.push(wood, foliage);
      const lodGroup = new THREE.Group();
      lodGroup.name = key.toUpperCase();
      const wm = new THREE.Mesh(wood, tree.woodMaterials);
      wm.name = `Wood_${key.toUpperCase()}`;
      const fm = new THREE.Mesh(foliage, tree.foliageMaterial);
      fm.name = `Foliage_${key.toUpperCase()}`;
      lodGroup.add(wm, fm);
      root.add(lodGroup);
    }
    const buf = await exportGLB(root, { binary: true, textures: glbTextures, leafScale });
    for (const g of tempGeos) g.dispose();
    downloadBlob(new Blob([buf], { type: 'model/gltf-binary' }), `${tree.params.id}_s${tree.params.seed}_all_lods.glb`);
    showToast('Exported 3-LOD GLB with embedded PBR textures!');
  } catch (err) {
    showToast(`3-LOD export failed: ${err.message}`);
  }
});

document.getElementById('btn-save-json').addEventListener('click', () => {
  const payload = JSON.stringify({
    generator: 'treesong',
    version: 1,
    speciesId: state.speciesId,
    lod: state.lod,
    targetTris: state.targetTris,
    leafTier: state.leafTier,
    params: tree.params,
  }, null, 2);
  downloadBlob(new Blob([payload], { type: 'application/json' }), `${tree.params.id}_s${tree.params.seed}.treesong.json`);
  showToast('Saved TreeSong preset JSON.');
});

document.getElementById('input-load-json').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data.params || !data.speciesId) throw new Error('Invalid TreeSong preset');
    state.speciesId = data.speciesId;
    tree.setSpecies(data.speciesId, data.params);
    state.params = tree.params;
    // A null LOD is a custom budget. High-poly tiers exist only as presets.
    const known = Object.hasOwn(LOD_PRESETS, data.lod ?? '');
    state.lod = known ? data.lod : data.lod === null ? null : 'lod0';
    state.targetTris = data.targetTris ?? LOD_PRESETS.lod0.targetTris;
    state.leafTier = ['hero', 'mid', 'far'].includes(data.leafTier) ? data.leafTier : 'hero';
    if (known) state.leafTier = LOD_PRESETS[data.lod].leafTier;
    ui.syncFromState(state);
    rebuildNow(true, true);
    await applySpeciesTextures();
    showToast(`Loaded preset: ${tree.params.name}`);
  } catch (err) {
    showToast(`Preset load failed: ${err.message}`);
  } finally {
    e.target.value = '';
  }
});

// Repeatable screenshot setup for headless capture, e.g. ?shot=macro&species=sugar_maple&lod=lod1.
const shotParams = new URLSearchParams(location.search);
const shotCam = shotParams.get('shot');
if (shotCam) {
  const sp = shotParams.get('species');
  if (sp) {
    state.speciesId = sp;
    tree.setSpecies(sp);
    state.params = tree.params;
  }
  const lod = shotParams.get('lod');
  if (lod && LOD_PRESETS[lod]) {
    state.lod = lod;
    state.targetTris = LOD_PRESETS[lod].targetTris;
    state.leafTier = LOD_PRESETS[lod].leafTier;
  }
  if (shotParams.has('density')) tree.params.foliage.density = Number(shotParams.get('density'));
  if (shotParams.has('leafless')) tree.params.foliage.leafless = true;
  if (shotParams.has('bends')) tree.params.growth.twigBends = Number(shotParams.get('bends'));
  if (shotParams.has('twigs')) tree.params.growth.fineTwigs = Number(shotParams.get('twigs'));
  state.windEnabled = false;
  if (shotParams.has('crease')) tree.params.foliage.midribCrease = true;
  if (shotParams.has('sun')) state.sunElevation = Number(shotParams.get('sun'));
  if (shotParams.has('az')) state.sunAzimuth = Number(shotParams.get('az'));
  studio.updateSun(state.sunElevation, state.sunAzimuth);
  ui.syncFromState(state);
}

// Initial build + animation loop
runRebuild(true, !shotCam);
applySpeciesTextures();

if (shotCam) {
  studio.focusPreset(shotCam, tree);
  if (studio._camAnim) studio._camAnim.duration = 1e-3;
  texturesReady.then(() => setTimeout(() => { window.__treesongReady = true; }, 500));
}

let prevTime = performance.now();
let windClock = 0;
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - prevTime) / 1000);
  prevTime = now;
  if (state.windEnabled) {
    windClock += dt;
    tree.update(windClock);
  }
  tree.setSunDirection(studio.sun.position);
  studio.render(dt);
}
requestAnimationFrame(animate);
