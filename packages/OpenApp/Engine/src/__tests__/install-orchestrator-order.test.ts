/**
 * Orchestration-level tests for InstallApp's dependency handling.
 *
 * These exercise the "outer shell" — the control flow that resolves an app's
 * dependency graph and installs each member in the right order — while STUBBING
 * every heavy/external collaborator (GitHub fetch, schema DDL, Skyway migrations,
 * npm, config writes, DB records). The dependency resolver and manifest schema
 * are kept real, so this proves the orchestrator:
 *
 *   1. installs transitive dependencies before their dependents (topo order),
 *   2. installs each app exactly once even in a diamond graph, and
 *   3. detects a cross-repo cycle up front and performs NO install work.
 *
 * The de-dup assertion is the key proof of the `_skipDependencyResolution` flow:
 * since the stubs report nothing as installed, a regression that let dependency
 * installs re-resolve their own subtrees would install the shared dep multiple
 * times (and in the wrong order).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ── Stub every external collaborator the install path touches ──────────────
// The template-user step loads the record-cloning engine, which this file's mocks don't provide for.
vi.mock('../install/template-user.js', () => ({
    OfferTemplateUser: vi.fn(),
    NamesFromEmail: vi.fn(),
    TEMPLATE_USER_ENV: {},
}));
vi.mock('../github/github-client.js', () => ({
    FetchManifestFromGitHub: vi.fn(),
    DownloadMigrations: vi.fn(),
    GetLatestVersion: vi.fn(),
    ValidateGitHubTag: vi.fn(),
    // The orchestrator derives an optional in-repo subpath from the Source URL;
    // keep the real parser so single-app URLs resolve to `undefined` (root manifest).
    ParseGitHubUrl: (repoUrl: string) => {
        const m = repoUrl.match(/github\.com\/([^/?#]+)\/([^/?#]+)((?:\/[^?#]+)*)/);
        if (!m) return null;
        const sub = (m[3] ?? '').replace(/^\/+|\/+$/g, '');
        return { Owner: m[1], Repo: m[2].replace(/\.git$/, ''), Subpath: sub.length ? sub : undefined };
    },
    ListGitHubReleases: vi.fn(),
    ListGitHubTags: vi.fn(),
}));
// Spread the real module so ValidateSchemaName is the genuine rule (these suites declare
// ordinary schema names, so it always passes); only the DB-touching functions are stubbed.
vi.mock('../install/schema-manager.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../install/schema-manager.js')>()),
    CreateAppSchema: vi.fn(),
    // Default: the installer may migrate the app schema. Tests of the #4756 gate override it.
    CheckCanMigrateAppSchema: vi.fn(async () => ({ Success: true })),
    EnsurePostgreSQLAppSchemaPrivileges: vi.fn(async () => ({ Success: true })),
    DropAppSchema: vi.fn(),
    SchemaExists: vi.fn(),
    EscapeSqlString: (s: string) => s,
}));
vi.mock('../install/migration-runner.js', () => ({ RunAppMigrations: vi.fn() }));
vi.mock('../install/package-manager.js', () => ({
    AddAppPackages: vi.fn(),
    RemoveAppPackages: vi.fn(),
    RunPackageInstallAsync: vi.fn(),
    BumpPrefixedDependencies: vi.fn(),
    PreflightAppPackages: vi.fn(async () => ({ Success: true, Checks: [], Warnings: [] })),
    ListPackageStepFiles: vi.fn(() => []),
}));
vi.mock('../install/config-manager.js', () => ({
    AddServerDynamicPackages: vi.fn(),
    AddClientDynamicPackages: vi.fn(),
    RemoveServerDynamicPackages: vi.fn(),
    PruneDynamicPackagesNotInManifest: vi.fn(() => ({ Success: true })),
    AddPublicPages: vi.fn(() => ({ Success: true })),
    CheckPublicPageSlugConflicts: vi.fn(() => ({ Success: true })),
    ToggleServerDynamicPackages: vi.fn(),
    AddEntityPackageMapping: vi.fn(),
    RemoveEntityPackageMapping: vi.fn(),
    AddExcludeSchema: vi.fn(() => ({ Success: true })),
    RemoveExcludeSchema: vi.fn(() => ({ Success: true })),
}));
vi.mock('../install/history-recorder.js', async (importOriginal) => {
    const { MockHistoryRecorder } = await import('./helpers/history-recorder-mock.js');
    return MockHistoryRecorder(await importOriginal());
});
vi.mock('@memberjunction/core', () => ({
    // Only CreateTransactionGroup is used on the install path.
    Metadata: class { async CreateTransactionGroup() { return { Submit: async () => true }; } },
    RunView: class {},
    BaseEntity: class {},
    DatabaseProviderBase: class {},
}));

import { InstallApp, UpgradeApp } from '../install/install-orchestrator.js';
import type { OrchestratorContext } from '../install/install-orchestrator.js';
import type { InstalledAppInfo } from '../types/open-app-types.js';
import { FetchManifestFromGitHub, DownloadMigrations, GetLatestVersion, ListGitHubReleases, ListGitHubTags, ValidateGitHubTag } from '../github/github-client.js';
import { CheckCanMigrateAppSchema, CreateAppSchema, DropAppSchema, EnsurePostgreSQLAppSchemaPrivileges, SchemaExists } from '../install/schema-manager.js';
import { RunAppMigrations } from '../install/migration-runner.js';
import { AddAppPackages, RunPackageInstallAsync, BumpPrefixedDependencies, PreflightAppPackages } from '../install/package-manager.js';
import { AddServerDynamicPackages, AddClientDynamicPackages, ToggleServerDynamicPackages, AddEntityPackageMapping, RemoveEntityPackageMapping, PruneDynamicPackagesNotInManifest, AddExcludeSchema, AddPublicPages, CheckPublicPageSlugConflicts } from '../install/config-manager.js';
import {
    RecordAppInstallation,
    RecordInstallHistoryEntry,
    RecordAppDependencies,
    SetAppStatus,
    FindInstalledApp,
    ListInstalledApps,
    CheckSchemaSharedByOtherApps,
    UpdateAppRecord,
    ReplaceAppDependenciesAtomically,
} from '../install/history-recorder.js';

/** Records the name of each app as it reaches the "record installation" step. */
const installSequence: string[] = [];

/** Builds a valid mj-app.json string for a test app with the given dependencies. */
function manifestJSON(name: string, deps: Record<string, { version: string; repository: string }>): string {
    return JSON.stringify({
        manifestVersion: 1,
        name,
        displayName: name,
        description: `${name} test app description`,
        version: '1.0.0',
        publisher: { name: 'Test' },
        repository: `https://github.com/test/${name}`,
        mjVersionRange: '>=5.0.0 <6.0.0',
        schema: { name: `test_${name.replace(/-/g, '_')}` },
        packages: {},
        dependencies: deps,
    });
}

function dep(name: string): { version: string; repository: string } {
    return { version: '^1.0.0', repository: `https://github.com/test/${name}` };
}

/** Wires the GitHub fetch stub to serve a fixed set of manifests by repo URL. */
function serveManifests(byRepoUrl: Record<string, string>): void {
    vi.mocked(FetchManifestFromGitHub).mockImplementation(async (repoUrl: string) => {
        const json = byRepoUrl[repoUrl];
        return json
            ? { Success: true, ManifestJSON: json }
            : { Success: false, ErrorMessage: `no manifest for ${repoUrl}` };
    });
}

// Minimal context — the stubbed collaborators ignore the provider/user objects,
// so a cast is sufficient for wiring (no real DB or GitHub is contacted).
// CanonicalSchemaName is the one Dialect member HandleSchemaCreation calls directly.
const context = {
    ContextUser: {},
    DatabaseProvider: { Dialect: { CanonicalSchemaName: (s: string) => s } },
    DatabaseConfig: {},
    GitHubOptions: {},
    RepoRoot: '/tmp/test-repo',
    MJVersion: '5.37.0',
} as unknown as OrchestratorContext;

describe('InstallApp dependency orchestration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;

        // Default happy-path stubs for every install step.
        vi.mocked(SchemaExists).mockResolvedValue(false);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined); // nothing installed yet
        vi.mocked(ListInstalledApps).mockResolvedValue([]);

        // Dependency version resolution (B26): deps declare '^1.0.0'; offer a satisfying tag,
        // and let the pinned-version tag validation pass so the dep install proceeds.
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(ValidateGitHubTag).mockResolvedValue({ Exists: true });

        // The marker: capture install order as each app is recorded.
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
    });

    it('installs a diamond graph leaf-first, each app exactly once', async () => {
        // app-root -> app-a, app-b ;  app-a -> app-common ;  app-b -> app-common
        serveManifests({
            'https://github.com/test/app-root': manifestJSON('app-root', { 'app-a': dep('app-a'), 'app-b': dep('app-b') }),
            'https://github.com/test/app-a': manifestJSON('app-a', { 'app-common': dep('app-common') }),
            'https://github.com/test/app-b': manifestJSON('app-b', { 'app-common': dep('app-common') }),
            'https://github.com/test/app-common': manifestJSON('app-common', {}),
        });

        const result = await InstallApp({ Source: 'https://github.com/test/app-root' }, context);

        expect(result.Success).toBe(true);
        // common before both dependents; root last; common exactly once.
        expect(installSequence).toEqual(['app-common', 'app-a', 'app-b', 'app-root']);
        expect(installSequence.filter((n) => n === 'app-common').length).toBe(1);
    });

    it('installs a deep transitive chain in dependency order', async () => {
        // root -> a -> b -> c
        serveManifests({
            'https://github.com/test/app-root': manifestJSON('app-root', { 'app-a': dep('app-a') }),
            'https://github.com/test/app-a': manifestJSON('app-a', { 'app-b': dep('app-b') }),
            'https://github.com/test/app-b': manifestJSON('app-b', { 'app-c': dep('app-c') }),
            'https://github.com/test/app-c': manifestJSON('app-c', {}),
        });

        const result = await InstallApp({ Source: 'https://github.com/test/app-root' }, context);

        expect(result.Success).toBe(true);
        expect(installSequence).toEqual(['app-c', 'app-b', 'app-a', 'app-root']);
    });

    it('resolves each dependency version once and installs the version the graph fetched (#3310)', async () => {
        serveManifests({
            'https://github.com/test/app-root': manifestJSON('app-root', { 'app-common': dep('app-common') }),
            'https://github.com/test/app-common': manifestJSON('app-common', {}),
        });
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0', '1.3.0', '2.0.0']);

        const result = await InstallApp({ Source: 'https://github.com/test/app-root' }, context);

        expect(result.Success).toBe(true);
        // Resolved during graph construction only, not again at install time.
        expect(vi.mocked(ListGitHubTags).mock.calls.filter(([url]) => url === 'https://github.com/test/app-common')).toHaveLength(1);
        const commonFetches = vi.mocked(FetchManifestFromGitHub).mock.calls
            .filter(([repoUrl]) => repoUrl === 'https://github.com/test/app-common')
            .map(([, version]) => version);
        // The graph fetch and the dependency install both use the resolved 1.3.0.
        expect(commonFetches).toEqual(['1.3.0', '1.3.0']);
    });

    it('fails before installing anything when two dependents need conflicting versions (#3310)', async () => {
        serveManifests({
            'https://github.com/test/app-root': manifestJSON('app-root', { 'app-a': dep('app-a'), 'app-b': dep('app-b') }),
            'https://github.com/test/app-a': manifestJSON('app-a', { 'app-common': dep('app-common') }),
            'https://github.com/test/app-b': manifestJSON('app-b', {
                'app-common': { version: '^2.0.0', repository: 'https://github.com/test/app-common' },
            }),
            'https://github.com/test/app-common': manifestJSON('app-common', {}),
        });
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0', '2.0.0']);

        const result = await InstallApp({ Source: 'https://github.com/test/app-root' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain("'app-a' requires '^1.0.0'");
        expect(result.ErrorMessage).toContain("'app-b' requires '^2.0.0'");
        expect(installSequence).toEqual([]);
    });

    it('skips already-installed dependencies but still installs the rest in order', async () => {
        serveManifests({
            'https://github.com/test/app-root': manifestJSON('app-root', { 'app-a': dep('app-a'), 'app-common': dep('app-common') }),
            'https://github.com/test/app-a': manifestJSON('app-a', { 'app-common': dep('app-common') }),
            'https://github.com/test/app-common': manifestJSON('app-common', {}),
        });
        // app-common is already installed at a compatible version. The record must
        // carry ManifestJSON/Status because the client-bootstrap regen reads them.
        vi.mocked(ListInstalledApps).mockResolvedValue([
            {
                Name: 'app-common',
                Version: '1.0.0',
                RepositoryURL: 'https://github.com/test/app-common',
                Status: 'Active',
                ManifestJSON: manifestJSON('app-common', {}),
            },
        ] as unknown as Awaited<ReturnType<typeof ListInstalledApps>>);

        const result = await InstallApp({ Source: 'https://github.com/test/app-root' }, context);

        expect(result.Success).toBe(true);
        // app-common is NOT (re)installed; app-a then app-root are.
        expect(installSequence).not.toContain('app-common');
        expect(installSequence).toEqual(['app-a', 'app-root']);
    });

    it('forwards AllowDoubleUnderscoreSchema from the parent install to every dependency install', async () => {
        // Dependency uses a '__'-prefixed schema; flag must reach the dep's schema creation.
        serveManifests({
            'https://github.com/test/app-root': manifestJSON('app-root', { 'app-common': dep('app-common') }),
            'https://github.com/test/app-common': manifestJSON('app-common', {}),
        });

        const result = await InstallApp(
            { Source: 'https://github.com/test/app-root', AllowDoubleUnderscoreSchema: true },
            context,
        );

        expect(result.Success).toBe(true);
        // Every CreateAppSchema call (one per app installed) should carry allowDoubleUnderscore: true.
        const createCalls = vi.mocked(CreateAppSchema).mock.calls;
        expect(createCalls.length).toBe(2); // common + root
        for (const call of createCalls) {
            // Signature: (schemaName, dbProvider, { allowDoubleUnderscore })
            expect((call[2] as { allowDoubleUnderscore?: boolean }).allowDoubleUnderscore).toBe(true);
        }
    });

    it('detects a cross-repo cycle up front and performs no install work', async () => {
        // root -> a -> b -> a  (cycle)
        serveManifests({
            'https://github.com/test/app-root': manifestJSON('app-root', { 'app-a': dep('app-a') }),
            'https://github.com/test/app-a': manifestJSON('app-a', { 'app-b': dep('app-b') }),
            'https://github.com/test/app-b': manifestJSON('app-b', { 'app-a': dep('app-a') }),
        });

        const result = await InstallApp({ Source: 'https://github.com/test/app-root' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage?.toLowerCase()).toContain('circular');
        // Nothing was installed — failure happened during resolution, before side effects.
        expect(installSequence).toEqual([]);
        expect(vi.mocked(CreateAppSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(RecordAppInstallation)).not.toHaveBeenCalled();
    });
});

describe('HandleMigrations — platform-aware dialect directory', () => {
    // A full Open App (schema + migrations) like the per-connector Integrations apps.
    const fullAppJSON = JSON.stringify({
        manifestVersion: 1, name: 'connector-hubspot', displayName: 'HubSpot Connector',
        description: 'HubSpot connector test app description', version: '1.0.0', publisher: { name: 'Test' },
        repository: 'https://github.com/MemberJunction/Integrations', mjVersionRange: '>=5.0.0 <6.0.0',
        schema: { name: 'mj_connector_hubspot', createIfNotExists: true },
        migrations: { directory: 'migrations', engine: 'skyway' },
        packages: { server: [{ name: '@memberjunction/connector-hubspot', role: 'bootstrap', startupExport: 'registerConnector' }] },
    });
    const source = 'https://github.com/MemberJunction/Integrations/CRM/HubSpot';
    const ctxFor = (platformKey: string) =>
        ({ ...context, DatabaseProvider: { Dialect: { PlatformKey: platformKey, CanonicalSchemaName: (s: string) => s } }, DatabaseConfig: {} } as unknown as OrchestratorContext);

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(SchemaExists).mockResolvedValue(false);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true, MigrationsApplied: 1, AppliedFiles: ['V1__x.sql'] });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] } as never);
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true } as never);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined as never);
        vi.mocked(FindInstalledApp).mockResolvedValue(null);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordAppInstallation).mockResolvedValue('id-hubspot');
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: fullAppJSON });
        vi.mocked(DownloadMigrations).mockResolvedValue({ Success: true, LocalPath: '/tmp/m', Files: ['V1__x.sql'] });
    });

    it('downloads migrations/ on SQL Server', async () => {
        const r = await InstallApp({ Source: source }, ctxFor('sqlserver'));
        expect(r.Success).toBe(true);
        expect(vi.mocked(DownloadMigrations)).toHaveBeenCalledWith(
            // 7th arg is the manifest's own name: a package-tagged monorepo tags
            // `@memberjunction/connector-hubspot@1.0.0`, never the folder form `CRM-HubSpot@1.0.0`,
            // and this call always has a version so it never falls back to HEAD.
            'https://github.com/MemberJunction/Integrations', '1.0.0', 'migrations', expect.any(String), expect.anything(), 'CRM/HubSpot', 'connector-hubspot',
        );
    });

    it('downloads migrations-pg/ on PostgreSQL', async () => {
        const r = await InstallApp({ Source: source }, ctxFor('postgresql'));
        expect(r.Success).toBe(true);
        expect(vi.mocked(DownloadMigrations)).toHaveBeenCalledWith(
            // The PG probe reads a 404 as "no PG variant here", so without the app name a
            // package-tagged monorepo app's PG migrations would be skipped SILENTLY on this line.
            'https://github.com/MemberJunction/Integrations', '1.0.0', 'migrations-pg', expect.any(String), expect.anything(), 'CRM/HubSpot', 'connector-hubspot',
        );
    });

    it('falls back to migrations/ on PostgreSQL only when migrations-pg/ is NotFound and clears stale files first', async () => {
        vi.mocked(DownloadMigrations)
            .mockImplementationOnce(async (_repo, _ver, _dir, localDir: string) => {
                // Simulate a stale file left in localDir before fallback.
                writeFileSync(join(localDir, 'V0__stale_pg.sql'), '-- stale');
                return { Success: false, NotFound: true, ErrorMessage: 'No .sql files found under migrations-pg' };
            })
            .mockImplementationOnce(async (_repo, _ver, _dir, localDir: string) => {
                expect(readdirSync(localDir)).toEqual([]);
                writeFileSync(join(localDir, 'V1__fallback.sql'), '-- fallback');
                return { Success: true, LocalPath: localDir, Files: ['V1__fallback.sql'] };
            });

        const r = await InstallApp({ Source: source }, ctxFor('postgresql'));
        expect(r.Success).toBe(true);
        expect(vi.mocked(DownloadMigrations)).toHaveBeenCalledTimes(2);
        expect(vi.mocked(DownloadMigrations).mock.calls[0][2]).toBe('migrations-pg');
        expect(vi.mocked(DownloadMigrations).mock.calls[1][2]).toBe('migrations');
    });

    it('does not fall back to migrations/ on PostgreSQL when migrations-pg/ fails with a hard error', async () => {
        vi.mocked(DownloadMigrations).mockResolvedValue({
            Success: false,
            ErrorMessage: 'Failed to download migrations: Extracted migration files exceed maximum total size of 536870912 bytes',
        });

        const r = await InstallApp({ Source: source }, ctxFor('postgresql'));
        expect(r.Success).toBe(false);
        expect(r.ErrorMessage).toMatch(/maximum total size/i);
        expect(RunAppMigrations).not.toHaveBeenCalled();
        const requestedDirs = vi.mocked(DownloadMigrations).mock.calls.map((c) => c[2]);
        expect(requestedDirs.length).toBeGreaterThan(0);
        expect(requestedDirs.every((d) => d === 'migrations-pg')).toBe(true);
    });

    /** The temp dir the engine created for this install (4th arg of the download call). */
    function downloadedTempDir(): string {
        const call = vi.mocked(DownloadMigrations).mock.calls[0];
        return call[3] as string;
    }

    it('removes the migration temp directory after a successful install', async () => {
        const r = await InstallApp({ Source: source }, ctxFor('sqlserver'));
        expect(r.Success).toBe(true);
        // Without cleanup, every install/upgrade leaves a copy of the app's .sql files in the OS temp dir.
        expect(existsSync(downloadedTempDir())).toBe(false);
    });

    it('removes the migration temp directory even when the migration run fails', async () => {
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: false, ErrorMessage: 'V2 failed' });
        const r = await InstallApp({ Source: source }, ctxFor('sqlserver'));
        expect(r.Success).toBe(false);
        expect(existsSync(downloadedTempDir())).toBe(false);
    });
});

/**
 * Rollback of a FAILED install.
 *
 * Migrations apply per-migration, so a set that fails partway leaves earlier files
 * committed — the database will not undo them. The install's all-or-nothing guarantee
 * therefore has to be a compensating action, and it has to reach everything the install
 * wrote: the app's own schema AND the rows its migrations seeded into the SHARED core
 * schema, which dropping the app schema cannot reach.
 */
describe('InstallApp — compensation when migrations fail', () => {
    const withTeardown = JSON.stringify({
        manifestVersion: 1, name: 'connector-hubspot', displayName: 'HubSpot Connector',
        description: 'HubSpot connector test app description', version: '1.0.0', publisher: { name: 'Test' },
        repository: 'https://github.com/MemberJunction/Integrations', mjVersionRange: '>=5.0.0 <6.0.0',
        schema: { name: 'mj_connector_hubspot', createIfNotExists: true },
        migrations: { directory: 'migrations', teardownDirectory: 'teardown', engine: 'skyway' },
        packages: {},
    });
    const noTeardown = JSON.stringify({
        manifestVersion: 1, name: 'connector-hubspot', displayName: 'HubSpot Connector',
        description: 'HubSpot connector test app description', version: '1.0.0', publisher: { name: 'Test' },
        repository: 'https://github.com/MemberJunction/Integrations', mjVersionRange: '>=5.0.0 <6.0.0',
        schema: { name: 'mj_connector_hubspot', createIfNotExists: true },
        migrations: { directory: 'migrations', engine: 'skyway' },
        packages: {},
    });
    const source = 'https://github.com/MemberJunction/Integrations/CRM/HubSpot';
    const warnings: string[] = [];
    const errors: { Phase: string; Message: string }[] = [];
    const progressMessages: string[] = [];
    const ctx = () => ({
        ...context,
        DatabaseProvider: { Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s } },
        DatabaseConfig: {},
        Callbacks: {
            OnWarn: (_phase: string, message: string) => { warnings.push(message); },
            OnError: (phase: string, message: string) => { errors.push({ Phase: phase, Message: message }); },
            OnProgress: (_phase: string, message: string) => { progressMessages.push(message); },
        },
    } as unknown as OrchestratorContext);

    beforeEach(() => {
        vi.clearAllMocks();
        warnings.length = 0;
        errors.length = 0;
        progressMessages.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(false);
        // The schema is created THIS run, which is what licenses tearing it down again.
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true, Created: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(FindInstalledApp).mockResolvedValue(null);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined as never);
        // No teardown scripts on disk — enough to prove the teardown path was entered
        // without needing real files.
        vi.mocked(DownloadMigrations).mockResolvedValue({ Success: true, LocalPath: '/tmp/m', Files: [] });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: false, ErrorMessage: 'deadlock victim (1205)' });
    });

    /** The teardown download is the observable signal that step 2 ran. */
    const teardownAttempted = () =>
        vi.mocked(DownloadMigrations).mock.calls.some((c) => c[2] === 'teardown');

    it('drops the schema it created when migrations fail', async () => {
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: withTeardown });
        const r = await InstallApp({ Source: source }, ctx());
        expect(r.Success).toBe(false);
        expect(vi.mocked(DropAppSchema)).toHaveBeenCalledWith('mj_connector_hubspot', expect.anything(), expect.anything());
    });

    it("runs the app's teardown scripts, so rows seeded into the shared core schema do not orphan", async () => {
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: withTeardown });
        await InstallApp({ Source: source }, ctx());
        expect(teardownAttempted()).toBe(true);
    });

    it('still drops the schema even though the teardown step also ran (no step short-circuits another)', async () => {
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: withTeardown });
        await InstallApp({ Source: source }, ctx());
        expect(teardownAttempted()).toBe(true);
        expect(vi.mocked(DropAppSchema)).toHaveBeenCalled();
    });

    it('warns instead of claiming a clean rollback when the app declares no teardownDirectory', async () => {
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: noTeardown });
        await InstallApp({ Source: source }, ctx());
        expect(teardownAttempted()).toBe(false);
        expect(warnings.some((w) => w.includes('teardownDirectory') && w.includes('WILL remain'))).toBe(true);
        expect(vi.mocked(DropAppSchema)).toHaveBeenCalled();
    });

    // The second call site: every migration commits, then recording the installation fails.
    // Proven end-to-end on a real instance; pinned here so it cannot regress silently.
    it('compensates when recording the installation fails after migrations succeed', async () => {
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: withTeardown });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true, MigrationsApplied: 7, AppliedFiles: [] });
        vi.mocked(RecordAppInstallation).mockRejectedValue(new Error('forced record failure'));

        const r = await InstallApp({ Source: source }, ctx());

        expect(r.Success).toBe(false);
        expect(teardownAttempted()).toBe(true);
        expect(vi.mocked(DropAppSchema)).toHaveBeenCalledWith('mj_connector_hubspot', expect.anything(), expect.anything());
    });

    it('warns that a reinstall may fail when an app has migrations but no teardownDirectory', async () => {
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: noTeardown });
        await InstallApp({ Source: source }, ctx());
        const warning = warnings.find((w) => w.includes('teardownDirectory'));
        expect(warning).toBeDefined();
        expect(warning).toContain('WILL remain');
        expect(warning).toContain('primary-key violation');
    });

    it('does NOT tear down a schema it did not create (reused/adopted schema is left alone)', async () => {
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: withTeardown });
        // An ALREADY-EXISTING schema adopted via createIfNotExists: HandleSchemaCreation returns
        // Created: false, so this run did not create it and must not tear it down — it may hold
        // data we did not put there.
        vi.mocked(SchemaExists).mockResolvedValue(true);
        const r = await InstallApp({ Source: source }, ctx());
        expect(r.Success).toBe(false);
        expect(vi.mocked(CreateAppSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(DropAppSchema)).not.toHaveBeenCalled();
        expect(teardownAttempted()).toBe(false);
    });

    // DropAppSchema reports a failed DROP by RESOLVING to { Success: false }, never by throwing,
    // so the rollback's try/catch alone cannot see it. Without checking the result the operator is
    // told the schema was dropped while it is still sitting in the database.
    it('reports a failed schema drop during rollback instead of announcing success', async () => {
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: withTeardown });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: false, ErrorMessage: 'schema is not empty' });

        const r = await InstallApp({ Source: source }, ctx());

        expect(r.Success).toBe(false);
        expect(vi.mocked(DropAppSchema)).toHaveBeenCalled();
        expect(
            errors.some((e) => e.Phase === 'Rollback' && e.Message.includes('mj_connector_hubspot') && e.Message.includes('schema is not empty')),
        ).toBe(true);
        expect(progressMessages.some((m) => m.includes('dropped successfully'))).toBe(false);
    });
});

/**
 * #3506: the compensation's teardown step running real (stubbed-provider) SQL.
 *
 * Teardown and schema drop each fail where the other succeeds — a core row pinned by an FK from
 * the app's schema blocks teardown until the drop; a teardown script reading an app table needs
 * the schema. So compensation runs teardown with the schema intact and, if that fails, once more
 * after the drop. The scripts are downloaded before the migrations run, so a rollback after a
 * network failure needs no second download.
 */
describe('InstallApp — compensation teardown runs the downloaded scripts (#3506)', () => {
    const manifestJson = JSON.stringify({
        manifestVersion: 1, name: 'connector-hubspot', displayName: 'HubSpot Connector',
        description: 'HubSpot connector test app description', version: '1.0.0', publisher: { name: 'Test' },
        repository: 'https://github.com/MemberJunction/Integrations', mjVersionRange: '>=5.0.0 <6.0.0',
        schema: { name: 'mj_connector_hubspot', createIfNotExists: true },
        migrations: { directory: 'migrations', teardownDirectory: 'teardown', engine: 'skyway' },
        packages: {},
    });
    const source = 'https://github.com/MemberJunction/Integrations/CRM/HubSpot';
    const TEARDOWN_SQL = "DELETE FROM [${mjSchema}].[Integration] WHERE ID = 'int-1';";
    const RESOLVED_SQL = "DELETE FROM [__mj].[Integration] WHERE ID = 'int-1';";
    const warnings: string[] = [];
    const errors: { Phase: string; Message: string }[] = [];

    /** Records the order of teardown statements and schema drops across the rollback. */
    const events: string[] = [];
    let teardownOutcomes: Array<'ok' | 'fail'> = [];
    const executeSQL = vi.fn(async (sql: string) => {
        if (sql === RESOLVED_SQL) {
            const outcome = teardownOutcomes.shift() ?? 'ok';
            events.push(`teardown:${outcome}`);
            if (outcome === 'fail') {
                throw new Error('The DELETE statement conflicted with the REFERENCE constraint (547)');
            }
        }
        return [];
    });
    const rollbackTransaction = vi.fn(async () => {});
    const ctx = () => ({
        ...context,
        DatabaseProvider: {
            Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s },
            ExecuteSQL: executeSQL,
            BeginTransaction: vi.fn(async () => {}),
            CommitTransaction: vi.fn(async () => {}),
            RollbackTransaction: rollbackTransaction,
        },
        DatabaseConfig: {},
        Callbacks: {
            OnWarn: (_phase: string, message: string) => { warnings.push(message); },
            OnError: (phase: string, message: string) => { errors.push({ Phase: phase, Message: message }); },
        },
    } as unknown as OrchestratorContext);

    const teardownDownloads = () => vi.mocked(DownloadMigrations).mock.calls.filter((c) => c[2] === 'teardown');
    const teardownStatements = () => executeSQL.mock.calls.filter((c) => c[0] === RESOLVED_SQL).length;

    beforeEach(() => {
        vi.clearAllMocks();
        warnings.length = 0;
        errors.length = 0;
        events.length = 0;
        teardownOutcomes = [];
        vi.mocked(SchemaExists).mockResolvedValue(false);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockImplementation(async () => {
            events.push('drop');
            return { Success: true };
        });
        vi.mocked(FindInstalledApp).mockResolvedValue(null);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined as never);
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: manifestJson });
        // Only the teardown folder carries a script; the migration download stays empty.
        vi.mocked(DownloadMigrations).mockImplementation(async (_repo, _ver, dir: string, localDir: string) => {
            if (dir !== 'teardown') {
                return { Success: true, LocalPath: localDir, Files: [] };
            }
            writeFileSync(join(localDir, 'V1__teardown.sql'), TEARDOWN_SQL);
            return { Success: true, LocalPath: localDir, Files: ['V1__teardown.sql'] };
        });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: false, ErrorMessage: 'deadlock victim (1205)' });
    });

    it('downloads the teardown scripts before the migrations run', async () => {
        await InstallApp({ Source: source }, ctx());
        expect(teardownDownloads()).toHaveLength(1);
        const downloadOrder = vi.mocked(DownloadMigrations).mock.invocationCallOrder[
            vi.mocked(DownloadMigrations).mock.calls.findIndex((c) => c[2] === 'teardown')
        ];
        expect(downloadOrder).toBeLessThan(vi.mocked(RunAppMigrations).mock.invocationCallOrder[0]);
    });

    it('runs teardown with the schema intact, then drops the schema, without a second download', async () => {
        const r = await InstallApp({ Source: source }, ctx());

        expect(r.Success).toBe(false);
        expect(events).toEqual(['teardown:ok', 'drop']);
        expect(teardownDownloads()).toHaveLength(1);
        // The stubbed core module fails the entity-metadata step; only teardown and drop matter here.
        expect(errors.filter((e) => /Teardown|Schema '/.test(e.Message))).toEqual([]);
    });

    it('runs teardown once more after the drop when the first attempt fails, and reports no error when the retry succeeds', async () => {
        teardownOutcomes = ['fail', 'ok'];

        const r = await InstallApp({ Source: source }, ctx());

        expect(r.Success).toBe(false);
        expect(events).toEqual(['teardown:fail', 'drop', 'teardown:ok']);
        expect(rollbackTransaction).toHaveBeenCalledTimes(1);
        expect(teardownDownloads()).toHaveLength(1);
        expect(errors.filter((e) => e.Message.includes('Teardown failed'))).toEqual([]);
    });

    it('reports both failures when the teardown fails before and after the drop', async () => {
        teardownOutcomes = ['fail', 'fail'];

        await InstallApp({ Source: source }, ctx());

        expect(events).toEqual(['teardown:fail', 'drop', 'teardown:fail']);
        const teardownError = errors.find((e) => e.Phase === 'Rollback' && e.Message.includes('Teardown failed'));
        expect(teardownError?.Message).toMatch(/before and after dropping schema 'mj_connector_hubspot'/);
        expect(teardownError?.Message).toMatch(/With the schema: .*547.*Without it: .*547/);
    });

    it('does not retry the teardown when the schema could not be dropped', async () => {
        teardownOutcomes = ['fail', 'ok'];
        vi.mocked(DropAppSchema).mockImplementation(async () => {
            events.push('drop');
            return { Success: false, ErrorMessage: 'schema is not empty' };
        });

        await InstallApp({ Source: source }, ctx());

        expect(events).toEqual(['teardown:fail', 'drop']);
        expect(errors.some((e) => e.Phase === 'Rollback' && e.Message.startsWith('Teardown failed during rollback:'))).toBe(true);
    });

    it('downloads the scripts at rollback when the install-time download failed', async () => {
        let teardownCalls = 0;
        vi.mocked(DownloadMigrations).mockImplementation(async (_repo, _ver, dir: string, localDir: string) => {
            if (dir !== 'teardown') {
                return { Success: true, LocalPath: localDir, Files: [] };
            }
            teardownCalls++;
            if (teardownCalls === 1) {
                return { Success: false, ErrorMessage: 'ECONNRESET' };
            }
            writeFileSync(join(localDir, 'V1__teardown.sql'), TEARDOWN_SQL);
            return { Success: true, LocalPath: localDir, Files: ['V1__teardown.sql'] };
        });

        await InstallApp({ Source: source }, ctx());

        expect(warnings.some((w) => w.includes('ECONNRESET') && w.includes('A rollback will try to download them again'))).toBe(true);
        expect(teardownDownloads()).toHaveLength(2);
        expect(events).toEqual(['teardown:ok', 'drop']);
    });

    it('removes the downloaded teardown scripts once the install returns', async () => {
        await InstallApp({ Source: source }, ctx());
        const tempDir = teardownDownloads()[0][3] as string;
        expect(existsSync(tempDir)).toBe(false);
    });

    it('does not download teardown scripts for a schema it did not create', async () => {
        vi.mocked(SchemaExists).mockResolvedValue(true);
        await InstallApp({ Source: source }, ctx());
        expect(teardownDownloads()).toHaveLength(0);
    });
});

/** A connector-profile manifest (no `schema` block — entities come from metadata, not DDL). */
function manifestJSONNoSchema(name: string): string {
    return JSON.stringify({
        manifestVersion: 1,
        name,
        displayName: name,
        description: `${name} test app description`,
        version: '1.0.0',
        publisher: { name: 'Test' },
        repository: `https://github.com/test/${name}`,
        mjVersionRange: '>=5.0.0 <6.0.0',
        packages: {},
        dependencies: {},
    });
}

describe('InstallApp — post-install summary (#4238: no CodeGen step for a schema app)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(false);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
    });

    it('a schema-bearing app is told its metadata ships in its migrations, not to run CodeGen', async () => {
        serveManifests({ 'https://github.com/test/schema-app': manifestJSON('schema-app', {}) });
        const result = await InstallApp({ Source: 'https://github.com/test/schema-app' }, context);
        expect(result.Success).toBe(true);
        // The install excluded the schema from the host's CodeGen, so advice to run it could not
        // help and, for an app that ships CodeGen output in its migrations, double-registers entities.
        expect(result.Summary).not.toContain("run 'mj codegen'");
        expect(result.Summary).toContain('entity metadata ship in its migrations');
        expect(result.Summary).toContain('Restart MJAPI and rebuild MJExplorer');
        expect(vi.mocked(AddExcludeSchema)).toHaveBeenCalledWith(expect.anything(), 'test_schema_app', undefined);
    });

    it('a connector-profile (no-schema) app is NOT told to run CodeGen', async () => {
        serveManifests({ 'https://github.com/test/conn-app': manifestJSONNoSchema('conn-app') });
        const result = await InstallApp({ Source: 'https://github.com/test/conn-app' }, context);
        expect(result.Success).toBe(true);
        // No schema → no entity DDL → CodeGen guidance would be misleading. Restart/rebuild only.
        expect(result.Summary?.toLowerCase()).not.toContain('codegen');
        expect(result.Summary?.toLowerCase()).toContain('restart');
    });
});

describe('InstallApp — reinstall over a prior install (B17: Error apps are reinstallable)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(false);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
        serveManifests({ 'https://github.com/test/app-x': manifestJSON('app-x', {}) });
    });

    function existing(status: string) {
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'old-id',
            Name: 'app-x',
            Status: status,
            SchemaName: 'test_app_x',
        } as unknown as Awaited<ReturnType<typeof FindInstalledApp>>);
    }

    it("reinstalls over a half-installed 'Error' app instead of dead-ending the user", async () => {
        existing('Error');
        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        // Pre-fix: only 'Removed' was reinstallable, so an Error app returned a failure
        // pointing at `mj app upgrade` (which can't recover a half-install). Now it reinstalls.
        expect(result.Success).toBe(true);
        expect(installSequence).toContain('app-x');
    });

    it("still reinstalls a previously 'Removed' app", async () => {
        existing('Removed');
        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        expect(result.Success).toBe(true);
        expect(installSequence).toContain('app-x');
    });

    it("refuses to reinstall an already-'Active' app (directs to upgrade)", async () => {
        existing('Active');
        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage?.toLowerCase()).toContain('already installed');
        expect(installSequence).toEqual([]);
    });
});

describe('InstallApp — npm-install failure disables the app AND its dynamicPackages (client-bootstrap build safety)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(false);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        // npm install fails AFTER package.json was updated → app finalizes Disabled.
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: false, ErrorMessage: 'peer dep conflict' });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(ToggleServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
        serveManifests({ 'https://github.com/test/app-x': manifestJSON('app-x', {}) });
    });

    it('finalizes Disabled and flips dynamicPackages Enabled:false so the client manifest comments out (not imports) uninstalled packages', async () => {
        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        // Install still succeeds — it's installed-but-Disabled, not failed.
        expect(result.Success).toBe(true);
        // App finalized Disabled (npm couldn't resolve the deps).
        expect(vi.mocked(SetAppStatus)).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'Disabled');
        // The app's dynamicPackages entries are flipped off (array-agnostic by AppName → both
        // server and client) so `mj codegen manifest --open-app-client-bootstrap` emits commented
        // imports — a static import of a not-yet-installed package would break the MJExplorer build.
        expect(vi.mocked(ToggleServerDynamicPackages)).toHaveBeenCalledWith(expect.anything(), 'app-x', false, undefined);
        // Surface machine-readable final status and package install failure on AppOperationResult (#7577).
        expect(result.Status).toBe('Disabled');
        expect(result.PackageInstallFailed).toBe(true);
    });

    it('reports Status Active and omits PackageInstallFailed when package install succeeds (#7577)', async () => {
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true, Added: [], Removed: [] });
        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        expect(result.Success).toBe(true);
        expect(result.Status).toBe('Active');
        expect(result.PackageInstallFailed).toBeUndefined();
    });
});

describe('InstallApp — schema rollback tracks actual creation (B18)', () => {
    // B18's rollback fires when a migration fails AFTER schema handling. That path needs a
    // `migrations` block, a successful download, and a Dialect on the provider.
    function manifestWithMigrations(name: string): string {
        const base = JSON.parse(manifestJSON(name, {}));
        base.migrations = { directory: 'migrations' };
        return JSON.stringify(base);
    }
    const migContext = {
        ...context,
        DatabaseProvider: { Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s } },
    } as unknown as OrchestratorContext;

    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
        vi.mocked(DownloadMigrations).mockResolvedValue({ Success: true, Files: [] } as unknown as Awaited<ReturnType<typeof DownloadMigrations>>);
        // Migration fails — this is the rollback trigger for every case below.
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: false, ErrorMessage: 'migration boom' });
        serveManifests({ 'https://github.com/test/app-x': manifestWithMigrations('app-x') });
    });

    it('rolls back a schema we created this run when a later migration fails', async () => {
        // Reinstall of a Removed app whose schema was dropped on remove → we recreate it.
        vi.mocked(FindInstalledApp).mockResolvedValue({
            Name: 'app-x', Status: 'Removed', SchemaName: 'test_app_x',
        } as unknown as Awaited<ReturnType<typeof FindInstalledApp>>);
        vi.mocked(SchemaExists).mockResolvedValue(false); // schema absent → CreateAppSchema runs

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, migContext);

        expect(result.Success).toBe(false);
        // Pre-fix `schemaCreated = !isReinstall` → false on a reinstall → the freshly-created
        // schema LEAKED. Post-fix tracks actual creation → it is rolled back.
        expect(vi.mocked(DropAppSchema)).toHaveBeenCalledTimes(1);
    });

    it('does NOT drop an adopted/reused schema we did not create', async () => {
        // Fresh install adopting a pre-existing schema (createIfNotExists default).
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined); // not a reinstall
        vi.mocked(SchemaExists).mockResolvedValue(true); // schema already there → reuse, don't create

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, migContext);

        expect(result.Success).toBe(false);
        // Pre-fix `schemaCreated = !isReinstall` → true on a fresh install → it would DROP a
        // schema it merely adopted (someone else's data). Post-fix: Created=false → no drop.
        expect(vi.mocked(DropAppSchema)).not.toHaveBeenCalled();
    });

    it('fails before migrating when the installer cannot migrate an adopted schema (#4756)', async () => {
        // A reinstall after `mj app remove --keep-data` of a schema retrofitted to dbo, run by a
        // db_ddladmin login: its migrations would be denied the history INSERT and their GRANTs.
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(SchemaExists).mockResolvedValue(true);
        vi.mocked(CheckSchemaSharedByOtherApps).mockResolvedValue({ Shared: false, CheckFailed: false });
        vi.mocked(CheckCanMigrateAppSchema).mockResolvedValueOnce({ Success: false, ErrorMessage: 'needs CONTROL on test_app_x' });

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, migContext);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('needs CONTROL on test_app_x');
        expect(vi.mocked(CheckCanMigrateAppSchema)).toHaveBeenCalledWith('test_app_x', migContext.DatabaseProvider);
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
        expect(vi.mocked(DropAppSchema)).not.toHaveBeenCalled();
    });

    it('does not probe a schema it just created — the create path already checked', async () => {
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(SchemaExists).mockResolvedValue(false);

        await InstallApp({ Source: 'https://github.com/test/app-x' }, migContext);

        expect(vi.mocked(CreateAppSchema)).toHaveBeenCalled();
        expect(vi.mocked(CheckCanMigrateAppSchema)).not.toHaveBeenCalled();
    });
});

describe('UpgradeApp — migration failure is honest + recoverable (B21)', () => {
    const migContext = {
        ...context,
        DatabaseProvider: { Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s } },
    } as unknown as OrchestratorContext;

    function v2ManifestWithMigrations(name: string): string {
        return JSON.stringify({
            manifestVersion: 1,
            name,
            displayName: name,
            description: `${name} test app description`,
            version: '2.0.0',
            publisher: { name: 'Test' },
            repository: `https://github.com/test/${name}`,
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: `test_${name.replace(/-/g, '_')}` },
            migrations: { directory: 'migrations' },
            packages: {},
            dependencies: {},
        });
    }

    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(true);
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0' as unknown as Awaited<ReturnType<typeof GetLatestVersion>>);
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
        } as unknown as Awaited<ReturnType<typeof FindInstalledApp>>);
        serveManifests({ 'https://github.com/test/app-x': v2ManifestWithMigrations('app-x') });
        vi.mocked(DownloadMigrations).mockResolvedValue({ Success: true, Files: [] } as unknown as Awaited<ReturnType<typeof DownloadMigrations>>);
        // The new version's migration fails partway.
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: false, ErrorMessage: 'DDL boom on V2' });
    });

    it('marks the app Error and returns a message stating forward-only + how to resume', async () => {
        const result = await UpgradeApp({ AppName: 'app-x' }, migContext);

        expect(result.Success).toBe(false);
        // Pre-fix: a bare "Migration failed" implied an unrecoverable dead-end. Now it explains
        // the partial-upgrade state and that re-running the upgrade resumes via Skyway history.
        const msg = (result.ErrorMessage ?? '').toLowerCase();
        expect(msg).toContain('forward-only');
        expect(msg).toContain('resume');
        // Original failure detail is preserved.
        expect(msg).toContain('ddl boom on v2');
        // App is flipped to Error (retryable: B17 makes Error reinstallable; upgrade resumes).
        expect(vi.mocked(SetAppStatus)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', 'Error');
    });

    it('grants the runtime roles on the app schema before running the new migrations, and only warns when that fails', async () => {
        vi.mocked(EnsurePostgreSQLAppSchemaPrivileges).mockResolvedValueOnce({ Success: false, ErrorMessage: 'grant denied' });
        const onWarn = vi.fn();
        const upgradeContext = { ...migContext, Callbacks: { ...migContext.Callbacks, OnWarn: onWarn } } as OrchestratorContext;

        await UpgradeApp({ AppName: 'app-x' }, upgradeContext);

        expect(vi.mocked(EnsurePostgreSQLAppSchemaPrivileges)).toHaveBeenCalledWith('test_app_x', upgradeContext.DatabaseProvider);
        expect(vi.mocked(EnsurePostgreSQLAppSchemaPrivileges).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(RunAppMigrations).mock.invocationCallOrder[0]);
        expect(onWarn).toHaveBeenCalledWith('Schema', 'grant denied');
    });

    it('fails before any mutation when the login cannot migrate the app schema (#4756)', async () => {
        // After the README retrofit hands an installer-owned schema to dbo, a db_ddladmin login's
        // upgrade migrations are denied the history INSERT and their GRANTs (verified on SQL
        // Server 2022). Fail up front with the remedy instead of leaving a half-upgraded app.
        vi.mocked(CheckCanMigrateAppSchema).mockResolvedValueOnce({ Success: false, ErrorMessage: 'needs CONTROL on test_app_x' });

        const result = await UpgradeApp({ AppName: 'app-x' }, migContext);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('needs CONTROL on test_app_x');
        expect(vi.mocked(CheckCanMigrateAppSchema)).toHaveBeenCalledWith('test_app_x', migContext.DatabaseProvider);
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();
    });
});

describe('UpgradeApp — config prune ordering', () => {
    const upContext = {
        ...context,
        DatabaseProvider: { Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s } },
    } as unknown as OrchestratorContext;

    function v2Manifest(name: string): string {
        return JSON.stringify({
            manifestVersion: 1,
            name,
            displayName: name,
            description: `${name} test app description`,
            version: '2.0.0',
            publisher: { name: 'Test' },
            repository: `https://github.com/test/${name}`,
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: `test_${name.replace(/-/g, '_')}` },
            packages: { server: [{ name: '@test/app-x-server', role: 'bootstrap', startupExport: 'Load' }] },
            dependencies: {},
        });
    }

    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(true);
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0' as unknown as Awaited<ReturnType<typeof GetLatestVersion>>);
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
        } as unknown as Awaited<ReturnType<typeof FindInstalledApp>>);
        serveManifests({ 'https://github.com/test/app-x': v2Manifest('app-x') });
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true } as ReturnType<typeof AddServerDynamicPackages>);
        vi.mocked(PruneDynamicPackagesNotInManifest).mockReturnValue(
            { Success: true } as ReturnType<typeof PruneDynamicPackagesNotInManifest>
        );
    });

    it('adds the new manifest\'s entries BEFORE pruning stale ones', async () => {
        // Both orders converge on the same config (the keep-set IS the new manifest), so the
        // order is chosen for the FAILURE window between these two un-rolled-back writes.
        // Add-then-prune leaves that window at (old ∪ new) — the running server still finds every
        // entry it needs. Prune-then-add would leave a subset of BOTH versions.
        await UpgradeApp({ AppName: 'app-x' }, upContext);

        const pruneCall = vi.mocked(PruneDynamicPackagesNotInManifest).mock.invocationCallOrder[0];
        const addCall = vi.mocked(AddServerDynamicPackages).mock.invocationCallOrder[0];
        expect(pruneCall).toBeDefined();
        expect(addCall).toBeDefined();
        expect(addCall).toBeLessThan(pruneCall);
    });

    it('does not probe schema permissions when the new version has no migrations', async () => {
        await UpgradeApp({ AppName: 'app-x' }, upContext);
        expect(vi.mocked(CheckCanMigrateAppSchema)).not.toHaveBeenCalled();
    });

    it('fails the upgrade when the prune fails, leaving the added entries in place', async () => {
        // The adds have already run, so the config is a superset of what the new version needs and
        // the server keeps booting. The upgrade must still report failure so the operator retries;
        // the resume checkpoint is not advanced, so the retry re-runs both writes.
        vi.mocked(PruneDynamicPackagesNotInManifest).mockReturnValue(
            { Success: false, ErrorMessage: 'config left unchanged' } as ReturnType<typeof PruneDynamicPackagesNotInManifest>
        );

        const result = await UpgradeApp({ AppName: 'app-x' }, upContext);

        expect(result.Success).toBe(false);
        expect(vi.mocked(AddServerDynamicPackages)).toHaveBeenCalled();
        expect(vi.mocked(SetAppStatus)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', 'Error');
    });

    it('does NOT prune when the add fails — the old config is left intact', async () => {
        // The failure window that motivates the order: if the first write fails, the second must
        // not run, so the config still holds exactly what the previous version needed.
        vi.mocked(AddServerDynamicPackages).mockReturnValue(
            { Success: false, ErrorMessage: 'could not write mj.config.cjs' } as ReturnType<typeof AddServerDynamicPackages>
        );

        const result = await UpgradeApp({ AppName: 'app-x' }, upContext);

        expect(result.Success).toBe(false);
        expect(vi.mocked(PruneDynamicPackagesNotInManifest)).not.toHaveBeenCalled();
        expect(vi.mocked(SetAppStatus)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', 'Error');
    });

    // #5859: re-adding the exclusion on every upgrade undid an operator's deliberate removal.
    function mockInstalledWithSchema(schemaName: string | undefined): void {
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
            ManifestJSON: JSON.stringify(schemaName ? { name: 'app-x', schema: { name: schemaName } } : { name: 'app-x' }),
        } as unknown as Awaited<ReturnType<typeof FindInstalledApp>>);
    }

    it('does not re-add the schema to excludeSchemas when the schema is unchanged', async () => {
        mockInstalledWithSchema('test_app_x');
        await UpgradeApp({ AppName: 'app-x' }, upContext);
        expect(vi.mocked(AddServerDynamicPackages)).toHaveBeenCalled();
        expect(vi.mocked(AddExcludeSchema)).not.toHaveBeenCalled();
    });

    it('does not add the exclusion when the previous manifest cannot be read', async () => {
        await UpgradeApp({ AppName: 'app-x' }, upContext);
        expect(vi.mocked(AddExcludeSchema)).not.toHaveBeenCalled();
    });

    it('adds the new schema to excludeSchemas when the schema was renamed', async () => {
        mockInstalledWithSchema('old_app_x');
        await UpgradeApp({ AppName: 'app-x' }, upContext);
        expect(vi.mocked(AddExcludeSchema)).toHaveBeenCalledWith(expect.anything(), 'test_app_x', undefined);
    });

    it('adds the schema to excludeSchemas when the upgrade introduces the app\'s first schema', async () => {
        // Same as a first install: the app's entities ship in its migrations, so CodeGen must skip the schema.
        mockInstalledWithSchema(undefined);
        await UpgradeApp({ AppName: 'app-x' }, upContext);
        expect(vi.mocked(AddExcludeSchema)).toHaveBeenCalledWith(expect.anything(), 'test_app_x', undefined);
    });
});

describe('UpgradeApp — repairs a drifted OpenApp.SchemaName', () => {
    // The app's schema name is denormalized onto OpenApp.SchemaName at INSTALL time, but the
    // manifest is the source of truth and upgrade already rewrites ManifestJSON. Before the fix,
    // upgrade left the column alone, so an app whose manifest later corrected its schema name —
    // in practice its CASING — kept the install-time value forever. That value is load-bearing:
    // CodeGen's spUpdateSchemaInfoFromDatabase backfills SchemaInfo.CanonicalSchemaName FROM it
    // (fill-NULLs-only, so it never self-corrects), and vwEntities prefers CanonicalSchemaName
    // when deriving entity ClassName/CodeName and the runtime GraphQL type names — so stale
    // casing became client GraphQL operation names the server's generated resolvers reject.
    // Real-world instance: the BCSaaS app installed as '__bcsaas', corrected to '__BCSaaS'.
    const executedSQL: string[] = [];

    /** Fully-stubbed dialect so PersistCanonicalSchemaName can build and "run" its UPDATE. */
    const driftContext = {
        ...context,
        Callbacks: {},
        MJCoreSchema: '__mj',
        DatabaseProvider: {
            Dialect: {
                PlatformKey: 'sqlserver',
                CanonicalSchemaName: (schema: string) => schema,
                QuoteSchema: (schema: string, obj: string) => `[${schema}].[${obj}]`,
                QuoteIdentifier: (id: string) => `[${id}]`,
                QuoteStringLiteral: (value: string) => `'${value}'`,
            },
            ExecuteSQL: async (sql: string) => {
                executedSQL.push(sql);
            },
        },
    } as unknown as OrchestratorContext;

    /** v2 manifest naming the CORRECTED schema casing, `__BCSaaS`. */
    function correctedCasingManifest(): string {
        return JSON.stringify({
            manifestVersion: 1,
            name: 'app-x',
            displayName: 'app-x',
            description: 'app-x test app description',
            version: '2.0.0',
            publisher: { name: 'Test' },
            repository: 'https://github.com/test/app-x',
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: '__BCSaaS' },
            packages: {},
            dependencies: {},
        });
    }

    /** v2 manifest declaring NO schema at all — the column must not be clobbered. */
    function schemalessManifest(): string {
        return JSON.stringify({
            manifestVersion: 1,
            name: 'app-x',
            displayName: 'app-x',
            description: 'app-x test app description',
            version: '2.0.0',
            publisher: { name: 'Test' },
            repository: 'https://github.com/test/app-x',
            mjVersionRange: '>=5.0.0 <6.0.0',
            packages: {},
            dependencies: {},
        });
    }

    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        executedSQL.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(true);
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        // A casing correction reads as a schema RENAME to PruneStaleServerConfig, which strips the
        // old name's config references — so this stub is on the path for these cases.
        vi.mocked(RemoveEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0' as unknown as Awaited<ReturnType<typeof GetLatestVersion>>);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true } as ReturnType<typeof AddServerDynamicPackages>);
        vi.mocked(PruneDynamicPackagesNotInManifest).mockReturnValue(
            { Success: true } as ReturnType<typeof PruneDynamicPackagesNotInManifest>
        );
        // The INSTALLED row still carries the stale lowercase name.
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: '__bcsaas',
            ManifestJSON: JSON.stringify({ schema: { name: '__bcsaas' } }),
        } as unknown as Awaited<ReturnType<typeof FindInstalledApp>>);
    });

    it('rewrites SchemaName from the manifest, so corrected casing survives the upgrade', async () => {
        serveManifests({ 'https://github.com/test/app-x': correctedCasingManifest() });

        const result = await UpgradeApp({ AppName: 'app-x', AllowDoubleUnderscoreSchema: true }, driftContext);

        expect(result.Success).toBe(true);
        expect(vi.mocked(UpdateAppRecord)).toHaveBeenCalledWith(
            expect.anything(),
            'app-x-id',
            expect.objectContaining({ SchemaName: '__BCSaaS', ManifestJSON: expect.any(String) }),
        );
    });

    it('re-asserts CanonicalSchemaName on the SchemaInfo row, healing a value frozen from the stale column', async () => {
        // The codegen backfill only fills NULLs, so a CanonicalSchemaName already frozen to the bad
        // casing is never corrected by another codegen pass — only this unconditional UPDATE heals it.
        serveManifests({ 'https://github.com/test/app-x': correctedCasingManifest() });

        const result = await UpgradeApp({ AppName: 'app-x', AllowDoubleUnderscoreSchema: true }, driftContext);

        expect(result.Success).toBe(true);
        const canonicalUpdate = executedSQL.find((sql) => sql.includes('CanonicalSchemaName'));
        expect(canonicalUpdate).toBeDefined();
        expect(canonicalUpdate).toContain("[CanonicalSchemaName] = '__BCSaaS'");
        // Keyed case-insensitively on the physical name, so it matches the poisoned row.
        expect(canonicalUpdate).toContain('LOWER([SchemaName]) = LOWER(');
    });

    it('leaves SchemaName alone when the new manifest declares no schema', async () => {
        serveManifests({ 'https://github.com/test/app-x': schemalessManifest() });

        const result = await UpgradeApp({ AppName: 'app-x' }, driftContext);

        expect(result.Success).toBe(true);
        const updates = vi.mocked(UpdateAppRecord).mock.calls.map(([, , u]) => u);
        const recordUpdate = updates.find((u) => u && 'ManifestJSON' in u);
        expect(recordUpdate).toBeDefined();
        expect(recordUpdate).not.toHaveProperty('SchemaName');
        expect(executedSQL).toEqual([]);
    });
});

describe('reserved-schema guard on the adopt-an-existing-schema path', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;

        // Default happy-path stubs — mirrors the outer describe's beforeEach so a real install
        // would succeed if the reserved-name guard under test did not stop it first.
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined); // nothing installed yet
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
    });

    /**
     * `HandleSchemaCreation` probes SchemaExists before it creates, and adopts the schema when
     * it already exists. `__mj_UDT` exists in every MJ database, so without validation ahead of
     * that probe an app could adopt MJ's user-defined-table sandbox — and `mj app remove` would
     * then DROP it, taking every user-defined table with it.
     */
    it('refuses to install an app that claims a reserved schema which already exists', async () => {
        const manifest = JSON.stringify({
            manifestVersion: 1,
            name: 'squatter',
            displayName: 'squatter',
            description: 'app claiming a reserved schema',
            version: '1.0.0',
            publisher: { name: 'Test' },
            repository: 'https://github.com/test/squatter',
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: '__mj_UDT' },
            packages: {},
            dependencies: {},
        });
        serveManifests({ 'https://github.com/test/squatter': manifest });
        vi.mocked(SchemaExists).mockResolvedValue(true);

        const result = await InstallApp({ Source: 'https://github.com/test/squatter' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/reserved/i);
    });

    it('still refuses when the dangerous override is on — reserved means reserved', async () => {
        // 'dbo', not '__mj': the manifest schema's own name pattern requires 3+ chars after any
        // leading underscores (schemaNameRegex in manifest-schema.ts), so a literal '__mj' manifest
        // is rejected before InstallApp ever runs — it can't reach the guard under test here. 'dbo'
        // is also an exact-match reserved name (PLATFORM_SCHEMAS), so it proves the same point:
        // the reserved check is unconditional and doesn't care about AllowDoubleUnderscoreSchema.
        const manifest = JSON.stringify({
            manifestVersion: 1,
            name: 'squatter2',
            displayName: 'squatter2',
            description: 'app claiming a reserved schema',
            version: '1.0.0',
            publisher: { name: 'Test' },
            repository: 'https://github.com/test/squatter2',
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: 'dbo' },
            packages: {},
            dependencies: {},
        });
        serveManifests({ 'https://github.com/test/squatter2': manifest });
        vi.mocked(SchemaExists).mockResolvedValue(true);

        const result = await InstallApp(
            { Source: 'https://github.com/test/squatter2', AllowDoubleUnderscoreSchema: true },
            context,
        );

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/reserved/i);
    });

    it('refuses to adopt the configured MJ core schema when core runs under a non-default name (#4559)', async () => {
        const manifest = JSON.stringify({
            manifestVersion: 1,
            name: 'squatter3',
            displayName: 'squatter3',
            description: 'app claiming the configured core schema',
            version: '1.0.0',
            publisher: { name: 'Test' },
            repository: 'https://github.com/test/squatter3',
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: 'acme_core' },
            packages: {},
            dependencies: {},
        });
        serveManifests({ 'https://github.com/test/squatter3': manifest });
        vi.mocked(SchemaExists).mockResolvedValue(true);

        const result = await InstallApp(
            { Source: 'https://github.com/test/squatter3' },
            { ...context, MJCoreSchema: 'acme_core' } as unknown as OrchestratorContext,
        );

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/reserved by MemberJunction/);
        expect(vi.mocked(SchemaExists)).not.toHaveBeenCalled();
        expect(installSequence).toEqual([]);
    });
});

describe('reserved-schema guard on the UPGRADE path', () => {
    const upContext = {
        ...context,
        DatabaseProvider: { Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s } },
    } as unknown as OrchestratorContext;

    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(true);
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(PruneDynamicPackagesNotInManifest).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0' as unknown as Awaited<ReturnType<typeof GetLatestVersion>>);
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
            LastCompletedStep: null,
        } as unknown as Awaited<ReturnType<typeof FindInstalledApp>>);
    });

    /**
     * Install validates the schema name; upgrade did not. `HandleSchemaCreation` is only reached
     * from `InstallApp`, so a v2 manifest could rename its schema to anything the manifest regex
     * admits — `dbo`, `public`, `db_owner` — and `HandleMigrations` would run that version's DDL
     * straight into a platform schema. The rename is even detected (to clean config references),
     * it was just never validated.
     */
    function v2WithSchema(schemaName: string): string {
        return JSON.stringify({
            manifestVersion: 1,
            name: 'app-x',
            displayName: 'app-x',
            description: 'app-x test app description',
            version: '2.0.0',
            publisher: { name: 'Test' },
            repository: 'https://github.com/test/app-x',
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: schemaName },
            migrations: { directory: 'migrations' },
            packages: {},
            dependencies: {},
        });
    }

    it('refuses to upgrade into a reserved schema, and runs no migrations', async () => {
        for (const reserved of ['dbo', 'public', 'db_owner', '__mj_UDT']) {
            vi.mocked(RunAppMigrations).mockClear();
            serveManifests({ 'https://github.com/test/app-x': v2WithSchema(reserved) });

            const result = await UpgradeApp({ AppName: 'app-x' }, upContext);

            expect(result.Success, `${reserved} must be refused`).toBe(false);
            expect(result.ErrorMessage, reserved).toMatch(/reserved/i);
            expect(vi.mocked(RunAppMigrations), `${reserved} must not reach migrations`).not.toHaveBeenCalled();
        }
    });

    it('refuses to upgrade into the configured MJ core schema (#4559)', async () => {
        serveManifests({ 'https://github.com/test/app-x': v2WithSchema('acme_core') });

        const result = await UpgradeApp(
            { AppName: 'app-x' },
            { ...upContext, MJCoreSchema: 'acme_core' } as unknown as OrchestratorContext,
        );

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/reserved by MemberJunction/);
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
    });

    it('still upgrades normally into a legitimate schema name', async () => {
        serveManifests({ 'https://github.com/test/app-x': v2WithSchema('test_app_x') });

        const result = await UpgradeApp({ AppName: 'app-x' }, upContext);

        expect(result.Success, result.ErrorMessage).toBe(true);
    });
});

describe('adopting a schema another installed app already owns', () => {
    /**
     * This PR is what makes every first-party `__mj_<AppName>` schema reachable on the DEFAULT
     * install path, so "a second app quietly adopts a live app's schema" stops being theoretical.
     * It must stay ALLOWED — apps legitimately share a schema via `createIfNotExists` — but it
     * must not be silent: once a squatter is registered, `CheckSchemaSharedByOtherApps` makes
     * the real owner's removal skip its schema and metadata cleanup.
     */
    const warnings: string[] = [];
    const warnContext = {
        ...context,
        Callbacks: { OnWarn: (_phase: string, message: string) => { warnings.push(message); } },
    } as unknown as OrchestratorContext;

    beforeEach(() => {
        vi.clearAllMocks();
        warnings.length = 0;
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(true);   // the schema is live — adopt path
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
        serveManifests({ 'https://github.com/test/squatter3': manifestJSON('squatter3', {}) });
    });

    it('warns when another app owns the adopted schema, and still installs', async () => {
        vi.mocked(CheckSchemaSharedByOtherApps).mockResolvedValue({ Shared: true, CheckFailed: false });

        const result = await InstallApp({ Source: 'https://github.com/test/squatter3' }, warnContext);

        expect(result.Success, result.ErrorMessage).toBe(true);   // sharing stays supported
        expect(warnings.join('\n')).toMatch(/another installed app/i);
        expect(warnings.join('\n')).toMatch(/test_squatter3/);
    });

    it('says nothing when no other app owns the schema', async () => {
        vi.mocked(CheckSchemaSharedByOtherApps).mockResolvedValue({ Shared: false, CheckFailed: false });

        const result = await InstallApp({ Source: 'https://github.com/test/squatter3' }, warnContext);

        expect(result.Success, result.ErrorMessage).toBe(true);
        expect(warnings.join('\n')).not.toMatch(/another installed app/i);
    });
});

describe('creating the app schema — core schema owner (#4756)', () => {
    /**
     * On SQL Server CreateAppSchema creates the app schema owned by the core schema's owner so
     * ownership chaining lets app views read core tables. The orchestrator must tell it WHICH
     * core schema (hosts can configure one other than `__mj`), and must surface — not drop — the
     * warning CreateAppSchema returns when it had to fall back to installer ownership.
     */
    const warnings: Array<{ Phase: string; Message: string }> = [];
    const ownerContext = (mjCoreSchema?: string): OrchestratorContext => ({
        ...context,
        MJCoreSchema: mjCoreSchema,
        Callbacks: { OnWarn: (phase: string, message: string) => { warnings.push({ Phase: phase, Message: message }); } },
    } as unknown as OrchestratorContext);

    beforeEach(() => {
        vi.clearAllMocks();
        warnings.length = 0;
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(false);   // schema absent → CreateAppSchema runs
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(CheckSchemaSharedByOtherApps).mockResolvedValue({ Shared: false, CheckFailed: false });
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
        serveManifests({ 'https://github.com/test/owned': manifestJSON('owned', {}) });
    });

    it('passes the configured core schema to CreateAppSchema', async () => {
        const result = await InstallApp({ Source: 'https://github.com/test/owned' }, ownerContext('mjcore'));

        expect(result.Success, result.ErrorMessage).toBe(true);
        expect(vi.mocked(CreateAppSchema)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(CreateAppSchema).mock.calls[0][2]).toMatchObject({ CoreSchema: 'mjcore' });
    });

    it("defaults the core schema to '__mj' when the host configures none", async () => {
        const result = await InstallApp({ Source: 'https://github.com/test/owned' }, ownerContext(undefined));

        expect(result.Success, result.ErrorMessage).toBe(true);
        expect(vi.mocked(CreateAppSchema).mock.calls[0][2]).toMatchObject({ CoreSchema: '__mj' });
    });

    it("surfaces CreateAppSchema's warning through OnWarn('Schema', …) and still installs", async () => {
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true, Warning: 'W' });

        const result = await InstallApp({ Source: 'https://github.com/test/owned' }, ownerContext('__mj'));

        expect(result.Success, result.ErrorMessage).toBe(true);
        expect(warnings).toContainEqual({ Phase: 'Schema', Message: 'W' });
        expect(installSequence).toEqual(['owned']);
    });

    it('raises no schema warning when CreateAppSchema returns none', async () => {
        const result = await InstallApp({ Source: 'https://github.com/test/owned' }, ownerContext('__mj'));

        expect(result.Success, result.ErrorMessage).toBe(true);
        // The stub dialect makes an unrelated best-effort step (PersistCanonicalSchemaName) warn in
        // this harness, so assert on the thing under test: no OnWarn call relays a missing warning.
        for (const w of warnings) {
            expect(typeof w.Message).toBe('string');
            expect(w.Message.length).toBeGreaterThan(0);
        }
    });
});

describe('reusing an existing app schema on PostgreSQL — runtime role grants', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(true);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(EnsurePostgreSQLAppSchemaPrivileges).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
        vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(CheckSchemaSharedByOtherApps).mockResolvedValue({ Shared: false, CheckFailed: false });
        vi.mocked(DownloadMigrations).mockResolvedValue({ Success: true, LocalPath: '/tmp/reused-pg-m', Files: ['V1__init.sql'] });
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
        const reusedManifest = JSON.stringify({
            ...JSON.parse(manifestJSON('reused-pg', {})),
            migrations: { directory: 'migrations', engine: 'skyway' },
        });
        serveManifests({ 'https://github.com/test/reused-pg': reusedManifest });
    });

    it('calls EnsurePostgreSQLAppSchemaPrivileges with the canonical schema name before running migrations', async () => {
        const callOrder: string[] = [];
        vi.mocked(EnsurePostgreSQLAppSchemaPrivileges).mockImplementation(async () => {
            callOrder.push('grants');
            return { Success: true };
        });
        vi.mocked(RunAppMigrations).mockImplementation(async () => {
            callOrder.push('migrations');
            return { Success: true };
        });

        const pgContext = {
            ...context,
            DatabaseProvider: {
                Dialect: {
                    PlatformKey: 'postgresql',
                    CanonicalSchemaName: (s: string) => s.toLowerCase(),
                },
            },
        } as unknown as OrchestratorContext;

        const result = await InstallApp({ Source: 'https://github.com/test/reused-pg' }, pgContext);

        expect(result.Success, result.ErrorMessage).toBe(true);
        expect(vi.mocked(CreateAppSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(EnsurePostgreSQLAppSchemaPrivileges)).toHaveBeenCalledWith(
            'test_reused_pg',
            pgContext.DatabaseProvider
        );
        expect(callOrder.indexOf('grants')).toBeGreaterThanOrEqual(0);
        expect(callOrder.indexOf('grants')).toBeLessThan(callOrder.indexOf('migrations'));
    });

    it('surfaces a grant warning on a reused schema', async () => {
        vi.mocked(EnsurePostgreSQLAppSchemaPrivileges).mockResolvedValue({ Success: true, Warning: 'cdp_UI has no USAGE' });
        const onWarn = vi.fn();
        const warnContext = { ...context, Callbacks: { ...context.Callbacks, OnWarn: onWarn } } as OrchestratorContext;

        await InstallApp({ Source: 'https://github.com/test/reused-pg' }, warnContext);

        expect(onWarn).toHaveBeenCalledWith('Schema', 'cdp_UI has no USAGE');
    });

    it('fails install before migrations if EnsurePostgreSQLAppSchemaPrivileges fails on a reused schema', async () => {
        vi.mocked(EnsurePostgreSQLAppSchemaPrivileges).mockResolvedValue({
            Success: false,
            ErrorMessage: 'Failed to grant schema privileges',
        });

        const pgContext = {
            ...context,
            DatabaseProvider: {
                Dialect: {
                    PlatformKey: 'postgresql',
                    CanonicalSchemaName: (s: string) => s.toLowerCase(),
                },
            },
        } as unknown as OrchestratorContext;

        const result = await InstallApp({ Source: 'https://github.com/test/reused-pg' }, pgContext);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('Failed to grant schema privileges');
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
    });
});

describe('npm registry preflight runs before any database or file change (#3796, #5517)', () => {
    const authFailure = { Success: false, Checks: [], Warnings: [], ErrorMessage: "npm authentication failed for @acme/server@^2.0.0. Run 'npm login'" };

    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(false);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true, MigrationsApplied: 0, AppliedFiles: [] });
        vi.mocked(SetAppStatus).mockResolvedValue(undefined);
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(ValidateGitHubTag).mockResolvedValue({ Exists: true });
    });

    it('install: a failed preflight stops before dependencies, schema, record or package.json', async () => {
        serveManifests({
            'https://github.com/test/app-x': manifestJSON('app-x', { 'app-dep': dep('app-dep') }),
            'https://github.com/test/app-dep': manifestJSON('app-dep', {}),
        });
        vi.mocked(PreflightAppPackages).mockResolvedValueOnce(authFailure);

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorPhase).toBe('Packages');
        expect(result.ErrorMessage).toContain('npm login');
        expect(vi.mocked(CreateAppSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(RecordAppInstallation)).not.toHaveBeenCalled();
        expect(vi.mocked(AddAppPackages)).not.toHaveBeenCalled();
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();
    });

    it('install: checks the version and strategy that will be written (explicit version pins exactly)', async () => {
        serveManifests({ 'https://github.com/test/app-x': manifestJSON('app-x', {}) });
        vi.mocked(PreflightAppPackages).mockResolvedValueOnce(authFailure);

        await InstallApp({ Source: 'https://github.com/test/app-x', Version: 'v1.2.3' }, context);

        expect(vi.mocked(PreflightAppPackages)).toHaveBeenCalledWith(
            expect.objectContaining({ RepoRoot: '/tmp/test-repo', Version: '1.2.3', VersionStrategy: 'exact' }),
        );
    });

    it('upgrade: a failed preflight leaves status, migrations and package.json untouched', async () => {
        vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0' as unknown as Awaited<ReturnType<typeof GetLatestVersion>>);
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
        } as unknown as Awaited<ReturnType<typeof FindInstalledApp>>);
        serveManifests({
            'https://github.com/test/app-x': JSON.stringify({
                ...JSON.parse(manifestJSON('app-x', {})),
                version: '2.0.0',
                migrations: { directory: 'migrations' },
            }),
        });
        vi.mocked(PreflightAppPackages).mockResolvedValueOnce(authFailure);

        const result = await UpgradeApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorPhase).toBe('Packages');
        expect(result.ErrorMessage).toContain('npm login');
        expect(vi.mocked(PreflightAppPackages)).toHaveBeenCalledWith(expect.objectContaining({ Version: '2.0.0' }));
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
        expect(vi.mocked(AddAppPackages)).not.toHaveBeenCalled();
    });
});

describe('InstallApp — public page slug owned by another app', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        installSequence.length = 0;
        vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
        vi.mocked(ListInstalledApps).mockResolvedValue([]);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
    });

    it('fails with the conflict message before any database or config change', async () => {
        const message = "Public page slug 'lumen' is already used by installed app 'other-app', so app 'schema-app' cannot use it.";
        vi.mocked(CheckPublicPageSlugConflicts).mockReturnValueOnce({ Success: false, ErrorMessage: message });
        serveManifests({ 'https://github.com/test/schema-app': manifestJSON('schema-app', {}) });

        const result = await InstallApp({ Source: 'https://github.com/test/schema-app' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain(message);
        expect(vi.mocked(CreateAppSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(RecordAppInstallation)).not.toHaveBeenCalled();
        expect(vi.mocked(AddPublicPages)).not.toHaveBeenCalled();
    });
});

describe('Requirements of an already-installed dependency (#6877)', () => {
    const repoUrl = (name: string) => `https://github.com/test/${name}`;
    const needs = (name: string, version: string) => ({ [name]: { version, repository: repoUrl(name) } });
    const warnings: string[] = [];
    const ctx = { ...context, Callbacks: { OnWarn: (_phase: string, message: string) => { warnings.push(message); } } } as OrchestratorContext;

    /** An installed app row; `manifestText` is its persisted ManifestJSON. */
    function installedRow(name: string, manifestText: string, version = '1.0.0'): InstalledAppInfo {
        return { ID: `id-${name}`, Name: name, Version: version, RepositoryURL: repoUrl(name), Status: 'Active', ManifestJSON: manifestText } as InstalledAppInfo;
    }

    /** Manifests by `repoUrl` (default branch) or `repoUrl@version`. A missing key fails the fetch. */
    function serveRefs(byRef: Record<string, string>): void {
        vi.mocked(FetchManifestFromGitHub).mockImplementation(async (url, version) => {
            const json = byRef[version ? `${url}@${version}` : url];
            return json ? { Success: true, ManifestJSON: json } : { Success: false, ErrorMessage: `no manifest for ${url} at ${version ?? 'HEAD'}` };
        });
    }

    const root = manifestJSON('app-root', { ...needs('app-tasks', '^1.0.0'), ...needs('app-common', '^1.0.0') });
    /** app-tasks as it is on its default branch: it needs an app-common that is not released. */
    const tasksOnDefaultBranch = manifestJSON('app-tasks', needs('app-common', '>=1.5.0 <2.0.0'));
    const tasksAtInstalledVersion = manifestJSON('app-tasks', needs('app-common', '^1.0.0'));

    beforeEach(() => {
        vi.clearAllMocks();
        warnings.length = 0;
        installSequence.length = 0;
        vi.mocked(SchemaExists).mockResolvedValue(false);
        vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
        vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
        vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
        vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
        vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
        vi.mocked(ReplaceAppDependenciesAtomically).mockResolvedValue(true);
        vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
        vi.mocked(ListGitHubReleases).mockResolvedValue([]);
        vi.mocked(ValidateGitHubTag).mockResolvedValue({ Exists: true });
        vi.mocked(FindInstalledApp).mockResolvedValue(null);
        vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => {
            installSequence.push(manifest.name);
            return `id-${manifest.name}`;
        });
    });

    it('installs when the recorded manifest is satisfied, whatever the default branch asks for', async () => {
        vi.mocked(ListInstalledApps).mockResolvedValue([
            installedRow('app-tasks', tasksAtInstalledVersion),
            installedRow('app-common', manifestJSON('app-common', {})),
        ]);
        serveRefs({ [`${repoUrl('app-root')}@1.0.0`]: root, [repoUrl('app-tasks')]: tasksOnDefaultBranch });

        const result = await InstallApp({ Source: repoUrl('app-root') }, ctx);

        expect(result.ErrorMessage).toBeUndefined();
        expect(installSequence).toEqual(['app-root']);
        // Only the app being installed is read from GitHub.
        expect(vi.mocked(FetchManifestFromGitHub).mock.calls.map(([url]) => url)).toEqual([repoUrl('app-root')]);
    });

    it('upgrades when the recorded manifest is satisfied, whatever the default branch asks for', async () => {
        const rootRow = installedRow('app-root', root, '0.9.0');
        vi.mocked(FindInstalledApp).mockResolvedValue(rootRow);
        vi.mocked(ListInstalledApps).mockResolvedValue([
            rootRow,
            installedRow('app-tasks', tasksAtInstalledVersion),
            installedRow('app-common', manifestJSON('app-common', {})),
        ]);
        serveRefs({ [`${repoUrl('app-root')}@1.0.0`]: root, [repoUrl('app-tasks')]: tasksOnDefaultBranch });

        const result = await UpgradeApp({ AppName: 'app-root', Version: '1.0.0' }, ctx);

        expect(result.ErrorMessage).toBeUndefined();
        expect(result.Success).toBe(true);
        expect(vi.mocked(FetchManifestFromGitHub).mock.calls.map(([url]) => url)).toEqual([repoUrl('app-root')]);
    });

    it('warns and reads the manifest at the installed version when the recorded manifest is not valid JSON', async () => {
        vi.mocked(ListInstalledApps).mockResolvedValue([
            installedRow('app-tasks', '{not json'),
            installedRow('app-common', manifestJSON('app-common', {})),
        ]);
        serveRefs({
            [`${repoUrl('app-root')}@1.0.0`]: root,
            [repoUrl('app-tasks')]: tasksOnDefaultBranch,
            [`${repoUrl('app-tasks')}@1.0.0`]: tasksAtInstalledVersion,
        });

        const result = await InstallApp({ Source: repoUrl('app-root') }, ctx);

        expect(result.ErrorMessage).toBeUndefined();
        expect(installSequence).toEqual(['app-root']);
        expect(warnings.some((w) => w.includes("'app-tasks'") && w.includes('1.0.0'))).toBe(true);
    });

    /** An install of app-root where app-tasks has `record` as its ManifestJSON and app-common is at 1.0.0. */
    async function installOver(record: string, refs: Record<string, string> = {}) {
        vi.mocked(ListInstalledApps).mockResolvedValue([
            installedRow('app-tasks', record),
            installedRow('app-common', manifestJSON('app-common', {})),
        ]);
        serveRefs({ [`${repoUrl('app-root')}@1.0.0`]: root, ...refs });
        return InstallApp({ Source: repoUrl('app-root') }, ctx);
    }
    const recordWith = (changes: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(manifestJSON('app-tasks', {})), ...changes });
    const tasksWarnings = () => warnings.filter((w) => w.includes("'app-tasks'"));
    const fetchedVersions = (url: string) => vi.mocked(FetchManifestFromGitHub).mock.calls.filter(([u]) => u === url).map(([, version]) => version);

    it('refuses on an array-form record that is not satisfied', async () => {
        const result = await installOver(recordWith({
            dependencies: [{ name: 'app-common', repository: repoUrl('app-common'), versionRange: '>=1.5.0 <2.0.0' }],
        }));

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain("Dependency 'app-common' is installed (v1.0.0) but does not satisfy required range '>=1.5.0 <2.0.0'");
        expect(fetchedVersions(repoUrl('app-tasks'))).toEqual([]);
    });

    it.each([
        ['dependencies that are not a map', recordWith({ dependencies: 'bad' })],
        ['a dependency without a range', recordWith({ dependencies: { 'app-common': { repository: repoUrl('app-common') } } })],
        ['a record that is not an object', 'null'],
    ])('warns and reads the installed version for %s', async (_name, record) => {
        const result = await installOver(record, { [`${repoUrl('app-tasks')}@1.0.0`]: tasksAtInstalledVersion });

        expect(result.ErrorMessage).toBeUndefined();
        expect(installSequence).toEqual(['app-root']);
        expect(fetchedVersions(repoUrl('app-tasks'))).toEqual(['1.0.0']);
        expect(tasksWarnings()).toHaveLength(1);
        expect(tasksWarnings()[0]).toContain('they are read from');
        expect(tasksWarnings()[0]).not.toContain('Cannot read properties');
    });

    it('uses the recorded dependencies when another field no longer passes validation', async () => {
        const result = await installOver(recordWith({ tags: ['Not A Valid Tag'], dependencies: needs('app-common', '>=1.5.0 <2.0.0') }));

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain("does not satisfy required range '>=1.5.0 <2.0.0'");
        expect(fetchedVersions(repoUrl('app-tasks'))).toEqual([]);
    });

    it('ignores only the file: dependency recorded for an app installed from GitHub', async () => {
        const fileDependency = { 'app-local': { version: '^1.0.0', repository: 'file:apps/app-local' } };
        const result = await installOver(
            manifestJSON('app-tasks', { ...fileDependency, ...needs('app-common', '>=1.5.0 <2.0.0') }),
            { [`${repoUrl('app-tasks')}@1.0.0`]: tasksAtInstalledVersion },
        );

        // The rest of the record is still checked, and the source is not asked instead.
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain("does not satisfy required range '>=1.5.0 <2.0.0'");
        expect(result.ErrorMessage).not.toContain('app-local');
        expect(fetchedVersions(repoUrl('app-tasks'))).toEqual([]);
        expect(tasksWarnings()).toHaveLength(1);
        expect(tasksWarnings()[0]).toContain('file:apps/app-local');
    });

    it('reads an unreadable record from the folder and by the name the app was installed with', async () => {
        vi.mocked(ListInstalledApps).mockResolvedValue([
            { ...installedRow('app-tasks', '{not json'), Subpath: 'apps/tasks' },
            installedRow('app-common', manifestJSON('app-common', {})),
        ]);
        serveRefs({ [`${repoUrl('app-root')}@1.0.0`]: root, [`${repoUrl('app-tasks')}@1.0.0`]: tasksAtInstalledVersion });

        await InstallApp({ Source: repoUrl('app-root') }, ctx);

        const call = vi.mocked(FetchManifestFromGitHub).mock.calls.find(([url]) => url === repoUrl('app-tasks'));
        expect(call?.slice(3)).toEqual(['apps/tasks', 'app-tasks']);
    });

    it('warns that requirements are unchecked when neither the record nor the source can be read', async () => {
        const result = await installOver('{not json');

        expect(result.ErrorMessage).toBeUndefined();
        expect(warnings.some((w) => w.includes("'app-tasks'") && w.includes('not checked') && w.includes('no manifest for'))).toBe(true);
    });

    it('does not mark the app being upgraded as Error when reading a dependency is rate limited', async () => {
        const rootRow = installedRow('app-root', root, '0.9.0');
        vi.mocked(FindInstalledApp).mockResolvedValue(rootRow);
        vi.mocked(ListInstalledApps).mockResolvedValue([
            rootRow, installedRow('app-tasks', '{not json'), installedRow('app-common', manifestJSON('app-common', {})),
        ]);
        vi.mocked(FetchManifestFromGitHub).mockImplementation(async (url) => {
            if (url === repoUrl('app-tasks')) throw new Error('GitHub rate limit hit');
            return { Success: true, ManifestJSON: root };
        });

        const result = await UpgradeApp({ AppName: 'app-root', Version: '1.0.0' }, ctx);

        expect(result.ErrorMessage).toBeUndefined();
        expect(result.Success).toBe(true);
        expect(warnings.some((w) => w.includes('not checked') && w.includes('GitHub rate limit hit'))).toBe(true);
    });

    it('does not read the record of the app being upgraded', async () => {
        const rootRow = installedRow('app-root', '{not json', '0.9.0');
        vi.mocked(FindInstalledApp).mockResolvedValue(rootRow);
        vi.mocked(ListInstalledApps).mockResolvedValue([
            rootRow, installedRow('app-tasks', tasksAtInstalledVersion), installedRow('app-common', manifestJSON('app-common', {})),
        ]);
        serveRefs({ [`${repoUrl('app-root')}@1.0.0`]: root });

        const result = await UpgradeApp({ AppName: 'app-root', Version: '1.0.0' }, ctx);

        expect(result.Success).toBe(true);
        expect(warnings.filter((w) => w.includes("installed app 'app-root'"))).toEqual([]);
    });

    describe('--dependencies-from-head', () => {
        const extra = manifestJSON('app-extra', {});
        /** app-tasks on its default branch: same version, one dependency more. */
        const tasksWithExtra = manifestJSON('app-tasks', { ...needs('app-common', '^1.0.0'), ...needs('app-extra', '*') });

        it('install: installs a dependency that only the default branch of an installed app declares', async () => {
            vi.mocked(ListInstalledApps).mockResolvedValue([
                installedRow('app-tasks', tasksAtInstalledVersion),
                installedRow('app-common', manifestJSON('app-common', {})),
            ]);
            serveRefs({
                [`${repoUrl('app-root')}@1.0.0`]: root, [repoUrl('app-tasks')]: tasksWithExtra,
                [repoUrl('app-common')]: manifestJSON('app-common', {}), [`${repoUrl('app-extra')}@1.0.0`]: extra,
            });

            const result = await InstallApp({ Source: repoUrl('app-root'), DependenciesFromHead: 'all' }, ctx);

            expect(result.ErrorMessage).toBeUndefined();
            expect(installSequence).toEqual(['app-extra', 'app-root']);
            expect(fetchedVersions(repoUrl('app-tasks'))).toEqual([undefined]);
        });

        it('upgrade: holds an installed app to its default branch', async () => {
            const rootRow = installedRow('app-root', root, '0.9.0');
            vi.mocked(FindInstalledApp).mockResolvedValue(rootRow);
            vi.mocked(ListInstalledApps).mockResolvedValue([
                rootRow, installedRow('app-tasks', tasksAtInstalledVersion), installedRow('app-common', manifestJSON('app-common', {})),
            ]);
            serveRefs({
                [`${repoUrl('app-root')}@1.0.0`]: root, [repoUrl('app-tasks')]: tasksOnDefaultBranch,
                [repoUrl('app-common')]: manifestJSON('app-common', {}),
            });

            const result = await UpgradeApp({ AppName: 'app-root', Version: '1.0.0', DependenciesFromHead: 'all' }, ctx);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain("Dependency 'app-common' is installed (v1.0.0) but does not satisfy required range '>=1.5.0 <2.0.0'");
        });

        it('reads only the named apps from their default branches', async () => {
            vi.mocked(ListInstalledApps).mockResolvedValue([
                installedRow('app-tasks', tasksAtInstalledVersion),
                installedRow('app-common', manifestJSON('app-common', {})),
            ]);
            // The default branch of app-tasks would refuse this install.
            serveRefs({ [`${repoUrl('app-root')}@1.0.0`]: root, [repoUrl('app-tasks')]: tasksOnDefaultBranch, [repoUrl('app-common')]: manifestJSON('app-common', {}) });

            const result = await InstallApp({ Source: repoUrl('app-root'), DependenciesFromHead: ['app-common'] }, ctx);

            expect(result.ErrorMessage).toBeUndefined();
            expect(fetchedVersions(repoUrl('app-common'))).toEqual([undefined]);
            expect(fetchedVersions(repoUrl('app-tasks'))).toEqual([]);
        });

        it.each([
            ['is not installed', 'app-typo', 'Active'],
            ['is installed but did not finish installing', 'app-stuck', 'Error'],
        ])('refuses a named app that %s, and changes nothing', async (_name, name, status) => {
            vi.mocked(ListInstalledApps).mockResolvedValue([
                installedRow('app-tasks', tasksAtInstalledVersion),
                installedRow('app-common', manifestJSON('app-common', {})),
                { ...installedRow('app-stuck', manifestJSON('app-stuck', {})), Status: status } as InstalledAppInfo,
            ]);
            serveRefs({ [`${repoUrl('app-root')}@1.0.0`]: root });

            const result = await InstallApp({ Source: repoUrl('app-root'), DependenciesFromHead: ['app-tasks', name] }, ctx);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain(`'${name}'`);
            expect(result.ErrorMessage).not.toContain("'app-tasks'");
            expect(installSequence).toEqual([]);
        });

        describe('an app without dependencies', () => {
            const leaf = manifestJSON('app-leaf', {});
            const leafRow = installedRow('app-leaf', leaf, '0.9.0');

            beforeEach(() => {
                vi.mocked(ListInstalledApps).mockResolvedValue([leafRow, installedRow('app-tasks', tasksAtInstalledVersion)]);
                serveRefs({ [repoUrl('app-leaf')]: leaf, [`${repoUrl('app-leaf')}@1.0.0`]: leaf });
            });

            it('install: refuses a name that is not installed, and changes nothing', async () => {
                const result = await InstallApp({ Source: repoUrl('app-leaf'), DependenciesFromHead: ['app-tasks', 'app-typo'] }, ctx);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain("'app-typo'");
                expect(result.ErrorMessage).not.toContain("'app-tasks'");
                expect(installSequence).toEqual([]);
            });

            it.each([
                ['a name that is not installed', 'app-typo'],
                ['its own name', 'app-leaf'],
            ])('upgrade: refuses %s, and changes nothing', async (_name, name) => {
                vi.mocked(FindInstalledApp).mockResolvedValue(leafRow);

                const result = await UpgradeApp({ AppName: 'app-leaf', Version: '1.0.0', DependenciesFromHead: [name] }, ctx);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain(`'${name}'`);
                expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();
                expect(vi.mocked(AddAppPackages)).not.toHaveBeenCalled();
            });

            it.each([['all', 'all' as const], ['the name of an installed app', ['app-tasks']]])('installs with %s, and reads no default branch', async (_name, value) => {
                const result = await InstallApp({ Source: repoUrl('app-leaf'), DependenciesFromHead: value }, ctx);

                expect(result.ErrorMessage).toBeUndefined();
                expect(installSequence).toEqual(['app-leaf']);
                expect(fetchedVersions(repoUrl('app-tasks'))).toEqual([]);
            });

            it('does not list the installed apps without the flag', async () => {
                const result = await InstallApp({ Source: repoUrl('app-leaf') }, ctx);

                expect(result.ErrorMessage).toBeUndefined();
                expect(vi.mocked(ListInstalledApps)).not.toHaveBeenCalled();
            });
        });

        it('uses the record, with a warning, when the default branch declares a file: dependency that a GitHub app may not', async () => {
            vi.mocked(ListInstalledApps).mockResolvedValue([
                installedRow('app-tasks', tasksAtInstalledVersion),
                installedRow('app-common', manifestJSON('app-common', {})),
            ]);
            serveRefs({
                [`${repoUrl('app-root')}@1.0.0`]: root,
                [repoUrl('app-tasks')]: manifestJSON('app-tasks', { 'app-local': { version: '^1.0.0', repository: 'file:apps/app-local' } }),
            });

            const result = await InstallApp({ Source: repoUrl('app-root'), DependenciesFromHead: ['app-tasks'] }, ctx);

            expect(result.ErrorMessage).toBeUndefined();
            expect(installSequence).toEqual(['app-root']);
            expect(tasksWarnings()).toHaveLength(1);
            expect(tasksWarnings()[0]).toContain('recorded dependencies are used');
        });

        it('says that the default branch is read, not the installed version, when the record is unreadable', async () => {
            vi.mocked(ListInstalledApps).mockResolvedValue([
                installedRow('app-tasks', '{not json'), installedRow('app-common', manifestJSON('app-common', {})),
            ]);
            serveRefs({
                [`${repoUrl('app-root')}@1.0.0`]: root, [repoUrl('app-tasks')]: tasksAtInstalledVersion,
                [repoUrl('app-common')]: manifestJSON('app-common', {}),
            });

            await InstallApp({ Source: repoUrl('app-root'), DependenciesFromHead: 'all' }, ctx);

            expect(tasksWarnings()).toHaveLength(1);
            expect(tasksWarnings()[0]).toContain('on its default branch');
        });
    });

    it('includes app name and effective version in Step 3 MJ version compatibility error', async () => {
        vi.mocked(ValidateGitHubTag).mockResolvedValue({ Exists: true });
        vi.mocked(FetchManifestFromGitHub).mockResolvedValue({
            Success: true,
            ManifestJSON: JSON.stringify({
                ...JSON.parse(manifestJSON('my-incompatible-app', {})),
                version: '2.4.0',
                mjVersionRange: '>=6.0.0 <7.0.0',
            }),
        });

        const result = await InstallApp({ Source: 'https://github.com/test/my-incompatible-app', Version: '2.4.0' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain("'my-incompatible-app' (v2.4.0)");
    });
});
