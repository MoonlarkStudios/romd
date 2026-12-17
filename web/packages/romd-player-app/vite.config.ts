import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import pin from '../../tools/emulatorjs/pin.json';
import { dolphinPackagePlugin } from './dolphinPackage';
import {
  createDevelopmentPlayerConfig,
  developmentPlayerConfigPlugin,
} from './src/devPlayerConfig';

export default defineConfig(({ mode }) => {
  const envDirectory = new URL('../..', import.meta.url);
  const remote =
    process.env.ROMD_DEV_PLAYER_CONFIG && JSON.parse(process.env.ROMD_DEV_PLAYER_CONFIG);
  const env = remote
    ? {
        VITE_ROMD_PLAYER_ALLOWED_PARENTS: remote.parent,
        VITE_ROMD_PLAYER_EMULATORJS_SOURCE: remote.emulatorJs.source,
        VITE_ROMD_PLAYER_EMULATORJS_DATA_PATH: remote.emulatorJs.dataPath,
        VITE_ROMD_PLAYER_CORES: remote.cores.join(','),
      }
    : loadEnv(mode, fileURLToPath(envDirectory), 'VITE_ROMD_PLAYER_');
  const developmentConfig = createDevelopmentPlayerConfig(env);
  const dolphin = dolphinPackagePlugin(
    fileURLToPath(new URL(`tools/emulatorjs/dolphin/${pin.dolphin.version}/`, envDirectory)),
    pin,
    process.env.ROMD_DOLPHIN_PACKAGE,
  );
  if (!dolphin && developmentConfig.cores.includes('dolphin')) {
    if (env.VITE_ROMD_PLAYER_CORES?.trim()) {
      throw new Error('The configured Dolphin core requires its matching player package.');
    }
    developmentConfig.cores = developmentConfig.cores.filter((core) => core !== 'dolphin');
  }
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
      dolphin,
    ],
    resolve: {
      alias: {
        '@romd/player-protocol': new URL('../romd-player-protocol/src/index.ts', import.meta.url)
          .pathname,
      },
    },
    server: {
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      },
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
