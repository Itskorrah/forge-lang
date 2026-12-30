import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

const coreSrc = resolve(__dirname, '../../packages/core/src');

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@forge\/core$/, replacement: resolve(coreSrc, 'index.ts') },
      { find: /^@forge\/core\/(.*)\.js$/, replacement: `${coreSrc}/$1.ts` },
      { find: /^@forge\/core\/(.*)$/, replacement: `${coreSrc}/$1` },
    ],
  },
  worker: {
    format: 'es',
  },
  server: {
    fs: {
      allow: [resolve(__dirname, '../..')],
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
