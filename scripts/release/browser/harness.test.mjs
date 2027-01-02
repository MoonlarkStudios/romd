import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { assetResponseFailure, Diagnostics, requiredResource } from './diagnostics.mjs';
import { cartridge, crc32, fixture } from './fixture.mjs';
import { ensureFixture, installFault, qualifyBrowser } from './run.mjs';
import { hash } from './diagnostics.mjs';
import { assertPersistedState, persistenceKeys } from './persistence.mjs';
import { verifyDeliveredAssets } from './dolphin.mjs';

const origins = { admin: 'https://admin.example.test', consumer: 'https://console.example.test', player: 'https://play.example.test' };
const request = (type, path) => ({ resourceType: () => type, url: () => origins.admin + path });
const response = (type, path, status, contentType) => ({ request: () => request(type, path),
  status: () => status, headers: () => ({ 'content-type': contentType }) });
const pageResult = (items, nextCursor = null) => ({ items, nextCursor, hasNextPage: nextCursor !== null });

test('missing scripts, SPA fallback scripts and broken runtime/config requests fail', () => {
  assert.equal(assetResponseFailure(response('script', '/assets/app.js', 503, 'text/plain')), 'required-response-failed');
  assert.equal(assetResponseFailure(response('script', '/assets/app.js', 200, 'text/html')), 'script-content-type');
  assert.equal(assetResponseFailure(response('script', '/loader.js', 302, 'text/html')), null);
  assert.equal(assetResponseFailure(response('script', '/loader.js', 200, 'text/javascript')), null);
  for (const path of ['/player-config.json', '/api/playback/config', '/delivery/content/secret-grant', '/cores/fceumm-wasm.data']) {
    assert.equal(requiredResource(request('fetch', path)), true);
    assert.equal(assetResponseFailure(response('fetch', path, 404, 'application/json')), 'required-response-failed');
  }
});

test('rehearsal binds the served compiler bytes and headers to an authenticated manifest', async () => {
  const origin = origins.player;
  const files = { 'worker.wasm': hash('compiler'), 'present.js': hash('presenter') };
  const manifest = JSON.stringify({ version: '1', files });
  const check = async ({ isolated = true, wasm = 'compiler', mime = 'application/wasm',
    entry = '<html>', entrySha256 = hash('<html>'), cache = 'no-store', playingUrl = origin + '/?v=' + entrySha256,
    corp = 'same-origin', digest = hash(manifest), required = Object.keys(files) } = {}) => {
    const fetch = async (path, options) => {
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(options.mode, 'same-origin');
      if (path === '/?v=' + entrySha256) {
        return new Response(entry, { headers: { 'Content-Type': 'text/html', 'Cache-Control': cache } });
      }
      const name = path.split('/').at(-1);
      const assets = {
        'manifest.json': [manifest, 'application/json'],
        'worker.wasm': [wasm, mime],
        'present.js': ['presenter', 'text/javascript'],
      };
      const [body, type] = assets[name];
      return new Response(body, { headers: { 'Content-Type': type, 'Cross-Origin-Resource-Policy': corp } });
    };
    const fn = runInNewContext('(' + verifyDeliveredAssets + ')', {
      location: { origin }, crossOriginIsolated: isolated, fetch, AbortSignal, crypto, TextDecoder,
    });
    return fn({ origin, playingUrl, entrySha256, version: '1', manifestSha256: digest, required });
  };
  assert.equal(await check({}), 2);
  await assert.rejects(check({ entrySha256: null }), /entry digest/);
  await assert.rejects(check({ playingUrl: origin + '/' }), /playing frame/);
  await assert.rejects(check({ playingUrl: origin + '/?v=' + hash('old') }), /playing frame/);
  await assert.rejects(check({ entry: '<old>' }), /stale/);
  await assert.rejects(check({ cache: 'public, max-age=120' }), /cacheable/);
  await assert.rejects(check({ isolated: false }), /isolation/);
  await assert.rejects(check({ corp: 'cross-origin' }), /isolation/);
  await assert.rejects(check({ mime: 'text/html' }), /MIME/);
  await assert.rejects(check({ wasm: 'other' }), /digest/);
  await assert.rejects(check({ digest: hash('another') }), /digest/);
  await assert.rejects(check({ required: ['missing.js'] }), /Incomplete/);
});

test('handshake and startup events alone cannot claim browser qualification', () => {
  const diagnostic = new Diagnostics(origins);
  for (const event of [{ type: 'hello', protocol: 2 }, { type: 'event', event: 'ready' }, { type: 'event', event: 'game-started' }]) {
    diagnostic.protocol(event, origins.player);
  }
  assert.equal(diagnostic.checks.playerHandshake, true);
  assert.equal(diagnostic.result(), false);
  for (const key of ['adminCallback', 'adminAuthenticatedView', 'adminDeploymentVersion', 'consumerCallback',
    'consumerAuthenticatedView', 'consumerPlaying', 'playerBodyPlaying']) {
    diagnostic.checks[key] = true;
  }
  assert.equal(diagnostic.result(), false);
  diagnostic.checks.gameCubePackage = true;
  assert.equal(diagnostic.result(), true);
  diagnostic.record('unhandled-browser-error', {}, true);
  assert.equal(diagnostic.result(), false);
});

test('a different frame cannot satisfy the isolated player handshake', () => {
  const diagnostic = new Diagnostics(origins);
  diagnostic.protocol({ type: 'hello', protocol: 2 }, origins.consumer);
  assert.equal(diagnostic.checks.playerHandshake, undefined);
  diagnostic.protocol({ type: 'hello', protocol: 99 }, origins.player);
  assert.equal(diagnostic.checks.playerHandshake, undefined);
});

test('broken portal and actual loader fault injection use failing HTTP responses', async () => {
  for (const injectFault of ['portal-asset', 'player-startup']) {
    const routes = [];
    await installFault({ route: async (pattern, callback) => routes.push({ pattern, callback }) }, {
      adminOrigin: origins.admin, injectFault,
    });
    assert.equal(routes.length, 1);
    let fulfilled;
    await routes[0].callback({ fulfill: async (value) => { fulfilled = value; } });
    assert.equal(fulfilled.status, 503);
    if (injectFault === 'player-startup') assert.match('https://cdn.example/data/loader.js', routes[0].pattern);
  }
});

test('failure evidence persists and never includes credential, OAuth or signed-delivery payloads', async (context) => {
  const work = await mkdtemp(join(tmpdir(), 'romd-browser-diagnostics-'));
  context.after(() => rm(work, { recursive: true, force: true }));
  const secrets = ['private-password', 'private-access-token', 'private-oauth-code', 'private-content-grant'];
  const passed = await qualifyBrowser({ adminOrigin: origins.admin, consumerOrigin: origins.consumer,
    playerOrigin: origins.player, evidenceDir: join(work, 'new-run'),
    hostAddress: '127.23.42.8', certificateSpki: 'a'.repeat(43) + '=', password: secrets[0] }, {
    launch: async () => { throw new Error(secrets.join(' ')); },
  });
  assert.equal(passed, false);
  const evidence = await readFile(join(work, 'new-run/browser-diagnostics.json'), 'utf8');
  for (const secret of secrets) assert.ok(!evidence.includes(secret));
  assert.equal(JSON.parse(evidence).records[0].stage, 'launch-browser');
  const diagnostic = new Diagnostics(origins);
  diagnostic.resourceFailure('required-response-failed', `https://user:${secrets[0]}@console.example.test/delivery/content/${secrets[3]}?code=${secrets[2]}`);
  for (const secret of secrets) assert.ok(!JSON.stringify(diagnostic.summary()).includes(secret));
});

test('synthetic fixture is original valid NROM with deterministic hashes and vectors', () => {
  assert.equal(crc32(Buffer.from('123456789')), 'cbf43926');
  const rom = cartridge();
  assert.deepEqual([...rom.subarray(0, 6)], [0x4e, 0x45, 0x53, 0x1a, 1, 1]);
  assert.equal(rom.length, 16 + 16 * 1024 + 8 * 1024);
  assert.equal(rom.readUInt16LE(16 + 0x3ffc), 0x8000);
  assert.match(fixture().dat.toString(), new RegExp(`crc="${crc32(rom)}"`));
  assert.equal(fixture().sha256, fixture().sha256);
});

test('restart/restore refuses missing fixtures and never recreates them', async () => {
  const requests = [];
  const page = { evaluate: async (_evaluate, { path, options }) => {
    requests.push({ path, options });
    return { status: 200, json: new URL(path, origins.admin).pathname === '/api/libraries' ? pageResult([]) : { id: 'persisted-admin' } };
  } };
  await assert.rejects(ensureFixture(page, { allowProvision: false, expectedState: {} }), /Persisted synthetic library is missing/);
  assert.equal(requests.filter(({ options }) => options.method === 'POST' || options.method === 'PUT').length, 0);
});

test('restart/restore refuses a reset account or recreated library despite matching names', async () => {
  const page = { evaluate: async (_evaluate, { path }) => ({ status: 200,
    json: new URL(path, origins.admin).pathname === '/api/libraries'
      ? pageResult([{ id: 'new-library', name: 'ROMD Browser Qualification' }]) : { id: 'new-admin' },
  }) };
  await assert.rejects(ensureFixture(page, { allowProvision: false,
    expectedState: { librarySha256: hash('original-library'), adminUserSha256: hash('original-admin') },
  }), /identity changed/);
});

test('restart/restore finds a persisted fixture on a later Page and reads the canonical self resource', async () => {
  const requests = [];
  const expectedState = { librarySha256: hash('persisted-library'), adminUserSha256: hash('persisted-admin') };
  const page = { evaluate: async (_evaluate, { path, options }) => {
    requests.push({ path, options });
    const url = new URL(path, origins.admin);
    assert.equal(options.method ?? 'GET', 'GET');
    if (url.pathname === '/api/me') return { status: 200, json: { id: 'persisted-admin' } };
    assert.equal(url.pathname, '/api/libraries');
    assert.equal(url.searchParams.get('limit'), '100');
    if (!url.searchParams.has('cursor')) return { status: 200, json: pageResult([], 'opaque+/= cursor') };
    assert.equal(url.searchParams.get('cursor'), 'opaque+/= cursor');
    return { status: 200, json: pageResult([{ id: 'persisted-library', name: 'ROMD Browser Qualification' }]) };
  } };
  assert.deepEqual(await ensureFixture(page, { allowProvision: false, expectedState }), expectedState);
  assert.equal(requests.length, 3);
});

test('restart/restore refuses duplicate fixture names discovered after the first Page', async () => {
  const requests = [];
  const page = { evaluate: async (_evaluate, { path, options }) => {
    requests.push({ path, options });
    const url = new URL(path, origins.admin);
    return { status: 200, json: url.pathname === '/api/libraries'
      ? pageResult([{ id: url.searchParams.has('cursor') ? 'second' : 'first', name: 'ROMD Browser Qualification' }],
        url.searchParams.has('cursor') ? null : 'next') : { id: 'persisted-admin' } };
  } };
  await assert.rejects(ensureFixture(page, { allowProvision: false, expectedState: {} }), /missing or ambiguous/);
  assert.equal(requests.filter(({ path }) => new URL(path, origins.admin).pathname === '/api/libraries').length, 2);
  assert.ok(requests.every(({ options }) => (options.method ?? 'GET') === 'GET'));
});

test('invalid or repeated fixture Pages fail closed before provisioning or accepting partial identity', async () => {
  const target = { id: 'persisted-library', name: 'ROMD Browser Qualification' };
  for (const pages of [
    [{ items: [target], hasNextPage: true, nextCursor: null }],
    [{ items: [target], hasNextPage: false, nextCursor: 'unexpected' }],
    [{ items: [target], hasNextPage: 'false', nextCursor: null }],
    [{ items: null, hasNextPage: false, nextCursor: null }],
    [pageResult([target], 'repeat'), pageResult([], 'repeat')],
  ]) {
    const requests = [];
    const page = { evaluate: async (_evaluate, { path, options }) => {
      requests.push({ path, options });
      assert.equal(new URL(path, origins.admin).pathname, '/api/libraries');
      return { status: 200, json: pages.shift() };
    } };
    await assert.rejects(ensureFixture(page, { allowProvision: true }), /page|cursor|continuation/i);
    assert.ok(requests.every(({ options }) => (options.method ?? 'GET') === 'GET'));
  }
});

test('fresh provisioning finds the reference system on a later Page before importing', async () => {
  const requests = [];
  const page = { evaluate: async (_evaluate, { path, options }) => {
    requests.push({ path, options });
    const url = new URL(path, origins.admin);
    if ((options.method ?? 'GET') !== 'GET') throw new Error('Stop after the reference system lookup');
    if (url.pathname === '/api/me') return { status: 200, json: { id: 'fresh-admin' } };
    if (url.pathname === '/api/libraries') return { status: 200, json: pageResult([]) };
    assert.equal(url.pathname, '/api/systems');
    assert.equal(url.searchParams.get('limit'), '100');
    return { status: 200, json: url.searchParams.has('cursor')
      ? pageResult([{ key: 'nes', name: 'Nintendo Entertainment System' }])
      : pageResult([{ key: 'gc', name: 'Nintendo GameCube' }], 'next') };
  } };
  await assert.rejects(ensureFixture(page, { allowProvision: true }), /Stop after the reference system lookup/);
  const upload = new URL(requests.at(-1).path, origins.admin);
  assert.equal(upload.pathname, '/api/upload/dat');
  assert.equal(upload.searchParams.get('systemKey'), 'nes');
  assert.equal(requests.filter(({ path }) => new URL(path, origins.admin).pathname === '/api/systems').length, 2);
});

test('fresh setup grants library access and promotes it only when another library starts', async () => {
  for (const firstGrant of [true, false]) {
    const actions = [];
    let signedInAgain = false;
    const page = { evaluate: async (_evaluate, { path, options }) => {
      const url = new URL(path, origins.admin);
      const method = options.method ?? 'GET';
      if (url.pathname === '/api/me') return { status: 200, json: { id: 'admin' } };
      if (url.pathname === '/api/systems') return { status: 200, json: pageResult([{ key: 'nes' }]) };
      if (url.pathname.startsWith('/api/upload/')) return { status: 202, json: { jobId: 'job' } };
      if (path === '/api/jobs/job') return { status: 200, json: { isTerminal: true, datsSucceeded: 1, romsIngested: 1 } };
      if (url.pathname === '/api/libraries') return method === 'GET'
        ? { status: 200, json: pageResult([]) } : { status: 201, json: { id: 'fixture' } };
      if (path === '/api/libraries/fixture/materialize') return { status: 202 };
      if (path === '/api/libraries/fixture') return {
        status: 200, json: { lastMaterializedAt: 'now', needsMaterialization: false, itemCount: 1 },
      };
      assert.equal(path, '/api/users/admin/library-access');
      if (method === 'GET') return { status: 200, json: { revision: 'before' } };
      assert.equal(method, 'PATCH');
      assert.equal(options.headers['If-Match'], signedInAgain ? '"after-add"' : '"before"');
      assert.equal(options.json.libraryId, 'fixture');
      actions.push(options.json.action);
      return { status: 200, json: { revision: 'after-add',
        memberships: [{ libraryId: 'fixture', isStarting: firstGrant || signedInAgain }] } };
    } };
    await ensureFixture(page, { allowProvision: true }, async () => {
      assert.deepEqual(actions, ['Add']);
      signedInAgain = true;
      return page;
    });
    assert.deepEqual(actions, firstGrant ? ['Add'] : ['Add', 'SetStarting']);
  }
});

test('a failed later fixture Page cannot be mistaken for a fresh deployment', async () => {
  const requests = [];
  const page = { evaluate: async (_evaluate, { path, options }) => {
    requests.push({ path, options });
    const url = new URL(path, origins.admin);
    assert.equal(url.pathname, '/api/libraries');
    return url.searchParams.has('cursor') ? { status: 503, json: { code: 'Unavailable' } }
      : { status: 200, json: pageResult([], 'next') };
  } };
  await assert.rejects(ensureFixture(page, { allowProvision: true }), /Fixture API failed \(503\)/);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ options }) => (options.method ?? 'GET') === 'GET'));
});

test('browser sign-in observes canonical admin and consumer self responses before authenticated views', async (context) => {
  const work = await mkdtemp(join(tmpdir(), 'romd-browser-auth-'));
  context.after(() => rm(work, { recursive: true, force: true }));
  const authenticatedPaths = [];
  const authenticatedControls = [];
  let settingsOpened = false;
  let deploymentVersionObserved = false;
  let wakeLockApproved = false;
  let count = 0;
  const newPage = () => {
    const origin = count++ === 0 ? origins.admin : origins.consumer;
    let navigated;
    const frame = { url: () => `${origin}/auth/callback?code=private-code` };
    return {
      on: (event, listener) => { if (event === 'framenavigated') navigated = listener; },
      removeListener: () => {},
      mainFrame: () => frame,
      goto: async () => {}, close: async () => {},
      getByText: (text, options) => ({
        waitFor: async () => {
          assert.equal(origin, origins.admin);
          assert.equal(settingsOpened, true);
          assert.equal(text, 'Version v0.4.0');
          assert.equal(options.exact, true);
          deploymentVersionObserved = true;
        },
      }),
      getByRole: (role, options) => ({
        click: async () => {
          if (role === 'link') {
            assert.equal(origin, origins.admin);
            assert.deepEqual(options, { name: 'Settings', exact: true });
            settingsOpened = true;
          } else {
            navigated(frame);
          }
        },
        waitFor: async () => {
          assert.equal(role, 'button');
          assert.equal(options.name, origin === origins.admin ? 'User menu' : 'Account');
          assert.equal(options.exact, true);
          authenticatedControls.push(origin);
        },
      }),
      getByLabel: () => ({ fill: async () => {} }),
      waitForURL: async () => {},
      waitForResponse: async (predicate) => {
        const reply = (path) => ({ url: () => origin + path, status: () => 200 });
        assert.equal(predicate(reply('/api/me')), true);
        assert.equal(predicate(reply('/api/auth/me')), false);
        assert.equal(predicate({ url: () => origins.player + '/api/me', status: () => 200 }), false);
        authenticatedPaths.push(origin + '/api/me');
      },
      evaluate: async (_evaluate, argument) => {
        if (origin === origins.consumer) throw new Error('Stop after actual sign-in orchestration');
        const url = new URL(argument.path, origin);
        return { status: 200, json: url.pathname === '/api/libraries'
          ? pageResult([{ id: 'library', name: 'ROMD Browser Qualification' }]) : { id: 'admin' } };
      },
    };
  };
  const browserContext = { setDefaultTimeout: () => {}, exposeBinding: async () => {}, addInitScript: async () => {},
    newCDPSession: async () => ({
      send: async (method, parameters) => {
        if (method === 'Target.getTargetInfo') return { targetInfo: { browserContextId: 'disposable-context' } };
        assert.equal(method, 'Browser.setPermission');
        wakeLockApproved = true;
        assert.deepEqual(parameters, {
          permission: { name: 'screen-wake-lock' }, setting: 'granted',
          origin: origins.consumer, embeddedOrigin: origins.player,
          browserContextId: 'disposable-context',
        });
      },
      detach: async () => { assert.fail('Wake-lock approval must remain active through real startup'); },
    }),
    on: () => {}, newPage: async () => newPage() };
  const passed = await qualifyBrowser({ adminOrigin: origins.admin, consumerOrigin: origins.consumer,
    playerOrigin: origins.player, evidenceDir: join(work, 'run'), hostAddress: '127.23.42.8',
    certificateSpki: 'a'.repeat(43) + '=', allowProvision: false,
    expectedReleaseTag: 'v0.4.0',
    expectedState: { librarySha256: hash('library'), adminUserSha256: hash('admin') },
  }, { launch: async () => ({ version: () => 'fixture', newContext: async () => browserContext, close: async () => {} }) });
  assert.equal(passed, false, 'the fixture deliberately stops before real playback');
  assert.deepEqual(authenticatedPaths, [origins.admin + '/api/me', origins.consumer + '/api/me']);
  assert.deepEqual(authenticatedControls, [origins.admin, origins.consumer]);
  assert.equal(deploymentVersionObserved, true);
  assert.equal(wakeLockApproved, true);
  const diagnostics = JSON.parse(await readFile(join(work, 'run/browser-diagnostics.json'), 'utf8'));
  assert.equal(diagnostics.checks.adminAuthenticatedView, true);
  assert.equal(diagnostics.checks.adminDeploymentVersion, true);
  assert.equal(diagnostics.checks.consumerAuthenticatedView, true);
  assert.equal(diagnostics.records.at(-1).stage, 'isolated-player-startup');
});

test('lost server identity, release identity or fixture bytes fail persisted-state comparison', () => {
  const expected = Object.fromEntries(persistenceKeys.map((key) => [key, hash(key)]));
  assertPersistedState({ ...expected }, expected);
  for (const key of persistenceKeys) {
    assert.throws(() => assertPersistedState({ ...expected, [key]: hash('replacement') }, expected), /identity changed/);
  }
  assert.throws(() => assertPersistedState({}, expected), /incomplete/);
});
