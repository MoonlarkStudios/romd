// Opt-in Chromium layout regression. Build the real picker in memory and serve
// only the build output and synthetic BIOS metadata to a disposable page.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../../web/packages/romd-consumer-app/', import.meta.url));
const requireConsumer = createRequire(resolve(root, 'package.json'));
const { build } = await import(pathToFileURL(requireConsumer.resolve('vite')));
const result = await build({
  root, logLevel: 'warn', build: { write: false },
  plugins: [{
    name: 'firmware-picker-fixture',
    enforce: 'pre',
    load(id) {
      if (id !== resolve(root, 'src/main.tsx').replaceAll('\\', '/')) return;
      return `
        import { createRoot } from 'react-dom/client';
        import { MantineProvider } from '@mantine/core';
        import '@mantine/core/styles.css';
        import '@romd/foundation/tokens.css';
        import '@romd/foundation/typography.css';
        import '@romd/consumer-ui/styles.css';
        import { portalCssVariablesResolver } from '@romd/foundation/theme';
        import { consumerTheme } from './styles/theme';
        import { QueryProvider } from './providers/QueryProvider';
        import { FirmwarePicker } from './components/player/FirmwarePicker';
        import { browserFirmwareRequest } from './services/browserFirmware';
        import classes from './pages/BrowserPlayer.module.css';
        document.body.classList.add('romd-consumer');
        browserFirmwareRequest('gearcoleco', 'test-server', 'test-user').then(request => {
          createRoot(document.getElementById('app')).render(
            <MantineProvider cssVariablesResolver={portalCssVariablesResolver} theme={consumerTheme} forceColorScheme="dark">
              <QueryProvider>
                <div className={classes.launch} id="launch">
                  <div className={classes.launchState}>
                    <FirmwarePicker request={request} manual={false} onChoose={() => {}} />
                  </div>
                </div>
              </QueryProvider>
            </MantineProvider>
          );
        });
      `;
    },
  }],
});
const files = new Map(result.output.map(file => ['/' + file.fileName, file]));
const items = ['a', 'b'].map(id => ({
  biosId: id, name: 'ColecoVision BIOS', fileName: 'ColecoVision_BIOS_Manufacturer_Update_Revision_2026.rom',
  sizeBytes: '8192', sha256: id.repeat(64), isAvailable: true,
  contentGrant: { downloadUrl: '/delivery/bios/' + id, expiresAt: '2099-01-01T00:00:00Z' },
}));

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://localhost') return route.abort();
    if (url.pathname === '/api/systems/coleco/bios') return route.fulfill({ json: { systemKey: 'coleco', items } });
    const file = files.get(url.pathname);
    if (!file) return route.abort();
    if (file.type === 'chunk') return route.fulfill({ contentType: 'text/javascript', body: file.code });
    const contentType = file.fileName.endsWith('.css') ? 'text/css' : file.fileName.endsWith('.html') ? 'text/html' : 'font/ttf';
    return route.fulfill({ contentType, body: Buffer.from(file.source) });
  });
  await page.goto('http://localhost/index.html');
  const radios = page.getByRole('radio');
  await radios.last().waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await radios.count(), 2);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 568 });
    const fits = await page.locator('#launch').evaluate(element =>
      element.scrollWidth <= element.clientWidth &&
      [...element.querySelectorAll('input[type="radio"]')].every(input => {
        const { left, right } = input.getBoundingClientRect();
        return left >= 0 && right <= window.innerWidth;
      }));
    assert.ok(fits, `BIOS options overflow the ${width}px viewport`);
    await radios.last().check();
    await radios.first().check();
  }
  console.log('Firmware picker passed at 320, 390 and 1280 pixels.');
} finally {
  await browser.close();
}
