# Remix export: texture and asset contract

Shared spec between the texture generator (`src/export/remix-textures.js`) and the
Remix exporter (`src/export/remix.js`). Both sides must follow it exactly.

## Asset files

A Remix zip holds:

- `assets/<name>.usdc`: the tree, as binary USD (crate 0.8.0) written by `src/export/usdc.js`
- `assets/textures/*.dds`: the textures below, referenced as `./textures/<file>`
- `mod.usda`: only with an anchor hash. A small text layer whose `TreeSongTree` prim references
  `./assets/<name>.usdc` under `/RootNode/meshes/mesh_<HASH>`

The asset has this layout:

```
/TreeSongTree              Xform, kind = component, the default prim
  Wood                     Mesh, single-sided, bark only, bound to Looks/Bark
  ExposedWood              Mesh, single-sided, bound to Looks/ExposedWood, optional
  Foliage                  Mesh, double-sided, bound to Looks/Leaves
  Looks                    Scope
    Bark, ExposedWood,
    Leaves                 Material, outputs:mdl:surface connected to Shader.outputs:out
      Shader               Shader, AperturePBR_Opacity
```

The wood geometry has a group per material (`WOOD_GROUP` in `src/core/exposed-wood.js`). Each group
becomes its own mesh with only the vertices it uses. When the exposed group is empty or absent,
`ExposedWood`, its material and its three DDS files are all left out.

Meshes are right-handed triangle lists without subdivision:

| Property | Type | Interpolation |
|---|---|---|
| `extent` | `float3[]` | |
| `faceVertexCounts`, `faceVertexIndices` | `int[]` | |
| `points` | `point3f[]` | |
| `normals` | `normal3f[]` | vertex |
| `primvars:st` | `texCoord2f[]` | vertex |

Shader constants must keep these types, because the runtime takes the value from the `VtValue`
without conversion. It reads the `int` wrap modes as `uint8_t`, which is their low byte.

| Input | Type | Bark | ExposedWood | Leaves |
|---|---|---|---|---|
| `*_texture` | `asset`, colorSpace auto | 3 maps | 3 maps | 5 inputs (4 maps; the transmittance atlas also as single scattering) |
| `subsurface_measurement_distance` | `float` | | | 0.01 |
| `subsurface_single_scattering_texture` | `asset` | | | `leaf_<species>_transmittance.dds` |
| `subsurface_single_scattering_albedo` | `color3f` | | | the leaf's transmission (`leafTransmissionColor`) |
| `subsurface_transmittance_color` | `color3f` | | | the same |
| `metallic_constant` | `float` | 0 | 0 | 0 |
| `opacity_constant` | `float` | 1 | 1 | 1 |
| `use_legacy_alpha_state`, `blend_enabled` | `bool` | false | false | false |
| `wrap_mode_u`, `wrap_mode_v` | `int` | 1 (repeat) | 0 (clamp) | 0 (clamp) |

The stage sets `upAxis` and `metersPerUnit`. Positions are already converted to both, so the prims
have no transforms.

Leaf normals blend the leaf's own normal toward the crown normal by
`geometry.userData.pathTracedNormalBlend`, or by `PATH_TRACED_NORMAL_BLEND` when that is not set.

### Binary format

The writer covers only what this asset needs:

- Float arrays are stored raw and 8-byte aligned.
- Integer arrays of 16 values or more, and the structural sections, use the crate integer coding
  with literal-only LZ4 blocks.
- Connection and relationship targets must be specs of the same layer.

USD memory-maps `.usdc` files. On Windows a file cannot be overwritten while the runtime or the
Toolkit has it loaded (error 1224), so close them before replacing an asset, or use a new name.

`buildRemixAsset` returns the layer as a plain object, which `writeUsdc` serializes. Tests can
inspect that object directly.

## Why

The RTX Remix runtime ([reference source](https://github.com/RemixProjGroup/dxvk-remix)):

- opens referenced `.usda` and `.usdc` layers through the same USD stage;
- loads only `.dds` textures (`src/dxvk/rtx_render/rtx_asset_data_manager.cpp`, `findAsset`);
- reads only AperturePBR shader inputs (`src/dxvk/rtx_render/rtx_material_data.h`,
  `LIST_OPAQUE_MATERIAL_TEXTURES` / `LIST_OPAQUE_MATERIAL_CONSTANTS`, read as `inputs:<name>`
  from the Material's child Shader prim, see `findMaterialShader` in `rtx_mod_usd.cpp`);
- decodes normal maps as unsigned octahedral, DirectX tangent convention
  (`unsignedOctahedralToHemisphereDirection` in `src/dxvk/shaders/rtx/utility/packing.slangh`);
- flips USD texcoord V on import (`v = 1 - v`, `src/lssusd/usd_mesh_importer.cpp`), so images are
  stored top row first as usual and USD `st` keeps OpenGL convention (v up);
- reduces `displayColor` to hue only (`rtx.vertexColorIsBakedLighting`), so per-leaf color variation
  must live in textures, not vertex colors;
- treats an opaque material as thin-opaque translucent when `subsurface_measurement_distance > 0`;
  the thin-opaque transmittance texture is used raw (no sRGB decode), so it holds linear values;
- weighs light that reaches a thin-opaque surface from behind by `subsurface_single_scattering_albedo`
  (or its texture), so that is the leaf's own transmission: a bright constant lights backlit leaves
  near white.

## Generation

The DDS files are built on demand during a Remix export, from the bundled sources in
`public/textures/foliage/`, `public/textures/bark/` and `public/textures/wood/`, and cached by file name for the rest of the
browser session or CLI run. Nothing is prebuilt or stored in the repo.

- Browser: `src/app/remix-textures-browser.js` builds them in a module worker
  (`remix-texture-worker.js`), decoding sources with `createImageBitmap` and an `OffscreenCanvas`
  (raw bytes: no color space conversion, no premultiplication).
- CLI: `src/cli/remix-images.js` decodes sources with `jpeg-js` and `pngjs`.

Both feed the same environment-neutral code: float images, Pillow-equivalent Lanczos resampling,
seeded noise identical to NumPy's `default_rng(crc32(species id))` and pure-JS BC1/BC5 encoders.

## DDS files

DX10 header (`DDS_HEADER_DXT10`), full mip chain down to 4x4 (mipMapCount set), 2D, array size 1.

| Use | DXGI format |
|---|---|
| albedo | `BC1_UNORM_SRGB` (72) |
| transmittance, roughness | `BC1_UNORM` (71) |
| normal (octahedral) | `BC5_UNORM` (83) |

Mips are filtered in linear space for color data.

## Leaf atlas layout

4 columns x 2 rows of equal tiles. Tile index `t = row * 4 + col`, row 0 is the TOP row of the image.
Every per-leaf texture (albedo, transmittance, normal, roughness) uses this same layout, so one UV set
serves all of them. A leaf's UVs (u, v in [0,1], v up, midrib at u = 0.5) map into its tile as:

```
pad = 8 / 1024                       # tile-relative inset against bilinear/mip bleeding
uT = pad + u * (1 - 2 * pad)
vT = pad + v * (1 - 2 * pad)
U  = (col + uT) / 4
V  = 1 - (row + 1 - vT) / 2          # USD st, v up
```

Tiles (same meaning for every species):

| t | Tile |
|---|---|
| 0 | summer base |
| 1 | sun leaf, warmer yellow-green |
| 2 | shade leaf, deeper blue-green |
| 3 | aged / worn: yellowed with brown spots and browned tip and margins |
| 4 | autumn palette color 0 |
| 5 | autumn palette color 1 |
| 6 | autumn palette color 2 (palette[0] if the palette has 2 entries) |
| 7 | dry brown dead leaf |

## Files

Per species (`<id>` = species id, e.g. `white_oak`):

- `leaf_<id>_albedo.dds` — 4096x2048, BC1 SRGB
- `leaf_<id>_transmittance.dds` — 2048x1024, BC1 UNORM, linear values

Per leaf shape (`<key>` = `FOLIAGE_CATALOG` value, e.g. `oak`, `cherry_blossom`):

- `leaf_<key>_normal.dds` — 2048x1024, BC5, octahedral. Every shape has this map. The midrib fold is baked
  in for every shape except `ginkgo`, `cherry_blossom` and the conifer `spruce`. The spruce maps are a
  needle palette, not a picture: every needle is its own triangle, its u picks a colour column and its v
  the tone (needle bases dark, young tips light), so the spruce normal map is flat
- `leaf_<key>_roughness.dds` — 2048x1024, BC1 UNORM

Per bark preset (`<preset>` = `BARK_CATALOG` key):

- `bark_<preset>_albedo.dds` — source size capped at 2048, BC1 SRGB
- `bark_<preset>_normal.dds` — BC5 octahedral
- `bark_<preset>_roughness.dds` — BC1 UNORM

One set for every species and bark, present only when the tree has exposed wood:

- `exposed_wood_albedo.dds` — 1024x1024, BC1 SRGB
- `exposed_wood_normal.dds` — 1024x1024, BC5 octahedral
- `exposed_wood_roughness.dds` — 1024x1024, BC1 UNORM

## Exposed wood atlas

`src/core/exposed-wood.js` defines the tiles in UVs with v up (image row 0 is v = 1). The atlas
clamps. Tiles are inset by 6 texels, and the inset holds bleed of the tile's own content. Tile edges
fall on multiples of 256 texels, so the box-filtered mips down to 4x4 never average across tiles.

| Tile | u | v | Content | Linear luminance |
|---|---|---|---|---|
| `scar` | 0-0.5 | 0-1 | weathered sapwood, grain along v | 0.16-0.26 |
| `deadwood` | 0.5-0.75 | 0-1 | silvered wood, grain along v, seamless in u | 0.14-0.22 |
| `fracture` | 0.75-1 | 0.75-1 | broken end grain and splinters | 0.16-0.28 |
| `rot` | 0.75-1 | 0.5-0.75 | cubical decay, darkest in the middle | 0.02-0.06 |
| `tornBark` | 0.75-1 | 0-0.5 | outer bark (left) to cambium, seamless in v | 0.05-0.14 |

The albedo is the look of exposed wood. It must read correctly without vertex colors, and the bark
tint and bark preset never affect it.

## Albedo

`<key>_Color.jpg` is linear-light albedo stored as sRGB, about 0.10-0.15 luminance for green leaves.
Tile 0 has the same albedo. The other tiles divide out the species base color and apply their own,
without normalizing brightness. With `foliage.remixTint` set (a hex color, optional), every tile uses it
in place of the species base color, so tile 0 becomes that color times the map's detail. Tile 1 (sunlit
leaves) is the base times (1.15, 1.12, 0.80), a little yellower; conifers use (1.1, 1.1, 1.1), only lighter;
`foliage.remixSunTint` ([r, g, b], optional) sets those factors for any species. Conifers age to
a dull olive (tile 3) and dead needles to a dark rust (tile 7), never to a broadleaf's yellow. Transmittance per channel is `min(1.5 * R, 0.9 - R)` before the vein
mask, so reflectance plus transmittance stays below 1.

## Normal encoding

From an OpenGL tangent-space map (`*_NormalGL`): `n = rgb * 2 - 1`, flip to DirectX `n.y = -n.y`,
(leaves only, not bark or exposed wood) apply the fold `n.x -= 0.22 * sign(u - 0.5) * smoothstep(0, 0.03, |u - 0.5|)` with
tile-local u, normalize, then octahedral: `v = n / (|n.x| + |n.y| + |n.z|)`,
`p = (v.x + v.y, v.x - v.y)`, store `p * 0.5 + 0.5` in R and G.
