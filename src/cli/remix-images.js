/**
 * Node image decoding for the Remix texture generator: bundled JPEG and PNG sources decoded to
 * RGBA bytes with the pure-JS jpeg-js and pngjs decoders.
 */
import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { createRemixTextureProvider } from '../export/remix-textures.js';
import { bakeLeafAlbedo } from '../export/leaf-albedo.js';

/** Decodes a JPEG or PNG file to `{ width, height, data }` with 8-bit RGBA data. */
export function decodeImageFile(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const png = PNG.sync.read(buf, { skipRescale: false });
    return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length) };
  }
  const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length) };
}

/** Returns JPEG bytes of a leaf color map baked with an export color scale. */
export function bakeLeafAlbedoFile(filePath, scale) {
  const { width, height, data } = bakeLeafAlbedo(decodeImageFile(filePath), scale);
  return new Uint8Array(jpeg.encode({ width, height, data: Buffer.from(data.buffer) }, 95).data);
}

/** Creates a Remix texture provider that reads sources from a `textures/` folder on disk. */
export function createNodeRemixTextureProvider(texturesDir) {
  return createRemixTextureProvider({
    loadImage: async src => decodeImageFile(path.join(texturesDir, src)),
  });
}
