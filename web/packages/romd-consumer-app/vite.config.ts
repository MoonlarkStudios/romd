import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import { authCardStyles, portalTheme } from '../../config/portalTheme';
import { vendorChunks } from '../../config/vendorChunks';
import { consumerProxy } from './consumer-proxy.mjs';

const consumerApiOrigin = process.env.VITE_ROMD_CONSUMER_API_ORIGIN ?? 'http://localhost:5000';

// Only the opt-in demo needs cross-origin isolation for the threaded core.
const isolationHeaders =
  process.env.VITE_ROMD_PLAYER_DOLPHIN === 'true'
    ? {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      }
    : undefined;

export default defineConfig(({ mode }) => ({
  plugins: [
    portalTheme(),
    authCardStyles(),
    react(),
  ],
  preview: {
    headers: isolationHeaders,
  },
  server: {
    headers: isolationHeaders,
    // Allow the shared diagram directory alongside the default web workspace.
    fs: {
      allow: [
        searchForWorkspaceRoot(fileURLToPath(new URL('.', import.meta.url))),
        fileURLToPath(new URL('../../../reference-data/controls/diagrams', import.meta.url)),
      ],
    },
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
