import { defineConfig } from 'vitest/config';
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
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    testTimeout: 20000,
  },
});
