import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectNames } from './test-ci.mjs';

test('source selection follows the installed workspace graph', () => {
  assert.deepEqual(
    projectNames(
      [
        'romd-consumer-app',
      ],
      'pull_request',
    ),
    [
      'romd-consumer-app',
    ],
  );
  assert.deepEqual(
    projectNames(
      [
        'romd-consumer-ui',
      ],
      'pull_request',
    ),
    [
      '@romd/consumer-ui',
      'romd-admin-app',
      'romd-consumer-app',
    ],
  );
  assert.deepEqual(
    projectNames(
      [
        'romd-consumer-app',
        'romd-player-protocol',
      ],
      'pull_request',
    ),
    [
      '@romd/player-protocol',
      'romd-consumer-app',
      'romd-player-app',
    ],
  );
});

test('full runs and invalid scopes cannot silently lose coverage', () => {
  assert.deepEqual(projectNames(null, 'push'), []);
  assert.throws(
    () =>
      projectNames(
        [
          'romd-consumer-app',
        ],
        'push',
      ),
    /Invalid/,
  );
  assert.throws(() => projectNames([], 'pull_request'), /Invalid/);
  assert.throws(
    () =>
      projectNames(
        [
          'romd-missing',
          'romd-consumer-app',
        ],
        'pull_request',
      ),
    /missing/,
  );
});
