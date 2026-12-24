import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
    checkResolverCoverage,
    DEFAULT_MANIFEST_REL,
    DEFAULT_RESOLVERS_REL,
} from '../check-graphql-resolver-coverage.mjs';
import { ClassifyResolverFile } from '../lib/graphql-resolver-coverage-core.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SCRIPT_PATH = join(REPO_ROOT, '.github/scripts/check-graphql-resolver-coverage.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'mj-resolver-ratchet-'));
    tempDirs.push(dir);
    return dir;
}

function runGit(cwd: string, args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function writeRepoFile(rootDir: string, relPath: string, content: string): void {
    const fullPath = join(rootDir, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, 'utf8');
}

function commitAll(rootDir: string, message: string): string {
    runGit(rootDir, ['add', '.']);
    runGit(rootDir, [
        '-c',
        'user.name=MJ Test',
        '-c',
        'user.email=test@memberjunction.local',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-m',
        message,
    ]);
    return runGit(rootDir, ['rev-parse', 'HEAD']);
}

function initTempGitRepo(): string {
    const dir = createTempDir();
    runGit(dir, ['init']);
    return dir;
}

function makeDebtManifest(debtOps: string[], totalOps: number): string {
    const operations: Record<string, unknown> = {};
    for (const op of debtOps) {
        operations[op] = {
            resolverFile: 'SampleResolver.ts',
            sourceDir: 'resolvers',
            kind: op === 'NewDebtOp' ? 'Mutation' : 'Query',
            happyPathCovered: false,
            happyPathTestIds: [],
            authNegativeCovered: false,
            authNegativeTestIds: [],
        };
    }
    return JSON.stringify({
        schemaVersion: 2,
        resolverDirectories: [DEFAULT_RESOLVERS_REL],
        resolverFileCount: 1,
        operationCount: totalOps,
        debtBaseline: {
            maxMissingHappyPath: debtOps.length,
            maxMissingAuthNegative: debtOps.length,
            operations: debtOps,
        },
        operations,
    });
}

afterEach(() => {
    while (tempDirs.length > 0) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

describe('check-graphql-resolver-coverage CLI (v2)', () => {
    it('passes against the live MemberJunction repository (84/84 resolver files across resolvers/ + generic/)', () => {
        const result = checkResolverCoverage({ rootDir: REPO_ROOT });
        expect(result.ok).toBe(true);
        expect(result.resolverFileCount).toBe(84);
        expect(result.coveredResolverFileCount).toBe(84);
        expect(result.inventory).toBeDefined();
        expect(result.inventory!.generatedCrudCount).toBe(0);
        expect(result.inventory!.generatedBaseExtensionCount).toBe(7);
        expect(result.inventory!.handWrittenCount).toBe(77);
        expect(
            result.inventory!.generatedCrudCount +
                result.inventory!.generatedBaseExtensionCount +
                result.inventory!.handWrittenCount
        ).toBe(84);
        expect(result.violations).toEqual([]);

        const stdout = execFileSync(process.execPath, [SCRIPT_PATH], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
        });
        expect(stdout).toContain('84/84 resolver file(s)');
        expect(stdout).toContain('inventory: 0 generated CRUD, 7 generated-base extension(s), 77 hand-written');
    });

    it('fails closed when a new operation is added without a manifest entry', () => {
        const dir = createTempDir();
        writeFileSync(
            join(dir, 'SampleResolver.ts'),
            `
            @Resolver()
            export class SampleResolver {
                @Query(() => String)
                Hello(): string { return 'hi'; }
                @Mutation(() => Boolean)
                SneakyAdminWrite(): boolean { return true; }
            }
            `,
            'utf8'
        );
        const manifestPath = join(dir, 'manifest.json');
        writeFileSync(
            manifestPath,
            JSON.stringify({
                schemaVersion: 2,
                resolverDirectories: [dir],
                resolverFileCount: 1,
                operationCount: 1,
                debtBaseline: { maxMissingHappyPath: 0, maxMissingAuthNegative: 0, operations: [] },
                operations: {
                    Hello: {
                        resolverFile: 'SampleResolver.ts',
                        sourceDir: 'resolvers',
                        kind: 'Query',
                        happyPathCovered: true,
                        happyPathTestIds: ['IT-MJ-0351'],
                        authNegativeCovered: true,
                        authNegativeTestIds: ['IT-MJ-0351'],
                    },
                },
            }),
            'utf8'
        );

        const result = checkResolverCoverage({ resolversPath: dir, manifestPath });
        expect(result.ok).toBe(false);
        expect(result.violations.some((v) => v.code === 'MISSING_OPERATION' && v.operationName === 'SneakyAdminWrite')).toBe(true);
    });

    it('validates live introspection JSON passed via --schema', () => {
        const dir = createTempDir();
        writeFileSync(
            join(dir, 'SampleResolver.ts'),
            `
            @Resolver()
            export class SampleResolver {
                @Public()
                @Query(() => String)
                Ping(): string { return 'pong'; }
            }
            `,
            'utf8'
        );
        const manifestPath = join(dir, 'manifest.json');
        writeFileSync(
            manifestPath,
            JSON.stringify({
                schemaVersion: 2,
                resolverDirectories: [dir],
                resolverFileCount: 1,
                operationCount: 1,
                debtBaseline: { maxMissingHappyPath: 0, maxMissingAuthNegative: 0, operations: [] },
                operations: {
                    Ping: {
                        resolverFile: 'SampleResolver.ts',
                        sourceDir: 'resolvers',
                        kind: 'Query',
                        happyPathCovered: true,
                        happyPathTestIds: ['IT-MJ-0351'],
                        authNegativeCovered: false,
                        authNegativeTestIds: [],
                        publicAllowlist: {
                            category: 'public',
                            justification: 'Public health probe with no database access.',
                        },
                    },
                },
            }),
            'utf8'
        );
        const badSchemaPath = join(dir, 'schema-bad.json');
        writeFileSync(
            badSchemaPath,
            JSON.stringify({
                data: {
                    __schema: {
                        queryType: { name: 'Query' },
                        types: [{ name: 'Query', fields: [{ name: 'Ping' }, { name: 'ExposedSecret' }] }],
                    },
                },
            }),
            'utf8'
        );

        const failResult = checkResolverCoverage({ resolversPath: dir, manifestPath, schemaPath: badSchemaPath });
        expect(failResult.ok).toBe(false);
        expect(failResult.violations.some((v) => v.code === 'UNTRACKED_SCHEMA_OPERATION' && v.operationName === 'ExposedSecret')).toBe(true);

        const passResult = checkResolverCoverage({ resolversPath: dir, manifestPath, schemaPath: badSchemaPath, excludeSchemaPattern: '^Exposed' });
        expect(passResult.ok).toBe(true);
    });

    it('shares the exact compiled ratchet logic for shrink-only base manifest comparison (F-14)', () => {
        const dir = createTempDir();
        writeFileSync(
            join(dir, 'SampleResolver.ts'),
            `
            @Resolver()
            export class SampleResolver {
                @Query(() => String)
                LegacyOp(): string { return 'legacy'; }
                @Mutation(() => Boolean)
                NewDebtOp(): boolean { return false; }
            }
            `,
            'utf8'
        );
        const baseManifestPath = join(dir, 'base-manifest.json');
        writeFileSync(
            baseManifestPath,
            JSON.stringify({
                schemaVersion: 2,
                resolverDirectories: [dir],
                resolverFileCount: 1,
                operationCount: 1,
                debtBaseline: { maxMissingHappyPath: 1, maxMissingAuthNegative: 1, operations: ['LegacyOp'] },
                operations: {},
            }),
            'utf8'
        );
        const currentManifestPath = join(dir, 'current-manifest.json');
        writeFileSync(
            currentManifestPath,
            JSON.stringify({
                schemaVersion: 2,
                resolverDirectories: [dir],
                resolverFileCount: 1,
                operationCount: 2,
                debtBaseline: { maxMissingHappyPath: 2, maxMissingAuthNegative: 2, operations: ['LegacyOp', 'NewDebtOp'] },
                operations: {
                    LegacyOp: {
                        resolverFile: 'SampleResolver.ts',
                        sourceDir: 'resolvers',
                        kind: 'Query',
                        happyPathCovered: false,
                        happyPathTestIds: [],
                        authNegativeCovered: false,
                        authNegativeTestIds: [],
                    },
                    NewDebtOp: {
                        resolverFile: 'SampleResolver.ts',
                        sourceDir: 'resolvers',
                        kind: 'Mutation',
                        happyPathCovered: false,
                        happyPathTestIds: [],
                        authNegativeCovered: false,
                        authNegativeTestIds: [],
                    },
                },
            }),
            'utf8'
        );

        const result = checkResolverCoverage({
            resolversPath: dir,
            manifestPath: currentManifestPath,
            baseManifestPath,
        });
        expect(result.ok).toBe(false);
        expect(result.violations.filter((v) => v.code === 'DEBT_BASELINE_GREW')).toHaveLength(2);
        expect(result.violations.some((v) => v.code === 'NEW_COVERAGE_DEBT' && v.operationName === 'NewDebtOp')).toBe(true);
    });

    it('fails closed when explicit --base-ref cannot be resolved or when CI=1 has no resolvable base ref (F-5)', () => {
        const missingRefResult = checkResolverCoverage({
            rootDir: REPO_ROOT,
            baseRef: 'origin/does-not-exist-rf-mj-2-sentinel',
        });
        expect(missingRefResult.ok).toBe(false);
        expect(missingRefResult.violations.some((v) => v.code === 'BASE_REF_UNAVAILABLE')).toBe(true);

        const prevCI = process.env.CI;
        const prevBase = process.env.RESOLVER_COVERAGE_BASE_REF;
        try {
            process.env.CI = '1';
            process.env.RESOLVER_COVERAGE_BASE_REF = 'origin/does-not-exist-in-ci-sentinel';
            const ciResult = checkResolverCoverage({ rootDir: REPO_ROOT });
            expect(ciResult.ok).toBe(false);
            expect(ciResult.violations.some((v) => v.code === 'BASE_REF_UNAVAILABLE')).toBe(true);
        } finally {
            if (prevCI === undefined) delete process.env.CI;
            else process.env.CI = prevCI;
            if (prevBase === undefined) delete process.env.RESOLVER_COVERAGE_BASE_REF;
            else process.env.RESOLVER_COVERAGE_BASE_REF = prevBase;
        }
    });

    it('skips shrink-only diff when base commit lacks manifest and enforces it when base commit has one (F-5, F-2)', () => {
        const resolverSource = `
            @Resolver()
            export class SampleResolver {
                @Query(() => String)
                LegacyOp(): string { return 'legacy'; }
                @Mutation(() => Boolean)
                NewDebtOp(): boolean { return false; }
            }
        `;

        // (a) Base commit WITHOUT resolver-coverage-manifest.json skips shrink-only diff cleanly.
        const repoWithoutBase = initTempGitRepo();
        writeRepoFile(repoWithoutBase, `${DEFAULT_RESOLVERS_REL}/SampleResolver.ts`, resolverSource);
        const baseShaWithout = commitAll(repoWithoutBase, 'base without manifest');
        runGit(repoWithoutBase, ['branch', 'base']);

        writeRepoFile(repoWithoutBase, DEFAULT_MANIFEST_REL, makeDebtManifest(['LegacyOp', 'NewDebtOp'], 2));
        commitAll(repoWithoutBase, 'add manifest');

        const skipResult = checkResolverCoverage({
            rootDir: repoWithoutBase,
            baseRef: 'base',
        });
        expect(skipResult.ok).toBe(true);
        expect(skipResult.baseComparisonRef).toBe(baseShaWithout);
        expect(skipResult.baseComparisonNote).toContain('skipping shrink-only git diff');

        // (b) Base commit WITH resolver-coverage-manifest.json runs shrink-only diff and flags DEBT_BASELINE_GREW.
        const repoWithBase = initTempGitRepo();
        writeRepoFile(repoWithBase, `${DEFAULT_RESOLVERS_REL}/SampleResolver.ts`, resolverSource);
        writeRepoFile(repoWithBase, DEFAULT_MANIFEST_REL, makeDebtManifest(['LegacyOp'], 1));
        const baseShaWith = commitAll(repoWithBase, 'base with manifest');
        runGit(repoWithBase, ['branch', 'base']);

        writeRepoFile(repoWithBase, DEFAULT_MANIFEST_REL, makeDebtManifest(['LegacyOp', 'NewDebtOp'], 2));
        commitAll(repoWithBase, 'grow debt baseline');

        const compareResult = checkResolverCoverage({
            rootDir: repoWithBase,
            baseRef: 'base',
        });
        expect(compareResult.ok).toBe(false);
        expect(compareResult.baseComparisonRef).toBe(baseShaWith);
        expect(compareResult.baseComparisonNote).toBeUndefined();
        expect(compareResult.violations.filter((v) => v.code === 'DEBT_BASELINE_GREW')).toHaveLength(2);
        expect(compareResult.violations.some((v) => v.code === 'NEW_COVERAGE_DEBT' && v.operationName === 'NewDebtOp')).toBe(true);
    });

    it('classifies generated CRUD vs generated-base extension vs hand-written resolvers (P1 #14)', () => {
        expect(
            ClassifyResolverFile(
                'generated',
                '@Resolver() export class GenResolver {}'
            )
        ).toBe('generated-crud');
        expect(
            ClassifyResolverFile(
                'resolvers',
                '// AUTO GENERATED. Do not edit.\n@Resolver() export class AutoResolver {}'
            )
        ).toBe('generated-crud');
        expect(
            ClassifyResolverFile(
                'resolvers',
                "import { MJUserResolverBase } from '../generated/generated.js';\nexport class UserResolver extends MJUserResolverBase {}"
            )
        ).toBe('generated-base-extension');
        expect(
            ClassifyResolverFile(
                'resolvers',
                "import { ResolverBase } from '../generic/ResolverBase.js';\nexport class CustomResolver extends ResolverBase {}"
            )
        ).toBe('hand-written');
    });

    it('enforces configurable --burn-down-quota and manifest burnDownQuotaPerRelease (P1 #14)', () => {
        const dir = createTempDir();
        writeFileSync(
            join(dir, 'SampleResolver.ts'),
            `
            @Resolver()
            export class SampleResolver {
                @Query(() => String)
                OpA(): string { return 'a'; }
                @Query(() => String)
                OpB(): string { return 'b'; }
                @Query(() => String)
                OpC(): string { return 'c'; }
            }
            `,
            'utf8'
        );
        const baseManifestPath = join(dir, 'base.json');
        writeFileSync(
            baseManifestPath,
            JSON.stringify({
                schemaVersion: 2,
                resolverDirectories: [dir],
                resolverFileCount: 1,
                operationCount: 3,
                debtBaseline: { maxMissingHappyPath: 3, maxMissingAuthNegative: 3, operations: ['OpA', 'OpB', 'OpC'] },
                operations: {},
            }),
            'utf8'
        );

        const makeCurrent = (name: string, extra: Record<string, unknown>, coveredOps: string[]): string => {
            const path = join(dir, name);
            const debtOps = ['OpA', 'OpB', 'OpC'].filter((o) => !coveredOps.includes(o));
            const operations: Record<string, unknown> = {};
            for (const op of ['OpA', 'OpB', 'OpC']) {
                const covered = coveredOps.includes(op);
                operations[op] = {
                    resolverFile: 'SampleResolver.ts',
                    sourceDir: 'resolvers',
                    kind: 'Query',
                    happyPathCovered: covered,
                    happyPathTestIds: covered ? ['IT-MJ-0351'] : [],
                    authNegativeCovered: covered,
                    authNegativeTestIds: covered ? ['IT-MJ-0351'] : [],
                };
            }
            writeFileSync(
                path,
                JSON.stringify({
                    schemaVersion: 2,
                    resolverDirectories: [dir],
                    resolverFileCount: 1,
                    operationCount: 3,
                    ...extra,
                    debtBaseline: {
                        maxMissingHappyPath: debtOps.length,
                        maxMissingAuthNegative: debtOps.length,
                        operations: debtOps,
                    },
                    operations,
                }),
                'utf8'
            );
            return path;
        };

        // Shrink by 1 when quota=2 fails via CLI option.
        const shrink1Path = makeCurrent('shrink1.json', {}, ['OpA']);
        const failCli = checkResolverCoverage({
            resolversPath: dir,
            manifestPath: shrink1Path,
            baseManifestPath,
            burnDownQuota: 2,
        });
        expect(failCli.ok).toBe(false);
        expect(failCli.violations.some((v) => v.code === 'BURN_DOWN_QUOTA_NOT_MET')).toBe(true);

        // Shrink by 2 when quota=2 passes via CLI option.
        const shrink2Path = makeCurrent('shrink2.json', {}, ['OpA', 'OpB']);
        const passCli = checkResolverCoverage({
            resolversPath: dir,
            manifestPath: shrink2Path,
            baseManifestPath,
            burnDownQuota: 2,
        });
        expect(passCli.ok).toBe(true);

        // Manifest burnDownQuotaPerRelease=2 fails when shrink is only 1.
        const manifestQuotaFailPath = makeCurrent('mquota-fail.json', { burnDownQuotaPerRelease: 2 }, ['OpA']);
        const failManifest = checkResolverCoverage({
            resolversPath: dir,
            manifestPath: manifestQuotaFailPath,
            baseManifestPath,
        });
        expect(failManifest.ok).toBe(false);
        expect(failManifest.violations.some((v) => v.code === 'BURN_DOWN_QUOTA_NOT_MET')).toBe(true);

        // Capped at remaining base count: burning 3->0 satisfies quota=5.
        const shrinkAllPath = makeCurrent('shrink-all.json', {}, ['OpA', 'OpB', 'OpC']);
        const passCapped = checkResolverCoverage({
            resolversPath: dir,
            manifestPath: shrinkAllPath,
            baseManifestPath,
            burnDownQuota: 5,
        });
        expect(passCapped.ok).toBe(true);

        // Invalid negative burnDownQuotaPerRelease fails manifest validation.
        const invalidQuotaPath = makeCurrent('invalid-quota.json', { burnDownQuotaPerRelease: -1 }, ['OpA']);
        const failInvalid = checkResolverCoverage({
            resolversPath: dir,
            manifestPath: invalidQuotaPath,
            baseManifestPath,
        });
        expect(failInvalid.ok).toBe(false);
        expect(failInvalid.violations.some((v) => v.code === 'INVALID_MANIFEST')).toBe(true);

        // CLI rejects non-numeric --burn-down-quota with exit code 2.
        let cliExitCode = 0;
        try {
            execFileSync(process.execPath, [SCRIPT_PATH, '--burn-down-quota', 'nope'], {
                cwd: REPO_ROOT,
                stdio: 'pipe',
            });
        } catch (err) {
            cliExitCode = (err as { status?: number }).status ?? 1;
        }
        expect(cliExitCode).toBe(2);
    });
});
