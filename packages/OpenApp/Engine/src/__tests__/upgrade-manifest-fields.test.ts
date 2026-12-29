/**
 * Regression test for #7693: `mj app upgrade` must update `OpenApp.MJVersionRange`
 * and all other manifest-derived columns on `MJ: Open Apps` so upgraded databases
 * stay synchronized with fresh installs of the same version, while preserving
 * install-provenance columns (`RepositoryURL`, `Subpath`, `InstalledByUserID`).
 *
 * Exercises the real `UpgradeApp` -> `history-recorder` (`RecordAppInstallation` /
 * `UpdateAppRecord`) path against an in-memory `RunView`/`Metadata` mock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';
import type { DatabaseProviderBase, UserInfo } from '@memberjunction/core';
import type { MJOpenAppEntity } from '@memberjunction/core-entities';
import type { MJAppManifest } from '../manifest/manifest-schema.js';
import type { SkywayDatabaseConfig } from '../install/migration-runner.js';

interface FakeAppRow {
    ID: string;
    Name: string;
    DisplayName: string;
    Description: string | null;
    Version: string;
    Publisher: string;
    PublisherEmail: string | null;
    PublisherURL: string | null;
    RepositoryURL: string;
    Subpath: string | null;
    SchemaName: string | null;
    MJVersionRange: string;
    License: string | null;
    Icon: string | null;
    Color: string | null;
    ManifestJSON: string;
    ConfigurationSchemaJSON: string | null;
    InstalledByUserID: string;
    Status: MJOpenAppEntity['Status'];
    LastCompletedStep?: MJOpenAppEntity['LastCompletedStep'];
    LastCompletedStepTargetVersion?: string | null;
}

let openApps: FakeAppRow[] = [];
let nextRecordSeq = 1;

function extractQuotedEquals(filter: string, column: string): string | undefined {
    const match = filter.match(new RegExp(`\\b${column}\\s*=\\s*'([^']*)'`, 'i'));
    return match?.[1];
}

function createFakeEntity(entityName: string) {
    const state: Record<string, unknown> = { ID: '', LatestResult: { CompleteMessage: '' } };
    return new Proxy(state, {
        get(target, prop) {
            if (prop === 'InnerLoad') {
                return async (key: { Values?: () => string; KeyValuePairs?: Array<{ Value: string }> }) => {
                    const id = key.KeyValuePairs?.[0]?.Value ?? key.Values?.() ?? '';
                    const found = openApps.find((a) => UUIDsEqual(a.ID, String(id)));
                    if (!found) return false;
                    Object.assign(target, found);
                    return true;
                };
            }
            if (prop === 'NewRecord') {
                return () => {
                    const seq = String(nextRecordSeq++).padStart(12, '0');
                    target.ID = `00000000-0000-0000-0000-${seq}`;
                };
            }
            if (prop === 'Save') {
                return async () => {
                    if (entityName === 'MJ: Open Apps' && typeof target.ID === 'string') {
                        const row = {
                            ID: target.ID,
                            Name: String(target.Name ?? ''),
                            DisplayName: String(target.DisplayName ?? ''),
                            Description: (target.Description as string | null) ?? null,
                            Version: String(target.Version ?? ''),
                            Publisher: String(target.Publisher ?? ''),
                            PublisherEmail: (target.PublisherEmail as string | null) ?? null,
                            PublisherURL: (target.PublisherURL as string | null) ?? null,
                            RepositoryURL: String(target.RepositoryURL ?? ''),
                            Subpath: (target.Subpath as string | null) ?? null,
                            SchemaName: (target.SchemaName as string | null) ?? null,
                            MJVersionRange: String(target.MJVersionRange ?? ''),
                            License: (target.License as string | null) ?? null,
                            Icon: (target.Icon as string | null) ?? null,
                            Color: (target.Color as string | null) ?? null,
                            ManifestJSON: String(target.ManifestJSON ?? ''),
                            ConfigurationSchemaJSON: (target.ConfigurationSchemaJSON as string | null) ?? null,
                            InstalledByUserID: String(target.InstalledByUserID ?? ''),
                            Status: target.Status as MJOpenAppEntity['Status'],
                            LastCompletedStep: (target.LastCompletedStep as MJOpenAppEntity['LastCompletedStep']) ?? null,
                            LastCompletedStepTargetVersion: (target.LastCompletedStepTargetVersion as string | null) ?? null,
                        };
                        const existingIndex = openApps.findIndex((a) => UUIDsEqual(a.ID, row.ID));
                        if (existingIndex >= 0) {
                            openApps[existingIndex] = row;
                        } else {
                            openApps.push(row);
                        }
                    }
                    return true;
                };
            }
            if (prop === 'Set') {
                return (field: string, value: unknown) => {
                    target[field] = value;
                };
            }
            if (prop === 'Get') {
                return (field: string) => target[field];
            }
            if (prop === 'Delete') {
                return async () => true;
            }
            return target[String(prop)];
        },
        set(target, prop, value) {
            target[String(prop)] = value;
            return true;
        },
    });
}

vi.mock('@memberjunction/core', () => ({
    Metadata: class {
        async CreateTransactionGroup() {
            return { Submit: async () => true };
        }
        async GetEntityObject(entityName: string) {
            return createFakeEntity(entityName);
        }
    },
    CompositeKey: {
        FromID(id: string) {
            return {
                KeyValuePairs: [{ FieldName: 'ID', Value: id }],
                Values: () => id,
            };
        },
    },
    RunView: class {
        static FromMetadataProvider() {
            return new this();
        }
        async RunView(params: { EntityName: string; ExtraFilter?: string }) {
            const filter = params.ExtraFilter ?? '';
            if (params.EntityName === 'MJ: Open Apps') {
                let rows = [...openApps];
                const exactName = extractQuotedEquals(filter, 'Name');
                if (exactName !== undefined) {
                    rows = rows.filter((a) => a.Name === exactName);
                }
                if (/Status\s+NOT\s+IN\s*\([^)]*'Removed'[^)]*\)/i.test(filter)) {
                    rows = rows.filter((a) => a.Status !== 'Removed');
                }
                if (/Status\s+NOT\s+IN\s*\([^)]*'Removing'[^)]*\)/i.test(filter)) {
                    rows = rows.filter((a) => a.Status !== 'Removing');
                }
                return { Success: true, Results: rows };
            }
            return { Success: true, Results: [] };
        }
    },
    BaseEntity: class {},
    DatabaseProviderBase: class {},
}));

vi.mock('../install/template-user.js', () => ({
    OfferTemplateUser: vi.fn(),
    NamesFromEmail: vi.fn(),
    TEMPLATE_USER_ENV: {},
}));

vi.mock('../github/github-client.js', () => ({
    FetchManifestFromGitHub: vi.fn(),
    DownloadMigrations: vi.fn(),
    GetLatestVersion: vi.fn(),
    ValidateGitHubTag: vi.fn(async () => ({ Exists: true })),
    ParseGitHubUrl: (repoUrl: string) => {
        const m = repoUrl.match(/github\.com\/([^/?#]+)\/([^/?#]+)((?:\/[^?#]+)*)/);
        if (!m) return null;
        const sub = (m[3] ?? '').replace(/^\/+|\/+$/g, '');
        return { Owner: m[1], Repo: m[2].replace(/\.git$/, ''), Subpath: sub.length ? sub : undefined };
    },
    ListGitHubReleases: vi.fn(),
    ListGitHubTags: vi.fn(),
}));

vi.mock('../install/schema-manager.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../install/schema-manager.js')>()),
    CreateAppSchema: vi.fn(),
    CheckCanMigrateAppSchema: vi.fn(async () => ({ Success: true })),
    DropAppSchema: vi.fn(),
    SchemaExists: vi.fn(async () => true),
}));

vi.mock('../install/migration-runner.js', () => ({
    RunAppMigrations: vi.fn(async () => ({ Success: true })),
}));

vi.mock('../install/package-manager.js', () => ({
    AddAppPackages: vi.fn(() => ({ Success: true, Added: [], Removed: [] })),
    RemoveAppPackages: vi.fn(() => ({ Success: true, Added: [], Removed: [] })),
    RunPackageInstallAsync: vi.fn(async () => ({ Success: true, Added: [], Removed: [] })),
    BumpPrefixedDependencies: vi.fn(),
    PreflightAppPackages: vi.fn(async () => ({ Success: true, Checks: [], Warnings: [] })),
    ListPackageStepFiles: vi.fn(() => []),
}));

vi.mock('../install/config-manager.js', () => ({
    AddServerDynamicPackages: vi.fn(() => ({ Success: true })),
    AddClientDynamicPackages: vi.fn(() => ({ Success: true })),
    RemoveServerDynamicPackages: vi.fn(() => ({ Success: true })),
    PruneDynamicPackagesNotInManifest: vi.fn(() => ({ Success: true })),
    AddPublicPages: vi.fn(() => ({ Success: true })),
    CheckPublicPageSlugConflicts: vi.fn(() => ({ Success: true })),
    ToggleServerDynamicPackages: vi.fn(() => ({ Success: true })),
    AddEntityPackageMapping: vi.fn(() => ({ Success: true })),
    RemoveEntityPackageMapping: vi.fn(() => ({ Success: true })),
    AddExcludeSchema: vi.fn(() => ({ Success: true })),
    RemoveExcludeSchema: vi.fn(() => ({ Success: true })),
}));

import { UpgradeApp } from '../install/install-orchestrator.js';
import type { OrchestratorContext } from '../install/install-orchestrator.js';
import { RecordAppInstallation } from '../install/history-recorder.js';
import { FetchManifestFromGitHub, GetLatestVersion } from '../github/github-client.js';

function makeManifest(overrides: Partial<MJAppManifest> = {}): MJAppManifest {
    return {
        manifestVersion: 1,
        name: 'acme-crm',
        displayName: 'Acme CRM',
        description: 'Customer relationship management app for MemberJunction',
        version: '1.0.0',
        license: 'MIT',
        icon: 'fa-solid fa-address-book',
        color: '#112233',
        publisher: {
            name: 'Acme Corp',
            email: 'support@acme.example',
            url: 'https://acme.example',
        },
        repository: 'https://github.com/acme/acme-crm',
        mjVersionRange: '>=5.0.0 <6.0.0',
        configuration: {
            schema: { type: 'object', properties: { region: { type: 'string' } } },
        },
        ...overrides,
    };
}

function makeContext(userId: string = '22222222-2222-2222-2222-222222222222'): OrchestratorContext {
    const provider = {
        Dialect: {
            PlatformKey: 'sqlserver',
            CanonicalSchemaName: (s: string) => s,
            QuoteIdentifier: (s: string) => `[${s}]`,
        },
        ExecuteSQL: vi.fn(async () => []),
    };
    return {
        ContextUser: { ID: userId } as UserInfo,
        DatabaseProvider: provider as unknown as DatabaseProviderBase,
        DatabaseConfig: {} as SkywayDatabaseConfig,
        GitHubOptions: {},
        RepoRoot: '/tmp/test-repo',
        MJVersion: '6.3.0',
    };
}

describe('UpgradeApp — manifest-derived OpenApp fields (#7693)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        openApps = [];
        nextRecordSeq = 1;
    });

    it('updates MJVersionRange to match the new manifest when upgrading from v1 to v2', async () => {
        const v1 = makeManifest({ version: '1.0.0', mjVersionRange: '>=5.0.0 <6.0.0' });
        const v2 = makeManifest({ version: '2.0.0', mjVersionRange: '>=6.0.0 <7.0.0' });

        await RecordAppInstallation({ ID: '11111111-1111-1111-1111-111111111111' } as UserInfo, v1);

        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0');
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({
            Success: true,
            ManifestJSON: JSON.stringify(v2),
        });

        const result = await UpgradeApp({ AppName: 'acme-crm', Version: '2.0.0' }, makeContext());

        expect(result.Success).toBe(true);
        const row = openApps.find((a) => a.Name === 'acme-crm');
        expect(row).toBeDefined();
        expect(row?.Version).toBe('2.0.0');
        expect(row?.MJVersionRange).toBe('>=6.0.0 <7.0.0');
    });

    it('synchronizes all manifest-derived metadata fields and clears removed optional fields', async () => {
        const v1 = makeManifest({
            version: '1.0.0',
            displayName: 'Acme CRM v1',
            description: 'Initial customer relationship management app',
            mjVersionRange: '>=5.0.0 <6.0.0',
            license: 'MIT',
            icon: 'fa-solid fa-old-icon',
            color: '#112233',
            publisher: {
                name: 'Acme Old',
                email: 'old@acme.example',
                url: 'https://old.acme.example',
            },
            configuration: { schema: { type: 'object' } },
        });
        const v2 = makeManifest({
            version: '2.0.0',
            displayName: 'Acme CRM Suite',
            description: 'Upgraded customer relationship management suite',
            mjVersionRange: '>=6.0.0 <7.0.0',
            license: undefined,
            icon: undefined,
            color: undefined,
            publisher: {
                name: 'Acme New Inc.',
            },
            configuration: undefined,
        });

        await RecordAppInstallation({ ID: '11111111-1111-1111-1111-111111111111' } as UserInfo, v1);

        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0');
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({
            Success: true,
            ManifestJSON: JSON.stringify(v2),
        });

        const result = await UpgradeApp({ AppName: 'acme-crm', Version: '2.0.0' }, makeContext());

        expect(result.Success).toBe(true);
        const row = openApps.find((a) => a.Name === 'acme-crm');
        expect(row).toMatchObject({
            Version: '2.0.0',
            DisplayName: 'Acme CRM Suite',
            Description: 'Upgraded customer relationship management suite',
            Publisher: 'Acme New Inc.',
            PublisherEmail: null,
            PublisherURL: null,
            MJVersionRange: '>=6.0.0 <7.0.0',
            License: null,
            Icon: null,
            Color: null,
            ConfigurationSchemaJSON: null,
            ManifestJSON: JSON.stringify(v2),
            Status: 'Active',
        });
    });

    it('produces the exact same manifest-derived columns as a fresh install of the target version', async () => {
        const v1 = makeManifest({
            name: 'acme-crm',
            version: '1.0.0',
            displayName: 'Acme CRM Legacy',
            description: 'Legacy v1 description for upgraded app',
            mjVersionRange: '>=5.0.0 <6.0.0',
            license: 'Apache-2.0',
            icon: 'fa-solid fa-legacy',
            color: '#000000',
            publisher: { name: 'Legacy Co', email: 'legacy@acme.example', url: 'https://legacy.acme.example' },
            configuration: { schema: { type: 'object', properties: { oldKey: { type: 'boolean' } } } },
        });
        const v2 = makeManifest({
            name: 'acme-crm',
            version: '2.0.0',
            displayName: 'Acme CRM Next',
            description: 'Next-generation CRM for MemberJunction 6',
            mjVersionRange: '>=6.1.0 <7.0.0',
            license: 'BUSL-1.1',
            icon: 'fa-solid fa-rocket',
            color: '#445566',
            publisher: { name: 'Acme Next', email: 'next@acme.example', url: 'https://next.acme.example' },
            configuration: { schema: { type: 'object', properties: { apiKey: { type: 'string' } } } },
        });

        // Fresh install of v2
        await RecordAppInstallation({ ID: '11111111-1111-1111-1111-111111111111' } as UserInfo, v2);
        const freshRow = { ...openApps[0] };

        // Reset and perform v1 install -> v2 upgrade
        openApps = [];
        await RecordAppInstallation({ ID: '11111111-1111-1111-1111-111111111111' } as UserInfo, v1);

        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0');
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({
            Success: true,
            ManifestJSON: JSON.stringify(v2),
        });

        const result = await UpgradeApp({ AppName: 'acme-crm', Version: '2.0.0' }, makeContext());
        expect(result.Success).toBe(true);
        const upgradedRow = openApps[0];

        const manifestDerivedColumns: Array<keyof FakeAppRow> = [
            'DisplayName',
            'Description',
            'Version',
            'Publisher',
            'PublisherEmail',
            'PublisherURL',
            'MJVersionRange',
            'License',
            'Icon',
            'Color',
            'ManifestJSON',
            'ConfigurationSchemaJSON',
        ];
        for (const col of manifestDerivedColumns) {
            expect(upgradedRow[col], `column ${col} should match fresh install`).toEqual(freshRow[col]);
        }
    });

    it('preserves install-provenance columns (RepositoryURL, Subpath, InstalledByUserID) across upgrades', async () => {
        const installerId = '11111111-1111-1111-1111-111111111111';
        const upgraderId = '99999999-9999-9999-9999-999999999999';
        const v1 = makeManifest({ version: '1.0.0', mjVersionRange: '>=5.0.0 <6.0.0' });
        const v2 = makeManifest({
            version: '2.0.0',
            mjVersionRange: '>=6.0.0 <7.0.0',
            repository: 'https://github.com/acme/different-upstream-url',
        });

        await RecordAppInstallation(
            { ID: installerId } as UserInfo,
            v1,
            undefined,
            undefined,
            'Active',
            undefined,
            'apps/crm',
            'https://github.com/my-org/forked-monorepo',
        );

        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0');
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({
            Success: true,
            ManifestJSON: JSON.stringify(v2),
        });

        const result = await UpgradeApp({ AppName: 'acme-crm', Version: '2.0.0' }, makeContext(upgraderId));

        expect(result.Success).toBe(true);
        const row = openApps.find((a) => a.Name === 'acme-crm');
        expect(row?.MJVersionRange).toBe('>=6.0.0 <7.0.0');
        expect(row?.RepositoryURL).toBe('https://github.com/my-org/forked-monorepo');
        expect(row?.Subpath).toBe('apps/crm');
        expect(row?.InstalledByUserID).toBe(installerId);
    });

    it('preserves SchemaName when the upgraded manifest declares no schema', async () => {
        const v1 = makeManifest({
            version: '1.0.0',
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: 'acme_crm', createIfNotExists: true },
        });
        const v2 = makeManifest({
            version: '2.0.0',
            mjVersionRange: '>=6.0.0 <7.0.0',
            schema: undefined,
        });

        await RecordAppInstallation({ ID: '11111111-1111-1111-1111-111111111111' } as UserInfo, v1);

        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0');
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({
            Success: true,
            ManifestJSON: JSON.stringify(v2),
        });

        const result = await UpgradeApp({ AppName: 'acme-crm', Version: '2.0.0' }, makeContext());

        expect(result.Success).toBe(true);
        const row = openApps.find((a) => a.Name === 'acme-crm');
        expect(row?.MJVersionRange).toBe('>=6.0.0 <7.0.0');
        expect(row?.SchemaName).toBe('acme_crm');
    });
});
