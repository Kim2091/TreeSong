/**
 * TreeSong GLB (glTF 2.0 Binary) Exporter
 * Exports 100% opaque PBR wood + double-sided foliage meshes with vertex colors,
 * smooth normals, embedded PBR textures (both browser & headless Node.js CLI),
 * and optional multi-LOD scene hierarchy.
 */
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { scaledLeafColors } from './leaf-albedo.js';

const exporter = new GLTFExporter();
const PREVIEW_ONLY_ATTRIBUTES = ['leafLocalNormal', 'leafCanopyNormal', 'leafAO', 'leafTile'];

function pad4(n) {
  return (n + 3) & ~3;
}

/**
 * Cleanly inject raw JPEG/PNG PBR texture buffers into an existing glTF 2.0 binary (.glb)
 * for any material (BarkMaterial / FoliageMaterial) that does not already have embedded textures.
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
  const folMat = mats.find(m => m.name === 'FoliageMaterial');
  if (!barkMat && !folMat) return glbArrayBuffer;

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
  wireMaterial(folMat, textures.foliage, false, 1.35);

  if (extraChunks.length === 0) return glbArrayBuffer;

  // Rebuild aligned BIN buffer
  const newBin = new Uint8Array(binCursor);
  newBin.set(binPayload, 0);
  let p = binPayload.length + binPadStart;
  for (const ch of extraChunks) {
    newBin.set(ch.raw, p);
    p += ch.raw.length + ch.pad;
  }

  gltf.buffers = gltf.buffers ?? [{ byteLength: 0 }];
  gltf.buffers[0].byteLength = newBin.length;

  const newJsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const newJsonPaddedLen = pad4(newJsonRaw.length);
  const newBinPaddedLen = pad4(newBin.length);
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
  outBytes.set(newBin, binStart + 8);

  return out;
}

/**
 * Copy the hierarchy for export, leaving the live tree untouched. Foliage gets scaled vertex colors
 * and drops its preview map, so the baked albedo is embedded in its place.
 */
function exportCopy(node, leafScale, hasBakedAlbedo, materials) {
  let copy;
  if (node.isMesh) {
    let { geometry, material } = node;
    const isFoliage = material.name === 'FoliageMaterial';
    const source = geometry;
    geometry = new THREE.BufferGeometry();
    geometry.setIndex(source.index);
    for (const [name, attr] of Object.entries(source.attributes)) {
      if (PREVIEW_ONLY_ATTRIBUTES.includes(name)) continue;
      geometry.setAttribute(name, isFoliage && leafScale && name === 'color'
        ? new THREE.BufferAttribute(scaledLeafColors(attr.array, leafScale), 3)
        : attr);
    }
    if (isFoliage) {
      if (!materials.has(material)) {
        materials.set(material, new THREE.MeshStandardMaterial({
          name: material.name,
          color: material.color,
          vertexColors: true,
          side: material.side,
          metalness: material.metalness,
          // The preview pushes roughness past 1, which glTF does not allow.
          roughness: Math.min(1, material.roughness),
          map: hasBakedAlbedo ? null : material.map,
          normalMap: material.normalMap,
          normalScale: material.normalScale,
          roughnessMap: material.roughnessMap,
        }));
      }
      material = materials.get(material);
    }
    copy = new THREE.Mesh(geometry, material);
  } else {
    copy = new THREE.Group();
  }
  copy.name = node.name;
  copy.visible = node.visible;
  copy.position.copy(node.position);
  copy.quaternion.copy(node.quaternion);
  copy.scale.copy(node.scale);
  for (const child of node.children) copy.add(exportCopy(child, leafScale, hasBakedAlbedo, materials));
  return copy;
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
  const hasBakedAlbedo = Boolean(leafScale && textures?.foliage?.color);
  const copy = exportCopy(object3D, leafScale, hasBakedAlbedo, new Map());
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
