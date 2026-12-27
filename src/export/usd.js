/**
 * TreeSong generic USD / MaterialX exporter (.usd / .usda). RTX Remix uses remix.js instead.
 * Produces clean, standards-compliant #usda 1.0 scenes with:
 *  - metersPerUnit = 1.0, upAxis = "Y"
 *  - 100% opaque PBR meshes (no alphaTest / alpha cards)
 *  - doubleSided = true on sculpted foliage shells
 *  - exposed wood as its own mesh and material, with a clamped texture atlas
 *  - per-vertex primvars:displayColor, primvars:surfaceTint (multiplied into ColorTex.scale!), & primvars:st UVs
 *  - Dual UsdPreviewSurface + MaterialX (ND_standard_surface_surfaceshader) thin-walled subsurface scattering
 *    for DCC tools and viewers that read either material model.
 */
import * as THREE from 'three';
import { PATH_TRACED_NORMAL_BLEND } from '../core/foliage.js';
import { scaledLeafColors } from './leaf-albedo.js';
import { hasTriangles, splitWoodGeometry } from './wood-parts.js';


const fmtNum = (n) => Number(n.toPrecision(6)).toString();
const fmtTuple = (...vals) => `(${vals.map(fmtNum).join(', ')})`;

/** Collects text as UTF-8, so a scene is never held in one string. */
class Utf8Chunks {
  constructor() {
    this.encoder = new TextEncoder();
    this.chunks = [];
    this.byteLength = 0;
  }

  push(text) {
    const bytes = this.encoder.encode(text);
    this.chunks.push(bytes);
    this.byteLength += bytes.length;
  }

  join() {
    const out = new Uint8Array(this.byteLength);
    let at = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    this.chunks = [];
    return out;
  }
}

function pushChunkedArray(parts, decl, count, itemFn, interpolation = null) {
  parts.push(`      ${decl} = [`);
  for (let start = 0; start < count; start += 1024) {
    const chunk = [];
    const end = Math.min(count, start + 1024);
    for (let i = start; i < end; i++) chunk.push(itemFn(i));
    parts.push((start ? ',\n        ' : '') + chunk.join(', '));
  }
  parts.push(']' + (interpolation ? ` (\n        interpolation = "${interpolation}"\n      )` : '') + '\n');
}

/**
 * Re-blend leaf normals for path tracing: shading normals bent far from the real
 * surface lose energy there, so the crown-clump normal gets a smaller weight.
 * `geometry.userData.pathTracedNormalBlend` overrides the default weight.
 */
export function foliageNormalsForPathTracing(geometry) {
  const local = geometry.attributes.leafLocalNormal;
  const canopy = geometry.attributes.leafCanopyNormal;
  if (!local || !canopy) return null;
  const blend = geometry.userData.pathTracedNormalBlend ?? PATH_TRACED_NORMAL_BLEND;
  const out = new THREE.BufferAttribute(new Float32Array(local.count * 3), 3);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (let i = 0; i < local.count; i++) {
    a.fromBufferAttribute(local, i);
    b.fromBufferAttribute(canopy, i);
    a.lerp(b, blend).normalize();
    out.setXYZ(i, a.x, a.y, a.z);
  }
  return out;
}

function writeMeshBlock(parts, name, geometry, material, materialPath, doubleSided, hasColorTex, leafScale = null) {
  const pos = geometry.attributes.position;
  const nor = foliageNormalsForPathTracing(geometry) ?? geometry.attributes.normal;
  const uv = geometry.attributes.uv;
  const srcCol = geometry.attributes.color;
  const col = srcCol && leafScale ? new THREE.BufferAttribute(scaledLeafColors(srcCol.array, leafScale), 3) : srcCol;
  const idx = geometry.index;
  const tint = material?.color ?? { r: 1, g: 1, b: 1 };
  const corners = idx ? idx.count : pos.count;
  const triCount = corners / 3;
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;

  parts.push(
    `    def Mesh "${name}" (\n` +
    `      prepend apiSchemas = ["MaterialBindingAPI"]\n` +
    `    )\n` +
    `    {\n` +
    `      float3[] extent = [${fmtTuple(bb.min.x, bb.min.y, bb.min.z)}, ${fmtTuple(bb.max.x, bb.max.y, bb.max.z)}]\n` +
    `      uniform bool doubleSided = ${doubleSided ? 'true' : 'false'}\n` +
    `      rel material:binding = <${materialPath}>\n` +
    `      uniform token subdivisionScheme = "none"\n`,
  );

  pushChunkedArray(parts, 'int[] faceVertexCounts', triCount, () => '3');
  pushChunkedArray(parts, 'int[] faceVertexIndices', corners, i => (idx ? idx.getX(i) : i));
  pushChunkedArray(parts, 'point3f[] points', pos.count, i => fmtTuple(pos.getX(i), pos.getY(i), pos.getZ(i)));
  pushChunkedArray(parts, 'normal3f[] normals', nor.count, i => fmtTuple(nor.getX(i), nor.getY(i), nor.getZ(i)), 'vertex');
  if (uv) {
    pushChunkedArray(parts, 'texCoord2f[] primvars:st', uv.count, i => fmtTuple(uv.getX(i), uv.getY(i)), 'vertex');
  }
  if (col) {
    pushChunkedArray(
      parts,
      'color3f[] primvars:displayColor',
      col.count,
      i => fmtTuple(col.getX(i) * tint.r, col.getY(i) * tint.g, col.getZ(i) * tint.b),
      'vertex',
    );
    if (hasColorTex) {
      pushChunkedArray(
        parts,
        'float4[] primvars:surfaceTint',
        col.count,
        i => fmtTuple(col.getX(i) * tint.r, col.getY(i) * tint.g, col.getZ(i) * tint.b, 1),
        'vertex',
      );
    }
  } else {
    parts.push(`      color3f[] primvars:displayColor = [${fmtTuple(tint.r, tint.g, tint.b)}] (interpolation = "constant")\n`);
  }

  parts.push(`    }\n`);
}

function buildMaterialXBlock(matPath, { colorTex, normalTex, roughnessTex, subsurfaceTex, sssColor, sssStrength, roughness, isFoliage }) {
  const out = (name) => `<${matPath}/${name}.outputs:out>`;
  const node = (name, id, type, inputs) =>
    `      def Shader "${name}"\n` +
    `      {\n` +
    `        uniform token info:id = "ND_${id}"\n` +
    inputs.map(l => `        ${l}`).join('\n') + '\n' +
    `        ${type} outputs:out\n` +
    `      }`;
  const imgNode = (name, file, type, mxType, isSrgb = false) => node(name, `image_${mxType}`, type, [
    `asset inputs:file = @${file}@${isSrgb ? ' (colorSpace = "srgb_texture")' : ''}`,
    `float2 inputs:texcoord.connect = ${out('MtlxUV')}`,
  ]);

  const nodes = [
    node('MtlxUV', 'texcoord_vector2', 'float2', ['int inputs:index = 0']),
    node('MtlxTint', 'geompropvalue_color3', 'color3f', ['string inputs:geomprop = "displayColor"']),
  ];
  const surfaceInputs = [
    `float inputs:metalness = 0.0`,
  ];

  if (colorTex) {
    nodes.push(
      imgNode('MtlxColor', colorTex, 'color3f', 'color3', true),
      node('MtlxAlbedo', 'multiply_color3', 'color3f', [
        `color3f inputs:in1.connect = ${out('MtlxColor')}`,
        `color3f inputs:in2.connect = ${out('MtlxTint')}`,
      ]),
    );
    surfaceInputs.push(`color3f inputs:base_color.connect = ${out('MtlxAlbedo')}`);
  } else {
    surfaceInputs.push(`color3f inputs:base_color.connect = ${out('MtlxTint')}`);
  }

  if (roughnessTex) {
    nodes.push(imgNode('MtlxRoughness', roughnessTex, 'float', 'float', false));
    surfaceInputs.push(`float inputs:specular_roughness.connect = ${out('MtlxRoughness')}`);
  } else {
    surfaceInputs.push(`float inputs:specular_roughness = ${fmtNum(roughness)}`);
  }

  if (normalTex) {
    nodes.push(
      imgNode('MtlxNormal', normalTex, 'float3', 'vector3', false),
      node('MtlxTangentNormal', 'normalmap_float', 'float3', [
        `float3 inputs:in.connect = ${out('MtlxNormal')}`,
      ]),
    );
    surfaceInputs.push(`float3 inputs:normal.connect = ${out('MtlxTangentNormal')}`);
  }

  if (isFoliage) {
    surfaceInputs.push('bool inputs:thin_walled = true');
    if (subsurfaceTex) {
      nodes.push(
        imgNode('MtlxSubsurfaceMap', subsurfaceTex, 'float', 'float', false),
        node('MtlxScatterWeight', 'multiply_float', 'float', [
          `float inputs:in1.connect = ${out('MtlxSubsurfaceMap')}`,
          `float inputs:in2.connect = <${matPath}.inputs:subsurfaceStrength>`,
        ]),
      );
      surfaceInputs.push(`float inputs:subsurface.connect = ${out('MtlxScatterWeight')}`);
    } else {
      surfaceInputs.push(`float inputs:subsurface.connect = <${matPath}.inputs:subsurfaceStrength>`);
    }
    surfaceInputs.push(`color3f inputs:subsurface_color = ${fmtTuple(sssColor[0], sssColor[1], sssColor[2])}`);
  }

  nodes.push(node('MtlxSurface', 'standard_surface_surfaceshader', 'token', surfaceInputs));

  return (
    `      token outputs:mtlx:surface.connect = ${out('MtlxSurface')}\n` +
    (isFoliage ? `      float inputs:subsurfaceStrength = ${fmtNum(sssStrength)}\n` : '') +
    nodes.join('\n') + '\n'
  );
}

function buildMaterialBlock(name, opts) {
  const {
    colorTex,
    normalTex,
    roughnessTex,
    subsurfaceTex,
    roughness = 0.75,
    sssColor = [0.6, 0.72, 0.3],
    sssStrength = 0.65,
    wrap = 'repeat',
    isFoliage = false,
  } = opts;
  const matPath = `/TreeSongTree/Looks/${name}`;
  const lines = [
    `    def Material "${name}"`,
    `    {`,
    `      token outputs:surface.connect = <${matPath}/PreviewSurface.outputs:surface>`,
    `      def Shader "PreviewSurface"`,
    `      {`,
    `        uniform token info:id = "UsdPreviewSurface"`,
    colorTex
      ? `        color3f inputs:diffuseColor.connect = <${matPath}/ColorTex.outputs:rgb>`
      : `        color3f inputs:diffuseColor.connect = <${matPath}/DisplayColor.outputs:result>`,
    `        float inputs:metallic = 0.0`,
    roughnessTex
      ? `        float inputs:roughness.connect = <${matPath}/RoughTex.outputs:r>`
      : `        float inputs:roughness = ${fmtNum(roughness)}`,
    `        float inputs:opacity = 1.0`,
    ...(normalTex ? [`        normal3f inputs:normal.connect = <${matPath}/NormalTex.outputs:rgb>`] : []),
    `        token outputs:surface`,
    `      }`,
    `      def Shader "DisplayColor"`,
    `      {`,
    `        uniform token info:id = "UsdPrimvarReader_float3"`,
    `        string inputs:varname = "displayColor"`,
    `        float3 outputs:result`,
    `      }`,
  ];

  if (colorTex || normalTex || roughnessTex) {
    lines.push(
      `      def Shader "UVReader"`,
      `      {`,
      `        uniform token info:id = "UsdPrimvarReader_float2"`,
      `        string inputs:varname = "st"`,
      `        float2 outputs:result`,
      `      }`,
    );
  }
  if (colorTex) {
    lines.push(
      `      def Shader "TintReader"`,
      `      {`,
      `        uniform token info:id = "UsdPrimvarReader_float4"`,
      `        string inputs:varname = "surfaceTint"`,
      `        float4 outputs:result`,
      `      }`,
    );
  }

  const texShader = (shaderName, file, colorSpace, { scale = null, scaleConnect = null, bias = null, outType = 'float3', outName = 'rgb' } = {}) => {
    lines.push(
      `      def Shader "${shaderName}"`,
      `      {`,
      `        uniform token info:id = "UsdUVTexture"`,
      `        asset inputs:file = @${file}@`,
      `        token inputs:sourceColorSpace = "${colorSpace}"`,
      `        token inputs:wrapS = "${wrap}"`,
      `        token inputs:wrapT = "${wrap}"`,
      ...(scaleConnect ? [`        float4 inputs:scale.connect = <${scaleConnect}>`] : []),
      ...(scale ? [`        float4 inputs:scale = (${scale.join(', ')})`] : []),
      ...(bias ? [`        float4 inputs:bias = (${bias.join(', ')})`] : []),
      `        float2 inputs:st.connect = <${matPath}/UVReader.outputs:result>`,
      `        ${outType} outputs:${outName}`,
      `      }`,
    );
  };

  if (colorTex) {
    texShader('ColorTex', colorTex, 'sRGB', { scaleConnect: `${matPath}/TintReader.outputs:result` });
  }
  if (roughnessTex) {
    texShader('RoughTex', roughnessTex, 'raw', { outType: 'float', outName: 'r' });
  }
  if (normalTex) {
    texShader('NormalTex', normalTex, 'raw', { scale: [2, 2, 2, 1], bias: [-1, -1, -1, 0] });
  }

  lines.push(
    buildMaterialXBlock(matPath, {
      colorTex,
      normalTex,
      roughnessTex,
      subsurfaceTex,
      sssColor,
      sssStrength,
      roughness,
      isFoliage,
    }).trimEnd(),
  );
  lines.push(`    }\n`);
  return lines.join('\n');
}

/**
 * Serialize a TreeSongTree (or custom { wood, foliage } geometry pair) to UTF-8 #usda 1.0 bytes
 * with properly bound UsdPreviewSurface + MaterialX PBR textures and vertex-color tinting.
 */
export function exportUSDA(tree, { texturePaths = {}, geometries = null, leafScale = null } = {}) {
  const barkPaths = texturePaths.bark ?? {};
  const exposedPaths = texturePaths.exposedWood ?? {};
  const leafPaths = texturePaths.foliage ?? {};
  const woodGeom = geometries?.wood ?? tree.woodMesh.geometry;
  const folGeom = geometries?.foliage ?? tree.foliageMesh.geometry;
  const { bark, exposed } = splitWoodGeometry(woodGeom);
  const sssCol = tree.foliageMaterial?.userData?.sssColor;
  const sssArr = sssCol ? [sssCol.r, sssCol.g, sssCol.b] : [0.62, 0.72, 0.30];
  const sssStrength = tree.foliageMaterial?.userData?.sssStrength ?? 0.65;

  const parts = new Utf8Chunks();
  parts.push(
    `#usda 1.0\n` +
    `(\n` +
    `  defaultPrim = "TreeSongTree"\n` +
    `  doc = "Generated by TreeSong procedural botanical tree generator (${tree.params.name}, seed ${tree.params.seed})"\n` +
    `  metersPerUnit = 1.0\n` +
    `  upAxis = "Y"\n` +
    `)\n\n` +
    `def Xform "TreeSongTree" (\n` +
    `  kind = "component"\n` +
    `)\n` +
    `{\n` +
    `  def Scope "Geometry"\n` +
    `  {\n`,
  );

  writeMeshBlock(parts, 'Wood', bark, tree.woodMaterial, '/TreeSongTree/Looks/BarkMaterial', false, Boolean(barkPaths.color));
  if (exposed) {
    writeMeshBlock(parts, 'ExposedWood', exposed, tree.exposedWoodMaterial, '/TreeSongTree/Looks/ExposedWoodMaterial', false, Boolean(exposedPaths.color));
  }
  const hasLeaves = hasTriangles(folGeom);
  if (hasLeaves) writeMeshBlock(parts, 'Foliage', folGeom, tree.foliageMaterial, '/TreeSongTree/Looks/FoliageMaterial', true, Boolean(leafPaths.color), leafScale);

  parts.push(
    `  }\n\n` +
    `  def Scope "Looks"\n` +
    `  {\n`,
  );

  parts.push(buildMaterialBlock('BarkMaterial', {
    colorTex: barkPaths.color,
    normalTex: barkPaths.normal,
    roughnessTex: barkPaths.roughness,
    roughness: 0.88,
    wrap: 'repeat',
    isFoliage: false,
  }));

  if (exposed) {
    parts.push(buildMaterialBlock('ExposedWoodMaterial', {
      colorTex: exposedPaths.color,
      normalTex: exposedPaths.normal,
      roughnessTex: exposedPaths.roughness,
      roughness: 0.9,
      wrap: 'clamp',
      isFoliage: false,
    }));
  }

  if (hasLeaves) parts.push(buildMaterialBlock('FoliageMaterial', {
    colorTex: leafPaths.color,
    normalTex: leafPaths.normal,
    roughnessTex: leafPaths.roughness,
    subsurfaceTex: leafPaths.subsurface,
    roughness: 0.54,
    sssColor: sssArr,
    sssStrength,
    wrap: 'clamp',
    isFoliage: true,
  }));

  parts.push(`  }\n}\n`);
  return parts.join();
}
