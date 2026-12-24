import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import {
    CompareAgainstBaseManifest,
    EvaluateResolverCoverage,
    ExtractBundleProbeInventory,
    ExtractOperationsFromIntrospection,
    FormatCoverageReport,
    LoadKnownTestIds,
    LoadPenItBundleInventories,
    LoadResolverCoverageManifest,
    ScanAllMJServerResolvers,
    ScanResolverSource,
    type IntrospectionSchemaPayload,
    type ResolverCoverageManifest,
    type ResolverOperationRecord,
} from '../../../../.github/scripts/lib/graphql-resolver-coverage-core.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const MANIFEST_PATH = join(REPO_ROOT, 'packages/MJServer/src/testing/resolver-coverage-manifest.json');

function scanWithTypeScriptAst(
    resolverFile: string,
    sourceDir: ResolverOperationRecord['SourceDir'],
    source: string
): ResolverOperationRecord[] {
    const sf = ts.createSourceFile(resolverFile, source, ts.ScriptTarget.Latest, true);
    const ops: ResolverOperationRecord[] = [];

    const visit = (node: ts.Node): void => {
        if (ts.isMethodDeclaration(node)) {
            const decorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
            const names: string[] = [];
            let opKind: ResolverOperationRecord['Kind'] | null = null;
            let customName: string | null = null;

            for (const dec of decorators) {
                if (!ts.isCallExpression(dec.expression) || !ts.isIdentifier(dec.expression.expression)) {
                    continue;
                }
                const decName = dec.expression.expression.text;
                names.push(decName);
                if (decName === 'Query' || decName === 'Mutation' || decName === 'Subscription') {
                    opKind = decName;
                    for (const arg of dec.expression.arguments) {
                        if (!ts.isObjectLiteralExpression(arg)) continue;
                        for (const prop of arg.properties) {
                            if (
                                ts.isPropertyAssignment(prop) &&
                                ts.isIdentifier(prop.name) &&
                                prop.name.text === 'name' &&
                                ts.isStringLiteral(prop.initializer)
                            ) {
                                customName = prop.initializer.text;
                            }
                        }
                    }
                }
            }

            if (opKind) {
                const methodName = node.name && ts.isIdentifier(node.name) ? node.name.text : '';
                ops.push({
                    ResolverFile: resolverFile,
                    SourceDir: sourceDir,
                    OperationName: customName ?? methodName,
                    Kind: opKind,
                    MethodName: methodName,
                    HasPublicDirective: names.includes('Public'),
                    HasRequireSystemUserDirective: names.includes('RequireSystemUser'),
                });
            }
        }
        ts.forEachChild(node, visit);
    };

    visit(sf);
    return ops;
}

describe('graphqlResolverCoverageRatchet (v2)', () => {
    it('matches the real TypeScript AST 1:1 across all 84 *Resolver.ts files (resolvers/ + generic/)', () => {
        const scanned = ScanAllMJServerResolvers(REPO_ROOT);
        expect(scanned.ResolverFiles.length).toBe(84);

        const astOps: ResolverOperationRecord[] = [];
        for (const relFile of scanned.ResolverFiles) {
            const [sourceDir, fileName] = relFile.split('/') as [ResolverOperationRecord['SourceDir'], string];
            const source = readFileSync(join(REPO_ROOT, 'packages/MJServer/src', sourceDir, fileName), 'utf8');
            astOps.push(...scanWithTypeScriptAst(fileName, sourceDir, source));
        }

        const toKey = (op: ResolverOperationRecord): string =>
            `${op.SourceDir}/${op.ResolverFile}|${op.Kind}|${op.OperationName}|${op.MethodName}|${op.HasPublicDirective}|${op.HasRequireSystemUserDirective}`;

        expect(scanned.Operations.map(toKey).sort()).toEqual(astOps.map(toKey).sort());

        const subs = scanned.Operations.filter((op) => op.Kind === 'Subscription');
        expect(subs.length).toBe(12);
        expect(subs.map((s) => s.OperationName)).toContain('statusUpdates');
        expect(subs.map((s) => s.OperationName)).toContain('cacheInvalidation');
    });

    it('passes on the committed honest v2 resolver coverage manifest (84/84 files, verified metadata & probe inventories)', () => {
        const scanned = ScanAllMJServerResolvers(REPO_ROOT);
        const manifest = LoadResolverCoverageManifest(MANIFEST_PATH);
        const knownTestIds = LoadKnownTestIds(REPO_ROOT);
        const bundleInventories = LoadPenItBundleInventories(REPO_ROOT);

        const result = EvaluateResolverCoverage({
            ResolverFiles: scanned.ResolverFiles,
            Operations: scanned.Operations,
            Manifest: manifest,
            KnownTestIds: knownTestIds,
            BundleInventories: bundleInventories,
        });

        expect(result.Ok, FormatCoverageReport(result)).toBe(true);
        expect(result.CoveredResolverFileCount).toBe(84);
        expect(result.ResolverFileCount).toBe(84);
        expect(result.ManifestOperationCount).toBe(scanned.Operations.length);
        expect(result.Violations).toEqual([]);
    });

    it('handles custom decorator names, regex literals with quotes, and ignores fake comments', () => {
        const source = `
            // @Query(() => String) FakeCommentQuery() {}
            /* @Mutation(() => Boolean) FakeBlockQuery() {} */
            const fake = "@Subscription(() => String) FakeString() {}";
            @Resolver()
            export class SampleResolver {
                private escape(v: string) {
                    return v.replace(/'/g, "''");
                }

                @Mutation(() => Boolean, {
                    name: 'CustomRenamedMutation',
                    description: 'Default name: "<name> (Copy)"',
                })
                @RequireSystemUser()
                async internalMethodName(): Promise<boolean> {
                    return true;
                }

                @Public()
                @Query(() => String)
                async PublicHealth(): Promise<string> {
                    return 'ok';
                }
            }
        `;
        const ops = ScanResolverSource('SampleResolver.ts', source, 'resolvers');
        expect(ops).toEqual([
            {
                ResolverFile: 'SampleResolver.ts',
                SourceDir: 'resolvers',
                OperationName: 'CustomRenamedMutation',
                Kind: 'Mutation',
                MethodName: 'internalMethodName',
                HasPublicDirective: false,
                HasRequireSystemUserDirective: true,
            },
            {
                ResolverFile: 'SampleResolver.ts',
                SourceDir: 'resolvers',
                OperationName: 'PublicHealth',
                Kind: 'Query',
                MethodName: 'PublicHealth',
                HasPublicDirective: true,
                HasRequireSystemUserDirective: false,
            },
        ]);
    });

    it('fails closed on fake test IDs, overstated bundle claims, new coverage debt, and stale debt entries (F-3)', () => {
        const operations: ResolverOperationRecord[] = [
            { ResolverFile: 'AResolver.ts', SourceDir: 'resolvers', OperationName: 'FakeIdOp', Kind: 'Query', MethodName: 'FakeIdOp', HasPublicDirective: false, HasRequireSystemUserDirective: false },
            { ResolverFile: 'AResolver.ts', SourceDir: 'resolvers', OperationName: 'OverstatedOp', Kind: 'Mutation', MethodName: 'OverstatedOp', HasPublicDirective: false, HasRequireSystemUserDirective: false },
            { ResolverFile: 'BResolver.ts', SourceDir: 'resolvers', OperationName: 'NewDebtOp', Kind: 'Query', MethodName: 'NewDebtOp', HasPublicDirective: false, HasRequireSystemUserDirective: false },
            { ResolverFile: 'BResolver.ts', SourceDir: 'resolvers', OperationName: 'CoveredButInDebtOp', Kind: 'Query', MethodName: 'CoveredButInDebtOp', HasPublicDirective: false, HasRequireSystemUserDirective: false },
        ];

        const manifest: ResolverCoverageManifest = {
            schemaVersion: 2,
            resolverDirectories: ['packages/MJServer/src/resolvers'],
            resolverFileCount: 2,
            operationCount: 4,
            debtBaseline: {
                maxMissingHappyPath: 0,
                maxMissingAuthNegative: 0,
                operations: ['CoveredButInDebtOp'],
            },
            operations: {
                FakeIdOp: {
                    resolverFile: 'AResolver.ts',
                    sourceDir: 'resolvers',
                    kind: 'Query',
                    happyPathCovered: true,
                    happyPathTestIds: ['IT-FAKE-9999'],
                    authNegativeCovered: true,
                    authNegativeTestIds: ['IT-FAKE-9999'],
                },
                OverstatedOp: {
                    resolverFile: 'AResolver.ts',
                    sourceDir: 'resolvers',
                    kind: 'Mutation',
                    happyPathCovered: true,
                    happyPathTestIds: ['IT-MJ-0351'],
                    authNegativeCovered: true,
                    authNegativeTestIds: ['IT-MJ-0351'],
                },
                NewDebtOp: {
                    resolverFile: 'BResolver.ts',
                    sourceDir: 'resolvers',
                    kind: 'Query',
                    happyPathCovered: false,
                    happyPathTestIds: [],
                    authNegativeCovered: false,
                    authNegativeTestIds: [],
                },
                CoveredButInDebtOp: {
                    resolverFile: 'BResolver.ts',
                    sourceDir: 'resolvers',
                    kind: 'Query',
                    happyPathCovered: true,
                    happyPathTestIds: ['IT-MJ-0351'],
                    authNegativeCovered: true,
                    authNegativeTestIds: ['IT-MJ-0351'],
                },
            },
        };

        const result = EvaluateResolverCoverage({
            ResolverFiles: ['resolvers/AResolver.ts', 'resolvers/BResolver.ts'],
            Operations: operations,
            Manifest: manifest,
            KnownTestIds: new Set(['IT-MJ-0351']),
            BundleInventories: new Map([
                ['IT-MJ-0351', { HappyPath: new Set(['CoveredButInDebtOp']), AuthNegative: new Set(['CoveredButInDebtOp']) }],
            ]),
        });

        expect(result.Ok).toBe(false);
        const codes = new Set(result.Violations.map((v) => v.Code));
        expect(codes.has('UNKNOWN_TEST_ID')).toBe(true);
        expect(codes.has('UNVERIFIED_BUNDLE_CLAIM')).toBe(true);
        expect(codes.has('NEW_COVERAGE_DEBT')).toBe(true);
        expect(codes.has('STALE_DEBT_ENTRY')).toBe(true);
        expect(codes.has('DEBT_BASELINE_EXCEEDED')).toBe(true);
    });

    it('detects untracked operations from GraphQL introspection JSON and honors exclusion pattern', () => {
        const introspectionPayload: IntrospectionSchemaPayload = {
            data: {
                __schema: {
                    queryType: { name: 'Query' },
                    mutationType: { name: 'Mutation' },
                    subscriptionType: { name: 'Subscription' },
                    types: [
                        { name: 'Query', fields: [{ name: '__schema' }, { name: 'TrackedQuery' }, { name: 'ShadowAdminQuery' }] },
                        { name: 'Mutation', fields: [{ name: 'TrackedMutation' }] },
                        { name: 'Subscription', fields: [{ name: 'TrackedSub' }] },
                    ],
                },
            },
        };
        const schemaOps = ExtractOperationsFromIntrospection(introspectionPayload);
        expect(schemaOps).toHaveLength(4);

        const manifest: ResolverCoverageManifest = {
            schemaVersion: 2,
            resolverDirectories: ['packages/MJServer/src/resolvers'],
            resolverFileCount: 1,
            operationCount: 3,
            debtBaseline: { maxMissingHappyPath: 0, maxMissingAuthNegative: 0, operations: [] },
            operations: {
                TrackedQuery: { resolverFile: 'OneResolver.ts', sourceDir: 'resolvers', kind: 'Query', happyPathCovered: true, happyPathTestIds: ['IT-MJ-0351'], authNegativeCovered: true, authNegativeTestIds: ['IT-MJ-0351'] },
                TrackedMutation: { resolverFile: 'OneResolver.ts', sourceDir: 'resolvers', kind: 'Mutation', happyPathCovered: true, happyPathTestIds: ['IT-MJ-0351'], authNegativeCovered: true, authNegativeTestIds: ['IT-MJ-0351'] },
                TrackedSub: { resolverFile: 'OneResolver.ts', sourceDir: 'resolvers', kind: 'Subscription', happyPathCovered: true, happyPathTestIds: ['IT-MJ-0352'], authNegativeCovered: true, authNegativeTestIds: ['IT-MJ-0352'] },
            },
        };
        const sourceOps: ResolverOperationRecord[] = [
            { ResolverFile: 'OneResolver.ts', SourceDir: 'resolvers', OperationName: 'TrackedQuery', Kind: 'Query', MethodName: 'TrackedQuery', HasPublicDirective: false, HasRequireSystemUserDirective: false },
            { ResolverFile: 'OneResolver.ts', SourceDir: 'resolvers', OperationName: 'TrackedMutation', Kind: 'Mutation', MethodName: 'TrackedMutation', HasPublicDirective: false, HasRequireSystemUserDirective: false },
            { ResolverFile: 'OneResolver.ts', SourceDir: 'resolvers', OperationName: 'TrackedSub', Kind: 'Subscription', MethodName: 'TrackedSub', HasPublicDirective: false, HasRequireSystemUserDirective: false },
        ];

        const strictResult = EvaluateResolverCoverage({
            ResolverFiles: ['resolvers/OneResolver.ts'],
            Operations: sourceOps,
            Manifest: manifest,
            IntrospectionOps: schemaOps,
        });
        expect(strictResult.Ok).toBe(false);
        expect(strictResult.Violations.filter((v) => v.Code === 'UNTRACKED_SCHEMA_OPERATION')).toHaveLength(1);

        const filteredResult = EvaluateResolverCoverage({
            ResolverFiles: ['resolvers/OneResolver.ts'],
            Operations: sourceOps,
            Manifest: manifest,
            IntrospectionOps: schemaOps,
            ExcludeSchemaPattern: /^Shadow/,
        });
        expect(filteredResult.Ok).toBe(true);
        expect(filteredResult.SchemaOperationCount).toBe(3);
    });

    it('fails loudly when a pen-IT bundle lacks explicit COVERAGE_MANIFEST_CLAIMS and enforces shrink-only base manifest comparison (F-3, F-14)', () => {
        expect(() => ExtractBundleProbeInventory('const q = "query { FakeOp { ID } }";')).toThrow(
            /COVERAGE_MANIFEST_CLAIMS/
        );
        const inv = ExtractBundleProbeInventory(
            "export const COVERAGE_MANIFEST_CLAIMS = { happyPath: ['Info'], authNegative: ['Info', 'colors'] } as const;"
        );
        expect([...inv.HappyPath]).toEqual(['Info']);
        expect([...inv.AuthNegative]).toEqual(['Info', 'colors']);

        const baseManifest: ResolverCoverageManifest = {
            schemaVersion: 2,
            resolverDirectories: ['packages/MJServer/src/resolvers'],
            resolverFileCount: 1,
            operationCount: 2,
            debtBaseline: {
                maxMissingHappyPath: 1,
                maxMissingAuthNegative: 1,
                operations: ['LegacyOp'],
            },
            operations: {},
        };
        const grownManifest: ResolverCoverageManifest = {
            ...baseManifest,
            debtBaseline: {
                maxMissingHappyPath: 2,
                maxMissingAuthNegative: 2,
                operations: ['LegacyOp', 'NewUncoveredOp'],
            },
        };
        const violations = CompareAgainstBaseManifest(grownManifest, baseManifest);
        expect(violations.filter((v) => v.Code === 'DEBT_BASELINE_GREW')).toHaveLength(2);
        expect(violations.some((v) => v.Code === 'NEW_COVERAGE_DEBT' && v.OperationName === 'NewUncoveredOp')).toBe(true);

        const shrunkManifest: ResolverCoverageManifest = {
            ...baseManifest,
            debtBaseline: {
                maxMissingHappyPath: 0,
                maxMissingAuthNegative: 0,
                operations: [],
            },
        };
        expect(CompareAgainstBaseManifest(shrunkManifest, baseManifest)).toEqual([]);
    });

    it('keeps Info, colors, subscriptions (except PipelineProgress), system-key SQL probes, and impersonation honest (F-3, F-4, F-8)', () => {
        const manifest = LoadResolverCoverageManifest(MANIFEST_PATH);
        expect(manifest.operations.Info.publicAllowlist).toBeUndefined();
        expect(manifest.operations.colors.publicAllowlist).toBeUndefined();
        expect(manifest.operations.colorSubscription.publicAllowlist).toBeUndefined();
        expect(manifest.operations.PipelineProgress.authNegativeCovered).toBe(true);
        expect(manifest.operations.PublishPipelineProgress.authNegativeCovered).toBe(true);
        for (const subName of [
            'ClientToolRequest',
            'RemoteOperationProgress',
            'HandoffOfferChanges',
            'IntegrationProgress',
            'onMCPOAuthEvent',
            'RealtimeSessionEvents',
            'SearchStreamEvents',
            'taskGraphFrames',
            'cacheInvalidation',
            'statusUpdates',
        ]) {
            expect(manifest.operations[subName].authNegativeCovered, subName).toBe(false);
            expect(manifest.operations[subName].uncoveredReason, subName).toBeTruthy();
        }
        for (const sqlOp of ['ExecuteAdhocQuery', 'TestQuerySQL', 'GetQueryDataByName']) {
            expect(manifest.operations[sqlOp].authNegativeCovered, sqlOp).toBe(false);
        }
        // F-8 / F-2: operations gated only by CreateUnifiedAuthMiddleware HTTP 401 or auth-layer token rejection stay honest.
        for (const mwOp of [
            'CreateVersionLabel',
            'ResolveCountry',
            'ResolveStateProvince',
            'FindISAChildEntity',
            'FindISAChildEntities',
            'AvailableSearchProviders',
            'Info',
            'colors',
            'DeleteFileCategory',
            'RespondToClientToolRequest',
            'GetMyPendingIdentityClaims',
            'AutoClaimPendingIdentityClaims',
            'CurrentUser',
        ]) {
            expect(manifest.operations[mwOp].authNegativeCovered, mwOp).toBe(false);
            expect(manifest.operations[mwOp].uncoveredReason, mwOp).toMatch(/401|middleware/i);
        }
        // F-10: pre-existing missing caller user-ID filter findings stay clearly documented.
        expect(manifest.operations.IntegrationProgress.uncoveredReason).toMatch(/user-ID filter/i);
        expect(manifest.operations.SearchStreamEvents.uncoveredReason).toMatch(/user-ID filter/i);
        expect(manifest.operations.MJStartUserImpersonation.authNegativeCovered).toBe(false);
        expect(manifest.debtBaseline.description).toMatch(/transitional shrink-only/i);
    });
});
