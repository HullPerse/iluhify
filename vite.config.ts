import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Relative base so the static build works on GitHub Pages, Netlify,
// Cloudflare Pages, Vercel or any plain file host without configuration.
export default defineConfig({
  base: './',
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
  worker: {
    format: 'es',
  },
});
