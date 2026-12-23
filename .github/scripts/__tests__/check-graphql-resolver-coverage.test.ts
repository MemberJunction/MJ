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

describe('check-graphql-resolver-coverage CLI', () => {
    it('passes against the live MemberJunction repository (81/81 resolver files)', () => {
        const result = checkResolverCoverage({ rootDir: REPO_ROOT });
        expect(result.ok).toBe(true);
        expect(result.resolverFileCount).toBe(81);
        expect(result.coveredResolverFileCount).toBe(81);
        expect(result.violations).toEqual([]);

        const stdout = execFileSync(process.execPath, [SCRIPT_PATH], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
        });
        expect(stdout).toContain('81/81 resolver file(s)');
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
                schemaVersion: 1,
                resolverDirectory: dir,
                resolverFileCount: 1,
                operationCount: 1,
                operations: {
                    Hello: {
                        resolverFile: 'SampleResolver.ts',
                        kind: 'Query',
                        itTestIds: ['IT-MJ-0351'],
                        authNegativeCovered: true,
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
                schemaVersion: 1,
                resolverDirectory: dir,
                resolverFileCount: 1,
                operationCount: 1,
                operations: {
                    Ping: {
                        resolverFile: 'SampleResolver.ts',
                        kind: 'Query',
                        itTestIds: ['IT-MJ-0351'],
                        authNegativeCovered: false,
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
});
