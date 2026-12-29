import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiscoverHostInstalledApps } from '../install/host-installed-apps.js';

const tempDirs: string[] = [];

function createTempRepo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'mj-host-apps-'));
    tempDirs.push(dir);
    return dir;
}

function writeJson(filePath: string, data: unknown): void {
    mkdirSync(join(filePath, '..'), { recursive: true });
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

afterEach(() => {
    while (tempDirs.length > 0) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

describe('DiscoverHostInstalledApps', () => {
    it('returns an empty array when the repo root or mj.config.cjs does not exist', () => {
        expect(DiscoverHostInstalledApps({ RepoRoot: '/tmp/nonexistent-mj-host-dir-8419' })).toEqual([]);
        const dir = createTempRepo();
        expect(DiscoverHostInstalledApps({ RepoRoot: dir })).toEqual([]);
    });

    it('discovers installed apps and versions from dynamicPackages and workspace package.json pins', () => {
        const dir = createTempRepo();
        writeFileSync(
            join(dir, 'mj.config.cjs'),
            `module.exports = {
  dynamicPackages: {
    server: [
      { PackageName: "@test/common-server", StartupExport: "LoadCommon", AppName: "common", Enabled: true },
      { PackageName: "@test/disabled-server", StartupExport: "LoadDisabled", AppName: "disabled-app", Enabled: false },
    ],
    client: [
      { PackageName: "@test/client-only-ng", AppName: "client-only", Enabled: true },
    ],
  },
  publicPages: [
    { AppName: "portal", Slug: "home", PackageName: "@test/portal-pages", ExportName: "HomePage", Enabled: true },
  ],
};`,
            'utf-8',
        );
        writeJson(join(dir, 'package.json'), { name: 'host', private: true, workspaces: ['packages/*'] });
        writeJson(join(dir, 'packages/MJAPI/package.json'), {
            name: 'mj-api',
            dependencies: {
                '@test/common-server': '^1.0.0',
                '@test/disabled-server': '2.3.4',
            },
        });
        writeJson(join(dir, 'packages/MJExplorer/package.json'), {
            name: 'mj-explorer',
            dependencies: {
                '@test/client-only-ng': '~1.5.2',
                '@test/portal-pages': '6.3.0-edge.7',
            },
        });

        const apps = DiscoverHostInstalledApps({ RepoRoot: dir });
        const byName = new Map(apps.map((a) => [a.Name, a]));

        expect(byName.get('common')).toMatchObject({ Version: '1.0.0', Status: 'Active' });
        expect(byName.get('disabled-app')).toMatchObject({ Version: '2.3.4', Status: 'Disabled' });
        expect(byName.get('client-only')).toMatchObject({ Version: '1.5.2', Status: 'Active' });
        expect(byName.get('portal')).toMatchObject({ Version: '6.3.0-edge.7', Status: 'Active' });
    });

    it('supports apps/MJAPI layout, delegating server config, quoted keys, and ignores commented entries', () => {
        const dir = createTempRepo();
        writeFileSync(
            join(dir, 'mj.config.cjs'),
            `module.exports = {
  dynamicPackages: {
    server: [
      // { PackageName: "@test/ghost-server", AppName: "ghost", Enabled: true },
      /* { PackageName: "@test/block-ghost-server", AppName: "block-ghost", Enabled: true }, */
      { "PackageName": "@test/common-server", "StartupExport": "Load", "AppName": "common", "Enabled": true },
    ],
  },
};`,
            'utf-8',
        );
        mkdirSync(join(dir, 'apps/MJAPI'), { recursive: true });
        writeFileSync(join(dir, 'apps/MJAPI/mj.config.cjs'), `module.exports = require('../../mj.config.cjs');\n`, 'utf-8');
        writeJson(join(dir, 'apps/MJAPI/package.json'), {
            name: 'mj-api',
            dependencies: { '@test/common-server': '1.2.0' },
        });
        writeJson(join(dir, 'apps/MJExplorer/package.json'), { name: 'mj-explorer', dependencies: {} });

        const apps = DiscoverHostInstalledApps({ RepoRoot: dir });

        expect(apps).toHaveLength(1);
        expect(apps[0]).toMatchObject({ Name: 'common', Version: '1.2.0', Status: 'Active' });
    });

    it('resolves pnpm catalog:, named catalogs, workspace:*, and wildcard specs safely without producing 0.0.0', () => {
        const dir = createTempRepo();
        writeFileSync(
            join(dir, 'mj.config.cjs'),
            `module.exports = {
  dynamicPackages: {
    server: [
      { PackageName: "@test/cat-server", StartupExport: "Load", AppName: "cat-app", Enabled: true },
      { PackageName: "@test/named-server", StartupExport: "Load", AppName: "named-app", Enabled: true },
      { PackageName: "@test/ws-server", StartupExport: "Load", AppName: "ws-app", Enabled: true },
      { PackageName: "@test/wild-server", StartupExport: "Load", AppName: "wild-app", Enabled: true },
    ],
  },
};`,
            'utf-8',
        );
        writeFileSync(
            join(dir, 'pnpm-workspace.yaml'),
            `packages:
  - 'packages/*'

catalog:
  '@test/cat-server': '^1.4.0'

catalogs:
  openapps:
    '@test/named-server': '2.1.0'
`,
            'utf-8',
        );
        writeJson(join(dir, 'packages/MJAPI/package.json'), {
            name: 'mj-api',
            dependencies: {
                '@test/cat-server': 'catalog:',
                '@test/named-server': 'catalog:openapps',
                '@test/ws-server': 'workspace:*',
                '@test/wild-server': '*',
            },
        });
        writeJson(join(dir, 'packages/MJExplorer/package.json'), { name: 'mj-explorer', dependencies: {} });
        writeJson(join(dir, 'node_modules/@test/ws-server/package.json'), {
            name: '@test/ws-server',
            version: '3.0.1',
        });

        const apps = DiscoverHostInstalledApps({ RepoRoot: dir });
        const byName = new Map(apps.map((a) => [a.Name, a]));

        expect(byName.get('cat-app')?.Version).toBe('1.4.0');
        expect(byName.get('named-app')?.Version).toBe('2.1.0');
        expect(byName.get('ws-app')?.Version).toBe('3.0.1');
        // Unconstrained '*' with no node_modules entry must stay unknown (''), never '0.0.0'.
        expect(byName.get('wild-app')?.Version).toBe('');
    });

    it('reads pins from target workspaces (server, client, AdditionalTargets) before other host workspaces', () => {
        const dir = createTempRepo();
        writeFileSync(
            join(dir, 'mj.config.cjs'),
            `module.exports = {
  dynamicPackages: {
    server: [
      { PackageName: "@test/common-server", StartupExport: "LoadCommon", AppName: "common", Enabled: true },
      { PackageName: "@test/extra-server", StartupExport: "LoadExtra", AppName: "extra", Enabled: true },
    ],
    client: [
      { PackageName: "@test/common-ng", AppName: "common", Enabled: true },
    ],
  },
};`,
            'utf-8',
        );
        writeJson(join(dir, 'package.json'), {
            name: 'host',
            private: true,
            workspaces: ['packages/*'],
            dependencies: {
                '@test/common-server': '^1.0.0',
            },
        });
        writeJson(join(dir, 'packages/MJAPI/package.json'), {
            name: 'mj-api',
            dependencies: { '@test/common-server': '1.1.0' },
        });
        writeJson(join(dir, 'packages/MJExplorer/package.json'), {
            name: 'mj-explorer',
            dependencies: { '@test/common-ng': '1.1.0' },
        });
        writeJson(join(dir, 'packages/ExtraServer/package.json'), {
            name: 'extra-server',
            dependencies: { '@test/extra-server': '1.5.0' },
        });
        writeJson(join(dir, 'packages/custom/package.json'), {
            name: 'host-custom',
            dependencies: {
                '@test/common-ng': '^1.0.0',
                '@test/extra-server': '^1.0.0',
            },
        });

        const apps = DiscoverHostInstalledApps({
            RepoRoot: dir,
            AdditionalTargets: [{ Path: 'packages/ExtraServer', Role: 'server' }],
        });
        const byName = new Map(apps.map((a) => [a.Name, a]));

        expect(byName.get('common')?.Version).toBe('1.1.0');
        expect(byName.get('extra')?.Version).toBe('1.5.0');
    });

    it('falls back to other workspace packages only when no target workspace has a pin, and resolves local workspace:* members', () => {
        const dir = createTempRepo();
        writeFileSync(
            join(dir, 'mj.config.cjs'),
            `module.exports = {
  dynamicPackages: {
    server: [
      { PackageName: "@test/fallback-server", StartupExport: "LoadFallback", AppName: "fallback-app", Enabled: true },
      { PackageName: "@test/local-server", StartupExport: "LoadLocal", AppName: "local-app", Enabled: true },
    ],
  },
};`,
            'utf-8',
        );
        writeJson(join(dir, 'package.json'), { name: 'host', private: true, workspaces: ['packages/*'] });
        writeJson(join(dir, 'packages/MJAPI/package.json'), {
            name: 'mj-api',
            dependencies: { '@test/local-server': 'workspace:*' },
        });
        writeJson(join(dir, 'packages/MJExplorer/package.json'), { name: 'mj-explorer', dependencies: {} });
        writeJson(join(dir, 'packages/custom/package.json'), {
            name: 'host-custom',
            dependencies: { '@test/fallback-server': '^1.3.0' },
        });
        writeJson(join(dir, 'packages/local-server/package.json'), {
            name: '@test/local-server',
            version: '2.4.0',
        });

        const apps = DiscoverHostInstalledApps({ RepoRoot: dir });
        const byName = new Map(apps.map((a) => [a.Name, a]));

        expect(byName.get('fallback-app')?.Version).toBe('1.3.0');
        expect(byName.get('local-app')?.Version).toBe('2.4.0');
    });
});
