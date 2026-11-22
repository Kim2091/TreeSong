/**
 * Exposed wood: the second material of the wood geometry, used for scar faces, torn bark edges,
 * dead branch stubs and knot cavities. Vertex colors only add shading, because RTX Remix drops
 * them. Everything that identifies exposed wood is in its texture atlas.
 */

/** Material index of each wood geometry group. Group ranges cover the index buffer in this order. */
export const WOOD_GROUP = Object.freeze({ bark: 0, exposed: 1 });

/** Side of the square atlas in texels. */
export const EXPOSED_WOOD_SIZE = 1024;
/** Texels kept free inside every tile edge for filtering and mips. */
const TILE_INSET = 6;

/**
 * Atlas tiles as UV rectangles with v up. The texture clamps at its edges.
 * - `scar`: a weathered sapwood face, grain and drying checks along v.
 * - `deadwood`: silvered branch wood, grain along v, seamless across its width.
 * - `fracture`: a broken end, end grain and splinters around the tile center.
 * - `rot`: a dark decayed cavity, deepest at the tile center.
 * - `tornBark`: the cut through the bark, outer bark at the left to cambium at the right,
 *   seamless along v.
 */
export const EXPOSED_WOOD_TILES = Object.freeze({
  scar: Object.freeze({ u0: 0, v0: 0, u1: 0.5, v1: 1 }),
  deadwood: Object.freeze({ u0: 0.5, v0: 0, u1: 0.75, v1: 1 }),
  fracture: Object.freeze({ u0: 0.75, v0: 0.75, u1: 1, v1: 1 }),
  rot: Object.freeze({ u0: 0.75, v0: 0.5, u1: 1, v1: 0.75 }),
  tornBark: Object.freeze({ u0: 0.75, v0: 0, u1: 1, v1: 0.5 }),
});

/** Maps (s, t) in [0, 1] into the inset area of an atlas tile. */
export function exposedWoodUv(tile, s, t) {
  const { u0, v0, u1, v1 } = EXPOSED_WOOD_TILES[tile];
  const pad = TILE_INSET / EXPOSED_WOOD_SIZE;
  return [
    u0 + pad + Math.min(1, Math.max(0, s)) * (u1 - u0 - 2 * pad),
    v0 + pad + Math.min(1, Math.max(0, t)) * (v1 - v0 - 2 * pad),
  ];
}
