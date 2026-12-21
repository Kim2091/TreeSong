/**
 * TreeSong RTX Remix exporter.
 * Writes a path-tracing-ready binary asset (.usdc) that uses AperturePBR_Opacity materials and the
 * DDS textures described in docs/remix-export-contract.md, plus an optional text mod.usda that
 * replaces one captured game mesh with the tree.
 */
import { SPECIES, BarkPreset } from '../core/species.js';
import { BARK_CATALOG, FOLIAGE_CATALOG } from '../core/texture-catalog.js';
import { LOD_PRESETS } from '../core/tree.js';
import { foliageNormalsForPathTracing } from './usd.js';
import { writeUsdc } from './usdc.js';
import { leafTransmissionColor } from './remix-textures.js';

// Trees whose id is not a species (custom parameter sets) take this species' leaf color.
const DEFAULT_LEAF_SPECIES = 'white_oak';
import { hasExposedWood, splitWoodGeometry } from './wood-parts.js';

/** Units offered for the Remix export, as meters per unit. */
export const REMIX_UNITS = Object.freeze({ m: 1, cm: 0.01, in: 0.0254 });
/** Remix quality names mapped to LOD preset keys. */
export const REMIX_QUALITY = Object.freeze({ ultra: 'ultra', high: 'high', hero: 'remix', lite: 'remixLite' });

/** Tile inset of the leaf atlas, relative to one tile. */
const ATLAS_PAD = 8 / 1024;
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;

/** lss::Mdl::WrapMode values. */
const WRAP_CLAMP = 0;
const WRAP_REPEAT = 1;


const fmtNum = (n) => Number(n.toPrecision(7)).toString();

/**
 * Map a leaf UV (u, v in [0, 1], v up) into atlas tile `tile` and write its USD st at `out[offset]`.
 */
function writeLeafAtlasSt(out, offset, u, v, tile) {
  const t = Math.min(ATLAS_COLS * ATLAS_ROWS - 1, Math.max(0, Math.round(tile)));
  const col = t % ATLAS_COLS;
  const row = Math.floor(t / ATLAS_COLS);
  const uc = Math.min(1, Math.max(0, u));
  const vc = Math.min(1, Math.max(0, v));
  const uT = ATLAS_PAD + uc * (1 - 2 * ATLAS_PAD);
  const vT = ATLAS_PAD + vc * (1 - 2 * ATLAS_PAD);
  out[offset] = (col + uT) / ATLAS_COLS;
  out[offset + 1] = 1 - (row + 1 - vT) / ATLAS_ROWS;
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
    exposedWood: {
      albedo: 'exposed_wood_albedo.dds',
      normal: 'exposed_wood_normal.dds',
      roughness: 'exposed_wood_roughness.dds',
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

/** The DDS file names that an export needs from a texture set. */
export function remixTextureFiles(set, { exposedWood = true } = {}) {
  const materials = exposedWood ? [set.bark, set.exposedWood, set.leaf] : [set.bark, set.leaf];
  return materials.flatMap(files => Object.values(files ?? {})).filter(Boolean);
}

/** Triangle corner indices as int32. A 32-bit index buffer is shared, not copied. */
function triangleIndices(geometry) {
  const { index } = geometry;
  const count = index ? index.count : geometry.attributes.position.count;
  if (count % 3) throw new Error('The Remix export needs triangle meshes.');
  if (!index) {
    const out = new Int32Array(count);
    for (let i = 0; i < count; i++) out[i] = i;
    return out;
  }
  const { array } = index;
  if (array instanceof Uint32Array) return new Int32Array(array.buffer, array.byteOffset, count);
  return new Int32Array(array.subarray(0, count));
}

/** Positions in the export frame, and their bounds. Z-up rotates +90 degrees about X. */
function framedPoints(position, { zUp, scale }) {
  const { count } = position;
  const points = new Float32Array(count * 3);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const y0 = position.getY(i);
    const z0 = position.getZ(i);
    const x = position.getX(i) * scale;
    const y = (zUp ? -z0 : y0) * scale;
    const z = (zUp ? y0 : z0) * scale;
    points[i * 3] = x;
    points[i * 3 + 1] = y;
    points[i * 3 + 2] = z;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const extent = count ? Float32Array.of(minX, minY, minZ, maxX, maxY, maxZ) : new Float32Array(6);
  return { points, extent };
}

/** Unit normals in the export frame. */
function framedNormals(normal, count, { zUp }) {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = normal.getX(i);
    const y0 = normal.getY(i);
    const z0 = normal.getZ(i);
    const y = zUp ? -z0 : y0;
    const z = zUp ? y0 : z0;
    const len = Math.hypot(x, y, z) || 1;
    out[i * 3] = x / len;
    out[i * 3 + 1] = y / len;
    out[i * 3 + 2] = z / len;
  }
  return out;
}

function woodSt(geometry) {
  const { position, uv } = geometry.attributes;
  const st = new Float32Array(position.count * 2);
  if (uv) {
    for (let i = 0; i < position.count; i++) {
      st[i * 2] = uv.getX(i);
      st[i * 2 + 1] = uv.getY(i);
    }
  }
  return st;
}

function foliageSt(geometry) {
  const { position, uv, leafTile } = geometry.attributes;
  const st = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    writeLeafAtlasSt(st, i * 2, uv ? uv.getX(i) : 0.5, uv ? uv.getY(i) : 0.5, leafTile ? leafTile.getX(i) : 0);
  }
  return st;
}

function meshPrim({ name, geometry, materialPath, doubleSided, frame, normals, st }) {
  const indices = triangleIndices(geometry);
  const { points, extent } = framedPoints(geometry.attributes.position, frame);
  return {
    name,
    typeName: 'Mesh',
    apiSchemas: ['MaterialBindingAPI'],
    properties: [
      { name: 'doubleSided', typeName: 'bool', uniform: true, value: doubleSided },
      { name: 'extent', typeName: 'float3[]', value: extent },
      { name: 'material:binding', target: materialPath },
      { name: 'orientation', typeName: 'token', uniform: true, value: 'rightHanded' },
      { name: 'subdivisionScheme', typeName: 'token', uniform: true, value: 'none' },
      { name: 'faceVertexCounts', typeName: 'int[]', value: new Int32Array(indices.length / 3).fill(3) },
      { name: 'faceVertexIndices', typeName: 'int[]', value: indices },
      { name: 'points', typeName: 'point3f[]', value: points },
      { name: 'normals', typeName: 'normal3f[]', value: framedNormals(normals, points.length / 3, frame), interpolation: 'vertex' },
      { name: 'primvars:st', typeName: 'texCoord2f[]', value: st, interpolation: 'vertex' },
    ],
  };
}

function materialPrim({ name, textures, wrap, thinOpaque = false, transmission = null }) {
  const input = (inputName, typeName, value) => ({ name: `inputs:${inputName}`, typeName, value });
  const tex = (inputName, file) => (file
    ? [{ ...input(inputName, 'asset', `./textures/${file}`), colorSpace: 'auto' }]
    : []);
  const shader = {
    name: 'Shader',
    typeName: 'Shader',
    properties: [
      { name: 'info:implementationSource', typeName: 'token', uniform: true, value: 'sourceAsset' },
      { name: 'info:mdl:sourceAsset', typeName: 'asset', uniform: true, value: 'AperturePBR_Opacity.mdl' },
      { name: 'info:mdl:sourceAsset:subIdentifier', typeName: 'token', uniform: true, value: 'AperturePBR_Opacity' },
      ...tex('diffuse_texture', textures.albedo),
      ...tex('normalmap_texture', textures.normal),
      ...tex('reflectionroughness_texture', textures.roughness),
      ...(thinOpaque ? [
        ...tex('subsurface_transmittance_texture', textures.transmittance),
        // The runtime weighs light from behind a thin-opaque surface by the single scattering albedo:
        // per texel from the transmittance atlas, or the leaf's own transmission color without texture maps.
        ...tex('subsurface_single_scattering_texture', textures.transmittance),
        // A measurement distance above zero makes the material thin-opaque (transmissive).
        input('subsurface_measurement_distance', 'float', 0.01),
        input('subsurface_single_scattering_albedo', 'color3f', transmission),
        input('subsurface_transmittance_color', 'color3f', transmission),
      ] : []),
      input('metallic_constant', 'float', 0),
      input('opacity_constant', 'float', 1),
      input('use_legacy_alpha_state', 'bool', false),
      input('blend_enabled', 'bool', false),
      input('wrap_mode_u', 'int', wrap),
      input('wrap_mode_v', 'int', wrap),
      { name: 'outputs:out', typeName: 'token' },
    ],
  };
  return {
    name,
    typeName: 'Material',
    properties: [
      { name: 'outputs:mdl:surface', typeName: 'token', connect: `/TreeSongTree/Looks/${name}/Shader.outputs:out` },
    ],
    children: [shader],
  };
}

/**
 * Describe a tree as a Remix-ready layer, which `writeUsdc` serializes.
 * `geometries` is `{ wood, foliage }`; options: `upAxis` ('Y' | 'Z'), `metersPerUnit`, `textures`
 * (a `remixTextureSet` result; built from `tree.params` when omitted).
 */
export function buildRemixAsset(tree, geometries, opts = {}) {
  const upAxis = opts.upAxis === 'Z' ? 'Z' : 'Y';
  const metersPerUnit = Number(opts.metersPerUnit) > 0 ? Number(opts.metersPerUnit) : 1;
  const textures = opts.textures ?? remixTextureSet(tree.params);
  const frame = { zUp: upAxis === 'Z', scale: 1 / metersPerUnit };
  const { wood, foliage } = geometries;
  const { name, seed } = tree.params;
  const { bark, exposed } = splitWoodGeometry(wood);

  return {
    defaultPrim: 'TreeSongTree',
    doc: `TreeSong tree for RTX Remix (${name}, seed ${seed})`,
    metersPerUnit,
    upAxis,
    prims: [{
      name: 'TreeSongTree',
      typeName: 'Xform',
      kind: 'component',
      children: [
        meshPrim({
          name: 'Wood',
          geometry: bark,
          materialPath: '/TreeSongTree/Looks/Bark',
          doubleSided: false,
          frame,
          normals: bark.attributes.normal,
          st: woodSt(bark),
        }),
        ...(exposed ? [meshPrim({
          name: 'ExposedWood',
          geometry: exposed,
          materialPath: '/TreeSongTree/Looks/ExposedWood',
          doubleSided: false,
          frame,
          normals: exposed.attributes.normal,
          st: woodSt(exposed),
        })] : []),
        meshPrim({
          name: 'Foliage',
          geometry: foliage,
          materialPath: '/TreeSongTree/Looks/Leaves',
          doubleSided: true,
          frame,
          normals: foliageNormalsForPathTracing(foliage) ?? foliage.attributes.normal,
          st: foliageSt(foliage),
        }),
        {
          name: 'Looks',
          typeName: 'Scope',
          children: [
            materialPrim({ name: 'Bark', textures: textures.bark, wrap: WRAP_REPEAT }),
            ...(exposed ? [materialPrim({ name: 'ExposedWood', textures: textures.exposedWood, wrap: WRAP_CLAMP })] : []),
            materialPrim({
              name: 'Leaves', textures: textures.leaf, wrap: WRAP_CLAMP, thinOpaque: true,
              transmission: leafTransmissionColor(SPECIES[tree.params.id] ? tree.params.id : DEFAULT_LEAF_SPECIES),
            }),
          ],
        },
      ],
    }],
  };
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

function remixPreset(quality) {
  const key = Object.hasOwn(REMIX_QUALITY, quality) ? REMIX_QUALITY[quality] : quality;
  if (!Object.hasOwn(LOD_PRESETS, key)) throw new Error(`Unknown Remix quality "${quality}".`);
  return LOD_PRESETS[key];
}

/**
 * Build and describe the asset. The geometry built here is unreachable once this returns,
 * which keeps memory down while the file is written.
 */
function buildAssetLayer(tree, { preset, geometries, ...options }) {
  const built = geometries ? null : tree.buildGeometries(preset);
  const source = geometries ?? built;
  try {
    return {
      layer: buildRemixAsset(tree, source, options),
      stats: built?.stats ?? null,
      exposedWood: hasExposedWood(source.wood),
    };
  } finally {
    built?.wood.dispose();
    built?.foliage.dispose();
  }
}

/** Build and serialize the asset, so that only its bytes are held while the textures are built. */
function buildAssetFile(tree, options) {
  const { layer, stats, exposedWood } = buildAssetLayer(tree, options);
  return { bytes: writeUsdc(layer), stats, exposedWood };
}

/**
 * Build the zip entries of a Remix mod for `tree`.
 * Options:
 *  - `textures`: a texture provider whose `get(fileName)` resolves to DDS bytes (see
 *    `createRemixTextureProvider` in remix-textures.js); required.
 *  - `onTextureProgress({ file, index, total, cached })`: called before each texture is fetched.
 *  - `quality` (a REMIX_QUALITY or LOD_PRESETS key, default 'hero'), or `preset` (an LOD_PRESETS
 *    entry), or prebuilt `geometries`.
 *  - `upAxis` ('Y' | 'Z'), `metersPerUnit` (1, 0.01, 0.0254, ...), `assetName`, `anchorHash`.
 * Returns `{ entries, warnings, assetPath, modIncluded, stats }`.
 */
export async function buildRemixMod(tree, opts = {}) {
  const provider = opts.textures;
  if (typeof provider?.get !== 'function') throw new Error('buildRemixMod needs a texture provider.');
  const preset = opts.geometries ? null : (opts.preset ?? remixPreset(opts.quality ?? 'hero'));
  const warnings = [];
  const textures = remixTextureSet(tree.params);
  warnings.push(...textures.warnings);

  const upAxis = opts.upAxis === 'Z' ? 'Z' : 'Y';
  const metersPerUnit = Number(opts.metersPerUnit) > 0 ? Number(opts.metersPerUnit) : 1;
  const assetName = String(opts.assetName ?? `${tree.params.id}_s${tree.params.seed}`).replace(/[^A-Za-z0-9_.-]+/g, '_');
  const assetPath = `assets/${assetName}.usdc`;

  // The geometry decides whether the exposed wood textures are needed, so the asset comes first.
  const { bytes: assetBytes, stats, exposedWood } = buildAssetFile(tree, {
    preset, geometries: opts.geometries, upAxis, metersPerUnit, textures,
  });

  const files = remixTextureFiles(textures, { exposedWood });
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

  const entries = [{ name: assetPath, data: assetBytes }];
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

  return { entries, warnings, assetPath, modIncluded, stats };
}
