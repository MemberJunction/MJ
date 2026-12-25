import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@memberjunction/whiteboard-core',
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
  },
});
