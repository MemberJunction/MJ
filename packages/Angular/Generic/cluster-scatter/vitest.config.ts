import { defineProject, mergeConfig } from 'vitest/config';
import domSharedConfig from '../../../../vitest.dom.shared';

export default mergeConfig(
  domSharedConfig,
  defineProject({
    test: {
      name: '@memberjunction/ng-cluster-scatter',
      include: ['src/**/*.spec.ts', 'src/**/*.test.ts'],
    },
  }),
);
