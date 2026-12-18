/**
 * MJAPI startup registers the system user lookup that server code without a data provider
 * (CredentialEngine's shared cache) uses, on every database platform.
 *
 * `serve()` cannot run in a unit test, so this reads its source, like the AdhocQueryResolver
 * placement tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const INDEX_PATH = resolve(__dirname, '../index.ts');

describe('MJAPI startup and the system user lookup', () => {
    const src = readFileSync(INDEX_PATH, 'utf8');
    const serveStart = src.indexOf('export const serve = async');

    it('serve() registers the system user lookup from the user cache', () => {
        expect(serveStart).toBeGreaterThan(-1);
        const serveBody = src.slice(serveStart);
        expect(/\bSetSystemUserLookup\(\s*\(\)\s*=>\s*UserCache\.Instance\.GetSystemUser\(\)\s*\)/.test(serveBody)).toBe(true);
    });
});
