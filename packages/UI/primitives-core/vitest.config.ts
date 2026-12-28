import angular from '@analogjs/vite-plugin-angular';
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
    'src/__tests__/events.test.ts',
    'src/__tests__/agent-component-registry.test.ts',
    'src/__tests__/badge.test.ts',
    'src/__tests__/metric.test.ts',
    'src/__tests__/card.test.ts',
    'src/__tests__/stat-tile.test.ts',
    'src/__tests__/icon.test.ts',
    'src/__tests__/tokens.test.ts',
    'src/__tests__/gates-g1-g7.test.ts',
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

const specTsconfigPath = fileURLToPath(new URL('./tsconfig.spec.json', import.meta.url));
const baseDomPlugins = (sharedDomConfig.plugins ?? []).flat().filter((p) => {
  if (!p || typeof p !== 'object' || !('name' in p)) return true;
  return !String(p.name).includes('analogjs');
});

const parityProject = mergeConfig(
  {
    ...sharedDomConfig,
    plugins: [
      angular({
        jit: false,
        tsconfig: specTsconfigPath,
        transformFilter: (_code, id) => id.includes('/src/angular/') || id.includes('bindings-parity-g3'),
      }),
      ...baseDomPlugins,
    ],
  },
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
  include: [
    'src/__tests__/bindings-parity-g3.test.ts',
    'src/__tests__/component-spec-tracer.test.ts',
    'src/__tests__/live-announcer.test.ts',
  ],
};

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts'],
      exclude: ['src/core/index.ts'],
      reporter: ['text', 'json-summary'],
      thresholds: {
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      },
    },
    projects: [coreNodeProject, rnProject, parityProject],
  },
});
