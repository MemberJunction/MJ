/**
 * Resumability + mutex tests for `mj app install|upgrade|remove`.
 *
 * Covers the checkpoint (`OpenApp.LastCompletedStep`) resume behavior added to InstallApp/
 * UpgradeApp/RemoveApp, and the mutex guards on Enable/Disable/Upgrade/Remove/Install that
 * refuse to act on an app while a DIFFERENT operation is mid-flight on it.
 *
 * Pattern follows install-orchestrator-order.test.ts / -teardown.test.ts: every external
 * collaborator is stubbed; only the orchestrator's own control flow is real.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
    DescribeUnresolvedVersion: vi.fn(),
    ValidateGitHubTag: vi.fn(),
    ParseGitHubUrl: (u: string) => {
        const m = u.match(/github\.com\/([^/?#]+)\/([^/?#]+)((?:\/[^?#]+)*)/);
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
    // Upgrade prunes stale entries before re-adding (add-only writers would otherwise leave the
    // config converging on the union of every version ever installed).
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
const runViewMock = vi.hoisted(() => vi.fn(async (_p: { EntityName: string; ExtraFilter?: string }) => ({ Success: true, Results: [] as unknown[] })));
vi.mock('@memberjunction/core', () => ({
    Metadata: class { async CreateTransactionGroup() { return { Submit: async () => true }; } },
    RunView: class { async RunView(params: { EntityName: string; ExtraFilter?: string }) { return runViewMock(params); } },
    BaseEntity: class {},
    DatabaseProviderBase: class {},
}));

import { InstallApp, UpgradeApp, RemoveApp, EnableApp, DisableApp } from '../install/install-orchestrator.js';
import type { OrchestratorContext } from '../install/install-orchestrator.js';
import { FetchManifestFromGitHub, DownloadMigrations, GetLatestVersion, DescribeUnresolvedVersion, ListGitHubReleases, ListGitHubTags, ValidateGitHubTag } from '../github/github-client.js';
import { CreateAppSchema, DropAppSchema, SchemaExists } from '../install/schema-manager.js';
import { RunAppMigrations } from '../install/migration-runner.js';
import { AddAppPackages, RunPackageInstallAsync, BumpPrefixedDependencies, RemoveAppPackages } from '../install/package-manager.js';
import { AddServerDynamicPackages, AddClientDynamicPackages, ToggleServerDynamicPackages, AddEntityPackageMapping, RemoveServerDynamicPackages } from '../install/config-manager.js';
import {
    RecordAppInstallation,
    RecordInstallHistoryEntry,
    RecordAppDependencies,
    ReplaceAppDependenciesAtomically,
    SetAppStatus,
    SetAppStep,
    FindInstalledApp,
    FindDependentApps,
    ListInstalledApps,
    UpdateAppRecord,
    CheckSchemaSharedByOtherApps,
} from '../install/history-recorder.js';

function manifestJSON(name: string, version = '1.0.0', withMigrations = false): string {
    return JSON.stringify({
        manifestVersion: 1,
        name,
        displayName: name,
        description: `${name} test app description`,
        version,
        publisher: { name: 'Test' },
        repository: `https://github.com/test/${name}`,
        mjVersionRange: '>=5.0.0 <6.0.0',
        schema: { name: `test_${name.replace(/-/g, '_')}` },
        ...(withMigrations ? { migrations: { directory: 'migrations' } } : {}),
        packages: {},
    });
}

function serveManifests(byRepoUrl: Record<string, string>): void {
    vi.mocked(FetchManifestFromGitHub).mockImplementation(async (repoUrl: string) => {
        const json = byRepoUrl[repoUrl];
        return json ? { Success: true, ManifestJSON: json } : { Success: false, ErrorMessage: `no manifest for ${repoUrl}` };
    });
}

const context = {
    ContextUser: {},
    DatabaseProvider: { Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s },
        ExecuteSQL: async () => [], BeginTransaction: async () => undefined, CommitTransaction: async () => undefined,
        RollbackTransaction: async () => undefined, CreateTransactionGroup: async () => ({ Submit: async () => true }) },
    DatabaseConfig: {},
    GitHubOptions: {},
    RepoRoot: '/tmp/test-repo',
    MJVersion: '5.37.0',
} as unknown as OrchestratorContext;

function baseHappyPathStubs(): void {
    vi.mocked(SchemaExists).mockResolvedValue(false);
    vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
    vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
    vi.mocked(DownloadMigrations).mockResolvedValue({ Success: true, Files: [] } as unknown as Awaited<ReturnType<typeof DownloadMigrations>>);
    vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
    vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
    vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
    vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
    vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
    vi.mocked(ToggleServerDynamicPackages).mockReturnValue({ Success: true });
    vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
    vi.mocked(SetAppStatus).mockResolvedValue(undefined);
    vi.mocked(SetAppStep).mockResolvedValue(undefined);
    vi.mocked(RecordInstallHistoryEntry).mockResolvedValue(undefined);
    vi.mocked(RecordAppDependencies).mockResolvedValue(undefined);
    vi.mocked(ReplaceAppDependenciesAtomically).mockResolvedValue(true);
    vi.mocked(ListInstalledApps).mockResolvedValue([]);
    vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0' as unknown as Awaited<ReturnType<typeof GetLatestVersion>>);
    vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0']);
    vi.mocked(ListGitHubReleases).mockResolvedValue([]);
    vi.mocked(ValidateGitHubTag).mockResolvedValue({ Exists: true });
    vi.mocked(FindDependentApps).mockResolvedValue([]);
    vi.mocked(CheckSchemaSharedByOtherApps).mockResolvedValue({ Shared: false, CheckFailed: false });
    vi.mocked(UpdateAppRecord).mockResolvedValue(undefined);
}

/** In-memory "row" so SetAppStep/SetAppStatus/UpdateAppRecord mutate what FindInstalledApp next returns. */
function trackRow(initial: Record<string, unknown>) {
    const row: Record<string, unknown> = { ...initial };
    vi.mocked(FindInstalledApp).mockImplementation(async () => ({ ...row }) as never);
    vi.mocked(SetAppStatus).mockImplementation(async (_u, _id, status) => {
        row.Status = status;
    });
    vi.mocked(SetAppStep).mockImplementation(async (_u, _id, step) => {
        row.LastCompletedStep = step;
    });
    vi.mocked(UpdateAppRecord).mockImplementation(async (_u, _id, updates) => {
        Object.assign(row, updates);
    });
    return row;
}

describe('InstallApp — resume after a crash mid-install', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        baseHappyPathStubs();
        serveManifests({ 'https://github.com/test/app-x': manifestJSON('app-x') });
    });

    it('resumes from RecordCreated (skips schema/migration/record work already done)', async () => {
        const row = trackRow({ ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Installing', LastCompletedStep: 'RecordCreated', SchemaName: 'test_app_x' });
        void row;

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);

        expect(result.Success).toBe(true);
        expect(vi.mocked(CreateAppSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
        expect(vi.mocked(RecordAppInstallation)).not.toHaveBeenCalled();
        // Phase 2 still runs to completion.
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalled();
        // Checkpoint cleared on final success.
        expect(vi.mocked(SetAppStep)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', null);
    });

    it('resumes from PackagesInstalled (skips packages, still does config/hooks)', async () => {
        trackRow({ ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Installing', LastCompletedStep: 'PackagesInstalled', SchemaName: 'test_app_x' });

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);

        expect(result.Success).toBe(true);
        expect(vi.mocked(RunPackageInstallAsync)).not.toHaveBeenCalled();
        expect(vi.mocked(AddServerDynamicPackages)).toHaveBeenCalled();
    });

    it('a version mismatch on an Installing app is NOT a resume — falls through to the conflict error', async () => {
        trackRow({ ID: 'app-x-id', Name: 'app-x', Version: '0.9.0', Status: 'Installing', LastCompletedStep: 'RecordCreated', SchemaName: 'test_app_x' });

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage?.toLowerCase()).toContain('already installed');
        expect(vi.mocked(RecordAppInstallation)).not.toHaveBeenCalled();
    });

    it('a real crash-and-retry end to end: fails at Packages, then a second call resumes past it', async () => {
        // First attempt: nothing installed yet, packages step throws.
        vi.mocked(FindInstalledApp).mockResolvedValueOnce(undefined as never);
        vi.mocked(RecordAppInstallation).mockResolvedValueOnce('app-x-id');
        vi.mocked(AddAppPackages).mockImplementationOnce(() => {
            throw new Error('npm registry unreachable');
        });

        const attempt1 = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        expect(attempt1.Success).toBe(false);
        expect(vi.mocked(SetAppStatus)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', 'Error');

        // Second attempt resumes: row is now Installing... wait, outer catch set it to 'Error',
        // and RecordCreated was the last checkpoint written before the throw.
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Error', LastCompletedStep: 'RecordCreated', SchemaName: 'test_app_x',
        } as never);

        const attempt2 = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        expect(attempt2.Success).toBe(true);
        // Error-status apps go through the isReinstall path (not the Installing-only isResume
        // checkpoint-skip path), so schema/migration/record DO re-run on the retry — once per
        // attempt (2 total). HandleSchemaCreation reuses the existing schema (SchemaExists=true
        // by then) and RecordAppInstallation reuses the existing row (FindInstalledApp match)
        // rather than duplicating it — safe, just not the fast checkpoint-skip path.
        expect(vi.mocked(RecordAppInstallation)).toHaveBeenCalledTimes(2);
    });
});

describe('UpgradeApp — no resolvable latest version (#4505)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        baseHappyPathStubs();
    });

    it('reports why no version resolved, from the repository it could not read', async () => {
        // A private repo with no credential: the release/tag listings 404 and come back empty, so
        // GetLatestVersion is null. The failure must say why, not just "Could not determine".
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active', RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
        } as never);
        vi.mocked(GetLatestVersion).mockResolvedValueOnce(null);
        vi.mocked(DescribeUnresolvedVersion).mockResolvedValueOnce('Cannot read test/app-x. (described)');

        const result = await UpgradeApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe('Cannot read test/app-x. (described)');
        expect(vi.mocked(DescribeUnresolvedVersion)).toHaveBeenCalledWith('https://github.com/test/app-x', context.GitHubOptions, undefined);
    });
});

describe('UpgradeApp — resume after a crash mid-upgrade', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        baseHappyPathStubs();
        serveManifests({ 'https://github.com/test/app-x': manifestJSON('app-x', '2.0.0', true) });
    });

    it('resumes from MigrationsApplied (skips migrations, still updates packages/config/record)', async () => {
        trackRow({ ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Upgrading', LastCompletedStep: 'MigrationsApplied', LastCompletedStepTargetVersion: '2.0.0', RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x' });

        const result = await UpgradeApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(true);
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalled();
        expect(vi.mocked(UpdateAppRecord)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', expect.objectContaining({ Version: '2.0.0', Status: 'Active' }));
    });

    it('crash-and-retry: fails at Config (an uncaught throw), then a second call resumes past Packages', async () => {
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active', RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
        } as never);
        // Config step throws instead of returning a failure result — exercises the outer
        // try/catch path (SetAppStatus 'Error'), not the explicit configResult.Success===false branch.
        vi.mocked(AddServerDynamicPackages).mockImplementationOnce(() => {
            throw new Error('disk full writing mj.config.cjs');
        });

        const attempt1 = await UpgradeApp({ AppName: 'app-x' }, context);
        expect(attempt1.Success).toBe(false);
        expect(vi.mocked(SetAppStatus)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', 'Error');
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalledTimes(1); // Packages succeeded before Config threw

        // Second attempt resumes past the checkpointed Packages step (row is Error, per the
        // mutex rule Error is still an allowed re-entry status for Upgrade — B21).
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Error', LastCompletedStep: 'PackagesInstalled', LastCompletedStepTargetVersion: '2.0.0',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
        } as never);

        const attempt2 = await UpgradeApp({ AppName: 'app-x' }, context);
        expect(attempt2.Success).toBe(true);
        // Error-status re-entry reads the checkpoint too (not just 'Upgrading'), so the
        // already-completed Packages step is skipped on the retry — it is NOT re-run.
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalledTimes(1);
    });

    it('a checkpoint left by an interrupted upgrade to a DIFFERENT version is not trusted for this version (regression for the version-scoping gap)', async () => {
        // Interrupted upgrade to 1.2 got as far as PackagesInstalled, then crashed. A fresh
        // upgrade request now targets 2.0.0 (this describe block's served manifest). Without
        // version-scoping, the checkpoint would wrongly skip 2.0.0's migrations/packages while
        // still stamping Version=2.0.0 at the end — claiming a version whose packages never ran.
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Upgrading',
            LastCompletedStep: 'PackagesInstalled', LastCompletedStepTargetVersion: '1.2.0',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
        } as never);

        const result = await UpgradeApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(true);
        // The mismatched checkpoint is ignored — migrations AND packages both actually run for 2.0.0.
        expect(vi.mocked(RunAppMigrations)).toHaveBeenCalled();
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalled();
        expect(vi.mocked(UpdateAppRecord)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', expect.objectContaining({ Version: '2.0.0' }));
    });
});

describe('RemoveApp — resume after a crash mid-remove', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        baseHappyPathStubs();
    });

    function installedApp(status: string, lastStep: string | null = null) {
        return {
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: status, LastCompletedStep: lastStep,
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: null, // null skips metadata/schema-drop, isolating the file-removal phase
            ManifestJSON: manifestJSON('app-x'),
        };
    }

    it('resumes from DbCleanupDone (skips the DB-cleanup phase, still removes files)', async () => {
        vi.mocked(FindInstalledApp).mockResolvedValue(installedApp('Removing', 'DbCleanupDone') as never);

        const result = await RemoveApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(true);
        expect(vi.mocked(CheckSchemaSharedByOtherApps)).not.toHaveBeenCalled();
        expect(vi.mocked(RemoveServerDynamicPackages)).toHaveBeenCalled();
        expect(vi.mocked(RemoveAppPackages)).toHaveBeenCalled();
    });

    it('resumes from FilesRemoved (skips file removal, just finalizes)', async () => {
        vi.mocked(FindInstalledApp).mockResolvedValue(installedApp('Removing', 'FilesRemoved') as never);

        const result = await RemoveApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(true);
        expect(vi.mocked(RemoveServerDynamicPackages)).not.toHaveBeenCalled();
        expect(vi.mocked(UpdateAppRecord)).toHaveBeenCalledWith(expect.anything(), 'app-x-id', { Status: 'Removed', LastCompletedStep: null, LastCompletedStepTargetVersion: null });
    });

    it('an Error-status remove with a DbCleanupDone checkpoint skips DB cleanup and finishes via files', async () => {
        vi.mocked(FindInstalledApp).mockResolvedValue(installedApp('Error', 'DbCleanupDone') as never);
        // The DB cleanup already succeeded (checkpoint says so) before whatever later step threw —
        // Error-status re-entry now consults the checkpoint too, so it isn't redone.
        const result = await RemoveApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(true);
        expect(vi.mocked(CheckSchemaSharedByOtherApps)).not.toHaveBeenCalled();
        expect(vi.mocked(RemoveServerDynamicPackages)).toHaveBeenCalled();
    });

    it('an Error-status remove with NO checkpoint restarts DB cleanup cleanly', async () => {
        vi.mocked(FindInstalledApp).mockResolvedValue(installedApp('Error', null) as never);
        const result = await RemoveApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(true);
        expect(vi.mocked(RemoveServerDynamicPackages)).toHaveBeenCalled();
    });
});

describe('Mutex — Enable/Disable/Upgrade/Remove refuse to act while a DIFFERENT operation owns the row', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        baseHappyPathStubs();
    });

    it.each(['Installing', 'Upgrading', 'Removing', 'Error'])('DisableApp refuses on Status=%s', async (status) => {
        vi.mocked(FindInstalledApp).mockResolvedValue({ ID: 'x', Name: 'app-x', Version: '1.0.0', Status: status } as never);
        const result = await DisableApp('app-x', context);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain(status);
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();
    });

    it.each(['Installing', 'Upgrading', 'Removing', 'Error'])('EnableApp refuses on Status=%s', async (status) => {
        vi.mocked(FindInstalledApp).mockResolvedValue({ ID: 'x', Name: 'app-x', Version: '1.0.0', Status: status } as never);
        const result = await EnableApp('app-x', context);
        expect(result.Success).toBe(false);
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();
    });

    it.each(['Active', 'Disabled'])('DisableApp/EnableApp proceed normally on settled Status=%s', async (status) => {
        vi.mocked(FindInstalledApp).mockResolvedValue({ ID: 'x', Name: 'app-x', Version: '1.0.0', Status: status } as never);
        const result = await DisableApp('app-x', context);
        expect(result.Success).toBe(true);
    });

    it.each(['Installing', 'Removing'])('UpgradeApp refuses on Status=%s', async (status) => {
        vi.mocked(FindInstalledApp).mockResolvedValue({ ID: 'x', Name: 'app-x', Version: '1.0.0', Status: status, RepositoryURL: 'https://github.com/test/app-x' } as never);
        const result = await UpgradeApp({ AppName: 'app-x' }, context);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain(status);
    });

    it.each(['Installing', 'Upgrading'])('RemoveApp refuses on Status=%s', async (status) => {
        vi.mocked(FindInstalledApp).mockResolvedValue({ ID: 'x', Name: 'app-x', Version: '1.0.0', Status: status, ManifestJSON: manifestJSON('app-x') } as never);
        const result = await RemoveApp({ AppName: 'app-x' }, context);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain(status);
    });

    it('InstallApp refuses a fresh install while the existing row is Upgrading (existing guard, not new code)', async () => {
        serveManifests({ 'https://github.com/test/app-x': manifestJSON('app-x') });
        vi.mocked(FindInstalledApp).mockResolvedValue({ ID: 'x', Name: 'app-x', Version: '1.0.0', Status: 'Upgrading' } as never);
        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage?.toLowerCase()).toContain('already installed');
    });
});

describe('Cross-operation checkpoint contamination — a checkpoint left by one operation must not survive to be misread by a different, later operation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        baseHappyPathStubs();
    });

    it('InstallApp: a reinstall of a Removed/Error app clears a foreign checkpoint before starting fresh DB work', async () => {
        serveManifests({ 'https://github.com/test/app-x': manifestJSON('app-x') });
        // Foreign to Install: 'MigrationsApplied' is an UpgradeStep, and the target version is a
        // leftover from an abandoned upgrade attempt — neither means anything to InstallApp.
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Error',
            LastCompletedStep: 'MigrationsApplied', LastCompletedStepTargetVersion: '1.2.0', SchemaName: 'test_app_x',
        } as never);
        vi.mocked(RecordAppInstallation).mockResolvedValue('app-x-id');

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        expect(result.Success).toBe(true);

        const stepCalls = vi.mocked(SetAppStep).mock.calls;
        const clearIndex = stepCalls.findIndex(c => c[2] === null);
        const recordCreatedIndex = stepCalls.findIndex(c => c[2] === 'RecordCreated');
        expect(clearIndex).toBeGreaterThanOrEqual(0);
        expect(recordCreatedIndex).toBeGreaterThan(clearIndex);
    });

    it('UpgradeApp: a checkpoint targeting an abandoned version is cleared immediately, before this attempt writes its own first checkpoint', async () => {
        serveManifests({ 'https://github.com/test/app-x': manifestJSON('app-x', '2.0.0', true) });
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Error',
            LastCompletedStep: 'PackagesInstalled', LastCompletedStepTargetVersion: '1.2.0',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
        } as never);

        const result = await UpgradeApp({ AppName: 'app-x' }, context);
        expect(result.Success).toBe(true);

        const stepCalls = vi.mocked(SetAppStep).mock.calls;
        const clearIndex = stepCalls.findIndex(c => c[2] === null);
        const migrationsIndex = stepCalls.findIndex(c => c[2] === 'MigrationsApplied');
        expect(clearIndex).toBeGreaterThanOrEqual(0);
        expect(migrationsIndex).toBeGreaterThan(clearIndex);
        // The mismatched checkpoint is not trusted — migrations AND packages both actually run.
        expect(vi.mocked(RunAppMigrations)).toHaveBeenCalled();
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalled();
    });

    it("RemoveApp: a checkpoint left by an aborted Upgrade ('PackagesInstalled', foreign to Remove) is cleared before Remove starts its own DB cleanup — so a LATER upgrade to that same version cannot wrongly resume from it", async () => {
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Error',
            LastCompletedStep: 'PackagesInstalled', LastCompletedStepTargetVersion: '1.2.0',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: null, // isolates the file-removal phase, matching the other RemoveApp tests
            ManifestJSON: manifestJSON('app-x'),
        } as never);

        const result = await RemoveApp({ AppName: 'app-x' }, context);
        expect(result.Success).toBe(true);

        const stepCalls = vi.mocked(SetAppStep).mock.calls;
        // The very first checkpoint write must be the clearing of the foreign 'PackagesInstalled'
        // value — BEFORE Remove's own 'DbCleanupDone' — so it can never survive a failed remove
        // (e.g. a later schema-drop failure) to be wrongly trusted by a subsequent upgrade to 1.2.
        expect(stepCalls[0]?.[2]).toBeNull();
        expect(stepCalls.some(c => c[2] === 'DbCleanupDone')).toBe(true);
    });
});

describe('TLA+ state-machine safety regressions (Install / Upgrade / Remove)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        baseHappyPathStubs();
    });

    it('InstallApp: does not advance checkpoint to ConfigUpdated/AngularExcludesUpdated when npm install fails, so resume retries packages instead of finalizing Active with unresolved deps', async () => {
        const manifestWithPkg = JSON.stringify({
            manifestVersion: 1,
            name: 'app-x',
            displayName: 'app-x',
            description: 'app-x test app description',
            version: '1.0.0',
            publisher: { name: 'Test' },
            repository: 'https://github.com/test/app-x',
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: 'test_app_x' },
            packages: { server: [{ name: '@test/app-x-server', role: 'bootstrap', startupExport: 'Load' }] },
        });
        serveManifests({ 'https://github.com/test/app-x': manifestWithPkg });

        const row: Record<string, unknown> = {
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Installing',
            LastCompletedStep: 'RecordCreated', SchemaName: 'test_app_x',
        };
        vi.mocked(FindInstalledApp).mockImplementation(async () => ({ ...row }) as never);
        vi.mocked(SetAppStatus).mockImplementation(async (_u, _id, status) => { row.Status = status; });
        vi.mocked(SetAppStep).mockImplementation(async (_u, _id, step) => { row.LastCompletedStep = step; });
        vi.mocked(UpdateAppRecord).mockImplementation(async (_u, _id, updates) => { Object.assign(row, updates); });

        // First attempt: package.json updated, npm install fails (soft warning), then crash before Finalize
        vi.mocked(RunPackageInstallAsync).mockResolvedValueOnce({ Success: false, ErrorMessage: 'E401 unauthorized' } as never);
        vi.mocked(SetAppStatus).mockImplementationOnce(async () => {
            throw new Error('process killed before finalize');
        });

        await InstallApp({ Source: 'https://github.com/test/app-x' }, context);
        // Simulate hard crash (Status stays 'Installing', never reached Finalized)
        row.Status = 'Installing';
        expect(row.LastCompletedStep).toBe('RecordCreated');

        // Second attempt resumes: npm install still fails -> must NOT skip packages or finalize Active
        vi.mocked(RunPackageInstallAsync).mockResolvedValueOnce({ Success: false, ErrorMessage: 'E401 unauthorized' } as never);
        const resumed = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);

        expect(resumed.Success).toBe(true);
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalledTimes(2);
        expect(row.Status).toBe('Disabled');
        expect(vi.mocked(ToggleServerDynamicPackages)).toHaveBeenCalledWith(expect.anything(), 'app-x', false, undefined);
    });

    it('UpgradeApp: post-RecordUpdated hook/dependency failure is recoverable via retry without --reapply (does not return AlreadyAtTarget false-success while Status is Error)', async () => {
        const v2WithDeps = JSON.stringify({
            manifestVersion: 1,
            name: 'app-x',
            displayName: 'app-x',
            description: 'app-x test app description',
            version: '2.0.0',
            publisher: { name: 'Test' },
            repository: 'https://github.com/test/app-x',
            mjVersionRange: '>=5.0.0 <6.0.0',
            schema: { name: 'test_app_x' },
            packages: {},
            dependencies: { 'dep-a': '^1.0.0' },
        });
        serveManifests({ 'https://github.com/test/app-x': v2WithDeps });
        vi.mocked(ListInstalledApps).mockResolvedValue([
            { ID: 'dep-a-id', Name: 'dep-a', Version: '1.0.0', Status: 'Active', RepositoryURL: 'https://github.com/test/dep-a', ManifestJSON: manifestJSON('dep-a') } as never,
        ]);

        const row = trackRow({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            LastCompletedStep: null, LastCompletedStepTargetVersion: null,
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
            ManifestJSON: manifestJSON('app-x', '1.0.0'),
        });
        vi.mocked(SetAppStep).mockImplementation(async (_u, _id, step, _p, targetVersion) => {
            row.LastCompletedStep = step;
            row.LastCompletedStepTargetVersion = step ? (targetVersion ?? null) : null;
        });

        // First attempt: ReplaceAppDependenciesAtomically throws after RecordUpdated
        vi.mocked(ReplaceAppDependenciesAtomically).mockRejectedValueOnce(new Error('deadlock writing dependencies'));
        const attempt1 = await UpgradeApp({ AppName: 'app-x' }, context);
        expect(attempt1.Success).toBe(false);
        expect(row.Status).toBe('Error');

        // Retry WITHOUT Reapply: must NOT return AlreadyAtTarget false-success while Status is Error
        vi.mocked(ReplaceAppDependenciesAtomically).mockResolvedValueOnce(true);
        const attempt2 = await UpgradeApp({ AppName: 'app-x' }, context);
        expect(attempt2.Success).toBe(true);
        expect(vi.mocked(ReplaceAppDependenciesAtomically)).toHaveBeenCalledTimes(2);
        expect(row.Status).toBe('Active');
        expect(row.Version).toBe('2.0.0');
        expect(row.LastCompletedStep).toBeNull();
    });

    it('UpgradeApp: pre-mutation throw (GetLatestVersion) does not overwrite healthy Active app Status with Error', async () => {
        const row = trackRow({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
            ManifestJSON: manifestJSON('app-x', '1.0.0'),
        });
        vi.mocked(GetLatestVersion).mockRejectedValueOnce(new Error('GitHub API rate limit exceeded (403)'));

        const result = await UpgradeApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(false);
        expect(row.Status).toBe('Active');
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalledWith(expect.anything(), 'app-x-id', 'Error');
    });

    it('RemoveApp: pre-mutation throw (FindDependentApps) does not overwrite healthy Active app Status with Error', async () => {
        const row = trackRow({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
            ManifestJSON: manifestJSON('app-x', '1.0.0'),
        });
        vi.mocked(FindDependentApps).mockRejectedValueOnce(new Error('transient DB connection reset'));

        const result = await RemoveApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(false);
        expect(row.Status).toBe('Active');
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalledWith(expect.anything(), 'app-x-id', 'Error');
    });

    it('UpgradeApp and RemoveApp refuse Status=Removed without mutating the row', async () => {
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Removed',
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x',
            ManifestJSON: manifestJSON('app-x', '1.0.0'),
        } as never);

        const upgradeRes = await UpgradeApp({ AppName: 'app-x' }, context);
        expect(upgradeRes.Success).toBe(false);
        expect(upgradeRes.ErrorMessage).toContain('Removed');
        expect(vi.mocked(GetLatestVersion)).not.toHaveBeenCalled();
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();

        const removeRes = await RemoveApp({ AppName: 'app-x' }, context);
        expect(removeRes.Success).toBe(false);
        expect(removeRes.ErrorMessage).toContain('Removed');
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();
    });

    it('UpgradeApp: names the command that repeats the dependency step when the dependency records could not be written', async () => {
        const v2WithDeps = JSON.stringify({ ...JSON.parse(manifestJSON('app-x', '2.0.0')), dependencies: { 'dep-a': '^1.0.0' } });
        serveManifests({ 'https://github.com/test/app-x': v2WithDeps });
        vi.mocked(ListInstalledApps).mockResolvedValue([
            { ID: 'dep-a-id', Name: 'dep-a', Version: '1.0.0', Status: 'Active', RepositoryURL: 'https://github.com/test/dep-a', ManifestJSON: manifestJSON('dep-a') } as never,
        ]);
        trackRow({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active', LastCompletedStep: null, LastCompletedStepTargetVersion: null,
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x', ManifestJSON: manifestJSON('app-x', '1.0.0'),
        });
        vi.mocked(ReplaceAppDependenciesAtomically).mockResolvedValue(false);
        const warnings: string[] = [];

        await UpgradeApp({ AppName: 'app-x' }, { ...context, Callbacks: { OnWarn: (_phase, message) => { warnings.push(message); } } });

        expect(warnings.find((w) => w.includes('dependency records'))).toContain("'mj app upgrade app-x --reapply'");
    });
});

describe('RemoveApp — apps that share one schema', () => {
    type SharedRow = { ID: string; Name: string; Status: string; LastCompletedStep: string | null } & Record<string, unknown>;
    let rows: SharedRow[];
    const rowOf = (key: string): SharedRow => rows.find((r) => r.ID === key || r.Name === key)!;

    beforeEach(async () => {
        vi.clearAllMocks();
        baseHappyPathStubs();
        vi.mocked(DropAppSchema).mockResolvedValue({ Success: true });
        rows = ['app-a', 'app-b'].map((name) => ({
            ID: `${name}-id`, Name: name, Version: '1.0.0', Status: 'Active', LastCompletedStep: null,
            RepositoryURL: `https://github.com/test/${name}`, SchemaName: 'shared_schema', ManifestJSON: manifestJSON(name),
        }));
        vi.mocked(FindInstalledApp).mockImplementation(async (_u, name) => ({ ...rowOf(name) }) as never);
        vi.mocked(SetAppStatus).mockImplementation(async (_u, id, status) => { rowOf(id).Status = status; });
        vi.mocked(SetAppStep).mockImplementation(async (_u, id, step) => { rowOf(id).LastCompletedStep = step; });
        vi.mocked(UpdateAppRecord).mockImplementation(async (_u, id, updates) => { Object.assign(rowOf(id), updates); });
        // The real share check runs; the query is answered from the rows by the status and step names in its filter.
        const real = await vi.importActual<typeof import('../install/history-recorder.js')>('../install/history-recorder.js');
        vi.mocked(CheckSchemaSharedByOtherApps).mockImplementation(real.CheckSchemaSharedByOtherApps);
        runViewMock.mockImplementation(async ({ EntityName, ExtraFilter = '' }) => {
            const finishedStep = (r: SharedRow) =>
                r.Status === 'Removing' && ExtraFilter.includes("'Removing'") && ExtraFilter.includes(`'${r.LastCompletedStep}'`);
            const matches = (r: SharedRow) => !ExtraFilter.includes(`ID <> '${r.ID}'`) && r.Status !== 'Removed' && !finishedStep(r);
            return { Success: true, Results: EntityName === 'MJ: Open Apps' ? rows.filter(matches) : [] };
        });
    });

    it('drops the schema exactly once when both apps are removed at the same time', async () => {
        const results = await Promise.all([RemoveApp({ AppName: 'app-a' }, context), RemoveApp({ AppName: 'app-b' }, context)]);

        expect(results.map((r) => r.Success)).toEqual([true, true]);
        expect(rows.map((r) => r.Status)).toEqual(['Removed', 'Removed']);
        expect(vi.mocked(DropAppSchema)).toHaveBeenCalledTimes(1);
    });

    it('keeps the schema when the app removed at the same time keeps its data', async () => {
        vi.mocked(RunPackageInstallAsync).mockImplementation(async () => {
            // app-b is removed while app-a, whose data is kept, is between its database cleanup and its last write.
            if (rowOf('app-b').Status === 'Active') {
                await RemoveApp({ AppName: 'app-b' }, context);
            }
            return { Success: true };
        });

        await RemoveApp({ AppName: 'app-a', KeepData: true }, context);

        expect(rows.map((r) => r.Status)).toEqual(['Removed', 'Removed']);
        expect(vi.mocked(DropAppSchema)).not.toHaveBeenCalled();
    });

    it('drops the data of an app that is already Removed while its schema exists', async () => {
        rows.forEach((r) => { r.Status = 'Removed'; });
        vi.mocked(SchemaExists).mockResolvedValue(true);

        const result = await RemoveApp({ AppName: 'app-a' }, context);

        expect(result.Success).toBe(true);
        expect(vi.mocked(DropAppSchema)).toHaveBeenCalledTimes(1);
        expect(rowOf('app-a').Status).toBe('Removed');
    });
});
