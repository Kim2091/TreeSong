/**
 * TreeSong PBR Texture Catalog & PolyHaven / FreePBR Auto-Detector
 * Ships scanned, photo-derived and composited maps (sources are listed in ASSETS.md)
 * and automatically recognizes PolyHaven, FreePBR, and standard PBR naming conventions.
 */
import { BarkPreset, LeafShape } from './species.js';

function polyHavenEntry(id, label) {
  return {
    id,
    label: `${label} (PolyHaven)`,
    folder: id,
    color: `${id}_diff_1k.jpg`,
    normal: `${id}_nor_gl_1k.jpg`,
    roughness: `${id}_rough_1k.jpg`,
    height: `${id}_disp_1k.png`,
  };
}

export const BARK_CATALOG = {
  // Real 4K PolyHaven photogrammetry scans (imported cleanly to 1K PBR)
  [BarkPreset.JolchamOak]: polyHavenEntry(BarkPreset.JolchamOak, 'Jolcham Oak Bark'),
  [BarkPreset.TridentMaple]: polyHavenEntry(BarkPreset.TridentMaple, 'Trident Maple Bark'),
  [BarkPreset.Sakura]: polyHavenEntry(BarkPreset.Sakura, 'Sakura Cherry Bark'),
  [BarkPreset.JapaneseSycamore]: polyHavenEntry(BarkPreset.JapaneseSycamore, 'Japanese Sycamore'),
  [BarkPreset.Platanus]: polyHavenEntry(BarkPreset.Platanus, 'Platanus Plane Bark'),
  [BarkPreset.Willow02]: polyHavenEntry(BarkPreset.Willow02, 'Willow Ridged Bark 02'),
  [BarkPreset.Willow]: polyHavenEntry(BarkPreset.Willow, 'Dark Willow Bark'),
  [BarkPreset.Zelkova]: polyHavenEntry(BarkPreset.Zelkova, 'Zelkova / Elm Bark'),
  [BarkPreset.BarkBrown01]: polyHavenEntry(BarkPreset.BarkBrown01, 'Furrowed Hardwood 01'),
  [BarkPreset.BarkBrown02]: polyHavenEntry(BarkPreset.BarkBrown02, 'Mossy Furrowed Bark 02'),
  [BarkPreset.TreeBark03]: polyHavenEntry(BarkPreset.TreeBark03, 'Pale Mossy Hardwood 03'),
  [BarkPreset.JapaneseHackberry]: polyHavenEntry(BarkPreset.JapaneseHackberry, 'Japanese Hackberry'),
  [BarkPreset.ChineseHackberry]: polyHavenEntry(BarkPreset.ChineseHackberry, 'Chinese Hackberry (Lichen)'),
  [BarkPreset.Eucalyptus]: polyHavenEntry(BarkPreset.Eucalyptus, 'Eucalyptus Smooth Bark'),
  [BarkPreset.Bluegum]: polyHavenEntry(BarkPreset.Bluegum, 'Bluegum Exfoliating Bark'),

  // Photo-derived & specialized pale barks
  [BarkPreset.Birch]: {
    id: BarkPreset.Birch,
    label: 'Silver Birch Paper Bark',
    folder: 'Birch_1K-JPG',
    color: 'Birch_1K-JPG_Color.jpg',
    normal: 'Birch_1K-JPG_NormalGL.jpg',
    roughness: 'Birch_1K-JPG_Roughness.jpg',
  },
  [BarkPreset.Aspen]: {
    id: BarkPreset.Aspen,
    label: 'Quaking Aspen Chalk Bark',
    folder: 'Aspen_1K-JPG',
    color: 'Aspen_1K-JPG_Color.jpg',
    normal: 'Aspen_1K-JPG_NormalGL.jpg',
    roughness: 'Aspen_1K-JPG_Roughness.jpg',
  },
  [BarkPreset.Furrowed]: {
    id: BarkPreset.Furrowed,
    label: 'Furrowed Hardwood (Photo)',
    folder: 'PhotoFurrowed_1K-JPG',
    color: 'PhotoFurrowed_1K-JPG_Color.jpg',
    normal: 'PhotoFurrowed_1K-JPG_NormalGL.jpg',
    roughness: 'PhotoFurrowed_1K-JPG_Roughness.jpg',
  },
  [BarkPreset.Smooth]: {
    id: BarkPreset.Smooth,
    label: 'Smooth Gray Bark (Photo)',
    folder: 'PhotoSmooth_1K-JPG',
    color: 'PhotoSmooth_1K-JPG_Color.jpg',
    normal: 'PhotoSmooth_1K-JPG_NormalGL.jpg',
    roughness: 'PhotoSmooth_1K-JPG_Roughness.jpg',
  },
  [BarkPreset.Cherry]: {
    id: BarkPreset.Cherry,
    label: 'Dark Cherry Lenticel Bark',
    folder: 'Cherry_1K-JPG',
    color: 'Cherry_1K-JPG_Color.jpg',
    normal: 'Cherry_1K-JPG_NormalGL.jpg',
    roughness: 'Cherry_1K-JPG_Roughness.jpg',
  },
  [BarkPreset.Sycamore]: {
    id: BarkPreset.Sycamore,
    label: 'Sycamore Camo Bark (Classic)',
    folder: 'Sycamore_1K-JPG',
    color: 'Sycamore_1K-JPG_Color.jpg',
    normal: 'Sycamore_1K-JPG_NormalGL.jpg',
    roughness: 'Sycamore_1K-JPG_Roughness.jpg',
  },
};

export const FOLIAGE_CATALOG = {
  [LeafShape.Oak]: 'oak',
  [LeafShape.Maple]: 'maple',
  [LeafShape.Birch]: 'birch',
  [LeafShape.Elm]: 'elm',
  [LeafShape.Sycamore]: 'sycamore',
  [LeafShape.Cherry]: 'cherry',
  [LeafShape.CherryBlossom]: 'cherry_blossom',
  [LeafShape.Ginkgo]: 'ginkgo',
  [LeafShape.Willow]: 'willow',
  [LeafShape.Ash]: 'ash',
  [LeafShape.Aspen]: 'aspen',
  [LeafShape.Spruce]: 'spruce',
};

/**
 * Mean linear albedo of each `<key>_Color.jpg` (tests check it against the files). The Remix export
 * derives the leaves' transmission constant from it without loading the image.
 */
export const FOLIAGE_COLOR_MEAN = {
  oak: [0.0592, 0.1285, 0.0252],
  maple: [0.0637, 0.1396, 0.0261],
  birch: [0.0848, 0.1861, 0.0329],
  elm: [0.0599, 0.1408, 0.0254],
  sycamore: [0.0742, 0.1550, 0.0279],
  cherry: [0.0586, 0.1365, 0.0248],
  cherry_blossom: [0.8330, 0.3603, 0.4824],
  ginkgo: [0.1003, 0.2052, 0.0333],
  willow: [0.0856, 0.1657, 0.0404],
  ash: [0.0751, 0.1570, 0.0334],
  aspen: [0.1048, 0.2042, 0.0360],
  spruce: [0.0495, 0.0853, 0.0357],
};

export function getBundledBarkUrls(preset, basePrefix = './textures/bark') {
  const entry = BARK_CATALOG[preset] ?? BARK_CATALOG[BarkPreset.Furrowed];
  const dir = `${basePrefix}/${entry.folder}`;
  return {
    color: `${dir}/${entry.color}`,
    normal: entry.normal ? `${dir}/${entry.normal}` : null,
    roughness: entry.roughness ? `${dir}/${entry.roughness}` : null,
    height: entry.height ? `${dir}/${entry.height}` : null,
  };
}

export function getBundledFoliageUrls(shape, basePrefix = './textures/foliage') {
  const key = FOLIAGE_CATALOG[shape] ?? 'oak';
  // NormalGL and Roughness share the UVs of the color map, so veins line up on every blade.
  return {
    color: `${basePrefix}/${key}_Color.jpg`,
    normal: `${basePrefix}/${key}_NormalGL.jpg`,
    roughness: `${basePrefix}/${key}_Roughness.jpg`,
    subsurface: `${basePrefix}/${key}_Subsurface.png`,
  };
}

export function getExposedWoodUrls(basePrefix = './textures/wood') {
  // One atlas serves every species and bark. Its layout is in exposed-wood.js.
  return {
    color: `${basePrefix}/exposed_wood_Color.jpg`,
    normal: `${basePrefix}/exposed_wood_NormalGL.jpg`,
    roughness: `${basePrefix}/exposed_wood_Roughness.jpg`,
  };
}

/**
 * Auto-classify a list of filenames (e.g. dropped from PolyHaven, FreePBR, or custom folders)
 * into PBR map slots: { color, normal, roughness, ao, height, arm }.
 *
 * Supported conventions:
 * - PolyHaven: *_diff_1k.jpg, *_nor_gl_1k.jpg, *_rough_1k.jpg, *_arm_1k.jpg, *_disp_1k.png, *_ao_1k.jpg
 * - FreePBR:   *_albedo.png, *_normal-ogl.png, *_roughness.png, *_ao.png, *_height.png
 * - Standard:  *_Color.jpg, *_BaseColor.png, *_NormalGL.jpg, *_Roughness.jpg, *_Displacement.png
 */
export function classifyPbrFiles(entries) {
  const slots = { color: null, normal: null, normalDX: null, roughness: null, ao: null, height: null, arm: null };
  const isImage = name => /\.(png|jpe?g|webp)$/i.test(name);

  const tail = '(?:[-_](?:1k|2k|4k|8k|512|1024|2048|4096))?$';
  const rx = (tokens) => new RegExp(`(?:^|[-_])(?:${tokens})${tail}`, 'i');
  const rxColor = rx('diff|diffuse|albedo|base[-_]?color|color|col');
  const rxNorGL = rx('nor[-_]?gl|normal[-_]?ogl|normal[-_]?gl');
  const rxNorDX = rx('nor[-_]?dx|normal[-_]?dx');
  const rxNorAny = rx('normal|nrm|nor');
  const rxArm = rx('arm|orm');
  const rxRough = rx('rough|roughness');
  const rxAo = rx('ao|ambient[-_]?occlusion|occlusion');
  const rxHeight = rx('disp|displacement|height|bump');

  for (const item of entries) {
    const name = typeof item === 'string' ? item : item.name;
    if (!name || !isImage(name)) continue;
    const stem = name.replace(/\.(png|jpe?g|webp)$/i, '');

    if (rxColor.test(stem)) {
      if (!slots.color) slots.color = item;
    } else if (rxNorGL.test(stem)) {
      slots.normal = item;
    } else if (rxNorDX.test(stem)) {
      slots.normalDX = item;
    } else if (rxNorAny.test(stem)) {
      if (!slots.normal) slots.normal = item;
    } else if (rxArm.test(stem)) {
      slots.arm = item;
    } else if (rxRough.test(stem)) {
      if (!slots.roughness) slots.roughness = item;
    } else if (rxAo.test(stem)) {
      if (!slots.ao) slots.ao = item;
    } else if (rxHeight.test(stem)) {
      if (!slots.height) slots.height = item;
    }
  }
  // Fallback to DirectX normal if OpenGL normal wasn't supplied.
  if (!slots.normal && slots.normalDX) {
    slots.normal = slots.normalDX;
    slots.isDirectXNormal = true;
  } else {
    slots.isDirectXNormal = false;
  }
  return slots;
}
