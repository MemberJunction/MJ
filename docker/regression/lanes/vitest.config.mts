import { defineConfig } from 'vitest/config';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// This folder is not an npm workspace. Run with:
//   npx vitest run --config docker/regression/lanes/vitest.config.mts
export default defineConfig({
    test: {
        root: dirname(fileURLToPath(import.meta.url)),
        include: ['lib/__tests__/**/*.test.mjs', '../scripts/lib/__tests__/**/*.test.mjs'],
    },
});
