/**
 * TreeSong Tree Assembly & Pareto AAA LOD Budget Solver
 * Ties together biological growth, seamless wood meshing, sculpted opaque foliage,
 * wind/SSS shader materials, and exact triangle-budget fitting.
 */
import * as THREE from 'three';
import { createTreeParams, DEFAULT_SPECIES_ID } from './species.js';
import { generateTreeSkeleton } from './growth.js';
import { buildWoodGeometry } from './wood-mesh.js';
import {
  buildFoliageGeometry, innerLeafTier, isInnerVolumeSite, selectLeafSites, trisPerSite, hasMidrib, CANOPY_NORMAL_BLEND,
  needleRingsPerSite, needleTrisPerSegment, minNeedleSpacing,
} from './foliage.js';
import { LeafShape } from './species.js';
import { WOOD_GROUP } from './exposed-wood.js';
import { isConifer } from './conifer.js';

/** The most of a budget a conifer's wood may take before its thinnest shoots and limbs are dropped. */
const CONIFER_WOOD_SHARE = 0.22;

/** How pale and matte the leaf underside is, per shape (0 = same as the top). */
const UNDERSIDE_PALE = {
  [LeafShape.Aspen]: 0.55,
  [LeafShape.Willow]: 0.5,
  [LeafShape.Birch]: 0.38,
  [LeafShape.Sycamore]: 0.36,
  [LeafShape.CherryBlossom]: 0,
  // Spruce needles carry pale stomata lines underneath.
  [LeafShape.Spruce]: 0.15,
};

export const LOD_PRESETS = Object.freeze({
  lod0: { label: 'LOD0 (Hero)', targetTris: 65000, leafTier: 'hero', meshTolerance: 0.012, segmentScale: 1.0, ringStride: 1, dropTinyTwigs: false },
  lod1: { label: 'LOD1 (Mid)', targetTris: 28000, leafTier: 'mid', meshTolerance: 0.030, segmentScale: 0.72, ringStride: 2, dropTinyTwigs: true },
  lod2: { label: 'LOD2 (Far)', targetTris: 12000, leafTier: 'far', meshTolerance: 0.068, segmentScale: 0.50, ringStride: 3, dropTinyTwigs: true },
  // Path-traced presets: ray cost grows slowly with triangle count, so they keep nearly every leaf site.
  remix: { label: 'Remix Hero', targetTris: 450000, leafTier: 'hero', meshTolerance: 0.008, segmentScale: 1.0, ringStride: 1, dropTinyTwigs: false, midribCrease: true },
  remixLite: { label: 'Remix Lite', targetTris: 240000, leafTier: 'hero', meshTolerance: 0.02, segmentScale: 0.8, ringStride: 1, dropTinyTwigs: true, midribCrease: false },
  // Close-up presets keep every leaf site at density 1. The targets are safety caps for dense foliage.
  high: { label: 'High Poly', targetTris: 3000000, leafTier: 'high', meshTolerance: 0.004, segmentScale: 1.8, ringStride: 1, dropTinyTwigs: false, sdfVoxelScale: 0.5, weepingTolerance: 0.02, capTips: true },
  ultra: { label: 'Ultra', targetTris: 6000000, leafTier: 'ultra', meshTolerance: 0.002, segmentScale: 2.4, ringStride: 1, dropTinyTwigs: false, sdfVoxelScale: 0.35, weepingTolerance: 0.01, capTips: true },
});

/** LOD presets offered for real-time exports and the preview. */
export const REALTIME_LOD_KEYS = Object.freeze(['lod0', 'lod1', 'lod2']);
/** LOD presets for the RTX Remix export. */
export const REMIX_LOD_KEYS = Object.freeze(['remix', 'remixLite']);
/** High-poly presets. Each key is also the name of its leaf tier. */
export const HIGH_POLY_LOD_KEYS = Object.freeze(['high', 'ultra']);

export class TreeSongTree extends THREE.Group {
  constructor(speciesId = DEFAULT_SPECIES_ID, overrides = {}) {
    super();
    this.name = 'TreeSongTree';
    this.params = createTreeParams(speciesId, overrides);
    this.skeleton = null;
    this.windTime = { value: 0 };

    this.woodMaterial = new THREE.MeshStandardMaterial({
      name: 'BarkMaterial',
      color: new THREE.Color(this.params.bark.tint ?? 0xffffff),
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.0,
    });
    this._patchWoodShader(this.woodMaterial);

    // The bark tint and the bark choice never reach exposed wood.
    this.exposedWoodMaterial = new THREE.MeshStandardMaterial({
      name: 'ExposedWoodMaterial',
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
    });
    this._patchWoodShader(this.exposedWoodMaterial);
    /** Wood materials, indexed by WOOD_GROUP. */
    this.woodMaterials = [this.woodMaterial, this.exposedWoodMaterial];

    this.foliageMaterial = new THREE.MeshStandardMaterial({
      name: 'FoliageMaterial',
      color: 0xffffff,
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness: 0.52,
      metalness: 0.0,
      transparent: false,
      alphaTest: 0,
    });
    this._patchFoliageShader(this.foliageMaterial);

    this.woodMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.woodMaterials);
    this.woodMesh.name = 'Wood';
    this.woodMesh.castShadow = true;
    this.woodMesh.receiveShadow = true;

    this.foliageMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.foliageMaterial);
    this.foliageMesh.name = 'Foliage';
    this.foliageMesh.castShadow = true;
    this.foliageMesh.receiveShadow = true;

    this.add(this.woodMesh, this.foliageMesh);
    this.lastStats = null;
  }

  _patchWoodShader(mat) {
    mat.userData.treeHeight = this.params.height ?? 14;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.windTime;
      shader.uniforms.uTreeH = { get value() { return mat.userData.treeHeight; } };
      shader.vertexShader = `
        uniform float uTime;
        uniform float uTreeH;
      ` + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        // Horizon Zero Dawn (GDC 2018, Slides 15–16): Level 1 whole-tree bend + Level 2 branch sway
        float hFrac = clamp(position.y / max(1.0, uTreeH), 0.0, 1.0);
        float bendAmt = hFrac * hFrac * 0.14;
        float mainGust = sin(uTime * 0.85) * 0.7 + sin(uTime * 1.9 + 0.7) * 0.3;
        float radial = length(position.xz);
        float branchPhase = position.x * 0.35 + position.z * 0.35;
        float branchSway = clamp(radial / max(1.5, uTreeH * 0.4), 0.0, 1.0) * hFrac * 0.065;
        transformed.x += mainGust * bendAmt + sin(uTime * 1.65 + branchPhase) * branchSway;
        transformed.z += mainGust * bendAmt * 0.45 + cos(uTime * 1.45 + branchPhase) * branchSway * 0.7;
        transformed.y += sin(uTime * 1.3 + branchPhase) * branchSway * 0.25;
        `,
      );
    };
  }

  _syncFoliageLook() {
    const f = this.params.foliage;
    const ud = this.foliageMaterial.userData;
    ud.undersidePale = f.undersidePale ?? UNDERSIDE_PALE[f.shape] ?? 0.3;
    ud.fold = hasMidrib(f.shape) ? 0.22 : 0.0;
  }

  /** World-space direction toward the sun, used to aim leaf shadow lookups. */
  setSunDirection(dir) {
    this.foliageMaterial.userData.sunDir.copy(dir).normalize();
  }

  _patchFoliageShader(mat) {
    const ud = mat.userData;
    ud.sssColor = new THREE.Color(this.params.foliage.sssHex ?? 0x9bb54c);
    ud.sssStrength = 0.65;
    ud.treeHeight = this.params.height ?? 14;
    ud.canopyBlend = CANOPY_NORMAL_BLEND.hero;
    ud.sunDir = new THREE.Vector3(0.5, 0.6, 0.6).normalize();
    ud.sssMap = null;
    this._syncFoliageLook();
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.windTime;
      shader.uniforms.uTreeH = { get value() { return ud.treeHeight; } };
      shader.uniforms.uWindAmp = { value: new THREE.Vector3(0.085, 0.015, 0.065) };
      shader.uniforms.uSssColor = { value: ud.sssColor };
      shader.uniforms.uSssStrength = { get value() { return ud.sssStrength; } };
      shader.uniforms.uCanopyBlend = { get value() { return ud.canopyBlend; } };
      shader.uniforms.uSunDirW = { value: ud.sunDir };
      shader.uniforms.uUnderPale = { get value() { return ud.undersidePale; } };
      shader.uniforms.uFold = { get value() { return ud.fold; } };
      shader.uniforms.uSssMap = { get value() { return ud.sssMap; } };
      shader.uniforms.uHasSssMap = { get value() { return ud.sssMap ? 1 : 0; } };

      // Shadow lookups are offset along the leaf's own normal turned toward the sun, so a
      // backlit leaf is not shadowed by itself and light can pass through it.
      const shadowVertex = THREE.ShaderChunk.shadowmap_vertex.replace(
        'vec3 shadowWorldNormal = inverseTransformDirection( transformedNormal, viewMatrix );',
        `vec3 shadowWorldNormal = normalize( mat3( modelMatrix ) * leafLocalNormal );
        shadowWorldNormal *= dot( shadowWorldNormal, uSunDirW ) < 0.0 ? -1.0 : 1.0;`,
      );

      shader.vertexShader = `
        attribute float leafFlex;
        attribute vec3 leafLocalNormal;
        attribute vec3 leafCanopyNormal;
        attribute float leafAO;
        uniform float uTime;
        uniform float uTreeH;
        uniform vec3 uWindAmp;
        uniform vec3 uSunDirW;
        varying vec3 vLeafLocalN;
        varying vec3 vLeafCanopyN;
        varying float vLeafAO;
      ` + shader.vertexShader
        .replace('#include <shadowmap_vertex>', shadowVertex)
        .replace(
          '#include <defaultnormal_vertex>',
          `#include <defaultnormal_vertex>
          vLeafLocalN = normalMatrix * leafLocalNormal;
          vLeafCanopyN = normalMatrix * leafCanopyNormal;
          vLeafAO = leafAO;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
        // Horizon Zero Dawn (GDC 2018, Slides 15–18): 3-Level Hierarchical Wind
        // Level 1: Whole-tree height bend (matches wood shader exactly!)
        float hFrac = clamp(position.y / max(1.0, uTreeH), 0.0, 1.0);
        float bendAmt = hFrac * hFrac * 0.14;
        float mainGust = sin(uTime * 0.85) * 0.7 + sin(uTime * 1.9 + 0.7) * 0.3;
        // Level 2: Branch radial sway & lift
        float radial = length(position.xz);
        float branchPhase = position.x * 0.35 + position.z * 0.35;
        float branchSway = clamp(radial / max(1.5, uTreeH * 0.4), 0.0, 1.0) * hFrac * 0.065;
        transformed.x += mainGust * bendAmt + sin(uTime * 1.65 + branchPhase) * branchSway;
        transformed.z += mainGust * bendAmt * 0.45 + cos(uTime * 1.45 + branchPhase) * branchSway * 0.7;
        transformed.y += sin(uTime * 1.3 + branchPhase) * branchSway * 0.25;
        // Level 3: High-frequency leaf tip flutter
        float wp = position.x * 0.75 + position.y * 0.48 + position.z * 0.75;
        float flutter = sin(uTime * 2.2 + wp) * 0.62 + sin(uTime * 4.6 + wp * 1.8) * 0.38;
        transformed += uWindAmp * (leafFlex * flutter);
        `,
        );

      // Only the leaf's own normal flips on the underside; the shared crown-clump normal
      // stays outward so undersides on the outer shell are not shaded as facing inward.
      const normalBegin = THREE.ShaderChunk.normal_fragment_begin.replace(
        /vec3 normal = normalize\( vNormal \);\s*#ifdef DOUBLE_SIDED\s*normal \*= faceDirection;\s*#endif/,
        'vec3 normal = normalize( mix( normalize( vLeafLocalN ) * faceDirection, normalize( vLeafCanopyN ), uCanopyBlend ) );',
      );

      // Midrib fold: each half of the blade tilts toward the midrib (u = 0.5), as in a V-cupped leaf.
      const normalMaps = THREE.ShaderChunk.normal_fragment_maps.replace(
        'mapN.xy *= normalScale;',
        `mapN.xy *= normalScale;
        float foldSide = vNormalMapUv.x - 0.5;
        mapN.x -= uFold * sign( foldSide ) * smoothstep( 0.0, 0.03, abs( foldSide ) );`,
      );

      // Paler, more matte undersides.
      const underside = `
        if ( ! gl_FrontFacing && uUnderPale > 0.0 ) {
          float lum = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
          vec3 pale = mix( diffuseColor.rgb, vec3( lum ) * vec3( 0.98, 1.04, 0.9 ), 0.45 ) * 1.4;
          diffuseColor.rgb = mix( diffuseColor.rgb, pale, uUnderPale );
        }`;
      const undersideRough = `
        if ( ! gl_FrontFacing ) roughnessFactor = mix( roughnessFactor, 0.9, 0.6 * uUnderPale + 0.15 );`;

      // Horizon Zero Dawn (GDC 2018, Slide 62): View-dependent backlit subsurface translucency!
      // Veins and thicker tissue let less light through (subsurface map).
      const sssPatch = THREE.ShaderChunk.lights_fragment_begin.replaceAll(
        'RE_Direct( directLight,',
        `{
          vec3 backDir = normalize(-directLight.direction + geometryNormal * 0.35);
          float viewScatter = pow(clamp(dot(geometryViewDir, backDir), 0.0, 1.0), 3.0);
          float wrapTrans = clamp(-dot(geometryNormal, directLight.direction) * 0.55 + 0.45, 0.0, 1.0);
          float maxLum = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
          float thinness = 1.0;
          #ifdef USE_MAP
            thinness = mix( 1.0, texture2D( uSssMap, vMapUv ).r * 1.15, uHasSssMap );
          #endif
          vec3 leafTint = mix( vec3( 1.0 ), diffuseColor.rgb / max( 1e-3, maxLum ), 0.5 );
          reflectedLight.directDiffuse += uSssStrength * thinness * directLight.color * uSssColor * leafTint *
            (wrapTrans * 0.48 + viewScatter * 1.15) * (0.4 + 0.6 * maxLum);
        }
        RE_Direct( directLight,`,
      );

      // Canopy occlusion of sky and bounce light, including specular reflections of the sky.
      const canopyAO = `
        {
          float ambientOcclusion = vLeafAO;
          // Light deep in the crown has passed through other leaves, so it turns green.
          float sssLum = max( 1e-3, dot( uSssColor, vec3( 0.2126, 0.7152, 0.0722 ) ) );
          vec3 leafFiltered = mix( vec3( 1.0 ), uSssColor / sssLum, 0.7 * ( 1.0 - ambientOcclusion ) );
          reflectedLight.indirectDiffuse *= ambientOcclusion * leafFiltered;
          float aoDotNV = saturate( dot( geometryNormal, geometryViewDir ) );
          reflectedLight.indirectSpecular *= computeSpecularOcclusion( aoDotNV, ambientOcclusion, material.roughness );
        }
        #include <aomap_fragment>`;

      shader.fragmentShader = `
        uniform vec3 uSssColor;
        uniform float uSssStrength;
        uniform float uCanopyBlend;
        uniform float uUnderPale;
        uniform float uFold;
        uniform sampler2D uSssMap;
        uniform float uHasSssMap;
        varying vec3 vLeafLocalN;
        varying vec3 vLeafCanopyN;
        varying float vLeafAO;
      ` + shader.fragmentShader
        .replace('#include <normal_fragment_begin>', normalBegin)
        .replace('#include <normal_fragment_maps>', normalMaps)
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + underside)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + undersideRough)
        .replace('#include <lights_fragment_begin>', sssPatch)
        .replace('#include <aomap_fragment>', canopyAO);
    };
  }

  update(elapsedSeconds) {
    this.windTime.value = elapsedSeconds;
  }

  setSpecies(speciesId, overrides = {}) {
    this.params = createTreeParams(speciesId, overrides);
    this.woodMaterial.color.setHex(this.params.bark.tint ?? 0xffffff);
    this.foliageMaterial.userData.sssColor.setHex(this.params.foliage.sssHex ?? 0x9bb54c);
    this.skeleton = null;
    return this;
  }

  grow() {
    this.skeleton = generateTreeSkeleton(this.params);
    return this.skeleton;
  }

  /**
   * Solve an exact Pareto-optimal mesh configuration to hit a target triangle budget.
   * When keepWood is true, returns the already-built wood BufferGeometry to avoid meshing twice!
   */
  fitBudget(targetTris, {
    leafTier = 'hero', meshTolerance, segmentScale, ringStride, dropTinyTwigs, midribCrease,
    sdfVoxelScale, weepingTolerance, capTips, keepWood = false,
  } = {}) {
    if (!this.skeleton) this.grow();
    const t = Math.max(2500, targetTris);
    const tier = leafTier;
    const innerTier = innerLeafTier(tier);
    // High-poly tiers take their wood settings from their preset, other tiers from the budget.
    const preset = HIGH_POLY_LOD_KEYS.includes(tier) ? LOD_PRESETS[tier] : null;
    const tol = meshTolerance ?? preset?.meshTolerance ?? (t >= 70000 ? 0.010 : t >= 30000 ? 0.028 : 0.065);
    const seg = segmentScale ?? preset?.segmentScale ?? (t >= 70000 ? 1.0 : t >= 30000 ? 0.72 : 0.50);
    const stride = ringStride ?? preset?.ringStride ?? (t >= 70000 ? 1 : t >= 30000 ? 2 : 3);
    let drop = dropTinyTwigs ?? preset?.dropTinyTwigs ?? (t < 60000);
    const fineWood = {};
    for (const [key, value] of Object.entries({ sdfVoxelScale, weepingTolerance, capTips })) {
      const resolved = value ?? preset?.[key];
      if (resolved !== undefined) fineWood[key] = resolved;
    }
    const crease = Boolean(midribCrease ?? this.params.foliage.midribCrease);

    // Measure exact wood cost for these wood settings.
    const woodFor = (extra) => buildWoodGeometry(this.skeleton, {
      meshTolerance: tol,
      segmentScale: seg,
      ringStride: stride,
      dropTinyTwigs: drop,
      ...fineWood,
      ...extra,
    });
    let wood = woodFor({});
    // A conifer's frame (hundreds of limbs, each with a comb of shoots) would take most of a small budget
    // and leave a bare skeleton: past CONIFER_WOOD_SHARE of the budget, its thinnest shoots and then its
    // thinner limbs are left to the needles.
    if (isConifer(this.params) && !preset) {
      const steps = [{}, { minChainRadius: 0.1 }, { minChainRadius: 0.2 }, { minChainRadius: 0.35 }];
      for (let i = 0; wood.index.count / 3 > t * CONIFER_WOOD_SHARE && i < steps.length; i++) {
        wood.dispose();
        drop = true;
        if (steps[i].minChainRadius) fineWood.minChainRadius = steps[i].minChainRadius * this.skeleton.trunkBaseRadius;
        wood = woodFor({});
      }
    }
    const woodTris = wood.index.count / 3;
    if (!keepWood) wood.dispose();

    const shape = this.params.foliage.shape;
    const baseHex = this.params.foliage.baseHex;
    const totalSites = this.skeleton.leafSites.length;
    // Conifers keep every shoot and set the spacing of the needle rings along them from the budget (as in a
    // real shoot, the needles stay the same length): a continuous spacing, each site getting rings in
    // proportion to its length, so the needles use what the wood leaves (never closer than
    // minNeedleSpacing, then the tree stays below its budget).
    if (isConifer(this.params)) {
      const sites = this.skeleton.leafSites;
      const remaining = Math.max(0, t - woodTris);
      const trisAt = (ds) => {
        let sum = 0;
        for (const r of needleRingsPerSite(sites, ds, tier)) sum += needleTrisPerSegment(r);
        return sum;
      };
      let ds = minNeedleSpacing(this.params);
      if (trisAt(ds) > remaining) {
        // trisAt falls as the spacing grows: the closest spacing that fits.
        let lo = ds, hi = ds * 2;
        while (trisAt(hi) > remaining && hi < 1e4) { lo = hi; hi *= 2; }
        for (let i = 0; i < 40; i++) {
          const mid = 0.5 * (lo + hi);
          if (trisAt(mid) > remaining) lo = mid; else hi = mid;
        }
        ds = hi;
      }
      const segment = this.params.foliage.leafSize;
      // Past one ring a segment the crown thins out: its needles grow a little to keep it closed.
      const needleScale = ds > segment ? Math.min(1.5, Math.pow(ds / segment, 0.38)) : 1;
      return {
        leafTier: tier,
        meshTolerance: tol,
        segmentScale: seg,
        ringStride: stride,
        dropTinyTwigs: drop,
        midribCrease: crease,
        ...fineWood,
        maxLeafSites: totalSites,
        leafScale: needleScale,
        needleSpacing: ds,
        targetTris: t,
        _woodGeom: keepWood ? wood : undefined,
      };
    }
    const perSiteOuter = trisPerSite(shape, tier, baseHex, crease);
    const perSiteInner = innerTier !== tier ? trisPerSite(shape, innerTier, baseHex) : perSiteOuter;
    const remaining = Math.max(perSiteOuter, t - woodTris);
    let maxLeafSites = Math.min(totalSites, Math.max(1, Math.floor(remaining / perSiteOuter)));

    if (innerTier !== tier && perSiteInner < perSiteOuter) {
      // Exact two-tier outer-shell / inner-volume budget fit!
      const keepGroups = this.params.foliage.phyllotaxis === 'opposite' || this.params.foliage.phyllotaxis === 'cluster';
      for (let pass = 0; pass < 2; pass++) {
        const sample = maxLeafSites < totalSites
          ? selectLeafSites(this.skeleton.leafSites, maxLeafSites, keepGroups)
          : this.skeleton.leafSites;
        let used = 0;
        for (let i = 0; i < sample.length; i++) {
          used += isInnerVolumeSite(sample[i], tier) ? perSiteInner : perSiteOuter;
        }
        const avg = used / Math.max(1, sample.length);
        const next = Math.min(totalSites, Math.max(1, Math.floor(remaining / avg)));
        if (next === maxLeafSites) break;
        maxLeafSites = next;
      }
      const finalSel = maxLeafSites < totalSites
        ? selectLeafSites(this.skeleton.leafSites, maxLeafSites, keepGroups)
        : this.skeleton.leafSites;
      let exactTris = 0;
      let keep = 0;
      for (let i = 0; i < finalSel.length; i++) {
        const add = isInnerVolumeSite(finalSel[i], tier) ? perSiteInner : perSiteOuter;
        if (exactTris + add > remaining && keep > 0) break;
        exactTris += add;
        keep++;
      }
      maxLeafSites = Math.max(1, keep);

      // A smaller selection has another share of inner sites, so the ultra cap checks the final one.
      while (tier === 'ultra' && maxLeafSites > 1 && maxLeafSites < totalSites) {
        let used = 0;
        for (const site of selectLeafSites(this.skeleton.leafSites, maxLeafSites, keepGroups)) {
          used += isInnerVolumeSite(site, tier) ? perSiteInner : perSiteOuter;
        }
        if (used <= remaining) break;
        maxLeafSites = Math.max(1, Math.min(maxLeafSites - 1, Math.floor((maxLeafSites * remaining * 0.998) / used)));
      }
    }

    // Area-preserving leaf scale compensation when thinning for lower LODs
    // (kept slightly tighter on Cherry Blossom so sakura flowers stay delicate & realistic!).
    const ratio = totalSites / Math.max(1, maxLeafSites);
    const maxScale = shape === 'cherry_blossom' ? 1.48 : 1.88;
    const scaleExp = shape === 'cherry_blossom' ? 0.28 : 0.38;
    const leafScale = ratio <= 1.01 ? 1.0 : Math.min(maxScale, Math.pow(ratio, scaleExp));

    return {
      leafTier: tier,
      meshTolerance: tol,
      segmentScale: seg,
      ringStride: stride,
      dropTinyTwigs: drop,
      midribCrease: crease,
      ...fineWood,
      maxLeafSites,
      leafScale,
      targetTris: t,
      _woodGeom: keepWood ? wood : undefined,
    };
  }

  /**
   * Build wood & foliage BufferGeometries for a given detail object (or LOD preset name).
   */
  buildGeometries(detail = LOD_PRESETS.lod0) {
    if (!this.skeleton) this.grow();
    const t0 = performance.now();
    const cfg = detail.targetTris && detail.maxLeafSites === undefined
      ? this.fitBudget(detail.targetTris, { ...detail, keepWood: true })
      : detail;
    const wood = cfg._woodGeom ?? buildWoodGeometry(this.skeleton, cfg);
    delete cfg._woodGeom;
    wood.name = 'Wood';
    // A mesh with several materials draws only its groups, so wood without groups is all bark.
    if (!wood.groups.length) wood.addGroup(0, wood.index.count, WOOD_GROUP.bark);
    const foliage = buildFoliageGeometry(this.skeleton, cfg);
    foliage.name = 'Foliage';
    const ms = performance.now() - t0;

    const woodTris = wood.index.count / 3;
    const foliageTris = foliage.index.count / 3;
    const stats = {
      woodTris,
      foliageTris,
      totalTris: woodTris + foliageTris,
      woodVerts: wood.attributes.position.count,
      foliageVerts: foliage.attributes.position.count,
      totalVerts: wood.attributes.position.count + foliage.attributes.position.count,
      leafSites: foliage.userData.leafSites,
      totalSkeletonSites: this.skeleton.leafSites.length,
      chains: this.skeleton.chains.length,
      woodStats: wood.userData.woodStats,
      buildMs: Number(ms.toFixed(1)),
      detail: cfg,
    };
    return { wood, foliage, stats };
  }

  /**
   * Rebuild the live Three.js meshes on this TreeSongTree instance.
   */
  rebuild(detail = LOD_PRESETS.lod0, regrow = false) {
    if (regrow || !this.skeleton) this.grow();
    this.woodMaterial.color.setHex(this.params.bark.tint ?? 0xffffff);
    for (const material of this.woodMaterials) material.userData.treeHeight = this.params.height ?? 14;
    this.foliageMaterial.userData.treeHeight = this.params.height ?? 14;
    this.foliageMaterial.userData.sssColor.setHex(this.params.foliage.sssHex ?? 0x9bb54c);
    this._syncFoliageLook();
    const { wood, foliage, stats } = this.buildGeometries(detail);
    this.foliageMaterial.userData.canopyBlend = CANOPY_NORMAL_BLEND[foliage.userData.leafTier];
    this.woodMesh.geometry.dispose();
    this.woodMesh.geometry = wood;
    this.foliageMesh.geometry.dispose();
    this.foliageMesh.geometry = foliage;
    this.lastStats = stats;
    return stats;
  }

  dispose() {
    this.woodMesh.geometry.dispose();
    this.foliageMesh.geometry.dispose();
    for (const material of this.woodMaterials) material.dispose();
    this.foliageMaterial.dispose();
  }
}
