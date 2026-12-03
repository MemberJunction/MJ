/**
 * Unit tests for MJGraphDecisionClassEntityServer (Frozen Test #12 / D30 / D41) and
 * Slice 5.3 D42 non-human approval scopes on MJGraphConceptEntityServer & MJGraphEdgeEntityServer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
    GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';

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
const OWNER_USER = { ID: '99999999-9999-4999-8999-999999999991', Name: 'Owner', Type: 'Owner', IsActive: true, UserRoles: [] } as unknown as UserInfo;
const APPROVER_USER = { ID: '99999999-9999-4999-8999-999999999992', Name: 'Steward', Type: 'User', IsActive: true, UserRoles: [] } as unknown as UserInfo;
const NON_APPROVER_USER = { ID: '99999999-9999-4999-8999-999999999993', Name: 'Reader', Type: 'User', IsActive: true, UserRoles: [] } as unknown as UserInfo;
const DENIED_USER = { ID: '99999999-9999-4999-8999-999999999994', Name: 'Denied', Type: 'User', IsActive: true, UserRoles: [] } as unknown as UserInfo;

function makeProvider(): IMetadataProvider {
    const graphPermsEntity = {
        ID: 'aaaa1111-1111-4111-8111-111111111111',
        Name: 'MJ: Graph Permissions',
    };
    return {
        ProviderType: 'Database',
        Authorizations: [],
        Entities: [graphPermsEntity],
        EntityByID: (id: string) => (id === graphPermsEntity.ID ? graphPermsEntity : undefined),
        EntityByName: (name: string) => (name === 'MJ: Graph Permissions' ? graphPermsEntity : undefined),
        RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        RunViews: vi.fn().mockResolvedValue([]),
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
    it('stamps ApprovalMode=Policy / AI Reviewer with ApprovedByUserID=null inside narrow scope, while refusing client-supplied stamps and wrong record IDs', async () => {
        const provider = makeProvider();

        // 1. Concept promoted under AI Reviewer scope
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
            },
            () => concept.ValidateAsync(),
        );
        expect(wrongTarget.Success).toBe(false);

        // Matching targetRecordId under AI Reviewer scope succeeds and stamps server-only columns
        const aiApproved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: NON_APPROVER_USER.ID,
                targetRecordId: CONCEPT_ID,
            },
            () => concept.ValidateAsync(),
        );
        expect(aiApproved.Success).toBe(true);
        expect(concept.ApprovalMode).toBe('AI Reviewer');
        expect(concept.ApprovedByUserID).toBeNull();
        expect(concept.ApprovedAt).toBeInstanceOf(Date);

        // 2. Concept promoted under Policy scope
        const policyConcept = new MJGraphConceptEntityServer();
        policyConcept.ID = CONCEPT_ID;
        policyConcept.GraphID = GRAPH_ID;
        policyConcept.IsSaved = true;
        policyConcept.Status = 'Provisional';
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
            },
            () => policyConcept.ValidateAsync(),
        );
        expect(policyRes.Success).toBe(true);
        expect(policyConcept.ApprovalMode).toBe('Policy');
        expect(policyConcept.ApprovedByUserID).toBeNull();
        expect(policyConcept.ApprovedAt).toBeInstanceOf(Date);

        // 3. Client-supplied ApprovalMode is STILL refused even inside the scope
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
            },
            () => forged.ValidateAsync(),
        );
        expect(forgedRes.Success).toBe(false);
        expect(forgedRes.Errors[0].Source).toBe('ApprovalMode');

        // 4. Edge promoted under AI Reviewer & Policy scopes via Save({ SkipAsyncValidation: true })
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
            },
            () => edge.Save({ SkipAsyncValidation: true }),
        );
        expect(edgeSaved).toBe(true);
        expect(edge.ApprovalMode).toBe('AI Reviewer');
        expect(edge.ApprovedByUserID).toBeNull();
        expect(edge.ApprovedAt).toBeInstanceOf(Date);
    });
});
