import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { NamedImports, ImportGaps } from '../../../../../.github/scripts/lib/open-app-gaps.mjs';

const require = createRequire(import.meta.url);
const { ClientPackages, ClientImportProblems, MarkNoClient } = require('../client-imports.cjs');

const CONFIG = `
module.exports = {
  dynamicPackages: {
    server: [
      { PackageName: "@mj-biz-apps/sonar-server", AppName: "mj-bizapps-sonar", Enabled: true },
    ],
    client: [
      {
        PackageName: "@mj-biz-apps/common-ng",
        AppName: "mj-bizapps-common",
        Enabled: true
      },
      {
        PackageName: "@mj-biz-apps/sonar-ng",
        AppName: "mj-bizapps-sonar",
        Enabled: true
      },
      {
        PackageName: "@mj-biz-apps/old-ng",
        AppName: "mj-bizapps-old",
        Enabled: false
      },
    ]
  }
};`;

const RULES = { NamedImports, ImportGaps };
const SOURCES = { '@memberjunction/core': 'export class Metadata {}\nexport function LogError() {}' };

describe('ClientPackages', () => {
    it('gives the enabled packages of the client list only', () => {
        expect(ClientPackages(CONFIG)).toEqual([
            { Package: '@mj-biz-apps/common-ng', App: 'mj-bizapps-common' },
            { Package: '@mj-biz-apps/sonar-ng', App: 'mj-bizapps-sonar' },
        ]);
    });

    it('gives no package when the config has no client list', () => {
        expect(ClientPackages('module.exports = {};')).toEqual([]);
    });
});

describe('ClientImportProblems', () => {
    it('reports a package that imports a name MJ does not export', () => {
        const packages = [
            { Package: '@mj-biz-apps/common-ng', App: 'mj-bizapps-common', Code: `import { Metadata, LogError } from '@memberjunction/core';` },
            { Package: '@mj-biz-apps/sonar-ng', App: 'mj-bizapps-sonar', Code: `import { Metadata, GoneHelper } from '@memberjunction/core';` },
        ];
        expect(ClientImportProblems(packages, SOURCES, RULES)).toEqual([
            { Package: '@mj-biz-apps/sonar-ng', App: 'mj-bizapps-sonar', Missing: ['GoneHelper (not exported by @memberjunction/core)'] },
        ]);
    });

    it('reports a package that imports an MJ package that is not in the workspace', () => {
        const packages = [{ Package: '@x/ng', App: 'x', Code: `import { A } from '@memberjunction/gone';` }];
        expect(ClientImportProblems(packages, SOURCES, RULES)).toEqual([
            { Package: '@x/ng', App: 'x', Missing: ['@memberjunction/gone (the package is not in this MJ)'] },
        ]);
    });
});

describe('MarkNoClient', () => {
    const rows = [
        { Name: 'mj-bizapps-common', Version: '1', Status: 'installed', Step: null, Error: null, NeededApp: null },
        { Name: 'mj-bizapps-sonar', Version: '1', Status: 'installed', Step: null, Error: null, NeededApp: null },
        { Name: 'mj-committees', Version: '1', Status: 'failed', Step: 'database', Error: 'x', NeededApp: null },
    ];

    it('sets no-client on an installed app with a package that is off', () => {
        const result = MarkNoClient(rows, [{ App: 'mj-bizapps-sonar', Package: '@mj-biz-apps/sonar-ng', Reason: 'GoneHelper (not exported by @memberjunction/core)' }]);
        expect(result[1]).toEqual({ Name: 'mj-bizapps-sonar', Version: '1', Status: 'no-client', Step: 'import-check', Error: '@mj-biz-apps/sonar-ng is off: GoneHelper (not exported by @memberjunction/core)', NeededApp: null });
        expect(result[0]).toEqual(rows[0]);
    });

    it('keeps the status of an app that is not installed', () => {
        const result = MarkNoClient(rows, [{ App: 'mj-committees', Package: '@x/ng', Reason: 'r' }]);
        expect(result[2]).toEqual(rows[2]);
    });
});
