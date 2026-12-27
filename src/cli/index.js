#!/usr/bin/env node
/**
 * TreeSong Headless CLI
 * Generate, inspect, and batch-export botanical procedural trees to GLB, generic USD (.usda) and
 * RTX Remix mods (.usdc).
 *
 * Examples:
 *   node src/cli/index.js list
 *   node src/cli/index.js generate --species white_oak --seed 10427 --lod lod0 --format glb,usd --out ./exports
 *   node src/cli/index.js batch --all --lods lod0,lod1,lod2 --format glb,usd --out ./exports
 *   node src/cli/index.js generate --species white_oak --format remix --remix-quality hero --up-axis Z --units cm
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SPECIES, SPECIES_LIST, createTreeParams } from '../core/species.js';
import { TreeSongTree, LOD_PRESETS } from '../core/tree.js';
import { exportGLB } from '../export/glb.js';
import { exportUSDA } from '../export/usd.js';
import { buildRemixMod, normalizeAnchorHash, REMIX_UNITS, REMIX_QUALITY } from '../export/remix.js';
import { leafColorScale } from '../export/leaf-albedo.js';
import { hasExposedWood } from '../export/wood-parts.js';
import { createZip } from '../export/zip.js';
import { createNodeRemixTextureProvider, bakeLeafAlbedoFile } from './remix-images.js';
import { getBundledBarkUrls, getBundledFoliageUrls, getExposedWoodUrls, classifyPbrFiles } from '../core/texture-catalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../../public');

function printHelp() {
  console.log(`
TreeSong — Botanical Procedural Tree Generator CLI

Usage:
  treesong list
  treesong generate [options]
  treesong batch [options]

Options:
  --species <id>         Species id (e.g. white_oak, cherry_blossom, weeping_willow)
  --all                  Generate all 12 temperate deciduous species (for batch)
  --seed <number>        Random seed override
  --lod <name>           Single LOD preset (default: lod0): ${Object.keys(LOD_PRESETS).join(', ')}
  --lods <list>          Comma-separated LOD list for batch (default: lod0,lod1,lod2)
  --budget <number>      Explicit triangle budget override (e.g. 95000, 36000, 14000)
  --autumn <0..1>        Autumn foliage color blend (default: species default)
  --leaf-density <0.5..2.5> Leaf density multiplier (default: species default)
  --leafless             Bare tree without leaves
  --twig-bends <0..1>    How far thin branches bend at their buds (default: 0)
  --fine-twigs <0..1>    Short bare twigs at the buds (default: 0)
  --bark-dir <path>      Optional custom PolyHaven / FreePBR bark folder for USD export
  --format <glb,usd,remix> Output format(s), comma-separated (default: glb,usd)
                         remix writes <stem>_<preset>.zip, a .usdc asset with DDS textures
  --remix-quality <${Object.keys(REMIX_QUALITY).join('|')}> Remix export quality (default: hero)
  --up-axis <Y|Z>        Remix export up axis (default: Y)
  --units <m|cm|in>      Remix export units (default: m)
  --anchor-hash <hex>    Remix mesh hash to replace; adds mod.usda to the zip
  --copy-textures        Copy referenced PBR maps into <out>/textures for portable USD
  --out <dir>            Output directory (default: ./exports)
  --help                 Show this help message
`);
}

function parseArgs(argv) {
  const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'help';
  const opts = {};
  for (let i = cmd === 'help' ? 0 : 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { cmd: 'help', opts };
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        opts[key] = true;
      } else {
        opts[key] = next;
        i++;
      }
    }
  }
  return { cmd, opts };
}

function loadGlbTextureBuffers(params, customBarkDir, leafScale, withExposedWood, withLeaves) {
  const readSlot = (absPath) => {
    if (!absPath || !fs.existsSync(absPath)) return null;
    const name = path.basename(absPath, path.extname(absPath));
    const mimeType = /\.png$/i.test(absPath) ? 'image/png' : 'image/jpeg';
    return { bytes: new Uint8Array(fs.readFileSync(absPath)), mimeType, name };
  };

  let bark = {};
  if (customBarkDir && fs.existsSync(customBarkDir)) {
    const slots = classifyPbrFiles(fs.readdirSync(customBarkDir));
    bark = {
      color: slots.color ? readSlot(path.join(customBarkDir, slots.color)) : null,
      normal: slots.normal ? readSlot(path.join(customBarkDir, slots.normal)) : null,
      roughness: (slots.roughness ?? slots.arm) ? readSlot(path.join(customBarkDir, slots.roughness ?? slots.arm)) : null,
    };
  } else {
    const b = getBundledBarkUrls(params.bark.preset, path.join(PUBLIC_DIR, 'textures/bark'));
    bark = {
      color: readSlot(b.color),
      normal: readSlot(b.normal),
      roughness: readSlot(b.roughness),
    };
  }

  const l = getBundledFoliageUrls(params.foliage.shape, path.join(PUBLIC_DIR, 'textures/foliage'));
  const foliage = withLeaves ? {
    color: { bytes: bakeLeafAlbedoFile(l.color, leafScale), mimeType: 'image/jpeg', name: path.basename(l.color, '.jpg').replace('_Color', '_Albedo') },
    normal: readSlot(l.normal),
    roughness: readSlot(l.roughness),
  } : null;
  let exposedWood = null;
  if (withExposedWood) {
    const w = getExposedWoodUrls(path.join(PUBLIC_DIR, 'textures/wood'));
    exposedWood = { color: readSlot(w.color), normal: readSlot(w.normal), roughness: readSlot(w.roughness) };
  }
  return { bark, exposedWood, foliage };
}

function resolveUsdTextures(params, outDir, copyTextures, customBarkDir, leafScale, stem, withExposedWood, withLeaves) {
  const texOutDir = path.join(outDir, 'textures');
  const copyOrRel = (absPath, relSubdir) => {
    if (!absPath || !fs.existsSync(absPath)) return null;
    if (copyTextures) {
      const dstDir = path.join(texOutDir, relSubdir);
      fs.mkdirSync(dstDir, { recursive: true });
      const dst = path.join(dstDir, path.basename(absPath));
      if (!fs.existsSync(dst)) fs.copyFileSync(absPath, dst);
      return `./textures/${relSubdir}/${path.basename(absPath)}`.replace(/\\/g, '/');
    }
    return path.relative(outDir, absPath).replace(/\\/g, '/');
  };

  let barkPaths = {};
  if (customBarkDir && fs.existsSync(customBarkDir)) {
    const files = fs.readdirSync(customBarkDir);
    const slots = classifyPbrFiles(files);
    const folderName = path.basename(customBarkDir);
    barkPaths = {
      color: slots.color ? copyOrRel(path.join(customBarkDir, slots.color), `bark/${folderName}`) : null,
      normal: slots.normal ? copyOrRel(path.join(customBarkDir, slots.normal), `bark/${folderName}`) : null,
      roughness: slots.roughness ? copyOrRel(path.join(customBarkDir, slots.roughness), `bark/${folderName}`) : null,
    };
  } else {
    const bundledBark = getBundledBarkUrls(params.bark.preset, path.join(PUBLIC_DIR, 'textures/bark'));
    const sub = path.basename(path.dirname(bundledBark.color));
    barkPaths = {
      color: copyOrRel(bundledBark.color, `bark/${sub}`),
      normal: copyOrRel(bundledBark.normal, `bark/${sub}`),
      roughness: copyOrRel(bundledBark.roughness, `bark/${sub}`),
    };
  }

  let foliagePaths = {};
  if (withLeaves) {
    const bundledLeaf = getBundledFoliageUrls(params.foliage.shape, path.join(PUBLIC_DIR, 'textures/foliage'));
    // The baked albedo is specific to this tree, so it is always written next to the export.
    const albedoRel = `textures/foliage/${stem}_leaf_albedo.jpg`;
    fs.mkdirSync(path.join(texOutDir, 'foliage'), { recursive: true });
    fs.writeFileSync(path.join(outDir, albedoRel), bakeLeafAlbedoFile(bundledLeaf.color, leafScale));
    foliagePaths = {
      color: `./${albedoRel}`,
      normal: copyOrRel(bundledLeaf.normal, 'foliage'),
      roughness: copyOrRel(bundledLeaf.roughness, 'foliage'),
      subsurface: copyOrRel(bundledLeaf.subsurface, 'foliage'),
    };
  }

  let exposedWoodPaths = {};
  if (withExposedWood) {
    const w = getExposedWoodUrls(path.join(PUBLIC_DIR, 'textures/wood'));
    exposedWoodPaths = {
      color: copyOrRel(w.color, 'wood'),
      normal: copyOrRel(w.normal, 'wood'),
      roughness: copyOrRel(w.roughness, 'wood'),
    };
  }

  return { bark: barkPaths, exposedWood: exposedWoodPaths, foliage: foliagePaths };
}

// Remix DDS textures are built on first use and shared by every tree of the run.
let remixTextures = null;

async function writeRemixZip(tree, outDir, remix) {
  const presetKey = REMIX_QUALITY[remix.quality];
  const stem = `${tree.params.id}_s${tree.params.seed}_${presetKey}`;
  const result = await buildRemixMod(tree, {
    quality: remix.quality,
    upAxis: remix.upAxis,
    metersPerUnit: REMIX_UNITS[remix.units],
    anchorHash: remix.anchorHash,
    assetName: stem,
    textures: (remixTextures ??= createNodeRemixTextureProvider(path.join(PUBLIC_DIR, 'textures'))),
    onTextureProgress: ({ file, cached }) => {
      if (!cached) console.log(`Building Remix texture ${file}...`);
    },
  });
  for (const w of result.warnings) console.warn(`Warning: ${w}`);
  const outPath = path.join(outDir, `${stem}.zip`);
  fs.writeFileSync(outPath, createZip(result.entries));
  return { outPath, stats: result.stats };
}

function parseRemixOptions(opts) {
  const quality = String(opts['remix-quality'] ?? 'hero').toLowerCase();
  if (!Object.hasOwn(REMIX_QUALITY, quality)) {
    throw new Error(`--remix-quality must be one of ${Object.keys(REMIX_QUALITY).join(', ')}, got "${quality}".`);
  }
  const upAxis = String(opts['up-axis'] ?? 'Y').toUpperCase();
  if (upAxis !== 'Y' && upAxis !== 'Z') throw new Error(`--up-axis must be Y or Z, got "${upAxis}".`);
  const units = String(opts.units ?? 'm').toLowerCase();
  if (!(units in REMIX_UNITS)) throw new Error(`--units must be m, cm or in, got "${units}".`);
  const anchorHash = opts['anchor-hash'] === undefined || opts['anchor-hash'] === true ? '' : String(opts['anchor-hash']);
  if (anchorHash && !normalizeAnchorHash(anchorHash)) throw new Error(`--anchor-hash must be 16 hex digits, got "${anchorHash}".`);
  return { quality, upAxis, units, anchorHash };
}

function parseLods(flag, value) {
  const lods = String(value).split(',').map(s => s.trim()).filter(Boolean);
  const valid = Object.keys(LOD_PRESETS);
  if (!lods.length || lods.some(lod => !valid.includes(lod))) {
    throw new Error(`${flag} must be one of ${valid.join(', ')}, got "${value}".`);
  }
  return lods;
}

function parseLeafDensity(value) {
  if (value === undefined) return undefined;
  const density = value === true ? NaN : Number(value);
  if (!(density >= 0.5 && density <= 2.5)) {
    throw new Error(`--leaf-density must be a number from 0.5 to 2.5, got "${value}".`);
  }
  return density;
}

/** A number from 0 to 1, or undefined when the option is not given. */
function parseShare(flag, value) {
  if (value === undefined) return undefined;
  const share = value === true ? NaN : Number(value);
  if (!(share >= 0 && share <= 1)) throw new Error(`${flag} must be a number from 0 to 1, got "${value}".`);
  return share;
}

async function generateOne({ speciesId, seed, lod, budget, autumn, leafDensity, leafless, growth, formats, outDir, copyTextures, barkDir, remix }) {
  if (!SPECIES[speciesId]) {
    throw new Error(`Unknown species "${speciesId}". Run "treesong list" to see valid ids.`);
  }
  const overrides = {};
  if (seed !== undefined) overrides.seed = Number(seed);
  const foliage = {};
  if (autumn !== undefined) foliage.autumnMix = Math.max(0, Math.min(1, Number(autumn)));
  if (leafDensity !== undefined) foliage.density = leafDensity;
  if (leafless) foliage.leafless = true;
  if (Object.keys(foliage).length) overrides.foliage = foliage;
  if (growth) overrides.growth = growth;

  const tGrow0 = performance.now();
  const tree = new TreeSongTree(speciesId, overrides);
  tree.grow();
  const growMs = performance.now() - tGrow0;

  const params = tree.params;
  const remixFiles = [];
  fs.mkdirSync(outDir, { recursive: true });

  if (formats.includes('remix') && remix) {
    const { outPath, stats } = await writeRemixZip(tree, outDir, remix);
    remixFiles.push(outPath);
    console.log(
      `${params.name.padEnd(20)} | ${REMIX_QUALITY[remix.quality].padEnd(9)} | ${(stats.totalTris / 1000).toFixed(1).padStart(5)}k tris ` +
      `(w${(stats.woodTris / 1000).toFixed(1)}k / l${(stats.foliageTris / 1000).toFixed(1)}k) | ` +
      `${String(stats.leafSites).padStart(4)}/${stats.totalSkeletonSites} sites -> ${path.basename(outPath)}`,
    );
  }
  if (!formats.some(f => f === 'glb' || f === 'usd' || f === 'usda')) {
    tree.dispose();
    return { stats: null, files: remixFiles };
  }

  const preset = LOD_PRESETS[lod];
  const detail = budget !== undefined
    ? { targetTris: Number(budget), leafTier: Number(budget) >= 70000 ? 'hero' : Number(budget) >= 28000 ? 'mid' : 'far' }
    : preset;
  const s = tree.rebuild(detail);

  const tag = budget !== undefined ? `${Math.round(Number(budget) / 1000)}k` : lod;
  const stem = `${speciesId}_s${params.seed}_${tag}`;
  const written = [];
  const leafScale = leafColorScale([tree.foliageMesh.geometry]);
  const withExposedWood = hasExposedWood(tree.woodMesh.geometry);
  const withLeaves = !params.foliage.leafless;

  if (formats.includes('glb')) {
    const glbTextures = loadGlbTextureBuffers(params, barkDir, leafScale, withExposedWood, withLeaves);
    const glbBuf = await exportGLB(tree, { binary: true, textures: glbTextures, leafScale });
    const outPath = path.join(outDir, `${stem}.glb`);
    fs.writeFileSync(outPath, Buffer.from(glbBuf));
    written.push(outPath);
  }
  if (formats.includes('usd') || formats.includes('usda')) {
    const texturePaths = resolveUsdTextures(params, outDir, copyTextures, barkDir, leafScale, stem, withExposedWood, withLeaves);
    const usda = exportUSDA(tree, { texturePaths, leafScale });
    const outPath = path.join(outDir, `${stem}.usda`);
    fs.writeFileSync(outPath, usda);
    written.push(outPath);
  }

  const ws = s.woodStats ?? {};
  console.log(
    `${params.name.padEnd(20)} | ${tag.padEnd(5)} | ` +
    `${(s.totalTris / 1000).toFixed(1).padStart(5)}k tris ` +
    `(w${(s.woodTris / 1000).toFixed(1)}k / l${(s.foliageTris / 1000).toFixed(1)}k) | ` +
    `${String(s.leafSites).padStart(4)}/${s.totalSkeletonSites} sites | ` +
    `w:${ws.activeWounds ?? 0} c:${ws.activeChips ?? 0} b:${ws.burlCount ?? 0} s:${ws.snagCount ?? 0} | ` +
    `${(growMs + s.buildMs).toFixed(0)}ms -> ${written.map(p => path.basename(p)).join(', ')}`
  );
  tree.dispose();
  return { stats: s, files: [...remixFiles, ...written] };
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  if (cmd === 'help') {
    printHelp();
    return;
  }
  if (cmd === 'list') {
    console.log('\nAvailable TreeSong Temperate Deciduous Species (12):\n');
    console.log('ID'.padEnd(20) + 'Name'.padEnd(22) + 'Latin'.padEnd(28) + 'Height'.padEnd(8) + 'Leaf'.padEnd(16) + 'Bark');
    console.log('-'.repeat(106));
    for (const sp of SPECIES_LIST) {
      console.log(
        sp.id.padEnd(20) +
        sp.name.padEnd(22) +
        sp.latin.padEnd(28) +
        `${sp.height.toFixed(1)}m`.padEnd(8) +
        sp.foliage.shape.padEnd(16) +
        sp.bark.preset
      );
    }
    console.log('');
    return;
  }

  const formats = String(opts.format ?? 'glb,usd').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  const outDir = path.resolve(process.cwd(), opts.out ?? './exports');
  const copyTextures = opts['no-copy-textures'] ? false : true;
  const barkDir = opts['bark-dir'] ? path.resolve(process.cwd(), opts['bark-dir']) : null;
  const remix = formats.includes('remix') ? parseRemixOptions(opts) : null;
  const leafDensity = parseLeafDensity(opts['leaf-density']);
  const leafless = Boolean(opts.leafless);
  const growth = {
    twigBends: parseShare('--twig-bends', opts['twig-bends']),
    fineTwigs: parseShare('--fine-twigs', opts['fine-twigs']),
  };

  if (cmd === 'generate') {
    const lods = parseLods('--lod', opts.lod ?? 'lod0');
    if (lods.length > 1) throw new Error(`--lod takes one preset, got "${opts.lod}". Use batch --lods for several.`);
    const speciesId = opts.species ?? 'white_oak';
    await generateOne({
      speciesId,
      seed: opts.seed,
      lod: lods[0],
      budget: opts.budget,
      autumn: opts.autumn,
      leafDensity,
      leafless,
      growth,
      formats,
      outDir,
      copyTextures,
      barkDir,
      remix,
    });
    return;
  }

  if (cmd === 'batch') {
    const speciesIds = opts.all
      ? SPECIES_LIST.map(s => s.id)
      : String(opts.species ?? 'white_oak').split(',').map(s => s.trim()).filter(Boolean);
    const lods = parseLods('--lods', opts.lods ?? 'lod0,lod1,lod2');
    const t0 = performance.now();
    for (const sp of speciesIds) {
      for (const [lodIndex, lod] of lods.entries()) {
        await generateOne({
          speciesId: sp,
          seed: opts.seed,
          lod,
          budget: opts.budget,
          autumn: opts.autumn,
          leafDensity,
          leafless,
          growth,
          formats,
          outDir,
          copyTextures,
          barkDir,
          // The Remix export does not depend on the LOD, so it is written once per species.
          remix: lodIndex === 0 ? remix : null,
        });
      }
    }
    console.log(`\nBatch complete (${speciesIds.length} species x ${lods.length} LODs) in ${((performance.now() - t0) / 1000).toFixed(2)}s -> ${outDir}`);
    return;
  }

  console.error(`Unknown command "${cmd}".`);
  printHelp();
  process.exitCode = 1;
}

main().catch(err => {
  console.error('TreeSong CLI error:', err.message);
  process.exitCode = 1;
});
