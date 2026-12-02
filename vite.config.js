import { defineConfig } from 'vite';

// Vite es opcional. El servidor único (node server.js) ya sirve la app y el WebSocket.
// Este config solo facilita recarga en caliente durante el desarrollo del frontend.
export default defineConfig({
  server: {
    host: true,
    port: 5174,
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:5173',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
