import { defineConfig } from 'vite';

// Relative base so the static build works on GitHub Pages, Netlify,
// Cloudflare Pages, Vercel or any plain file host without configuration.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
  worker: {
    format: 'es',
  },
});
