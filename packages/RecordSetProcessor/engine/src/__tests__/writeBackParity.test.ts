import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityFieldInfo,
    EntityInfo,
    RunViewResult,
    UserInfo,
    type EntityTransactionScope,
    type RunViewParams,
} from '@memberjunction/core';
import type { RecordRef } from '@memberjunction/record-set-processor-base';
import { TagEngine } from '@memberjunction/tag-engine';
import { MJTagEntity, MJTaggedItemEntity } from '@memberjunction/core-entities';
import { DatabaseProviderStub, EntitiesOnlyProvider } from '@memberjunction/unit-testing';
import {
    ApplyOutputMapping,
    applyOutputMapping,
    OutputMappingWriter,
    WithheldTargets,
    type HumanValueGuard,
    type OutputMappingConfig,
} from '../writeBack';

/**
 * Computes Sonar-style Cognitive Complexity for a single TypeScript function-like AST node.
 * Counting rules:
 * - Structural increments (+1 + nesting depth): `if` (non-`else-if`), loops, `switch`, `catch`, ternary `?:`
 * - Hybrid increments (+1, no nesting penalty): `else if`, `else`
 * - Logical operator sequence changes (`&&`, `||`, `??` when operator kind differs from parent): +1
 * - Nested function-like nodes increment nesting depth for their own bodies.
 */
function measureCognitiveComplexity(fnNode: ts.Node): number {
    let score = 0;
    const isFunctionLike = (node: ts.Node): boolean =>
        ts.isFunctionDeclaration(node)
        || ts.isMethodDeclaration(node)
        || ts.isArrowFunction(node)
        || ts.isFunctionExpression(node)
        || ts.isGetAccessorDeclaration(node)
        || ts.isSetAccessorDeclaration(node)
        || ts.isConstructorDeclaration(node);

    const visit = (node: ts.Node, depth: number, parent: ts.Node): void => {
        if (isFunctionLike(node) && node !== fnNode) {
            ts.forEachChild(node, (child) => visit(child, depth + 1, node));
            return;
        }
        let inc = 0;
        let nestInc = 0;
        if (ts.isIfStatement(node)) {
            if (ts.isIfStatement(parent) && parent.elseStatement === node) {
                inc += 1;
            } else {
                inc += 1 + depth;
                nestInc = 1;
            }
            if (node.elseStatement && !ts.isIfStatement(node.elseStatement)) {
                inc += 1;
            }
        } else if (
            ts.isForStatement(node)
            || ts.isForInStatement(node)
            || ts.isForOfStatement(node)
            || ts.isWhileStatement(node)
            || ts.isDoStatement(node)
            || ts.isSwitchStatement(node)
            || ts.isCatchClause(node)
            || ts.isConditionalExpression(node)
        ) {
            inc += 1 + depth;
            nestInc = 1;
        } else if (ts.isBinaryExpression(node)) {
            const op = node.operatorToken.kind;
            if (
                op === ts.SyntaxKind.AmpersandAmpersandToken
                || op === ts.SyntaxKind.BarBarToken
                || op === ts.SyntaxKind.QuestionQuestionToken
            ) {
                const parentOp = ts.isBinaryExpression(parent) ? parent.operatorToken.kind : null;
                if (parentOp !== op) {
                    inc += 1;
                }
            }
        }
        score += inc;
        ts.forEachChild(node, (child) => {
            if (ts.isIfStatement(node) && child === node.elseStatement && ts.isIfStatement(child)) {
                visit(child, depth, node);
            } else {
                visit(child, depth + nestInc, node);
            }
        });
    };

    const body = ts.isFunctionLike(fnNode) ? fnNode.body : undefined;
    if (body) {
        visit(body, 0, fnNode);
    }
    return score;
}

function countAstStatementsAndTokens(sourceFile: ts.SourceFile): { statements: number; tokens: number } {
    let statements = 0;
    const countStatements = (node: ts.Node): void => {
        if (
            ts.isStatement(node)
            && !ts.isBlock(node)
            && !ts.isEmptyStatement(node)
            && !ts.isInterfaceDeclaration(node)
            && !ts.isTypeAliasDeclaration(node)
        ) {
            statements++;
        }
        ts.forEachChild(node, countStatements);
    };
    countStatements(sourceFile);

    let tokens = 0;
    const isTypeOnly = (node: ts.Node): boolean =>
        ts.isInterfaceDeclaration(node)
        || ts.isTypeAliasDeclaration(node)
        || ts.isTypeNode(node)
        || ts.isTypeParameterDeclaration(node)
        || ts.isImportDeclaration(node);

    const countTokens = (node: ts.Node): void => {
        if (isTypeOnly(node)) {
            return;
        }
        if (node.getChildCount(sourceFile) === 0) {
            if (node.kind !== ts.SyntaxKind.EndOfFileToken) {
                tokens++;
            }
            return;
        }
        for (const child of node.getChildren(sourceFile)) {
            countTokens(child);
        }
    };
    countTokens(sourceFile);
    return { statements, tokens };
}

describe('writeBack DesignQualityGate & exports', () => {
    const writeBackPath = path.resolve(__dirname, '../writeBack.ts');
    const sourceText = fs.readFileSync(writeBackPath, 'utf8');
    const sourceFile = ts.createSourceFile(writeBackPath, sourceText, ts.ScriptTarget.Latest, true);

    it('preserves all public exports on writeBack.ts', () => {
        expect(typeof ApplyOutputMapping).toBe('function');
        expect(typeof applyOutputMapping).toBe('function');
        expect(typeof OutputMappingWriter).toBe('function');
        expect(typeof OutputMappingWriter.IsRunViewProvider).toBe('function');
        expect(typeof OutputMappingWriter.NormalizeKeyPart).toBe('function');
        expect(typeof OutputMappingWriter.ValuesEqual).toBe('function');
        expect(typeof OutputMappingWriter.OwnedValuesEqual).toBe('function');
        expect(typeof OutputMappingWriter.RelatedEntityNameFor).toBe('function');
        expect(typeof OutputMappingWriter.FieldInfoFor).toBe('function');
        expect(typeof OutputMappingWriter.ChildMappingsOf).toBe('function');
        expect(typeof OutputMappingWriter.ParentFieldOf).toBe('function');
        expect(typeof OutputMappingWriter.TaggedEntityIDOf).toBe('function');
        expect(typeof WithheldTargets).toBe('function');
        expect(typeof WithheldTargets.HasField).toBe('function');
        expect(typeof WithheldTargets.ColumnRequiresValue).toBe('function');
        expect(typeof WithheldTargets.HasChildEntity).toBe('function');
    });

    it('keeps every function in writeBack.ts at Cognitive Complexity <= 15 and total Cognitive Complexity < 437', () => {
        const metrics: Array<{ name: string; line: number; cognitive: number }> = [];
        const walk = (node: ts.Node): void => {
            if (
                ts.isFunctionDeclaration(node)
                || ts.isMethodDeclaration(node)
                || ts.isArrowFunction(node)
                || ts.isFunctionExpression(node)
                || ts.isGetAccessorDeclaration(node)
                || ts.isSetAccessorDeclaration(node)
                || ts.isConstructorDeclaration(node)
            ) {
                let name = node.name ? node.name.getText(sourceFile) : '(anon)';
                if (name === '(anon)' && ts.isVariableDeclaration(node.parent)) {
                    name = node.parent.name.getText(sourceFile);
                }
                const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
                metrics.push({ name, line, cognitive: measureCognitiveComplexity(node) });
            }
            ts.forEachChild(node, walk);
        };
        walk(sourceFile);

        const offenders = metrics.filter((m) => m.cognitive > 15);
        expect(offenders).toEqual([]);
        const totalCognitive = metrics.reduce((sum, m) => sum + m.cognitive, 0);
        expect(totalCognitive).toBeLessThan(437);
    });

    it('introduces 0 new parameter-bag helpers (>= 5 parameters) and preserves AST statement/token budget', () => {
        const highParamHelpers: Array<{ name: string; params: number }> = [];
        const walk = (node: ts.Node): void => {
            if (
                ts.isFunctionDeclaration(node)
                || ts.isMethodDeclaration(node)
                || ts.isArrowFunction(node)
                || ts.isFunctionExpression(node)
            ) {
                const params = node.parameters.length;
                if (params >= 5) {
                    const name = node.name ? node.name.getText(sourceFile) : '(anon)';
                    highParamHelpers.push({ name, params });
                }
            }
            ts.forEachChild(node, walk);
        };
        walk(sourceFile);

        // Baseline methods LookupRelatedKey, CreateLookupRow, DeleteStaleChildren already had 5 parameters
        expect(highParamHelpers.map((h) => h.name).sort()).toEqual([
            'CreateLookupRow',
            'DeleteStaleChildren',
            'LookupRelatedKey',
        ]);

        // Baseline writeBack.ts had 531 statements and 8138 executable tokens; gate allows <= 1.15x (610) and <= 1.25x (10172)
        const { statements, tokens } = countAstStatementsAndTokens(sourceFile);
        expect(statements).toBeLessThanOrEqual(610);
        expect(tokens).toBeLessThanOrEqual(10172);
    });
});

const TEST_USER = new UserInfo();
const RECORD_REF: RecordRef = { EntityID: 'ENT-People', RecordID: 'person-1', Record: { FullName: 'Ada Lovelace' } };

const makeField = (Name: string, Type: string, extra: Partial<EntityFieldInfo> = {}): EntityFieldInfo =>
    Object.assign(new EntityFieldInfo({ Name, Type, AllowsNull: true }), extra);

const PEOPLE_ENTITY = new EntityInfo({
    ID: 'ENT-People',
    Name: 'People',
    SchemaName: 'app',
    BaseTable: 'Person',
    Fields: [
        makeField('ID', 'uniqueidentifier', { IsPrimaryKey: true, AllowsNull: false }),
        makeField('SeniorityLevelID', 'uniqueidentifier', { RelatedEntity: 'Seniority Levels', AllowsNull: true }),
        makeField('RequiredTierID', 'uniqueidentifier', { RelatedEntity: 'Seniority Levels', AllowsNull: false }),
        makeField('Summary', 'nvarchar', { AllowsNull: true }),
        makeField('SoftRefID', 'uniqueidentifier', { RelatedEntity: 'Seniority Levels', IsSoftForeignKey: true }),
    ],
});

const CHILD_ENTITY = new EntityInfo({
    ID: 'ENT-PersonNotes',
    Name: 'Person Notes',
    SchemaName: 'app',
    BaseTable: 'PersonNote',
    Fields: [
        makeField('ID', 'uniqueidentifier', { IsPrimaryKey: true, AllowsNull: false }),
        makeField('PersonID', 'uniqueidentifier', { RelatedEntity: 'People', AllowsNull: false }),
        makeField('CategoryID', 'uniqueidentifier', { RelatedEntity: 'Categories', AllowsNull: true }),
        makeField('Note', 'nvarchar', { AllowsNull: true }),
    ],
});

const CATEGORIES_ENTITY = new EntityInfo({
    ID: 'ENT-Categories',
    Name: 'Categories',
    SchemaName: 'app',
    BaseTable: 'Category',
    Fields: [makeField('ID', 'uniqueidentifier', { IsPrimaryKey: true, AllowsNull: false }), makeField('Name', 'nvarchar')],
});

const SENIORITY_ENTITY = new EntityInfo({
    ID: 'ENT-Seniority',
    Name: 'Seniority Levels',
    SchemaName: 'app',
    BaseTable: 'SeniorityLevel',
    Fields: [makeField('ID', 'uniqueidentifier', { IsPrimaryKey: true, AllowsNull: false }), makeField('Name', 'nvarchar')],
});

const TAG_ENTITY = new EntityInfo({
    ID: 'ENT-Tags',
    Name: 'MJ: Tags',
    SchemaName: '__mj',
    BaseTable: 'Tag',
    Fields: [
        makeField('ID', 'uniqueidentifier', { IsPrimaryKey: true, AllowsNull: false }),
        makeField('Name', 'nvarchar', { AllowsNull: false }),
        makeField('ParentID', 'uniqueidentifier', { AllowsNull: true }),
    ],
});

const TAGGED_ITEM_ENTITY = new EntityInfo({
    ID: 'ENT-TaggedItems',
    Name: 'MJ: Tagged Items',
    SchemaName: '__mj',
    BaseTable: 'TaggedItem',
    Fields: [
        makeField('ID', 'uniqueidentifier', { IsPrimaryKey: true, AllowsNull: false }),
        makeField('TagID', 'uniqueidentifier', { AllowsNull: false }),
        makeField('EntityID', 'uniqueidentifier', { AllowsNull: false }),
        makeField('RecordID', 'nvarchar', { AllowsNull: false }),
    ],
});

class StubTaggedItemEntity extends MJTaggedItemEntity {
    public override get PrimaryKey(): CompositeKey {
        return CompositeKey.FromKeyValuePair('ID', '');
    }
}

function makeTagEntity(id: string, name: string, parentID: string | null): MJTagEntity {
    const tag = new MJTagEntity(TAG_ENTITY);
    tag.ID = id;
    tag.Name = name;
    tag.ParentID = parentID;
    return tag;
}

class ParityEntityRow extends BaseEntity {
    public Values: Record<string, unknown> = {};
    public Saved = 0;
    public FailSave = false;
    public CustomKey?: CompositeKey;

    constructor(entity: EntityInfo, initial: Record<string, unknown> = {}) {
        super(entity);
        this.Values = { ...initial };
    }

    public override get PrimaryKey(): CompositeKey {
        return this.CustomKey ?? CompositeKey.FromKeyValuePair('ID', String(this.Values.ID || 'generated-id'));
    }

    public override get LatestResult(): BaseEntityResult {
        return new BaseEntityResult(!this.FailSave, this.FailSave ? 'simulated save failure' : '');
    }

    public override Get(fieldName: string): unknown {
        return this.Values[fieldName];
    }

    public override Set(fieldName: string, value: unknown): void {
        this.Values[fieldName] = value;
    }

    public override NewRecord(): boolean {
        return true;
    }

    public override async InnerLoad(): Promise<boolean> {
        return true;
    }

    public override async Save(): Promise<boolean> {
        this.Saved++;
        return !this.FailSave;
    }
}

class ParityProvider extends EntitiesOnlyProvider {
    public readonly ParentRow: ParityEntityRow;
    public readonly CreatedChildren: ParityEntityRow[] = [];
    public readonly Scope: EntityTransactionScope = {
        IsNested: false,
        Commit: vi.fn(async (): Promise<void> => undefined),
        Rollback: vi.fn(async (): Promise<void> => undefined),
    };
    public readonly ViewHandler = vi.fn(async (_params: RunViewParams): Promise<RunViewResult<Record<string, unknown>>> => ({
        Success: true,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
        ErrorMessage: '',
    }));

    constructor(initialParentValues: Record<string, unknown> = { ID: 'person-1' }) {
        super([PEOPLE_ENTITY, CHILD_ENTITY, CATEGORIES_ENTITY, SENIORITY_ENTITY]);
        this.ParentRow = new ParityEntityRow(PEOPLE_ENTITY, initialParentValues);
    }

    public override get SupportsEntityTransactions(): boolean {
        return true;
    }

    public async BeginEntityTransaction(): Promise<EntityTransactionScope> {
        return this.Scope;
    }

    public override async GetEntityObject<T extends BaseEntity>(entityName: string): Promise<T> {
        if (entityName === 'People') {
            const row: BaseEntity = this.ParentRow;
            return row as T;
        }
        const info = this.EntityByName(entityName) ?? CHILD_ENTITY;
        const child = new ParityEntityRow(info, { ID: `child-${this.CreatedChildren.length + 1}` });
        this.CreatedChildren.push(child);
        const row: BaseEntity = child;
        return row as T;
    }

    public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        return (await this.ViewHandler(params)) as RunViewResult<T>;
    }
}

class ParityDbProvider extends DatabaseProviderStub {
    public Epoch: number | null = null;
    private readonly knownEntities: EntityInfo[] = [PEOPLE_ENTITY, CHILD_ENTITY, CATEGORIES_ENTITY, SENIORITY_ENTITY];
    public readonly ViewHandler = vi.fn(async (_params: RunViewParams): Promise<RunViewResult<Record<string, unknown>>> => ({
        Success: true,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
        ErrorMessage: '',
    }));

    public override CapturePostCommitToken(): { Epoch: number | null } {
        return { Epoch: this.Epoch };
    }

    public override EntityByID(id: string): EntityInfo | undefined {
        return this.knownEntities.find((e) => e.ID === id);
    }

    public override EntityByName(name: string): EntityInfo | undefined {
        return this.knownEntities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
    }

    public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        return (await this.ViewHandler(params)) as RunViewResult<T>;
    }
}

describe('writeBack parity behaviors', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('parses JSON string payloads and falls back to raw string when non-JSON', async () => {
        const provider = new ParityProvider();
        const outJson = await ApplyOutputMapping({
            outputMapping: { fields: { Summary: '$.note' } },
            result: JSON.stringify({ note: 'parsed-json' }),
            record: RECORD_REF,
            contextUser: TEST_USER,
            provider,
        });
        expect(outJson.updatedRecord).toBe(true);
        expect(provider.ParentRow.Values.Summary).toBe('parsed-json');

        const provider2 = new ParityProvider();
        const outRaw = await ApplyOutputMapping({
            outputMapping: { fields: { Summary: '$' } },
            result: 'plain-non-json',
            record: RECORD_REF,
            contextUser: TEST_USER,
            provider: provider2,
        });
        expect(outRaw.updatedRecord).toBe(true);
        expect(provider2.ParentRow.Values.Summary).toBe('plain-non-json');
    });

    it('applies withheld targets: clears nullable fields, keeps non-nullable fields, and never retires withheld human values', async () => {
        const seniorityID = '11111111-1111-1111-1111-111111111111';
        const provider = new ParityProvider({
            ID: 'person-1',
            SeniorityLevelID: seniorityID,
            RequiredTierID: seniorityID,
            Summary: 'keep-summary',
        });
        const retireSpy = vi.fn(async () => true);
        const guard: HumanValueGuard = {
            IsHumanOwned: vi.fn(async () => false),
            RecordPreserved: vi.fn(async () => undefined),
            RetireHumanValue: retireSpy,
        };

        const out = await ApplyOutputMapping({
            outputMapping: {
                fields: {
                    SeniorityLevelID: '$.seniority',
                    RequiredTierID: '$.tier',
                    Summary: '$.summary',
                },
                childRecords: [
                    {
                        entity: 'Person Notes',
                        parentField: 'PersonID',
                        map: { Note: '$.note' },
                    },
                ],
            },
            result: { seniority: seniorityID, tier: seniorityID, summary: 'new-summary', note: 'hello' },
            record: RECORD_REF,
            contextUser: TEST_USER,
            provider,
            overwriteHumanValues: true,
            humanGuard: guard,
            withheld: {
                Fields: ['SeniorityLevelID', 'RequiredTierID'],
                ChildEntities: ['Person Notes'],
            },
        });

        expect(out.withheldFields).toEqual(['SeniorityLevelID', 'RequiredTierID']);
        expect(out.withheldKeptFields).toEqual(['RequiredTierID']);
        expect(out.withheldChildEntities).toEqual(['Person Notes']);
        expect(provider.ParentRow.Values.SeniorityLevelID).toBeNull();
        expect(provider.ParentRow.Values.RequiredTierID).toBe(seniorityID);
        expect(provider.ParentRow.Values.Summary).toBe('new-summary');
        expect(provider.CreatedChildren).toHaveLength(0);
        // Only non-withheld field Summary is eligible for retirement
        expect(retireSpy).toHaveBeenCalledTimes(1);
        expect(retireSpy).toHaveBeenCalledWith('Summary', expect.anything());
    });

    it('handles fanOutRef single-object wrapping, primitive skip, and combined legacy + array child preview', async () => {
        const provider = new ParityProvider();
        const outSingleObj = await ApplyOutputMapping({
            outputMapping: {
                childRecord: {
                    entity: 'Person Notes',
                    parentField: 'PersonID',
                    map: { Note: '$.primaryNote' },
                },
                childRecords: [
                    {
                        entity: 'Person Notes',
                        parentField: 'PersonID',
                        fanOutRef: '$.singleItem',
                        map: { Note: '$.text' },
                    },
                    {
                        entity: 'Person Notes',
                        parentField: 'PersonID',
                        fanOutRef: '$.badScalar',
                        map: { Note: '$.text' },
                    },
                ],
            },
            result: {
                primaryNote: 'legacy',
                singleItem: { text: 'wrapped-object' },
                badScalar: 42,
            },
            record: RECORD_REF,
            contextUser: TEST_USER,
            provider,
            dryRun: true,
        });

        expect(outSingleObj.previewChild).toEqual({ PersonID: 'person-1', Note: 'legacy' });
        expect(outSingleObj.previewChildren).toEqual([
            { PersonID: 'person-1', Note: 'legacy' },
            { PersonID: 'person-1', Note: 'wrapped-object' },
        ]);
        expect(provider.CreatedChildren).toHaveLength(0);
    });

    it('executes unitWork before children and parent field inside transaction and rolls back on failure', async () => {
        const provider = new ParityProvider({ ID: 'person-1', Summary: 'old' });
        provider.ParentRow.FailSave = true;
        const callOrder: string[] = [];

        await expect(
            ApplyOutputMapping({
                outputMapping: {
                    fields: { Summary: '$.summary' },
                    childRecord: {
                        entity: 'Person Notes',
                        parentField: 'PersonID',
                        map: { Note: '$.note' },
                    },
                },
                result: { summary: 'new', note: 'child-note' },
                record: RECORD_REF,
                contextUser: TEST_USER,
                provider,
                unitWork: async () => {
                    callOrder.push('unitWork');
                },
            }),
        ).rejects.toThrow(/simulated save failure/);

        expect(callOrder).toEqual(['unitWork']);
        expect(provider.CreatedChildren).toHaveLength(1);
        expect(provider.Scope.Rollback).toHaveBeenCalledTimes(1);
        expect(provider.Scope.Commit).not.toHaveBeenCalled();
    });

    it('bypasses lookup cache when LookupProvider has an active post-commit epoch', async () => {
        const dbProvider = new ParityDbProvider();
        dbProvider.Epoch = 1;
        dbProvider.ViewHandler.mockResolvedValue({
            Success: true,
            Results: [{ ID: '22222222-2222-2222-2222-222222222222' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 0,
            ErrorMessage: '',
        });

        const cache = new Map<string, string | number>([['Seniority Levels|Name|Director', 'cached-id']]);
        const writer = new OutputMappingWriter({
            Record: RECORD_REF,
            Provider: dbProvider,
            LookupProvider: dbProvider,
            ContextUser: TEST_USER,
            Result: { updatedRecord: false, changed: false },
            OverwriteHumanValues: false,
            LookupCache: cache,
            DryRun: false,
        });

        const resolved = await writer.ResolveFieldValue(PEOPLE_ENTITY, 'SeniorityLevelID', [{ Name: 'Director' }]);
        expect(resolved).toBe('22222222-2222-2222-2222-222222222222');
        expect(dbProvider.ViewHandler).toHaveBeenCalledTimes(1);
    });

    it('reports unknown child entities, soft-FK bypass, and non-key FK values in PreviewChildren', async () => {
        const dbProvider = new ParityDbProvider();
        const writer = new OutputMappingWriter({
            Record: RECORD_REF,
            Provider: dbProvider,
            LookupProvider: dbProvider,
            ContextUser: TEST_USER,
            Result: { updatedRecord: false, changed: false },
            OverwriteHumanValues: false,
            LookupCache: new Map(),
            DryRun: true,
        });

        const unknownConfig: OutputMappingConfig = {
            childRecords: [{ entity: 'Unknown Child Entity', parentField: 'ParentID', map: { X: '$.x' } }],
        };
        const preview = await writer.PreviewChildren([
            {
                Config: unknownConfig.childRecords![0],
                Rows: [
                    {
                        Entity: 'Unknown Child Entity',
                        Data: { ParentID: 'person-1', X: 'val' },
                        IsLegacySingle: false,
                        Config: unknownConfig.childRecords![0],
                    },
                ],
            },
            {
                Config: { entity: 'Person Notes', parentField: 'PersonID', map: { CategoryID: '$.cat' } },
                Rows: [
                    {
                        Entity: 'Person Notes',
                        Data: { PersonID: 'person-1', CategoryID: { bad: true }, Note: 'ok' },
                        IsLegacySingle: false,
                        Config: { entity: 'Person Notes', parentField: 'PersonID', map: { CategoryID: '$.cat' } },
                    },
                    {
                        Entity: 'Person Notes',
                        Data: { PersonID: 'person-1', CategoryID: 'not-a-uuid' },
                        IsLegacySingle: false,
                        Config: { entity: 'Person Notes', parentField: 'PersonID', map: { CategoryID: '$.cat' } },
                    },
                ],
            },
        ]);

        expect(preview.Problems).toContain("child entity 'Unknown Child Entity' is not in metadata");
        expect(preview.Problems.some((p) => p.includes("'Person Notes.CategoryID' holds a value of type object"))).toBe(true);
        expect(preview.Problems.some((p) => p.includes("'Person Notes.CategoryID' = 'not-a-uuid' is not a valid key"))).toBe(true);
    });

    it('handles tag arrays of objects/strings, taggedEntityName errors, and deprecated applyOutputMapping wrapper', async () => {
        const matchedTag = makeTagEntity('tag-1', 'Engineering', 'root-1');
        const fallbackTaggedItem = new StubTaggedItemEntity(TAGGED_ITEM_ENTITY);
        fallbackTaggedItem.ID = 'ti-fallback';

        vi.spyOn(TagEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(TagEngine.Instance, 'ResolveTag').mockResolvedValue(matchedTag);
        vi.spyOn(TagEngine.Instance, 'GetTagByID').mockReturnValue(matchedTag);
        vi.spyOn(TagEngine.Instance, 'CreateTaggedItem').mockResolvedValue(fallbackTaggedItem);

        const provider = new ParityProvider();
        const dryMissEntity = await ApplyOutputMapping({
            outputMapping: {
                tags: [{ ref: '$.tags', rootTagId: 'root-1', taggedEntityName: 'Missing Entity' }],
            },
            result: { tags: [{ name: 'Engineering' }, '  '] },
            record: RECORD_REF,
            contextUser: TEST_USER,
            provider,
            dryRun: true,
        });
        expect(dryMissEntity.previewErrors).toContain("taggedEntityName 'Missing Entity' not found in metadata");

        const outReal = await applyOutputMapping({
            outputMapping: {
                tags: [{ ref: '$.tags', rootTagId: 'root-1', taggedEntityName: 'People' }],
            },
            result: { tags: [{ name: 'Engineering' }] },
            record: RECORD_REF,
            contextUser: TEST_USER,
            provider,
        });
        expect(outReal.changed).toBe(true);
        expect(outReal.createdTaggedItemIDs).toEqual(['ti-fallback']);
    });

    it('enforces readOnly null-on-miss in ResolveStoredForm and validates matchField identifiers', async () => {
        const provider = new ParityProvider();
        const writer = new OutputMappingWriter({
            Record: RECORD_REF,
            Provider: provider,
            LookupProvider: provider,
            ContextUser: TEST_USER,
            Result: { updatedRecord: false, changed: false },
            OverwriteHumanValues: false,
            FieldLookups: {
                SeniorityLevelID: { relatedEntity: 'Seniority Levels', matchField: 'Name', onLookupMiss: 'fail' },
            },
            LookupCache: new Map(),
            DryRun: false,
        });

        await expect(writer.ResolveStoredForm(PEOPLE_ENTITY, 'SeniorityLevelID', '')).resolves.toBeNull();
        await expect(writer.ResolveStoredForm(PEOPLE_ENTITY, 'SeniorityLevelID', { invalid: true })).resolves.toBeNull();
        await expect(writer.ResolveStoredForm(PEOPLE_ENTITY, 'SeniorityLevelID', 'NonExistent')).resolves.toBeNull();
        await expect(writer.ResolveFieldValue(PEOPLE_ENTITY, 'SeniorityLevelID', 'NonExistent')).rejects.toThrow(/OnLookupMiss=fail/);

        const badMatchWriter = new OutputMappingWriter({
            Record: RECORD_REF,
            Provider: provider,
            LookupProvider: provider,
            ContextUser: TEST_USER,
            Result: { updatedRecord: false, changed: false },
            OverwriteHumanValues: false,
            FieldLookups: {
                SeniorityLevelID: { relatedEntity: 'Seniority Levels', matchField: 'Name; DROP TABLE' },
            },
            LookupCache: new Map(),
            DryRun: false,
        });
        await expect(badMatchWriter.ResolveFieldValue(PEOPLE_ENTITY, 'SeniorityLevelID', 'Director')).rejects.toThrow(/invalid matchField identifier/);
    });

    it('handles dryRun auto-grow maxDepth checks and swallows ResolveTag dryRun errors', async () => {
        vi.spyOn(TagEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(TagEngine.Instance, 'ResolveTag').mockRejectedValueOnce(new Error('transient tag error'));

        const provider = new ParityProvider();
        const out = await ApplyOutputMapping({
            outputMapping: {
                tags: [{ ref: '$.tags', rootTagId: 'root-1', growth: 'auto-grow', maxDepth: 0 }],
            },
            result: { tags: ['NewTag'] },
            record: RECORD_REF,
            contextUser: TEST_USER,
            provider,
            dryRun: true,
        });

        expect(out.previewTags).toEqual([
            {
                tagText: 'NewTag',
                matched: false,
                created: true,
                rootTagID: 'root-1',
                depth: 1,
                error: 'Created tag exceeds maxDepth (1 > 0)',
            },
        ]);
        expect(out.previewErrors).toContain("tag 'NewTag': Created tag exceeds maxDepth (1 > 0)");
    });
});
