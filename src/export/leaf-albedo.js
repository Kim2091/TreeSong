/**
 * Leaf albedo for the GLB and USD exports.
 *
 * Foliage vertex colors scale the albedo map and can exceed 1, which glTF forbids and many engines
 * clamp. Exports move a per-tree scale from the vertex colors into the texture, so the colors fit
 * in [0, 1] and the texture still reads as that tree's albedo where vertex colors are ignored.
 */
const PERCENTILE = 0.98;

const TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Returns the per-channel scale `[r, g, b]` shared by the given foliage geometries. */
export function leafColorScale(geometries) {
  const arrays = geometries.map(g => g.attributes.color.array);
  const count = arrays.reduce((n, a) => n + a.length / 3, 0);
  if (!count) return [1, 1, 1];
  const values = new Float32Array(count);
  return [0, 1, 2].map((channel) => {
    let n = 0;
    for (const a of arrays) for (let i = channel; i < a.length; i += 3) values[n++] = a[i];
    values.sort();
    return Math.max(0.05, values[Math.floor((count - 1) * PERCENTILE)]);
  });
}

/** Returns foliage vertex colors divided by the scale and limited to 1. */
export function scaledLeafColors(colors, scale) {
  const out = new Float32Array(colors.length);
  for (let i = 0; i < colors.length; i++) out[i] = Math.min(1, colors[i] / scale[i % 3]);
  return out;
}

/** Multiplies an sRGB `{ width, height, data }` RGBA image by the scale in linear space. */
export function bakeLeafAlbedo(image, scale) {
  const luts = scale.map(s => Uint8Array.from(TO_LINEAR, (value) => {
    const v = Math.min(1, value * s);
    return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  }));
  const data = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) data[i + c] = luts[c][image.data[i + c]];
    data[i + 3] = 255;
  }
  return { width: image.width, height: image.height, data };
}
