import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    CompositeKey,
    KeyValuePair,
    type EntityFieldInfo,
    type EntityInfo,
    type EntityRelationshipInfo,
    type IEntityCloneConfiguration,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { ClonePlanner, type ClonePlannerOptions } from '../ClonePlanner';
import { GrantedCloneAuthorizations } from './helpers/cloneAuthorizations';

const mockRunViewInstance = vi.fn();

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public RunView = mockRunViewInstance;
        public static FromMetadataProvider = () => new MockRunView();
    }
    return {
        ...actual,
        RunView: MockRunView,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

function makeUser(overrides: Partial<UserInfo> = {}): UserInfo {
    return {
        ID: 'user-1',
        Name: 'Test User',
        Email: 'test@example.com',
        Type: 'User',
        ...overrides,
    } as UserInfo;
}

function makeField(
    name: string,
    overrides: Partial<EntityFieldInfo> = {}
): EntityFieldInfo {
    return {
        Name: name,
        PrimaryKey: name === 'ID',
        IsPrimaryKey: name === 'ID',
        Type: name === 'Name' ? 'nvarchar' : 'uniqueidentifier',
        IsSPParameter: () => true,
        ...overrides,
    } as EntityFieldInfo;
}

function makeRelationship(
    id: string,
    entityId: string,
    relatedEntity: string,
    relatedEntityId: string,
    joinField: string
): EntityRelationshipInfo {
    return {
        ID: id,
        Name: relatedEntity,
        EntityID: entityId,
        RelatedEntityID: relatedEntityId,
        RelatedEntity: relatedEntity,
        RelatedEntityJoinField: joinField,
        Type: 'One To Many',
    } as EntityRelationshipInfo;
}

function makeEntity(
    id: string,
    name: string,
    overrides: Partial<EntityInfo> = {}
): EntityInfo {
    const pkName = overrides.PrimaryKeys?.[0]?.Name ?? 'ID';
    return {
        ID: id,
        Name: name,
        SchemaName: 'app',
        BaseView: `vw${name}`,
        TrackRecordChanges: true,
        AllowCreateAPI: true,
        PrimaryKeys: [makeField(pkName, { IsPrimaryKey: true, PrimaryKey: true })],
        FirstPrimaryKey: makeField(pkName, { IsPrimaryKey: true, PrimaryKey: true }),
        Fields: [
            makeField(pkName, { IsPrimaryKey: true, PrimaryKey: true }),
            makeField('Name'),
        ],
        Relationships: [],
        RelatedEntities: [],
        GetUserPermisions: () => ({
            CanCreate: true,
            CanRead: true,
            CanUpdate: true,
            CanDelete: true,
        }),
        CloneConfig: {
            Enabled: true,
            MaxDepth: 3,
            MaxRecords: 100,
        },
        ...overrides,
    } as EntityInfo;
}

function makeProvider(
    entities: EntityInfo[],
    authGranted = true
): IMetadataProvider {
    return {
        Authorizations: GrantedCloneAuthorizations(authGranted),
        Entities: entities,
        EntityByName: (name: string) =>
            entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
        EntityByID: (id: string) =>
            entities.find((e) => e.ID === id),
    } as IMetadataProvider;
}

function countAstStats(sourceFile: ts.SourceFile): { statements: number; tokens: number } {
    let statements = 0;
    let tokens = 0;
    const ignoredStatements = new Set<ts.SyntaxKind>([
        ts.SyntaxKind.InterfaceDeclaration,
        ts.SyntaxKind.TypeAliasDeclaration,
        ts.SyntaxKind.ImportDeclaration,
        ts.SyntaxKind.EmptyStatement,
    ]);
    const visit = (node: ts.Node): void => {
        if (ts.isStatement(node) && !ignoredStatements.has(node.kind) && !ts.isBlock(node)) {
            statements++;
        }
        if (node.getChildCount(sourceFile) === 0 && node.kind !== ts.SyntaxKind.EndOfFileToken) {
            tokens++;
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return { statements, tokens };
}

function isFunctionLikeNode(node: ts.Node): node is ts.FunctionLikeDeclaration {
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

function computeCognitiveComplexity(fnNode: ts.FunctionLikeDeclaration): number {
    let score = 0;
    const visitIf = (node: ts.IfStatement, nesting: number): void => {
        score += 1 + nesting;
        visit(node.expression, nesting, null);
        visit(node.thenStatement, nesting + 1, null);
        let currentElse = node.elseStatement;
        while (currentElse) {
            if (ts.isIfStatement(currentElse)) {
                score += 1;
                visit(currentElse.expression, nesting, null);
                visit(currentElse.thenStatement, nesting + 1, null);
                currentElse = currentElse.elseStatement;
            } else {
                score += 1;
                visit(currentElse, nesting + 1, null);
                currentElse = undefined;
            }
        }
    };
    const visit = (node: ts.Node, nesting: number, activeOp: ts.SyntaxKind | null): void => {
        if (node !== fnNode && isFunctionLikeNode(node)) {
            ts.forEachChild(node, (child) => visit(child, nesting + 1, null));
            return;
        }
        if (ts.isIfStatement(node)) {
            visitIf(node, nesting);
            return;
        }
        if (
            ts.isForStatement(node) ||
            ts.isForInStatement(node) ||
            ts.isForOfStatement(node) ||
            ts.isWhileStatement(node) ||
            ts.isDoStatement(node) ||
            ts.isSwitchStatement(node) ||
            ts.isCatchClause(node) ||
            ts.isConditionalExpression(node)
        ) {
            score += 1 + nesting;
            ts.forEachChild(node, (child) => visit(child, nesting + 1, null));
            return;
        }
        if (ts.isBinaryExpression(node)) {
            const op = node.operatorToken.kind;
            if (
                op === ts.SyntaxKind.AmpersandAmpersandToken ||
                op === ts.SyntaxKind.BarBarToken ||
                op === ts.SyntaxKind.QuestionQuestionToken
            ) {
                if (activeOp !== op) score += 1;
                visit(node.left, nesting, op);
                visit(node.right, nesting, op);
                return;
            }
        }
        ts.forEachChild(node, (child) => visit(child, nesting, null));
    };
    visit(fnNode, 0, null);
    return score;
}

describe('ClonePlanner parity suite', () => {
    const standardUser = makeUser();

    beforeEach(() => {
        vi.clearAllMocks();
        mockRunViewInstance.mockReset();
    });

    describe('request validation and key shape handling', () => {
        it('throws clear validation errors for missing entity, missing key, and unknown metadata entity', async () => {
            const root = makeEntity('ent-p', 'ParentEntity');
            const planner = new ClonePlanner({ Provider: makeProvider([root]) });

            await expect(
                planner.Plan({ EntityName: '', SourceRecordKey: { ID: 'p-1' } }, standardUser)
            ).rejects.toThrow('RecordCloneRequest must specify EntityName or Roots.');

            await expect(
                planner.Plan({ EntityName: 'ParentEntity', SourceRecordKey: '' }, standardUser)
            ).rejects.toThrow('RecordCloneRequest must specify SourceRecordKey or Roots.');

            await expect(
                planner.Plan({ EntityName: 'UnknownEntity', SourceRecordKey: { ID: 'p-1' } }, standardUser)
            ).rejects.toThrow("Entity 'UnknownEntity' not found in metadata.");
        });

        it('accepts Roots[0] fallback and string/CompositeKey source keys identically', async () => {
            const root = makeEntity('ent-p', 'ParentEntity');
            const planner = new ClonePlanner({ Provider: makeProvider([root]) });

            mockRunViewInstance.mockImplementation(async (params: { Fields?: string[] }) =>
                params.Fields ? { Success: true, Results: [] } : { Success: true, Results: [{ ID: 'p-1', Name: 'Alpha' }] }
            );

            const fromRoots = await planner.Plan(
                {
                    EntityName: '',
                    SourceRecordKey: '',
                    Roots: [{ EntityName: 'ParentEntity', Key: new CompositeKey([new KeyValuePair('ID', 'p-1')]) }],
                    Options: { Reason: 'Parity check' },
                },
                standardUser
            );
            const fromString = await planner.Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1', Options: { Reason: 'Parity check' } },
                standardUser
            );

            expect(fromRoots.Blocked).toBe(false);
            expect(fromRoots.RootSourceKey).toBe('ID|p-1');
            expect(fromRoots.Reason).toBe('Parity check');
            expect(fromRoots.Hash).toBe(fromString.Hash);
        });
    });

    describe('root eligibility and refused plan shape', () => {
        it('blocks NotCloneable root with custom reason and blocks root lacking CanCreate', async () => {
            const notCloneable = makeEntity('ent-nc', 'LockedEntity', {
                CloneConfig: { Enabled: true, NotCloneable: true, NotCloneableReason: 'Immutable audit ledger' },
            });
            const noCreate = makeEntity('ent-ro', 'ReadOnlyEntity', {
                GetUserPermisions: () => ({ CanCreate: false, CanRead: true, CanUpdate: false, CanDelete: false }),
            });
            const planner = new ClonePlanner({ Provider: makeProvider([notCloneable, noCreate]) });

            const lockedPlan = await planner.Plan(
                { EntityName: 'LockedEntity', SourceRecordKey: { ID: 'x-1' } },
                standardUser
            );
            expect(lockedPlan.Blocked).toBe(true);
            expect(lockedPlan.Hash).toBe('');
            expect(lockedPlan.Counts).toEqual({
                ByEntity: { LockedEntity: { Create: 0, Reference: 0, Skip: 0 } },
                Create: 0,
                Total: 0,
            });
            expect(lockedPlan.Warnings.find((w) => w.Code === 'NOT_CLONEABLE')?.Message).toBe('Immutable audit ledger');

            const noCreatePlan = await planner.Plan(
                { EntityName: 'ReadOnlyEntity', SourceRecordKey: 'x-2' },
                standardUser
            );
            expect(noCreatePlan.Blocked).toBe(true);
            expect(noCreatePlan.Warnings.some((w) => w.Code === 'NO_CREATE_PERMISSION')).toBe(true);
            expect(noCreatePlan.Roots).toEqual(['x-2']);
        });
    });

    describe('presets, template mode, and edge overrides', () => {
        it('warns on unknown preset and enforces TemplateSourceField for template presets', async () => {
            const child = makeEntity('ent-c', 'ChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ParentID', { RelatedEntityID: 'ent-p', RelatedEntity: 'ParentEntity' }),
                ],
                CloneConfig: { Enabled: true, NotCloneable: true, CloneableFromTemplate: true },
            });
            const root = makeEntity('ent-p', 'ParentEntity', {
                Fields: [makeField('ID'), makeField('Name'), makeField('IsTemplate', { Type: 'bit' })],
                RelatedEntities: [makeRelationship('rel-c', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID')],
                CloneConfig: {
                    Enabled: true,
                    Presets: [
                        {
                            Key: 'from-tpl',
                            Label: 'From Template',
                            TemplateSourceField: 'IsTemplate',
                            Relationships: { 'ChildEntity.ParentID': { Policy: 'Deep' } },
                        },
                    ],
                },
            });
            const planner = new ClonePlanner({ Provider: makeProvider([root, child]) });

            // Unknown preset warns and keeps planning
            mockRunViewInstance.mockResolvedValue({ Success: true, Results: [{ ID: 'p-1', Name: 'P' }] });
            const unknownPresetPlan = await planner.Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1', Preset: 'missing-preset' },
                standardUser
            );
            expect(
                unknownPresetPlan.Warnings.some((w) => w.Code === 'OPTION_OVERRIDE_IGNORED' && w.Field === 'Preset')
            ).toBe(true);

            // Template preset blocked when IsTemplate=0
            mockRunViewInstance.mockResolvedValueOnce({ Success: true, Results: [{ IsTemplate: 0 }] });
            const notTemplatePlan = await planner.Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1', Preset: 'from-tpl' },
                standardUser
            );
            expect(notTemplatePlan.Blocked).toBe(true);
            expect(
                notTemplatePlan.Warnings.some((w) => w.Code === 'TEMPLATE_SOURCE_REQUIRED' && w.Field === 'IsTemplate')
            ).toBe(true);

            // Template preset succeeds when IsTemplate='true' and copies CloneableFromTemplate child
            mockRunViewInstance.mockImplementation(async (params: { EntityName: string; Fields?: string[] }) => {
                if (params.Fields?.includes('IsTemplate')) return { Success: true, Results: [{ IsTemplate: 'true' }] };
                if (params.Fields) return { Success: true, Results: [] };
                return params.EntityName === 'ParentEntity'
                    ? { Success: true, Results: [{ ID: 'p-1', Name: 'Template', IsTemplate: true }] }
                    : { Success: true, Results: [{ ID: 'c-1', Name: 'Secret Child', ParentID: 'p-1' }] };
            });
            const templatePlan = await planner.Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1', Preset: 'from-tpl' },
                standardUser
            );
            expect(templatePlan.Blocked).toBe(false);
            expect(templatePlan.Nodes.map((n) => n.EntityName)).toEqual(['ParentEntity', 'ChildEntity']);
        });

        it('respects UserEditable when narrowing EdgeOverrides and propagates Reference to descendants', async () => {
            const grandChild = makeEntity('ent-gc', 'GrandChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ChildID', { RelatedEntityID: 'ent-c', RelatedEntity: 'ChildEntity' }),
                ],
            });
            const child = makeEntity('ent-c', 'ChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ParentID', { RelatedEntityID: 'ent-p', RelatedEntity: 'ParentEntity' }),
                ],
                RelatedEntities: [makeRelationship('rel-gc', 'ent-c', 'GrandChildEntity', 'ent-gc', 'ChildID')],
            });
            const makeRoot = (userEditable: IEntityCloneConfiguration['UserEditable']) =>
                makeEntity('ent-p', 'ParentEntity', {
                    RelatedEntities: [makeRelationship('rel-c', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID')],
                    CloneConfig: {
                        Enabled: true,
                        MaxRecords: 1,
                        UserEditable: userEditable,
                        Relationships: { ChildEntity: { Policy: 'Deep' }, 'GrandChildEntity.ChildID': { Policy: 'Deep' } },
                    },
                });

            mockRunViewInstance.mockImplementation(async (params: { EntityName: string; Fields?: string[] }) => {
                if (params.Fields) return { Success: true, Results: [] };
                if (params.EntityName === 'ParentEntity') return { Success: true, Results: [{ ID: 'p-1', Name: 'Root' }] };
                if (params.EntityName === 'ChildEntity') {
                    return { Success: true, Results: [{ ID: 'c-1', Name: 'Child', ParentID: 'p-1' }] };
                }
                return { Success: true, Results: [{ ID: 'gc-1', Name: 'Grand', ChildID: 'c-1' }] };
            });

            // UserEditable='scope' allows narrowing ChildEntity to Reference; child is Reference and excluded from MaxRecords=1
            const narrowed = await new ClonePlanner({ Provider: makeProvider([makeRoot('scope'), child, grandChild]) }).Plan(
                {
                    EntityName: 'ParentEntity',
                    SourceRecordKey: 'p-1',
                    EdgeOverrides: [{ RelationshipID: 'rel-c', Policy: 'Reference' }],
                },
                standardUser
            );
            expect(narrowed.Blocked).toBe(false);
            expect(narrowed.Counts).toEqual({
                ByEntity: {
                    ParentEntity: { Create: 1, Reference: 0, Skip: 0 },
                    ChildEntity: { Create: 0, Reference: 1, Skip: 0 },
                },
                Create: 1,
                Total: 2,
            });

            // Without Override Scope, UserEditable='fields' ignores narrowing EdgeOverrides
            const onlyCustomSchema = GrantedCloneAuthorizations(false).map((a) =>
                a.Name === 'Clone Records in Custom Schemas' ? ({ ...a, UserCanExecute: () => true } as typeof a) : a
            );
            const nonOverrideProvider = {
                ...makeProvider([makeRoot('fields'), child, grandChild]),
                Authorizations: onlyCustomSchema,
            } as IMetadataProvider;
            const ignored = await new ClonePlanner({ Provider: nonOverrideProvider }).Plan(
                {
                    EntityName: 'ParentEntity',
                    SourceRecordKey: 'p-1',
                    EdgeOverrides: [{ RelationshipID: 'rel-c', Policy: 'Skip' }],
                },
                standardUser
            );
            expect(
                ignored.Warnings.some((w) => w.Code === 'OPTION_OVERRIDE_IGNORED' && w.Field === 'EdgeOverrides')
            ).toBe(true);
            expect(ignored.Warnings.some((w) => w.Code === 'CAP_EXCEEDED')).toBe(true);
            expect(ignored.Blocked).toBe(true);
        });
    });

    describe('key allocation, field rule merging, and prompts', () => {
        it('handles server-assigned AutoIncrement root keys and derived composite child keys', async () => {
            const child = makeEntity('ent-c', 'OrderLines', {
                PrimaryKeys: [
                    makeField('OrderID', { IsPrimaryKey: true, Type: 'int', RelatedEntityID: 'ent-p', RelatedEntity: 'Orders' }),
                    makeField('LineNo', { IsPrimaryKey: true, Type: 'int' }),
                ],
                Fields: [
                    makeField('OrderID', { IsPrimaryKey: true, Type: 'int', RelatedEntityID: 'ent-p', RelatedEntity: 'Orders' }),
                    makeField('LineNo', { IsPrimaryKey: true, Type: 'int' }),
                    makeField('Name'),
                ],
            });
            const root = makeEntity('ent-p', 'Orders', {
                PrimaryKeys: [makeField('ID', { IsPrimaryKey: true, Type: 'int', AutoIncrement: true })],
                Fields: [
                    makeField('ID', { IsPrimaryKey: true, Type: 'int', AutoIncrement: true }),
                    makeField('Name'),
                ],
                RelatedEntities: [makeRelationship('rel-lines', 'ent-p', 'OrderLines', 'ent-c', 'OrderID')],
                CloneConfig: { Enabled: true, Relationships: { OrderLines: { Policy: 'Deep' } } },
            });

            mockRunViewInstance.mockImplementation(async (params: { EntityName: string; Fields?: string[] }) => {
                if (params.Fields) return { Success: true, Results: [] };
                return params.EntityName === 'Orders'
                    ? { Success: true, Results: [{ ID: 42, Name: 'Order 42' }] }
                    : { Success: true, Results: [{ OrderID: 42, LineNo: 1, Name: 'Line 1' }] };
            });

            const plan = await new ClonePlanner({ Provider: makeProvider([root, child]) }).Plan(
                { EntityName: 'Orders', SourceRecordKey: { ID: 42 } },
                standardUser
            );

            expect(plan.Blocked).toBe(false);
            expect(plan.RootTargetKey).toBe('');
            const rootNode = plan.Nodes.find((n) => n.EntityName === 'Orders');
            const childNode = plan.Nodes.find((n) => n.EntityName === 'OrderLines');
            expect(rootNode?.TargetKey).toBeNull();
            expect(childNode?.TargetKey).toBe('OrderID|null||LineNo|1');
        });

        it('merges entity and descendant field rules, validates PromptFor, and warns on ignored overrides', async () => {
            const child = makeEntity('ent-c', 'ChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ParentID', { RelatedEntityID: 'ent-p', RelatedEntity: 'ParentEntity' }),
                    makeField('OwnerID'),
                    makeField('SecretNote'),
                    makeField('ResetFlag'),
                ],
                CloneConfig: {
                    Enabled: true,
                    Fields: {
                        Ownership: ['OwnerID'],
                        Reset: { ResetFlag: 'entity-default' },
                    },
                },
            });
            const root = makeEntity('ent-p', 'ParentEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('Email', { Type: 'nvarchar' }),
                    makeField('Status', { Type: 'nvarchar' }),
                ],
                RelatedEntities: [makeRelationship('rel-c', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID')],
                CloneConfig: {
                    Enabled: true,
                    Fields: {
                        PromptFor: ['Email'],
                        Reset: { Status: 'Draft' },
                    },
                    Relationships: { ChildEntity: { Policy: 'Deep' } },
                    Descendants: {
                        ChildEntity: {
                            Fields: {
                                Exclude: ['SecretNote'],
                            },
                        },
                    },
                },
            });
            const planner = new ClonePlanner({ Provider: makeProvider([root, child]) });

            mockRunViewInstance.mockImplementation(async (params: { EntityName: string; Fields?: string[] }) => {
                if (params.Fields) return { Success: true, Results: [] };
                return params.EntityName === 'ParentEntity'
                    ? { Success: true, Results: [{ ID: 'p-1', Name: 'Parent', Email: 'a@b.com', Status: 'Active' }] }
                    : {
                          Success: true,
                          Results: [{ ID: 'c-1', Name: 'Child', ParentID: 'p-1', OwnerID: 'old-owner', SecretNote: 'hidden', ResetFlag: 'old' }],
                      };
            });

            // Missing / whitespace prompt blocks root
            const missingPrompt = await planner.Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1', PromptedValues: { Email: '   ' } },
                standardUser
            );
            expect(missingPrompt.Blocked).toBe(true);
            expect(
                missingPrompt.Warnings.some((w) => w.Code === 'UNIQUE_PROMPT_REQUIRED' && w.Field === 'Email')
            ).toBe(true);

            // Providing prompt + attempting to override Reset field warns with OPTION_OVERRIDE_IGNORED and merges child + descendant rules
            const validPlan = await planner.Plan(
                {
                    EntityName: 'ParentEntity',
                    SourceRecordKey: 'p-1',
                    PromptedValues: { Email: 'clone@b.com' },
                    FieldOverrides: { Status: 'Published' },
                },
                standardUser
            );
            expect(validPlan.Blocked).toBe(false);
            expect(
                validPlan.Warnings.some((w) => w.Code === 'OPTION_OVERRIDE_IGNORED' && w.Field === 'Status')
            ).toBe(true);
            const childNode = validPlan.Nodes.find((n) => n.EntityName === 'ChildEntity')!;
            expect(childNode.FieldChanges.find((fc) => fc.Field === 'OwnerID' && fc.Kind === 'Ownership')?.NewValue).toBe('user-1');
            expect(childNode.FieldChanges.find((fc) => fc.Field === 'SecretNote')?.Kind).toBe('Excluded');
            expect(childNode.FieldChanges.find((fc) => fc.Field === 'ResetFlag' && fc.Kind === 'Reset')?.NewValue).toBe('entity-default');
        });

        it('reports prompt and ignored-override warnings on a node that is already blocked', async () => {
            const pk = makeField('Code', { IsPrimaryKey: true, PrimaryKey: true, Type: 'nvarchar' });
            const root = makeEntity('ent-p', 'ParentEntity', {
                PrimaryKeys: [pk],
                FirstPrimaryKey: pk,
                Fields: [pk, makeField('Name'), makeField('Email', { Type: 'nvarchar' }), makeField('Status', { Type: 'nvarchar' })],
                CloneConfig: { Enabled: true, Fields: { PromptFor: ['Email'], Reset: { Status: 'Draft' } } },
            });
            mockRunViewInstance.mockImplementation(async (params: { Fields?: string[] }) =>
                params.Fields ? { Success: true, Results: [] } : { Success: true, Results: [{ Code: 'X', Name: 'A', Email: 'a@b.com', Status: 'Active' }] }
            );
            const plan = await new ClonePlanner({ Provider: makeProvider([root]) }).Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'X', FieldOverrides: { Status: 'Live' } },
                standardUser
            );
            expect(plan.Warnings.map((w) => w.Code)).toEqual(['TARGET_KEY_UNCHANGED', 'UNIQUE_PROMPT_REQUIRED', 'OPTION_OVERRIDE_IGNORED']);
        });
    });

    describe('row exclusions, existing-name batching, and unique key config', () => {
        it('transitively drops descendants under an excluded row and falls back to parent entity ExcludeRows', async () => {
            const grandChild = makeEntity('ent-gc', 'GrandChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ChildID', { RelatedEntityID: 'ent-c', RelatedEntity: 'ChildEntity' }),
                ],
            });
            const child = makeEntity('ent-c', 'ChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ParentID', { RelatedEntityID: 'ent-p', RelatedEntity: 'ParentEntity' }),
                ],
                RelatedEntities: [makeRelationship('rel-gc', 'ent-c', 'GrandChildEntity', 'ent-gc', 'ChildID')],
                CloneConfig: {
                    Enabled: true,
                    Relationships: {
                        GrandChildEntity: {
                            Policy: 'Deep',
                            ExcludeRows: [{ Field: 'Name', Equals: ['drop-gc'] }],
                        },
                    },
                },
            });
            const root = makeEntity('ent-p', 'ParentEntity', {
                RelatedEntities: [makeRelationship('rel-c', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID')],
                CloneConfig: {
                    Enabled: true,
                    Relationships: {
                        ChildEntity: {
                            Policy: 'Deep',
                            ExcludeRows: [{ Field: 'Name', Equals: ['drop-child'] }],
                        },
                    },
                },
            });

            mockRunViewInstance.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string; Fields?: string[] }) => {
                if (params.Fields) return { Success: true, Results: [] };
                if (params.EntityName === 'ParentEntity') return { Success: true, Results: [{ ID: 'p-1', Name: 'Root' }] };
                if (params.EntityName === 'ChildEntity') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'c-keep', Name: 'keep-child', ParentID: 'p-1' },
                            { ID: 'c-drop', Name: 'drop-child', ParentID: 'p-1' },
                        ],
                    };
                }
                const filter = params.ExtraFilter ?? '';
                const rows = [
                    { ID: 'gc-keep', Name: 'keep-gc', ChildID: 'c-keep' },
                    { ID: 'gc-parent-drop', Name: 'drop-gc', ChildID: 'c-keep' },
                    { ID: 'gc-transitive', Name: 'child-of-dropped', ChildID: 'c-drop' },
                ];
                return {
                    Success: true,
                    Results: rows.filter((r) => filter.includes(r.ChildID)),
                };
            });

            const plan = await new ClonePlanner({ Provider: makeProvider([root, child, grandChild]) }).Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1' },
                standardUser
            );

            expect(plan.Nodes.map((n) => n.DisplayName)).toEqual(['Root', 'keep-child', 'keep-gc']);
            expect(plan.Excluded).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ EntityName: 'ChildEntity', Reason: "Row matches the relationship's ExcludeRows." }),
                    expect.objectContaining({ EntityName: 'GrandChildEntity', Reason: "Row matches the relationship's ExcludeRows." }),
                    expect.objectContaining({ EntityName: 'GrandChildEntity', Reason: 'Parent row was excluded.' }),
                ])
            );
            const excludedWarnings = plan.Warnings.filter((w) => w.Code === 'ROWS_EXCLUDED');
            expect(excludedWarnings).toHaveLength(2);
        });

        it('batches existing-name prefix queries in groups of 50 and handles leading LIKE wildcards', async () => {
            const child = makeEntity('ent-c', 'ChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ParentID', { RelatedEntityID: 'ent-p', RelatedEntity: 'ParentEntity' }),
                ],
            });
            const root = makeEntity('ent-p', 'ParentEntity', {
                RelatedEntities: [makeRelationship('rel-c', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID')],
                CloneConfig: {
                    Enabled: true,
                    MaxRecords: 200,
                    Naming: { Strategy: 'none' },
                    Relationships: { ChildEntity: { Policy: 'Deep' } },
                    Descendants: { ChildEntity: { Naming: { Template: '{Name}', Strategy: 'suffix' } } },
                },
            });

            const childRows = Array.from({ length: 55 }, (_, i) => ({
                ID: `c-${i}`,
                Name: i === 0 ? "%wild'quote" : `Item-${i}`,
                ParentID: 'p-1',
            }));
            const nameQueries: string[] = [];
            mockRunViewInstance.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string; Fields?: string[] }) => {
                if (params.Fields?.[0] === 'Name') {
                    nameQueries.push(params.ExtraFilter ?? '');
                    return { Success: true, Results: [] };
                }
                return params.EntityName === 'ParentEntity'
                    ? { Success: true, Results: [{ ID: 'p-1', Name: 'Root' }] }
                    : { Success: true, Results: childRows };
            });

            const plan = await new ClonePlanner({ Provider: makeProvider([root, child]) }).Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1' },
                standardUser
            );

            expect(plan.Blocked).toBe(false);
            expect(nameQueries).toHaveLength(2);
            expect(nameQueries[0]).toContain('Name IS NOT NULL');
        });

        it('uses configured CloneConfig.Fields.UniqueKeys for intra-plan collision detection', async () => {
            const child = makeEntity('ent-c', 'ChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('Code', { Type: 'nvarchar' }),
                    makeField('ParentID', { RelatedEntityID: 'ent-p', RelatedEntity: 'ParentEntity' }),
                ],
                CloneConfig: {
                    Enabled: true,
                    Fields: {
                        UniqueKeys: [{ Fields: ['Code'], Scope: 'Global' }],
                    },
                },
            });
            const root = makeEntity('ent-p', 'ParentEntity', {
                RelatedEntities: [makeRelationship('rel-c', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID')],
                CloneConfig: { Enabled: true, Relationships: { ChildEntity: { Policy: 'Deep' } } },
            });

            mockRunViewInstance.mockImplementation(async (params: { EntityName: string; Fields?: string[] }) => {
                if (params.Fields) return { Success: true, Results: [] };
                return params.EntityName === 'ParentEntity'
                    ? { Success: true, Results: [{ ID: 'p-1', Name: 'Root' }] }
                    : {
                          Success: true,
                          Results: [
                              { ID: 'c-1', Name: 'One', Code: 'DUP', ParentID: 'p-1' },
                              { ID: 'c-2', Name: 'Two', Code: 'DUP', ParentID: 'p-1' },
                          ],
                      };
            });

            const plan = await new ClonePlanner({ Provider: makeProvider([root, child]) }).Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1' },
                standardUser
            );

            expect(plan.Blocked).toBe(true);
            expect(
                plan.Warnings.some((w) => w.Code === 'INTRA_PLAN_COLLISION' && w.Message.includes('[Code]'))
            ).toBe(true);
        });

        it('does not remap FKs to an uncloned IS-A parent that shares the subtype UUID', async () => {
            const base = makeEntity('ent-b', 'BaseEntity');
            const pk = makeField('ID', { RelatedEntityID: 'ent-b', RelatedEntity: 'BaseEntity' });
            const root = makeEntity('ent-p', 'ParentEntity', {
                PrimaryKeys: [pk],
                FirstPrimaryKey: pk,
                Fields: [pk, makeField('Name')],
                RelatedEntities: [makeRelationship('rel-c', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID')],
                CloneConfig: { Enabled: true, Relationships: { ChildEntity: { Policy: 'Deep' } } },
            });
            const child = makeEntity('ent-c', 'ChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ParentID', { RelatedEntityID: 'ent-p', RelatedEntity: 'ParentEntity' }),
                    makeField('BaseID', { RelatedEntityID: 'ent-b', RelatedEntity: 'BaseEntity' }),
                ],
            });
            mockRunViewInstance.mockImplementation(async (params: { EntityName: string; Fields?: string[] }) => {
                if (params.Fields) return { Success: true, Results: [] };
                if (params.EntityName === 'ChildEntity') return { Success: true, Results: [{ ID: 'c-1', Name: 'Child', ParentID: 'p-1', BaseID: 'p-1' }] };
                return { Success: true, Results: [{ ID: 'p-1', Name: params.EntityName }] };
            });
            const plan = await new ClonePlanner({ Provider: makeProvider([base, root, child]) }).Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1' },
                standardUser
            );
            const remapped = plan.Nodes.find((n) => n.EntityName === 'ChildEntity')!.FieldChanges.filter((c) => c.Kind === 'Remap').map((c) => c.Field);
            expect(remapped).toEqual(['ParentID']);
        });

        it('deduplicates duplicate candidate edges from plan.Edges and preserves canonical plan hash', async () => {
            const child = makeEntity('ent-c', 'ChildEntity', {
                Fields: [
                    makeField('ID'),
                    makeField('Name'),
                    makeField('ParentID', { RelatedEntityID: 'ent-p', RelatedEntity: 'ParentEntity' }),
                ],
            });
            const singleRelRoot = makeEntity('ent-p', 'ParentEntity', {
                RelatedEntities: [makeRelationship('rel-c1', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID')],
                CloneConfig: { Enabled: true, Relationships: { ChildEntity: { Policy: 'Skip' } } },
            });
            const duplicateRelRoot = makeEntity('ent-p', 'ParentEntity', {
                RelatedEntities: [
                    makeRelationship('rel-c1', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID'),
                    makeRelationship('rel-c2', 'ent-p', 'ChildEntity', 'ent-c', 'ParentID'),
                ],
                CloneConfig: { Enabled: true, Relationships: { ChildEntity: { Policy: 'Skip' } } },
            });

            mockRunViewInstance.mockImplementation(async (params: { Fields?: string[] }) =>
                params.Fields ? { Success: true, Results: [] } : { Success: true, Results: [{ ID: 'p-1', Name: 'Root' }] }
            );

            const singlePlan = await new ClonePlanner({ Provider: makeProvider([singleRelRoot, child]) }).Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1' },
                standardUser
            );
            const dupPlan = await new ClonePlanner({ Provider: makeProvider([duplicateRelRoot, child]) }).Plan(
                { EntityName: 'ParentEntity', SourceRecordKey: 'p-1' },
                standardUser
            );

            expect(dupPlan.Edges).toHaveLength(1);
            expect(dupPlan.Hash).toBe(singlePlan.Hash);
        });
    });

    describe('public exports and DesignQualityGate AST invariants', () => {
        it('preserves ClonePlanner and ClonePlannerOptions public API surface', () => {
            const opts: ClonePlannerOptions = { Provider: makeProvider([]) };
            const planner = new ClonePlanner(opts);
            expect(typeof planner.Plan).toBe('function');
        });

        it('satisfies v2.1 DesignQualityGate complexity, size, parameter-count, and duplication limits on ClonePlanner.ts', () => {
            const sourcePath = path.resolve(__dirname, '../ClonePlanner.ts');
            const sourceText = fs.readFileSync(sourcePath, 'utf8');
            const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);

            const functionMetrics: Array<{ name: string; line: number; cognitive: number; params: number }> = [];
            const normalizedTokens: Array<{ norm: string; line: number }> = [];
            const visit = (node: ts.Node): void => {
                if (isFunctionLikeNode(node)) {
                    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
                    const nameNode = 'name' in node ? node.name : undefined;
                    const name = nameNode ? nameNode.getText(sf) : ts.isConstructorDeclaration(node) ? 'constructor' : `anon@${line}`;
                    functionMetrics.push({
                        name,
                        line,
                        cognitive: computeCognitiveComplexity(node),
                        params: node.parameters.length,
                    });
                }
                if (node.getChildCount(sf) === 0 && node.kind !== ts.SyntaxKind.EndOfFileToken) {
                    let norm = ts.tokenToString(node.kind) || node.getText(sf);
                    if (node.kind === ts.SyntaxKind.Identifier) norm = 'ID';
                    else if (node.kind === ts.SyntaxKind.StringLiteral || node.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral) norm = 'STR';
                    else if (node.kind === ts.SyntaxKind.NumericLiteral) norm = 'NUM';
                    normalizedTokens.push({ norm, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
                }
                ts.forEachChild(node, visit);
            };
            visit(sf);

            const maxCognitive = Math.max(...functionMetrics.map((m) => m.cognitive));
            const totalCognitive = functionMetrics.reduce((sum, m) => sum + m.cognitive, 0);
            const { statements, tokens } = countAstStats(sf);

            // Detect >= 40-token duplicated logic regions
            const windowSize = 40;
            const seenWindows = new Map<string, number>();
            const duplicatedWindows: Array<{ line1: number; line2: number }> = [];
            for (let i = 0; i <= normalizedTokens.length - windowSize; i++) {
                const key = normalizedTokens.slice(i, i + windowSize).map((t) => t.norm).join(' ');
                const prev = seenWindows.get(key);
                if (prev !== undefined) {
                    if (i - prev >= windowSize) {
                        duplicatedWindows.push({ line1: normalizedTokens[prev].line, line2: normalizedTokens[i].line });
                    }
                } else {
                    seenWindows.set(key, i);
                }
            }

            expect(maxCognitive).toBeLessThanOrEqual(15);
            expect(totalCognitive).toBeLessThan(401);
            // Baseline on next: 356 executable statements (1.15x = 409), 3318 executable tokens (1.25x = 4147)
            expect(statements).toBeLessThanOrEqual(409);
            expect(tokens).toBeLessThanOrEqual(4147);
            // No single-caller parameter-bag helpers (>= 5 parameters)
            expect(functionMetrics.filter((m) => m.params >= 5)).toEqual([]);
            // Zero duplicated 40-token regions
            expect(duplicatedWindows).toEqual([]);
        });
    });
});
