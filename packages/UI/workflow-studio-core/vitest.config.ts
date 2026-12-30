import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        pool: 'forks',
        maxWorkers: 2,
        minWorkers: 1,
        testTimeout: 30000,
        hookTimeout: 30000,
        restoreMocks: true,
        include: ['src/**/__tests__/**/*.test.ts'],
        exclude: ['**/node_modules/**', '**/dist/**'],
    },
});
