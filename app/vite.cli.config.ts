// The core of the console program herplan-cli (1.0): one script with the program's own code of reading, writing
// and checking projects, run by the program's embedded JavaScript engine (crates/herplan-cli).

import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_BUILD__: JSON.stringify(process.env.HERPLAN_BUILD ?? ''),
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  clearScreen: false,
  logLevel: 'warn',
  server: { fs: { allow: ['..'] } },
  build: {
    target: 'es2020',
    outDir: 'dist-cli',
    emptyOutDir: true,
    minify: true,
    copyPublicDir: false,
    lib: {
      entry: 'src/cli/core.ts',
      formats: ['iife'],
      name: 'herplanCliBundle',
      fileName: () => 'herplan-core.js',
    },
  },
});
