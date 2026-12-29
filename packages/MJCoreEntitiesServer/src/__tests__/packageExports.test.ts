import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = '@memberjunction/core-entities-server';
const PACKAGE_JSON = fileURLToPath(new URL('../../package.json', import.meta.url));

/**
 * Resolves subpaths of this package the way an installed consumer does: the real package.json in a
 * temporary node_modules folder, with an empty file at each target, so Node applies the "exports" map.
 */
describe('package exports', () => {
    let root: string;
    let packageDir: string;

    beforeAll(() => {
        root = realpathSync(mkdtempSync(path.join(tmpdir(), 'core-entities-server-exports-')));
        packageDir = path.join(root, 'node_modules', ...PACKAGE_NAME.split('/'));
        mkdirSync(packageDir, { recursive: true });
        copyFileSync(PACKAGE_JSON, path.join(packageDir, 'package.json'));
    });

    afterAll(() => {
        rmSync(root, { recursive: true, force: true });
    });

    function resolveFromConsumer(subpath: string, target: string): string {
        mkdirSync(path.join(packageDir, path.dirname(target)), { recursive: true });
        writeFileSync(path.join(packageDir, target), '');
        return createRequire(path.join(root, 'consumer.js')).resolve(`${PACKAGE_NAME}/${subpath}`);
    }

    it('exports the query-extraction module at the dist path that Open App packages import', () => {
        const subpath = 'dist/custom/query-extraction/index.js';
        expect(resolveFromConsumer(subpath, subpath)).toBe(path.join(packageDir, subpath));
    });
});
