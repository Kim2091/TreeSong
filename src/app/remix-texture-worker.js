/**
 * Module worker that builds Remix DDS textures off the main thread.
 * Request: `{ id, fileName, baseUrl }`, where `baseUrl` is the absolute URL of the bundled
 * `textures/` folder. Reply: `{ id, files: { [fileName]: Uint8Array } }` or `{ id, error }`.
 */
import { buildRemixTextureJob } from '../export/remix-textures.js';
import { decodeImageUrl } from './remix-image-decode.js';

self.onmessage = async (event) => {
  const { id, fileName, baseUrl } = event.data;
  try {
    const files = await buildRemixTextureJob(fileName, src => decodeImageUrl(new URL(src, baseUrl).href));
    self.postMessage({ id, files }, Object.values(files).map(b => b.buffer));
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
