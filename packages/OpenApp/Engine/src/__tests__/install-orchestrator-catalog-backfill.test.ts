/**
 * The catalog permission backfill runs on the install and upgrade paths after the app's
 * migrations and metadata are in. Nothing in it may fail an install or upgrade that has otherwise
 * finished: an error reading or writing the catalog becomes a warning on the result.
 *
 * Harness follows install-orchestrator-resume.test.ts: every external collaborator is stubbed,
 * the orchestrator and the backfill module are real, and the catalog reads go through a stubbed
 * `RunView.RunViews` the tests control.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../install/template-user.js', () => ({ OfferTemplateUser: vi.fn(), NamesFromEmail: vi.fn(), TEMPLATE_USER_ENV: {} }));
vi.mock('../github/github-client.js', () => ({
    FetchManifestFromGitHub: vi.fn(),
    DownloadMigrations: vi.fn(),
    GetLatestVersion: vi.fn(),
    DescribeUnresolvedVersion: vi.fn(),
    ValidateGitHubTag: vi.fn(),
    ParseGitHubUrl: (u: string) => {
        const m = u.match(/github\.com\/([^/?#]+)\/([^/?#]+)/);
        return m ? { Owner: m[1], Repo: m[2].replace(/\.git$/, ''), Subpath: undefined } : null;
    },
    ListGitHubReleases: vi.fn(),
    ListGitHubTags: vi.fn(),
}));
vi.mock('../install/schema-manager.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../install/schema-manager.js')>()),
    CreateAppSchema: vi.fn(),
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

const catalogReads = vi.hoisted(() => ({
    /** Answers every catalog RunViews call; replaced per test. */
    RunViews: vi.fn(async (): Promise<Array<{ Success: boolean; Results: unknown[] }>> => []),
}));
vi.mock('@memberjunction/core', () => {
    class RunView {
        static FromMetadataProvider(): RunView {
            return new RunView();
        }
        async RunView() {
            return { Success: true, Results: [] };
        }
        async RunViews() {
            return catalogReads.RunViews();
        }
    }
    return {
        Metadata: class { async CreateTransactionGroup() { return { Submit: async () => true }; } },
        RunView,
        BaseEntity: class {},
        DatabaseProviderBase: class {},
        LogStatus: vi.fn(),
        SYSTEM_USER_ID: 'system-user-id',
        WellKnownUserSource: { Instance: { GetSystemUser: async () => ({ ID: 'system-user-id' }) } },
    };
});

import { InstallApp, UpgradeApp } from '../install/install-orchestrator.js';
import type { OrchestratorContext } from '../install/install-orchestrator.js';
import { FetchManifestFromGitHub, DownloadMigrations, GetLatestVersion, ListGitHubReleases, ListGitHubTags, ValidateGitHubTag } from '../github/github-client.js';
import { CreateAppSchema, SchemaExists } from '../install/schema-manager.js';
import { RunAppMigrations } from '../install/migration-runner.js';
import { AddAppPackages, RunPackageInstallAsync, BumpPrefixedDependencies } from '../install/package-manager.js';
import { AddServerDynamicPackages, AddClientDynamicPackages, ToggleServerDynamicPackages, AddEntityPackageMapping } from '../install/config-manager.js';
import {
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

function manifestJSON(name: string, version = '1.0.0'): string {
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
        packages: {},
    });
}

const warnings: Array<{ Phase: string; Message: string }> = [];
const context = {
    ContextUser: {},
    DatabaseProvider: {
        Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s },
        ExecuteSQL: async () => [],
        BeginTransaction: async () => undefined,
        CommitTransaction: async () => undefined,
        RollbackTransaction: async () => undefined,
        CreateTransactionGroup: async () => ({ Submit: async () => true }),
        GetEntityObject: vi.fn(),
    },
    DatabaseConfig: {},
    GitHubOptions: {},
    RepoRoot: '/tmp/test-repo',
    MJVersion: '5.37.0',
    Callbacks: { OnWarn: (phase: string, message: string) => { warnings.push({ Phase: phase, Message: message }); } },
} as unknown as OrchestratorContext;

function happyPathStubs(): void {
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

function serveManifest(json: string): void {
    vi.mocked(FetchManifestFromGitHub).mockResolvedValue({ Success: true, ManifestJSON: json });
}

const readFailure = [{ Success: false, Results: [] }, { Success: false, Results: [] }];

describe('catalog permission backfill on the install and upgrade paths', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        warnings.length = 0;
        happyPathStubs();
    });

    it('install succeeds and reports a warning when the catalog reads throw', async () => {
        serveManifest(manifestJSON('app-x'));
        vi.mocked(FindInstalledApp).mockResolvedValue(null as never);
        catalogReads.RunViews.mockRejectedValue(new Error('connection reset'));

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);

        expect(result.Success).toBe(true);
        expect(result.Warnings?.some((w) => w.startsWith('Catalog permission backfill skipped'))).toBe(true);
        expect(warnings.some((w) => w.Phase === 'Permissions' && w.Message.includes('connection reset'))).toBe(true);
    });

    it('install reports a skipped backfill when the catalog cannot be read before the install', async () => {
        serveManifest(manifestJSON('app-x'));
        vi.mocked(FindInstalledApp).mockResolvedValue(null as never);
        catalogReads.RunViews.mockResolvedValue(readFailure);

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);

        expect(result.Success).toBe(true);
        expect(result.Warnings?.filter((w) => w.startsWith('Catalog permission backfill skipped'))).toHaveLength(1);
        expect(vi.mocked(context.DatabaseProvider!.GetEntityObject)).not.toHaveBeenCalled();
    });

    it('a resumed install says that agents from the earlier attempt got no automatic grant', async () => {
        serveManifest(manifestJSON('app-x'));
        vi.mocked(FindInstalledApp).mockResolvedValue({ ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Installing', LastCompletedStep: 'RecordCreated', SchemaName: 'test_app_x' } as never);
        catalogReads.RunViews.mockResolvedValue(readFailure);

        const result = await InstallApp({ Source: 'https://github.com/test/app-x' }, context);

        expect(result.Success).toBe(true);
        expect(result.Warnings?.some((w) => w.includes('continued an earlier attempt'))).toBe(true);
    });

    it('upgrade succeeds and reports a warning when the catalog reads throw', async () => {
        serveManifest(manifestJSON('app-x', '2.0.0'));
        vi.mocked(FindInstalledApp).mockResolvedValue({
            ID: 'app-x-id', Name: 'app-x', Version: '1.0.0', Status: 'Active', LastCompletedStep: null, LastCompletedStepTargetVersion: null,
            RepositoryURL: 'https://github.com/test/app-x', SchemaName: 'test_app_x', ManifestJSON: manifestJSON('app-x', '1.0.0'),
        } as never);
        catalogReads.RunViews.mockRejectedValue(new Error('connection reset'));

        const result = await UpgradeApp({ AppName: 'app-x' }, context);

        expect(result.Success).toBe(true);
        expect(result.Warnings?.some((w) => w.startsWith('Catalog permission backfill skipped'))).toBe(true);
    });
});
