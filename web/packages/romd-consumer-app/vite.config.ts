import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { authCardStyles, portalTheme } from '../../config/portalTheme';
import { vendorChunks } from '../../config/vendorChunks';
import { consumerProxy } from './consumer-proxy.mjs';

const consumerApiOrigin = process.env.VITE_ROMD_CONSUMER_API_ORIGIN ?? 'http://localhost:5000';

export default defineConfig(({ mode }) => ({
  plugins: [
    portalTheme(),
    authCardStyles(),
    react(),
  ],
  server: {
    port: 5174,
    strictPort: true,
    proxy: mode === 'connected' ? undefined : consumerProxy(consumerApiOrigin),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: vendorChunks,
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    include: [
      'src/**/*.test.{ts,tsx}',
    ],
    setupFiles: './src/test/setup.ts',
    testTimeout: 10000,
  },
}));
