import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  test: {
    name: '@memberjunction/html-editor-react',
    globals: true,
    environment: 'jsdom',
    restoreMocks: true,
    include: ['src/**/__tests__/**/*.test.ts', 'src/**/__tests__/**/*.test.tsx'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
