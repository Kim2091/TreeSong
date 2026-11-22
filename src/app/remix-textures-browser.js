/**
 * Browser texture provider for the Remix export. Builds DDS files in a module worker and falls
 * back to the main thread, yielding before each file, when workers are unavailable.
 */
import { buildRemixTextureJob, createRemixTextureProvider } from '../export/remix-textures.js';
import { decodeImageUrl } from './remix-image-decode.js';

const texturesBaseUrl = () => new URL('./textures/', document.baseURI).href;

function startWorker() {
  try {
    return new Worker(new URL('./remix-texture-worker.js', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

/** Creates the session-wide provider; built files stay cached until the page reloads. */
export function createBrowserRemixTextureProvider() {
  let worker;
  let nextId = 1;
  const pending = new Map();

  const failWorker = (message) => {
    worker?.terminate();
    worker = null;
    for (const { reject } of pending.values()) reject(new Error(message));
    pending.clear();
  };

  const getWorker = () => {
    if (worker === undefined) {
      worker = startWorker();
      if (worker) {
        worker.onmessage = ({ data }) => {
          const req = pending.get(data.id);
          if (!req) return;
          pending.delete(data.id);
          if (data.error) req.reject(new Error(data.error));
          else req.resolve(data.files);
        };
        worker.onerror = (event) => {
          event.preventDefault?.();
          failWorker('worker-failed');
        };
      }
    }
    return worker;
  };

  const onMainThread = async (fileName) => {
    await new Promise(resolve => setTimeout(resolve, 0));
    return buildRemixTextureJob(fileName, src => decodeImageUrl(new URL(src, texturesBaseUrl()).href));
  };

  const buildFiles = async (fileName) => {
    const w = getWorker();
    if (!w) return onMainThread(fileName);
    const id = nextId++;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        w.postMessage({ id, fileName, baseUrl: texturesBaseUrl() });
      });
    } catch (err) {
      // A worker that cannot start (no module worker support) is replaced by the main thread.
      if (err.message === 'worker-failed') return onMainThread(fileName);
      throw err;
    }
  };

  return createRemixTextureProvider({ buildFiles });
}
