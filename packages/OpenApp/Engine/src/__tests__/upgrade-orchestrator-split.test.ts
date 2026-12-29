/**
 * Tests for the split upgrade modes: the package step (`PackagesOnly` / `UpgradeAppPackages`, run
 * in a Docker build with no database) and the database step (`DatabaseOnly`, run later at
 * container start with no file mutations).
 *
 * Every external collaborator is stubbed; the manifest schema and dependency resolver are real.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const angularLoad = vi.hoisted(() => vi.fn(() => true));
const snapshotRestore = vi.hoisted(() => vi.fn(() => ({ Restored: ['/tmp/test-repo/packages/MJAPI/package.json'], Failed: [] })));

vi.mock('../install/template-user.js', () => ({
    OfferTemplateUser: vi.fn(),
    NamesFromEmail: vi.fn(),
    TEMPLATE_USER_ENV: {},
}));
vi.mock('../github/github-client.js', () => ({
    FetchManifestFromGitHub: vi.fn(),
    DownloadMigrations: vi.fn(async () => ({ Success: true, Files: ['V2__Upgrade.sql'] })),
    GetLatestVersion: vi.fn(),
    ValidateGitHubTag: vi.fn(),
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
    EnsurePostgreSQLAppSchemaPrivileges: vi.fn(async () => ({ Success: true })),
    WithPostgreSQLAppSchemaRlsBypassCreate: vi.fn(async (_schema: string, _provider: unknown, fn: () => Promise<unknown>) => fn()),
    DropAppSchema: vi.fn(),
    SchemaExists: vi.fn(),
}));
vi.mock('../install/migration-runner.js', () => ({ RunAppMigrations: vi.fn() }));
vi.mock('../install/package-manager.js', () => ({
    AddAppPackages: vi.fn(),
    RemoveAppPackages: vi.fn(),
    RunPackageInstallAsync: vi.fn(),
    BumpPrefixedDependencies: vi.fn(),
    PreflightAppPackages: vi.fn(),
    ListPackageStepFiles: vi.fn(() => ['/tmp/test-repo/packages/MJAPI/package.json']),
}));
vi.mock('../install/file-snapshot.js', () => ({
    SnapshotFiles: vi.fn((paths: string[]) => new Map(paths.map((p) => [p, 'original']))),
    RestoreFileSnapshot: snapshotRestore,
}));
vi.mock('../install/config-manager.js', () => ({
    AddServerDynamicPackages: vi.fn(),
    AddClientDynamicPackages: vi.fn(),
    RemoveServerDynamicPackages: vi.fn(),
    AddPublicPages: vi.fn(() => ({ Success: true })),
    CheckPublicPageSlugConflicts: vi.fn(() => ({ Success: true })),
    PruneDynamicPackagesNotInManifest: vi.fn(() => ({ Success: true })),
    ToggleServerDynamicPackages: vi.fn(() => ({ Success: true })),
    AddEntityPackageMapping: vi.fn(),
    RemoveEntityPackageMapping: vi.fn(() => ({ Success: true })),
    AddExcludeSchema: vi.fn(),
    RemoveExcludeSchema: vi.fn(() => ({ Success: true })),
}));
vi.mock('../install/angular-config-manager.js', () => ({
    AngularConfigManager: class {
        Load = angularLoad;
        AddPrebundleExcludes = vi.fn();
        RemovePrebundleExcludes = vi.fn();
        Save = vi.fn(() => ({ Success: true, Changes: [] }));
    },
}));
vi.mock('../install/history-recorder.js', async (importOriginal) => {
    const { MockHistoryRecorder } = await import('./helpers/history-recorder-mock.js');
    return MockHistoryRecorder(await importOriginal());
});
vi.mock('@memberjunction/core', () => ({
    Metadata: class { async CreateTransactionGroup() { return { Submit: async () => true }; } },
    RunView: class {},
    BaseEntity: class {},
    DatabaseProviderBase: class {},
    RunPostMigrationTasks: vi.fn(async () => ({ Success: true, MutatedEntityNames: [] })),
}));

import { UpgradeApp, UpgradeAppPackages } from '../install/install-orchestrator.js';
import type { OrchestratorContext, PackageStepContext } from '../install/install-orchestrator.js';
import type { InstalledAppInfo } from '../types/open-app-types.js';
import { FetchManifestFromGitHub, GetLatestVersion, ListGitHubReleases, ListGitHubTags, ValidateGitHubTag } from '../github/github-client.js';
import { CheckCanMigrateAppSchema, CreateAppSchema, SchemaExists } from '../install/schema-manager.js';
import { RunAppMigrations } from '../install/migration-runner.js';
import { AddAppPackages, RunPackageInstallAsync, BumpPrefixedDependencies, PreflightAppPackages } from '../install/package-manager.js';
import {
    AddServerDynamicPackages,
    AddClientDynamicPackages,
    AddPublicPages,
    AddEntityPackageMapping,
    AddExcludeSchema,
    PruneDynamicPackagesNotInManifest,
    ToggleServerDynamicPackages,
} from '../install/config-manager.js';
import {
    FindInstalledApp,
    ListInstalledApps,
    FindDependentAppRanges,
    RecordAppInstallation,
    UpdateAppRecord,
    SetAppStatus,
    SetAppStep,
    RecordInstallHistoryEntry,
    ReplaceAppDependenciesAtomically,
} from '../install/history-recorder.js';

function manifestJSON(
    name: string,
    version: string,
    deps: Record<string, { version: string; repository: string }> = {},
    options: { withMigrations?: boolean } = {},
): string {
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
        ...(options.withMigrations ? { migrations: { directory: 'migrations', engine: 'skyway' } } : {}),
        packages: {
            server: [{ name: `@test/${name}-server`, role: 'bootstrap', startupExport: 'LoadApp' }],
            client: [{ name: `@test/${name}-ng`, role: 'module' }],
        },
        dependencies: deps,
    });
}

const ROOT = 'https://github.com/test/app-root';
const EXTRA_DEP = 'https://github.com/test/app-extra';

function makeInstalledApp(overrides: Partial<InstalledAppInfo> = {}): InstalledAppInfo {
    return {
        ID: 'app-root-id',
        Name: 'app-root',
        DisplayName: 'app-root',
        Description: 'app-root test app description',
        Version: '1.0.0',
        Publisher: 'Test',
        PublisherEmail: null,
        PublisherURL: null,
        RepositoryURL: ROOT,
        Subpath: null,
        SchemaName: 'test_app_root',
        MJVersionRange: '>=5.0.0 <6.0.0',
        License: null,
        Icon: null,
        Color: null,
        ManifestJSON: manifestJSON('app-root', '1.0.0', {}, { withMigrations: true }),
        ConfigurationSchemaJSON: null,
        InstalledByUserID: 'user-1',
        Status: 'Active',
        LastCompletedStep: null,
        LastCompletedStepTargetVersion: null,
        ...overrides,
    };
}

function addedServerPackages(): string[] {
    return vi.mocked(AddAppPackages).mock.calls.map(([opts]) => opts.ServerPackages[0]?.name ?? '');
}

const packageContext: PackageStepContext = {
    GitHubOptions: {},
    RepoRoot: '/tmp/test-repo',
    MJVersion: '5.37.0',
};

const fullContext = {
    ...packageContext,
    ContextUser: { ID: 'user-1' },
    DatabaseProvider: {
        Dialect: {
            PlatformKey: 'sqlserver',
            CanonicalSchemaName: (s: string) => s,
            QuoteSchema: (s: string, t: string) => `[${s}].[${t}]`,
            QuoteIdentifier: (s: string) => `[${s}]`,
            QuoteStringLiteral: (s: string) => `'${s}'`,
        },
        ExecuteSQL: vi.fn(async () => []),
    },
    DatabaseConfig: {},
} as unknown as OrchestratorContext;

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(GetLatestVersion).mockResolvedValue('2.0.0');
    vi.mocked(ValidateGitHubTag).mockResolvedValue({ Exists: true });
    vi.mocked(ListGitHubTags).mockResolvedValue(['1.0.0', '2.0.0']);
    vi.mocked(ListGitHubReleases).mockResolvedValue([]);
    vi.mocked(FetchManifestFromGitHub).mockImplementation(async (url: string) => {
        if (url === ROOT) {
            return { Success: true, ManifestJSON: manifestJSON('app-root', '2.0.0', {}, { withMigrations: true }) };
        }
        if (url === EXTRA_DEP) {
            return { Success: true, ManifestJSON: manifestJSON('app-extra', '1.0.0', {}, { withMigrations: true }) };
        }
        return { Success: false, ErrorMessage: `no manifest for ${url}` };
    });
    vi.mocked(SchemaExists).mockResolvedValue(false);
    vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true, Created: true });
    vi.mocked(RunAppMigrations).mockResolvedValue({ Success: true });
    vi.mocked(AddAppPackages).mockReturnValue({ Success: true, Added: [], Removed: [] });
    vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: true });
    vi.mocked(BumpPrefixedDependencies).mockReturnValue(0);
    vi.mocked(PreflightAppPackages).mockResolvedValue({ Success: true, Checks: [], Warnings: [] });
    vi.mocked(AddServerDynamicPackages).mockReturnValue({ Success: true });
    vi.mocked(AddClientDynamicPackages).mockReturnValue({ Success: true });
    vi.mocked(AddPublicPages).mockReturnValue({ Success: true });
    vi.mocked(AddEntityPackageMapping).mockReturnValue({ Success: true });
    vi.mocked(AddExcludeSchema).mockReturnValue({ Success: true });
    vi.mocked(PruneDynamicPackagesNotInManifest).mockReturnValue({ Success: true });
    vi.mocked(FindInstalledApp).mockResolvedValue(makeInstalledApp());
    vi.mocked(ListInstalledApps).mockResolvedValue([makeInstalledApp()]);
    vi.mocked(FindDependentAppRanges).mockResolvedValue([]);
    vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => `id-${manifest.name}`);
    vi.mocked(ReplaceAppDependenciesAtomically).mockResolvedValue(true);
});

describe('UpgradeAppPackages (package step, no database)', () => {
    it('upgrades packages, config, and angular excludes with no database access', async () => {
        const result = await UpgradeAppPackages({ AppName: ROOT, Version: '2.0.0' }, packageContext);

        expect(result.Success).toBe(true);
        expect(result.Action).toBe('Upgrade');
        expect(result.AppName).toBe('app-root');
        expect(result.Version).toBe('2.0.0');
        expect(vi.mocked(PreflightAppPackages)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(AddAppPackages)).toHaveBeenCalledWith(expect.objectContaining({
            Version: '2.0.0',
            VersionStrategy: 'exact',
        }));
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(AddServerDynamicPackages)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(AddClientDynamicPackages)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(PruneDynamicPackagesNotInManifest)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(AddExcludeSchema)).not.toHaveBeenCalled();
        expect(angularLoad).toHaveBeenCalledTimes(1);

        // Zero database calls
        expect(vi.mocked(FindInstalledApp)).not.toHaveBeenCalled();
        expect(vi.mocked(ListInstalledApps)).not.toHaveBeenCalled();
        expect(vi.mocked(FindDependentAppRanges)).not.toHaveBeenCalled();
        expect(vi.mocked(CheckCanMigrateAppSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
        expect(vi.mocked(UpdateAppRecord)).not.toHaveBeenCalled();
        expect(vi.mocked(SetAppStatus)).not.toHaveBeenCalled();
        expect(vi.mocked(SetAppStep)).not.toHaveBeenCalled();
        expect(vi.mocked(RecordInstallHistoryEntry)).not.toHaveBeenCalled();
    });

    it('installs new dependency packages first with no database access', async () => {
        vi.mocked(FetchManifestFromGitHub).mockImplementation(async (url: string) => {
            if (url === ROOT) {
                return {
                    Success: true,
                    ManifestJSON: manifestJSON('app-root', '2.0.0', {
                        'app-extra': { version: '^1.0.0', repository: EXTRA_DEP },
                    }),
                };
            }
            if (url === EXTRA_DEP) {
                return { Success: true, ManifestJSON: manifestJSON('app-extra', '1.0.0') };
            }
            return { Success: false, ErrorMessage: `no manifest for ${url}` };
        });

        const result = await UpgradeAppPackages({ AppName: 'app-root', Source: ROOT, Version: '2.0.0' }, packageContext);

        expect(result.Success).toBe(true);
        expect(addedServerPackages()).toEqual(['@test/app-extra-server', '@test/app-root-server']);
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalledTimes(2);
        expect(vi.mocked(CreateAppSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(RecordAppInstallation)).not.toHaveBeenCalled();
        expect(vi.mocked(FindInstalledApp)).not.toHaveBeenCalled();
    });

    it('fails when AppName and Source disagree on the app manifest name', async () => {
        const result = await UpgradeAppPackages({ AppName: 'wrong-name', Source: ROOT, Version: '2.0.0' }, packageContext);

        expect(result.Success).toBe(false);
        expect(result.ErrorPhase).toBe('Packages');
        expect(result.ErrorMessage).toContain('app-root');
        expect(result.ErrorMessage).toContain('wrong-name');
        expect(vi.mocked(AddAppPackages)).not.toHaveBeenCalled();
    });

    it('fails clearly when given only a bare app name without Source', async () => {
        const result = await UpgradeAppPackages({ AppName: 'app-root', Version: '2.0.0' }, packageContext);

        expect(result.Success).toBe(false);
        expect(result.ErrorPhase).toBe('Packages');
        expect(result.ErrorMessage).toMatch(/source|repository URL|folder/i);
        expect(vi.mocked(FetchManifestFromGitHub)).not.toHaveBeenCalled();
        expect(vi.mocked(FindInstalledApp)).not.toHaveBeenCalled();
    });

    it('restores snapshotted package files and fails when package install fails', async () => {
        vi.mocked(RunPackageInstallAsync).mockResolvedValue({ Success: false, ErrorMessage: 'pnpm install failed' });

        const result = await UpgradeAppPackages({ AppName: ROOT, Version: '2.0.0' }, packageContext);

        expect(result.Success).toBe(false);
        expect(result.ErrorPhase).toBe('Packages');
        expect(snapshotRestore).toHaveBeenCalledTimes(1);
        expect(vi.mocked(AddServerDynamicPackages)).not.toHaveBeenCalled();
    });

    it('rejects DatabaseOnly when called directly', async () => {
        const result = await UpgradeAppPackages({ AppName: ROOT, DatabaseOnly: true }, packageContext);

        expect(result.Success).toBe(false);
        expect(result.ErrorPhase).toBe('Packages');
        expect(vi.mocked(FetchManifestFromGitHub)).not.toHaveBeenCalled();
    });
});

describe('UpgradeApp split modes', () => {
    it('PackagesOnly routes to the package step with no database calls', async () => {
        const result = await UpgradeApp({ AppName: 'app-root', Source: ROOT, Version: '2.0.0', PackagesOnly: true }, fullContext);

        expect(result.Success).toBe(true);
        expect(addedServerPackages()).toEqual(['@test/app-root-server']);
        expect(vi.mocked(FindInstalledApp)).not.toHaveBeenCalled();
        expect(vi.mocked(RunAppMigrations)).not.toHaveBeenCalled();
        expect(vi.mocked(UpdateAppRecord)).not.toHaveBeenCalled();
    });

    it('DatabaseOnly runs migrations, updates the DB record and history, and touches no package/config files', async () => {
        const result = await UpgradeApp({ AppName: 'app-root', Version: '2.0.0', DatabaseOnly: true }, fullContext);

        expect(result.Success).toBe(true);
        expect(result.Action).toBe('Upgrade');
        expect(result.AppName).toBe('app-root');
        expect(result.Version).toBe('2.0.0');
        expect(result.Status).toBe('Active');

        // Database operations ran
        expect(vi.mocked(FindInstalledApp)).toHaveBeenCalledWith(expect.anything(), 'app-root');
        expect(vi.mocked(CheckCanMigrateAppSchema)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(RunAppMigrations)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(UpdateAppRecord)).toHaveBeenCalledWith(
            expect.anything(),
            'app-root-id',
            expect.objectContaining({ Version: '2.0.0', Status: 'Active', LastCompletedStep: null, LastCompletedStepTargetVersion: null }),
        );
        expect(vi.mocked(RecordInstallHistoryEntry)).toHaveBeenCalledWith(
            expect.anything(),
            'app-root-id',
            'Upgrade',
            expect.objectContaining({ name: 'app-root', version: '2.0.0' }),
            expect.objectContaining({ PreviousVersion: '1.0.0', Success: true }),
        );

        // Zero package / filesystem / config / angular mutations
        expect(vi.mocked(PreflightAppPackages)).not.toHaveBeenCalled();
        expect(vi.mocked(AddAppPackages)).not.toHaveBeenCalled();
        expect(vi.mocked(RunPackageInstallAsync)).not.toHaveBeenCalled();
        expect(vi.mocked(BumpPrefixedDependencies)).not.toHaveBeenCalled();
        expect(vi.mocked(AddServerDynamicPackages)).not.toHaveBeenCalled();
        expect(vi.mocked(AddClientDynamicPackages)).not.toHaveBeenCalled();
        expect(vi.mocked(AddPublicPages)).not.toHaveBeenCalled();
        expect(vi.mocked(AddEntityPackageMapping)).not.toHaveBeenCalled();
        expect(vi.mocked(AddExcludeSchema)).not.toHaveBeenCalled();
        expect(vi.mocked(PruneDynamicPackagesNotInManifest)).not.toHaveBeenCalled();
        expect(vi.mocked(ToggleServerDynamicPackages)).not.toHaveBeenCalled();
        expect(angularLoad).not.toHaveBeenCalled();
    });

    it('DatabaseOnly forwards DatabaseOnly to any new dependency installed during upgrade', async () => {
        vi.mocked(FetchManifestFromGitHub).mockImplementation(async (url: string) => {
            if (url === ROOT) {
                return {
                    Success: true,
                    ManifestJSON: manifestJSON(
                        'app-root',
                        '2.0.0',
                        { 'app-extra': { version: '^1.0.0', repository: EXTRA_DEP } },
                        { withMigrations: true },
                    ),
                };
            }
            if (url === EXTRA_DEP) {
                return { Success: true, ManifestJSON: manifestJSON('app-extra', '1.0.0', {}, { withMigrations: true }) };
            }
            return { Success: false, ErrorMessage: `no manifest for ${url}` };
        });
        vi.mocked(FindInstalledApp).mockImplementation(async (_user, name) =>
            name === 'app-root' ? makeInstalledApp() : undefined,
        );

        const result = await UpgradeApp({ AppName: 'app-root', Version: '2.0.0', DatabaseOnly: true }, fullContext);

        expect(result.Success).toBe(true);
        // New dependency installed its DB half (schema + record + migrations) with zero file writes
        expect(vi.mocked(CreateAppSchema)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(RecordAppInstallation)).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ name: 'app-extra' }),
            undefined,
            expect.anything(),
            'Installing',
            undefined,
            undefined,
            EXTRA_DEP,
        );
        expect(vi.mocked(RunAppMigrations)).toHaveBeenCalledTimes(2);
        expect(vi.mocked(ReplaceAppDependenciesAtomically)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(AddAppPackages)).not.toHaveBeenCalled();
        expect(vi.mocked(RunPackageInstallAsync)).not.toHaveBeenCalled();
        expect(vi.mocked(AddServerDynamicPackages)).not.toHaveBeenCalled();
        expect(angularLoad).not.toHaveBeenCalled();
    });

    it('rejects PackagesOnly together with DatabaseOnly before doing any work', async () => {
        const result = await UpgradeApp({ AppName: 'app-root', Source: ROOT, PackagesOnly: true, DatabaseOnly: true }, fullContext);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/PackagesOnly.*DatabaseOnly|DatabaseOnly.*PackagesOnly/);
        expect(vi.mocked(FindInstalledApp)).not.toHaveBeenCalled();
        expect(vi.mocked(FetchManifestFromGitHub)).not.toHaveBeenCalled();
    });

    it('preserves full (default) upgrade behavior when neither flag is set', async () => {
        const result = await UpgradeApp({ AppName: 'app-root', Version: '2.0.0' }, fullContext);

        expect(result.Success).toBe(true);
        expect(vi.mocked(RunAppMigrations)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(PreflightAppPackages)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(AddAppPackages)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(RunPackageInstallAsync)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(AddServerDynamicPackages)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(PruneDynamicPackagesNotInManifest)).toHaveBeenCalledTimes(1);
        expect(angularLoad).toHaveBeenCalledTimes(1);
        expect(vi.mocked(UpdateAppRecord)).toHaveBeenCalledWith(
            expect.anything(),
            'app-root-id',
            expect.objectContaining({ Version: '2.0.0', Status: 'Active' }),
        );
    });
});
