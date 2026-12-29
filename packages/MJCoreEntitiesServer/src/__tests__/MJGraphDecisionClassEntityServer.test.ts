/**
 * Unit tests for MJGraphDecisionClassEntityServer (Frozen Test #12 / D30 / D41) and
 * Slice 5.3 D42 non-human approval scopes on MJGraphConceptEntityServer & MJGraphEdgeEntityServer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ServerOperationScopeManager,
    WellKnownUserSource,
    type CompositeKey,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import {
    FormatAutoPromotionOperationToken,
    GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
    GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';

const permState = vi.hoisted(() => ({
    allowApproveForUsers: new Set<string>(),
    directDenyForUsers: new Set<string>(),
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    const core = await import('@memberjunction/core');

    class MockBaseServerEntity {
        public IsSaved = false;
        public ContextCurrentUser: UserInfo | undefined;
        public ProviderToUse: object | undefined;
        public TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> };
        public FieldState: Record<string, { Dirty: boolean; OldValue: unknown; Value?: unknown; NotLoaded?: boolean }> = {};
        public SaveCalls = 0;
        public DeleteCalls = 0;
        public ResultHistory: Array<InstanceType<typeof core.BaseEntityResult>> = [];
        public get Fields(): Array<{
            Name: string;
            Dirty: boolean;
            IsPrimaryKey?: boolean;
            ReadOnly?: boolean;
            EntityFieldInfo?: { IsVirtual?: boolean } | null;
        }> {
            return Object.entries(this.FieldState).map(([Name, state]) => ({
                Name,
                Dirty: state.Dirty,
                IsPrimaryKey: Name === 'ID',
                ReadOnly: Name === 'ID' || Name.startsWith('__mj'),
                EntityFieldInfo: { IsVirtual: false },
            }));
        }
        public GetFieldByName(name: string): { Dirty: boolean; OldValue: unknown; Value?: unknown; NotLoaded?: boolean } | undefined {
            return this.FieldState[name];
        }
        public async ValidateAsync(): Promise<InstanceType<typeof core.ValidationResult>> {
            const r = new core.ValidationResult();
            r.Success = true;
            return r;
        }
        public async Save(): Promise<boolean> {
            this.SaveCalls++;
            return true;
        }
        public async Delete(): Promise<boolean> {
            this.DeleteCalls++;
            return true;
        }
        public RegisterResultHistoryEntry(result: InstanceType<typeof core.BaseEntityResult>): void {
            this.ResultHistory.push(result);
        }
        public get LatestResult(): InstanceType<typeof core.BaseEntityResult> | undefined {
            return this.ResultHistory[this.ResultHistory.length - 1];
        }
    }

    class MockMJGraphDecisionClassEntity extends MockBaseServerEntity {
        public ID = '';
        public GraphID = '';
        public DecisionClass = '';
        public Mode: MJGraphDecisionClassEntity['Mode'] = 'Review';
        public LastChangedByUserID: string | null = null;
        public LastChangedAt: Date | null = null;
    }

    class MockMJGraphConceptEntity extends MockBaseServerEntity {
        public ID = '';
        public GraphID = '';
        public ParentID: string | null = null;
        public Name = '';
        public ConceptTypeID = '';
        public AuthorityTierID: string | null = null;
        public Description = '';
        public Specification: string | null = null;
        public Synonyms: string | null = null;
        public Origin: MJGraphConceptEntity['Origin'] = 'Inferred';
        public EffectiveFrom: Date | null = null;
        public EffectiveTo: Date | null = null;
        public Status: MJGraphConceptEntity['Status'] = 'Proposed';
        public ApprovalMode: MJGraphConceptEntity['ApprovalMode'] = null;
        public ApprovedByUserID: string | null = null;
        public ApprovedAt: Date | null = null;
    }

    class MockMJGraphEdgeEntity extends MockBaseServerEntity {
        public ID = '';
        public GraphID = '';
        public EdgeTypeID = '';
        public SourceEntityID = '';
        public SourceRecordID = '';
        public TargetEntityID = '';
        public TargetRecordID = '';
        public Weight = 1;
        public Description: string | null = null;
        public Attributes: string | null = null;
        public Origin: MJGraphEdgeEntity['Origin'] = 'Inferred';
        public Status: MJGraphEdgeEntity['Status'] = 'Proposed';
        public Confidence: number | null = null;
        public AuthorityTierID: string | null = null;
        public ApprovalMode: MJGraphEdgeEntity['ApprovalMode'] = null;
        public ApprovedByUserID: string | null = null;
        public ApprovedAt: Date | null = null;
    }

    class MockGraphPermissionProvider {
        public async CheckPermission(user: UserInfo, _resource: string, _graphId: string, action: string) {
            if (permState.directDenyForUsers.has(user.ID)) {
                return { Allowed: false, MatchedPermission: { Effect: 'Deny' } };
            }
            if (action === 'Admin' && permState.allowApproveForUsers.has(user.ID)) {
                return { Allowed: true, MatchedPermission: { Effect: 'Allow' } };
            }
            return { Allowed: false };
        }
    }

    return {
        ...actual,
        MJGraphDecisionClassEntity: MockMJGraphDecisionClassEntity,
        MJGraphConceptEntity: MockMJGraphConceptEntity,
        MJGraphEdgeEntity: MockMJGraphEdgeEntity,
        GraphPermissionProvider: MockGraphPermissionProvider,
        GetGraphPermissionProvider: () => new MockGraphPermissionProvider(),
    };
});

import {
    GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE,
    MJGraphDecisionClassEntityServer,
} from '../custom/MJGraphDecisionClassEntityServer.server';
import { MJGraphConceptEntityServer } from '../custom/MJGraphConceptEntityServer.server';
import { MJGraphEdgeEntityServer } from '../custom/MJGraphEdgeEntityServer.server';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
const CONCEPT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_CONCEPT_ID = '22222222-2222-4222-8222-222222222229';
const EDGE_ID = '33333333-3333-4333-8333-333333333333';
const CONCEPT_PROPOSAL_ID = '44444444-4444-4444-8444-444444444401';
const POLICY_PROPOSAL_ID = '44444444-4444-4444-8444-444444444402';
const EDGE_PROPOSAL_ID = '44444444-4444-4444-8444-444444444403';
const MODEL_A_ID = '66666666-6666-4666-8666-666666666601';
const MODEL_B_ID = '66666666-6666-4666-8666-666666666602';
const OWNER_USER = { ID: '99999999-9999-4999-8999-999999999991', Name: 'Owner', Type: 'Owner', IsActive: true, UserRoles: [] } as unknown as UserInfo;
const APPROVER_USER = { ID: '99999999-9999-4999-8999-999999999992', Name: 'Steward', Type: 'User', IsActive: true, UserRoles: [] } as unknown as UserInfo;
const NON_APPROVER_USER = { ID: '99999999-9999-4999-8999-999999999993', Name: 'Reader', Type: 'User', IsActive: true, UserRoles: [] } as unknown as UserInfo;
const DENIED_USER = { ID: '99999999-9999-4999-8999-999999999994', Name: 'Denied', Type: 'User', IsActive: true, UserRoles: [] } as unknown as UserInfo;

function makeProvider(options?: { readonly EdgeClassMode?: 'Auto' | 'Review'; readonly EdgeType?: string }): IMetadataProvider {
    const graphPermsEntity = {
        ID: 'aaaa1111-1111-4111-8111-111111111111',
        Name: 'MJ: Graph Permissions',
    };
    const edgeMode = options?.EdgeClassMode ?? 'Auto';
    const edgeType = options?.EdgeType ?? 'RelatesTo';
    const NOTE_SOURCE_ID = '77777777-7777-4777-8777-777777777701';
    const proposalsById: Record<string, Record<string, unknown>> = {
        [CONCEPT_PROPOSAL_ID]: {
            ID: CONCEPT_PROPOSAL_ID,
            UserID: NON_APPROVER_USER.ID,
            Status: 'Awaiting Approval',
            ProposalType: 'Create Canon Concept',
            SourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 2,
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
        },
        [POLICY_PROPOSAL_ID]: {
            ID: POLICY_PROPOSAL_ID,
            UserID: NON_APPROVER_USER.ID,
            Status: 'Awaiting Approval',
            ProposalType: 'Create Canon Concept',
            SourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 2,
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
        },
        [EDGE_PROPOSAL_ID]: {
            ID: EDGE_PROPOSAL_ID,
            UserID: NON_APPROVER_USER.ID,
            Status: 'Awaiting Approval',
            ProposalType: 'Create Graph Edge',
            SourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 2,
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: EDGE_ID,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
        },
    };
    const runView = vi.fn().mockImplementation(async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Graphs') {
            return {
                Success: true,
                Results: [{ ID: GRAPH_ID, ScopeEntityID: null, ScopeRecordID: null, LoadMode: 'OnDemand' }],
                RowCount: 1,
                TotalRowCount: 1,
            };
        }
        if (params.EntityName === 'MJ: Graph Decision Classes') {
            const filter = String(params.ExtraFilter ?? '');
            if (filter.includes('Graph:ExternalAudience')) {
                return {
                    Success: true,
                    Results: [{ GraphID: GRAPH_ID, DecisionClass: 'Graph:ExternalAudience', Mode: 'Auto' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            }
            const rows: Array<{ GraphID: string; DecisionClass: string; Mode: string }> = [
                { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto' },
                { GraphID: GRAPH_ID, DecisionClass: 'Graph:ExternalAudience', Mode: 'Auto' },
            ];
            if (edgeMode === 'Auto') {
                rows.push({ GraphID: GRAPH_ID, DecisionClass: 'Create Graph Edge', Mode: 'Auto' });
            }
            return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length };
        }
        if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
            return {
                Success: true,
                Results: [{ ID: 'ps-1', SourceEntityID: 'e-MJ: Content Item Chunks', SourceRecordID: 'cc-1' }],
                RowCount: 1,
                TotalRowCount: 1,
            };
        }
        if (params.EntityName === 'MJ: Content Item Chunks') {
            return { Success: true, Results: [{ ID: 'cc-1', ContentItemID: 'ci-1' }], RowCount: 1, TotalRowCount: 1 };
        }
        if (params.EntityName === 'MJ: Content Items') {
            return { Success: true, Results: [{ ID: 'ci-1', ContentSourceID: 'cs-1' }], RowCount: 1, TotalRowCount: 1 };
        }
        if (params.EntityName === 'MJ: Content Sources') {
            return {
                Success: true,
                Results: [
                    { ID: 'cs-1', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active' } }) },
                ],
                RowCount: 1,
                TotalRowCount: 1,
            };
        }
        if (params.EntityName === 'MJ: Users') {
            return {
                Success: true,
                Results: [NON_APPROVER_USER, OWNER_USER, APPROVER_USER].map((u) => ({
                    ID: u.ID,
                    Name: u.Name,
                    Email: `${u.Name}@example.com`,
                    Type: u.Type,
                    IsActive: true,
                })),
                RowCount: 3,
                TotalRowCount: 3,
            };
        }
        if (params.EntityName === 'MJ: User Roles') {
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        }
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
    });
    return {
        ProviderType: 'Database',
        Authorizations: [],
        CurrentUser: NON_APPROVER_USER,
        Entities: [graphPermsEntity],
        EntityByID: (id: string) => (id === graphPermsEntity.ID ? graphPermsEntity : undefined),
        EntityByName: (name: string) => ({ ID: name === 'MJ: Graph Permissions' ? graphPermsEntity.ID : `e-${name}`, Name: name }),
        GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
            if (entityName === PROPOSAL_LEDGER_ENTITY) {
                const holder: Record<string, unknown> = {
                    InnerLoad: async (key: CompositeKey) => {
                        const id = String(key.KeyValuePairs[0]?.Value ?? '');
                        const row = proposalsById[id];
                        if (!row) return false;
                        Object.assign(holder, row);
                        return true;
                    },
                };
                return holder;
            }
            if (entityName === 'MJ: Graph Concepts') {
                return {
                    ID: CONCEPT_ID,
                    GraphID: GRAPH_ID,
                    Status: 'Proposed',
                    ConceptType: 'Term',
                    AuthorityTierID: null,
                    InnerLoad: async () => true,
                };
            }
            if (entityName === 'MJ: Graph Edges') {
                return {
                    ID: EDGE_ID,
                    GraphID: GRAPH_ID,
                    Status: 'Proposed',
                    EdgeType: edgeType,
                    SourceEntityID: 'e-MJ: Graph Concepts',
                    SourceRecordID: CONCEPT_ID,
                    TargetEntityID: 'e-MJ: Graph Concepts',
                    TargetRecordID: OTHER_CONCEPT_ID,
                    InnerLoad: async () => true,
                };
            }
            throw new Error(`Unexpected entity '${entityName}'`);
        }),
        RunView: runView,
        RunViews: vi.fn().mockImplementation(async (paramsList: RunViewParams[]) => Promise.all(paramsList.map((p) => runView(p)))),
        RunQuery: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as IMetadataProvider;
}

function makeDecisionClassRow(user: UserInfo, saved = false): MJGraphDecisionClassEntityServer {
    const row = new MJGraphDecisionClassEntityServer();
    row.ID = '55555555-5555-4555-8555-555555555555';
    row.GraphID = GRAPH_ID;
    row.DecisionClass = 'Create Canon Concept';
    row.Mode = 'Auto With Audit';
    row.IsSaved = saved;
    row.ContextCurrentUser = user;
    row.ProviderToUse = makeProvider();
    return row;
}

describe('MJGraphDecisionClassEntityServer — Frozen Test #12', () => {
    beforeEach(() => {
        permState.allowApproveForUsers.clear();
        permState.directDenyForUsers.clear();
        permState.allowApproveForUsers.add(APPROVER_USER.ID);
        permState.directDenyForUsers.add(DENIED_USER.ID);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
    });

    it('refuses non-human / agent (RunAsServerWork) / server-scope writes on create, update, delete, and ReplayOnly', async () => {
        // 1. Bare call outside ClientCrudBoundary
        const bare = makeDecisionClassRow(OWNER_USER, false);
        expect((await bare.ValidateAsync()).Success).toBe(false);
        expect(await bare.Save({ ReplayOnly: true })).toBe(false);
        expect(bare.LatestResult?.Message).toBe(GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE);

        // 2. Inside RunAsServerWork (agent execution context — even nested inside a client CRUD boundary!)
        const agentResult = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            ServerOperationScopeManager.Instance.RunAsServerWork(async () => {
                const row = makeDecisionClassRow(OWNER_USER, true);
                const val = await row.ValidateAsync();
                const del = await row.Delete();
                return { valSuccess: val.Success, delSuccess: del };
            }),
        );
        expect(agentResult.valSuccess).toBe(false);
        expect(agentResult.delSuccess).toBe(false);

        // 3. Inside RunWithAuthority server scope
        const serverScopeResult = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: 'Some.Server.Operation',
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: Graph Decision Classes'],
                    userId: OWNER_USER.ID,
                },
                async () => {
                    const row = makeDecisionClassRow(OWNER_USER, false);
                    return (await row.ValidateAsync()).Success;
                },
            ),
        );
        expect(serverScopeResult).toBe(false);
    });

    it('refuses non-approvers and explicit None denies even inside direct human client CRUD', async () => {
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
            const nonApprover = makeDecisionClassRow(NON_APPROVER_USER, false);
            expect((await nonApprover.ValidateAsync()).Success).toBe(false);
            expect(await nonApprover.Delete()).toBe(false);

            const denied = makeDecisionClassRow(DENIED_USER, true);
            expect((await denied.ValidateAsync()).Success).toBe(false);
            expect(await denied.Save({ SkipAsyncValidation: true })).toBe(false);
            expect(await denied.Delete()).toBe(false);
        });
    });

    it('refuses transaction-variable bindings and client-spoofed LastChangedByUserID / LastChangedAt', async () => {
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
            const txVarRow = makeDecisionClassRow(OWNER_USER, false);
            (txVarRow as unknown as { TransactionGroup: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> } }).TransactionGroup = {
                Variables: [{ EntityObject: txVarRow, Type: 'Use', FieldName: 'Mode' }],
            };
            const txRes = await txVarRow.ValidateAsync();
            expect(txRes.Success).toBe(false);
            expect(txRes.Errors[0].Message).toContain('transaction variables');

            const spoofUserRow = makeDecisionClassRow(OWNER_USER, false);
            spoofUserRow.LastChangedByUserID = APPROVER_USER.ID;
            const spoofRes = await spoofUserRow.ValidateAsync();
            expect(spoofRes.Success).toBe(false);
            expect(spoofRes.Errors[0].Source).toBe('LastChangedByUserID');

            const spoofDateRow = makeDecisionClassRow(OWNER_USER, true);
            (spoofDateRow as unknown as { FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> }).FieldState['LastChangedAt'] = {
                Dirty: true,
                OldValue: null,
            };
            spoofDateRow.LastChangedAt = new Date('2020-01-01T00:00:00Z');
            const spoofDateRes = await spoofDateRow.ValidateAsync();
            expect(spoofDateRes.Success).toBe(false);
            expect(spoofDateRes.Errors[0].Source).toBe('LastChangedAt');
        });
    });

    it('allows direct human Owner and per-graph Approve holder on create/update/delete and server-stamps LastChangedByUserID & LastChangedAt', async () => {
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
            const approverRow = makeDecisionClassRow(APPROVER_USER, false);
            const val = await approverRow.ValidateAsync();
            expect(val.Success).toBe(true);
            expect(approverRow.LastChangedByUserID).toBe(APPROVER_USER.ID);
            expect(approverRow.LastChangedAt).toBeInstanceOf(Date);
            expect(await approverRow.Save()).toBe(true);

            // Second Save with SkipAsyncValidation also stamps and succeeds
            const ownerRow = makeDecisionClassRow(OWNER_USER, true);
            expect(await ownerRow.Save({ SkipAsyncValidation: true })).toBe(true);
            expect(ownerRow.LastChangedByUserID).toBe(OWNER_USER.ID);
            expect(ownerRow.LastChangedAt).toBeInstanceOf(Date);

            // Delete succeeds for direct human Approve holder
            expect(await approverRow.Delete()).toBe(true);
        });
    });
});

describe('Slice 5.3 D42 non-human approval scopes on MJGraphConceptEntityServer & MJGraphEdgeEntityServer', () => {
    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([NON_APPROVER_USER, OWNER_USER]);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('stamps ApprovalMode=AI Reviewer / Policy with ApprovedByUserID=null on verified bound concept scopes and refuses missing tokens or wrong target IDs', async () => {
        const provider = makeProvider();
        const conceptToken = FormatAutoPromotionOperationToken(CONCEPT_PROPOSAL_ID, NON_APPROVER_USER.ID);
        const policyToken = FormatAutoPromotionOperationToken(POLICY_PROPOSAL_ID, NON_APPROVER_USER.ID);

        const concept = new MJGraphConceptEntityServer();
        concept.ID = CONCEPT_ID;
        concept.GraphID = GRAPH_ID;
        concept.IsSaved = true;
        concept.Status = 'Approved';
        concept.ContextCurrentUser = NON_APPROVER_USER;
        concept.ProviderToUse = provider;
        (concept as unknown as { FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> }).FieldState['Status'] = {
            Dirty: true,
            OldValue: 'Proposed',
        };

        // Outside scope, non-approver is refused
        expect((await concept.ValidateAsync()).Success).toBe(false);

        // Wrong targetRecordId is refused
        const wrongTarget = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: OTHER_CONCEPT_ID,
                operationToken: conceptToken,
            },
            () => concept.ValidateAsync(),
        );
        expect(wrongTarget.Success).toBe(false);

        // Missing operationToken is refused (Finding 587)
        const noToken = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: CONCEPT_ID,
            },
            () => concept.ValidateAsync(),
        );
        expect(noToken.Success).toBe(false);

        // Matching targetRecordId + valid bound operationToken + verified DB proposal succeeds
        const aiApproved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: CONCEPT_ID,
                operationToken: conceptToken,
            },
            () => concept.ValidateAsync(),
        );
        expect(aiApproved.Success).toBe(true);
        expect(concept.ApprovalMode).toBe('AI Reviewer');
        expect(concept.ApprovedByUserID).toBeNull();
        expect(concept.ApprovedAt).toBeInstanceOf(Date);

        // Concept promoted under Policy scope
        const policyConcept = new MJGraphConceptEntityServer();
        policyConcept.ID = CONCEPT_ID;
        policyConcept.GraphID = GRAPH_ID;
        policyConcept.IsSaved = true;
        policyConcept.Status = 'Approved';
        policyConcept.ContextCurrentUser = NON_APPROVER_USER;
        policyConcept.ProviderToUse = provider;
        (policyConcept as unknown as { FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> }).FieldState['Status'] = {
            Dirty: true,
            OldValue: 'Proposed',
        };
        const policyRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: CONCEPT_ID,
                operationToken: policyToken,
            },
            () => policyConcept.ValidateAsync(),
        );
        expect(policyRes.Success).toBe(true);
        expect(policyConcept.ApprovalMode).toBe('Policy');
        expect(policyConcept.ApprovedByUserID).toBeNull();
        expect(policyConcept.ApprovedAt).toBeInstanceOf(Date);
    });

    it('refuses client-supplied ApprovalMode inside scope and enforces Use permission on unsaved Draft creates inside auto-approval frames', async () => {
        const provider = makeProvider();
        const conceptToken = FormatAutoPromotionOperationToken(CONCEPT_PROPOSAL_ID, NON_APPROVER_USER.ID);
        const policyToken = FormatAutoPromotionOperationToken(POLICY_PROPOSAL_ID, NON_APPROVER_USER.ID);

        const forged = new MJGraphConceptEntityServer();
        forged.ID = CONCEPT_ID;
        forged.GraphID = GRAPH_ID;
        forged.IsSaved = true;
        forged.Status = 'Approved';
        forged.ApprovalMode = 'Person';
        forged.ContextCurrentUser = NON_APPROVER_USER;
        forged.ProviderToUse = provider;
        (forged as unknown as { FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> }).FieldState['Status'] = {
            Dirty: true,
            OldValue: 'Proposed',
        };
        (forged as unknown as { FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> }).FieldState['ApprovalMode'] = {
            Dirty: true,
            OldValue: null,
        };
        const forgedRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: CONCEPT_ID,
                operationToken: policyToken,
            },
            () => forged.ValidateAsync(),
        );
        expect(forgedRes.Success).toBe(false);
        expect(forgedRes.Errors[0].Source).toBe('ApprovalMode');

        // Finding 645: unsaved Draft concept create inside auto-approval frame STILL enforces Use permission
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValueOnce(false);
        const unsavedDraft = new MJGraphConceptEntityServer();
        unsavedDraft.ID = OTHER_CONCEPT_ID;
        unsavedDraft.GraphID = GRAPH_ID;
        unsavedDraft.IsSaved = false;
        unsavedDraft.Status = 'Draft';
        unsavedDraft.ContextCurrentUser = NON_APPROVER_USER;
        unsavedDraft.ProviderToUse = provider;
        const unsavedDraftRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: CONCEPT_ID,
                operationToken: conceptToken,
            },
            () => unsavedDraft.ValidateAsync(),
        );
        expect(unsavedDraftRes.Success).toBe(false);
    });

    it('stamps ApprovalMode=AI Reviewer on edges via Save(SkipAsyncValidation) and refuses edges in Review mode with exact reason (Findings 640 & 660)', async () => {
        const provider = makeProvider();
        const edgeToken = FormatAutoPromotionOperationToken(EDGE_PROPOSAL_ID, NON_APPROVER_USER.ID);

        const edge = new MJGraphEdgeEntityServer();
        edge.ID = EDGE_ID;
        edge.GraphID = GRAPH_ID;
        edge.IsSaved = true;
        edge.Status = 'Approved';
        edge.ContextCurrentUser = NON_APPROVER_USER;
        edge.ProviderToUse = provider;
        (edge as unknown as { FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> }).FieldState['Status'] = {
            Dirty: true,
            OldValue: 'Proposed',
        };
        const edgeSaved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Edges'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: EDGE_ID,
                operationToken: edgeToken,
            },
            () => edge.Save({ SkipAsyncValidation: true }),
        );
        expect(edgeSaved).toBe(true);
        expect(edge.ApprovalMode).toBe('AI Reviewer');
        expect(edge.ApprovedByUserID).toBeNull();
        expect(edge.ApprovedAt).toBeInstanceOf(Date);

        // Frozen Test #9 on MJGraphEdgeEntityServer: edge in Review mode is REFUSED with exact reason
        const reviewProvider = makeProvider({ EdgeClassMode: 'Review' });
        const reviewEdge = new MJGraphEdgeEntityServer();
        reviewEdge.ID = EDGE_ID;
        reviewEdge.GraphID = GRAPH_ID;
        reviewEdge.IsSaved = true;
        reviewEdge.Status = 'Approved';
        reviewEdge.ContextCurrentUser = NON_APPROVER_USER;
        reviewEdge.ProviderToUse = reviewProvider;
        (reviewEdge as unknown as { FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> }).FieldState['Status'] = {
            Dirty: true,
            OldValue: 'Proposed',
        };
        const reviewEdgeSaved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Edges'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: EDGE_ID,
                operationToken: edgeToken,
            },
            () => reviewEdge.Save({ SkipAsyncValidation: true }),
        );
        expect(reviewEdgeSaved).toBe(false);
        expect(reviewEdge.LatestResult?.CompleteMessage ?? '').toMatch(/D30 Review mode: no concept or edge may become Approved or Provisional without a person/i);
    });

    it('Findings 617 & 982: enforces case-insensitive uniqueness under system authority and fails closed when provider/system user is unavailable', async () => {
        const existingId = '55555555-5555-4555-8555-555555555501';
        const runViewSpy = vi.fn().mockImplementation(async (params: { EntityName?: string }) => {
            if (params?.EntityName === 'MJ: Graphs') {
                return { Success: true, Results: [{ ID: GRAPH_ID, Name: 'Shared Graph', ScopeEntityID: null, ScopeRecordID: null }] };
            }
            return {
                Success: true,
                Results: [{ ID: existingId, DecisionClass: 'Create Canon Concept:Term' }],
            };
        });
        const providerWithClasses = {
            Entities: [
                { ID: 'aaaa1111-1111-4111-8111-111111111110', Name: 'MJ: Graphs' },
                { ID: 'aaaa1111-1111-4111-8111-111111111111', Name: 'MJ: Graph Permissions' },
                { ID: 'aaaa1111-1111-4111-8111-111111111112', Name: 'MJ: Graph Decision Classes' },
            ],
            EntityByID: () => undefined,
            EntityByName: (name: string) =>
                name === 'MJ: Graphs' || name === 'MJ: Graph Permissions' || name === 'MJ: Graph Decision Classes'
                    ? { ID: 'aaaa1111-1111-4111-8111-111111111111', Name: name }
                    : undefined,
            RunView: runViewSpy,
            RunViews: vi.fn().mockResolvedValue([]),
        } as unknown as IMetadataProvider;

        const dup = new MJGraphDecisionClassEntityServer();
        dup.ID = '55555555-5555-4555-8555-555555555502';
        dup.GraphID = GRAPH_ID;
        dup.DecisionClass = 'create canon concept:term';
        dup.Mode = 'Auto With Audit';
        dup.ContextCurrentUser = APPROVER_USER;
        dup.ProviderToUse = providerWithClasses;

        const validation = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => dup.ValidateAsync());
        expect(validation.Success).toBe(false);
        expect(validation.Errors[0]?.Message).toMatch(/already exists on this graph \(case-insensitive match/i);
        // Finding 982: RunView MUST execute as system user (OWNER_USER mock), not APPROVER_USER
        expect(runViewSpy).toHaveBeenCalledWith(expect.anything(), OWNER_USER);

        // Finding 982: fail closed if MJ: Graph Decision Classes entity metadata is missing
        const missingMetaProvider = {
            ...providerWithClasses,
            EntityByName: (name: string) =>
                name === 'MJ: Graphs' || name === 'MJ: Graph Permissions' ? { ID: 'aaaa1111-1111-4111-8111-111111111111', Name: name } : undefined,
        } as unknown as IMetadataProvider;
        dup.ProviderToUse = missingMetaProvider;
        const missingMetaRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => dup.ValidateAsync());
        expect(missingMetaRes.Success).toBe(false);
        expect(missingMetaRes.Errors[0]?.Message).toMatch(/metadata provider is unavailable/i);

        // Finding 982: fail closed if system user cannot be resolved
        dup.ProviderToUse = providerWithClasses;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValueOnce(null);
        const noSysUserRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => dup.ValidateAsync());
        expect(noSysUserRes.Success).toBe(false);
        expect(noSysUserRes.Errors[0]?.Message).toMatch(/MJ system user could not be resolved/i);
    });
});
