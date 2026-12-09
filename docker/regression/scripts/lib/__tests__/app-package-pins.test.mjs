import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const { AppPackagePins } = createRequire(import.meta.url)('../app-package-pins.cjs');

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
