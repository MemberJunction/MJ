import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export default defineConfig({
    resolve: {
        alias: {
            '@memberjunction/core': path.join(ROOT_DIR, 'packages/MJCore/dist/index.js'),
            '@memberjunction/core-entities': path.join(ROOT_DIR, 'packages/MJCoreEntities/dist/index.js'),
            '@memberjunction/global': path.join(ROOT_DIR, 'packages/MJGlobal/dist/index.js'),
            '@memberjunction/ai-core-plus': path.join(ROOT_DIR, 'packages/AI/CorePlus/dist/index.js'),
            '@memberjunction/ai-agents': path.join(ROOT_DIR, 'packages/AI/Agents/dist/index.js'),
            '@memberjunction/communication-engine': path.join(
                ROOT_DIR,
                'packages/Communication/engine/dist/index.js'
            ),
            '@memberjunction/communication-types': path.join(
                ROOT_DIR,
                'packages/Communication/base-types/dist/index.js'
            ),
        },
    },
    test: {
        include: ['tests/scenarios/chief-of-staff/__tests__/**/*.test.ts'],
        environment: 'node',
        testTimeout: 30000,
    },
});
