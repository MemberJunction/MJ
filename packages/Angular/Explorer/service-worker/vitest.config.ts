import { defineProject, mergeConfig } from 'vitest/config';
import domSharedConfig from '../../../../vitest.dom.shared';

const ANGULAR_DEDUPE_DEPS = [
    '@angular/common',
    '@angular/compiler',
    '@angular/core',
    '@angular/platform-browser',
    '@angular/service-worker',
    'rxjs',
];

export default mergeConfig(
    domSharedConfig,
    defineProject({
        resolve: {
            dedupe: ANGULAR_DEDUPE_DEPS,
        },
        test: {
            server: {
                deps: {
                    inline: ANGULAR_DEDUPE_DEPS,
                },
            },
        },
    })
);
