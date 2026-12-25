import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@memberjunction/whiteboard-core',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
