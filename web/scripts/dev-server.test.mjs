import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backendPath, consumerProxy } from '../packages/romd-consumer-app/consumer-proxy.mjs';
import { optionsFor, playerHeaders } from '../packages/romd-consumer-app/dev-localhost.mjs';

test('one server URL selects the deployed player by default and accepts a non-default HTTPS port', () => {
  const options = optionsFor([
    '--server',
    'https://consumer.example:9443/',
  ]);
  assert.equal(options.consumer.origin, 'https://consumer.example:9443');
  assert.equal(options.localPlayer, false);
  assert.equal(options.browser, true);
  assert.match(options.cert, /localhost-tls[/\\]cert\.pem$/);
  const local = optionsFor([
    '--server=https://consumer.example',
    '--local-player',
    '--no-browser',
  ]);
  assert.equal(local.localPlayer, true);
  assert.equal(local.browser, false);
  for (const invalid of [
    'http://consumer.example',
    'https://consumer.example/api',
    'https://user@consumer.example',
    'https://consumer.example/?x=1',
  ]) {
    assert.throws(
      () =>
        optionsFor([
          '--server',
          invalid,
        ]),
      /HTTPS origin/,
    );
  }
  assert.throws(
    () =>
      optionsFor([
        '--local-player',
      ]),
    /--server/,
  );
});

test('the local stack forwards only backend paths and preserves the portal host', () => {
  const target = 'http://localhost:5002';
  assert.deepEqual(consumerProxy(target)[backendPath.source], {
    target,
    secure: false,
    changeOrigin: false,
  });
  for (const path of [
    '/.well-known/openid-configuration',
    '/connect/token',
    '/api?test',
    '/artwork/1',
    '/media/1',
    '/delivery/1',
    '/health/ready',
    '/vfs',
  ])
    assert.match(path, backendPath);
  for (const path of [
    '/auth/callback',
    '/library',
    '/@vite/client',
    '/apiary',
  ])
    assert.doesNotMatch(path, backendPath);
});

test('local player framing and hot reload use the loopback origins', () => {
  const consumer = new URL('https://portal.example:8000');
  const headers = new Headers({
    'Content-Security-Policy':
      "connect-src 'self'; frame-ancestors https://portal.example:8000 https://second.example",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=()',
  });
  assert.deepEqual(playerHeaders(headers, consumer), {
    'Content-Security-Policy':
      "connect-src 'self' wss://localhost:5175; frame-ancestors https://localhost:5174",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=()',
  });
  assert.throws(() => playerHeaders(headers, new URL('https://other.example')), /CSP/);
  headers.delete('Permissions-Policy');
  assert.throws(() => playerHeaders(headers, consumer), /Permissions-Policy/);
});
