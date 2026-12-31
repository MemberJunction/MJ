/**
 * Static compliance guard for Remote Operation external surface governance.
 *
 * Enforces two non-negotiable security invariants across BOTH declarative `metadata/remote-operations/`
 * JSON definitions AND TypeScript `BaseRemotableOperation` subclasses across `packages/`:
 *  1. No operation with `ExposureTier !== 'Internal'` (`AuthenticatedExternal` or `PublicAnonymous`)
 *     may declare generic data-access passthrough parameters (`EntityName`, `ExtraFilter`, `SQL`,
 *     `SqlQuery`, `WhereClause`, `QueryText`, `ViewID`, `ViewName`, `TableName`, `SchemaName`) in
 *     its input type — preventing external operations from re-exposing generic `RunView` / SQL execution.
 *  2. Unconditionally internal framework operations (`MJ.SaveEntityGraph`) and `Admin` /
 *     `RequiresSystemUser` operations can never be declared `PublicAnonymous` or external in metadata.
 *
 * Uses the TypeScript Compiler API (`ts.createSourceFile`) to evaluate each class declaration and
 * its resolved input type independently so multi-operation files and alias types such as
 * `Record<string, never>` never bleed across declarations.
 *
 * Wired into `.github/scripts/check-guards.sh` (`npm run check:guards`).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const PACKAGES_DIR = path.join(REPO_ROOT, 'packages');
const METADATA_REMOTE_OPS_DIR = path.join(REPO_ROOT, 'metadata', 'remote-operations');

/** Input field names forbidden on any Remote Operation whose `ExposureTier !== 'Internal'`. */
export const FORBIDDEN_EXTERNAL_INPUT_FIELDS: ReadonlySet<string> = new Set([
    'EntityName',
    'ExtraFilter',
    'SQL',
    'SqlQuery',
    'WhereClause',
    'QueryText',
    'ViewID',
    'ViewName',
    'TableName',
    'SchemaName',
]);

/** Operations that must NEVER declare an external ExposureTier in metadata or code. */
const UNCONDITIONALLY_INTERNAL_OPERATIONS: ReadonlySet<string> = new Set([
    'mj.saveentitygraph',
    'exceladdin.evaluatecustomfunction',
    'recordcomparison.compare',
    'graph.findpath',
]);

/** Directories skipped while scanning `packages/` for TypeScript source files. */
const SKIPPED_DIR_NAMES: ReadonlySet<string> = new Set([
    'node_modules',
    'dist',
    'out',
    '.turbo',
    'coverage',
    '__tests__',
]);

export interface RemoteOpSurfaceViolation {
    Source: string;
    OperationKey: string;
    Rule: string;
    Detail: string;
}

export interface RemoteOpMetadataFieldsLike {
    OperationKey?: string;
    ExposureTier?: string | null;
    SideEffectClass?: string | null;
    RequiresSystemUser?: boolean | null;
    InputTypeName?: string | null;
    InputTypeDefinition?: string | null;
}

/** Collects property names directly declared by a TypeScript `TypeNode` (handles object literals, intersections, and named aliases). */
function collectTypeNodeFields(
    node: ts.TypeNode,
    namedDecls: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
    visited: Set<string>,
    out: Set<string>,
): void {
    if (ts.isTypeLiteralNode(node)) {
        for (const member of node.members) {
            if ((ts.isPropertySignature(member) || ts.isMethodSignature(member)) && member.name) {
                const name = getPropertyNameText(member.name);
                if (name) out.add(name);
            }
        }
        return;
    }
    if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node)) {
        for (const part of node.types) {
            collectTypeNodeFields(part, namedDecls, visited, out);
        }
        return;
    }
    if (ts.isParenthesizedTypeNode(node)) {
        collectTypeNodeFields(node.type, namedDecls, visited, out);
        return;
    }
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
        const refName = node.typeName.text;
        // Utility types like Record<string, never> carry no named passthrough fields.
        if (refName === 'Record' || refName === 'Partial' || refName === 'Required' || refName === 'Readonly') {
            if (refName !== 'Record' && node.typeArguments && node.typeArguments.length > 0) {
                collectTypeNodeFields(node.typeArguments[0], namedDecls, visited, out);
            }
            return;
        }
        if (refName === 'Pick' || refName === 'Omit') {
            if (node.typeArguments && node.typeArguments.length > 0) {
                const sourceFields = new Set<string>();
                collectTypeNodeFields(node.typeArguments[0], namedDecls, new Set(visited), sourceFields);
                const keySet = node.typeArguments.length >= 2
                    ? extractLiteralStringUnion(node.typeArguments[1], namedDecls, new Set<string>())
                    : null;
                if (keySet) {
                    for (const field of sourceFields) {
                        if (refName === 'Pick' ? keySet.has(field) : !keySet.has(field)) {
                            out.add(field);
                        }
                    }
                } else {
                    for (const field of sourceFields) {
                        out.add(field);
                    }
                }
            }
            return;
        }
        collectNamedTypeFields(refName, namedDecls, visited, out);
    }
}

/** Extracts a finite set of string-literal property keys from a `Pick`/`Omit` key type node, or `null` if non-literal. */
function extractLiteralStringUnion(
    node: ts.TypeNode,
    namedDecls: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
    visited: Set<string>,
): Set<string> | null {
    if (ts.isParenthesizedTypeNode(node)) {
        return extractLiteralStringUnion(node.type, namedDecls, visited);
    }
    if (ts.isLiteralTypeNode(node) && (ts.isStringLiteral(node.literal) || ts.isNoSubstitutionTemplateLiteral(node.literal))) {
        return new Set([node.literal.text]);
    }
    if (ts.isUnionTypeNode(node)) {
        const result = new Set<string>();
        for (const member of node.types) {
            const sub = extractLiteralStringUnion(member, namedDecls, new Set(visited));
            if (!sub) return null;
            for (const item of sub) result.add(item);
        }
        return result;
    }
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
        const name = node.typeName.text;
        if (visited.has(name)) return null;
        visited.add(name);
        const decl = namedDecls.get(name);
        if (decl && ts.isTypeAliasDeclaration(decl)) {
            return extractLiteralStringUnion(decl.type, namedDecls, visited);
        }
    }
    return null;
}

function getPropertyNameText(name: ts.PropertyName): string | null {
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
        return name.text;
    }
    return null;
}

function collectNamedTypeFields(
    typeName: string,
    namedDecls: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
    visited: Set<string>,
    out: Set<string>,
): void {
    if (visited.has(typeName)) {
        return;
    }
    visited.add(typeName);
    const decl = namedDecls.get(typeName);
    if (!decl) {
        return;
    }
    if (ts.isInterfaceDeclaration(decl)) {
        if (decl.heritageClauses) {
            for (const clause of decl.heritageClauses) {
                for (const expr of clause.types) {
                    if (ts.isIdentifier(expr.expression)) {
                        collectNamedTypeFields(expr.expression.text, namedDecls, visited, out);
                    }
                }
            }
        }
        for (const member of decl.members) {
            if ((ts.isPropertySignature(member) || ts.isMethodSignature(member)) && member.name) {
                const name = getPropertyNameText(member.name);
                if (name) out.add(name);
            }
        }
        return;
    }
    collectTypeNodeFields(decl.type, namedDecls, visited, out);
}

/** Builds a lookup of every top-level `interface` and `type` declaration in a parsed TypeScript file. */
function indexNamedTypeDeclarations(sf: ts.SourceFile): Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration> {
    const map = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
    const visit = (node: ts.Node): void => {
        if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
            map.set(node.name.text, node);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return map;
}

/**
 * Extracts declared field names for `targetTypeName` (or all top-level type declarations if omitted)
 * using the TypeScript Compiler API so `Record<string, never>` and sibling types never bleed.
 */
export function ExtractInputFieldNames(typeDefinition: string, targetTypeName?: string | null): string[] {
    if (!typeDefinition || !typeDefinition.trim()) {
        return [];
    }
    const sf = ts.createSourceFile('input_type.ts', typeDefinition, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const namedDecls = indexNamedTypeDeclarations(sf);
    const fields = new Set<string>();
    const cleanTarget = targetTypeName?.trim().replace(/\[\]$/, '').trim();

    if (cleanTarget) {
        if (namedDecls.has(cleanTarget)) {
            collectNamedTypeFields(cleanTarget, namedDecls, new Set<string>(), fields);
        }
        return [...fields];
    }

    for (const name of namedDecls.keys()) {
        collectNamedTypeFields(name, namedDecls, new Set<string>(), fields);
    }
    return [...fields];
}

/** Extracts a string literal value from a TS expression (unwrapping `as const`, parens, and simple literals). */
function readStringLiteralExpr(expr: ts.Expression | undefined): string | null {
    if (!expr) return null;
    if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isParenthesizedExpression(expr)) {
        return readStringLiteralExpr(expr.expression);
    }
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        return expr.text;
    }
    return null;
}

/** Extracts the `@RegisterClass(BaseRemotableOperation, 'Key')` key from a class declaration, if present. */
function readRegisterClassOperationKey(cls: ts.ClassDeclaration): string | null {
    const decorators = ts.canHaveDecorators(cls) ? ts.getDecorators(cls) : undefined;
    if (!decorators) return null;
    for (const dec of decorators) {
        if (!ts.isCallExpression(dec.expression)) continue;
        const callee = dec.expression.expression;
        if (!ts.isIdentifier(callee) || callee.text !== 'RegisterClass') continue;
        const args = dec.expression.arguments;
        if (args.length < 2) continue;
        const baseArg = args[0];
        if (!ts.isIdentifier(baseArg) || baseArg.text !== 'BaseRemotableOperation') continue;
        const keyLit = readStringLiteralExpr(args[1]);
        if (keyLit) return keyLit.trim();
    }
    return null;
}

/** Validates one declarative `MJ: Remote Operations` metadata record for external surface compliance. */
export function CheckExternalRemoteOpMetadataRecord(
    sourcePath: string,
    fields: RemoteOpMetadataFieldsLike,
): RemoteOpSurfaceViolation[] {
    const violations: RemoteOpSurfaceViolation[] = [];
    const opKey = (fields.OperationKey ?? '').trim();
    const tier = (fields.ExposureTier ?? 'Internal').trim();
    if (!opKey || tier === 'Internal') {
        return violations;
    }

    if (UNCONDITIONALLY_INTERNAL_OPERATIONS.has(opKey.toLowerCase())) {
        violations.push({
            Source: sourcePath,
            OperationKey: opKey,
            Rule: 'UNCONDITIONALLY_INTERNAL',
            Detail: `Operation '${opKey}' must remain ExposureTier='Internal' (found '${tier}').`,
        });
    }

    if (tier === 'PublicAnonymous' && fields.SideEffectClass === 'Admin') {
        violations.push({
            Source: sourcePath,
            OperationKey: opKey,
            Rule: 'PUBLIC_ANONYMOUS_ADMIN_FORBIDDEN',
            Detail: `PublicAnonymous operation '${opKey}' cannot declare SideEffectClass='Admin'.`,
        });
    }

    if (tier === 'PublicAnonymous' && fields.RequiresSystemUser === true) {
        violations.push({
            Source: sourcePath,
            OperationKey: opKey,
            Rule: 'PUBLIC_ANONYMOUS_SYSTEM_USER_FORBIDDEN',
            Detail: `PublicAnonymous operation '${opKey}' cannot declare RequiresSystemUser=true.`,
        });
    }

    if (fields.InputTypeDefinition) {
        const inputFields = ExtractInputFieldNames(fields.InputTypeDefinition, fields.InputTypeName);
        const lowerSet = new Set(inputFields.map((f) => f.toLowerCase()));
        for (const forbidden of FORBIDDEN_EXTERNAL_INPUT_FIELDS) {
            if (lowerSet.has(forbidden.toLowerCase())) {
                violations.push({
                    Source: sourcePath,
                    OperationKey: opKey,
                    Rule: 'FORBIDDEN_EXTERNAL_PASSTHROUGH_FIELD',
                    Detail: `External operation '${opKey}' (${tier}) declares forbidden generic passthrough input field '${forbidden}'.`,
                });
            }
        }
    }

    return violations;
}

/**
 * Validates every `BaseRemotableOperation` class declaration in a TypeScript source file independently
 * using the TypeScript Compiler API so multi-operation files and utility aliases never cross-contaminate.
 */
export function CheckExternalRemoteOpSourceText(
    sourcePath: string,
    sourceText: string,
): RemoteOpSurfaceViolation[] {
    const violations: RemoteOpSurfaceViolation[] = [];
    if (!sourceText.includes('AuthenticatedExternal') && !sourceText.includes('PublicAnonymous')) {
        return violations;
    }

    const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const namedDecls = indexNamedTypeDeclarations(sf);

    const inspectClass = (cls: ts.ClassDeclaration): void => {
        let declaredTier: string | null = null;
        let opKeyFromProp: string | null = null;

        for (const member of cls.members) {
            if (ts.isPropertyDeclaration(member) && member.name) {
                const propName = getPropertyNameText(member.name);
                if (propName === 'ExposureTier') {
                    declaredTier = readStringLiteralExpr(member.initializer);
                } else if (propName === 'OperationKey') {
                    opKeyFromProp = readStringLiteralExpr(member.initializer);
                }
            } else if (ts.isGetAccessorDeclaration(member) && member.name) {
                const propName = getPropertyNameText(member.name);
                if (propName === 'ExposureTier' && member.body) {
                    for (const stmt of member.body.statements) {
                        if (ts.isReturnStatement(stmt)) {
                            declaredTier = readStringLiteralExpr(stmt.expression);
                        }
                    }
                }
            }
        }

        if (declaredTier !== 'AuthenticatedExternal' && declaredTier !== 'PublicAnonymous') {
            return;
        }

        const opKey =
            readRegisterClassOperationKey(cls) ??
            opKeyFromProp?.trim() ??
            cls.name?.text ??
            sourcePath;

        if (UNCONDITIONALLY_INTERNAL_OPERATIONS.has(opKey.toLowerCase())) {
            violations.push({
                Source: sourcePath,
                OperationKey: opKey,
                Rule: 'UNCONDITIONALLY_INTERNAL',
                Detail: `Source file '${sourcePath}' exposes unconditionally internal operation '${opKey}' at ExposureTier='${declaredTier}'.`,
            });
        }

        // Inspect ONLY this class's own heritage clause `<TInput, ...>` type argument.
        const extendsClause = cls.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
        const baseType = extendsClause?.types[0];
        const firstTypeArg = baseType?.typeArguments?.[0];
        if (firstTypeArg) {
            const fields = new Set<string>();
            collectTypeNodeFields(firstTypeArg, namedDecls, new Set<string>(), fields);
            const lowerSet = new Set([...fields].map((f) => f.toLowerCase()));
            const typeLabel = firstTypeArg.getText(sf);
            for (const forbidden of FORBIDDEN_EXTERNAL_INPUT_FIELDS) {
                if (lowerSet.has(forbidden.toLowerCase())) {
                    violations.push({
                        Source: sourcePath,
                        OperationKey: opKey,
                        Rule: 'FORBIDDEN_EXTERNAL_PASSTHROUGH_FIELD',
                        Detail: `External operation '${opKey}' (${declaredTier}) in '${sourcePath}' accepts forbidden passthrough field '${forbidden}' in '${typeLabel}'.`,
                    });
                }
            }
        }
    };

    const visit = (node: ts.Node): void => {
        if (ts.isClassDeclaration(node)) {
            inspectClass(node);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);

    return violations;
}

function walkTsFiles(dir: string, out: string[]): void {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (!SKIPPED_DIR_NAMES.has(entry.name)) {
                walkTsFiles(full, out);
            }
        } else if (
            entry.isFile() &&
            full.endsWith('.ts') &&
            !full.endsWith('.d.ts') &&
            !full.endsWith('.test.ts') &&
            !full.endsWith('.spec.ts')
        ) {
            out.push(full);
        }
    }
}

describe('RemoteOperationSurfaceCompliance', () => {
    describe('guard enforcement self-tests', () => {
        it('rejects an external operation declaring ExtraFilter or EntityName passthrough parameters in metadata', () => {
            const violations = CheckExternalRemoteOpMetadataRecord('synthetic.json', {
                OperationKey: 'Portal.SearchAnything',
                ExposureTier: 'AuthenticatedExternal',
                SideEffectClass: 'Read',
                InputTypeName: 'SearchAnythingInput',
                InputTypeDefinition: `export interface SearchAnythingInput {\n    EntityName: string;\n    ExtraFilter?: string;\n}`,
            });
            expect(violations.map((v) => v.Rule)).toEqual([
                'FORBIDDEN_EXTERNAL_PASSTHROUGH_FIELD',
                'FORBIDDEN_EXTERNAL_PASSTHROUGH_FIELD',
            ]);
            expect(violations.some((v) => v.Detail.includes('EntityName'))).toBe(true);
            expect(violations.some((v) => v.Detail.includes('ExtraFilter'))).toBe(true);
        });

        it('rejects an external operation declaring SQL passthrough in TypeScript source', () => {
            const syntheticSource = `
                export interface RunArbitraryInput {
                    SQL: string;
                    WhereClause?: string;
                }
                @RegisterClass(BaseRemotableOperation, 'Portal.RunSql')
                export class RunSqlOp extends BaseRemotableOperation<RunArbitraryInput, unknown> {
                    public readonly OperationKey = 'Portal.RunSql';
                    public readonly ExposureTier = 'AuthenticatedExternal' as const;
                }
            `;
            const violations = CheckExternalRemoteOpSourceText('synthetic/RunSqlOp.ts', syntheticSource);
            expect(violations).toHaveLength(2);
            expect(violations.every((v) => v.Rule === 'FORBIDDEN_EXTERNAL_PASSTHROUGH_FIELD')).toBe(true);
        });

        it('evaluates each class independently in multi-operation files without bleeding Internal inputs onto External classes', () => {
            const multiOpSource = `
                export interface InternalQueryInput {
                    EntityName: string;
                    ExtraFilter?: string;
                }
                export interface ExternalProfileInput {
                    IncludeAvatar?: boolean;
                }
                @RegisterClass(BaseRemotableOperation, 'Internal.Search')
                export class InternalSearchOp extends BaseRemotableOperation<InternalQueryInput, unknown> {
                    public readonly OperationKey = 'Internal.Search';
                    public readonly ExposureTier = 'Internal' as const;
                }
                @RegisterClass(BaseRemotableOperation, 'Portal.Profile')
                export class ExternalProfileOp extends BaseRemotableOperation<ExternalProfileInput, unknown> {
                    public readonly OperationKey = 'Portal.Profile';
                    public readonly ExposureTier = 'AuthenticatedExternal' as const;
                }
            `;
            expect(CheckExternalRemoteOpSourceText('synthetic/MultiOp.ts', multiOpSource)).toEqual([]);
        });

        it('evaluates Pick<T, K> and Omit<T, K> utility types accurately without false violations (M20)', () => {
            const utilitySource = `
                export interface FullInternalInput {
                    EntityName: string;
                    ExtraFilter?: string;
                    DisplayName: string;
                    Limit?: number;
                }
                export type SafePickedInput = Pick<FullInternalInput, 'DisplayName' | 'Limit'>;
                export type SafeDisplayKey = 'DisplayName';
                export type OverlappingPickKeys = SafeDisplayKey | SafeDisplayKey | 'Limit';
                export type SafeOmittedInput = Omit<FullInternalInput, 'EntityName' | 'ExtraFilter'>;
                export type SafeOverlappingPickInput = Pick<FullInternalInput, OverlappingPickKeys>;
                export type UnsafePickedInput = Pick<FullInternalInput, 'EntityName'>;

                @RegisterClass(BaseRemotableOperation, 'Portal.SafePick')
                export class SafePickOp extends BaseRemotableOperation<SafePickedInput, unknown> {
                    public readonly OperationKey = 'Portal.SafePick';
                    public readonly ExposureTier = 'AuthenticatedExternal' as const;
                }
                @RegisterClass(BaseRemotableOperation, 'Portal.SafeOverlapPick')
                export class SafeOverlapPickOp extends BaseRemotableOperation<SafeOverlappingPickInput, unknown> {
                    public readonly OperationKey = 'Portal.SafeOverlapPick';
                    public readonly ExposureTier = 'AuthenticatedExternal' as const;
                }
                @RegisterClass(BaseRemotableOperation, 'Portal.SafeOmit')
                export class SafeOmitOp extends BaseRemotableOperation<SafeOmittedInput, unknown> {
                    public readonly OperationKey = 'Portal.SafeOmit';
                    public readonly ExposureTier = 'AuthenticatedExternal' as const;
                }
                @RegisterClass(BaseRemotableOperation, 'Portal.UnsafePick')
                export class UnsafePickOp extends BaseRemotableOperation<UnsafePickedInput, unknown> {
                    public readonly OperationKey = 'Portal.UnsafePick';
                    public readonly ExposureTier = 'AuthenticatedExternal' as const;
                }
            `;
            const violations = CheckExternalRemoteOpSourceText('synthetic/UtilityTypes.ts', utilitySource);
            expect(violations).toHaveLength(1);
            expect(violations[0].OperationKey).toBe('Portal.UnsafePick');
            expect(violations[0].Detail).toContain('EntityName');
        });

        it('does not bleed sibling output interfaces into Record<string, never> empty input aliases', () => {
            const emptyAliasSource = `
                export type UserProfileGetMeInput = Record<string, never>;
                export interface UserProfileGetMeOutput {
                    EntityName?: string;
                    TableName?: string;
                }
                @RegisterClass(BaseRemotableOperation, 'UserProfile.GetMe')
                export class UserProfileGetMeOp extends BaseRemotableOperation<UserProfileGetMeInput, UserProfileGetMeOutput> {
                    public readonly OperationKey = 'UserProfile.GetMe';
                    public readonly ExposureTier = 'AuthenticatedExternal' as const;
                }
            `;
            expect(ExtractInputFieldNames(emptyAliasSource, 'UserProfileGetMeInput')).toEqual([]);
            expect(CheckExternalRemoteOpSourceText('synthetic/EmptyAlias.ts', emptyAliasSource)).toEqual([]);
        });

        it('rejects widening unconditionally internal operations (e.g. MJ.SaveEntityGraph) to external exposure', () => {
            const violations = CheckExternalRemoteOpMetadataRecord('synthetic.json', {
                OperationKey: 'MJ.SaveEntityGraph',
                ExposureTier: 'AuthenticatedExternal',
                SideEffectClass: 'Write',
            });
            expect(violations).toHaveLength(1);
            expect(violations[0].Rule).toBe('UNCONDITIONALLY_INTERNAL');
        });

        it('rejects PublicAnonymous operations declaring Admin side effects or RequiresSystemUser', () => {
            const violations = CheckExternalRemoteOpMetadataRecord('synthetic.json', {
                OperationKey: 'Portal.DangerousPublic',
                ExposureTier: 'PublicAnonymous',
                SideEffectClass: 'Admin',
                RequiresSystemUser: true,
            });
            expect(violations.map((v) => v.Rule)).toEqual([
                'PUBLIC_ANONYMOUS_ADMIN_FORBIDDEN',
                'PUBLIC_ANONYMOUS_SYSTEM_USER_FORBIDDEN',
            ]);
        });

        it('allows clean external operations with narrow non-passthrough parameters', () => {
            const violations = CheckExternalRemoteOpMetadataRecord('synthetic.json', {
                OperationKey: 'UserSettings.GetMine',
                ExposureTier: 'AuthenticatedExternal',
                SideEffectClass: 'Read',
                InputTypeName: 'UserSettingsGetMineInput',
                InputTypeDefinition: `export interface UserSettingsGetMineInput {\n    Keys?: string[];\n    KeyPrefix?: string;\n}`,
            });
            expect(violations).toEqual([]);
        });
    });

    describe('repository compliance scan', () => {
        it('has zero external-surface violations across metadata/remote-operations/*.json', () => {
            const violations: RemoteOpSurfaceViolation[] = [];
            if (fs.existsSync(METADATA_REMOTE_OPS_DIR)) {
                const jsonFiles = fs
                    .readdirSync(METADATA_REMOTE_OPS_DIR)
                    .filter((f) => f.endsWith('.json') && f !== '.mj-sync.json')
                    .sort();

                for (const file of jsonFiles) {
                    const fullPath = path.join(METADATA_REMOTE_OPS_DIR, file);
                    const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Array<{
                        fields?: RemoteOpMetadataFieldsLike;
                    }>;
                    if (!Array.isArray(parsed)) continue;
                    for (const row of parsed) {
                        if (!row?.fields) continue;
                        const fields: RemoteOpMetadataFieldsLike = { ...row.fields };
                        if (typeof fields.InputTypeDefinition === 'string' && fields.InputTypeDefinition.startsWith('@file:')) {
                            const refPath = path.resolve(METADATA_REMOTE_OPS_DIR, fields.InputTypeDefinition.slice('@file:'.length));
                            if (fs.existsSync(refPath)) {
                                fields.InputTypeDefinition = fs.readFileSync(refPath, 'utf8');
                            }
                        }
                        violations.push(...CheckExternalRemoteOpMetadataRecord(path.relative(REPO_ROOT, fullPath), fields));
                    }
                }
            }
            expect(violations).toEqual([]);
        });

        it('has zero external-surface violations across TypeScript Remote Operation classes in packages/', () => {
            const tsFiles: string[] = [];
            walkTsFiles(PACKAGES_DIR, tsFiles);
            const violations: RemoteOpSurfaceViolation[] = [];
            for (const fullPath of tsFiles) {
                const text = fs.readFileSync(fullPath, 'utf8');
                violations.push(...CheckExternalRemoteOpSourceText(path.relative(REPO_ROOT, fullPath), text));
            }
            expect(violations).toEqual([]);
        });
    });
});
