/**
 * Unit tests for `MJGraphConceptEntityServer.server.ts`: pure fail-closed governance rules
 * (`GraphConceptSaveNeedsApproval`, `EvaluateGraphConceptApproval`, `GraphConceptDeleteRefusal`),
 * Content Pipeline approval scope, client CRUD boundary masking, and `ValidateAsync` / `Delete`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
    ServerOperationScopeManager,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
    GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION,
    MJGraphConceptEntity,
    MJGraphConceptSchema,
} from '@memberjunction/core-entities';

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    const core = await import('@memberjunction/core');

    /** Settable stand-in for generated `MJGraphConceptEntity`; base validation always succeeds. */
    class MockMJGraphConceptEntity {
        public ID = '';
        public GraphID = '';
        public ParentID: string | null = null;
        public Name = '';
        public ConceptTypeID = '';
        public AuthorityTierID: string | null = null;
        public Description = '';
        public Specification: string | null = null;
        public Synonyms: string | null = null;
        public Origin: MJGraphConceptEntity['Origin'] = 'Declared';
        public EffectiveFrom: Date | null = null;
        public EffectiveTo: Date | null = null;
        public Status: MJGraphConceptEntity['Status'] = 'Draft';
        public ApprovalMode: MJGraphConceptEntity['ApprovalMode'] = null;
        public ApprovedByUserID: string | null = null;
        public ApprovedAt: Date | null = null;
        public IsSaved = false;
        public ContextCurrentUser: UserInfo | undefined;
        public ProviderToUse: object | undefined;
        public TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> };
        public FieldState: Record<string, { Dirty: boolean; OldValue: unknown; NotLoaded?: boolean }> = {};
        public ExtraFields: Array<{
            Name: string;
            Dirty: boolean;
            IsPrimaryKey?: boolean;
            ReadOnly?: boolean;
            EntityFieldInfo?: { IsVirtual?: boolean } | null;
        }> = [];
        public get Fields(): Array<{
            Name: string;
            Dirty: boolean;
            IsPrimaryKey?: boolean;
            ReadOnly?: boolean;
            EntityFieldInfo?: { IsVirtual?: boolean } | null;
        }> {
            const stateFields = Object.entries(this.FieldState).map(([Name, state]) => ({
                Name,
                Dirty: state.Dirty,
                IsPrimaryKey: Name === 'ID',
                ReadOnly: Name === 'ID' || Name.startsWith('__mj'),
                EntityFieldInfo: { IsVirtual: false },
            }));
            return [...stateFields, ...this.ExtraFields];
        }
        public GetFieldByName(name: string): { Dirty: boolean; OldValue: unknown; NotLoaded?: boolean } | undefined {
            return this.FieldState[name];
        }
        public async ValidateAsync(): Promise<InstanceType<typeof core.ValidationResult>> {
            const r = new core.ValidationResult();
            r.Success = true;
            return r;
        }
        public SaveCalls = 0;
        public async Save(): Promise<boolean> {
            this.SaveCalls++;
            return true;
        }
        public DeleteCalls = 0;
        public async Delete(): Promise<boolean> {
            this.DeleteCalls++;
            return true;
        }
        public ResultHistory: Array<InstanceType<typeof core.BaseEntityResult>> = [];
        public RegisterResultHistoryEntry(result: InstanceType<typeof core.BaseEntityResult>): void {
            this.ResultHistory.push(result);
        }
        public get LatestResult(): InstanceType<typeof core.BaseEntityResult> | undefined {
            return this.ResultHistory[this.ResultHistory.length - 1];
        }
    }

    return {
        ...actual,
        MJGraphConceptEntity: MockMJGraphConceptEntity,
    };
});

import {
    CONCEPT_UNGOVERNED_EXCLUSIONS,
    CONCEPT_VECTOR_SYNC_FIELDS,
    EvaluateGraphConceptApproval,
    GraphConceptDeleteRefusal,
    GraphConceptSaveNeedsApproval,
    HasGovernedConceptFieldChanges,
    InvalidateGraphBuildingEnabledCache,
    IsGovernedConceptFieldName,
    IsPipelinePolicyApprovedConceptCreate,
    MJGraphConceptEntityServer,
    RegisterGraphConceptVectorDeleteHandler,
    RegisterGraphConceptVectorSyncHandler,
    RunWithSuppressedGraphConceptVectorSync,
    type ConceptFieldStateView,
    type GraphConceptApprovalInput,
} from '../custom/MJGraphConceptEntityServer.server';
import * as verdictGuards from '../custom/GraphContradictionSweepVerdictGuards.server';

const APPROVE_AUTH_ID = 'F0000001-0000-0000-0000-000000000002';
const STAFF_ROLE_ID = 'F0000002-0000-0000-0000-000000000001';
const CURATOR_ROLE_ID = 'F0000002-0000-0000-0000-000000000002';

function userWithRoles(id: string, roleIds: string[], type: UserInfo['Type'] = 'User'): UserInfo {
    return {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: type,
        UserRoles: roleIds.map((RoleID) => ({ UserID: id, RoleID, RoleName: RoleID })),
    } as unknown as UserInfo;
}

const staff = userWithRoles('u-staff', [STAFF_ROLE_ID]);
const curator = userWithRoles('u-curator', [CURATOR_ROLE_ID]);

function makeApproveAuthorizations(): AuthorizationInfo[] {
    const owningProvider = {
        AuthorizationRoles: [
            new AuthorizationRoleInfo({ ID: 'ar-concept-1', AuthorizationID: APPROVE_AUTH_ID, RoleID: CURATOR_ROLE_ID, Type: 'Allow' }),
        ],
    } as unknown as IMetadataProvider;
    return [
        new AuthorizationInfo(
            { ID: APPROVE_AUTH_ID, Name: GRAPH_APPROVE_EDGES_AUTHORIZATION, ParentID: null, IsActive: true },
            owningProvider,
        ),
    ];
}

function makeProvider(
    authorizations: AuthorizationInfo[] = [],
    contentSources: Array<{ ID: string; GraphID: string | null; Configuration: string | null }> = [],
): object {
    const runView = async (params?: RunViewParams): Promise<RunViewResult> => {
        if (params?.EntityName === 'MJ: Graphs') {
            const match = /ID\s*=\s*'([^']+)'/i.exec(params.ExtraFilter ?? '');
            const graphRow = { ID: match ? match[1] : 'graph-shared-test', Name: 'Shared Test Graph', ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' };
            return {
                Success: true,
                Results: [graphRow],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        }
        const results = params?.EntityName === 'MJ: Content Sources' ? contentSources : [];
        return {
            Success: true,
            Results: results,
            RowCount: results.length,
            TotalRowCount: results.length,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        };
    };
    return {
        Entities: [],
        Authorizations: authorizations,
        EntityByName: (name: string) =>
            name === 'MJ: AI Agent Learning Cycle Proposals' || name === 'MJ: Graphs' ? { ID: `e-${name}`, Name: name } : undefined,
        EntityByID: () => undefined,
        RunView: runView,
        RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> => Promise.all(params.map((p) => runView(p))),
        RunQuery: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
    };
}

function approvalInput(overrides: Partial<GraphConceptApprovalInput> = {}): GraphConceptApprovalInput {
    return {
        IsSaved: true,
        PreviousStatus: 'Proposed',
        NextStatus: 'Approved',
        GovernedFieldsChanged: false,
        User: staff,
        Authorizations: makeApproveAuthorizations(),
        InPipelineApprovalScope: false,
        ...overrides,
    };
}

describe('MJGraphConceptEntityServer governance rules', () => {
    it('lets anyone create Draft or Proposed concepts (including DB default null/undefined)', () => {
        for (const NextStatus of ['Draft', 'Proposed', null, undefined] as const) {
            const input = approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus });
            expect(GraphConceptSaveNeedsApproval(input)).toBe(false);
            expect(EvaluateGraphConceptApproval(input)).toBeNull();
        }
    });

    it('gates creating Approved, Deprecated, or Provisional concepts behind Graph: Approve Edges', () => {
        for (const NextStatus of ['Approved', 'Deprecated', 'Provisional'] as const) {
            const byStaff = approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus, User: staff });
            expect(GraphConceptSaveNeedsApproval(byStaff)).toBe(true);
            const error = EvaluateGraphConceptApproval(byStaff);
            expect(error).not.toBeNull();
            expect(error!.Message).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);

            const byCurator = { ...byStaff, User: curator };
            expect(EvaluateGraphConceptApproval(byCurator)).toBeNull();
        }
    });

    it('permits Draft <-> Proposed transitions without Graph: Approve Edges', () => {
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Draft', NextStatus: 'Proposed' }))).toBe(false);
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Proposed', NextStatus: 'Draft' }))).toBe(false);
    });

    it('gates every transition to or from Approved, Deprecated, or Provisional', () => {
        const gatedPairs: Array<[MJGraphConceptEntity['Status'], MJGraphConceptEntity['Status']]> = [
            ['Draft', 'Approved'],
            ['Proposed', 'Approved'],
            ['Draft', 'Deprecated'],
            ['Proposed', 'Deprecated'],
            ['Draft', 'Provisional'],
            ['Proposed', 'Provisional'],
            ['Approved', 'Proposed'],
            ['Approved', 'Draft'],
            ['Approved', 'Deprecated'],
            ['Approved', 'Provisional'],
            ['Deprecated', 'Proposed'],
            ['Deprecated', 'Draft'],
            ['Deprecated', 'Approved'],
            ['Deprecated', 'Provisional'],
            ['Provisional', 'Proposed'],
            ['Provisional', 'Draft'],
            ['Provisional', 'Approved'],
            ['Provisional', 'Deprecated'],
        ];
        for (const [PreviousStatus, NextStatus] of gatedPairs) {
            const byStaff = approvalInput({ PreviousStatus, NextStatus, User: staff });
            expect(GraphConceptSaveNeedsApproval(byStaff)).toBe(true);
            expect(EvaluateGraphConceptApproval(byStaff)).not.toBeNull();
            expect(EvaluateGraphConceptApproval({ ...byStaff, User: curator })).toBeNull();
        }
    });

    it('gates editing governed fields on Approved, Deprecated, or Provisional concepts, while permitting Draft/Proposed edits', () => {
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Approved', NextStatus: 'Approved', GovernedFieldsChanged: true }))).toBe(true);
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Deprecated', NextStatus: 'Deprecated', GovernedFieldsChanged: true }))).toBe(true);
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Provisional', NextStatus: 'Provisional', GovernedFieldsChanged: true }))).toBe(true);
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Approved', NextStatus: 'Approved', GovernedFieldsChanged: false }))).toBe(false);
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Provisional', NextStatus: 'Provisional', GovernedFieldsChanged: false }))).toBe(false);
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Draft', NextStatus: 'Draft', GovernedFieldsChanged: true }))).toBe(false);
        expect(GraphConceptSaveNeedsApproval(approvalInput({ PreviousStatus: 'Proposed', NextStatus: 'Proposed', GovernedFieldsChanged: true }))).toBe(false);
    });

    it('fails closed when PreviousStatus is missing on an update, when User is missing, or when authorizations are unseeded', () => {
        expect(EvaluateGraphConceptApproval(approvalInput({ PreviousStatus: null, NextStatus: 'Proposed' }))).not.toBeNull();
        expect(EvaluateGraphConceptApproval(approvalInput({ User: undefined }))).not.toBeNull();
        expect(EvaluateGraphConceptApproval(approvalInput({ User: curator, Authorizations: [] }))).not.toBeNull();
    });

    it('allows only new Approved concept creates inside the pipeline scope', () => {
        expect(IsPipelinePolicyApprovedConceptCreate(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Approved', InPipelineApprovalScope: true }))).toBe(true);
        expect(EvaluateGraphConceptApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Approved', InPipelineApprovalScope: true, User: staff }))).toBeNull();

        // Pipeline scope must NEVER allow status changes, deprecations, Provisional creates, or edits to existing concepts
        expect(EvaluateGraphConceptApproval(approvalInput({ IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', InPipelineApprovalScope: true, User: staff }))).not.toBeNull();
        expect(EvaluateGraphConceptApproval(approvalInput({ IsSaved: true, PreviousStatus: 'Approved', NextStatus: 'Approved', GovernedFieldsChanged: true, InPipelineApprovalScope: true, User: staff }))).not.toBeNull();
        expect(EvaluateGraphConceptApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Deprecated', InPipelineApprovalScope: true, User: staff }))).not.toBeNull();
        expect(EvaluateGraphConceptApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Provisional', InPipelineApprovalScope: true, User: staff }))).not.toBeNull();

        // Pipeline scope must NEVER exempt variable-driven Status or ID mutations
        expect(IsPipelinePolicyApprovedConceptCreate(approvalInput({ IsSaved: false, NextStatus: 'Approved', InPipelineApprovalScope: true, StatusOrIdSetByVariable: true }))).toBe(false);
        expect(EvaluateGraphConceptApproval(approvalInput({ IsSaved: false, NextStatus: 'Approved', InPipelineApprovalScope: true, StatusOrIdSetByVariable: true, User: staff }))).not.toBeNull();
    });

    it('inverts field governance so only Status and __mj* are exempt by name', () => {
        expect(CONCEPT_UNGOVERNED_EXCLUSIONS).toEqual(['Status']);
        expect(IsGovernedConceptFieldName('Status')).toBe(false);
        expect(IsGovernedConceptFieldName('status')).toBe(false);
        expect(IsGovernedConceptFieldName('__mj_CreatedAt')).toBe(false);
        expect(IsGovernedConceptFieldName('__mj_UpdatedAt')).toBe(false);
        expect(IsGovernedConceptFieldName('Origin')).toBe(true);
        expect(IsGovernedConceptFieldName('EffectiveFrom')).toBe(true);
        expect(IsGovernedConceptFieldName('EffectiveTo')).toBe(true);
        expect(IsGovernedConceptFieldName('HypotheticalNewDomainColumn')).toBe(true);
    });

    it('gates deleting Approved, Deprecated, Provisional, or unknown-status concepts behind Graph: Approve Edges unless Inferred in retraction scope', () => {
        const auths = makeApproveAuthorizations();
        expect(GraphConceptDeleteRefusal('Draft', staff, auths)).toBeNull();
        expect(GraphConceptDeleteRefusal('Proposed', staff, auths)).toBeNull();
        expect(GraphConceptDeleteRefusal('Approved', staff, auths)).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal('Deprecated', staff, auths)).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal('Provisional', staff, auths)).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal(null, staff, auths)).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal('Approved', curator, auths)).toBeNull();
        expect(GraphConceptDeleteRefusal('Deprecated', curator, auths)).toBeNull();
        expect(GraphConceptDeleteRefusal('Provisional', curator, auths)).toBeNull();

        // Pipeline retraction allows Inferred Approved/Provisional only inside retraction scope, never Declared/Deprecated/null
        expect(GraphConceptDeleteRefusal('Approved', staff, auths, { InScope: true, Origin: 'Inferred' })).toBeNull();
        expect(GraphConceptDeleteRefusal('Provisional', staff, auths, { InScope: true, Origin: 'Inferred' })).toBeNull();
        expect(GraphConceptDeleteRefusal('Approved', staff, auths, { InScope: false, Origin: 'Inferred' })).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal('Approved', staff, auths, { InScope: true, Origin: 'Declared' })).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal('Provisional', staff, auths, { InScope: true, Origin: 'Declared' })).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal('Deprecated', staff, auths, { InScope: true, Origin: 'Inferred' })).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal('Approved', staff, auths, { InScope: true, Origin: null })).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        expect(GraphConceptDeleteRefusal(null, staff, auths, { InScope: true, Origin: 'Inferred' })).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
    });
});

describe('MJGraphConceptEntityServer.ValidateAsync & Delete', () => {
    interface MockConceptInternal {
        IsSaved: boolean;
        ContextCurrentUser: UserInfo;
        ProviderToUse: object;
        FieldState: Record<string, { Dirty: boolean; OldValue: unknown; NotLoaded?: boolean }>;
        ExtraFields: ConceptFieldStateView[];
        TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> };
        SaveCalls: number;
        DeleteCalls: number;
    }

    function asInternal(concept: MJGraphConceptEntityServer): MockConceptInternal {
        return concept as unknown as MockConceptInternal;
    }

    function makeConcept(
        status: MJGraphConceptEntity['Status'],
        user: UserInfo,
        authorizations: AuthorizationInfo[] = makeApproveAuthorizations(),
        origin: MJGraphConceptEntity['Origin'] = 'Declared',
    ): MJGraphConceptEntityServer {
        const concept = new MJGraphConceptEntityServer();
        concept.GraphID = 'E0000001-0000-0000-0000-000000000001';
        concept.Name = 'Test Concept';
        concept.ConceptTypeID = 'C0000001-0000-0000-0000-000000000001';
        concept.Description = 'Concise description.';
        concept.Origin = origin;
        concept.Status = status;
        const internal = asInternal(concept);
        internal.IsSaved = false;
        internal.ContextCurrentUser = user;
        internal.ProviderToUse = makeProvider(authorizations);
        return concept;
    }

    function markSaved(
        concept: MJGraphConceptEntityServer,
        previousStatus: MJGraphConceptEntity['Status'],
        dirty: string[] = [],
        previousOrigin: MJGraphConceptEntity['Origin'] = concept.Origin,
    ): void {
        const internal = asInternal(concept);
        internal.IsSaved = true;
        internal.FieldState = {
            Status: { Dirty: previousStatus !== concept.Status, OldValue: previousStatus },
            Origin: { Dirty: previousOrigin !== concept.Origin, OldValue: previousOrigin },
        };
        for (const f of dirty) {
            internal.FieldState[f] = {
                Dirty: true,
                OldValue: f === 'Origin' ? previousOrigin : 'old',
            };
        }
    }

    function inConceptPipelineScope<T>(user: UserInfo, work: () => Promise<T>): Promise<T> {
        return ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Concepts'], userId: user.ID },
            work,
        );
    }

    function inConceptRetractionScope<T>(user: UserInfo, work: () => Promise<T>): Promise<T> {
        return ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Concepts'], userId: user.ID },
            work,
        );
    }

    const mockSysUser = userWithRoles('00000000-0000-4000-8000-000000000001', [], 'Owner');

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(mockSysUser);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('refuses creating Approved, Deprecated, or Provisional concepts without authorization and allows Draft/Proposed with populated dirty fields', async () => {
        for (const gatedStatus of ['Approved', 'Deprecated', 'Provisional'] as const) {
            const denied = await makeConcept(gatedStatus, staff).ValidateAsync();
            expect(denied.Success).toBe(false);
            expect(denied.Errors.some((e) => e.Source === 'Status' && e.Message.includes(GRAPH_APPROVE_EDGES_AUTHORIZATION))).toBe(true);

            const allowed = await makeConcept(gatedStatus, curator).ValidateAsync();
            expect(allowed.Success).toBe(true);
        }

        const draft = makeConcept('Draft', staff);
        asInternal(draft).ExtraFields = [{ Name: 'HypotheticalNewColumn', Dirty: true, IsPrimaryKey: false, ReadOnly: false, EntityFieldInfo: { IsVirtual: false } }];
        expect((await draft.ValidateAsync()).Success).toBe(true);

        const proposed = makeConcept('Proposed', staff);
        asInternal(proposed).ExtraFields = [{ Name: 'HypotheticalNewColumn', Dirty: true, IsPrimaryKey: false, ReadOnly: false, EntityFieldInfo: { IsVirtual: false } }];
        expect((await proposed.ValidateAsync()).Success).toBe(true);
    });

    it('accepts new Approved concepts inside the pipeline scope and masks it inside ClientCrudBoundary', async () => {
        const ok = await inConceptPipelineScope(staff, () => makeConcept('Approved', staff).ValidateAsync());
        expect(ok.Success).toBe(true);

        const wrongUser = await inConceptPipelineScope(curator, () => makeConcept('Approved', staff).ValidateAsync());
        expect(wrongUser.Success).toBe(false);

        const edgeOnlyScope = await ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Edges'], userId: staff.ID },
            () => makeConcept('Approved', staff).ValidateAsync(),
        );
        expect(edgeOnlyScope.Success).toBe(false);

        const maskedApi = await inConceptPipelineScope(staff, () =>
            ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => makeConcept('Approved', staff).ValidateAsync()),
        );
        expect(maskedApi.Success).toBe(false);
    });

    it('governs every non-Status, non-__mj, non-PK, non-virtual schema column on MJGraphConceptEntity across Approved, Deprecated, and Provisional', async () => {
        const nonEditableSchemaColumns = new Set(['ID', 'Status', '__mj_CreatedAt', '__mj_UpdatedAt', 'Graph', 'Parent', 'ConceptType', 'AuthorityTier', 'ApprovedByUser']);
        const serverOwnedStampColumns = new Set(['ApprovalMode', 'ApprovedByUserID', 'ApprovedAt']);
        const updatableColumns = Object.keys(MJGraphConceptSchema.shape).filter((col) => !nonEditableSchemaColumns.has(col));

        expect(updatableColumns).toEqual(
            expect.arrayContaining(['GraphID', 'ParentID', 'Name', 'ConceptTypeID', 'AuthorityTierID', 'Description', 'Specification', 'Synonyms', 'Origin', 'EffectiveFrom', 'EffectiveTo', 'ApprovalMode', 'ApprovedByUserID', 'ApprovedAt']),
        );

        for (const governedStatus of ['Approved', 'Deprecated', 'Provisional'] as const) {
            for (const field of updatableColumns) {
                const byStaff = makeConcept(governedStatus, staff);
                markSaved(byStaff, governedStatus, [field]);
                const denied = await byStaff.ValidateAsync();
                expect(denied.Success, `Expected ${governedStatus}.${field} edit to be denied for staff`).toBe(false);

                const byCurator = makeConcept(governedStatus, curator);
                markSaved(byCurator, governedStatus, [field]);
                const curatorResult = await byCurator.ValidateAsync();
                if (serverOwnedStampColumns.has(field)) {
                    // D42: server-owned approval stamp columns are refused even for curators
                    expect(curatorResult.Success, `Expected ${governedStatus}.${field} client edit to be refused for curator (D42)`).toBe(false);
                } else {
                    expect(curatorResult.Success, `Expected ${governedStatus}.${field} edit to be allowed for curator`).toBe(true);
                }
            }
        }
    });

    it('enforces D42 approval stamps: stamps Person on approve/provisional, Policy on pipeline create, clears on leaving Approved/Provisional, and refuses client spoofing', async () => {
        // 1. Curator creating Approved or Provisional concept gets Person stamp
        for (const targetStatus of ['Approved', 'Provisional'] as const) {
            const created = makeConcept(targetStatus, curator);
            const res = await created.ValidateAsync();
            expect(res.Success).toBe(true);
            expect(created.ApprovalMode).toBe('Person');
            expect(created.ApprovedByUserID).toBe(curator.ID);
            expect(created.ApprovedAt).toBeInstanceOf(Date);
            // Calling ValidateAsync a second time on the same server-stamped instance succeeds
            expect((await created.ValidateAsync()).Success).toBe(true);
        }

        // 2. Pipeline policy-approved create gets Policy stamp with null ApprovedByUserID
        const pipelineConcept = makeConcept('Approved', staff, makeApproveAuthorizations(), 'Inferred');
        const pipelineRes = await inConceptPipelineScope(staff, () => pipelineConcept.ValidateAsync());
        expect(pipelineRes.Success).toBe(true);
        expect(pipelineConcept.ApprovalMode).toBe('Policy');
        expect(pipelineConcept.ApprovedByUserID).toBeNull();
        expect(pipelineConcept.ApprovedAt).toBeInstanceOf(Date);

        // 3. Leaving Approved or Provisional clears all three stamp columns
        for (const fromStatus of ['Approved', 'Provisional'] as const) {
            for (const toStatus of ['Draft', 'Proposed', 'Deprecated'] as const) {
                const concept = makeConcept(toStatus, curator);
                concept.ApprovalMode = 'Person';
                concept.ApprovedByUserID = curator.ID;
                concept.ApprovedAt = new Date('2026-11-28T00:00:00Z');
                markSaved(concept, fromStatus);
                const res = await concept.ValidateAsync();
                expect(res.Success).toBe(true);
                expect(concept.ApprovalMode).toBeNull();
                expect(concept.ApprovedByUserID).toBeNull();
                expect(concept.ApprovedAt).toBeNull();
            }
        }

        // 4. Client setting any stamp column on create is refused for BOTH staff and curator
        for (const actor of [staff, curator]) {
            const spoofMode = makeConcept('Draft', actor);
            spoofMode.ApprovalMode = 'Person';
            expect((await spoofMode.ValidateAsync()).Success).toBe(false);

            const spoofUser = makeConcept('Proposed', actor);
            spoofUser.ApprovedByUserID = curator.ID;
            expect((await spoofUser.ValidateAsync()).Success).toBe(false);

            const spoofAt = makeConcept('Proposed', actor);
            spoofAt.ApprovedAt = new Date();
            expect((await spoofAt.ValidateAsync()).Success).toBe(false);
        }

        // 5. TransactionGroup Use variable on any stamp column is refused
        for (const stampField of ['ApprovalMode', 'ApprovedByUserID', 'ApprovedAt'] as const) {
            const txConcept = makeConcept('Approved', curator);
            asInternal(txConcept).TransactionGroup = {
                Variables: [{ EntityObject: txConcept, Type: 'Use', FieldName: stampField }],
            };
            expect((await txConcept.ValidateAsync()).Success).toBe(false);
        }
    });

    it('governs any newly added updatable column on MJGraphConceptEntity by default on Approved, Deprecated, and Provisional concepts', async () => {
        const newColumnName = 'NewDomainGovernanceColumn';
        for (const governedStatus of ['Approved', 'Deprecated', 'Provisional'] as const) {
            const byStaff = makeConcept(governedStatus, staff);
            markSaved(byStaff, governedStatus);
            asInternal(byStaff).ExtraFields = [
                {
                    Name: newColumnName,
                    Dirty: true,
                    IsPrimaryKey: false,
                    ReadOnly: false,
                    EntityFieldInfo: { IsVirtual: false },
                },
            ];
            const denied = await byStaff.ValidateAsync();
            expect(denied.Success).toBe(false);
            expect(denied.Errors.some((e) => e.Message.includes(GRAPH_APPROVE_EDGES_AUTHORIZATION))).toBe(true);

            const byCurator = makeConcept(governedStatus, curator);
            markSaved(byCurator, governedStatus);
            asInternal(byCurator).ExtraFields = [
                {
                    Name: newColumnName,
                    Dirty: true,
                    IsPrimaryKey: false,
                    ReadOnly: false,
                    EntityFieldInfo: { IsVirtual: false },
                },
            ];
            expect((await byCurator.ValidateAsync()).Success).toBe(true);
        }
    });

    it('does not trigger false-positive governance errors for Status-only clean saves, __mj* columns, primary keys, or ReadOnly/virtual view fields', async () => {
        for (const governedStatus of ['Approved', 'Deprecated', 'Provisional'] as const) {
            const concept = makeConcept(governedStatus, staff);
            markSaved(concept, governedStatus);
            asInternal(concept).ExtraFields = [
                { Name: 'ID', Dirty: true, IsPrimaryKey: true, ReadOnly: true, EntityFieldInfo: { IsVirtual: false } },
                { Name: '__mj_UpdatedAt', Dirty: true, IsPrimaryKey: false, ReadOnly: false, EntityFieldInfo: { IsVirtual: false } },
                { Name: 'Graph', Dirty: true, IsPrimaryKey: false, ReadOnly: true, EntityFieldInfo: { IsVirtual: true } },
                { Name: 'ReadOnlyProjection', Dirty: true, IsPrimaryKey: false, ReadOnly: true, EntityFieldInfo: { IsVirtual: false } },
            ];
            expect(HasGovernedConceptFieldChanges(concept)).toBe(false);
            expect((await concept.ValidateAsync()).Success).toBe(true);
        }
    });

    it('rejects combined Status + dirty business column edits for unauthorized callers while allowing curator Status-only transitions across Approved, Deprecated, and Provisional', async () => {
        const transitions: Array<[MJGraphConceptEntity['Status'], MJGraphConceptEntity['Status']]> = [
            ['Provisional', 'Approved'],
            ['Approved', 'Deprecated'],
            ['Deprecated', 'Provisional'],
            ['Approved', 'Provisional'],
        ];
        for (const [fromStatus, toStatus] of transitions) {
            const combinedByStaff = makeConcept(toStatus, staff);
            markSaved(combinedByStaff, fromStatus, ['Description']);
            expect((await combinedByStaff.ValidateAsync()).Success).toBe(false);

            const statusOnlyByStaff = makeConcept(toStatus, staff);
            markSaved(statusOnlyByStaff, fromStatus);
            expect((await statusOnlyByStaff.ValidateAsync()).Success).toBe(false);

            const statusOnlyByCurator = makeConcept(toStatus, curator);
            markSaved(statusOnlyByCurator, fromStatus);
            expect((await statusOnlyByCurator.ValidateAsync()).Success).toBe(true);
        }
    });

    it('refuses rejecting/deprecating a Proposed concept without authorization and allows curators', async () => {
        const byStaff = makeConcept('Deprecated', staff);
        markSaved(byStaff, 'Proposed');
        expect((await byStaff.ValidateAsync()).Success).toBe(false);

        const byCurator = makeConcept('Deprecated', curator);
        markSaved(byCurator, 'Proposed');
        expect((await byCurator.ValidateAsync()).Success).toBe(true);
    });

    it('fails closed when provider is not a GraphDataProvider', async () => {
        const concept = makeConcept('Proposed', staff);
        asInternal(concept).ProviderToUse = { Entities: [] };
        const res = await concept.ValidateAsync();
        expect(res.Success).toBe(false);
        expect(res.Errors[0].Type).toBe(ValidationErrorType.Failure);
    });

    it('refuses deleting Approved, Deprecated, or Provisional concepts without authorization; Proposed or curator succeeds', async () => {
        for (const status of ['Approved', 'Deprecated', 'Provisional'] as const) {
            const byStaff = makeConcept(status, staff);
            markSaved(byStaff, status);
            expect(byStaff.CheckDeleteRefusal()).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
            expect(await byStaff.Delete()).toBe(false);
            expect(asInternal(byStaff).DeleteCalls).toBe(0);
            expect(byStaff.LatestResult?.Message).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
        }

        const proposedByStaff = makeConcept('Proposed', staff);
        markSaved(proposedByStaff, 'Proposed');
        expect(proposedByStaff.CheckDeleteRefusal()).toBeNull();
        expect(await proposedByStaff.Delete()).toBe(true);
        expect(asInternal(proposedByStaff).DeleteCalls).toBe(1);

        for (const status of ['Approved', 'Deprecated', 'Provisional'] as const) {
            const byCurator = makeConcept(status, curator);
            markSaved(byCurator, status);
            expect(byCurator.CheckDeleteRefusal()).toBeNull();
            expect(await byCurator.Delete()).toBe(true);
            expect(asInternal(byCurator).DeleteCalls).toBe(1);
        }
    });

    it('allows deleting Inferred Approved/Provisional concepts only inside GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION and protects Declared/Deprecated/tampered records', async () => {
        for (const status of ['Approved', 'Provisional'] as const) {
            const inferredOutsideScope = makeConcept(status, staff, makeApproveAuthorizations(), 'Inferred');
            markSaved(inferredOutsideScope, status, [], 'Inferred');
            expect(inferredOutsideScope.CheckDeleteRefusal()).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
            expect(await inferredOutsideScope.Delete()).toBe(false);
            expect(asInternal(inferredOutsideScope).DeleteCalls).toBe(0);

            const inferredInScope = makeConcept(status, staff, makeApproveAuthorizations(), 'Inferred');
            markSaved(inferredInScope, status, [], 'Inferred');
            const deletedInScope = await inConceptRetractionScope(staff, async () => {
                expect(inferredInScope.CheckDeleteRefusal()).toBeNull();
                return inferredInScope.Delete();
            });
            expect(deletedInScope).toBe(true);
            expect(asInternal(inferredInScope).DeleteCalls).toBe(1);

            // Wrong acting user, wrong entity scope, or masked inside ClientCrudBoundary must refuse
            const wrongUser = await inConceptRetractionScope(curator, () => inferredOutsideScope.Delete());
            expect(wrongUser).toBe(false);

            const edgeOnlyScope = await ServerOperationScopeManager.Instance.RunWithAuthority(
                { operationKey: GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Edges'], userId: staff.ID },
                () => inferredOutsideScope.Delete(),
            );
            expect(edgeOnlyScope).toBe(false);

            const masked = await inConceptRetractionScope(staff, () =>
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => inferredOutsideScope.Delete()),
            );
            expect(masked).toBe(false);
        }

        // Curated (Declared) concepts remain protected even inside retraction scope and even if Origin is mutated in memory
        const curatedApproved = makeConcept('Approved', staff, makeApproveAuthorizations(), 'Declared');
        markSaved(curatedApproved, 'Approved', [], 'Declared');
        curatedApproved.Origin = 'Inferred'; // In-memory tampering without saving must not fool Delete()
        const curatedResult = await inConceptRetractionScope(staff, async () => {
            expect(curatedApproved.CheckDeleteRefusal()).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);
            return curatedApproved.Delete();
        });
        expect(curatedResult).toBe(false);
        expect(asInternal(curatedApproved).DeleteCalls).toBe(0);

        // Deprecated and Rejected tombstones remain protected even if Origin is Inferred (D68)
        for (const tombstoneStatus of ['Deprecated', 'Rejected'] as const) {
            const tombstoneInferred = makeConcept(tombstoneStatus, staff, makeApproveAuthorizations(), 'Inferred');
            markSaved(tombstoneInferred, tombstoneStatus, [], 'Inferred');
            expect(GraphConceptDeleteRefusal(tombstoneStatus, staff, makeApproveAuthorizations(), { InScope: true, Origin: 'Inferred' })).toContain(
                GRAPH_APPROVE_EDGES_AUTHORIZATION,
            );
            const tombstoneResult = await inConceptRetractionScope(staff, () => tombstoneInferred.Delete());
            expect(tombstoneResult).toBe(false);
            expect(asInternal(tombstoneInferred).DeleteCalls).toBe(0);
        }

        // Missing or NotLoaded Origin fails closed inside retraction scope
        const notLoadedOrigin = makeConcept('Approved', staff, makeApproveAuthorizations(), 'Inferred');
        asInternal(notLoadedOrigin).IsSaved = true;
        asInternal(notLoadedOrigin).FieldState = {
            Status: { Dirty: false, OldValue: 'Approved' },
            Origin: { Dirty: false, OldValue: undefined, NotLoaded: true },
        };
        expect(await inConceptRetractionScope(staff, () => notLoadedOrigin.Delete())).toBe(false);
        expect(asInternal(notLoadedOrigin).DeleteCalls).toBe(0);
    });

    it('gates TransactionGroup Use variables uniformly across Status/ID/GraphID/stamps and governed fields while allowing link bindings on new unapproved concepts', async () => {
        for (const varField of ['Status', 'ID'] as const) {
            const createProposedWithVar = makeConcept('Proposed', staff);
            asInternal(createProposedWithVar).TransactionGroup = {
                Variables: [{ EntityObject: createProposedWithVar, Type: 'Use', FieldName: varField }],
            };
            expect((await createProposedWithVar.ValidateAsync()).Success).toBe(false);
            expect(createProposedWithVar.Validate().Success).toBe(false);

            const scopedCreateWithVar = makeConcept('Approved', staff);
            asInternal(scopedCreateWithVar).TransactionGroup = {
                Variables: [{ EntityObject: scopedCreateWithVar, Type: 'Use', FieldName: varField }],
            };
            const inScopeRes = await inConceptPipelineScope(staff, () => scopedCreateWithVar.ValidateAsync());
            expect(inScopeRes.Success).toBe(false);

            // Unified rule (Should-fix #1): Status and ID cannot be bound via TransactionVariable even for curator creates.
            const curatorWithVar = makeConcept('Proposed', curator);
            asInternal(curatorWithVar).TransactionGroup = {
                Variables: [{ EntityObject: curatorWithVar, Type: 'Use', FieldName: varField }],
            };
            expect((await curatorWithVar.ValidateAsync()).Success).toBe(false);
            expect(curatorWithVar.Validate().Success).toBe(false);
        }

        // Creating a Draft/Proposed concept whose non-GraphID FK (ParentID) comes from a TransactionVariable remains allowed,
        // while binding GraphID via a TransactionVariable is refused (Finding 361).
        for (const unapprovedStatus of ['Draft', 'Proposed'] as const) {
            const newConceptWithParentVar = makeConcept(unapprovedStatus, staff);
            asInternal(newConceptWithParentVar).TransactionGroup = {
                Variables: [{ EntityObject: newConceptWithParentVar, Type: 'Use', FieldName: 'ParentID' }],
            };
            expect((await newConceptWithParentVar.ValidateAsync()).Success).toBe(true);
            expect(newConceptWithParentVar.Validate().Success).toBe(true);
        }

        const newProposedWithGraphIdVar = makeConcept('Proposed', staff);
        asInternal(newProposedWithGraphIdVar).TransactionGroup = {
            Variables: [{ EntityObject: newProposedWithGraphIdVar, Type: 'Use', FieldName: 'GraphID' }],
        };
        expect((await newProposedWithGraphIdVar.ValidateAsync()).Success).toBe(false);
        expect(newProposedWithGraphIdVar.Validate().Success).toBe(false);

        // Updating ANY saved concept (even Draft/Proposed by curator) or non-unapproved concept with ANY non-__mj* TxVar is refused
        for (const fieldName of ['ParentID', 'Description', 'Origin', 'HypotheticalNewColumn'] as const) {
            const savedDraftByCurator = makeConcept('Draft', curator);
            markSaved(savedDraftByCurator, 'Draft');
            asInternal(savedDraftByCurator).TransactionGroup = {
                Variables: [{ EntityObject: savedDraftByCurator, Type: 'Use', FieldName: fieldName }],
            };
            expect((await savedDraftByCurator.ValidateAsync()).Success).toBe(false);
            expect(savedDraftByCurator.Validate().Success).toBe(false);

            const approvedWithVar = makeConcept('Approved', staff);
            markSaved(approvedWithVar, 'Approved');
            asInternal(approvedWithVar).TransactionGroup = {
                Variables: [{ EntityObject: approvedWithVar, Type: 'Use', FieldName: fieldName }],
            };
            expect((await approvedWithVar.ValidateAsync()).Success).toBe(false);
            expect(approvedWithVar.Validate().Success).toBe(false);
        }
    });

    it('enforces approval on Save when ReplayOnly or SkipAsyncValidation is passed', async () => {
        for (const opts of [{ ReplayOnly: true }, { SkipAsyncValidation: true }] as const) {
            const unauthorized = makeConcept('Approved', staff);
            expect(await unauthorized.Save(opts)).toBe(false);
            expect(asInternal(unauthorized).SaveCalls).toBe(0);
            expect(unauthorized.LatestResult?.Message).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);

            const authorized = makeConcept('Approved', curator);
            expect(await authorized.Save(opts)).toBe(true);
            expect(asInternal(authorized).SaveCalls).toBe(1);
        }
    });

    it('fails closed on Delete for saved records when Status is NotLoaded or OldValue is missing', async () => {
        const notLoadedConcept = makeConcept('Draft', staff);
        asInternal(notLoadedConcept).IsSaved = true;
        asInternal(notLoadedConcept).FieldState = { Status: { Dirty: false, OldValue: undefined, NotLoaded: true } };
        expect(await notLoadedConcept.Delete()).toBe(false);
        expect(asInternal(notLoadedConcept).DeleteCalls).toBe(0);
        expect(notLoadedConcept.LatestResult?.Message).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);

        const missingOldValueConcept = makeConcept('Proposed', staff);
        asInternal(missingOldValueConcept).IsSaved = true;
        asInternal(missingOldValueConcept).FieldState = {};
        expect(await missingOldValueConcept.Delete()).toBe(false);
        expect(asInternal(missingOldValueConcept).DeleteCalls).toBe(0);

        // Curator is allowed to delete even when stored Status is unknown/NotLoaded
        const curatorMissing = makeConcept('Draft', curator);
        asInternal(curatorMissing).IsSaved = true;
        asInternal(curatorMissing).FieldState = { Status: { Dirty: false, OldValue: undefined, NotLoaded: true } };
        expect(await curatorMissing.Delete()).toBe(true);
        expect(asInternal(curatorMissing).DeleteCalls).toBe(1);
    });

    it('gates post-save vector sync to text edits + D58 enabled graphs + unsuppressed saves, skips status-only approval, and runs delete hook on Delete/Deprecation (findings 121 & 142)', async () => {
        const syncedIDs: string[] = [];
        const deletedPairs: Array<{ ID: string; GraphID: string }> = [];
        const enabledGraphID = 'E0000001-0000-0000-0000-000000000001';
        const disabledGraphID = 'E0000001-0000-0000-0000-000000000099';
        const enabledProvider = makeProvider(makeApproveAuthorizations(), [
            { ID: 'src-enabled', GraphID: enabledGraphID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: true } }) },
        ]);
        const disabledProvider = makeProvider(makeApproveAuthorizations(), [
            { ID: 'src-disabled', GraphID: disabledGraphID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: false } }) },
        ]);

        try {
            InvalidateGraphBuildingEnabledCache();
            expect(CONCEPT_VECTOR_SYNC_FIELDS).not.toContain('Status');
            RegisterGraphConceptVectorSyncHandler(async (c) => { syncedIDs.push(c.ID); });
            RegisterGraphConceptVectorDeleteHandler(async (id, gid) => { deletedPairs.push({ ID: id, GraphID: gid }); });

            // 1. Create in graph-building-enabled graph triggers vector sync hook
            const created = makeConcept('Draft', staff);
            created.ID = 'concept-create-1';
            asInternal(created).ProviderToUse = enabledProvider;
            expect(await created.Save()).toBe(true);
            expect(syncedIDs).toEqual(['concept-create-1']);

            // 2. Status-only approval (Proposed -> Approved) does ZERO embedding (finding 142)
            const approvedOnly = makeConcept('Approved', curator);
            approvedOnly.ID = 'concept-status-only-1';
            asInternal(approvedOnly).ProviderToUse = enabledProvider;
            markSaved(approvedOnly, 'Proposed');
            expect(await approvedOnly.Save()).toBe(true);
            expect(syncedIDs).toEqual(['concept-create-1']);

            // 3. Update with dirty Description triggers vector sync hook
            const edited = makeConcept('Approved', curator);
            edited.ID = 'concept-edit-1';
            asInternal(edited).ProviderToUse = enabledProvider;
            markSaved(edited, 'Approved');
            asInternal(edited).FieldState['Description'] = { Dirty: true, OldValue: 'old' };
            expect(await edited.Save()).toBe(true);
            expect(syncedIDs).toEqual(['concept-create-1', 'concept-edit-1']);

            // 4. D58 gate: graph with NO graph-building-enabled Content Source skips vector sync hook
            const disabledGraphConcept = makeConcept('Draft', staff);
            disabledGraphConcept.ID = 'concept-disabled-graph';
            disabledGraphConcept.GraphID = disabledGraphID;
            asInternal(disabledGraphConcept).ProviderToUse = disabledProvider;
            expect(await disabledGraphConcept.Save()).toBe(true);
            expect(syncedIDs).toEqual(['concept-create-1', 'concept-edit-1']);

            // 5. Suppression scope (EntityGraphOverlayStore.UpsertConcept) skips post-save hook (zero double-embed)
            const suppressed = makeConcept('Draft', staff);
            suppressed.ID = 'concept-suppressed-1';
            asInternal(suppressed).ProviderToUse = enabledProvider;
            await RunWithSuppressedGraphConceptVectorSync(async () => {
                expect(await suppressed.Save()).toBe(true);
            });
            expect(syncedIDs).toEqual(['concept-create-1', 'concept-edit-1']);

            // 6. Unrelated field (EffectiveFrom) and ReplayOnly skip vector sync hook
            const unrelated = makeConcept('Approved', curator);
            unrelated.ID = 'concept-unrelated-1';
            asInternal(unrelated).ProviderToUse = enabledProvider;
            markSaved(unrelated, 'Approved');
            asInternal(unrelated).FieldState['EffectiveFrom'] = { Dirty: true, OldValue: null };
            expect(await unrelated.Save()).toBe(true);
            const replay = makeConcept('Approved', curator);
            replay.ID = 'concept-replay-1';
            asInternal(replay).ProviderToUse = enabledProvider;
            expect(await replay.Save({ ReplayOnly: true })).toBe(true);
            expect(syncedIDs).toEqual(['concept-create-1', 'concept-edit-1']);

            // 7. Deprecating an Approved concept invokes the delete hook instead of sync hook (finding 121)
            const deprecated = makeConcept('Deprecated', curator);
            deprecated.ID = 'concept-deprecated-1';
            asInternal(deprecated).ProviderToUse = enabledProvider;
            markSaved(deprecated, 'Approved');
            expect(await deprecated.Save()).toBe(true);
            expect(syncedIDs).toEqual(['concept-create-1', 'concept-edit-1']);
            expect(deletedPairs).toEqual([{ ID: 'concept-deprecated-1', GraphID: enabledGraphID }]);

            // 7b. D68: Rejecting a concept does NOT delete its vector (keeps vector for paraphrase blocking)
            const rejected = makeConcept('Rejected', curator);
            rejected.ID = 'concept-rejected-1';
            asInternal(rejected).ProviderToUse = enabledProvider;
            markSaved(rejected, 'Proposed');
            expect(await rejected.Save()).toBe(true);
            expect(deletedPairs).toEqual([{ ID: 'concept-deprecated-1', GraphID: enabledGraphID }]);

            // 8. Delete() invokes the delete hook (finding 121)
            const toDelete = makeConcept('Proposed', staff);
            toDelete.ID = 'concept-delete-1';
            asInternal(toDelete).ProviderToUse = enabledProvider;
            markSaved(toDelete, 'Proposed');
            expect(await toDelete.Delete()).toBe(true);
            expect(deletedPairs).toEqual([
                { ID: 'concept-deprecated-1', GraphID: enabledGraphID },
                { ID: 'concept-delete-1', GraphID: enabledGraphID },
            ]);

            // 9. Transient hook error is logged and NEVER breaks Save()
            RegisterGraphConceptVectorSyncHandler(async () => {
                throw new Error('vector DB temporarily offline');
            });
            const resilient = makeConcept('Draft', staff);
            resilient.ID = 'concept-resilient-1';
            asInternal(resilient).ProviderToUse = enabledProvider;
            expect(await resilient.Save()).toBe(true);
        } finally {
            RegisterGraphConceptVectorSyncHandler(null);
            RegisterGraphConceptVectorDeleteHandler(null);
            InvalidateGraphBuildingEnabledCache();
        }
    });

    it('gates creating, transitioning into/out of, editing, and deleting Rejected concepts behind Graph: Approve Edges and clears approval stamps (D68)', async () => {
        const auths = makeApproveAuthorizations();
        // Creating Rejected requires Graph: Approve Edges and is never covered by pipeline approval scope
        expect(GraphConceptSaveNeedsApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Rejected', User: staff }))).toBe(true);
        expect(EvaluateGraphConceptApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Rejected', User: staff, InPipelineApprovalScope: true }))).not.toBeNull();
        expect(EvaluateGraphConceptApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Rejected', User: curator }))).toBeNull();

        // Setting Rejected or reopening from Rejected requires Graph: Approve Edges
        const rejectedTransitions: Array<[MJGraphConceptEntity['Status'], MJGraphConceptEntity['Status']]> = [
            ['Draft', 'Rejected'],
            ['Proposed', 'Rejected'],
            ['Approved', 'Rejected'],
            ['Provisional', 'Rejected'],
            ['Rejected', 'Draft'],
            ['Rejected', 'Proposed'],
            ['Rejected', 'Approved'],
            ['Rejected', 'Provisional'],
        ];
        for (const [fromStatus, toStatus] of rejectedTransitions) {
            const byStaff = makeConcept(toStatus, staff, auths);
            markSaved(byStaff, fromStatus);
            expect((await byStaff.ValidateAsync()).Success, `Expected ${fromStatus} -> ${toStatus} to be denied for staff`).toBe(false);

            const byCurator = makeConcept(toStatus, curator, auths);
            markSaved(byCurator, fromStatus);
            expect((await byCurator.ValidateAsync()).Success, `Expected ${fromStatus} -> ${toStatus} to be allowed for curator`).toBe(true);
        }

        // Editing governed fields on a Rejected concept requires Graph: Approve Edges
        const editByStaff = makeConcept('Rejected', staff, auths);
        markSaved(editByStaff, 'Rejected', ['Description']);
        expect((await editByStaff.ValidateAsync()).Success).toBe(false);
        const editByCurator = makeConcept('Rejected', curator, auths);
        markSaved(editByCurator, 'Rejected', ['Description']);
        expect((await editByCurator.ValidateAsync()).Success).toBe(true);

        // Transitioning Approved -> Rejected clears D42 approval stamps
        const approvedToRejected = makeConcept('Rejected', curator, auths);
        approvedToRejected.ApprovalMode = 'Person';
        approvedToRejected.ApprovedByUserID = curator.ID;
        approvedToRejected.ApprovedAt = new Date('2026-11-28T00:00:00Z');
        markSaved(approvedToRejected, 'Approved');
        expect((await approvedToRejected.ValidateAsync()).Success).toBe(true);
        expect(approvedToRejected.ApprovalMode).toBeNull();
        expect(approvedToRejected.ApprovedByUserID).toBeNull();
        expect(approvedToRejected.ApprovedAt).toBeNull();

        // Deleting Rejected requires Graph: Approve Edges (even for curator only)
        const deleteByStaff = makeConcept('Rejected', staff, auths);
        markSaved(deleteByStaff, 'Rejected');
        expect(await deleteByStaff.Delete()).toBe(false);
        const deleteByCurator = makeConcept('Rejected', curator, auths);
        markSaved(deleteByCurator, 'Rejected');
        expect(await deleteByCurator.Delete()).toBe(true);
    });

    it('paginates MJ: Content Sources probe past 200 rows and does not cache false on failed read (Finding 142)', async () => {
        const syncedIDs: string[] = [];
        const graphID = 'E0000001-0000-0000-0000-000000000201';
        const auths = makeApproveAuthorizations();
        const startRowsSeen: number[] = [];

        const paginatedProvider = {
            Entities: [],
            Authorizations: auths,
            EntityByName: (name: string) =>
            name === 'MJ: AI Agent Learning Cycle Proposals' || name === 'MJ: Graphs' ? { ID: `e-${name}`, Name: name } : undefined,
            EntityByID: () => undefined,
            RunView: async (params?: RunViewParams): Promise<RunViewResult> => {
                if (params?.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: graphID, ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params?.EntityName === 'MJ: Content Sources') {
                    const start = params.StartRow ?? 0;
                    startRowsSeen.push(start);
                    if (start === 0) {
                        const page1 = Array.from({ length: 200 }, (_, i) => ({
                            ID: `src-disabled-${i}`,
                            GraphID: graphID,
                            Configuration: JSON.stringify({ GraphOverlay: { Enabled: false } }),
                        }));
                        return { Success: true, Results: page1, RowCount: 200, TotalRowCount: 201, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    const page2 = [{ ID: 'src-enabled-201', GraphID: graphID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: true } }) }];
                    return { Success: true, Results: page2, RowCount: 1, TotalRowCount: 201, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (): Promise<RunViewResult[]> => [],
            RunQuery: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
        };

        let shouldFailRead = true;
        const flakyProvider = {
            Entities: [],
            Authorizations: auths,
            EntityByName: (name: string) =>
            name === 'MJ: AI Agent Learning Cycle Proposals' || name === 'MJ: Graphs' ? { ID: `e-${name}`, Name: name } : undefined,
            EntityByID: () => undefined,
            RunView: async (params?: RunViewParams): Promise<RunViewResult> => {
                if (params?.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: graphID, ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params?.EntityName === 'MJ: Content Sources') {
                    if (shouldFailRead) {
                        return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'transient DB error', UserViewRunID: '' };
                    }
                    return {
                        Success: true,
                        Results: [{ ID: 'src-recovered', GraphID: graphID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: true } }) }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (): Promise<RunViewResult[]> => [],
            RunQuery: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
        };

        try {
            InvalidateGraphBuildingEnabledCache();
            RegisterGraphConceptVectorSyncHandler(async (c) => { syncedIDs.push(c.ID); });

            // 1. Paginates across page 1 (200 disabled) to page 2 (enabled) -> triggers sync!
            const c1 = makeConcept('Draft', staff, auths);
            c1.ID = 'concept-paginated-1';
            c1.GraphID = graphID;
            asInternal(c1).ProviderToUse = paginatedProvider;
            expect(await c1.Save()).toBe(true);
            expect(startRowsSeen).toEqual([0, 200]);
            expect(syncedIDs).toEqual(['concept-paginated-1']);

            // 2. Failed read must NOT poison the cache with false; next save after recovery triggers sync!
            InvalidateGraphBuildingEnabledCache(graphID);
            const c2 = makeConcept('Draft', staff, auths);
            c2.ID = 'concept-flaky-1';
            c2.GraphID = graphID;
            asInternal(c2).ProviderToUse = flakyProvider;
            expect(await c2.Save()).toBe(true);
            expect(syncedIDs).toEqual(['concept-paginated-1']);

            shouldFailRead = false;
            const c3 = makeConcept('Draft', staff, auths);
            c3.ID = 'concept-flaky-2';
            c3.GraphID = graphID;
            asInternal(c3).ProviderToUse = flakyProvider;
            expect(await c3.Save()).toBe(true);
            expect(syncedIDs).toEqual(['concept-paginated-1', 'concept-flaky-2']);
        } finally {
            RegisterGraphConceptVectorSyncHandler(null);
            InvalidateGraphBuildingEnabledCache();
        }
    });

    it('Finding 1349: atomically deletes contradiction sweep verdicts when a saved concept leaves Approved status and rolls back if cleanup fails', async () => {
        const auths = makeApproveAuthorizations();
        const txEvents: string[] = [];
        const txProvider = {
            ...makeProvider(auths),
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => {
                txEvents.push('begin');
                return {
                    Commit: async () => {
                        txEvents.push('commit');
                    },
                    Rollback: async () => {
                        txEvents.push('rollback');
                    },
                };
            },
        };

        const cleanupSpy = vi.spyOn(verdictGuards, 'DeleteContradictionSweepVerdictsForConcept').mockResolvedValue(undefined);
        try {
            const conceptId = 'C0000001-0000-4000-8000-000000001349';

            // 1. Approved -> Deprecated triggers atomic verdict cleanup inside tx
            const deprecating = makeConcept('Deprecated', curator, auths);
            deprecating.ID = conceptId;
            asInternal(deprecating).ProviderToUse = txProvider;
            markSaved(deprecating, 'Approved');
            expect(await deprecating.Save()).toBe(true);
            expect(cleanupSpy).toHaveBeenCalledTimes(1);
            expect(cleanupSpy).toHaveBeenCalledWith(conceptId, curator, txProvider);
            expect(txEvents).toEqual(['begin', 'commit']);

            // 2. Approved -> Proposed / Draft also triggers atomic verdict cleanup
            txEvents.length = 0;
            cleanupSpy.mockClear();
            const reopening = makeConcept('Proposed', curator, auths);
            reopening.ID = conceptId;
            asInternal(reopening).ProviderToUse = txProvider;
            markSaved(reopening, 'Approved');
            expect(await reopening.Save()).toBe(true);
            expect(cleanupSpy).toHaveBeenCalledTimes(1);
            expect(txEvents).toEqual(['begin', 'commit']);

            // 3. Approved -> Approved (description edit) or Proposed -> Approved MUST NOT delete verdicts during transition-in
            txEvents.length = 0;
            cleanupSpy.mockClear();
            const stillApproved = makeConcept('Approved', curator, auths);
            stillApproved.ID = conceptId;
            asInternal(stillApproved).ProviderToUse = txProvider;
            markSaved(stillApproved, 'Approved', ['Description']);
            expect(await stillApproved.Save()).toBe(true);
            const becomingApproved = makeConcept('Approved', curator, auths);
            becomingApproved.ID = conceptId;
            asInternal(becomingApproved).ProviderToUse = txProvider;
            markSaved(becomingApproved, 'Proposed');
            expect(await becomingApproved.Save()).toBe(true);
            expect(cleanupSpy).not.toHaveBeenCalled();

            // 4. Cleanup failure rolls back tx, restores pre-save field state / approval stamp, and refuses Save with error message
            txEvents.length = 0;
            cleanupSpy.mockRejectedValueOnce(new Error('verdict delete lock timeout'));
            const failDeprecate = makeConcept('Deprecated', curator, auths);
            failDeprecate.ID = conceptId;
            failDeprecate.ApprovalMode = 'Person';
            failDeprecate.ApprovedByUserID = curator.ID;
            const initialApprovedAt = new Date('2026-12-01T00:00:00Z');
            failDeprecate.ApprovedAt = initialApprovedAt;
            asInternal(failDeprecate).ProviderToUse = txProvider;
            markSaved(failDeprecate, 'Approved');
            const simulatedFieldState = {
                Value: 'Deprecated' as unknown,
                OldValue: 'Approved' as unknown,
                NotLoaded: false,
                NeverSet: false,
                WrittenAfterNotLoaded: false,
            };
            const fieldWithState = {
                Name: 'Status',
                Dirty: true,
                GetState: () => ({ ...simulatedFieldState }),
                RestoreState: (s: typeof simulatedFieldState) => {
                    simulatedFieldState.Value = s.Value;
                    simulatedFieldState.OldValue = s.OldValue;
                    simulatedFieldState.NotLoaded = s.NotLoaded;
                    simulatedFieldState.NeverSet = s.NeverSet;
                    simulatedFieldState.WrittenAfterNotLoaded = s.WrittenAfterNotLoaded;
                },
            };
            asInternal(failDeprecate).ExtraFields = [fieldWithState];
            const superSaveSpy = vi.spyOn(MJGraphConceptEntity.prototype, 'Save').mockImplementationOnce(async () => {
                // Simulate BaseEntity.Save finalizing in-memory baseline before tx cleanup throws
                simulatedFieldState.OldValue = simulatedFieldState.Value;
                asInternal(failDeprecate).FieldState['Status'].OldValue = 'Deprecated';
                asInternal(failDeprecate).FieldState['Status'].Dirty = false;
                return true;
            });
            try {
                expect(await failDeprecate.Save()).toBe(false);
                expect(txEvents).toEqual(['begin', 'rollback']);
                expect(failDeprecate.LatestResult?.Message).toContain('verdict delete lock timeout');
                expect(simulatedFieldState.Value).toBe('Deprecated');
                expect(simulatedFieldState.OldValue).toBe('Approved');
                expect(failDeprecate.ApprovalMode).toBe('Person');
                expect(failDeprecate.ApprovedByUserID).toBe(curator.ID);
                expect(failDeprecate.ApprovedAt).toEqual(initialApprovedAt);
            } finally {
                superSaveSpy.mockRestore();
            }
        } finally {
            cleanupSpy.mockRestore();
        }
    });

    it('1354: enforces second-person ratification across Provisional -> Proposed -> Approved two-save downgrades using MJ: Record Changes', async () => {
        const conceptId = 'C0000000-0000-4000-8000-000000001354';
        const auths = makeApproveAuthorizations();
        const secondCurator = userWithRoles('u-curator-2', [CURATOR_ROLE_ID]);
        const sysUser = userWithRoles('00000000-0000-4000-8000-000000000001', [], 'Owner');
        const provider = {
            Entities: [],
            Authorizations: auths,
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            EntityByID: () => undefined,
            RunView: async (params?: RunViewParams): Promise<RunViewResult> => {
                if (params?.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: 'graph-shared-1354', ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params?.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return {
                        Success: true,
                        Results: [{ ID: 'prop-tax-1', ApprovalRequestID: null, UserID: staff.ID }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params?.EntityName === 'MJ: Record Changes') {
                    return {
                        Success: true,
                        Results: [
                            {
                                UserID: curator.ID,
                                Type: 'Update',
                                ChangesJSON: JSON.stringify({
                                    Status: { field: 'Status', oldValue: 'Provisional', newValue: 'Proposed' },
                                    ApprovedByUserID: { field: 'ApprovedByUserID', oldValue: curator.ID, newValue: null },
                                }),
                                FullRecordJSON: JSON.stringify({ ID: conceptId, Status: 'Proposed', ApprovedByUserID: null }),
                            },
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (): Promise<RunViewResult[]> => [],
            RunQuery: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
        };
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            const sameCuratorProposedToApproved = makeConcept('Approved', curator, auths);
            sameCuratorProposedToApproved.ID = conceptId;
            sameCuratorProposedToApproved.ApprovedByUserID = null;
            asInternal(sameCuratorProposedToApproved).ProviderToUse = provider;
            markSaved(sameCuratorProposedToApproved, 'Proposed');
            const sameRes = await sameCuratorProposedToApproved.ValidateAsync();
            expect(sameRes.Success).toBe(false);
            expect(sameRes.Errors.some((e) => /second person distinct from the initial approver/i.test(e.Message))).toBe(true);

            const secondCuratorProposedToApproved = makeConcept('Approved', secondCurator, auths);
            secondCuratorProposedToApproved.ID = conceptId;
            secondCuratorProposedToApproved.ApprovedByUserID = null;
            asInternal(secondCuratorProposedToApproved).ProviderToUse = provider;
            markSaved(secondCuratorProposedToApproved, 'Proposed');
            const secondRes = await secondCuratorProposedToApproved.ValidateAsync();
            expect(secondRes.Success).toBe(true);

            // Pro Finding #1 (CRITICAL): TransactionVariable 'Use' on 'Status' or 'ID' on a SAVED
            // concept cannot bypass ValidateAsync / EvaluateUnbackedTaxonomyImportRatificationRefusal.
            for (const varField of ['Status', 'ID'] as const) {
                const txConcept = makeConcept('Provisional', curator, auths);
                txConcept.ID = conceptId;
                asInternal(txConcept).ProviderToUse = provider;
                markSaved(txConcept, 'Proposed');
                asInternal(txConcept).TransactionGroup = {
                    Variables: [{ EntityObject: txConcept, Type: 'Use', FieldName: varField }],
                };
                const txVal = await txConcept.ValidateAsync();
                expect(txVal.Success).toBe(false);
                expect(txVal.Errors.some((e) => /cannot be bound via transaction variables/i.test(e.Message))).toBe(true);
                expect(await txConcept.Save({ SkipAsyncValidation: true })).toBe(false);
            }

            // Should-fix #1: Even with an existing _serverStampedApproval snapshot on create (!IsSaved),
            // EnforceSyncValidateOnTransactionVariable + Validate() refuses Status TransactionVariable unconditionally.
            const createResolvedConcept = makeConcept('Approved', curator, auths);
            expect(createResolvedConcept.EnforceSyncValidateOnTransactionVariable).toBe(true);
            (createResolvedConcept as unknown as { _serverStampedApproval: unknown })._serverStampedApproval = {
                ApprovalMode: 'Person',
                ApprovedByUserID: curator.ID,
                ApprovedAtMs: Date.now(),
            };
            asInternal(createResolvedConcept).TransactionGroup = {
                Variables: [{ EntityObject: createResolvedConcept, Type: 'Use', FieldName: 'Status' }],
            };
            for (const resolvedStatus of ['Approved', 'Provisional', 'Deprecated', 'Rejected'] as const) {
                createResolvedConcept.Status = resolvedStatus;
                const syncVal = createResolvedConcept.Validate();
                expect(syncVal.Success).toBe(false);
                expect(syncVal.Errors.some((e) => /cannot be bound via transaction variables/i.test(e.Message))).toBe(true);
            }

            // 1366: 600-row oldest-first audit history scan finds Provisional approver ONLY in the oldest row!
            const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
            const rows600 = Array.from({ length: 600 }, (_, i) => ({
                ID: `RC-C-${String(i).padStart(4, '0')}`,
                UserID: i === 0 ? curator.ID : staff.ID,
                Type: i === 0 ? 'Create' : 'Update',
                ChangedAt: new Date(baseMs + i * 1_000),
                ChangesJSON: i === 0 ? '' : JSON.stringify({ Description: { oldValue: `d${i - 1}`, newValue: `d${i}` }, Marker: 'Provisional-noise' }),
                FullRecordJSON: JSON.stringify({
                    ID: conceptId,
                    Status: i === 0 ? 'Provisional' : 'Proposed',
                    ApprovalMode: i === 0 ? 'Person' : null,
                    ApprovedByUserID: i === 0 ? curator.ID : null,
                }),
            }));
            const rcAuditCalls: Array<{ OrderBy?: string; ExtraFilter?: string }> = [];
            const deepHistoryProvider = {
                ...provider,
                RunView: async (params?: RunViewParams): Promise<RunViewResult> => {
                    if (params?.EntityName === 'MJ: Graphs') {
                        return { Success: true, Results: [{ ID: 'graph-shared-1354', ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    if (params?.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                        return {
                            Success: true,
                            Results: [{ ID: 'prop-tax-deep', ApprovalRequestID: null, UserID: staff.ID, AppliedAt: '2026-12-07T00:00:00.000Z', __mj_CreatedAt: '2026-12-07T00:00:00.000Z' }],
                            RowCount: 1,
                            TotalRowCount: 1,
                            ExecutionTime: 0,
                            ErrorMessage: '',
                            UserViewRunID: '',
                        };
                    }
                    if (params?.EntityName === 'MJ: Record Changes') {
                        rcAuditCalls.push({ OrderBy: params.OrderBy, ExtraFilter: params.ExtraFilter });
                        const f = String(params.ExtraFilter ?? '');
                        let matched = rows600;
                        const tsMatch = f.match(/\[ChangedAt\] >= '([^']+)'/);
                        if (tsMatch) {
                            const minMs = Date.parse(tsMatch[1]);
                            matched = matched.filter((r) => r.ChangedAt.getTime() >= minMs);
                        }
                        const notInMatch = f.match(/\[ID\] NOT IN \(([^)]+)\)/);
                        if (notInMatch) {
                            const excluded = new Set(
                                notInMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')),
                            );
                            matched = matched.filter((r) => !excluded.has(r.ID));
                        }
                        const slice = matched.slice(0, params.MaxRows ?? 100);
                        return { Success: true, Results: slice, RowCount: slice.length, TotalRowCount: slice.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                },
            };
            const deepSameCurator = makeConcept('Approved', curator, auths);
            deepSameCurator.ID = conceptId;
            deepSameCurator.ApprovedByUserID = null;
            asInternal(deepSameCurator).ProviderToUse = deepHistoryProvider;
            markSaved(deepSameCurator, 'Proposed');
            const deepSameRes = await deepSameCurator.ValidateAsync();
            expect(deepSameRes.Success).toBe(false);
            expect(deepSameRes.Errors.some((e) => /second person distinct from the initial approver/i.test(e.Message))).toBe(true);
            expect(rcAuditCalls.length).toBe(7);
            for (const c of rcAuditCalls) {
                expect(c.OrderBy).toBe('ChangedAt ASC, ID ASC');
                expect(c.ExtraFilter).not.toMatch(/LOWER\(\[RecordID\]\)/i);
            }
            const deepSecondCurator = makeConcept('Approved', secondCurator, auths);
            deepSecondCurator.ID = conceptId;
            deepSecondCurator.ApprovedByUserID = null;
            asInternal(deepSecondCurator).ProviderToUse = deepHistoryProvider;
            markSaved(deepSecondCurator, 'Proposed');
            expect((await deepSecondCurator.ValidateAsync()).Success).toBe(true);
        } finally {
            sysSpy.mockRestore();
        }
    });
});

// Keep ValidationResult referenced alongside dynamic vitest mock factory.
void ValidationResult;
