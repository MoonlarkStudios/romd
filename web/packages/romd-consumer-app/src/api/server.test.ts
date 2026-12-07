import { afterEach, expect, it, vi } from 'vitest';
import { consumerServerOrigin } from './server';

afterEach(() => vi.unstubAllEnvs());

it('defaults to the portal and sends connected development to the selected server', () => {
  expect(consumerServerOrigin()).toBe(window.location.origin);
  vi.stubEnv('ROMD_SERVER_ORIGIN', 'https://server.example:8443');
  expect(consumerServerOrigin()).toBe('https://server.example:8443');
});
