import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@memberjunction/artifacts-core',
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
  },
});
