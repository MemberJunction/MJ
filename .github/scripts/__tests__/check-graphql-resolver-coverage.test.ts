import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkResolverCoverage } from '../check-graphql-resolver-coverage.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SCRIPT_PATH = join(REPO_ROOT, '.github/scripts/check-graphql-resolver-coverage.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'mj-resolver-ratchet-'));
    tempDirs.push(dir);
    return dir;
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
        expect(result.violations).toEqual([]);

        const stdout = execFileSync(process.execPath, [SCRIPT_PATH], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
        });
        expect(stdout).toContain('84/84 resolver file(s)');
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

    it('skips shrink-only diff cleanly only when base ref resolves and genuinely has no manifest yet (F-5)', () => {
        const result = checkResolverCoverage({
            rootDir: REPO_ROOT,
            baseRef: 'origin/next',
        });
        expect(result.ok).toBe(true);
        expect(result.baseComparisonRef).toBeTruthy();
        expect(result.baseComparisonNote).toContain('skipping shrink-only git diff');
    });
});
