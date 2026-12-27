/**
 * TreeSong Web App PBR Texture Manager
 * - Loads bundled PBR foliage, bark and exposed wood sets with anisotropy & sRGB color spaces
 * - Supports drag-and-drop / file-picker loading of PolyHaven, FreePBR, and custom PBR bark sets
 * - Automatically detects DirectX vs OpenGL normal maps and packed ARM (AO/Roughness/Metallic) maps
 */
import * as THREE from 'three';
import {
  BARK_CATALOG,
  getBundledBarkUrls,
  getBundledFoliageUrls,
  getExposedWoodUrls,
  classifyPbrFiles,
} from '../core/texture-catalog.js';
import { bakeLeafAlbedo } from '../export/leaf-albedo.js';
import { decodeImageUrl } from './remix-image-decode.js';

async function encodeJpeg({ width, height, data }) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
  if (!blob) throw new Error('Could not encode an export texture.');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Turns a DirectX normal map (green down) into the OpenGL one that GLB and USD expect. */
function toOpenGLNormal({ width, height, data }) {
  const out = new Uint8ClampedArray(data);
  for (let i = 1; i < out.length; i += 4) out[i] = 255 - out[i];
  return { width, height, data: out };
}

export class TextureManager {
  constructor(renderer) {
    this.loader = new THREE.TextureLoader();
    this.maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.cache = new Map();
    this.customBarks = new Map(); // id -> { id, label, urls, isDirectXNormal, hasArm, files }
  }

  _loadTex(url, { srgb = false, repeat = false, filename = null } = {}) {
    if (!url) return Promise.resolve(null);
    const key = `${url}|${srgb ? 'srgb' : 'lin'}|${repeat ? 'rep' : 'clamp'}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const promise = new Promise((resolve) => {
      this.loader.load(
        url,
        (tex) => {
          tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          tex.anisotropy = this.maxAnisotropy;
          const label = filename || url.split('/').pop() || 'texture';
          tex.name = label.replace(/\.[^.]+$/, '');
          tex.userData.mimeType = /\.png(\?|$)/i.test(label) ? 'image/png' : 'image/jpeg';
          if (repeat) {
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.RepeatWrapping;
          } else {
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
          }
          tex.needsUpdate = true;
          resolve(tex);
        },
        undefined,
        () => resolve(null),
      );
    });
    this.cache.set(key, promise);
    return promise;
  }

  listBarkOptions() {
    const builtIn = Object.values(BARK_CATALOG).map(b => ({ id: b.id, label: b.label, custom: false }));
    const custom = [...this.customBarks.values()].map(b => ({ id: b.id, label: `${b.label} (Custom)`, custom: true }));
    return [...builtIn, ...custom];
  }

  /**
   * Register a custom bark set from dropped/picked File objects (PolyHaven / FreePBR / standard).
   */
  registerCustomBark(fileList, customName = null) {
    const files = Array.from(fileList).filter(f => /\.(png|jpe?g|webp)$/i.test(f.name));
    if (!files.length) return null;

    const slots = classifyPbrFiles(files);
    if (!slots.color && !slots.normal && !slots.roughness && !slots.arm) return null;

    // Derive a clean human label from the first filename or folder path.
    const sampleName = customName || (slots.color ?? slots.normal ?? files[0]).name;
    const cleanLabel = sampleName
      .replace(/\.(png|jpe?g|webp)$/i, '')
      .replace(/(_diff|_diffuse|_albedo|_basecolor|_color|_nor_gl|_normal[-_]?ogl|_normalgl|_rough|_roughness|_arm|_disp|_1k|_2k|_4k)+$/ig, '')
      .replace(/[_-]+/g, ' ')
      .trim() || 'Custom Bark';

    const id = `custom_${cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`;
    const toUrl = f => (f ? URL.createObjectURL(f) : null);

    const entry = {
      id,
      label: cleanLabel.replace(/\b\w/g, c => c.toUpperCase()),
      isDirectXNormal: slots.isDirectXNormal,
      hasArm: Boolean(slots.arm && !slots.roughness),
      urls: {
        color: toUrl(slots.color),
        normal: toUrl(slots.normal),
        roughness: toUrl(slots.roughness ?? slots.arm),
        ao: toUrl(slots.ao ?? slots.arm),
      },
      filenames: {
        color: slots.color?.name ?? null,
        normal: slots.normal?.name ?? null,
        roughness: (slots.roughness ?? slots.arm)?.name ?? null,
      },
      files: {
        color: slots.color ?? null,
        normal: slots.normal ?? null,
        roughness: (slots.roughness ?? slots.arm) ?? null,
      },
    };
    this.customBarks.set(id, entry);
    return entry;
  }

  async applyBark(material, presetId) {
    const custom = this.customBarks.get(presetId);
    const urls = custom ? custom.urls : getBundledBarkUrls(presetId, './textures/bark');
    const [map, normalMap, roughnessMap] = await Promise.all([
      this._loadTex(urls.color, { srgb: true, repeat: true, filename: custom?.filenames.color }),
      this._loadTex(urls.normal, { srgb: false, repeat: true, filename: custom?.filenames.normal }),
      this._loadTex(urls.roughness, { srgb: false, repeat: true, filename: custom?.filenames.roughness }),
    ]);

    material.map = map;
    material.normalMap = normalMap;
    material.normalScale.set(1.0, custom?.isDirectXNormal ? -1.0 : 1.0);
    material.roughnessMap = roughnessMap;
    material.roughness = roughnessMap ? 1.0 : 0.88;
    material.needsUpdate = true;

    return custom ? custom.label : (BARK_CATALOG[presetId]?.label ?? presetId);
  }

  async applyFoliage(material, shape) {
    const urls = getBundledFoliageUrls(shape, './textures/foliage');
    const [map, normalMap, roughnessMap, sssMap] = await Promise.all([
      this._loadTex(urls.color, { srgb: true, repeat: false }),
      this._loadTex(urls.normal, { srgb: false, repeat: false }),
      this._loadTex(urls.roughness, { srgb: false, repeat: false }),
      this._loadTex(urls.subsurface, { srgb: false, repeat: false }),
    ]);

    material.map = map;
    material.userData.sssMap = sssMap;
    material.normalMap = normalMap;
    material.normalScale.set(1.35, 1.35);
    material.roughnessMap = roughnessMap;
    material.roughness = roughnessMap ? 1.2 : 0.58;
    material.needsUpdate = true;
  }

  async applyExposedWood(material) {
    const urls = getExposedWoodUrls('./textures/wood');
    const [map, normalMap, roughnessMap] = await Promise.all([
      this._loadTex(urls.color, { srgb: true, repeat: false }),
      this._loadTex(urls.normal, { srgb: false, repeat: false }),
      this._loadTex(urls.roughness, { srgb: false, repeat: false }),
    ]);

    material.map = map;
    material.normalMap = normalMap;
    material.roughnessMap = roughnessMap;
    material.roughness = roughnessMap ? 1.0 : 0.9;
    material.needsUpdate = true;
  }

  /**
   * Fetch the actual binary PBR texture maps (both bundled PolyHaven/foliage maps and
   * custom dropped barks) for portable ZIP/USD/GLB exports. The exposed wood atlas is included
   * only when `exposedWood` is set, because not every tree has exposed wood.
   */
  async collectExportTextures(params, leafScale, { exposedWood = false, leaves = true } = {}) {
    const custom = this.customBarks.get(params.bark.preset);
    const barkUrls = custom ? custom.urls : getBundledBarkUrls(params.bark.preset, './textures/bark');
    const leafUrls = getBundledFoliageUrls(params.foliage.shape, './textures/foliage');

    const readBytes = async (url, fileObj) => {
      if (fileObj) {
        return new Uint8Array(await fileObj.arrayBuffer());
      }
      if (!url) return null;
      const res = await fetch(url);
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    };

    const mimeFor = (name) => (/\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg');
    const zipEntries = [];
    const usedNames = new Set();
    const usdPaths = { bark: {}, exposedWood: {}, foliage: {} };
    const glbTextures = { bark: {}, exposedWood: {}, foliage: {} };

    const uniqueTexPath = (basename, fallbackPrefix) => {
      let clean = basename.replace(/[^a-zA-Z0-9._-]/g, '_');
      if (usedNames.has(clean.toLowerCase())) clean = `${fallbackPrefix}_${clean}`;
      usedNames.add(clean.toLowerCase());
      return `textures/${clean}`;
    };

    for (const slot of ['color', 'normal', 'roughness']) {
      const url = barkUrls[slot];
      const fileObj = custom?.files?.[slot] ?? null;
      let bytes = await readBytes(url, fileObj);
      if (!bytes || bytes.length === 0) continue;
      let basename = fileObj?.name || url.split('/').pop();
      if (slot === 'normal' && custom?.isDirectXNormal) {
        bytes = await encodeJpeg(toOpenGLNormal(await decodeImageUrl(url)));
        basename = `${basename.replace(/\.[^.]+$/, '')}_OpenGL.jpg`;
      }
      const rel = uniqueTexPath(basename, 'bark');
      zipEntries.push({ name: rel, data: bytes });
      usdPaths.bark[slot] = rel;
      glbTextures.bark[slot] = { bytes, mimeType: mimeFor(basename), name: basename.replace(/\.[^.]+$/, '') };
    }

    if (exposedWood) {
      for (const [slot, url] of Object.entries(getExposedWoodUrls('./textures/wood'))) {
        const bytes = await readBytes(url, null);
        if (!bytes || bytes.length === 0) throw new Error(`Could not load ${url}.`);
        const basename = url.split('/').pop();
        const rel = uniqueTexPath(basename, 'wood');
        zipEntries.push({ name: rel, data: bytes });
        usdPaths.exposedWood[slot] = rel;
        glbTextures.exposedWood[slot] = { bytes, mimeType: mimeFor(basename), name: basename.replace(/\.[^.]+$/, '') };
      }
    }

    for (const slot of leaves ? ['color', 'normal', 'roughness', 'subsurface'] : []) {
      const url = leafUrls[slot];
      if (!url) continue;
      let basename = url.split('/').pop();
      let bytes;
      if (slot === 'color') {
        bytes = await encodeJpeg(bakeLeafAlbedo(await decodeImageUrl(url), leafScale));
        basename = basename.replace('_Color.', '_Albedo.');
      } else {
        bytes = await readBytes(url, null);
      }
      if (!bytes || bytes.length === 0) continue;
      const rel = uniqueTexPath(basename, 'foliage');
      zipEntries.push({ name: rel, data: bytes });
      usdPaths.foliage[slot] = rel;
      if (slot !== 'subsurface') {
        glbTextures.foliage[slot] = { bytes, mimeType: mimeFor(basename), name: basename.replace(/\.[^.]+$/, '') };
      }
    }

    return { zipEntries, usdPaths, glbTextures };
  }
}
