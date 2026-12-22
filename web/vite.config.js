import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const apiDir = fileURLToPath(new URL('../api', import.meta.url));
export default defineConfig(({ mode }) => {
  const apiPort = loadEnv(mode, apiDir, 'PORT').PORT || '4000';
  const apiProxy = { '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false } };
  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['pwa-192x192.svg', 'pwa-512x512.svg'],
        manifest: {
          name: 'Mkpochi Resources',
          short_name: 'Mkpochi',
          description: 'Mkpochi Resources company document workspace.',
          theme_color: '#f1e7df',
          background_color: '#f1e7df',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            { src: '/pwa-192x192.svg', sizes: '192x192', type: 'image/svg+xml', purpose: 'any maskable' },
            { src: '/pwa-512x512.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any maskable' }
          ]
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//]
        }
      })
    ],
    server: { proxy: apiProxy },
    preview: { proxy: apiProxy }
  };
});
