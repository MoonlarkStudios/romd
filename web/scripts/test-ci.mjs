import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

function runPnpm(args, options) {
  const entry = process.env.npm_execpath ?? 'pnpm';
  if (/\.[cm]?js$/i.test(entry))
    return execFileSync(
      process.execPath,
      [
        entry,
        ...args,
      ],
      options,
    );
  return execFileSync(entry, args, options);
}

// CI builds the workspace before testing. Keep Vitest's root project configuration
// and use pnpm's dependency graph to include transitive consumers of changed packages.
export function projectNames(packages, event) {
  if (packages === null) return [];
  if (
    event !== 'pull_request' ||
    !Array.isArray(packages) ||
    !packages.length ||
    !packages.every((name) => typeof name === 'string' && /^romd-[a-z0-9-]+$/.test(name))
  ) {
    throw new Error('Invalid pull request package selection');
  }

  const filters = packages.flatMap((name) => [
    '--filter',
    `...{./packages/${name}}`,
  ]);
  const workspace = JSON.parse(
    runPnpm(
      [
        ...filters,
        'list',
        '--depth',
        '-1',
        '--json',
      ],
      {
        encoding: 'utf8',
      },
    ),
  );
  if (!packages.every((name) => workspace.some((pkg) => basename(pkg.path) === name))) {
    throw new Error('A selected web package is missing from the workspace');
  }
  // A new package may use a different test setup. Run the full workspace in that case.
  if (
    workspace.some(
      (pkg) =>
        ![
          'vite.config.ts',
          'vitest.config.ts',
        ].some((file) => existsSync(join(pkg.path, file))),
    )
  ) {
    return [];
  }
  return workspace.map((pkg) => pkg.name).sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const projects = projectNames(
    JSON.parse(process.env.ROMD_WEB_PACKAGES ?? 'null'),
    process.env.GITHUB_EVENT_NAME,
  );
  process.stdout.write(
    `Vitest projects: ${projects.length ? projects.join(', ') : 'full workspace'}\n`,
  );
  runPnpm(
    [
      'exec',
      'vitest',
      'run',
      ...projects.flatMap((name) => [
        '--project',
        name,
      ]),
    ],
    {
      stdio: 'inherit',
    },
  );
}
