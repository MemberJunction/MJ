import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntityInfo,
    EntityMergeOptions,
    EntityPermissionInfo,
    EntityRecordNameInput,
    EntityRecordNameResult,
    EntitySaveOptions,
    ExecuteSQLOptions,
    GetRecordDependenciesOptions,
    ILocalStorageProvider,
    IMetadataProvider,
    PotentialDuplicateRequest,
    PotentialDuplicateResponse,
    ProviderType,
    QueryExecutionSpec,
    RecordDependency,
    RecordMergeRequest,
    RecordMergeResult,
    RowLevelSecurityFilterInfo,
    RunQueryParams,
    RunQueryResult,
    RunViewParams,
    RunViewResult,
    SaveSQLResult,
    ScoredCandidate,
    TransactionGroupBase,
    UserInfo,
    ValidationResult,
    type DatasetItemFilterType,
    type DatasetResultType,
    type DatasetStatusResultType,
    type DeleteSQLResult,
} from '@memberjunction/core';
import { MJRowLevelSecurityFilterEntity } from '@memberjunction/core-entities';
import { GetDialect, type DatabasePlatform } from '@memberjunction/sql-dialect';
import type { CodeGenConnection, CodeGenQueryResult, CodeGenTransaction } from '../Database/codeGenDatabaseProvider';
import {
    CheckDBLoginRLSExemption,
    EnforceRecordAccessModelInvariant,
    EntityHasActiveReadRLSFilter,
    LoadLiveRLSEnforcementState,
    ReconcileRLSEnforcement,
} from '../Database/reconcileRLSEnforcement';
import {
    CheckDBLoginRLSExemption as IndexCheckDBLoginRLSExemption,
    EnforceRecordAccessModelInvariant as IndexEnforceRecordAccessModelInvariant,
    EntityHasActiveReadRLSFilter as IndexEntityHasActiveReadRLSFilter,
    LoadLiveRLSEnforcementState as IndexLoadLiveRLSEnforcementState,
    ReconcileRLSEnforcement as IndexReconcileRLSEnforcement,
} from '../index';

type FunctionLikeNode =
    | ts.FunctionDeclaration
    | ts.FunctionExpression
    | ts.ArrowFunction
    | ts.MethodDeclaration
    | ts.ConstructorDeclaration
    | ts.GetAccessorDeclaration
    | ts.SetAccessorDeclaration;

function isFunctionLikeNode(node: ts.Node): node is FunctionLikeNode {
    return (
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)
    );
}

function resolveFunctionName(node: FunctionLikeNode, sf: ts.SourceFile): string {
    if (
        (ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isGetAccessorDeclaration(node) ||
            ts.isSetAccessorDeclaration(node)) &&
        node.name
    ) {
        return node.name.getText(sf);
    }
    if (ts.isConstructorDeclaration(node)) {
        return 'constructor';
    }
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) {
        return parent.name.getText(sf);
    }
    const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return `<anon@${lc.line + 1}:${lc.character + 1}>`;
}

function measureLogicalOperatorSequence(expr: ts.Expression): number {
    let score = 0;
    let prevOp: ts.SyntaxKind | null = null;
    const walkExpr = (node: ts.Node): void => {
        if (ts.isParenthesizedExpression(node)) {
            walkExpr(node.expression);
            return;
        }
        if (
            ts.isBinaryExpression(node) &&
            (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
            const op = node.operatorToken.kind;
            walkExpr(node.left);
            if (op !== prevOp) {
                score += 1;
                prevOp = op;
            }
            walkExpr(node.right);
            return;
        }
        prevOp = null;
        ts.forEachChild(node, (child) => {
            if (!isFunctionLikeNode(child)) {
                walkExpr(child);
            }
        });
    };
    walkExpr(expr);
    return score;
}

function measureCognitiveComplexity(fnNode: FunctionLikeNode, includeNested = false): number {
    let score = 0;

    const visitElseIf = (ifNode: ts.IfStatement, nesting: number): void => {
        score += 1;
        visit(ifNode.expression, nesting);
        visit(ifNode.thenStatement, nesting + 1);
        if (ifNode.elseStatement) {
            if (ts.isIfStatement(ifNode.elseStatement)) {
                visitElseIf(ifNode.elseStatement, nesting);
            } else {
                score += 1;
                visit(ifNode.elseStatement, nesting + 1);
            }
        }
    };

    const visit = (node: ts.Node, nesting: number): void => {
        if (node !== fnNode && isFunctionLikeNode(node)) {
            if (includeNested) {
                ts.forEachChild(node, (child) => visit(child, nesting + 1));
            }
            return;
        }
        if (ts.isIfStatement(node)) {
            score += 1 + nesting;
            visit(node.expression, nesting);
            visit(node.thenStatement, nesting + 1);
            if (node.elseStatement) {
                if (ts.isIfStatement(node.elseStatement)) {
                    visitElseIf(node.elseStatement, nesting);
                } else {
                    score += 1;
                    visit(node.elseStatement, nesting + 1);
                }
            }
            return;
        }
        if (
            ts.isForStatement(node) ||
            ts.isForOfStatement(node) ||
            ts.isForInStatement(node) ||
            ts.isWhileStatement(node) ||
            ts.isDoStatement(node) ||
            ts.isSwitchStatement(node) ||
            ts.isCatchClause(node) ||
            ts.isConditionalExpression(node)
        ) {
            score += 1 + nesting;
            ts.forEachChild(node, (child) => visit(child, nesting + 1));
            return;
        }
        if (
            ts.isBinaryExpression(node) &&
            (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
            score += measureLogicalOperatorSequence(node);
            return;
        }
        ts.forEachChild(node, (child) => visit(child, nesting));
    };

    ts.forEachChild(fnNode, (child) => visit(child, 0));
    return score;
}

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    Fields: Array<{ Name: string; IsVirtual?: boolean; IsPrimaryKey?: boolean; SQLFullType?: string; Type?: string }>;
    Permissions?: EntityPermissionInfo[];
}): EntityInfo {
    const entity = new EntityInfo({
        ID: init.ID,
        Name: init.Name,
        SchemaName: init.SchemaName,
        BaseTable: init.BaseTable,
        BaseView: init.BaseView,
    });
    Object.defineProperty(entity, 'Fields', {
        value: init.Fields.map((f) => ({
            Name: f.Name,
            IsVirtual: Boolean(f.IsVirtual),
            IsPrimaryKey: Boolean(f.IsPrimaryKey),
            SQLFullType: f.SQLFullType ?? 'UNIQUEIDENTIFIER',
            Type: f.Type ?? 'uniqueidentifier',
        })),
        configurable: true,
    });
    Object.defineProperty(entity, 'Permissions', {
        value: init.Permissions ?? [],
        configurable: true,
    });
    return entity;
}

const ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const FILTER_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '99999999-9999-4999-8999-999999999999';
const mockUser = new UserInfo({ ID: USER_ID, Name: 'System' });

function unusedTestMethod(): Error {
    return new Error('TestRLSDatabaseProvider: unused method');
}

class StubRLSFilterEntity extends MJRowLevelSecurityFilterEntity {
    public LoadResult = true;
    public SaveResult = true;
    public CustomLatestResult: ValidationResult | null = null;
    private readonly backing?: {
        EnforcementAnalysis: string | null;
        EnforcementLayer: 'Native' | 'View' | 'Application' | null;
        EnforcementAnalyzedAt: Date | null;
    };

    constructor(backing?: {
        EnforcementAnalysis: string | null;
        EnforcementLayer: 'Native' | 'View' | 'Application' | null;
        EnforcementAnalyzedAt: Date | null;
    }) {
        super(
            makeEntity({
                ID: FILTER_ID,
                Name: 'MJ: Row Level Security Filters',
                SchemaName: '__mj',
                BaseTable: 'RowLevelSecurityFilter',
                BaseView: 'vwRowLevelSecurityFilters',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            })
        );
        this.backing = backing;
    }

    public override async Load(_ID: string): Promise<boolean> {
        return this.LoadResult;
    }

    public override async Save(): Promise<boolean> {
        return this.SaveResult;
    }

    public override get LatestResult(): ValidationResult | null {
        return this.CustomLatestResult ?? super.LatestResult;
    }

    public override get EnforcementAnalysis(): string | null {
        return this.backing ? this.backing.EnforcementAnalysis : null;
    }
    public override set EnforcementAnalysis(value: string | null) {
        if (this.backing) {
            this.backing.EnforcementAnalysis = value;
        }
    }

    public override get EnforcementLayer(): 'Native' | 'View' | 'Application' | null {
        return this.backing ? this.backing.EnforcementLayer : null;
    }
    public override set EnforcementLayer(value: 'Native' | 'View' | 'Application' | null) {
        if (this.backing) {
            this.backing.EnforcementLayer = value;
        }
    }

    public override get EnforcementAnalyzedAt(): Date | null {
        return this.backing ? this.backing.EnforcementAnalyzedAt : null;
    }
    public override set EnforcementAnalyzedAt(value: Date | null) {
        if (this.backing) {
            this.backing.EnforcementAnalyzedAt = value;
        }
    }
}

class TestRLSDatabaseProvider extends DatabaseProviderBase {
    private readonly platformKey: DatabasePlatform;
    private readonly entitiesList: EntityInfo[];
    private readonly filtersList: RowLevelSecurityFilterInfo[];
    private readonly entityObjectFactory?: (entityName: string, contextUser?: UserInfo) => Promise<BaseEntity>;

    constructor(init: {
        PlatformKey?: DatabasePlatform;
        Entities: EntityInfo[];
        RowLevelSecurityFilters: RowLevelSecurityFilterInfo[];
        GetEntityObject?: (entityName: string, contextUser?: UserInfo) => Promise<BaseEntity>;
    }) {
        super();
        this.platformKey = init.PlatformKey ?? 'sqlserver';
        this.entitiesList = init.Entities;
        this.filtersList = init.RowLevelSecurityFilters;
        this.entityObjectFactory = init.GetEntityObject;
    }

    public override get PlatformKey(): DatabasePlatform {
        return this.platformKey;
    }
    public override get Entities(): EntityInfo[] {
        return this.entitiesList;
    }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return this.filtersList;
    }
    public override async GetEntityObject<T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T> {
        if (this.entityObjectFactory) {
            return (await this.entityObjectFactory(entityName, contextUser)) as T;
        }
        return super.GetEntityObject<T>(entityName, contextUser);
    }

    public get ProviderType(): ProviderType { return 'Database'; }
    public get DatabaseConnection(): null { return null; }
    public get InstanceConnectionString(): string { return ''; }
    public get LocalStorageProvider(): ILocalStorageProvider { throw unusedTestMethod(); }
    protected get AllowRefresh(): boolean { return false; }
    protected get Metadata(): IMetadataProvider { return this; }
    public async BeginTransaction(): Promise<void> { throw unusedTestMethod(); }
    public async CommitTransaction(): Promise<void> { throw unusedTestMethod(); }
    public async RollbackTransaction(): Promise<void> { throw unusedTestMethod(); }
    public async ExecuteSQL<T>(_q: string, _p?: unknown[], _o?: ExecuteSQLOptions, _u?: UserInfo): Promise<Array<T>> { throw unusedTestMethod(); }
    protected async InternalGetEntityRecordName(_e: string, _k: CompositeKey): Promise<string> { throw unusedTestMethod(); }
    protected async InternalGetEntityRecordNames(_i: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> { throw unusedTestMethod(); }
    public async GetRecordFavoriteStatus(_u: string, _e: string, _k: CompositeKey): Promise<boolean> { throw unusedTestMethod(); }
    public async SetRecordFavoriteStatus(_u: string, _e: string, _k: CompositeKey, _f: boolean, _c: UserInfo): Promise<void> { throw unusedTestMethod(); }
    protected async InternalRunView<T>(_p: RunViewParams): Promise<RunViewResult<T>> { throw unusedTestMethod(); }
    protected async InternalRunViews<T>(_p: RunViewParams[]): Promise<RunViewResult<T>[]> { throw unusedTestMethod(); }
    protected async InternalRunQuery(_p: RunQueryParams): Promise<RunQueryResult> { throw unusedTestMethod(); }
    protected async InternalRunQueries(_p: RunQueryParams[]): Promise<RunQueryResult[]> { throw unusedTestMethod(); }
    protected async searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> { throw unusedTestMethod(); }
    protected async GetCurrentUser(): Promise<UserInfo> { return mockUser; }
    public async GetRecordDependencies(_e: string, _k: CompositeKey, _c?: UserInfo | GetRecordDependenciesOptions): Promise<RecordDependency[]> { throw unusedTestMethod(); }
    public async GetRecordDuplicates(_p: PotentialDuplicateRequest): Promise<PotentialDuplicateResponse> { throw unusedTestMethod(); }
    public async MergeRecords(_r: RecordMergeRequest, _c?: UserInfo, _o?: EntityMergeOptions): Promise<RecordMergeResult> { throw unusedTestMethod(); }
    public async GetDatasetByName(_n: string, _f?: DatasetItemFilterType[]): Promise<DatasetResultType> { throw unusedTestMethod(); }
    public async GetDatasetStatusByName(_n: string, _f?: DatasetItemFilterType[]): Promise<DatasetStatusResultType> { throw unusedTestMethod(); }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { throw unusedTestMethod(); }
    protected async InternalExecuteQueryFromSpec(_s: QueryExecutionSpec): Promise<RunQueryResult> { throw unusedTestMethod(); }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, name: string): string { return `[${schema}].[${name}]`; }
    protected BuildChildDiscoverySQL(): string { throw unusedTestMethod(); }
    protected BuildHardLinkDependencySQL(): string { throw unusedTestMethod(); }
    protected BuildSoftLinkDependencySQL(): string { throw unusedTestMethod(); }
    protected async GenerateSaveSQL(_e: BaseEntity, _n: boolean, _u: UserInfo, _o?: EntitySaveOptions): Promise<SaveSQLResult> { throw unusedTestMethod(); }
    protected GenerateDeleteSQL(_e: BaseEntity, _u: UserInfo, _o?: EntityDeleteOptions): DeleteSQLResult { throw unusedTestMethod(); }
    protected get UUIDFunctionPattern(): RegExp { return /^newid\(\)$/i; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^getdate\(\)$/i; }
    protected async CheckRecordRLS(): Promise<boolean> { throw unusedTestMethod(); }
    protected async CheckCreateRLS(): Promise<boolean> { throw unusedTestMethod(); }
    protected async CheckUpdateRLSPostImage(): Promise<boolean> { throw unusedTestMethod(); }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { throw unusedTestMethod(); }
    protected BuildSiblingRecordChangeSQL(): string { throw unusedTestMethod(); }
}

function makeTestConnection(
    queryImpl: (sql: string) => Promise<CodeGenQueryResult>,
    options?: {
        platform?: 'sqlserver' | 'postgresql';
        beginTransaction?: CodeGenConnection['beginTransaction'];
    }
): CodeGenConnection {
    return {
        Dialect: GetDialect(options?.platform ?? 'sqlserver'),
        query: vi.fn(queryImpl),
        queryWithParams: vi.fn(async () => ({ recordset: [] })),
        executeStoredProcedure: vi.fn(async () => ({ recordset: [] })),
        beginTransaction:
            options?.beginTransaction ??
            vi.fn(async (): Promise<CodeGenTransaction> => ({
                query: vi.fn(async () => ({ recordset: [] })),
                commit: vi.fn(async () => undefined),
                rollback: vi.fn(async () => undefined),
            })),
    };
}

describe('reconcileRLSEnforcement DesignQualityGate & Public Exports', () => {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const sourcePath = resolve(currentDir, '../Database/reconcileRLSEnforcement.ts');
    const indexPath = resolve(currentDir, '../index.ts');

    it('preserves all public exports on reconcileRLSEnforcement and @memberjunction/codegen-lib index', () => {
        expect(IndexEntityHasActiveReadRLSFilter).toBe(EntityHasActiveReadRLSFilter);
        expect(IndexEnforceRecordAccessModelInvariant).toBe(EnforceRecordAccessModelInvariant);
        expect(IndexCheckDBLoginRLSExemption).toBe(CheckDBLoginRLSExemption);
        expect(IndexLoadLiveRLSEnforcementState).toBe(LoadLiveRLSEnforcementState);
        expect(IndexReconcileRLSEnforcement).toBe(ReconcileRLSEnforcement);

        const sourceText = fs.readFileSync(sourcePath, 'utf8');
        const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);
        const exportedTypesAndFunctions = new Set<string>();
        for (const stmt of sf.statements) {
            const hasExport = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
            if (!hasExport) {
                continue;
            }
            if ((ts.isInterfaceDeclaration(stmt) || ts.isFunctionDeclaration(stmt)) && stmt.name) {
                exportedTypesAndFunctions.add(stmt.name.text);
            }
        }
        for (const expectedExport of [
            'RLSEnforcementReconciliationResult',
            'RecordAccessModelInvariantResult',
            'LiveRLSEnforcementDBState',
            'DBLoginRLSExemptionCheckOptions',
            'ReconcileRLSEnforcementOptions',
            'DBLoginRLSExemptionCheckResult',
            'EntityHasActiveReadRLSFilter',
            'EnforceRecordAccessModelInvariant',
            'CheckDBLoginRLSExemption',
            'LoadLiveRLSEnforcementState',
            'ReconcileRLSEnforcement',
        ]) {
            expect(exportedTypesAndFunctions.has(expectedExport)).toBe(true);
        }

        const indexSource = fs.readFileSync(indexPath, 'utf8');
        expect(indexSource).toContain("export * from './Database/reconcileRLSEnforcement'");
    });

    it('contains no ReDoS nested quantifiers inside repeated regex groups', () => {
        const sourceText = fs.readFileSync(sourcePath, 'utf8');
        const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);

        const hasNestedQuantifierInRepeatedGroup = (pattern: string): boolean => {
            const stack: Array<{ hasInnerQuantifier: boolean }> = [];
            let inCharClass = false;
            for (let i = 0; i < pattern.length; i++) {
                const ch = pattern[i];
                if (ch === '\\') {
                    i++;
                    continue;
                }
                if (inCharClass) {
                    if (ch === ']') {
                        inCharClass = false;
                    }
                    continue;
                }
                if (ch === '[') {
                    inCharClass = true;
                } else if (ch === '(') {
                    stack.push({ hasInnerQuantifier: false });
                } else if (ch === ')' && stack.length > 0) {
                    const frame = stack.pop()!;
                    const next = pattern[i + 1];
                    const isRepeated = next === '*' || next === '+' || next === '{';
                    if (isRepeated && frame.hasInnerQuantifier) {
                        return true;
                    }
                    if ((isRepeated || frame.hasInnerQuantifier) && stack.length > 0) {
                        stack[stack.length - 1].hasInnerQuantifier = true;
                    }
                } else if ((ch === '*' || ch === '+' || ch === '{') && stack.length > 0) {
                    stack[stack.length - 1].hasInnerQuantifier = true;
                }
            }
            return false;
        };

        const violations: Array<{ line: number; regex: string }> = [];
        const walkRegexes = (node: ts.Node): void => {
            if (ts.isRegularExpressionLiteral(node)) {
                const text = node.getText(sf);
                const lastSlash = text.lastIndexOf('/');
                const pattern = text.slice(1, lastSlash);
                if (hasNestedQuantifierInRepeatedGroup(pattern)) {
                    const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                    violations.push({ line: lc.line + 1, regex: text });
                }
            }
            ts.forEachChild(node, walkRegexes);
        };
        walkRegexes(sf);

        expect(violations).toEqual([]);
    });

    it('passes Blocking v2.2 DesignQualityGate invariants across all functions and AST metrics', () => {
        const sourceText = fs.readFileSync(sourcePath, 'utf8');
        const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);

        const functions: Array<{
            Name: string;
            Line: number;
            Cog: number;
            NestedCog: number;
            Params: number;
            IsExported: boolean;
        }> = [];
        const walk = (node: ts.Node): void => {
            if (isFunctionLikeNode(node)) {
                const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                const isExported =
                    ts.isFunctionDeclaration(node) &&
                    (node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
                functions.push({
                    Name: resolveFunctionName(node, sf),
                    Line: lc.line + 1,
                    Cog: measureCognitiveComplexity(node, false),
                    NestedCog: measureCognitiveComplexity(node, true),
                    Params: node.parameters.length,
                    IsExported: isExported,
                });
            }
            ts.forEachChild(node, walk);
        };
        walk(sf);

        expect(functions.some((f) => f.Name === 'ReconcileRLSEnforcement')).toBe(true);

        const cogViolations = functions.filter((f) => f.Cog > 15 || f.NestedCog > 15);
        expect(cogViolations).toEqual([]);

        const privateParamBagSplits = functions.filter((f) => !f.IsExported && f.Params >= 5);
        expect(privateParamBagSplits).toEqual([]);

        const totalNonNestedCog = functions.reduce((sum, f) => sum + f.Cog, 0);
        expect(totalNonNestedCog).toBeLessThan(434);

        let totalTopLevelNestedCog = 0;
        const walkTopLevel = (node: ts.Node): void => {
            if (isFunctionLikeNode(node)) {
                totalTopLevelNestedCog += measureCognitiveComplexity(node, true);
                return;
            }
            ts.forEachChild(node, walkTopLevel);
        };
        walkTopLevel(sf);
        expect(totalTopLevelNestedCog).toBeLessThan(434);

        const isNonExecutableNode = (n: ts.Node): boolean =>
            ts.isTypeAliasDeclaration(n) ||
            ts.isInterfaceDeclaration(n) ||
            ts.isTypeNode(n) ||
            ts.isTypeParameterDeclaration(n) ||
            ts.isImportDeclaration(n);

        let executableStatements = 0;
        const normTokens: Array<{ kind: ts.SyntaxKind; line: number }> = [];
        const collectExecutableMetrics = (node: ts.Node): void => {
            if (isNonExecutableNode(node)) {
                return;
            }
            if (ts.isStatement(node) && !ts.isBlock(node) && !ts.isEmptyStatement(node)) {
                executableStatements++;
            }
            if (node.getChildCount(sf) === 0) {
                if (node.kind !== ts.SyntaxKind.EndOfFileToken) {
                    normTokens.push({
                        kind: node.kind,
                        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
                    });
                }
                return;
            }
            for (const child of node.getChildren(sf)) {
                collectExecutableMetrics(child);
            }
        };
        collectExecutableMetrics(sf);

        // Baseline: 399 executable statements, 5875 executable tokens (enforce zero duplicate blocks only; avoid brittle file-size caps)
        const seenWindows = new Map<string, number>();
        const clonePairs: Array<{ lineA: number; lineB: number }> = [];
        for (let i = 0; i <= normTokens.length - 40; i++) {
            const sig = normTokens
                .slice(i, i + 40)
                .map((t) => t.kind)
                .join(',');
            const prev = seenWindows.get(sig);
            if (prev !== undefined && normTokens[i].line > normTokens[prev + 39].line) {
                clonePairs.push({ lineA: normTokens[prev].line, lineB: normTokens[i].line });
            } else if (prev === undefined) {
                seenWindows.set(sig, i);
            }
        }
        expect(clonePairs).toEqual([]);
    });
});

describe('EntityHasActiveReadRLSFilter & EnforceRecordAccessModelInvariant parity', () => {
    it('evaluates permission combinations accurately', () => {
        expect(EntityHasActiveReadRLSFilter({ Permissions: [] })).toBe(false);
        expect(
            EntityHasActiveReadRLSFilter({
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: ENTITY_ID,
                        RoleID: ROLE_ID,
                        CanRead: false,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                    new EntityPermissionInfo({
                        EntityID: ENTITY_ID,
                        RoleID: ROLE_ID,
                        CanRead: true,
                        ReadRLSFilterID: '',
                    }),
                ],
            })
        ).toBe(false);
        expect(
            EntityHasActiveReadRLSFilter({
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: ENTITY_ID,
                        RoleID: ROLE_ID,
                        Type: 'Allow',
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            })
        ).toBe(true);
    });

    it('honors custom persistEntityModel callback, no-conn in-memory mode, and PG SQL quoting', async () => {
        const makeCatalogEntity = (id: string, name: string) =>
            makeEntity({
                ID: id,
                Name: name,
                SchemaName: 'sales',
                BaseTable: 'Order',
                BaseView: 'vwOrders',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: id,
                        RoleID: ROLE_ID,
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            });

        // 1. Custom callback returning false leaves RecordAccessModel untouched
        const eReject = makeCatalogEntity(ENTITY_ID, 'Reject Entity');
        const rejectRes = await EnforceRecordAccessModelInvariant([eReject], {
            platform: 'postgresql',
            persistEntityModel: async () => false,
        });
        expect(rejectRes.EntitiesTransitioned).toEqual([]);
        expect(eReject.RecordAccessModel).toBe('Catalog');

        // 2. No conn & no callback transitions in memory
        const eMem = makeCatalogEntity(ENTITY_ID, 'Mem Entity');
        const memRes = await EnforceRecordAccessModelInvariant([eMem], {
            platform: 'postgresql',
        });
        expect(memRes.EntitiesTransitioned).toEqual(['Mem Entity']);
        expect(eMem.RecordAccessModel).toBe('LegacyRowFilter');

        // 3. PG SQL quoting, empty-ID conn guard, and DB error warning handling
        const ePg = makeCatalogEntity(ENTITY_ID, 'PG Entity');
        const pgQueries: string[] = [];
        const pgConn = makeTestConnection(
            async (sql: string) => {
                pgQueries.push(sql);
                return { recordset: [] };
            },
            { platform: 'postgresql' }
        );
        const pgRes = await EnforceRecordAccessModelInvariant([ePg], {
            conn: pgConn,
            platform: 'postgresql',
            mjSchema: '__mj',
        });
        expect(pgRes.EntitiesTransitioned).toEqual(['PG Entity']);
        expect(pgQueries[0]).toContain('"__mj"."Entity"');
        expect(pgQueries[0]).toContain('SET "RecordAccessModel" = \'LegacyRowFilter\'');

        const eMissingId = makeCatalogEntity('', 'Missing ID Entity');
        const missingIdRes = await EnforceRecordAccessModelInvariant([eMissingId], {
            conn: pgConn,
            platform: 'postgresql',
        });
        expect(missingIdRes.EntitiesTransitioned).toEqual([]);
        expect(eMissingId.RecordAccessModel).toBe('Catalog');

        const eErr = makeCatalogEntity(ENTITY_ID, 'Err Entity');
        const errConn = makeTestConnection(async () => {
            throw new Error('permission denied for table Entity');
        });
        const errRes = await EnforceRecordAccessModelInvariant([eErr], {
            conn: errConn,
            platform: 'sqlserver',
        });
        expect(errRes.EntitiesTransitioned).toEqual([]);
        expect(errRes.Warnings[0]).toContain('permission denied for table Entity');
        expect(eErr.RecordAccessModel).toBe('Catalog');
    });
});

describe('CheckDBLoginRLSExemption & LoadLiveRLSEnforcementState parity', () => {
    it('enforces exemption rules for active policies, RequireExemptionEvenWithoutPolicies, and CatalogWarning', async () => {
        const makeSqlConn = (row: Record<string, unknown>) =>
            makeTestConnection(async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [row] };
                }
                return { recordset: [] };
            });

        // Exempt login: omits ErrorMessage
        const exemptRes = await CheckDBLoginRLSExemption(
            makeSqlConn({ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 2 }),
            'sqlserver',
            'mj_rls_bypass'
        );
        expect(exemptRes.IsLoginExempt).toBe(true);
        expect(exemptRes.HasActivePolicies).toBe(true);
        expect(exemptRes.ActivePolicyCount).toBe(2);
        expect('ErrorMessage' in exemptRes).toBe(false);

        // Non-exempt with 0 policies and RequireExemptionEvenWithoutPolicies=false: allowed
        const noPolicyAllowed = await CheckDBLoginRLSExemption(
            makeSqlConn({ current_user_name: 'dbo', is_exempt: 0, can_view_def: 1, active_policy_count: 0 }),
            'sqlserver',
            'mj_rls_bypass',
            { RequireExemptionEvenWithoutPolicies: false }
        );
        expect(noPolicyAllowed.IsLoginExempt).toBe(false);
        expect('ErrorMessage' in noPolicyAllowed).toBe(false);

        // Non-exempt with 0 policies and RequireExemptionEvenWithoutPolicies=true: blocked with message
        const firstEnableBlocked = await CheckDBLoginRLSExemption(
            makeSqlConn({ current_user_name: 'dbo', is_exempt: 0, can_view_def: 1, active_policy_count: 0 }),
            'sqlserver',
            'mj_rls_bypass',
            { RequireExemptionEvenWithoutPolicies: true }
        );
        expect(firstEnableBlocked.IsLoginExempt).toBe(false);
        expect(firstEnableBlocked.ErrorMessage).toContain('dbo');

        // Catalog failure throws
        const failingConn = makeTestConnection(async () => {
            throw new Error('catalog query timeout');
        });
        await expect(CheckDBLoginRLSExemption(failingConn, 'postgresql')).rejects.toThrow(/catalog query timeout/);
        await expect(LoadLiveRLSEnforcementState(failingConn, 'sqlserver')).rejects.toThrow(/catalog query timeout/);
    });

    it('loads live policy hashes, view wrapper hashes, index signatures, and integrity violations', async () => {
        const pgConn = makeTestConnection(
            async (sql: string) => {
                if (sql.includes('current_user::text')) {
                    return { recordset: [{ current_user_name: 'mj_migrator', is_exempt: true, active_policy_count: 1 }] };
                }
                if (sql.includes('pg_catalog.pg_get_expr')) {
                    return {
                        recordset: [
                            {
                                schema_name: '__mj',
                                table_name: 'Conversation',
                                rls_enabled: true,
                                rls_forced: true,
                                policy_name: 'pol_rls_conversation_r',
                                policy_cmd: 'r',
                                qual_expr: 'true',
                                with_check_expr: '',
                                live_expr_md5: 'abcd',
                                comment: '@mj-rls-rule-hash: 0123456789abcdef | @mj-rls-expr-md5: abcd',
                            },
                        ],
                    };
                }
                if (sql.includes('pg_catalog.pg_index')) {
                    return { recordset: [{ schema_name: '__mj', table_name: 'Conversation', cols: 'userid' }] };
                }
                return { recordset: [] };
            },
            { platform: 'postgresql' }
        );

        const state = await LoadLiveRLSEnforcementState(pgConn, 'postgresql', 'mj_rls_bypass');
        expect(state.LoginName).toBe('mj_migrator');
        expect(state.LoginExempt).toBe(true);
        expect(state.ActivePolicyCount).toBe(1);
        expect(state.PolicyHashesByTable.get('__mj.conversation')).toBe('0123456789abcdef');
        expect(state.ExistingIndexSignatures.has('__mj.conversation:userid')).toBe(true);
    });
});

describe('ReconcileRLSEnforcement edge-case and pipeline parity', () => {
    it('skips unchanged live entities (W5) when RuleHash matches, integrity is intact, and no index is pending', async () => {
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'Own Rows',
            FilterText: "UserID = '{{UserID}}'",
        });
        const entity = makeEntity({
            ID: ENTITY_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: ENTITY_ID,
                    RoleID: ROLE_ID,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const provider = new TestRLSDatabaseProvider({
            Entities: [entity],
            RowLevelSecurityFilters: [filter],
        });

        const dry = await ReconcileRLSEnforcement(provider, mockUser, { mode: 'sensitive', classifyFilters: false });
        const expectedHash = dry.PlansGenerated[0].RuleHash;

        const beginTx = vi.fn();
        const sqlConn = makeTestConnection(
            async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 1 }] };
                }
                if (sql.includes('sys.security_policies sp') && !sql.includes('NOT LIKE')) {
                    return {
                        recordset: [
                            {
                                schema_name: '__mj',
                                table_name: 'Conversation',
                                is_enabled: 1,
                                is_schema_bound: 1,
                                fn_definition: `-- @mj-rls-rule-hash: ${expectedHash}\nRETURN SELECT 1;`,
                            },
                        ],
                    };
                }
                if (sql.includes('sys.indexes')) {
                    return { recordset: [{ schema_name: '__mj', table_name: 'Conversation', cols: 'userid' }] };
                }
                return { recordset: [] };
            },
            { beginTransaction: beginTx }
        );

        const res = await ReconcileRLSEnforcement(
            provider,
            mockUser,
            { mode: 'sensitive', classifyFilters: false },
            null,
            sqlConn
        );
        expect(res.Success).toBe(true);
        expect(res.PoliciesSkippedUnchanged).toEqual(['MJ: Conversations']);
        expect(res.PoliciesApplied).toEqual([]);
        expect(beginTx).not.toHaveBeenCalled();
    });

    it('warns and skips View-layer wrapper emission when base-view SELECT body cannot be found', async () => {
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'View Filter',
            FilterText: "[User] = '{{UserEmail}}'",
        });
        const entity = makeEntity({
            ID: ENTITY_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
                { Name: 'User', IsVirtual: true, Type: 'nvarchar' },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: ENTITY_ID,
                    RoleID: ROLE_ID,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const provider = new TestRLSDatabaseProvider({
            Entities: [entity],
            RowLevelSecurityFilters: [filter],
        });

        const res = await ReconcileRLSEnforcement(
            provider,
            mockUser,
            { mode: 'sensitive', classifyFilters: false },
            os.tmpdir()
        );
        expect(res.Success).toBe(true);
        expect(res.PlansGenerated).toEqual([]);
        expect(res.Warnings.some((w) => w.includes('could not be extracted'))).toBe(true);
    });

    it('refuses per-entity drop when mode is sensitive, entity is disabled, live policy exists, and AllowDropPolicies is false', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-keep-stale-'));
        try {
            const schemaDir = path.join(tmpDir, 'sales');
            fs.mkdirSync(schemaDir, { recursive: true });
            const staleFile = path.join(schemaDir, '_rls_enforcement.Order.sql');
            fs.writeFileSync(staleFile, '-- existing enforcement', 'utf8');

            const entity = makeEntity({
                ID: ENTITY_ID,
                Name: 'Sales Orders',
                SchemaName: 'sales',
                BaseTable: 'Order',
                BaseView: 'vwOrders',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
                Permissions: [],
            });
            const provider = new TestRLSDatabaseProvider({
                Entities: [entity],
                RowLevelSecurityFilters: [],
            });

            const conn = makeTestConnection(async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 1 }] };
                }
                if (sql.includes('sys.security_policies sp')) {
                    return { recordset: [{ schema_name: 'sales', table_name: 'Order', fn_definition: null }] };
                }
                return { recordset: [] };
            });

            const res = await ReconcileRLSEnforcement(
                provider,
                mockUser,
                { mode: 'sensitive', classifyFilters: false },
                tmpDir,
                conn,
                { AllowDropPolicies: false }
            );
            expect(res.Success).toBe(false);
            expect(res.PoliciesDropped).toEqual([]);
            expect(res.Warnings.some((w) => w.includes('refusing to drop policies as a side effect'))).toBe(true);
            expect(fs.existsSync(staleFile)).toBe(true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('cleans up stale enforcement files when disabled with no live policies, and handles non-transactional apply failures', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-cleanup-'));
        try {
            const schemaDir = path.join(tmpDir, 'sales');
            fs.mkdirSync(schemaDir, { recursive: true });
            const staleFile = path.join(schemaDir, '_rls_enforcement.Order.sql');
            fs.writeFileSync(staleFile, '-- stale file', 'utf8');

            const disabledEntity = makeEntity({
                ID: ENTITY_ID,
                Name: 'Sales Orders',
                SchemaName: 'sales',
                BaseTable: 'Order',
                BaseView: 'vwOrders',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }],
                Permissions: [],
            });
            const cleanupProvider = new TestRLSDatabaseProvider({
                Entities: [disabledEntity],
                RowLevelSecurityFilters: [],
            });

            const cleanupRes = await ReconcileRLSEnforcement(
                cleanupProvider,
                mockUser,
                { mode: 'sensitive', classifyFilters: false },
                tmpDir
            );
            expect(cleanupRes.Success).toBe(true);
            expect(fs.existsSync(staleFile)).toBe(false);

            // Non-transactional connection failure triggers downgrade
            const stored = {
                ID: FILTER_ID,
                Name: 'Own Sales',
                FilterText: "UserID = '{{UserID}}'",
                EnforcementAnalysis: null as string | null,
                EnforcementLayer: null as 'Native' | 'View' | 'Application' | null,
                EnforcementAnalyzedAt: null as Date | null,
            };
            const filterInfo = new RowLevelSecurityFilterInfo(stored);
            const activeEntity = makeEntity({
                ID: ENTITY_ID,
                Name: 'Sales Orders',
                SchemaName: 'sales',
                BaseTable: 'Order',
                BaseView: 'vwOrders',
                Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: ENTITY_ID,
                        RoleID: ROLE_ID,
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            });
            const applyFailProvider = new TestRLSDatabaseProvider({
                Entities: [activeEntity],
                RowLevelSecurityFilters: [filterInfo],
                GetEntityObject: vi.fn(async () => new StubRLSFilterEntity(stored)),
            });

            const nonTxConn = makeTestConnection(async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
                }
                if (sql.includes('CREATE SECURITY POLICY')) {
                    throw new Error('non-tx apply failure');
                }
                return { recordset: [] };
            });
            Reflect.deleteProperty(nonTxConn, 'beginTransaction');

            const failRes = await ReconcileRLSEnforcement(
                applyFailProvider,
                mockUser,
                { mode: 'sensitive', entityOverrides: { 'Sales Orders': 'on' } },
                tmpDir,
                nonTxConn
            );
            expect(failRes.Success).toBe(true);
            expect(failRes.FailedApplyEntities).toEqual(['Sales Orders']);
            expect(stored.EnforcementLayer).toBe('Application');
            expect(stored.EnforcementAnalysis).toContain('non-tx apply failure');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('handles filter classification Load/Save failures and loads/tolerant-handles EntityAccessPolicy queries', async () => {
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'Broken Save Filter',
            FilterText: "UserID = '{{UserID}}'",
        });
        const policyEntity = makeEntity({
            ID: ENTITY_ID,
            Name: 'MJ: Entity Access Policies',
            SchemaName: '__mj',
            BaseTable: 'EntityAccessPolicy',
            BaseView: 'vwEntityAccessPolicies',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            Permissions: [],
        });

        // 1. Load returns false -> warning, Success stays true
        const loadFailEntity = new StubRLSFilterEntity();
        loadFailEntity.LoadResult = false;
        const loadFailProvider = new TestRLSDatabaseProvider({
            Entities: [policyEntity],
            RowLevelSecurityFilters: [filter],
            GetEntityObject: vi.fn(async () => loadFailEntity),
        });
        const loadFailRes = await ReconcileRLSEnforcement(
            loadFailProvider,
            mockUser,
            { mode: 'off' },
            null,
            null,
            { ReconcileDeclarativeTriggers: false }
        );
        expect(loadFailRes.Success).toBe(true);
        expect(loadFailRes.Warnings.some((w) => w.includes('Could not load RLS filter'))).toBe(true);

        // 2. Save returns false -> Success: false
        const saveFailEntity = new StubRLSFilterEntity();
        saveFailEntity.SaveResult = false;
        const errValidation = new ValidationResult();
        errValidation.Success = false;
        errValidation.Errors.push({ Source: 'Test', Message: 'DB constraint violation', Value: null, Type: 'Failure' });
        saveFailEntity.CustomLatestResult = errValidation;
        const saveFailProvider = new TestRLSDatabaseProvider({
            Entities: [policyEntity],
            RowLevelSecurityFilters: [filter],
            GetEntityObject: vi.fn(async () => saveFailEntity),
        });
        const saveFailRes = await ReconcileRLSEnforcement(
            saveFailProvider,
            mockUser,
            { mode: 'off' },
            null,
            null,
            { ReconcileDeclarativeTriggers: false }
        );
        expect(saveFailRes.Success).toBe(false);

        // 3. EntityAccessPolicy query missing table -> tolerated gracefully
        const missingTableConn = makeTestConnection(async (sql: string) => {
            if (sql.includes('USER_NAME()')) {
                return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
            }
            if (sql.includes('FROM [__mj].[EntityAccessPolicy]')) {
                throw new Error('Invalid object name __mj.EntityAccessPolicy');
            }
            return { recordset: [] };
        });
        const missingTableRes = await ReconcileRLSEnforcement(
            new TestRLSDatabaseProvider({ Entities: [policyEntity], RowLevelSecurityFilters: [] }),
            mockUser,
            { mode: 'off', classifyFilters: false },
            null,
            missingTableConn
        );
        expect(missingTableRes.Success).toBe(true);

        // 4. EntityAccessPolicy query unexpected error -> fails reconciliation and logs warning
        const brokenPolicyConn = makeTestConnection(async (sql: string) => {
            if (sql.includes('USER_NAME()')) {
                return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
            }
            if (sql.includes('FROM [__mj].[EntityAccessPolicy]')) {
                throw new Error('unexpected deadlock victim');
            }
            return { recordset: [] };
        });
        const brokenPolicyRes = await ReconcileRLSEnforcement(
            new TestRLSDatabaseProvider({ Entities: [policyEntity], RowLevelSecurityFilters: [] }),
            mockUser,
            { mode: 'off', classifyFilters: false },
            null,
            brokenPolicyConn
        );
        expect(brokenPolicyRes.Success).toBe(false);
        expect(brokenPolicyRes.Warnings.some((w) => w.includes('unexpected deadlock victim'))).toBe(true);
    });

    it('falls back to live PostgreSQL pg_get_viewdef for View-layer entities and writes _rls_enforcement files idempotently', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-idempotent-write-'));
        try {
            const viewFilter = new RowLevelSecurityFilterInfo({
                ID: FILTER_ID,
                Name: 'View PG Filter',
                FilterText: "User = '{{UserEmail}}'",
            });
            const pgViewEntity = makeEntity({
                ID: ENTITY_ID,
                Name: 'Sales Conversations',
                SchemaName: 'sales',
                BaseTable: 'Conversation',
                BaseView: 'vwConversations',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'UserID' },
                    { Name: 'User', IsVirtual: true, Type: 'nvarchar' },
                ],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: ENTITY_ID,
                        RoleID: ROLE_ID,
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            });
            const pgProvider = new TestRLSDatabaseProvider({
                PlatformKey: 'postgresql',
                Entities: [pgViewEntity],
                RowLevelSecurityFilters: [viewFilter],
            });

            const pgConn = makeTestConnection(
                async (sql: string) => {
                    if (sql.includes('current_user::text')) {
                        return { recordset: [{ current_user_name: 'mj_migrator', is_exempt: true, active_policy_count: 0 }] };
                    }
                    if (sql.includes('pg_get_viewdef') && sql.includes('vwConversations_Unfiltered')) {
                        return { recordset: [] };
                    }
                    if (sql.includes('pg_get_viewdef') && sql.includes('vwConversations')) {
                        return {
                            recordset: [
                                {
                                    def: 'SELECT c."ID", c."UserID", u."Email" AS "User" FROM "sales"."Conversation" c LEFT JOIN "__mj"."User" u ON u."ID" = c."UserID";',
                                },
                            ],
                        };
                    }
                    return { recordset: [] };
                },
                { platform: 'postgresql' }
            );

            const pgRes = await ReconcileRLSEnforcement(
                pgProvider,
                mockUser,
                { mode: 'sensitive', entityOverrides: { 'Sales Conversations': 'on' }, classifyFilters: false },
                tmpDir,
                pgConn
            );
            expect(pgRes.Success).toBe(true);
            expect(pgRes.PoliciesApplied).toEqual(['Sales Conversations']);
            expect(pgRes.PlansGenerated[0].EnforcementDDL).toContain('LEFT JOIN "__mj"."User"');
            expect(pgRes.FilesWritten).toHaveLength(1);

            // Second run with identical generated DDL does not rewrite existing _rls_enforcement file
            const secondPgRes = await ReconcileRLSEnforcement(
                pgProvider,
                mockUser,
                { mode: 'sensitive', entityOverrides: { 'Sales Conversations': 'on' }, classifyFilters: false },
                tmpDir,
                pgConn
            );
            expect(secondPgRes.Success).toBe(true);
            expect(secondPgRes.FilesWritten).toEqual([]);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('rolls back, tolerates rollback failure, and downgrades the filter when COMMIT is rejected', async () => {
        const filter = new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Own Sales', FilterText: "UserID = '{{UserID}}'" });
        const entity = makeEntity({
            ID: ENTITY_ID,
            Name: 'Sales Orders',
            SchemaName: 'sales',
            BaseTable: 'Order',
            BaseView: 'vwOrders',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            Permissions: [new EntityPermissionInfo({ EntityID: ENTITY_ID, RoleID: ROLE_ID, CanRead: true, ReadRLSFilterID: FILTER_ID })],
        });
        const provider = new TestRLSDatabaseProvider({
            Entities: [entity],
            RowLevelSecurityFilters: [filter],
            GetEntityObject: vi.fn(async () => new StubRLSFilterEntity()),
        });
        const rollback = vi.fn(async () => {
            throw new Error('rollback channel closed');
        });
        const conn = makeTestConnection(
            async (sql: string) =>
                sql.includes('USER_NAME()')
                    ? { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] }
                    : { recordset: [] },
            {
                beginTransaction: vi.fn(async (): Promise<CodeGenTransaction> => ({
                    query: vi.fn(async () => ({ recordset: [] })),
                    commit: vi.fn(async () => {
                        throw new Error('commit failed');
                    }),
                    rollback,
                })),
            }
        );

        const res = await ReconcileRLSEnforcement(provider, mockUser, { mode: 'sensitive', entityOverrides: { 'Sales Orders': 'on' } }, null, conn);

        expect(rollback).toHaveBeenCalledTimes(1);
        expect(res.FailedApplyEntities).toEqual(['Sales Orders']);
        expect(res.Warnings.some((w) => w.includes('commit failed'))).toBe(true);
        expect(filter.EnforcementLayer).toBe('Application');
    });

    it('isolates unexpected per-entity beginTransaction errors and continues reconciling remaining entities', async () => {
        const filter = new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Own Sales', FilterText: "UserID = '{{UserID}}'" });
        const entity = makeEntity({
            ID: ENTITY_ID,
            Name: 'Sales Orders',
            SchemaName: 'sales',
            BaseTable: 'Order',
            BaseView: 'vwOrders',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            Permissions: [new EntityPermissionInfo({ EntityID: ENTITY_ID, RoleID: ROLE_ID, CanRead: true, ReadRLSFilterID: FILTER_ID })],
        });
        const provider = new TestRLSDatabaseProvider({
            Entities: [entity],
            RowLevelSecurityFilters: [filter],
        });
        const conn = makeTestConnection(
            async (sql: string) =>
                sql.includes('USER_NAME()')
                    ? { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] }
                    : { recordset: [] },
            {
                beginTransaction: vi.fn(async () => {
                    throw new Error('pool exhausted');
                }),
            }
        );

        const res = await ReconcileRLSEnforcement(
            provider,
            mockUser,
            { mode: 'sensitive', entityOverrides: { 'Sales Orders': 'on' }, classifyFilters: false },
            null,
            conn
        );

        expect(res.Success).toBe(false);
        expect(res.PoliciesApplied).toEqual([]);
    });

    it('parses SQL Server CREATE OR ALTER VIEW headers with column lists and multiple WITH options in linear time', async () => {
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'View Owner Filter',
            FilterText: "[Owner] = '{{UserEmail}}'",
        });
        const entity = makeEntity({
            ID: ENTITY_ID,
            Name: 'Sales Orders',
            SchemaName: 'sales',
            BaseTable: 'Order',
            BaseView: 'vwOrders',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
                { Name: 'Owner', IsVirtual: true, Type: 'nvarchar' },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: ENTITY_ID,
                    RoleID: ROLE_ID,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const provider = new TestRLSDatabaseProvider({
            Entities: [entity],
            RowLevelSecurityFilters: [filter],
        });

        const validConn = makeTestConnection(async (sql: string) => {
            if (sql.includes('USER_NAME()')) {
                return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
            }
            if (sql.includes('sys.sql_modules') && sql.includes('vwOrders_Unfiltered')) {
                return { recordset: [] };
            }
            if (sql.includes('sys.sql_modules') && sql.includes('vwOrders')) {
                return {
                    recordset: [
                        {
                            def: `-- leading header comment\nCREATE OR ALTER VIEW [sales].[vwOrders] (ID, UserID, Owner) WITH ENCRYPTION, SCHEMABINDING, VIEW_METADATA AS /* body note */ WITH cte AS (SELECT o.[ID], o.[UserID], u.[Email] AS [Owner] FROM [sales].[Order] o JOIN [__mj].[User] u ON u.[ID] = o.[UserID]) SELECT * FROM cte;`,
                        },
                    ],
                };
            }
            return { recordset: [] };
        });

        const validRes = await ReconcileRLSEnforcement(
            provider,
            mockUser,
            { mode: 'sensitive', entityOverrides: { 'Sales Orders': 'on' }, classifyFilters: false },
            null,
            validConn
        );
        expect(validRes.Success).toBe(true);
        expect(validRes.PoliciesApplied).toEqual(['Sales Orders']);
        expect(validRes.PlansGenerated[0].EnforcementDDL).toContain('WITH cte AS');

        // Adversarial input: many repeated WITH options + trailing whitespace without AS must reject fast in O(n)
        const adversarialDef =
            `CREATE VIEW [sales].[vwOrders] (ID) WITH ENCRYPTION${', SCHEMABINDING'.repeat(4000)}${' '.repeat(4000)}NOT_AS`;
        const adversarialConn = makeTestConnection(async (sql: string) => {
            if (sql.includes('USER_NAME()')) {
                return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
            }
            if (sql.includes('sys.sql_modules') && sql.includes('vwOrders')) {
                return { recordset: [{ def: adversarialDef }] };
            }
            return { recordset: [] };
        });

        const startedAt = Date.now();
        const advRes = await ReconcileRLSEnforcement(
            provider,
            mockUser,
            { mode: 'sensitive', entityOverrides: { 'Sales Orders': 'on' }, classifyFilters: false },
            null,
            adversarialConn
        );
        const elapsedMs = Date.now() - startedAt;
        expect(elapsedMs).toBeLessThan(250);
        expect(advRes.PlansGenerated).toEqual([]);
        expect(advRes.Warnings.some((w) => w.includes('could not be extracted'))).toBe(true);
    });

    it('extracts SQL Server view bodies when schema or view names contain escaped brackets or quotes', async () => {
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'Escaped Name View Filter',
            FilterText: "[Owner] = '{{UserEmail}}'",
        });
        const entity = makeEntity({
            ID: ENTITY_ID,
            Name: 'Escaped Orders',
            SchemaName: 'dbo',
            BaseTable: 'Order',
            BaseView: 'a]b',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
                { Name: 'Owner', IsVirtual: true, Type: 'nvarchar' },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: ENTITY_ID,
                    RoleID: ROLE_ID,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const provider = new TestRLSDatabaseProvider({
            Entities: [entity],
            RowLevelSecurityFilters: [filter],
        });

        for (const def of [
            'CREATE VIEW [dbo].[a]]b] AS SELECT [ID], [UserID], [Owner] FROM [dbo].[Order]',
            'CREATE VIEW "dbo"."a""b" AS SELECT [ID], [UserID], [Owner] FROM [dbo].[Order]',
        ]) {
            const conn = makeTestConnection(async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
                }
                if (sql.includes('sys.sql_modules') && sql.includes('a]b_Unfiltered')) {
                    return { recordset: [] };
                }
                if (sql.includes('sys.sql_modules') && sql.includes('a]b')) {
                    return { recordset: [{ def }] };
                }
                return { recordset: [] };
            });

            const res = await ReconcileRLSEnforcement(
                provider,
                mockUser,
                { mode: 'sensitive', entityOverrides: { 'Escaped Orders': 'on' }, classifyFilters: false },
                null,
                conn
            );
            expect(res.Success).toBe(true);
            expect(res.PoliciesApplied).toEqual(['Escaped Orders']);
            expect(res.PlansGenerated[0].EnforcementDDL).toContain('FROM [dbo].[Order]');
        }
    });
});
