import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@memberjunction/artifacts-runtime',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
