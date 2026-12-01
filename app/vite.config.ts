import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Where `npm run dev:server` listens. */
const SERVER_URL = 'http://localhost:3001';

/** Every interface, so other devices reach it, and a fixed port: it fails when taken rather than moving on quietly. */
const LISTEN = { host: '0.0.0.0', port: 3000, strictPort: true };

/** What the server answers rather than the app, in development as in production. */
const PROXY = { '/graphql': SERVER_URL, '/api': SERVER_URL, '/mcp': SERVER_URL, '/healthz': SERVER_URL };

export default defineConfig({
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true, routeFileIgnorePattern: '\\.stories\\.' }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: { ...LISTEN, proxy: PROXY },
  preview: { ...LISTEN, proxy: PROXY },
});
