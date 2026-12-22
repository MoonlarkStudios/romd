import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import pin from '../../tools/emulatorjs/pin.json';
import { dolphinLab } from './dolphinLab';
import { dolphinPackagePlugin } from './dolphinPackage';
import {
  createDevelopmentPlayerConfig,
  developmentPlayerConfigPlugin,
} from './src/devPlayerConfig';

export default defineConfig(({ mode, command, isPreview }) => {
  const lab = process.env.ROMD_DOLPHIN_LAB;
  if (lab && (command !== 'serve' || isPreview || mode !== 'development')) {
    throw new Error('The local Dolphin lab requires the development server.');
  }
  if (lab && process.env.ROMD_DOLPHIN_PACKAGE) {
    throw new Error('Select one Dolphin package source.');
  }
  const envDirectory = new URL('../..', import.meta.url);
  if (lab) {
    const path = relative(realpathSync(envDirectory), realpathSync(lab));
    if (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)) {
      throw new Error('Keep the Dolphin lab outside the web workspace.');
    }
  }
  const remote =
    process.env.ROMD_DEV_PLAYER_CONFIG && JSON.parse(process.env.ROMD_DEV_PLAYER_CONFIG);
  if (
    remote &&
    Object.hasOwn(remote, 'dolphinRustEnabled') &&
    (typeof remote.dolphinRustEnabled !== 'boolean' || !remote.cores.includes('dolphin'))
  ) {
    throw new Error('Invalid Dolphin compiler setting from the connected player.');
  }
  const env = remote
    ? {
        VITE_ROMD_PLAYER_ALLOWED_PARENTS: remote.parent,
        VITE_ROMD_PLAYER_EMULATORJS_SOURCE: remote.emulatorJs.source,
        VITE_ROMD_PLAYER_EMULATORJS_DATA_PATH: remote.emulatorJs.dataPath,
        VITE_ROMD_PLAYER_CORES: remote.cores.join(','),
        VITE_ROMD_PLAYER_DOLPHIN_RUST_ENABLED:
          remote.dolphinRustEnabled === true ? 'true' : 'false',
      }
    : loadEnv(mode, fileURLToPath(envDirectory), 'VITE_ROMD_PLAYER_');
  const dolphin = dolphinPackagePlugin(
    fileURLToPath(new URL(`tools/emulatorjs/dolphin/${pin.dolphin.version}/`, envDirectory)),
    pin,
    process.env.ROMD_DOLPHIN_PACKAGE,
  );
  if (lab && !dolphin) {
    throw new Error('Stage the approved release before enabling the Dolphin lab.');
  }
  const developmentConfig = createDevelopmentPlayerConfig(env, {
    dolphinInstalled: Boolean(dolphin),
    lab: Boolean(lab),
  });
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

  // Only a release build can supply a public, full Git object ID.
  const revision = command === 'build' ? process.env.ROMD_SOURCE_REVISION : undefined;
  return {
    define: {
      __ROMD_PLAYER_REVISION__: JSON.stringify(
        revision && /^[0-9a-f]{40}$/.test(revision) ? revision : null,
      ),
    },
    plugins: [
      developmentPlayerConfigPlugin(developmentConfig),
      lab ? dolphinLab(lab, pin) : undefined,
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
