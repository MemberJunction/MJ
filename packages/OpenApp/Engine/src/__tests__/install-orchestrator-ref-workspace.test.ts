/**
 * End-to-end orchestrator tests for:
 *   1. Installing Open Apps from arbitrary git refs (`--ref <branch|tag|sha>`)
 *   2. Propagating `--ref` / overriding via `--dep-ref` to transitive dependencies,
 *      with graceful fallback when a readable dependency repo lacks the ref (and loud
 *      failure when a dependency repo is private/unreadable)
 *   3. Prerelease / unbumped branch major-line warning tolerance vs cross-major failure
 *   4. Local workspace unpublished package support (`--local-workspace` and joined
 *      `mj dev workspace` auto-detection): writing `workspace:*` and skipping npm
 *      preflight for locally-present packages while still preflighting external ones
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../install/template-user.js', () => ({
    OfferTemplateUser: vi.fn(),
    NamesFromEmail: vi.fn(),
    TEMPLATE_USER_ENV: {},
}));

vi.mock('../github/github-client.js', () => {
    const refuse = (name: string) => (): never => {
        throw new Error(`GitHub client called directly: ${name}`);
    };
    return {
        FetchManifestFromGitHub: refuse('FetchManifestFromGitHub'),
        FetchManifestAtRef: refuse('FetchManifestAtRef'),
        DownloadMigrations: refuse('DownloadMigrations'),
        DownloadMigrationsAtRef: refuse('DownloadMigrationsAtRef'),
        GetLatestVersion: refuse('GetLatestVersion'),
        DescribeUnresolvedVersion: refuse('DescribeUnresolvedVersion'),
        ValidateGitHubTag: refuse('ValidateGitHubTag'),
        ValidateGitHubRef: refuse('ValidateGitHubRef'),
        ListGitHubReleases: refuse('ListGitHubReleases'),
        ListGitHubTags: refuse('ListGitHubTags'),
        ParseGitHubUrl: refuse('ParseGitHubUrl'),
    };
});

/** Registry of test repositories: each holds manifests by tag/ref and SQL files by ref+dir. */
interface FakeRepoData {
    ManifestsByTag?: Record<string, string>;
    ManifestsByRef?: Record<string, { ManifestJSON: string; CommitSha?: string }>;
    SqlByRefAndDir?: Record<string, Record<string, Record<string, string>>>;
    Readable?: boolean;
}

const repos = new Map<string, FakeRepoData>();

class FakeGitSource implements OpenAppSource {
    public readonly Subpath: string | undefined;
    public readonly Ref: string | undefined;
    public readonly PackageVersionStrategy = undefined;

    public constructor(
        public readonly Locator: string,
        ref?: string,
        subpath?: string,
    ) {
        this.Ref = ref;
        this.Subpath = subpath;
    }

    public async FetchManifest(version?: string): Promise<ManifestFetchResult> {
        const repo = repos.get(this.Locator);
        if (!repo) return { Success: false, ErrorMessage: `unknown repo ${this.Locator}` };
        if (version === undefined && this.Ref !== undefined) {
            const entry = repo.ManifestsByRef?.[this.Ref];
            return entry ? { Success: true, ManifestJSON: entry.ManifestJSON } : { Success: false, ErrorMessage: `no manifest at ref ${this.Ref}` };
        }
        const json = repo.ManifestsByTag?.[version ?? 'HEAD'];
        return json ? { Success: true, ManifestJSON: json } : { Success: false, ErrorMessage: `no manifest at version ${version}` };
    }

    public async CopySqlDirectory(directory: string, version: string | undefined, targetDir: string): Promise<MigrationDownloadResult> {
        const repo = repos.get(this.Locator);
        const key = version === undefined && this.Ref !== undefined ? this.Ref : (version ?? 'HEAD');
        const files = repo?.SqlByRefAndDir?.[key]?.[directory];
        if (!files) return { Success: false, ErrorMessage: `no sql for ${this.Locator}@${key}:${directory}` };
        for (const [name, sql] of Object.entries(files)) {
            writeFileSync(join(targetDir, name), sql);
        }
        return { Success: true, LocalPath: targetDir, Files: Object.keys(files) };
    }

    public async ValidateVersion(version: string): Promise<{ Exists: boolean; ErrorMessage?: string }> {
        const repo = repos.get(this.Locator);
        return repo?.ManifestsByTag && version in repo.ManifestsByTag
            ? { Exists: true }
            : { Exists: false, ErrorMessage: `no tag ${version}` };
    }

    public async ValidateRef(ref: string): Promise<GitRefValidationResult> {
        const repo = repos.get(this.Locator);
        if (!repo || repo.Readable === false) {
            return { Exists: false, RepoReadable: false, ErrorMessage: `Cannot read ${this.Locator}: private or missing` };
        }
        const entry = repo.ManifestsByRef?.[ref];
        if (entry) {
            return { Exists: true, CommitSha: entry.CommitSha ?? 'abcdef1234567' };
        }
        return { Exists: false, RepoReadable: true, ErrorMessage: `Git ref '${ref}' not found in ${this.Locator}` };
    }

    public async GetLatestVersion(): Promise<string | null> {
        const tags = await this.ListVersions();
        return tags[0] ?? null;
    }

    public async DescribeUnresolvedVersion(): Promise<string> {
        return `no version tags or releases found in ${this.Locator}`;
    }

    public async ListVersions(): Promise<string[]> {
        const repo = repos.get(this.Locator);
        return Object.keys(repo?.ManifestsByTag ?? {}).filter((k) => k !== 'HEAD');
    }

    public ForManifest(manifest: Pick<MJAppManifest, 'name' | 'repository'>): OpenAppSource {
        return new FakeGitSource(manifest.repository, this.Ref, this.Subpath);
    }
}

vi.mock('../source/open-app-source.js', () => ({
    ResolveAppSource: (locator: string, ctx: { Subpath?: string; Ref?: string }) => new FakeGitSource(locator, ctx.Ref, ctx.Subpath),
    SubpathFromLocator: () => undefined,
}));

vi.mock('../install/workspace-packages.js', () => ({
    CheckWorkspacePackages: vi.fn(async () => ({ Success: true, Missing: [] })),
    DetectDevWorkspaceParent: vi.fn(() => undefined),
    DiscoverWorkspacePackages: vi.fn(async () => ({ Success: true, Names: new Set<string>(), InstallRoot: '/ws' })),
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
    AddAppPackages: vi.fn(() => ({ Success: true, Added: [], Removed: [] })),
    RemoveAppPackages: vi.fn(() => ({ Success: true })),
    RunPackageInstallAsync: vi.fn(async () => ({ Success: true })),
    BumpPrefixedDependencies: vi.fn(() => 0),
    PreflightAppPackages: vi.fn(async () => ({ Success: true, Checks: [], Warnings: [] })),
    ListPackageStepFiles: vi.fn(() => []),
}));
vi.mock('../install/config-manager.js', () => ({
    AddServerDynamicPackages: vi.fn(() => ({ Success: true })),
    AddClientDynamicPackages: vi.fn(() => ({ Success: true })),
    AddPublicPages: vi.fn(() => ({ Success: true })),
    CheckPublicPageSlugConflicts: vi.fn(() => ({ Success: true })),
    RemoveServerDynamicPackages: vi.fn(() => ({ Success: true })),
    PruneDynamicPackagesNotInManifest: vi.fn(() => ({ Success: true })),
    ToggleServerDynamicPackages: vi.fn(() => ({ Success: true })),
    AddEntityPackageMapping: vi.fn(() => ({ Success: true })),
    RemoveEntityPackageMapping: vi.fn(() => ({ Success: true })),
    AddExcludeSchema: vi.fn(() => ({ Success: true })),
    RemoveExcludeSchema: vi.fn(() => ({ Success: true })),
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
}));

import { InstallApp } from '../install/install-orchestrator.js';
import type { OrchestratorContext } from '../install/install-orchestrator.js';
import type { OpenAppSource } from '../source/open-app-source.js';
import type { MJAppManifest } from '../manifest/manifest-schema.js';
import type { GitRefValidationResult, ManifestFetchResult, MigrationDownloadResult } from '../github/github-client.js';
import { DetectDevWorkspaceParent, DiscoverWorkspacePackages } from '../install/workspace-packages.js';
import { SchemaExists, CreateAppSchema } from '../install/schema-manager.js';
import { RunAppMigrations } from '../install/migration-runner.js';
import { AddAppPackages, PreflightAppPackages } from '../install/package-manager.js';
import { RecordAppInstallation, RecordInstallHistoryEntry, FindInstalledApp, ListInstalledApps, FindDependentApps } from '../install/history-recorder.js';

const CHEESE_URL = 'https://github.com/MemberJunction/more-cheese';
const CRM_URL = 'https://github.com/MemberJunction/bizapps-crm';
const CORE_URL = 'https://github.com/MemberJunction/bizapps-core';
const THIRD_PARTY_URL = 'https://github.com/ThirdParty/mj-helper';
const PRIVATE_URL = 'https://github.com/PrivateOrg/secret-dep';

function makeManifest(name: string, version: string, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
        manifestVersion: 1,
        name,
        displayName: name,
        description: `${name} test app`,
        version,
        publisher: { name: 'MemberJunction' },
        repository: `https://github.com/MemberJunction/${name}`,
        mjVersionRange: '>=6.0.0 <7.0.0',
        packages: {},
        ...extra,
    });
}

let warnings: string[];
let migrationRuns: Array<Record<string, string>>;

function buildContext(mjVersion = '6.3.0-edge.2'): OrchestratorContext {
    return {
        ContextUser: {},
        DatabaseProvider: {
            Dialect: { PlatformKey: 'sqlserver', CanonicalSchemaName: (s: string) => s },
            ExecuteSQL: vi.fn(async () => []),
            BeginTransaction: vi.fn(async () => {}),
            CommitTransaction: vi.fn(async () => {}),
            RollbackTransaction: vi.fn(async () => {}),
        },
        DatabaseConfig: {},
        GitHubOptions: {},
        RepoRoot: '/ws/MJ',
        MJVersion: mjVersion,
        Callbacks: {
            OnWarn: (_phase, msg) => warnings.push(msg),
        },
    } as unknown as OrchestratorContext;
}

beforeEach(() => {
    vi.clearAllMocks();
    repos.clear();
    warnings = [];
    migrationRuns = [];

    vi.mocked(DetectDevWorkspaceParent).mockReturnValue(undefined);
    vi.mocked(DiscoverWorkspacePackages).mockResolvedValue({ Success: true, Names: new Set<string>(), InstallRoot: '/ws' });
    vi.mocked(SchemaExists).mockResolvedValue(false);
    vi.mocked(CreateAppSchema).mockResolvedValue({ Success: true });
    vi.mocked(FindInstalledApp).mockResolvedValue(undefined);
    vi.mocked(ListInstalledApps).mockResolvedValue([]);
    vi.mocked(FindDependentApps).mockResolvedValue([]);
    vi.mocked(RecordAppInstallation).mockImplementation(async (_user, manifest) => `id-${manifest.name}`);
    vi.mocked(RunAppMigrations).mockImplementation(async (options) => {
        const run: Record<string, string> = {};
        for (const file of readdirSync(options.MigrationsDir)) {
            run[file] = readFileSync(join(options.MigrationsDir, file), 'utf-8');
        }
        migrationRuns.push(run);
        return { Success: true };
    });
});

describe('InstallApp with --ref and --dep-ref', () => {
    it('rejects --ref combined with --version before doing any work', async () => {
        const result = await InstallApp({ Source: CHEESE_URL, Ref: 'next', Version: '1.0.0' }, buildContext());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('--ref and --version cannot be used together');
        expect(CreateAppSchema).not.toHaveBeenCalled();
    });

    it('rejects --ref on a local file: folder source', async () => {
        const result = await InstallApp({ Source: 'file:openapps/analytics', Ref: 'next' }, buildContext());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('--ref cannot be used with a local folder');
        expect(CreateAppSchema).not.toHaveBeenCalled();
    });

    it('installs root app from --ref next, runs next migrations, and records manifest semver version with ref history note', async () => {
        repos.set(CHEESE_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('more-cheese', '6.3.0-edge.2', {
                        repository: CHEESE_URL,
                        schema: { name: 'cheese' },
                        migrations: { directory: 'migrations' },
                    }),
                    CommitSha: '9876543210abcdef',
                },
            },
            SqlByRefAndDir: {
                next: { migrations: { 'V1__cheese.sql': 'CREATE TABLE cheese.Brie (ID INT);' } },
            },
        });

        const result = await InstallApp({ Source: CHEESE_URL, Ref: 'next' }, buildContext());

        expect(result.Success).toBe(true);
        expect(result.Version).toBe('6.3.0-edge.2');
        expect(migrationRuns).toEqual([{ 'V1__cheese.sql': 'CREATE TABLE cheese.Brie (ID INT);' }]);
        expect(RecordInstallHistoryEntry).toHaveBeenCalledWith(
            expect.anything(),
            'id-more-cheese',
            'Install',
            expect.objectContaining({ name: 'more-cheese', version: '6.3.0-edge.2' }),
            expect.objectContaining({ Summary: expect.stringContaining("from ref 'next' @ 9876543") }),
        );
    });

    it('propagates --ref next to transitive dependencies and falls back gracefully when a readable dep lacks next', async () => {
        repos.set(CHEESE_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('more-cheese', '6.3.0-edge.2', {
                        repository: CHEESE_URL,
                        dependencies: {
                            'bizapps-crm': { version: '>=6.0.0 <7.0.0', repository: CRM_URL },
                            'mj-helper': { version: '^1.0.0', repository: THIRD_PARTY_URL },
                        },
                    }),
                },
            },
        });
        repos.set(CRM_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('bizapps-crm', '6.3.0-edge.2', {
                        repository: CRM_URL,
                        schema: { name: 'crm' },
                        migrations: { directory: 'migrations' },
                    }),
                },
            },
            SqlByRefAndDir: {
                next: { migrations: { 'V1__crm_next.sql': 'CREATE TABLE crm.Contact (ID INT);' } },
            },
        });
        // Third-party repo has NO `next` branch, only published tag `1.4.0`
        repos.set(THIRD_PARTY_URL, {
            Readable: true,
            ManifestsByRef: {},
            ManifestsByTag: {
                '1.4.0': makeManifest('mj-helper', '1.4.0', { repository: THIRD_PARTY_URL }),
            },
        });

        const result = await InstallApp({ Source: CHEESE_URL, Ref: 'next' }, buildContext());

        expect(result.Success).toBe(true);
        const recorded = vi.mocked(RecordAppInstallation).mock.calls.map(([, m]) => `${m.name}@${m.version}`);
        expect(recorded).toEqual(['bizapps-crm@6.3.0-edge.2', 'mj-helper@1.4.0', 'more-cheese@6.3.0-edge.2']);
        expect(migrationRuns).toEqual([{ 'V1__crm_next.sql': 'CREATE TABLE crm.Contact (ID INT);' }]);
        expect(warnings.some((w) => w.includes("Git ref 'next' not found") && w.includes('falling back to published version resolution'))).toBe(true);
    });

    it('surfaces auth/visibility error instead of falling back when a dependency repo is private/unreadable', async () => {
        repos.set(CHEESE_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('more-cheese', '6.3.0-edge.2', {
                        repository: CHEESE_URL,
                        dependencies: { 'secret-dep': { version: '^1.0.0', repository: PRIVATE_URL } },
                    }),
                },
            },
        });
        repos.set(PRIVATE_URL, { Readable: false });

        const result = await InstallApp({ Source: CHEESE_URL, Ref: 'next' }, buildContext());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('Cannot read');
    });

    it('uses --dep-ref to override --ref for dependencies (e.g. root on feature branch, deps on next)', async () => {
        repos.set(CHEESE_URL, {
            ManifestsByRef: {
                'feat/new-ui': {
                    ManifestJSON: makeManifest('more-cheese', '6.3.0-edge.2', {
                        repository: CHEESE_URL,
                        dependencies: { 'bizapps-crm': { version: '>=6.0.0 <7.0.0', repository: CRM_URL } },
                    }),
                },
            },
        });
        repos.set(CRM_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('bizapps-crm', '6.3.0-edge.2', { repository: CRM_URL }),
                },
            },
        });

        const result = await InstallApp({ Source: CHEESE_URL, Ref: 'feat/new-ui', DepRef: 'next' }, buildContext());

        expect(result.Success).toBe(true);
        const recorded = vi.mocked(RecordAppInstallation).mock.calls.map(([, m]) => `${m.name}@${m.version}`);
        expect(recorded).toEqual(['bizapps-crm@6.3.0-edge.2', 'more-cheese@6.3.0-edge.2']);
    });

    it('warns and proceeds on --ref when unreleased branch manifest is on the same major line, but hard-fails cross-major', async () => {
        // Root requires >=6.4.0 <7.0.0 while host MJ is 6.3.0-edge.2 (same major 6 -> warn & proceed)
        // Dep `bizapps-core` has unbumped version 2.0.5 while parent requires >=2.1.0 <3.0.0 (same major 2 -> warn & proceed)
        repos.set(CHEESE_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('more-cheese', '6.4.0-edge.0', {
                        repository: CHEESE_URL,
                        mjVersionRange: '>=6.4.0 <7.0.0',
                        dependencies: {
                            'bizapps-core': { version: '>=2.1.0 <3.0.0', repository: CORE_URL },
                            'bizapps-crm': { version: '^2.0.0', repository: CRM_URL },
                        },
                    }),
                },
            },
        });
        repos.set(CRM_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('bizapps-crm', '2.1.0-edge.1', {
                        repository: CRM_URL,
                        dependencies: {
                            // Repeat edge to bizapps-core with tighter floor >=2.2.0 <3.0.0 (same major 2 -> warn)
                            'bizapps-core': { version: '>=2.2.0 <3.0.0', repository: CORE_URL },
                        },
                    }),
                },
            },
        });
        repos.set(CORE_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('bizapps-core', '2.0.5', { repository: CORE_URL }),
                },
            },
        });

        const ok = await InstallApp({ Source: CHEESE_URL, Ref: 'next' }, buildContext('6.3.0-edge.2'));
        expect(ok.Success).toBe(true);
        expect(warnings.some((w) => w.includes('matches the major release line'))).toBe(true);

        // Cross-major mismatch (host 5.37.0 vs >=6.4.0 <7.0.0) MUST still hard-fail
        const crossMajor = await InstallApp({ Source: CHEESE_URL, Ref: 'next' }, buildContext('5.37.0'));
        expect(crossMajor.Success).toBe(false);
        expect(crossMajor.ErrorMessage).toContain('not compatible with MJ 5.37.0');
    });
});

describe('InstallApp local workspace unpublished package support', () => {
    it('discovers workspace packages once, passes WorkspacePackageNames to preflight and AddAppPackages across transitive deps', async () => {
        const localPkgs = new Set(['@mj-biz-apps/more-cheese-server', '@mj-biz-apps/crm-server']);
        vi.mocked(DiscoverWorkspacePackages).mockResolvedValue({
            Success: true,
            Names: localPkgs,
            InstallRoot: '/ws',
            DevWorkspaceParent: '/ws',
        });

        repos.set(CHEESE_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('more-cheese', '6.3.0-edge.2', {
                        repository: CHEESE_URL,
                        dependencies: { 'bizapps-crm': { version: '>=6.0.0 <7.0.0', repository: CRM_URL } },
                        packages: {
                            server: [{ name: '@mj-biz-apps/more-cheese-server', role: 'bootstrap', startupExport: 'LoadCheese' }],
                            client: [{ name: '@external/published-ui', role: 'library' }],
                        },
                    }),
                },
            },
        });
        repos.set(CRM_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('bizapps-crm', '6.3.0-edge.2', {
                        repository: CRM_URL,
                        packages: {
                            server: [{ name: '@mj-biz-apps/crm-server', role: 'bootstrap', startupExport: 'LoadCRM' }],
                        },
                    }),
                },
            },
        });

        const result = await InstallApp({ Source: CHEESE_URL, Ref: 'next', LocalWorkspace: true }, buildContext());

        expect(result.Success).toBe(true);
        // Discovered once at top-level and reused for bizapps-crm
        expect(DiscoverWorkspacePackages).toHaveBeenCalledTimes(1);
        expect(PreflightAppPackages).toHaveBeenCalledWith(expect.objectContaining({ WorkspacePackageNames: localPkgs }));
        expect(AddAppPackages).toHaveBeenCalledWith(expect.objectContaining({ WorkspacePackageNames: localPkgs }));
    });

    it('auto-enables workspace package discovery when inside a joined mj dev workspace (without explicit LocalWorkspace flag)', async () => {
        const localPkgs = new Set(['@mj-biz-apps/more-cheese-server']);
        vi.mocked(DetectDevWorkspaceParent).mockReturnValue('/ws');
        vi.mocked(DiscoverWorkspacePackages).mockResolvedValue({
            Success: true,
            Names: localPkgs,
            InstallRoot: '/ws',
            DevWorkspaceParent: '/ws',
        });

        repos.set(CHEESE_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('more-cheese', '6.3.0-edge.2', {
                        repository: CHEESE_URL,
                        packages: {
                            server: [{ name: '@mj-biz-apps/more-cheese-server', role: 'bootstrap', startupExport: 'LoadCheese' }],
                        },
                    }),
                },
            },
        });

        const result = await InstallApp({ Source: CHEESE_URL, Ref: 'next' }, buildContext());

        expect(result.Success).toBe(true);
        expect(DiscoverWorkspacePackages).toHaveBeenCalledTimes(1);
        expect(PreflightAppPackages).toHaveBeenCalledWith(expect.objectContaining({ WorkspacePackageNames: localPkgs }));
        expect(AddAppPackages).toHaveBeenCalledWith(expect.objectContaining({ WorkspacePackageNames: localPkgs }));
    });

    it('fails cleanly before DB changes when explicit LocalWorkspace: true cannot inspect workspace', async () => {
        vi.mocked(DiscoverWorkspacePackages).mockResolvedValue({
            Success: false,
            ErrorMessage: "npm cannot install 'workspace:*' packages.",
        });
        repos.set(CHEESE_URL, {
            ManifestsByRef: {
                next: {
                    ManifestJSON: makeManifest('more-cheese', '6.3.0-edge.2', { repository: CHEESE_URL }),
                },
            },
        });

        const result = await InstallApp({ Source: CHEESE_URL, Ref: 'next', LocalWorkspace: true }, buildContext());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('npm');
        expect(CreateAppSchema).not.toHaveBeenCalled();
    });
});
