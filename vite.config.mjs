import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(import.meta.dirname, 'desktop/renderer'),
  base: './',
  server: { fs: { allow: [resolve(import.meta.dirname, '..')] } },
  plugins: [{
    name: 'dev-csp-for-vite',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        "style-src 'self'; img-src 'self' data:; connect-src 'none';",
        "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:5178;",
      );
    },
  }],
  build: {
    outDir: resolve(import.meta.dirname, 'desktop/dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'desktop/renderer/index.html'),
        drawer: resolve(import.meta.dirname, 'desktop/renderer/drawer.html'),
      },
    },
  },
});
