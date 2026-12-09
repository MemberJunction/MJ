import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const { AppPackagePins, SiblingPins } = createRequire(import.meta.url)('../app-package-pins.cjs');

describe('AppPackagePins', () => {
    it('pins each app package that the install added to the version of its range', () => {
        const server = {
            Before: { '@memberjunction/server': 'workspace:*', express: '^4.21.0' },
            After: {
                '@memberjunction/server': 'workspace:*',
                express: '^4.21.0',
                '@mj-biz-apps/common-server': '^5.67.0',
                '@mj-biz-apps/common-entities': '^5.67.0',
            },
        };
        const client = {
            Before: {},
            After: { '@mj-biz-apps/common-ng': '~5.67.0', '@mj-biz-apps/common-entities': '^5.67.0', 'skip-ng': '1.2.0-beta.3' },
        };
        expect(AppPackagePins([server, client])).toEqual({
            '@mj-biz-apps/common-server': '5.67.0',
            '@mj-biz-apps/common-entities': '5.67.0',
            '@mj-biz-apps/common-ng': '5.67.0',
            'skip-ng': '1.2.0-beta.3',
        });
    });

    it('leaves out @memberjunction packages, unchanged dependencies and specs that are not a version', () => {
        const file = {
            Before: { lodash: '^4.17.21' },
            After: { lodash: '^4.17.21', '@memberjunction/core': '^6.3.0', '@acme/linked': 'workspace:*', '@acme/listed': 'catalog:' },
        };
        expect(AppPackagePins([file])).toEqual({});
    });
});

describe('SiblingPins', () => {
    it('pins the packages of the same release that a pinned package needs', () => {
        const registry = {
            '@mj-biz-apps/common-server@5.67.0': {
                '@mj-biz-apps/common-activity-sync': '^5.67.0',
                '@mj-biz-apps/common-entities': '^5.67.0',
                '@memberjunction/core': '^6.2.1',
                lodash: '^4.17.21',
            },
            '@mj-biz-apps/common-activity-sync@5.67.0': { '@mj-biz-apps/common-core-entities-server': '^5.67.0' },
            '@mj-biz-apps/common-core-entities-server@5.67.0': {},
            '@mj-biz-apps/common-entities@5.67.0': {},
            '@mj-biz-apps/tasks-server@2.1.0': { '@mj-biz-apps/common-actions': '^5.60.0', '@mj-biz-apps/tasks-entities': '^2.1.0' },
            '@mj-biz-apps/tasks-entities@2.1.0': {},
        };
        const pins = { '@mj-biz-apps/common-server': '5.67.0', '@mj-biz-apps/common-entities': '5.67.0', '@mj-biz-apps/tasks-server': '2.1.0' };
        expect(SiblingPins(pins, (name, version) => registry[`${name}@${version}`])).toEqual({
            '@mj-biz-apps/common-activity-sync': '5.67.0',
            '@mj-biz-apps/common-core-entities-server': '5.67.0',
            '@mj-biz-apps/tasks-entities': '2.1.0',
        });
    });
});
