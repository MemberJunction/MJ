import { fileURLToPath } from 'node:url';
import { defineConfig, defineProject, mergeConfig } from 'vitest/config';
import sharedNodeConfig from '../../../vitest.shared';
import sharedDomConfig from '../../../vitest.dom.shared';

const rnStubPath = fileURLToPath(new URL('./src/__tests__/rn-stub.tsx', import.meta.url));

const coreNodeProject = mergeConfig(
  sharedNodeConfig,
  defineProject({
    test: {
      name: 'core-node',
      environment: 'node',
    },
  }),
);
coreNodeProject.test = {
  ...coreNodeProject.test,
  include: [
    'src/__tests__/core-surface-row.test.ts',
    'src/__tests__/catalog-and-gates.test.ts',
    'src/__tests__/css-parser-g5.test.ts',
    'src/__tests__/input-sensitivity-g4.test.ts',
  ],
};

const rnProject = mergeConfig(
  sharedNodeConfig,
  defineProject({
    resolve: {
      alias: {
        'react-native': rnStubPath,
      },
    },
    ssr: {
      noExternal: ['@testing-library/react-native'],
    },
    esbuild: { jsx: 'automatic' },
    test: {
      name: 'react-native',
      environment: 'node',
      globals: true,
      setupFiles: ['./src/__tests__/rn-setup.ts'],
      testTimeout: 30000,
      hookTimeout: 30000,
    },
  }),
);
rnProject.test = {
  ...rnProject.test,
  include: ['src/__tests__/react-native-binding.test.tsx'],
};

const parityProject = mergeConfig(
  sharedDomConfig,
  defineProject({
    resolve: {
      alias: {
        'react-native': rnStubPath,
      },
    },
    esbuild: { jsx: 'automatic' },
    test: {
      name: 'parity',
    },
  }),
);
parityProject.test = {
  ...parityProject.test,
  include: ['src/__tests__/bindings-parity-g3.test.ts'],
};

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts'],
      exclude: ['src/core/index.ts'],
      reporter: ['text', 'json-summary'],
    },
    projects: [coreNodeProject, rnProject, parityProject],
  },
});
