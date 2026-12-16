import { existsSync } from 'node:fs';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { dolphinPackagePlugin } from './dolphinPackage';
import {
  createDevelopmentPlayerConfig,
  developmentPlayerConfigPlugin,
} from './src/devPlayerConfig';

export default defineConfig(({ mode }) => {
  const envDirectory = new URL('../..', import.meta.url).pathname;
  const remote =
    process.env.ROMD_DEV_PLAYER_CONFIG && JSON.parse(process.env.ROMD_DEV_PLAYER_CONFIG);
  const dolphin = process.env.VITE_ROMD_PLAYER_DOLPHIN === 'true';
  // Connected development keeps the server's approved core subset. Only
  // the local iframe can add the locally verified Dolphin package.
  const developmentConfig = createDevelopmentPlayerConfig(
    remote
      ? {
          VITE_ROMD_PLAYER_ALLOWED_PARENTS: remote.parent,
          VITE_ROMD_PLAYER_EMULATORJS_SOURCE: remote.emulatorJs.source,
          VITE_ROMD_PLAYER_EMULATORJS_DATA_PATH: remote.emulatorJs.dataPath,
          VITE_ROMD_PLAYER_DOLPHIN: dolphin ? 'true' : undefined,
          VITE_ROMD_PLAYER_CORES: [
            ...remote.cores,
            ...(dolphin
              ? [
                  'dolphin',
                ]
              : []),
          ].join(','),
        }
      : loadEnv(mode, envDirectory, 'VITE_ROMD_PLAYER_'),
  );
  if (existsSync(new URL('./public/shipweb/ready.json', import.meta.url))) {
    developmentConfig.shipWeb = true;
  }

  if (
    remote &&
    (remote.protocol !== developmentConfig.protocol ||
      remote.emulatorJs.version !== developmentConfig.emulatorJs.version ||
      Boolean(remote.shipWeb) !== Boolean(developmentConfig.shipWeb))
  ) {
    throw new Error(
      'The local player protocol, EmulatorJS pin, or ShipWeb assets differ from the server.',
    );
  }

  return {
    plugins: [
      developmentPlayerConfigPlugin(developmentConfig),
      developmentConfig.dolphin && dolphinPackagePlugin(),
    ],
    resolve: {
      alias: {
        '@romd/player-protocol': new URL('../romd-player-protocol/src/index.ts', import.meta.url)
          .pathname,
      },
    },
    server: {
      headers: developmentConfig.dolphin
        ? {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'credentialless',
            'Cross-Origin-Resource-Policy': 'cross-origin',
          }
        : undefined,
      port: 5175,
      strictPort: true,
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
    test: {
      globals: true,
      environment: 'jsdom',
      include: [
        'src/**/*.test.ts',
      ],
      testTimeout: 10000,
    },
  };
});
