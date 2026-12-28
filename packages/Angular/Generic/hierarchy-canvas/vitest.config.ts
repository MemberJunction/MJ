import { defineProject, mergeConfig } from 'vitest/config';
import domSharedConfig from '../../../../vitest.dom.shared';

export default mergeConfig(
  domSharedConfig,
  defineProject({
    test: {
      name: '@memberjunction/ng-hierarchy-canvas',
      include: ['src/**/*.spec.ts', 'src/**/*.test.ts'],
    },
  }),
);
