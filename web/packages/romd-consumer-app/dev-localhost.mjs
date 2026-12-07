import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';

const consumerRoot = fileURLToPath(new URL('.', import.meta.url));
const playerRoot = fileURLToPath(new URL('../romd-player-app', import.meta.url));
const privateDirectory = resolve(consumerRoot, '../../../.data/dev');

function httpsOrigin(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Supply an HTTPS origin for ${label}.`);
  }
  if (url.protocol !== 'https:' || url.href !== `${url.origin}/` || url.username || url.password)
    throw new Error(`Supply an HTTPS origin for ${label}, without a path, credentials or query.`);
  return url;
}

export function optionsFor(args) {
  const { values } = parseArgs({
    args,
    options: {
      server: {
        type: 'string',
      },
      'local-player': {
        type: 'boolean',
      },
      'no-browser': {
        type: 'boolean',
      },
      cert: {
        type: 'string',
      },
      key: {
        type: 'string',
      },
    },
  });
  return {
    consumer: httpsOrigin(values.server, '--server'),
    localPlayer: Boolean(values['local-player']),
    browser: !values['no-browser'],
    cert: values.cert ?? resolve(privateDirectory, 'localhost-tls/cert.pem'),
    key: values.key ?? resolve(privateDirectory, 'localhost-tls/key.pem'),
  };
}

async function response(url) {
  const result = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!result.ok) throw new Error(`${url} returned HTTP ${result.status}.`);
  return result;
}

export function playerHeaders(headers, consumer) {
  const security = {};
  for (const name of [
    'Content-Security-Policy',
    'X-Content-Type-Options',
    'Referrer-Policy',
    'Permissions-Policy',
  ]) {
    security[name] = headers.get(name);
    if (!security[name]) throw new Error(`The deployed player is missing its ${name} header.`);
  }
  const directives = security['Content-Security-Policy'].split(';').map((part) => part.trim());
  const parent = directives.findIndex((d) => d.startsWith('frame-ancestors '));
  const connect = directives.findIndex((d) => d.startsWith('connect-src '));
  if (!directives[parent]?.split(/\s+/).includes(consumer.origin) || connect < 0)
    throw new Error('The deployed player CSP must allow the consumer and define connect-src.');
  directives[parent] = `frame-ancestors ${portal.origin}`;
  directives[connect] += ` wss://${localPlayerUrl.host}`;
  security['Content-Security-Policy'] = directives.join('; ');
  return security;
}

async function discoverPlayer(consumer) {
  const playback = await (await response(new URL('/api/playback/config', consumer))).json();
  const player = httpsOrigin(playback.playerOrigin, 'the configured player');
  if (player.origin === consumer.origin) throw new Error('The player needs its own origin.');
  const [config, page] = await Promise.all([
    response(new URL('/player-config.json', player)).then((r) => r.json()),
    response(player),
  ]);
  await page.body?.cancel();
  if (
    !Array.isArray(config.allowedParents) ||
    !config.allowedParents.includes(consumer.origin) ||
    config.emulatorJs?.source !== 'cdn' ||
    typeof config.emulatorJs.dataPath !== 'string' ||
    !Array.isArray(config.cores) ||
    !config.cores.length
  )
    throw new Error(
      'The deployed player must advertise this consumer parent, CDN assets and cores.',
    );
  return {
    config,
    headers: playerHeaders(page.headers, consumer),
  };
}

const portal = new URL('https://localhost:5174');
const localPlayerUrl = new URL('https://localhost:5175');

async function run({ consumer, localPlayer, browser, cert, key }) {
  const [certificate, privateKey] = await Promise.all([
    readFile(cert),
    readFile(key),
  ]).catch((error) => {
    throw new Error(
      `Cannot read the localhost TLS files (${error.message}). See web/docs/development.md for setup.`,
    );
  });
  if (!new X509Certificate(certificate).checkHost('localhost'))
    throw new Error('The development certificate must cover localhost.');

  const https = {
    cert: certificate,
    key: privateKey,
  };
  const servers = [];
  async function serve(root, url, extra) {
    const vite = await createServer({
      root,
      mode: 'connected',
      ...extra,
      server: {
        host: 'localhost',
        port: Number(url.port),
        strictPort: true,
        https,
        ...extra.server,
      },
    });
    servers.push(vite);
    await vite.listen();
  }
  try {
    if (localPlayer) {
      const { config, headers } = await discoverPlayer(consumer);
      process.env.ROMD_DEV_PLAYER_CONFIG = JSON.stringify({
        ...config,
        parent: portal.origin,
      });
      await serve(playerRoot, localPlayerUrl, {
        server: {
          headers,
        },
      });
    }
    await serve(consumerRoot, portal, {
      define: {
        'import.meta.env.ROMD_SERVER_ORIGIN': JSON.stringify(consumer.origin),
        'import.meta.env.ROMD_LOCAL_PLAYER_ORIGIN': JSON.stringify(
          localPlayer ? localPlayerUrl.origin : null,
        ),
      },
      server: {
        open: browser,
      },
    });
    process.stdout.write(`Consumer ready at ${portal.origin} using ${consumer.origin}\n`);
    await once(process, 'SIGTERM');
  } finally {
    await Promise.all(servers.map((server) => server.close()));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run(optionsFor(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`Consumer development: ${error.message}\n`);
    process.exitCode = 1;
  }
}
