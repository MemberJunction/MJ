/**
 * Regression test for #6329: `mj app upgrade` must check whether already-installed
 * dependent apps still accept the target upgraded version before proceeding.
 *
 * Exercises the real `UpgradeApp` -> `history-recorder` -> `CheckDependencyVersionCompatibility`
 * path against an in-memory `RunView`/`Metadata` mock (no database or network).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
    SchemaName: string | null;
    MJVersionRange: string;
    License: string | null;
    Icon: string | null;
    Color: string | null;
    ManifestJSON: string;
    ConfigurationSchemaJSON: string | null;
    InstalledByUserID: string;
    Status: string;
}

interface FakeDepRow {
    OpenAppID: string;
    DependsOnAppName: string;
    VersionRange: string;
}

let openApps: FakeAppRow[] = [];
let openAppDeps: FakeDepRow[] = [];
const recordedStatusChanges: Array<{ ID: string; Status: string }> = [];
const recordedUpdates: Array<{ ID: string; Version?: string; Status?: string }> = [];

/** Extracts simple single-quoted string literals from a `Name = '...'` or `DependsOnAppName = '...'` filter. */
function extractQuotedEquals(filter: string, column: string): string | undefined {
    const match = filter.match(new RegExp(`\\b${column}\\s*=\\s*'([^']*)'`, 'i'));
    return match?.[1];
}

/** Extracts single-quoted values inside `ID IN ('a','b',...)`. */
function extractIdInList(filter: string): string[] | undefined {
    const match = filter.match(/\bID\s+IN\s*\(([^)]*)\)/i);
    if (!match) return undefined;
    return Array.from(match[1].matchAll(/'([^']*)'/g), (m) => m[1].toLowerCase());
}

function createFakeEntity(entityName: string) {
    const state: Record<string, unknown> = { ID: 'new-id', LatestResult: { CompleteMessage: '' } };
    return new Proxy(state, {
        get(target, prop) {
            if (prop === 'InnerLoad') {
                return async (key: { Values?: () => string; KeyValuePairs?: Array<{ Value: string }> }) => {
                    const id = key.KeyValuePairs?.[0]?.Value ?? key.Values?.() ?? '';
                    const found = openApps.find((a) => a.ID.toLowerCase() === String(id).toLowerCase());
                    if (!found) return false;
                    Object.assign(target, found);
                    return true;
                };
            }
            if (prop === 'NewRecord') {
                return () => {
                    target.ID = `rec-${Math.random().toString(36).slice(2, 8)}`;
                };
            }
            if (prop === 'Save') {
                return async () => {
                    if (entityName === 'MJ: Open Apps' && typeof target.ID === 'string') {
                        if (typeof target.Status === 'string') {
                            recordedStatusChanges.push({ ID: target.ID, Status: target.Status });
                        }
                        recordedUpdates.push({
                            ID: target.ID,
                            Version: typeof target.Version === 'string' ? target.Version : undefined,
                            Status: typeof target.Status === 'string' ? target.Status : undefined,
                        });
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

// The catalog permission backfill is covered in catalog-permission-backfill.test.ts; here it
// does nothing, so its warnings do not mix into the dependent-version warnings this file checks.
vi.mock('../install/catalog-permission-backfill.js', () => ({
    TrySnapshotExistingCatalogAgentsAndSkills: async () => null,
    TryBackfillNewlyAddedCatalogAgentAndSkillPermissions: async () => [],
    CatalogSnapshotTakenAfterPriorAttemptNote: () => undefined,
}));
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
        async RunView(params: { EntityName: string; ExtraFilter?: string }) {
            const filter = params.ExtraFilter ?? '';
            if (params.EntityName === 'MJ: Open App Dependencies') {
                const depName = extractQuotedEquals(filter, 'DependsOnAppName');
                const openAppId = extractQuotedEquals(filter, 'OpenAppID');
                let matches = [...openAppDeps];
                if (depName !== undefined) {
                    matches = matches.filter((d) => d.DependsOnAppName === depName);
                }
                if (openAppId !== undefined) {
                    matches = matches.filter((d) => d.OpenAppID.toLowerCase() === openAppId.toLowerCase());
                }
                return { Success: true, Results: matches };
            }
            if (params.EntityName === 'MJ: Open Apps') {
                let rows = [...openApps];
                const exactName = extractQuotedEquals(filter, 'Name');
                if (exactName !== undefined) {
                    rows = rows.filter((a) => a.Name === exactName);
                }
                const idIn = extractIdInList(filter);
                if (idIn) {
                    rows = rows.filter((a) => idIn.includes(a.ID.toLowerCase()));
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
import { FetchManifestFromGitHub, GetLatestVersion } from '../github/github-client.js';
import { RunAppMigrations } from '../install/migration-runner.js';
import { PreflightAppPackages, AddAppPackages } from '../install/package-manager.js';

function makeManifest(name: string, version: string): string {
    return JSON.stringify({
        manifestVersion: 1,
        name,
        displayName: name,
        description: `${name} test app`,
        version,
        publisher: { name: 'Test' },
        repository: `https://github.com/test/${name}`,
        mjVersionRange: '>=6.0.0 <7.0.0',
        dependencies: {},
    });
}

function makeAppRow(id: string, name: string, version: string, status: string = 'Active'): FakeAppRow {
    return {
        ID: id,
        Name: name,
        DisplayName: name,
        Description: null,
        Version: version,
        Publisher: 'Test',
        PublisherEmail: null,
        PublisherURL: null,
        RepositoryURL: `https://github.com/test/${name}`,
        SchemaName: null,
        MJVersionRange: '>=6.0.0 <7.0.0',
        License: null,
        Icon: null,
        Color: null,
        ManifestJSON: makeManifest(name, version),
        ConfigurationSchemaJSON: null,
        InstalledByUserID: 'user-1',
        Status: status,
    };
}

function makeContext(warnings: string[] = []): OrchestratorContext {
    return {
        ContextUser: { ID: 'user-1' },
        DatabaseProvider: { Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s } },
        DatabaseConfig: {},
        GitHubOptions: {},
        RepoRoot: '/tmp/test-repo',
        MJVersion: '6.2.0',
        Callbacks: {
            OnWarn: (_phase: string, message: string) => {
                warnings.push(message);
            },
        },
    } as unknown as OrchestratorContext;
}

describe('UpgradeApp — dependent app version compatibility check (#6329)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        recordedStatusChanges.length = 0;
        recordedUpdates.length = 0;
        openApps = [
            makeAppRow('11111111-1111-1111-1111-111111111111', 'app-a', '1.0.0'),
            makeAppRow('22222222-2222-2222-2222-222222222222', 'app-b', '1.0.0'),
        ];
        openAppDeps = [
            {
                OpenAppID: '22222222-2222-2222-2222-222222222222',
                DependsOnAppName: 'app-a',
                VersionRange: '^1.0.0',
            },
        ];
        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0');
        vi.mocked(FetchManifestFromGitHub).mockImplementation(async (_repoUrl: string, version?: string) => ({
            Success: true,
            ManifestJSON: makeManifest('app-a', version ?? '2.0.0'),
        }));
    });

    it('refuses to upgrade when an installed dependent app declares an incompatible version range', async () => {
        const result = await UpgradeApp({ AppName: 'app-a', Version: '2.0.0' }, makeContext());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('app-b');
        expect(result.ErrorMessage).toContain('^1.0.0');
        expect(result.ErrorMessage).toContain('2.0.0');
        expect(result.ErrorMessage).toContain('--force');
        expect(recordedStatusChanges).toEqual([]);
        expect(vi.mocked(PreflightAppPackages)).not.toHaveBeenCalled();
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
        expect(vi.mocked(AddAppPackages)).not.toHaveBeenCalled();
    });

    it('reports every incompatible dependent and excludes compatible ones', async () => {
        openApps.push(
            makeAppRow('33333333-3333-3333-3333-333333333333', 'app-c', '1.0.0'),
            makeAppRow('44444444-4444-4444-4444-444444444444', 'app-d', '1.0.0'),
        );
        openAppDeps.push(
            {
                OpenAppID: '33333333-3333-3333-3333-333333333333',
                DependsOnAppName: 'app-a',
                VersionRange: '>=1.0.0 <1.5.0',
            },
            {
                OpenAppID: '44444444-4444-4444-4444-444444444444',
                DependsOnAppName: 'app-a',
                VersionRange: '>=1.0.0 <3.0.0',
            },
        );

        const result = await UpgradeApp({ AppName: 'app-a', Version: '2.0.0' }, makeContext());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('app-b');
        expect(result.ErrorMessage).toContain('app-c');
        expect(result.ErrorMessage).toContain('>=1.0.0 <1.5.0');
        expect(result.ErrorMessage).not.toContain('app-d');
    });

    it('matches dependent app IDs case-insensitively across UUID casings', async () => {
        openApps = [
            makeAppRow('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'app-a', '1.0.0'),
            makeAppRow('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'app-b', '1.0.0'),
        ];
        openAppDeps = [
            {
                OpenAppID: 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB',
                DependsOnAppName: 'app-a',
                VersionRange: '^1.0.0',
            },
        ];

        const result = await UpgradeApp({ AppName: 'app-a', Version: '2.0.0' }, makeContext());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('app-b');
    });

    it('allows upgrade when all dependent apps accept the new version', async () => {
        vi.mocked(GetLatestVersion).mockResolvedValue('1.5.0');
        const warnings: string[] = [];

        const result = await UpgradeApp({ AppName: 'app-a', Version: '1.5.0' }, makeContext(warnings));

        expect(result.ErrorMessage).toBeUndefined();
        expect(result.Success).toBe(true);
        expect(warnings).toEqual([]);
        expect(recordedUpdates.some((u) => u.Version === '1.5.0')).toBe(true);
    });

    it('ignores removed dependent apps and unconstrained ranges', async () => {
        openApps = [
            makeAppRow('11111111-1111-1111-1111-111111111111', 'app-a', '1.0.0'),
            makeAppRow('22222222-2222-2222-2222-222222222222', 'app-b', '1.0.0', 'Removed'),
            makeAppRow('33333333-3333-3333-3333-333333333333', 'app-c', '1.0.0', 'Active'),
            makeAppRow('44444444-4444-4444-4444-444444444444', 'app-d', '1.0.0', 'Active'),
            makeAppRow('55555555-5555-5555-5555-555555555555', 'app-e', '1.0.0', 'Active'),
        ];
        openAppDeps = [
            { OpenAppID: '22222222-2222-2222-2222-222222222222', DependsOnAppName: 'app-a', VersionRange: '^1.0.0' },
            { OpenAppID: '33333333-3333-3333-3333-333333333333', DependsOnAppName: 'app-a', VersionRange: '*' },
            { OpenAppID: '44444444-4444-4444-4444-444444444444', DependsOnAppName: 'app-a', VersionRange: 'latest' },
            { OpenAppID: '55555555-5555-5555-5555-555555555555', DependsOnAppName: 'app-a', VersionRange: '' },
        ];
        const warnings: string[] = [];

        const result = await UpgradeApp({ AppName: 'app-a', Version: '2.0.0' }, makeContext(warnings));

        expect(result.ErrorMessage).toBeUndefined();
        expect(result.Success).toBe(true);
        expect(warnings).toEqual([]);
    });

    it('warns via OnWarn and proceeds when Force is true', async () => {
        const warnings: string[] = [];

        const result = await UpgradeApp({ AppName: 'app-a', Version: '2.0.0', Force: true }, makeContext(warnings));

        expect(result.ErrorMessage).toBeUndefined();
        expect(result.Success).toBe(true);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('app-b');
        expect(warnings[0]).toContain('^1.0.0');
        expect(warnings[0]).toContain('2.0.0');
        expect(warnings[0]).toContain('--force');
    });
});
