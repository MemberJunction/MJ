import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@memberjunction/html-editor-core',
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
  },
});
