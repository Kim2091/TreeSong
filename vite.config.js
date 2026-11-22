import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// The deployed site redistributes three.js and the textures, so it carries their notices.
const NOTICE_FILES = ['LICENSE', 'ASSETS.md', 'THIRD_PARTY_NOTICES.md', 'LICENSES/CC0-1.0.txt'];

const shipNotices = {
  name: 'ship-notices',
  apply: 'build',
  generateBundle() {
    for (const fileName of NOTICE_FILES) {
      this.emitFile({ type: 'asset', fileName, source: readFileSync(new URL(fileName, import.meta.url), 'utf8') });
    }
  },
};

export default defineConfig({
  root: '.',
  // Relative URLs let the build run from a project page such as /TreeSong/.
  base: './',
  publicDir: 'public',
  plugins: [shipNotices],
  server: {
    port: 5175,
    open: false,
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
});
