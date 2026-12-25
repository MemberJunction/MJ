import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@memberjunction/artifacts-react',
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
