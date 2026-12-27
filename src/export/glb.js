/**
 * TreeSong GLB (glTF 2.0 Binary) Exporter
 * Exports 100% opaque PBR bark, exposed wood and double-sided foliage meshes with vertex colors,
 * smooth normals, embedded PBR textures (both browser & headless Node.js CLI),
 * and optional multi-LOD scene hierarchy.
 */
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { scaledLeafColors } from './leaf-albedo.js';
import { WOOD_GROUP } from '../core/exposed-wood.js';
import { hasTriangles, splitWoodGeometry } from './wood-parts.js';

const exporter = new GLTFExporter();
const PREVIEW_ONLY_ATTRIBUTES = ['leafLocalNormal', 'leafCanopyNormal', 'leafAO', 'leafTile'];

function pad4(n) {
  return (n + 3) & ~3;
}

/**
 * Cleanly inject raw JPEG/PNG PBR texture buffers into an existing glTF 2.0 binary (.glb)
 * for any material (BarkMaterial / ExposedWoodMaterial / FoliageMaterial) that does not already
 * have embedded textures.
 * Used by headless Node.js CLI (no DOM canvas) and as a guaranteed fallback.
 */
export function embedTexturesInGLB(glbArrayBuffer, textures) {
  if (!textures) return glbArrayBuffer;
  const srcBytes = new Uint8Array(glbArrayBuffer);
  const srcView = new DataView(glbArrayBuffer);
  if (srcView.getUint32(0, true) !== 0x46546c67) return glbArrayBuffer; // 'glTF'

  const jsonLen = srcView.getUint32(12, true);
  const jsonText = new TextDecoder().decode(srcBytes.subarray(20, 20 + jsonLen));
  const gltf = JSON.parse(jsonText);

  const binHeaderOff = 20 + jsonLen;
  let binPayload = new Uint8Array(0);
  if (binHeaderOff + 8 <= srcBytes.length && srcView.getUint32(binHeaderOff + 4, true) === 0x004e4942) {
    const binLen = srcView.getUint32(binHeaderOff, true);
    binPayload = srcBytes.subarray(binHeaderOff + 8, binHeaderOff + 8 + binLen);
  }

  const mats = gltf.materials ?? [];
  const barkMat = mats.find(m => m.name === 'BarkMaterial');
  const exposedMat = mats.find(m => m.name === 'ExposedWoodMaterial');
  const folMat = mats.find(m => m.name === 'FoliageMaterial');
  if (!barkMat && !exposedMat && !folMat) return glbArrayBuffer;

  const extraChunks = [];
  let binCursor = pad4(binPayload.length);
  const binPadStart = binCursor - binPayload.length;

  gltf.bufferViews = gltf.bufferViews ?? [];
  gltf.images = gltf.images ?? [];
  gltf.textures = gltf.textures ?? [];
  gltf.samplers = gltf.samplers ?? [];

  const ensureSampler = (repeat) => {
    const wrap = repeat ? 10497 : 33071; // REPEAT vs CLAMP_TO_EDGE
    const existing = gltf.samplers.findIndex(s => s.wrapS === wrap && s.wrapT === wrap && s.magFilter === 9729);
    if (existing >= 0) return existing;
    return gltf.samplers.push({
      magFilter: 9729, // LINEAR
      minFilter: 9987, // LINEAR_MIPMAP_LINEAR
      wrapS: wrap,
      wrapT: wrap,
    }) - 1;
  };

  const addTexture = (texSpec, repeat) => {
    if (!texSpec?.bytes || texSpec.bytes.length === 0) return null;
    const raw = texSpec.bytes instanceof Uint8Array ? texSpec.bytes : new Uint8Array(texSpec.bytes);
    const byteOffset = binCursor;
    const byteLength = raw.length;
    const padded = pad4(byteLength);
    extraChunks.push({ raw, pad: padded - byteLength });
    binCursor += padded;

    const bvIdx = gltf.bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength,
    }) - 1;
    const imgIdx = gltf.images.push({
      bufferView: bvIdx,
      mimeType: texSpec.mimeType ?? 'image/jpeg',
      ...(texSpec.name ? { name: texSpec.name } : {}),
    }) - 1;
    const samplerIdx = ensureSampler(repeat);
    const texIdx = gltf.textures.push({
      sampler: samplerIdx,
      source: imgIdx,
      ...(texSpec.name ? { name: texSpec.name } : {}),
    }) - 1;
    return texIdx;
  };

  const wireMaterial = (mat, slots, repeat, normalScale = 1.0) => {
    if (!mat || !slots) return;
    mat.pbrMetallicRoughness = mat.pbrMetallicRoughness ?? { metallicFactor: 0.0, roughnessFactor: 0.85 };
    if (slots.color && !mat.pbrMetallicRoughness.baseColorTexture) {
      const idx = addTexture(slots.color, repeat);
      if (idx !== null) mat.pbrMetallicRoughness.baseColorTexture = { index: idx };
    }
    if (slots.normal && !mat.normalTexture) {
      const idx = addTexture(slots.normal, repeat);
      if (idx !== null) mat.normalTexture = { index: idx, scale: normalScale };
    }
    if (slots.roughness && !mat.pbrMetallicRoughness.metallicRoughnessTexture) {
      const idx = addTexture(slots.roughness, repeat);
      if (idx !== null) {
        mat.pbrMetallicRoughness.metallicRoughnessTexture = { index: idx };
        mat.pbrMetallicRoughness.metallicFactor = 0.0;
        mat.pbrMetallicRoughness.roughnessFactor = 1.0;
      }
    }
  };

  wireMaterial(barkMat, textures.bark, true, 1.0);
  wireMaterial(exposedMat, textures.exposedWood, false, 1.0);
  wireMaterial(folMat, textures.foliage, false, 1.35);

  if (extraChunks.length === 0) return glbArrayBuffer;

  gltf.buffers = gltf.buffers ?? [{ byteLength: 0 }];
  gltf.buffers[0].byteLength = binCursor;

  const newJsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const newJsonPaddedLen = pad4(newJsonRaw.length);
  const newBinPaddedLen = pad4(binCursor);
  const totalLen = 12 + 8 + newJsonPaddedLen + 8 + newBinPaddedLen;

  const out = new ArrayBuffer(totalLen);
  const outBytes = new Uint8Array(out);
  const outView = new DataView(out);

  // Header
  outView.setUint32(0, 0x46546c67, true); // 'glTF'
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLen, true);

  // JSON chunk
  outView.setUint32(12, newJsonPaddedLen, true);
  outView.setUint32(16, 0x4e4f534a, true); // 'JSON'
  outBytes.set(newJsonRaw, 20);
  for (let i = newJsonRaw.length; i < newJsonPaddedLen; i++) outBytes[20 + i] = 0x20;

  // BIN chunk
  const binStart = 20 + newJsonPaddedLen;
  outView.setUint32(binStart, newBinPaddedLen, true);
  outView.setUint32(binStart + 4, 0x004e4942, true); // 'BIN\0'
  // The aligned BIN payload goes straight into the output, so the geometry is copied once.
  outBytes.set(binPayload, binStart + 8);
  let p = binStart + 8 + binPayload.length + binPadStart;
  for (const ch of extraChunks) {
    outBytes.set(ch.raw, p);
    p += ch.raw.length + ch.pad;
  }

  return out;
}

/** A preview texture as glTF stores it: the image as it is on disk, top row first. */
function exportTexture(texture) {
  if (!texture) return null;
  const copy = texture.clone();
  copy.flipY = false;
  return copy;
}

function exportMaterial(source, embedded) {
  const isFoliage = source.name === 'FoliageMaterial';
  // glTF cannot express a negative green scale, so a DirectX preview map gives way to the converted one.
  const replacesNormal = source.normalScale.y < 0 && embedded.barkNormal;
  return new THREE.MeshStandardMaterial({
    name: source.name,
    color: source.color,
    vertexColors: source.vertexColors,
    side: source.side,
    metalness: source.metalness,
    // The preview pushes roughness past 1, which glTF does not allow.
    roughness: Math.min(1, source.roughness),
    map: isFoliage && embedded.leafAlbedo ? null : exportTexture(source.map),
    normalMap: replacesNormal ? null : exportTexture(source.normalMap),
    normalScale: source.normalScale,
    roughnessMap: exportTexture(source.roughnessMap),
  });
}

/**
 * Texture coordinates with v down, as glTF defines them. Raw image files and green-up normal maps
 * are then correct as they are.
 */
function gltfUv(uv) {
  const out = new Float32Array(uv.count * 2);
  for (let i = 0; i < uv.count; i++) {
    out[i * 2] = uv.getX(i);
    out[i * 2 + 1] = 1 - uv.getY(i);
  }
  return new THREE.BufferAttribute(out, 2);
}

/** Copies one mesh for export with the given geometry and material. */
function exportMesh(source, material, leafScale, embedded, materials) {
  const geometry = new THREE.BufferGeometry();
  const scaleColors = leafScale && material.name === 'FoliageMaterial';
  geometry.setIndex(source.index);
  for (const [name, attr] of Object.entries(source.attributes)) {
    if (PREVIEW_ONLY_ATTRIBUTES.includes(name)) continue;
    let out = attr;
    if (name === 'uv') out = gltfUv(attr);
    else if (name === 'color' && scaleColors) out = new THREE.BufferAttribute(scaledLeafColors(attr.array, leafScale), 3);
    geometry.setAttribute(name, out);
  }
  if (!materials.has(material)) materials.set(material, exportMaterial(material, embedded));
  return new THREE.Mesh(geometry, materials.get(material));
}

/**
 * Copy the hierarchy for export, leaving the live tree untouched. Foliage gets scaled vertex colors
 * and drops its preview map, so the baked albedo is embedded in its place. Wood becomes one
 * compact mesh per material: `Wood...` for bark and `ExposedWood...` beside it.
 * Returns the nodes that replace `node`.
 */
function exportCopy(node, leafScale, embedded, materials) {
  // glTF does not allow empty meshes, and the foliage of a leafless tree is one.
  if (node.isMesh && !hasTriangles(node.geometry)) return [];
  const copies = [];
  if (node.isMesh && Array.isArray(node.material)) {
    const { bark, exposed } = splitWoodGeometry(node.geometry);
    const barkCopy = exportMesh(bark, node.material[WOOD_GROUP.bark], leafScale, embedded, materials);
    barkCopy.name = node.name;
    copies.push(barkCopy);
    if (exposed) {
      const exposedCopy = exportMesh(exposed, node.material[WOOD_GROUP.exposed], leafScale, embedded, materials);
      exposedCopy.name = `Exposed${node.name}`;
      copies.push(exposedCopy);
    }
  } else {
    const copy = node.isMesh
      ? exportMesh(node.geometry, node.material, leafScale, embedded, materials)
      : new THREE.Group();
    copy.name = node.name;
    copies.push(copy);
  }
  for (const copy of copies) {
    copy.visible = node.visible;
    copy.position.copy(node.position);
    copy.quaternion.copy(node.quaternion);
    copy.scale.copy(node.scale);
  }
  for (const child of node.children) {
    for (const copy of exportCopy(child, leafScale, embedded, materials)) copies[0].add(copy);
  }
  return copies;
}

/**
 * Export a TreeSongTree (or Group of LODs) to a binary GLB ArrayBuffer.
 * Works cleanly in both browser and Node.js CLI environments, embedding PBR textures
 * from Three.js materials (browser) or explicit `textures` byte buffers (CLI / fallback).
 */
export async function exportGLB(object3D, { binary = true, textures = null, leafScale = null } = {}) {
  const prevFileReader = globalThis.FileReader;
  if (typeof globalThis.FileReader === 'undefined') {
    globalThis.FileReader = class {
      readAsArrayBuffer(blob) {
        blob.arrayBuffer().then(res => {
          this.result = res;
          this.onloadend?.();
        });
      }
      readAsDataURL(blob) {
        blob.arrayBuffer().then(res => {
          const b64 = Buffer.from(res).toString('base64');
          this.result = `data:${blob.type || 'application/octet-stream'};base64,${b64}`;
          this.onloadend?.();
        });
      }
    };
  }
  const embedded = {
    leafAlbedo: Boolean(leafScale && textures?.foliage?.color),
    barkNormal: Boolean(textures?.bark?.normal),
  };
  const copies = exportCopy(object3D, leafScale, embedded, new Map());
  let copy = copies[0];
  if (copies.length > 1) {
    copy = new THREE.Group();
    copy.add(...copies);
  }
  try {
    let result = await exporter.parseAsync(copy, { binary });
    if (binary && textures) {
      result = embedTexturesInGLB(result, textures);
    }
    return result;
  } finally {
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
  }
}
