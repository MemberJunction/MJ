import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Entity checks that read records as the system user find it through `GetSystemUserLookup()`. Only the SQL Server
 * setup registers that lookup, so the server must register it itself for every database platform.
 */
describe('MJServer startup', () => {
    it('registers the system user lookup for every database platform', () => {
        const source = readFileSync(fileURLToPath(new URL('../index.ts', import.meta.url)), 'utf8');
        const serveStart = source.indexOf('export const serve = async');
        const registration = source.indexOf('SetSystemUserLookup(() => UserCache.Instance.GetSystemUser());');
        const platformBranch = source.indexOf('if (dbType', serveStart);

        expect(serveStart).toBeGreaterThan(-1);
        expect(registration).toBeGreaterThan(serveStart);
        expect(platformBranch === -1 || registration < platformBranch).toBe(true);
    });
});
