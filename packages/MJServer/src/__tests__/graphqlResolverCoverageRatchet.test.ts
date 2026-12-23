import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import {
    EvaluateResolverCoverage,
    ExtractOperationsFromIntrospection,
    FormatCoverageReport,
    LoadResolverCoverageManifest,
    ScanResolverSource,
    ScanResolversDirectory,
    type IntrospectionSchemaPayload,
    type ResolverCoverageManifest,
    type ResolverOperationRecord,
} from '../testing/graphqlResolverCoverageRatchet.js';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const RESOLVERS_DIR = join(REPO_ROOT, 'packages/MJServer/src/resolvers');
const MANIFEST_PATH = join(REPO_ROOT, 'packages/MJServer/src/testing/resolver-coverage-manifest.json');

function scanWithTypeScriptAst(resolverFile: string, source: string): ResolverOperationRecord[] {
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

describe('graphqlResolverCoverageRatchet', () => {
    it('matches the real TypeScript AST 1:1 across all 81 *Resolver.ts files', () => {
        const scanned = ScanResolversDirectory(RESOLVERS_DIR);
        expect(scanned.ResolverFiles.length).toBe(81);

        const astOps: ResolverOperationRecord[] = [];
        for (const file of scanned.ResolverFiles) {
            const source = readFileSync(join(RESOLVERS_DIR, file), 'utf8');
            astOps.push(...scanWithTypeScriptAst(file, source));
        }

        const toKey = (op: ResolverOperationRecord): string =>
            `${op.ResolverFile}|${op.Kind}|${op.OperationName}|${op.MethodName}|${op.HasPublicDirective}|${op.HasRequireSystemUserDirective}`;

        expect(scanned.Operations.map(toKey).sort()).toEqual(astOps.map(toKey).sort());
    });

    it('passes on the committed 81/81 resolver coverage manifest', () => {
        const scanned = ScanResolversDirectory(RESOLVERS_DIR);
        const manifest = LoadResolverCoverageManifest(MANIFEST_PATH);
        const result = EvaluateResolverCoverage({
            ResolverFiles: scanned.ResolverFiles,
            Operations: scanned.Operations,
            Manifest: manifest,
        });

        expect(result.Ok, FormatCoverageReport(result)).toBe(true);
        expect(result.CoveredResolverFileCount).toBe(81);
        expect(result.ResolverFileCount).toBe(81);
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
        const ops = ScanResolverSource('SampleResolver.ts', source);
        expect(ops).toEqual([
            {
                ResolverFile: 'SampleResolver.ts',
                OperationName: 'CustomRenamedMutation',
                Kind: 'Mutation',
                MethodName: 'internalMethodName',
                HasPublicDirective: false,
                HasRequireSystemUserDirective: true,
            },
            {
                ResolverFile: 'SampleResolver.ts',
                OperationName: 'PublicHealth',
                Kind: 'Query',
                MethodName: 'PublicHealth',
                HasPublicDirective: true,
                HasRequireSystemUserDirective: false,
            },
        ]);
    });

    it('fails closed on missing operation, missing auth-negative flag, invalid allowlist, and empty test IDs', () => {
        const operations: ResolverOperationRecord[] = [
            {
                ResolverFile: 'AResolver.ts',
                OperationName: 'TrackedOp',
                Kind: 'Query',
                MethodName: 'TrackedOp',
                HasPublicDirective: false,
                HasRequireSystemUserDirective: false,
            },
            {
                ResolverFile: 'AResolver.ts',
                OperationName: 'UnlistedOp',
                Kind: 'Mutation',
                MethodName: 'UnlistedOp',
                HasPublicDirective: false,
                HasRequireSystemUserDirective: false,
            },
            {
                ResolverFile: 'BResolver.ts',
                OperationName: 'BadAllowlistOp',
                Kind: 'Query',
                MethodName: 'BadAllowlistOp',
                HasPublicDirective: true,
                HasRequireSystemUserDirective: false,
            },
        ];

        const manifest: ResolverCoverageManifest = {
            schemaVersion: 1,
            resolverDirectory: 'packages/MJServer/src/resolvers',
            resolverFileCount: 2,
            operationCount: 3,
            operations: {
                TrackedOp: {
                    resolverFile: 'AResolver.ts',
                    kind: 'Query',
                    itTestIds: [],
                    authNegativeCovered: false,
                },
                BadAllowlistOp: {
                    resolverFile: 'BResolver.ts',
                    kind: 'Query',
                    itTestIds: ['IT-MJ-0351'],
                    authNegativeCovered: false,
                    publicAllowlist: {
                        category: 'public',
                        justification: 'too short',
                    },
                },
                GhostOp: {
                    resolverFile: 'AResolver.ts',
                    kind: 'Subscription',
                    itTestIds: ['IT-MJ-0352'],
                    authNegativeCovered: true,
                },
            },
        };

        const result = EvaluateResolverCoverage({
            ResolverFiles: ['AResolver.ts', 'BResolver.ts', 'CResolver.ts'],
            Operations: operations,
            Manifest: manifest,
        });

        expect(result.Ok).toBe(false);
        const codes = new Set(result.Violations.map((v) => v.Code));
        expect(codes.has('MISSING_TEST_IDS')).toBe(true);
        expect(codes.has('MISSING_AUTH_NEGATIVE')).toBe(true);
        expect(codes.has('INVALID_PUBLIC_ALLOWLIST')).toBe(true);
        expect(codes.has('MISSING_OPERATION')).toBe(true);
        expect(codes.has('STALE_OPERATION')).toBe(true);
        expect(codes.has('MISSING_RESOLVER_FILE')).toBe(true);
        expect(codes.has('RESOLVER_FILE_COUNT_DRIFT')).toBe(true);
    });

    it('detects untracked operations from GraphQL introspection JSON and honors exclusion pattern', () => {
        const introspectionPayload: IntrospectionSchemaPayload = {
            data: {
                __schema: {
                    queryType: { name: 'Query' },
                    mutationType: { name: 'Mutation' },
                    subscriptionType: { name: 'Subscription' },
                    types: [
                        {
                            name: 'Query',
                            fields: [
                                { name: '__schema' },
                                { name: 'TrackedQuery' },
                                { name: 'ShadowAdminQuery' },
                                { name: 'MJUsersByID' },
                            ],
                        },
                        {
                            name: 'Mutation',
                            fields: [{ name: 'TrackedMutation' }],
                        },
                        {
                            name: 'Subscription',
                            fields: [{ name: 'TrackedSub' }],
                        },
                    ],
                },
            },
        };

        const schemaOps = ExtractOperationsFromIntrospection(introspectionPayload);
        expect(schemaOps).toHaveLength(5);

        const manifest: ResolverCoverageManifest = {
            schemaVersion: 1,
            resolverDirectory: 'packages/MJServer/src/resolvers',
            resolverFileCount: 1,
            operationCount: 3,
            operations: {
                TrackedQuery: { resolverFile: 'OneResolver.ts', kind: 'Query', itTestIds: ['IT-MJ-0351'], authNegativeCovered: true },
                TrackedMutation: { resolverFile: 'OneResolver.ts', kind: 'Mutation', itTestIds: ['IT-MJ-0351'], authNegativeCovered: true },
                TrackedSub: { resolverFile: 'OneResolver.ts', kind: 'Subscription', itTestIds: ['IT-MJ-0352'], authNegativeCovered: true },
            },
        };
        const sourceOps: ResolverOperationRecord[] = [
            { ResolverFile: 'OneResolver.ts', OperationName: 'TrackedQuery', Kind: 'Query', MethodName: 'TrackedQuery', HasPublicDirective: false, HasRequireSystemUserDirective: false },
            { ResolverFile: 'OneResolver.ts', OperationName: 'TrackedMutation', Kind: 'Mutation', MethodName: 'TrackedMutation', HasPublicDirective: false, HasRequireSystemUserDirective: false },
            { ResolverFile: 'OneResolver.ts', OperationName: 'TrackedSub', Kind: 'Subscription', MethodName: 'TrackedSub', HasPublicDirective: false, HasRequireSystemUserDirective: false },
        ];

        const strictResult = EvaluateResolverCoverage({
            ResolverFiles: ['OneResolver.ts'],
            Operations: sourceOps,
            Manifest: manifest,
            IntrospectionOps: schemaOps,
        });
        expect(strictResult.Ok).toBe(false);
        expect(strictResult.Violations.filter((v) => v.Code === 'UNTRACKED_SCHEMA_OPERATION')).toHaveLength(2);

        const filteredResult = EvaluateResolverCoverage({
            ResolverFiles: ['OneResolver.ts'],
            Operations: sourceOps,
            Manifest: manifest,
            IntrospectionOps: schemaOps,
            ExcludeSchemaPattern: /^MJ|^Shadow/,
        });
        expect(filteredResult.Ok).toBe(true);
        expect(filteredResult.SchemaOperationCount).toBe(3);
    });
});
