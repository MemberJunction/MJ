import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'jsdom',
        include: ['src/__tests__/**/*.test.ts', 'sidepanel-app/**/*.dom.test.ts'],
        globals: true,
    },
});
