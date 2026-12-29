import { defineConfig, mergeConfig } from 'vitest/config';
import domSharedConfig from '../../../../vitest.dom.shared';

export default mergeConfig(
  domSharedConfig,
  defineConfig({
    test: {
      name: '@memberjunction/ng-diagram-studio (dom)',
    },
  }),
);
