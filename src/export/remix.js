/**
 * TreeSong RTX Remix exporter.
 * Writes a path-tracing-ready asset (.usda) that uses AperturePBR_Opacity materials and the
 * DDS textures described in docs/remix-export-contract.md, plus an optional mod.usda that
 * replaces one captured game mesh with the tree.
 */
import { SPECIES, BarkPreset } from '../core/species.js';
import { BARK_CATALOG, FOLIAGE_CATALOG } from '../core/texture-catalog.js';
import { LOD_PRESETS } from '../core/tree.js';
import { foliageNormalsForPathTracing } from './usd.js';

/** Units offered for the Remix export, as meters per unit. */
export const REMIX_UNITS = Object.freeze({ m: 1, cm: 0.01, in: 0.0254 });
/** Remix quality names mapped to LOD preset keys. */
export const REMIX_QUALITY = Object.freeze({ hero: 'remix', lite: 'remixLite' });

/** Tile inset of the leaf atlas, relative to one tile. */
const ATLAS_PAD = 8 / 1024;
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;

/** lss::Mdl::WrapMode values. */
const WRAP_CLAMP = 0;
const WRAP_REPEAT = 1;


const fmtNum = (n) => Number(n.toPrecision(7)).toString();
const fmtTuple = (...vals) => `(${vals.map(fmtNum).join(', ')})`;

/**
 * Map a leaf UV (u, v in [0, 1], v up) into atlas tile `tile` as USD st.
 */
export function leafAtlasSt(u, v, tile) {
  const t = Math.min(ATLAS_COLS * ATLAS_ROWS - 1, Math.max(0, Math.round(tile)));
  const col = t % ATLAS_COLS;
  const row = Math.floor(t / ATLAS_COLS);
  const uc = Math.min(1, Math.max(0, u));
  const vc = Math.min(1, Math.max(0, v));
  const uT = ATLAS_PAD + uc * (1 - 2 * ATLAS_PAD);
  const vT = ATLAS_PAD + vc * (1 - 2 * ATLAS_PAD);
  return [(col + uT) / ATLAS_COLS, 1 - (row + 1 - vT) / ATLAS_ROWS];
}

/** Bounds of atlas tile `tile` in USD st, without the inset. */
export function leafAtlasTileBounds(tile) {
  const col = tile % ATLAS_COLS;
  const row = Math.floor(tile / ATLAS_COLS);
  return {
    uMin: col / ATLAS_COLS,
    uMax: (col + 1) / ATLAS_COLS,
    vMin: 1 - (row + 1) / ATLAS_ROWS,
    vMax: 1 - row / ATLAS_ROWS,
  };
}

/**
 * Normalize a Remix mesh hash ("mesh_0123...", "0x0123...", or 16 hex digits) to 16 uppercase
 * hex digits. Returns null when the text is not a valid non-zero 64-bit hash.
 */
export function normalizeAnchorHash(text) {
  if (typeof text !== 'string') return null;
  const clean = text.trim().replace(/^mesh_/i, '').replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{16}$/.test(clean) || /^0+$/.test(clean)) return null;
  return clean.toUpperCase();
}

/**
 * DDS file names for a tree, per the export contract. Custom bark sets have no DDS, so they
 * fall back to the species' bundled bark and add a warning.
 */
export function remixTextureSet(params) {
  const warnings = [];
  const speciesId = params.id;
  const leafKey = FOLIAGE_CATALOG[params.foliage.shape] ?? 'oak';

  let barkPreset = params.bark?.preset;
  if (!BARK_CATALOG[barkPreset]) {
    const fallback = SPECIES[speciesId]?.bark?.preset ?? BarkPreset.Furrowed;
    warnings.push(`Custom bark "${barkPreset}" has no Remix textures; the export uses the bundled "${BARK_CATALOG[fallback]?.label ?? fallback}" bark instead.`);
    barkPreset = fallback;
  }

  return {
    bark: {
      albedo: `bark_${barkPreset}_albedo.dds`,
      normal: `bark_${barkPreset}_normal.dds`,
      roughness: `bark_${barkPreset}_roughness.dds`,
    },
    leaf: {
      albedo: `leaf_${speciesId}_albedo.dds`,
      transmittance: `leaf_${speciesId}_transmittance.dds`,
      normal: `leaf_${leafKey}_normal.dds`,
      roughness: `leaf_${leafKey}_roughness.dds`,
    },
    warnings,
  };
}

/** All DDS file names in a texture set. */
export function remixTextureFiles(set) {
  return [...Object.values(set.bark), ...Object.values(set.leaf)].filter(Boolean);
}

/** Converts Y-up meter positions and directions into the export frame. */
function makeFrame(upAxis, metersPerUnit) {
  const scale = 1 / metersPerUnit;
  if (upAxis === 'Z') {
    // Rotation of +90 degrees about X: +Y becomes +Z.
    return {
      point: (x, y, z) => [x * scale, -z * scale, y * scale],
      dir: (x, y, z) => [x, -z, y],
    };
  }
  return {
    point: (x, y, z) => [x * scale, y * scale, z * scale],
    dir: (x, y, z) => [x, y, z],
  };
}

function pushArray(parts, decl, count, itemFn, interpolation = null) {
  parts.push(`        ${decl} = [`);
  for (let start = 0; start < count; start += 1024) {
    const end = Math.min(count, start + 1024);
    const chunk = new Array(end - start);
    for (let i = start; i < end; i++) chunk[i - start] = itemFn(i);
    parts.push((start ? ',\n            ' : '') + chunk.join(', '));
  }
  parts.push(']' + (interpolation ? ` (\n            interpolation = "${interpolation}"\n        )` : '') + '\n');
}

function writeMesh(parts, { name, geometry, materialPath, doubleSided, frame, normals, stFn }) {
  const pos = geometry.attributes.position;
  const idx = geometry.index;
  const corners = idx ? idx.count : pos.count;
  const vertCount = pos.count;

  const points = new Float64Array(vertCount * 3);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertCount; i++) {
    const p = frame.point(pos.getX(i), pos.getY(i), pos.getZ(i));
    for (let k = 0; k < 3; k++) {
      points[i * 3 + k] = p[k];
      if (p[k] < min[k]) min[k] = p[k];
      if (p[k] > max[k]) max[k] = p[k];
    }
  }
  if (!vertCount) {
    min.fill(0);
    max.fill(0);
  }

  parts.push(
    `    def Mesh "${name}" (\n` +
    `        prepend apiSchemas = ["MaterialBindingAPI"]\n` +
    `    )\n` +
    `    {\n` +
    `        uniform bool doubleSided = ${doubleSided ? 'true' : 'false'}\n` +
    `        float3[] extent = [${fmtTuple(...min)}, ${fmtTuple(...max)}]\n` +
    `        rel material:binding = <${materialPath}>\n` +
    `        uniform token orientation = "rightHanded"\n` +
    `        uniform token subdivisionScheme = "none"\n`,
  );
  pushArray(parts, 'int[] faceVertexCounts', corners / 3, () => '3');
  pushArray(parts, 'int[] faceVertexIndices', corners, i => (idx ? idx.getX(i) : i));
  pushArray(parts, 'point3f[] points', vertCount, i => fmtTuple(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]));
  pushArray(parts, 'normal3f[] normals', vertCount, (i) => {
    const d = frame.dir(normals.getX(i), normals.getY(i), normals.getZ(i));
    const len = Math.hypot(d[0], d[1], d[2]) || 1;
    return fmtTuple(d[0] / len, d[1] / len, d[2] / len);
  }, 'vertex');
  pushArray(parts, 'texCoord2f[] primvars:st', vertCount, i => fmtTuple(...stFn(i)), 'vertex');
  parts.push(`    }\n\n`);
}

function writeMaterial(parts, { name, path, textures, leaf }) {
  const tex = (input, file) => (file
    ? [`                asset inputs:${input} = @./textures/${file}@ (`, `                    colorSpace = "auto"`, `                )`]
    : []);
  const wrap = leaf ? WRAP_CLAMP : WRAP_REPEAT;
  const lines = [
    `        def Material "${name}"`,
    `        {`,
    `            token outputs:mdl:surface.connect = <${path}/Shader.outputs:out>`,
    ``,
    `            def Shader "Shader"`,
    `            {`,
    `                uniform token info:implementationSource = "sourceAsset"`,
    `                uniform asset info:mdl:sourceAsset = @AperturePBR_Opacity.mdl@`,
    `                uniform token info:mdl:sourceAsset:subIdentifier = "AperturePBR_Opacity"`,
    ...tex('diffuse_texture', textures.albedo),
    ...tex('normalmap_texture', textures.normal),
    ...tex('reflectionroughness_texture', textures.roughness),
  ];
  if (leaf) {
    // A measurement distance above zero makes the material thin-opaque (transmissive).
    lines.push(
      ...tex('subsurface_transmittance_texture', textures.transmittance),
      `                float inputs:subsurface_measurement_distance = 0.01`,
      `                color3f inputs:subsurface_single_scattering_albedo = (0.7, 0.8, 0.45)`,
    );
  }
  lines.push(
    `                float inputs:metallic_constant = 0`,
    `                float inputs:opacity_constant = 1`,
    `                bool inputs:use_legacy_alpha_state = 0`,
    `                bool inputs:blend_enabled = 0`,
    `                int inputs:wrap_mode_u = ${wrap}`,
    `                int inputs:wrap_mode_v = ${wrap}`,
    `                token outputs:out`,
    `            }`,
    `        }`,
    ``,
  );
  parts.push(lines.join('\n') + '\n');
}

/**
 * Serialize a tree as a Remix-ready asset (.usda text).
 * `geometries` is `{ wood, foliage }`; options: `upAxis` ('Y' | 'Z'), `metersPerUnit`, `textures`
 * (a `remixTextureSet` result; built from `tree.params` when omitted).
 */
export function buildRemixAssetUsda(tree, geometries, opts = {}) {
  const upAxis = opts.upAxis === 'Z' ? 'Z' : 'Y';
  const metersPerUnit = Number(opts.metersPerUnit) > 0 ? Number(opts.metersPerUnit) : 1;
  const textures = opts.textures ?? remixTextureSet(tree.params);
  const frame = makeFrame(upAxis, metersPerUnit);
  const { wood, foliage } = geometries;
  const params = tree.params;

  const parts = [
    `#usda 1.0\n` +
    `(\n` +
    `    defaultPrim = "TreeSongTree"\n` +
    `    doc = "TreeSong tree for RTX Remix (${params.name}, seed ${params.seed})"\n` +
    `    metersPerUnit = ${fmtNum(metersPerUnit)}\n` +
    `    upAxis = "${upAxis}"\n` +
    `)\n\n` +
    `def Xform "TreeSongTree" (\n` +
    `    kind = "component"\n` +
    `)\n` +
    `{\n`,
  ];

  const woodUv = wood.attributes.uv;
  writeMesh(parts, {
    name: 'Wood',
    geometry: wood,
    materialPath: '/TreeSongTree/Looks/Bark',
    doubleSided: false,
    frame,
    normals: wood.attributes.normal,
    stFn: woodUv ? i => [woodUv.getX(i), woodUv.getY(i)] : () => [0, 0],
  });

  const leafUv = foliage.attributes.uv;
  const leafTile = foliage.attributes.leafTile;
  writeMesh(parts, {
    name: 'Foliage',
    geometry: foliage,
    materialPath: '/TreeSongTree/Looks/Leaves',
    doubleSided: true,
    frame,
    normals: foliageNormalsForPathTracing(foliage) ?? foliage.attributes.normal,
    stFn: i => leafAtlasSt(
      leafUv ? leafUv.getX(i) : 0.5,
      leafUv ? leafUv.getY(i) : 0.5,
      leafTile ? leafTile.getX(i) : 0,
    ),
  });

  parts.push(`    def Scope "Looks"\n    {\n`);
  writeMaterial(parts, { name: 'Bark', path: '/TreeSongTree/Looks/Bark', textures: textures.bark, leaf: false });
  writeMaterial(parts, { name: 'Leaves', path: '/TreeSongTree/Looks/Leaves', textures: textures.leaf, leaf: true });
  parts.push(`    }\n}\n`);
  return parts.join('');
}

/** Top-level mod.usda that replaces captured mesh `hash` with the asset. */
export function buildRemixModUsda(hash, assetPath, { upAxis = 'Y', metersPerUnit = 1 } = {}) {
  return (
    `#usda 1.0\n` +
    `(\n` +
    `    defaultPrim = "RootNode"\n` +
    `    metersPerUnit = ${fmtNum(metersPerUnit)}\n` +
    `    upAxis = "${upAxis === 'Z' ? 'Z' : 'Y'}"\n` +
    `)\n\n` +
    `def "RootNode"\n` +
    `{\n` +
    `    def "meshes"\n` +
    `    {\n` +
    `        def "mesh_${hash}"\n` +
    `        {\n` +
    `            def Xform "TreeSongTree" (\n` +
    `                prepend references = @./${assetPath}@\n` +
    `            )\n` +
    `            {\n` +
    `            }\n` +
    `        }\n` +
    `    }\n` +
    `}\n`
  );
}

function isDds(bytes) {
  return bytes && bytes.length >= 4 && bytes[0] === 0x44 && bytes[1] === 0x44 && bytes[2] === 0x53 && bytes[3] === 0x20;
}

/**
 * Build the zip entries of a Remix mod for `tree`.
 * Options:
 *  - `textures`: a texture provider whose `get(fileName)` resolves to DDS bytes (see
 *    `createRemixTextureProvider` in remix-textures.js); required.
 *  - `onTextureProgress({ file, index, total, cached })`: called before each texture is fetched.
 *  - `quality` ('hero' | 'lite') or `preset` (an LOD_PRESETS entry), or prebuilt `geometries`.
 *  - `upAxis` ('Y' | 'Z'), `metersPerUnit` (1, 0.01, 0.0254, ...), `assetName`, `anchorHash`.
 * Returns `{ entries, warnings, assetPath, modIncluded, stats }`.
 */
export async function buildRemixMod(tree, opts = {}) {
  const provider = opts.textures;
  if (typeof provider?.get !== 'function') throw new Error('buildRemixMod needs a texture provider.');
  const warnings = [];
  const textures = remixTextureSet(tree.params);
  warnings.push(...textures.warnings);

  const files = remixTextureFiles(textures);
  const loaded = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    opts.onTextureProgress?.({ file, index: i, total: files.length, cached: provider.has?.(file) ?? false });
    let bytes;
    try {
      const data = await provider.get(file);
      bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    } catch (err) {
      throw new Error(`Could not build the Remix texture ${file}: ${err?.message ?? err}`);
    }
    if (!isDds(bytes)) throw new Error(`The Remix texture ${file} is not a DDS file.`);
    loaded.push(bytes);
  }

  const presetKey = REMIX_QUALITY[opts.quality] ?? (LOD_PRESETS[opts.quality] ? opts.quality : 'remix');
  const ownGeometries = !opts.geometries;
  const built = ownGeometries ? tree.buildGeometries(opts.preset ?? LOD_PRESETS[presetKey]) : null;
  const geometries = opts.geometries ?? { wood: built.wood, foliage: built.foliage };

  const upAxis = opts.upAxis === 'Z' ? 'Z' : 'Y';
  const metersPerUnit = Number(opts.metersPerUnit) > 0 ? Number(opts.metersPerUnit) : 1;
  const assetName = String(opts.assetName ?? `${tree.params.id}_s${tree.params.seed}`).replace(/[^A-Za-z0-9_.-]+/g, '_');
  const assetPath = `assets/${assetName}.usda`;

  let usda;
  try {
    usda = buildRemixAssetUsda(tree, geometries, { upAxis, metersPerUnit, textures });
  } finally {
    if (ownGeometries) {
      geometries.wood.dispose();
      geometries.foliage.dispose();
    }
  }

  const entries = [{ name: assetPath, data: usda }];
  files.forEach((file, i) => entries.push({ name: `assets/textures/${file}`, data: loaded[i] }));

  let modIncluded = false;
  const rawHash = typeof opts.anchorHash === 'string' ? opts.anchorHash.trim() : '';
  if (rawHash) {
    const hash = normalizeAnchorHash(rawHash);
    if (hash) {
      entries.unshift({ name: 'mod.usda', data: buildRemixModUsda(hash, assetPath, { upAxis, metersPerUnit }) });
      modIncluded = true;
    } else {
      warnings.push(`Anchor mesh hash "${rawHash}" is not 16 hex digits; the export contains only the asset.`);
    }
  }

  return { entries, warnings, assetPath, modIncluded, stats: built?.stats ?? null };
}
