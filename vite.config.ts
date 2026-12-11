import path from 'node:path';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: './',
  publicDir: 'public',
  plugins: [
    vue(),
    {
      name: 'pmbook-dev-csp',
      apply: 'serve',
      transformIndexHtml(html) {
        // The packaged app keeps its strict policy; Vite needs a local HMR websocket.
        return html.replace("connect-src 'self' https:;", "connect-src 'self' https: ws://127.0.0.1:*;");
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@core': path.resolve(__dirname, 'packages/core/src'),
    },
  },
  build: {
    outDir: 'build/dist',
    emptyOutDir: true,
    target: 'chrome130',
  },
});
