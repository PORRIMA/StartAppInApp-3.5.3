import { defineConfig } from 'vite';

// Dev-сервер слушает 0.0.0.0 и разрешает любой Host,
// чтобы live-preview-прокси Arena мог подключиться.
export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: true,
    allowedHosts: true,
  },
  build: {
    target: 'es2022',
  },
});
