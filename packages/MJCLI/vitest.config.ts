import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineProject, mergeConfig } from 'vitest/config';
import sharedConfig from '../../vitest.shared';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default mergeConfig(
  sharedConfig,
  defineProject({
    resolve: {
      alias: {
        // Resolve the sibling workspace package from source so Vitest tests the current
        // checkout rather than a stale or parent-worktree dist/ build.
        '@memberjunction/sql-converter': resolve(__dirname, '../SQLConverter/src/index.ts'),
      },
    },
    test: {
      environment: 'node',
    },
  }),
);
