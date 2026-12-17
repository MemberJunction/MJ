import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const { DependencyNames, InstallOrder, InstallTolerant, InstalledVersion, LastErrorLine } = createRequire(import.meta.url)('../open-apps-status.cjs');

const app = (Name, Needs = []) => ({ Name, Version: '1.0.0', Needs });
const APPS = [app('more-cheese-demo', ['mj-bizapps-common', 'mj-committees']), app('mj-committees', ['mj-bizapps-common']), app('mj-bizapps-common'), app('mj-bizapps-sonar')];

describe('DependencyNames', () => {
    it('reads a dependency object and a dependency list', () => {
        expect(DependencyNames({ dependencies: { 'mj-bizapps-common': { version: '>=5.0.0' } } })).toEqual(['mj-bizapps-common']);
        expect(DependencyNames({ dependencies: [{ name: 'mj-bizapps-tasks', versionRange: '>=1.0.0' }] })).toEqual(['mj-bizapps-tasks']);
        expect(DependencyNames({})).toEqual([]);
    });
});

describe('InstallOrder', () => {
    it('puts each app after the apps it needs', () => {
        expect(InstallOrder(APPS).map((a) => a.Name)).toEqual(['mj-bizapps-common', 'mj-committees', 'more-cheese-demo', 'mj-bizapps-sonar']);
    });
});

describe('InstallTolerant', () => {
    it('records each app as installed when no install fails', () => {
        const rows = InstallTolerant(APPS, () => ({ Ok: true }));
        expect(rows.map((r) => r.Status)).toEqual(['installed', 'installed', 'installed', 'installed']);
    });

    it('records a failed app, skips the apps that need it and installs the others', () => {
        const tried = [];
        const rows = InstallTolerant(APPS, (a) => {
            tried.push(a.Name);
            return a.Name === 'mj-committees' ? { Ok: false, Error: 'Migration failed' } : { Ok: true };
        });
        expect(tried).toEqual(['mj-bizapps-common', 'mj-committees', 'mj-bizapps-sonar']);
        expect(rows).toEqual([
            { Name: 'mj-bizapps-common', Version: '1.0.0', Status: 'installed' },
            { Name: 'mj-committees', Version: '1.0.0', Status: 'failed', Step: 'database', Error: 'Migration failed' },
            { Name: 'more-cheese-demo', Version: '1.0.0', Status: 'skipped', Step: 'database', NeededApp: 'mj-committees' },
            { Name: 'mj-bizapps-sonar', Version: '1.0.0', Status: 'installed' },
        ]);
    });

    it('records the version that the installer reports', () => {
        const rows = InstallTolerant([{ Name: 'mj-bizapps-common', Version: 'release', Needs: [] }], () => ({ Ok: true, Version: '5.67.0' }));
        expect(rows).toEqual([{ Name: 'mj-bizapps-common', Version: '5.67.0', Status: 'installed' }]);
    });

    it('reads the installed version from the installer output', () => {
        expect(InstalledVersion('x\n✔ [Install] Successfully installed mj-bizapps-common v5.67.0\n')).toBe('5.67.0');
        expect(InstalledVersion('no version here')).toBeUndefined();
    });

    it('leaves a needed app that is not in the list to the installer', () => {
        const rows = InstallTolerant([app('mj-bizapps-tasks', ['mj-bizapps-common'])], () => ({ Ok: true }));
        expect(rows[0].Status).toBe('installed');
    });
});

describe('LastErrorLine', () => {
    it('returns the last line that names an error, without color codes', () => {
        const output = 'Installing\n\u001b[31mError: Migration failed for schema X\u001b[0m\n    at run (file.js:1)\nDone with errors\n';
        expect(LastErrorLine(output)).toBe('Error: Migration failed for schema X');
    });

    it('returns the last line with text when no line names an error', () => {
        expect(LastErrorLine('one\ntwo\n\n')).toBe('two');
    });
});
