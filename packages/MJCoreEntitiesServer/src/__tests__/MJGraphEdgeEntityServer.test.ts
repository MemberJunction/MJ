/**
 * Unit tests for `MJGraphEdgeEntityServer.server.ts`: the pure write-time invariants, the fail-closed
 * approval gate (`Graph: Approve Edges`), the endpoint existence check, and `ValidateAsync` itself.
 *
 * `ValidateAsync` runs against a settable stand-in for the generated `MJGraphEdgeEntity` base and a
 * stub `GraphEngine` (both dependencies of the unit, not the unit). Authorizations are real
 * `AuthorizationInfo` objects resolving their role grants through an owning provider, so the gate is
 * evaluated by MJ's own `EvaluateAuthorizationChecks`.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    type EntityInfo,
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
    BuildCanonicalContradictionConceptPayload,
    CanonicalizeUndirectedEdgeEndpoints,
    GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION,
    GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
    GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION,
    type MJGraphEdgeTypeEntity,
} from '@memberjunction/core-entities';

interface EngineStub {
    EdgeTypes: Array<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'GraphID' | 'IsDirected' | 'AllowStored'>>;
    Loaded: boolean;
    ConfigCalls: Array<{ User: UserInfo | undefined }>;
    Config: (force: boolean, user: UserInfo | undefined) => Promise<void>;
    ValidateEdgeEndpoint: (edgeTypeId: string, side: 'Source' | 'Target', entityId: string) => boolean;
}

const engine = vi.hoisted((): EngineStub => {
    const stub: EngineStub = {
        EdgeTypes: [],
        Loaded: true,
        ConfigCalls: [],
        Config: async (_force, user) => {
            stub.ConfigCalls.push({ User: user });
        },
        ValidateEdgeEndpoint: () => true,
    };
    return stub;
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    const core = await import('@memberjunction/core');

    /** Settable stand-in for the generated `MJGraphEdgeEntity`; its own validation always passes. */
    class MockMJGraphEdgeEntity {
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
        public Origin: 'Declared' | 'Inferred' = 'Declared';
        public Status: 'Approved' | 'Provisional' | 'Proposed' | 'Rejected' = 'Proposed';
        public Confidence: number | null = null;
        public AuthorityTierID: string | null = null;
        public ApprovalMode: 'Person' | 'Policy' | 'AI Reviewer' | null = null;
        public ApprovedByUserID: string | null = null;
        public ApprovedAt: Date | null = null;
        public IsSaved = false;
        public ContextCurrentUser: UserInfo | undefined;
        public ProviderToUse: object | undefined;
        public TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> };
        public FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> = {};
        public GetFieldByName(name: string): { Dirty: boolean; OldValue: unknown } | undefined {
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
        MJGraphEdgeEntity: MockMJGraphEdgeEntity,
        GraphEngine: { Instance: engine },
    };
});

import {
    CheckGraphEdgeEndpointsExist,
    EvaluateGraphEdgeApproval,
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GraphEdgeSaveNeedsApproval,
    MAX_GRAPH_EDGE_RECORD_ID_LENGTH,
    MJGraphEdgeEntityServer,
    ValidateGraphEdgeInvariants,
    type GraphEdgeApprovalInput,
    type GraphEdgeValidationInput,
} from '../custom/MJGraphEdgeEntityServer.server';

const GRAPH_ID = 'E0000001-0000-0000-0000-000000000001';
const OTHER_GRAPH_ID = 'E0000001-0000-0000-0000-000000000099';
const EDGE_TYPE_STORED_ID = 'D0000001-0000-0000-0000-000000000001';
const EDGE_TYPE_PROVIDER_ONLY_ID = 'D0000001-0000-0000-0000-000000000002';
const EDGE_TYPE_AUTHORITATIVE_FOR_ID = '3C4E0BA3-1EEB-4C9E-B1E5-52BC12F0E2D5';
const ENTITY_CONCEPTS_ID = 'A0000001-0000-0000-0000-000000000001';
const ENTITY_QUERIES_ID = 'B0000001-0000-0000-0000-000000000002';
const ENTITY_CONTENT_SOURCES_ID = 'B0000001-0000-0000-0000-000000000003';
const ENTITY_CONTENT_ITEMS_ID = 'B0000001-0000-0000-0000-000000000004';
const AUTHORITY_TIER_BYLAWS_ID = '631B9519-0A5E-45CA-8810-D638D1F91E79';
const ENTITY_PROPOSALS_ID = 'B0000001-0000-0000-0000-000000000005';
const APPROVE_AUTH_ID = 'C0000001-0000-0000-0000-000000000001';
const CURATOR_ROLE_ID = 'F1000001-0000-0000-0000-000000000001';
const STAFF_ROLE_ID = 'F1000001-0000-0000-0000-000000000002';

function makeUser(id: string, roleIds: string[], type: 'User' | 'Owner' = 'User'): UserInfo {
    return {
        ID: id,
        Name: id,
        Type: type,
        UserRoles: roleIds.map((RoleID) => ({ UserID: id, RoleID, Role: RoleID })),
    } as unknown as UserInfo;
}

/** A real `Graph: Approve Edges` authorization granted (Allow) to the curator role. */
function makeApproveAuthorizations(): AuthorizationInfo[] {
    const owningProvider = {
        AuthorizationRoles: [
            new AuthorizationRoleInfo({ ID: 'ar-1', AuthorizationID: APPROVE_AUTH_ID, RoleID: CURATOR_ROLE_ID, Type: 'Allow' }),
        ],
    } as unknown as IMetadataProvider;
    return [
        new AuthorizationInfo(
            { ID: APPROVE_AUTH_ID, Name: GRAPH_APPROVE_EDGES_AUTHORIZATION, ParentID: null, IsActive: true },
            owningProvider,
        ),
    ];
}

const curator = makeUser('u-curator', [CURATOR_ROLE_ID]);
const staff = makeUser('u-staff', [STAFF_ROLE_ID]);
const owner = makeUser('u-owner', [STAFF_ROLE_ID], 'Owner');

function makeValidEdgeInput(overrides: Partial<GraphEdgeValidationInput> = {}): GraphEdgeValidationInput {
    return {
        GraphID: GRAPH_ID,
        EdgeTypeID: EDGE_TYPE_STORED_ID,
        SourceEntityID: ENTITY_CONCEPTS_ID,
        SourceRecordID: 'F0000001-0000-0000-0000-000000000001',
        TargetEntityID: ENTITY_QUERIES_ID,
        TargetRecordID: 'F0000001-0000-0000-0000-000000000002',
        ...overrides,
    };
}

describe('MJGraphEdgeEntityServer (Phase G1.3 invariants)', () => {
    const storedEdgeType = {
        ID: EDGE_TYPE_STORED_ID,
        Name: 'Defines',
        GraphID: null,
        IsDirected: true,
        AllowStored: true,
    };

    const providerOnlyEdgeType = {
        ID: EDGE_TYPE_PROVIDER_ONLY_ID,
        Name: 'Reads',
        GraphID: null,
        IsDirected: true,
        AllowStored: false,
    };

    it('accepts a valid declared edge on an AllowStored=true edge type', () => {
        const errors = ValidateGraphEdgeInvariants(makeValidEdgeInput(), storedEdgeType, () => true);
        expect(errors).toEqual([]);
    });

    it('refuses storing an edge whose EdgeType has AllowStored = false (provider-only)', () => {
        const errors = ValidateGraphEdgeInvariants(
            makeValidEdgeInput({ EdgeTypeID: EDGE_TYPE_PROVIDER_ONLY_ID }),
            providerOnlyEdgeType,
            () => true,
        );
        expect(errors).toHaveLength(1);
        expect(errors[0].Source).toBe('EdgeTypeID');
        expect(errors[0].Type).toBe(ValidationErrorType.Failure);
        expect(errors[0].Message).toContain('AllowStored = false');
    });

    it('refuses storing an edge whose EdgeType is scoped to a different graph', () => {
        const otherGraphEdgeType = {
            ...storedEdgeType,
            GraphID: OTHER_GRAPH_ID,
        };
        const errors = ValidateGraphEdgeInvariants(makeValidEdgeInput(), otherGraphEdgeType, () => true);
        expect(errors).toHaveLength(1);
        expect(errors[0].Source).toBe('EdgeTypeID');
        expect(errors[0].Message).toContain('scoped to a different graph');
    });

    it('refuses a self-loop where Source and Target identify the same entity and record', () => {
        const errors = ValidateGraphEdgeInvariants(
            makeValidEdgeInput({
                SourceEntityID: ENTITY_CONCEPTS_ID.toLowerCase(),
                SourceRecordID: 'REC-001',
                TargetEntityID: ENTITY_CONCEPTS_ID.toUpperCase(),
                TargetRecordID: 'rec-001',
            }),
            storedEdgeType,
            () => true,
        );
        expect(errors.some((e) => e.Message.includes('self-loop'))).toBe(true);
    });

    it('refuses SourceEntityID or TargetEntityID that violates GraphEdgeTypeEndpoint constraints', () => {
        const errors = ValidateGraphEdgeInvariants(
            makeValidEdgeInput(),
            storedEdgeType,
            (_edgeTypeId, side) => side !== 'Source',
        );
        expect(errors).toHaveLength(1);
        expect(errors[0].Source).toBe('SourceEntityID');
        expect(errors[0].Message).toContain('not permitted as a Source endpoint');
    });

    it('refuses oversize SourceRecordID or TargetRecordID (> 400 characters)', () => {
        const oversize = 'X'.repeat(MAX_GRAPH_EDGE_RECORD_ID_LENGTH + 1);
        const errors = ValidateGraphEdgeInvariants(
            makeValidEdgeInput({ SourceRecordID: oversize, TargetRecordID: oversize }),
            storedEdgeType,
            () => true,
        );
        expect(errors).toHaveLength(2);
        expect(errors.map((e) => e.Source)).toEqual(['SourceRecordID', 'TargetRecordID']);
    });

    it('canonicalizes undirected edge endpoints so lower <entityID>|<recordID> key comes first', () => {
        const swapped = CanonicalizeUndirectedEdgeEndpoints(
            ENTITY_QUERIES_ID,
            'REC-Z',
            ENTITY_CONCEPTS_ID,
            'REC-A',
        );
        expect(swapped.Swapped).toBe(true);
        expect(swapped.SourceEntityID).toBe(ENTITY_CONCEPTS_ID);
        expect(swapped.SourceRecordID).toBe('REC-A');
        expect(swapped.TargetEntityID).toBe(ENTITY_QUERIES_ID);
        expect(swapped.TargetRecordID).toBe('REC-Z');

        const alreadyCanonical = CanonicalizeUndirectedEdgeEndpoints(
            ENTITY_CONCEPTS_ID,
            'REC-A',
            ENTITY_QUERIES_ID,
            'REC-Z',
        );
        expect(alreadyCanonical.Swapped).toBe(false);
    });
});

function approvalInput(overrides: Partial<GraphEdgeApprovalInput>): GraphEdgeApprovalInput {
    return {
        IsSaved: true,
        Origin: 'Declared',
        PreviousStatus: 'Proposed',
        NextStatus: 'Approved',
        IdentityChanged: false,
        ContentChanged: false,
        User: curator,
        Authorizations: makeApproveAuthorizations(),
        InPipelineApprovalScope: false,
        ...overrides,
    };
}

describe('EvaluateGraphEdgeApproval (Graph: Approve Edges, fail closed)', () => {
    it('allows a curator holding the authorization to approve a Proposed edge, and stamps the review', () => {
        const verdict = EvaluateGraphEdgeApproval(approvalInput({}));
        expect(verdict.Error).toBeNull();
        expect(verdict.ShouldStampReview).toBe(true);
    });

    it('denies a caller without the authorization', () => {
        const verdict = EvaluateGraphEdgeApproval(approvalInput({ User: staff }));
        expect(verdict.Error?.Source).toBe('Status');
        expect(verdict.Error?.Message).toContain('does not hold');
        expect(verdict.ShouldStampReview).toBe(false);
    });

    it('denies when the authorization is not seeded (Unknown), instead of allowing', () => {
        const verdict = EvaluateGraphEdgeApproval(approvalInput({ Authorizations: [] }));
        expect(verdict.Error).not.toBeNull();
        expect(verdict.Error?.Message).toContain('not configured');
    });

    it('denies when the provider has no authorization list at all', () => {
        const verdict = EvaluateGraphEdgeApproval(approvalInput({ Authorizations: undefined }));
        expect(verdict.Error).not.toBeNull();
    });

    it('gives an Owner no bypass: an Owner without the grant is denied', () => {
        const verdict = EvaluateGraphEdgeApproval(approvalInput({ User: owner }));
        expect(verdict.Error).not.toBeNull();
    });

    it('denies an unauthenticated caller', () => {
        expect(EvaluateGraphEdgeApproval(approvalInput({ User: undefined })).Error).not.toBeNull();
    });

    it('gates creating a pre-approved (Declared, Approved) edge', () => {
        const create = approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Approved', User: staff });
        expect(GraphEdgeSaveNeedsApproval(create)).toBe(true);
        expect(EvaluateGraphEdgeApproval(create).Error).not.toBeNull();
        expect(EvaluateGraphEdgeApproval({ ...create, User: curator }).Error).toBeNull();
    });

    it('gates creating an edge with no Status, which the database stores as Approved (its column default)', () => {
        for (const NextStatus of [null, undefined]) {
            const create = approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus, User: staff });
            expect(GraphEdgeSaveNeedsApproval(create)).toBe(true);
            expect(EvaluateGraphEdgeApproval(create).Error).not.toBeNull();
        }
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Rejected' }))).toBe(false);
    });

    it('gates undoing a rejection: Rejected -> Proposed needs Graph: Approve Edges', () => {
        const undo = approvalInput({ PreviousStatus: 'Rejected', NextStatus: 'Proposed', User: staff });
        expect(GraphEdgeSaveNeedsApproval(undo)).toBe(true);
        expect(EvaluateGraphEdgeApproval(undo).Error).not.toBeNull();
        expect(EvaluateGraphEdgeApproval({ ...undo, User: curator }).Error).toBeNull();
    });

    it('gates every review decision, including Rejected -> Approved, and re-pointing an Approved edge', () => {
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ PreviousStatus: 'Rejected', NextStatus: 'Approved' }))).toBe(true);
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ PreviousStatus: 'Proposed', NextStatus: 'Rejected' }))).toBe(true);
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ PreviousStatus: 'Approved', NextStatus: 'Approved', IdentityChanged: true }))).toBe(true);
    });

    it('gates editing what an Approved edge says, and taking it out of Approved', () => {
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ PreviousStatus: 'Approved', NextStatus: 'Approved', ContentChanged: true }))).toBe(true);
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ PreviousStatus: 'Approved', NextStatus: 'Proposed' }))).toBe(true);
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ PreviousStatus: 'Proposed', NextStatus: 'Proposed', ContentChanged: true }))).toBe(false);
    });

    it('leaves ordinary saves ungated: a Proposed create, and an Approved edge whose identity is unchanged', () => {
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Proposed' }))).toBe(false);
        expect(GraphEdgeSaveNeedsApproval(approvalInput({ PreviousStatus: 'Approved', NextStatus: 'Approved', IdentityChanged: false }))).toBe(false);
        expect(EvaluateGraphEdgeApproval(approvalInput({ IsSaved: false, PreviousStatus: null, NextStatus: 'Proposed', User: staff })).Error).toBeNull();
    });
});

interface ProviderStubOptions {
    Authorizations?: AuthorizationInfo[];
    CountsByEntity?: Record<string, number>;
    FailEntity?: string;
}

interface ProviderStub {
    Entities: EntityInfo[];
    Authorizations: AuthorizationInfo[];
    ReadUsers: Array<UserInfo | undefined>;
    EntityByName: (name: string) => EntityInfo | undefined;
    EntityByID: (id: string) => EntityInfo | undefined;
    RunView: (p: RunViewParams, u?: UserInfo) => Promise<RunViewResult>;
    RunViews: (p: RunViewParams[], u?: UserInfo) => Promise<RunViewResult[]>;
    RunQuery: () => Promise<never>;
}

function makeProvider(options: ProviderStubOptions = {}): ProviderStub {
    const entities = [
        { ID: ENTITY_CONCEPTS_ID, Name: 'MJ: Graph Concepts', FirstPrimaryKey: { Name: 'ID' } },
        { ID: ENTITY_QUERIES_ID, Name: 'MJ: Queries', FirstPrimaryKey: { Name: 'ID' } },
        { ID: ENTITY_CONTENT_SOURCES_ID, Name: 'MJ: Content Sources', FirstPrimaryKey: { Name: 'ID' } },
        { ID: ENTITY_CONTENT_ITEMS_ID, Name: 'MJ: Content Items', FirstPrimaryKey: { Name: 'ID' } },
        { ID: ENTITY_PROPOSALS_ID, Name: 'MJ: AI Agent Learning Cycle Proposals', FirstPrimaryKey: { Name: 'ID' } },
        { ID: 'e-mj-graphs-test', Name: 'MJ: Graphs', FirstPrimaryKey: { Name: 'ID' } },
    ] as unknown as EntityInfo[];
    const stub: ProviderStub = {
        Entities: entities,
        Authorizations: options.Authorizations ?? [],
        ReadUsers: [],
        EntityByName: (name) => entities.find((e) => e.Name === name),
        EntityByID: (id) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        RunView: async (p) => {
            if (p.EntityName === options.FailEntity) {
                return { Success: false, ErrorMessage: 'boom', Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '' } as RunViewResult;
            }
            if (p.EntityName === 'MJ: Graphs') {
                const match = /ID\s*=\s*'([^']+)'/i.exec(p.ExtraFilter ?? '');
                const graphRow = { ID: match ? match[1] : 'graph-shared-test', Name: 'Shared Test Graph', ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' };
                return { Success: true, ErrorMessage: '', Results: [graphRow], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, UserViewRunID: '' } as RunViewResult;
            }
            if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                return { Success: true, ErrorMessage: '', Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '' } as RunViewResult;
            }
            const count = options.CountsByEntity?.[p.EntityName ?? ''] ?? 1;
            return { Success: true, ErrorMessage: '', Results: [], RowCount: 0, TotalRowCount: count, ExecutionTime: 0, UserViewRunID: '' } as RunViewResult;
        },
        RunViews: async (params, u) => {
            stub.ReadUsers.push(u);
            return params.map((p) => {
                if (p.EntityName === options.FailEntity) {
                    return { Success: false, ErrorMessage: 'boom', Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '' } as RunViewResult;
                }
                const count = options.CountsByEntity?.[p.EntityName ?? ''] ?? 1;
                return { Success: true, ErrorMessage: '', Results: [], RowCount: 0, TotalRowCount: count, ExecutionTime: 0, UserViewRunID: '' } as RunViewResult;
            });
        },
        RunQuery: async () => {
            throw new Error('not used');
        },
    };
    return stub;
}

describe('CheckGraphEdgeEndpointsExist (fails closed, reads as the caller)', () => {
    const endpoints = {
        SourceEntityID: ENTITY_CONCEPTS_ID,
        SourceRecordID: 'exists-1',
        TargetEntityID: ENTITY_QUERIES_ID,
        TargetRecordID: 'missing-2',
    };

    it('reports a missing or unreadable endpoint, reading as the caller', async () => {
        const provider = makeProvider({ CountsByEntity: { 'MJ: Queries': 0 } });
        const errors = await CheckGraphEdgeEndpointsExist(endpoints, provider as unknown as IMetadataProvider, curator);
        expect(errors).toHaveLength(1);
        expect(errors[0].Source).toBe('TargetRecordID');
        expect(errors[0].Message).toContain('does not exist');
        expect(provider.ReadUsers).toEqual([curator]);
    });

    it('treats an unknown endpoint entity and a failed read as errors, not a pass', async () => {
        const unknownEntity = await CheckGraphEdgeEndpointsExist(
            { ...endpoints, TargetEntityID: 'A9999999-0000-0000-0000-000000000000' },
            makeProvider() as unknown as IMetadataProvider,
            curator,
        );
        expect(unknownEntity.some((e) => e.Message.includes('not a known entity'))).toBe(true);

        const failedRead = await CheckGraphEdgeEndpointsExist(
            endpoints,
            makeProvider({ FailEntity: 'MJ: Graph Concepts' }) as unknown as IMetadataProvider,
            curator,
        );
        expect(failedRead.some((e) => e.Message.includes('Could not verify'))).toBe(true);
    });

    it('refuses to check without a caller', async () => {
        const errors = await CheckGraphEdgeEndpointsExist(endpoints, makeProvider() as unknown as IMetadataProvider, undefined);
        expect(errors).toHaveLength(1);
    });
});

describe('MJGraphEdgeEntityServer.ValidateAsync', () => {
    const storedEdgeType = { ID: EDGE_TYPE_STORED_ID, Name: 'Defines', GraphID: null, IsDirected: true, AllowStored: true };
    const defaultSysUser = makeUser('00000000-0000-4000-8000-000000000001', [], 'Owner');

    beforeEach(() => {
        engine.EdgeTypes = [storedEdgeType];
        engine.Loaded = true;
        engine.ConfigCalls = [];
        engine.ValidateEdgeEndpoint = () => true;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(defaultSysUser);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    interface EdgeFields extends GraphEdgeValidationInput {
        Origin: 'Declared' | 'Inferred';
        Status: 'Approved' | 'Provisional' | 'Proposed' | 'Rejected';
        IsSaved: boolean;
    }

    function makeEdge(fields: Partial<EdgeFields>, user: UserInfo, provider: ProviderStub | object): MJGraphEdgeEntityServer {
        const edge = new MJGraphEdgeEntityServer();
        const input = makeValidEdgeInput(fields);
        edge.GraphID = input.GraphID ?? '';
        edge.EdgeTypeID = input.EdgeTypeID ?? '';
        edge.SourceEntityID = input.SourceEntityID ?? '';
        edge.SourceRecordID = input.SourceRecordID ?? '';
        edge.TargetEntityID = input.TargetEntityID ?? '';
        edge.TargetRecordID = input.TargetRecordID ?? '';
        edge.Origin = fields.Origin ?? 'Declared';
        edge.Status = fields.Status ?? 'Approved';
        const internal = edge as unknown as { IsSaved: boolean; ContextCurrentUser: UserInfo; ProviderToUse: object };
        internal.IsSaved = fields.IsSaved ?? false;
        internal.ContextCurrentUser = user;
        internal.ProviderToUse = provider;
        return edge;
    }

    /** Runs `work` the way `EntityGraphOverlayStore.UpsertEdges` saves: inside the pipeline's approval scope, bound to `user`. */
    function inPipelineScope<T>(user: UserInfo, work: () => Promise<T>): Promise<T> {
        return ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Edges'], userId: user.ID },
            work,
        );
    }

    function markSaved(edge: MJGraphEdgeEntityServer, previousStatus: string, dirty: string[] = [], storedAttributes: string | null = null): void {
        const internal = edge as unknown as { IsSaved: boolean; FieldState: Record<string, { Dirty: boolean; OldValue: unknown }> };
        internal.IsSaved = true;
        internal.FieldState = {
            Status: { Dirty: previousStatus !== edge.Status, OldValue: previousStatus },
            Attributes: { Dirty: storedAttributes !== edge.Attributes, OldValue: storedAttributes },
        };
        for (const f of dirty) {
            internal.FieldState[f] = { Dirty: true, OldValue: 'old' };
        }
    }

    function deleteCalls(edge: MJGraphEdgeEntityServer): number {
        return (edge as unknown as { DeleteCalls: number }).DeleteCalls;
    }

    it('refuses a pre-approved Declared edge created by a caller without Graph: Approve Edges', async () => {
        const edge = makeEdge({ Status: 'Approved' }, staff, makeProvider({ Authorizations: makeApproveAuthorizations() }));
        const result = await edge.ValidateAsync();
        expect(result.Success).toBe(false);
        expect(result.Errors.some((e) => e.Source === 'Status' && e.Message.includes(GRAPH_APPROVE_EDGES_AUTHORIZATION))).toBe(true);
    });

    it('refuses approval when the authorization is unseeded', async () => {
        const edge = makeEdge({ Status: 'Approved' }, curator, makeProvider({ Authorizations: [] }));
        markSaved(edge, 'Proposed');
        const result = await edge.ValidateAsync();
        expect(result.Success).toBe(false);
        expect(result.Errors[0].Message).toContain('not configured');
    });

    it('approves for a curator, stamps the reviewer, and checks endpoints as the caller', async () => {
        const provider = makeProvider({ Authorizations: makeApproveAuthorizations() });
        const edge = makeEdge({ Status: 'Approved' }, curator, provider);
        markSaved(edge, 'Proposed', ['SourceRecordID']);
        const result = await edge.ValidateAsync();
        expect(result.Success).toBe(true);
        const attrs = JSON.parse(edge.Attributes ?? '{}') as Record<string, unknown>;
        expect(attrs['ReviewedByUserID']).toBe(curator.ID);
        expect(provider.ReadUsers).toEqual([curator]);
        expect(engine.ConfigCalls).toHaveLength(1);
    });

    it('lets anyone save a Proposed edge', async () => {
        const result = await makeEdge({ Status: 'Proposed' }, staff, makeProvider()).ValidateAsync();
        expect(result.Success).toBe(true);
    });

    it('refuses re-pointing an Approved edge without the authorization', async () => {
        const edge = makeEdge({ Status: 'Approved', IsSaved: true }, staff, makeProvider({ Authorizations: makeApproveAuthorizations() }));
        markSaved(edge, 'Approved', ['TargetRecordID']);
        const result = await edge.ValidateAsync();
        expect(result.Success).toBe(false);
    });

    it('fails closed when graph metadata is not loaded or the edge type is unknown', async () => {
        engine.Loaded = false;
        const notLoaded = await makeEdge({ Status: 'Proposed' }, staff, makeProvider()).ValidateAsync();
        expect(notLoaded.Success).toBe(false);

        engine.Loaded = true;
        engine.EdgeTypes = [];
        const unknownType = await makeEdge({ Status: 'Proposed' }, staff, makeProvider()).ValidateAsync();
        expect(unknownType.Success).toBe(false);
        expect(unknownType.Errors.some((e) => e.Source === 'EdgeTypeID' && e.Message.includes('not a known'))).toBe(true);
    });

    it('refuses to validate against a provider that cannot run views', async () => {
        const result = await makeEdge({ Status: 'Proposed' }, staff, { Entities: [] }).ValidateAsync();
        expect(result.Success).toBe(false);
        expect(result.Errors[0].Type).toBe(ValidationErrorType.Failure);
    });

    it('accepts a new Inferred edge that starts Approved from a caller who holds Graph: Approve Edges (IT162 SG4)', async () => {
        const result = await makeEdge({ Origin: 'Inferred', Status: 'Approved' }, curator, makeProvider({ Authorizations: makeApproveAuthorizations() })).ValidateAsync();
        expect(result.Errors.map((e) => e.Message)).toEqual([]);
        expect(result.Success).toBe(true);
    });

    it('refuses a new Inferred edge that starts Approved from a caller without the authorization, outside the pipeline scope', async () => {
        const result = await makeEdge({ Origin: 'Inferred', Status: 'Approved' }, staff, makeProvider({ Authorizations: makeApproveAuthorizations() })).ValidateAsync();
        expect(result.Success).toBe(false);
        expect(result.Errors.some((e) => e.Source === 'Status' && e.Message.includes(GRAPH_APPROVE_EDGES_AUTHORIZATION))).toBe(true);
    });

    it('accepts the pipeline\'s policy-approved Inferred edge inside its approval scope, for a run user without the authorization', async () => {
        const edge = makeEdge({ Origin: 'Inferred', Status: 'Approved' }, staff, makeProvider({ Authorizations: makeApproveAuthorizations() }));
        const result = await inPipelineScope(staff, () => edge.ValidateAsync());
        expect(result.Errors.map((e) => e.Message)).toEqual([]);
        expect(result.Success).toBe(true);
        expect(edge.Attributes).toBeNull(); // approved by policy, not reviewed by a person: no review stamp
    });

    it('gives an API save no pipeline scope: a client CRUD boundary masks it', async () => {
        const edge = makeEdge({ Origin: 'Inferred', Status: 'Approved' }, staff, makeProvider({ Authorizations: makeApproveAuthorizations() }));
        const result = await inPipelineScope(staff, () => ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => edge.ValidateAsync()));
        expect(result.Success).toBe(false);
    });

    it('approves nothing else inside the pipeline scope: a Declared edge, an approval of a saved edge, another user', async () => {
        const authorizations = makeApproveAuthorizations();
        const declared = await inPipelineScope(staff, () => makeEdge({ Origin: 'Declared', Status: 'Approved' }, staff, makeProvider({ Authorizations: authorizations })).ValidateAsync());
        expect(declared.Success).toBe(false);

        const saved = makeEdge({ Origin: 'Inferred', Status: 'Approved', IsSaved: true }, staff, makeProvider({ Authorizations: authorizations }));
        markSaved(saved, 'Proposed');
        expect((await inPipelineScope(staff, () => saved.ValidateAsync())).Success).toBe(false);

        const otherUser = await inPipelineScope(curator, () =>
            makeEdge({ Origin: 'Inferred', Status: 'Approved' }, staff, makeProvider({ Authorizations: authorizations })).ValidateAsync(),
        );
        expect(otherUser.Success).toBe(false);
    });

    it('refuses editing an Approved edge\'s content without the authorization, and re-stamps the reviewer with it', async () => {
        const authorizations = makeApproveAuthorizations();
        const byStaff = makeEdge({ Status: 'Approved', IsSaved: true }, staff, makeProvider({ Authorizations: authorizations }));
        markSaved(byStaff, 'Approved', ['Description']);
        expect((await byStaff.ValidateAsync()).Success).toBe(false);

        const byCurator = makeEdge({ Status: 'Approved', IsSaved: true }, curator, makeProvider({ Authorizations: authorizations }));
        markSaved(byCurator, 'Approved', ['Weight']);
        expect((await byCurator.ValidateAsync()).Success).toBe(true);
        expect(JSON.parse(byCurator.Attributes ?? '{}')['ReviewedByUserID']).toBe(curator.ID);
    });

    it('refuses a save that sets, changes or removes the review stamp unless it is the reviewing save itself', async () => {
        const forgedCreate = makeEdge({ Status: 'Proposed' }, staff, makeProvider());
        forgedCreate.Attributes = JSON.stringify({ ReviewedByUserID: curator.ID, Note: 'x' });
        const created = await forgedCreate.ValidateAsync();
        expect(created.Success).toBe(false);
        expect(created.Errors.some((e) => e.Source === 'Attributes' && e.Message.includes('ReviewedByUserID'))).toBe(true);

        const stored = JSON.stringify({ ReviewedByUserID: curator.ID, ReviewedAt: '2026-11-01T00:00:00.000Z', Note: 'x' });
        const rewritten = makeEdge({ Status: 'Rejected', IsSaved: true }, staff, makeProvider());
        rewritten.Attributes = JSON.stringify({ ReviewedByUserID: staff.ID, ReviewedAt: '2026-11-01T00:00:00.000Z', Note: 'x' });
        markSaved(rewritten, 'Rejected', [], stored);
        expect((await rewritten.ValidateAsync()).Success).toBe(false);

        const unrelated = makeEdge({ Status: 'Rejected', IsSaved: true }, staff, makeProvider());
        unrelated.Attributes = JSON.stringify({ ReviewedByUserID: curator.ID, ReviewedAt: '2026-11-01T00:00:00.000Z', Note: 'edited' });
        markSaved(unrelated, 'Rejected', [], stored);
        expect((await unrelated.ValidateAsync()).Success).toBe(true);
    });

    it('refuses deleting an Approved edge without the authorization; a Proposed edge, or a curator, may delete', async () => {
        const authorizations = makeApproveAuthorizations();
        const approvedByStaff = makeEdge({ Status: 'Approved', IsSaved: true }, staff, makeProvider({ Authorizations: authorizations }));
        markSaved(approvedByStaff, 'Approved');
        expect(await approvedByStaff.Delete()).toBe(false);
        expect(deleteCalls(approvedByStaff)).toBe(0);
        expect(approvedByStaff.LatestResult?.Message).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);

        const proposedByStaff = makeEdge({ Status: 'Proposed', IsSaved: true }, staff, makeProvider({ Authorizations: authorizations }));
        markSaved(proposedByStaff, 'Proposed');
        expect(await proposedByStaff.Delete()).toBe(true);

        const approvedByCurator = makeEdge({ Status: 'Approved', IsSaved: true }, curator, makeProvider({ Authorizations: authorizations }));
        markSaved(approvedByCurator, 'Approved');
        expect(await approvedByCurator.Delete()).toBe(true);
        expect(deleteCalls(approvedByCurator)).toBe(1);
    });

    it('lets the pipeline retract an Approved Inferred edge in its retraction scope, never a Declared one or outside it', async () => {
        const authorizations = makeApproveAuthorizations();
        const retract = <T>(user: UserInfo, work: () => Promise<T>): Promise<T> =>
            ServerOperationScopeManager.Instance.RunWithAuthority(
                { operationKey: GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Edges'], userId: user.ID },
                work,
            );

        const inferred = makeEdge({ Status: 'Approved', Origin: 'Inferred', IsSaved: true }, staff, makeProvider({ Authorizations: authorizations }));
        markSaved(inferred, 'Approved');
        expect(await retract(staff, () => inferred.Delete())).toBe(true);
        expect(deleteCalls(inferred)).toBe(1);

        const declared = makeEdge({ Status: 'Approved', Origin: 'Declared', IsSaved: true }, staff, makeProvider({ Authorizations: authorizations }));
        markSaved(declared, 'Approved');
        expect(await retract(staff, () => declared.Delete())).toBe(false);
        expect(deleteCalls(declared)).toBe(0);

        const outside = makeEdge({ Status: 'Approved', Origin: 'Inferred', IsSaved: true }, staff, makeProvider({ Authorizations: authorizations }));
        markSaved(outside, 'Approved');
        expect(await outside.Delete()).toBe(false);

        // The approval scope is for creating edges; it does not license deleting one.
        const wrongScope = makeEdge({ Status: 'Approved', Origin: 'Inferred', IsSaved: true }, staff, makeProvider({ Authorizations: authorizations }));
        markSaved(wrongScope, 'Approved');
        expect(await inPipelineScope(staff, () => wrongScope.Delete())).toBe(false);
    });

    it('reports a missing endpoint record', async () => {
        const result = await makeEdge({ Status: 'Proposed' }, staff, makeProvider({ CountsByEntity: { 'MJ: Queries': 0 } })).ValidateAsync();
        expect(result.Success).toBe(false);
        expect(result.Errors.some((e) => e.Source === 'TargetRecordID')).toBe(true);
    });

    it('enforces D42 approval stamps on edges: stamps Person/Policy on Approved/Provisional, clears on leaving, and refuses client spoofing', async () => {
        const auths = makeApproveAuthorizations();

        // 1. Curator approving a Proposed edge stamps Person + curator.ID + timestamp
        for (const targetStatus of ['Approved', 'Provisional'] as const) {
            const edge = makeEdge({ Status: targetStatus, IsSaved: true }, curator, makeProvider({ Authorizations: auths }));
            markSaved(edge, 'Proposed');
            const res = await edge.ValidateAsync();
            expect(res.Success).toBe(true);
            expect(edge.ApprovalMode).toBe('Person');
            expect(edge.ApprovedByUserID).toBe(curator.ID);
            expect(edge.ApprovedAt).toBeInstanceOf(Date);
            // Repeat ValidateAsync succeeds without false client-tamper rejection
            expect((await edge.ValidateAsync()).Success).toBe(true);
        }

        // 2. Pipeline policy-approved Inferred edge create stamps Policy with null ApprovedByUserID
        const policyEdge = makeEdge({ Origin: 'Inferred', Status: 'Approved' }, staff, makeProvider({ Authorizations: auths }));
        const policyRes = await inPipelineScope(staff, () => policyEdge.ValidateAsync());
        expect(policyRes.Success).toBe(true);
        expect(policyEdge.ApprovalMode).toBe('Policy');
        expect(policyEdge.ApprovedByUserID).toBeNull();
        expect(policyEdge.ApprovedAt).toBeInstanceOf(Date);

        // 3. Leaving Approved or Provisional to Proposed/Rejected clears all three D42 stamp columns
        for (const fromStatus of ['Approved', 'Provisional'] as const) {
            for (const toStatus of ['Proposed', 'Rejected'] as const) {
                const edge = makeEdge({ Status: toStatus, IsSaved: true }, curator, makeProvider({ Authorizations: auths }));
                edge.ApprovalMode = 'Person';
                edge.ApprovedByUserID = curator.ID;
                edge.ApprovedAt = new Date('2026-11-28T00:00:00Z');
                markSaved(edge, fromStatus);
                const res = await edge.ValidateAsync();
                expect(res.Success).toBe(true);
                expect(edge.ApprovalMode).toBeNull();
                expect(edge.ApprovedByUserID).toBeNull();
                expect(edge.ApprovedAt).toBeNull();
            }
        }

        // 4. Client spoofing any D42 column on create or update is refused for BOTH staff and curator
        for (const actor of [staff, curator]) {
            const forgedCreate = makeEdge({ Status: 'Proposed' }, actor, makeProvider({ Authorizations: auths }));
            forgedCreate.ApprovalMode = 'Person';
            expect((await forgedCreate.ValidateAsync()).Success).toBe(false);

            const forgedUpdate = makeEdge({ Status: 'Approved', IsSaved: true }, actor, makeProvider({ Authorizations: auths }));
            forgedUpdate.ApprovedByUserID = staff.ID;
            markSaved(forgedUpdate, 'Approved', ['ApprovedByUserID']);
            expect((await forgedUpdate.ValidateAsync()).Success).toBe(false);
        }
    });

    it('requires Graph: Approve Edges to edit AuthorityTierID on an Approved AuthoritativeFor edge, and enforces AuthoritativeFor endpoints (D17)', async () => {
        const authForEdgeType = {
            ID: EDGE_TYPE_AUTHORITATIVE_FOR_ID,
            Name: 'AuthoritativeFor',
            GraphID: null,
            IsDirected: true,
            AllowStored: true,
        };
        engine.EdgeTypes = [storedEdgeType, authForEdgeType];
        engine.ValidateEdgeEndpoint = (edgeTypeId, side, entityId) => {
            if (edgeTypeId.toUpperCase() !== EDGE_TYPE_AUTHORITATIVE_FOR_ID) {
                return true;
            }
            if (side === 'Source') {
                return entityId === ENTITY_CONTENT_SOURCES_ID || entityId === ENTITY_CONTENT_ITEMS_ID;
            }
            return entityId === ENTITY_CONCEPTS_ID;
        };

        const auths = makeApproveAuthorizations();
        const validFields: Partial<EdgeFields> = {
            EdgeTypeID: EDGE_TYPE_AUTHORITATIVE_FOR_ID,
            SourceEntityID: ENTITY_CONTENT_SOURCES_ID,
            TargetEntityID: ENTITY_CONCEPTS_ID,
        };

        // 1. Editing AuthorityTierID on an Approved AuthoritativeFor edge without Graph: Approve Edges is refused
        const byStaff = makeEdge({ ...validFields, Status: 'Approved', IsSaved: true }, staff, makeProvider({ Authorizations: auths }));
        byStaff.AuthorityTierID = AUTHORITY_TIER_BYLAWS_ID;
        markSaved(byStaff, 'Approved', ['AuthorityTierID']);
        const staffRes = await byStaff.ValidateAsync();
        expect(staffRes.Success).toBe(false);
        expect(staffRes.Errors.some((e) => e.Source === 'Status' && e.Message.includes(GRAPH_APPROVE_EDGES_AUTHORIZATION))).toBe(true);

        // 2. Editing AuthorityTierID on an Approved AuthoritativeFor edge WITH Graph: Approve Edges succeeds & re-stamps reviewer
        const byCurator = makeEdge({ ...validFields, Status: 'Approved', IsSaved: true }, curator, makeProvider({ Authorizations: auths }));
        byCurator.AuthorityTierID = AUTHORITY_TIER_BYLAWS_ID;
        markSaved(byCurator, 'Approved', ['AuthorityTierID']);
        const curatorRes = await byCurator.ValidateAsync();
        expect(curatorRes.Success).toBe(true);
        expect(byCurator.ApprovalMode).toBe('Person');
        expect(byCurator.ApprovedByUserID).toBe(curator.ID);

        // 3. Valid ContentItem -> GraphConcept Proposed edge with AuthorityTierID is allowed for staff
        const proposedItemEdge = makeEdge(
            {
                EdgeTypeID: EDGE_TYPE_AUTHORITATIVE_FOR_ID,
                SourceEntityID: ENTITY_CONTENT_ITEMS_ID,
                TargetEntityID: ENTITY_CONCEPTS_ID,
                Status: 'Proposed',
            },
            staff,
            makeProvider({ Authorizations: auths }),
        );
        proposedItemEdge.AuthorityTierID = AUTHORITY_TIER_BYLAWS_ID;
        expect((await proposedItemEdge.ValidateAsync()).Success).toBe(true);

        // 4. Invalid endpoints (reversed Concept -> ContentSource, or Query -> Concept) are rejected
        const reversed = makeEdge(
            {
                EdgeTypeID: EDGE_TYPE_AUTHORITATIVE_FOR_ID,
                SourceEntityID: ENTITY_CONCEPTS_ID,
                TargetEntityID: ENTITY_CONTENT_SOURCES_ID,
                Status: 'Proposed',
            },
            staff,
            makeProvider({ Authorizations: auths }),
        );
        const reversedRes = await reversed.ValidateAsync();
        expect(reversedRes.Success).toBe(false);
        expect(reversedRes.Errors.some((e) => e.Source === 'SourceEntityID')).toBe(true);
        expect(reversedRes.Errors.some((e) => e.Source === 'TargetEntityID')).toBe(true);

        const wrongSource = makeEdge(
            {
                EdgeTypeID: EDGE_TYPE_AUTHORITATIVE_FOR_ID,
                SourceEntityID: ENTITY_QUERIES_ID,
                TargetEntityID: ENTITY_CONCEPTS_ID,
                Status: 'Proposed',
            },
            staff,
            makeProvider({ Authorizations: auths }),
        );
        const wrongSourceRes = await wrongSource.ValidateAsync();
        expect(wrongSourceRes.Success).toBe(false);
        expect(wrongSourceRes.Errors.some((e) => e.Source === 'SourceEntityID')).toBe(true);
    });

    it('Decision A67 (Finding 1214): allows Rejected -> Proposed on Contradicts edge ONLY inside GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION for matching edge ID while preserving review stamp', async () => {
        const contradictsTypeId = 'C0000000-0000-4000-8000-000000000099';
        const edgeId = 'E0000000-0000-4000-8000-000000000777';
        engine.EdgeTypes = [
            storedEdgeType,
            { ID: contradictsTypeId, Name: 'Contradicts', GraphID: null, IsDirected: false, AllowStored: true },
        ];
        const auths = makeApproveAuthorizations();
        const priorStamp = JSON.stringify({ ReviewedByUserID: curator.ID, ReviewedAt: '2026-12-01T00:00:00Z' });
        const reopenedAttrs = JSON.stringify({
            ReviewedByUserID: curator.ID,
            ReviewedAt: '2026-12-01T00:00:00Z',
            priorRejections: [{ reviewedByUserId: curator.ID, reviewedAt: '2026-12-01T00:00:00Z' }],
        });

        // 1. Outside scope: non-approver staff cannot re-open Rejected -> Proposed
        const outsideEdge = makeEdge({ EdgeTypeID: contradictsTypeId, Status: 'Proposed', IsSaved: true }, staff, makeProvider({ Authorizations: auths }));
        outsideEdge.ID = edgeId;
        outsideEdge.Attributes = reopenedAttrs;
        markSaved(outsideEdge, 'Rejected', [], priorStamp);
        const outsideRes = await outsideEdge.ValidateAsync();
        expect(outsideRes.Success).toBe(false);

        // 2. Inside GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION for matching edgeId: succeeds while keeping review stamp intact!
        const insideEdge = makeEdge({ EdgeTypeID: contradictsTypeId, Status: 'Proposed', IsSaved: true }, staff, makeProvider({ Authorizations: auths }));
        insideEdge.ID = edgeId;
        insideEdge.Attributes = reopenedAttrs;
        markSaved(insideEdge, 'Rejected', [], priorStamp);
        const insideRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Edges'],
                userId: staff.ID,
                targetRecordId: edgeId,
            },
            () => insideEdge.ValidateAsync(),
        );
        expect(insideRes.Success).toBe(true);

        // 3. Non-Contradicts edge inside scope is STILL refused
        const wrongTypeEdge = makeEdge({ EdgeTypeID: storedEdgeType.ID, Status: 'Proposed', IsSaved: true }, staff, makeProvider({ Authorizations: auths }));
        wrongTypeEdge.ID = edgeId;
        wrongTypeEdge.Attributes = reopenedAttrs;
        markSaved(wrongTypeEdge, 'Rejected', [], priorStamp);
        const wrongTypeRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Edges'],
                userId: staff.ID,
                targetRecordId: edgeId,
            },
            () => wrongTypeEdge.ValidateAsync(),
        );
        expect(wrongTypeRes.Success).toBe(false);

        // 4. Finding 1234: mismatched targetRecordId, Rejected -> Approved inside scope, and client boundary MUST all be refused
        const wrongTargetEdge = makeEdge({ EdgeTypeID: contradictsTypeId, Status: 'Proposed', IsSaved: true }, staff, makeProvider({ Authorizations: auths }));
        wrongTargetEdge.ID = edgeId;
        wrongTargetEdge.Attributes = reopenedAttrs;
        markSaved(wrongTargetEdge, 'Rejected', [], priorStamp);
        const wrongTargetRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Edges'],
                userId: staff.ID,
                targetRecordId: 'E0000000-0000-4000-8000-000000000888',
            },
            () => wrongTargetEdge.ValidateAsync(),
        );
        expect(wrongTargetRes.Success).toBe(false);

        const approveInsideScope = makeEdge({ EdgeTypeID: contradictsTypeId, Status: 'Approved', IsSaved: true }, staff, makeProvider({ Authorizations: auths }));
        approveInsideScope.ID = edgeId;
        approveInsideScope.Attributes = reopenedAttrs;
        markSaved(approveInsideScope, 'Rejected', [], priorStamp);
        const approveInsideRes = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Edges'],
                userId: staff.ID,
                targetRecordId: edgeId,
            },
            () => approveInsideScope.ValidateAsync(),
        );
        expect(approveInsideRes.Success).toBe(false);

        const clientBoundaryEdge = makeEdge({ EdgeTypeID: contradictsTypeId, Status: 'Proposed', IsSaved: true }, staff, makeProvider({ Authorizations: auths }));
        clientBoundaryEdge.ID = edgeId;
        clientBoundaryEdge.Attributes = reopenedAttrs;
        markSaved(clientBoundaryEdge, 'Rejected', [], priorStamp);
        const clientBoundaryRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            clientBoundaryEdge.ValidateAsync(),
        );
        expect(clientBoundaryRes.Success).toBe(false);
    });

    it('Finding 1230 (A67): stamps conceptContentFingerprints onto Attributes when rejecting an extraction-proposed Contradicts edge', async () => {
        const contradictsTypeId = 'C0000000-0000-4000-8000-000000000099';
        const conceptAId = '11111111-1111-4111-8111-000000001230';
        const conceptBId = '22222222-2222-4222-8222-000000001230';
        engine.EdgeTypes = [
            storedEdgeType,
            { ID: contradictsTypeId, Name: 'Contradicts', GraphID: null, IsDirected: false, AllowStored: true },
        ];
        const auths = makeApproveAuthorizations();
        const provider = makeProvider({ Authorizations: auths }) as unknown as Record<string, unknown>;
        provider['EntityByName'] = (name: string) =>
            name === 'MJ: Graph Concepts'
                ? { ID: ENTITY_CONCEPTS_ID, Name: name }
                : name === 'MJ: Graphs'
                  ? { ID: 'e-mj-graphs-test', Name: name }
                  : undefined;
        const conceptRowA = { ID: conceptAId, Name: 'Policy A', ConceptType: 'Policy', Synonyms: null, Description: '21-day quarantine', Specification: null, AuthorityTier: 'Board Policy' };
        const conceptRowB = { ID: conceptBId, Name: 'SOP B', ConceptType: 'Process', Synonyms: '["fast-release"]', Description: '14-day release', Specification: null, AuthorityTier: 'Executive SOP' };
        provider['RunView'] = async (params: { EntityName?: string }) => {
            if (params.EntityName === 'MJ: Graphs') {
                return { Success: true, Results: [{ ID: GRAPH_ID, ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }], RowCount: 1, TotalRowCount: 1 };
            }
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [conceptRowA, conceptRowB],
                    RowCount: 2,
                    TotalRowCount: 2,
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        };

        const sysUser = { ID: '00000000-0000-4000-8000-000000000001', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            const extractionEdge = makeEdge(
                {
                    EdgeTypeID: contradictsTypeId,
                    SourceEntityID: ENTITY_CONCEPTS_ID,
                    SourceRecordID: conceptAId,
                    TargetEntityID: ENTITY_CONCEPTS_ID,
                    TargetRecordID: conceptBId,
                    Status: 'Rejected',
                    IsSaved: true,
                },
                curator,
                provider,
            );
            extractionEdge.Attributes = JSON.stringify({ originNote: 'extracted' });
            markSaved(extractionEdge, 'Proposed', [], JSON.stringify({ originNote: 'extracted' }));

            const res = await extractionEdge.ValidateAsync();
            expect(res.Success).toBe(true);
            const parsed = JSON.parse(extractionEdge.Attributes ?? '{}') as Record<string, unknown>;
            expect(parsed['originNote']).toBe('extracted');
            expect(parsed['ReviewedByUserID']).toBe(curator.ID);
            const fps = parsed['conceptContentFingerprints'] as Record<string, string>;
            expect(fps).toBeDefined();
            // Finding 1247: assert exact SHA-256 parity with BuildCanonicalContradictionConceptPayload used by the sweep.
            const expectedA = createHash('sha256').update(BuildCanonicalContradictionConceptPayload(conceptRowA)).digest('hex');
            const expectedB = createHash('sha256').update(BuildCanonicalContradictionConceptPayload(conceptRowB)).digest('hex');
            expect(fps[conceptAId.toLowerCase()]).toBe(expectedA);
            expect(fps[conceptBId.toLowerCase()]).toBe(expectedB);
        } finally {
            sysSpy.mockRestore();
        }
    });

    it('Finding 1238: refuses client add, change, or removal of server-owned conceptContentFingerprints on Attributes', async () => {
        const contradictsTypeId = 'C0000000-0000-4000-8000-000000000099';
        engine.EdgeTypes = [
            storedEdgeType,
            { ID: contradictsTypeId, Name: 'Contradicts', GraphID: null, IsDirected: false, AllowStored: true },
        ];
        const auths = makeApproveAuthorizations();
        const storedAttrs = JSON.stringify({
            ReviewedByUserID: curator.ID,
            ReviewedAt: '2026-12-04T00:00:00.000Z',
            conceptContentFingerprints: { a: 'aaa', b: 'bbb' },
        });

        // 1. Add on create (Proposed edge) -> REFUSED
        const addEdge = makeEdge({ EdgeTypeID: contradictsTypeId, Status: 'Proposed', IsSaved: false }, curator, makeProvider({ Authorizations: auths }));
        addEdge.Attributes = JSON.stringify({ conceptContentFingerprints: { a: 'forged' } });
        const addRes = await addEdge.ValidateAsync();
        expect(addRes.Success).toBe(false);
        expect(addRes.Errors.some((e) => e.Source === 'Attributes' && /conceptContentFingerprints/.test(e.Message))).toBe(true);

        // 2. Change on already-Rejected edge (even by Approver!) -> REFUSED
        const changeEdge = makeEdge({ EdgeTypeID: contradictsTypeId, Status: 'Rejected', IsSaved: true }, curator, makeProvider({ Authorizations: auths }));
        changeEdge.Attributes = JSON.stringify({
            ReviewedByUserID: curator.ID,
            ReviewedAt: '2026-12-04T00:00:00.000Z',
            conceptContentFingerprints: { a: 'corrupted', b: 'bbb' },
        });
        markSaved(changeEdge, 'Rejected', [], storedAttrs);
        const changeRes = await changeEdge.ValidateAsync();
        expect(changeRes.Success).toBe(false);
        expect(changeRes.Errors.some((e) => e.Source === 'Attributes' && /conceptContentFingerprints/.test(e.Message))).toBe(true);

        // 3. Removal on already-Rejected edge -> REFUSED
        const removeEdge = makeEdge({ EdgeTypeID: contradictsTypeId, Status: 'Rejected', IsSaved: true }, curator, makeProvider({ Authorizations: auths }));
        removeEdge.Attributes = JSON.stringify({
            ReviewedByUserID: curator.ID,
            ReviewedAt: '2026-12-04T00:00:00.000Z',
        });
        markSaved(removeEdge, 'Rejected', [], storedAttrs);
        const removeRes = await removeEdge.ValidateAsync();
        expect(removeRes.Success).toBe(false);
        expect(removeRes.Errors.some((e) => e.Source === 'Attributes' && /conceptContentFingerprints/.test(e.Message))).toBe(true);
    });

    it('Findings 1239 & 1250 (Decision A71): fails on concept read error or missing system user, but allows rejection when an endpoint concept was deleted (logging edge ID)', async () => {
        const contradictsTypeId = 'C0000000-0000-4000-8000-000000000099';
        const edgeId = 'E0000000-0000-4000-8000-000000001239';
        const conceptAId = '11111111-1111-4111-8111-000000001239';
        const conceptBId = '22222222-2222-4222-8222-000000001239';
        const sysUser = { ID: '00000000-0000-4000-8000-000000000001', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        engine.EdgeTypes = [
            storedEdgeType,
            { ID: contradictsTypeId, Name: 'Contradicts', GraphID: null, IsDirected: false, AllowStored: true },
        ];
        const auths = makeApproveAuthorizations();

        // 1. RunView returns Success: false -> rejection MUST fail with edge ID
        const sysSpy1 = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            const failProvider = makeProvider({ Authorizations: auths }) as unknown as Record<string, unknown>;
            failProvider['EntityByName'] = (name: string) =>
                name === 'MJ: Graph Concepts'
                    ? { ID: ENTITY_CONCEPTS_ID, Name: name }
                    : name === 'MJ: Graphs'
                      ? { ID: 'e-mj-graphs-test', Name: name }
                      : undefined;
            failProvider['RunView'] = async (params: { EntityName?: string }) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: GRAPH_ID, ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }], RowCount: 1, TotalRowCount: 1 };
                }
                return { Success: false, ErrorMessage: 'simulated DB error', Results: [], RowCount: 0, TotalRowCount: 0 };
            };

            const failEdge = makeEdge(
                { EdgeTypeID: contradictsTypeId, SourceEntityID: ENTITY_CONCEPTS_ID, SourceRecordID: conceptAId, TargetEntityID: ENTITY_CONCEPTS_ID, TargetRecordID: conceptBId, Status: 'Rejected', IsSaved: true },
                curator,
                failProvider,
            );
            failEdge.ID = edgeId;
            markSaved(failEdge, 'Proposed', [], null);
            const failRes = await failEdge.ValidateAsync();
            expect(failRes.Success).toBe(false);
            expect(failRes.Errors.some((e) => e.Source === 'Attributes' && e.Message.includes(edgeId) && /simulated DB error/.test(e.Message))).toBe(true);

            // 2. Decision A71 (Finding 1250): deleted endpoint concept -> rejection SUCCEEDS, skips fingerprint stamp
            const missingProvider = makeProvider({ Authorizations: auths }) as unknown as Record<string, unknown>;
            missingProvider['EntityByName'] = (name: string) =>
                name === 'MJ: Graph Concepts'
                    ? { ID: ENTITY_CONCEPTS_ID, Name: name }
                    : name === 'MJ: Graphs'
                      ? { ID: 'e-mj-graphs-test', Name: name }
                      : undefined;
            missingProvider['RunView'] = async (params: { EntityName?: string }) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: GRAPH_ID, ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }], RowCount: 1, TotalRowCount: 1 };
                }
                return {
                    Success: true,
                    Results: [{ ID: conceptAId, Name: 'Only A', ConceptType: 'Policy', Synonyms: null, Description: null, Specification: null, AuthorityTier: null }],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            };

            const missingEdge = makeEdge(
                { EdgeTypeID: contradictsTypeId, SourceEntityID: ENTITY_CONCEPTS_ID, SourceRecordID: conceptAId, TargetEntityID: ENTITY_CONCEPTS_ID, TargetRecordID: conceptBId, Status: 'Rejected', IsSaved: true },
                curator,
                missingProvider,
            );
            missingEdge.ID = edgeId;
            markSaved(missingEdge, 'Proposed', [], null);
            const missingRes = await missingEdge.ValidateAsync();
            expect(missingRes.Success).toBe(true);
            const missingAttrs = JSON.parse(missingEdge.Attributes ?? '{}') as Record<string, unknown>;
            expect(missingAttrs['conceptContentFingerprints']).toBeUndefined();
        } finally {
            sysSpy1.mockRestore();
        }

        // 3. Finding 1250: no system user -> rejection MUST fail (never fall back to caller read)
        const sysSpyNull = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        try {
            const noSysProvider = makeProvider({ Authorizations: auths }) as unknown as Record<string, unknown>;
            noSysProvider['EntityByName'] = (name: string) =>
                name === 'MJ: Graph Concepts'
                    ? { ID: ENTITY_CONCEPTS_ID, Name: name }
                    : name === 'MJ: Graphs'
                      ? { ID: 'e-mj-graphs-test', Name: name }
                      : undefined;
            const noSysEdge = makeEdge(
                { EdgeTypeID: contradictsTypeId, SourceEntityID: ENTITY_CONCEPTS_ID, SourceRecordID: conceptAId, TargetEntityID: ENTITY_CONCEPTS_ID, TargetRecordID: conceptBId, Status: 'Rejected', IsSaved: true },
                curator,
                noSysProvider,
            );
            noSysEdge.ID = edgeId;
            markSaved(noSysEdge, 'Proposed', [], null);
            const noSysRes = await noSysEdge.ValidateAsync();
            expect(noSysRes.Success).toBe(false);
            expect(noSysRes.Errors.some((e) => e.Source === 'Attributes' && e.Message.includes(edgeId) && /no system user/i.test(e.Message))).toBe(true);
        } finally {
            sysSpyNull.mockRestore();
        }
    });

    it('1354: enforces second-person ratification on MJ: Graph Edges across Provisional -> Proposed -> Approved two-save downgrades via MJ: Record Changes', async () => {
        const edgeId = 'E0000000-0000-4000-8000-000000001354';
        const sysUser = { ID: '00000000-0000-4000-8000-000000000001', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const secondCurator = makeUser('u-curator-2', [CURATOR_ROLE_ID]);
        engine.EdgeTypes = [storedEdgeType];
        const auths = makeApproveAuthorizations();
        const provider = makeProvider({ Authorizations: auths }) as unknown as Record<string, unknown>;
        provider['EntityByName'] = (name: string) => ({ ID: `e-${name}`, Name: name });
        provider['RunView'] = async (params: { EntityName?: string }) => {
            if (params.EntityName === 'MJ: Graphs') {
                return { Success: true, Results: [{ ID: GRAPH_ID, ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }], RowCount: 1, TotalRowCount: 1 };
            }
            if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                return { Success: true, Results: [{ ID: 'prop-edge-tax-1', ApprovalRequestID: null, UserID: staff.ID }], RowCount: 1, TotalRowCount: 1 };
            }
            if (params.EntityName === 'MJ: Record Changes') {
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
                            FullRecordJSON: JSON.stringify({ ID: edgeId, Status: 'Proposed', ApprovedByUserID: null }),
                        },
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        };
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            const sameCuratorEdge = makeEdge({ Status: 'Approved', IsSaved: true }, curator, provider);
            sameCuratorEdge.ID = edgeId;
            sameCuratorEdge.ApprovedByUserID = null;
            markSaved(sameCuratorEdge, 'Proposed');
            const sameRes = await sameCuratorEdge.ValidateAsync();
            expect(sameRes.Success).toBe(false);
            expect(sameRes.Errors.some((e) => /second person distinct from the initial approver/i.test(e.Message))).toBe(true);

            const secondCuratorEdge = makeEdge({ Status: 'Approved', IsSaved: true }, secondCurator, provider);
            secondCuratorEdge.ID = edgeId;
            secondCuratorEdge.ApprovedByUserID = null;
            markSaved(secondCuratorEdge, 'Proposed');
            const secondRes = await secondCuratorEdge.ValidateAsync();
            expect(secondRes.Success).toBe(true);

            // Should-fix #1 unified TxVar contract:
            // - Status, ID, GraphID, Attributes, and approval stamps are refused on BOTH creates & updates.
            // - Saved edges refuse ALL identity & content TxVars.
            // - Brand-new Proposed edges ALLOW endpoint/payload TxVars (e.g. Concept + SourcedFrom Edge in one TransactionGroup),
            //   while enforcing Define PK integrity and post-substitution synchronous Validate() invariants!
            expect(makeEdge({ Status: 'Proposed', IsSaved: false }, curator, provider).EnforceSyncValidateOnTransactionVariable).toBe(true);
            for (const varField of [
                'Status',
                'ID',
                'GraphID',
                'EdgeTypeID',
                'SourceEntityID',
                'TargetEntityID',
                'Attributes',
                'ApprovalMode',
                'ApprovedByUserID',
                'ApprovedAt',
            ] as const) {
                for (const actor of [staff, curator] as const) {
                    const createTx = makeEdge({ Status: 'Proposed', IsSaved: false }, actor, provider);
                    (createTx as unknown as { TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> } }).TransactionGroup = {
                        Variables: [{ EntityObject: createTx, Type: 'Use', FieldName: varField }],
                    };
                    const createVal = await createTx.ValidateAsync();
                    expect(createVal.Success).toBe(false);
                    expect(await createTx.Save({ SkipAsyncValidation: true })).toBe(false);
                    expect(createTx.Validate().Success).toBe(false);
                }

                const curatorSavedTx = makeEdge({ Status: 'Provisional', IsSaved: true }, curator, provider);
                curatorSavedTx.ID = edgeId;
                markSaved(curatorSavedTx, 'Proposed');
                (curatorSavedTx as unknown as { TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> } }).TransactionGroup = {
                    Variables: [{ EntityObject: curatorSavedTx, Type: 'Use', FieldName: varField }],
                };
                const curatorVal = await curatorSavedTx.ValidateAsync();
                expect(curatorVal.Success).toBe(false);
                expect(curatorVal.Errors.some((e) => /cannot be bound via transaction variables/i.test(e.Message))).toBe(true);
                expect(await curatorSavedTx.Save({ SkipAsyncValidation: true })).toBe(false);
                expect(curatorSavedTx.Validate().Success).toBe(false);
            }

            for (const fieldName of [
                'SourceRecordID',
                'TargetRecordID',
                'Description',
                'Weight',
                'Origin',
                'Confidence',
                'AuthorityTierID',
            ] as const) {
                const staffSavedTx = makeEdge({ Status: 'Approved', IsSaved: true }, staff, provider);
                staffSavedTx.ID = edgeId;
                markSaved(staffSavedTx, 'Approved');
                (staffSavedTx as unknown as { TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> } }).TransactionGroup = {
                    Variables: [{ EntityObject: staffSavedTx, Type: 'Use', FieldName: fieldName }],
                };
                expect((await staffSavedTx.ValidateAsync()).Success).toBe(false);
                expect(await staffSavedTx.Save({ SkipAsyncValidation: true })).toBe(false);
                expect(staffSavedTx.Validate().Success).toBe(false);
            }

            // New Proposed edge with TransactionVariable on endpoint/payload succeeds in ValidateAsync() and Validate()
            const txCreateProvider = makeProvider({ Authorizations: auths });
            const conceptDonor = { ID: '', Description: 'arbitrary text', EntityInfo: { ID: ENTITY_CONCEPTS_ID, PrimaryKeys: [{ Name: 'ID' }] } };
            const defineVar = { Name: 'newConceptId', EntityObject: conceptDonor, Type: 'Define', FieldName: 'ID', IsProcessed: false };
            const proposedCreateEndpointTx = makeEdge({ Status: 'Proposed', IsSaved: false }, staff, txCreateProvider);
            proposedCreateEndpointTx.SourceRecordID = '';
            (proposedCreateEndpointTx as unknown as { TransactionGroup?: { Variables: unknown[] } }).TransactionGroup = {
                Variables: [
                    defineVar,
                    { Name: 'newConceptId', EntityObject: proposedCreateEndpointTx, Type: 'Use', FieldName: 'SourceRecordID' },
                ],
            };
            expect(proposedCreateEndpointTx.Validate().Success).toBe(true);
            expect((await proposedCreateEndpointTx.ValidateAsync()).Success).toBe(true);
            // Once SetEntityValuesFromVariables processes the variable, Validate() enforces full invariants synchronously!
            defineVar.IsProcessed = true;
            proposedCreateEndpointTx.SourceRecordID = 'C0000001-0000-4000-8000-000000000901';
            expect(proposedCreateEndpointTx.Validate().Success).toBe(true);
            // Post-substitution empty/self-loop is refused synchronously in Validate()
            proposedCreateEndpointTx.SourceRecordID = '';
            expect(proposedCreateEndpointTx.Validate().Success).toBe(false);
            proposedCreateEndpointTx.SourceEntityID = proposedCreateEndpointTx.TargetEntityID;
            proposedCreateEndpointTx.SourceRecordID = proposedCreateEndpointTx.TargetRecordID;
            expect(proposedCreateEndpointTx.Validate().Success).toBe(false);

            // Non-PK Define -> endpoint Use (Description -> SourceRecordID) MUST be refused!
            const badDefineEdge = makeEdge({ Status: 'Proposed', IsSaved: false }, staff, txCreateProvider);
            badDefineEdge.SourceRecordID = '';
            (badDefineEdge as unknown as { TransactionGroup?: { Variables: unknown[] } }).TransactionGroup = {
                Variables: [
                    { Name: 'badVar', EntityObject: conceptDonor, Type: 'Define', FieldName: 'Description', IsProcessed: false },
                    { Name: 'badVar', EntityObject: badDefineEdge, Type: 'Use', FieldName: 'SourceRecordID' },
                ],
            };
            expect((await badDefineEdge.ValidateAsync()).Success).toBe(false);

            // Missing Define for SourceRecordID/TargetRecordID MUST be refused in Validate(), ValidateAsync(), and Save()!
            const missingDefineEdge = makeEdge({ Status: 'Proposed', IsSaved: false }, staff, txCreateProvider);
            missingDefineEdge.SourceRecordID = '';
            (missingDefineEdge as unknown as { TransactionGroup?: { Variables: unknown[] } }).TransactionGroup = {
                Variables: [{ Name: 'missingVar', EntityObject: missingDefineEdge, Type: 'Use', FieldName: 'SourceRecordID' }],
            };
            expect(missingDefineEdge.Validate().Success).toBe(false);
            expect((await missingDefineEdge.ValidateAsync()).Success).toBe(false);
            expect(await missingDefineEdge.Save({ SkipAsyncValidation: true })).toBe(false);

            // Variable SourceRecordID + literal unreadable TargetRecordID MUST still run CheckGraphEdgeEndpointsExist on TargetRecordID!
            const partialVarProvider = makeProvider({
                Authorizations: auths,
                CountsByEntity: { 'MJ: Queries': 0 },
            });
            const freshDefineVar = { Name: 'newConceptId', EntityObject: conceptDonor, Type: 'Define', FieldName: 'ID', IsProcessed: false };
            const partialVarEdge = makeEdge({ Status: 'Proposed', IsSaved: false }, staff, partialVarProvider);
            partialVarEdge.SourceRecordID = '';
            (partialVarEdge as unknown as { TransactionGroup?: { Variables: unknown[] } }).TransactionGroup = {
                Variables: [
                    freshDefineVar,
                    { Name: 'newConceptId', EntityObject: partialVarEdge, Type: 'Use', FieldName: 'SourceRecordID' },
                ],
            };
            const partialValAsync = await partialVarEdge.ValidateAsync();
            expect(partialValAsync.Success).toBe(false);
            expect(partialValAsync.Errors.some((e) => e.Source === 'TargetRecordID')).toBe(true);

            // Payload TxVar on non-Proposed create (e.g. Approved) is refused even for curator!
            const nonProposedCreatePayloadTx = makeEdge({ Status: 'Approved', IsSaved: false }, curator, provider);
            (nonProposedCreatePayloadTx as unknown as { TransactionGroup?: { Variables: unknown[] } }).TransactionGroup = {
                Variables: [{ EntityObject: nonProposedCreatePayloadTx, Type: 'Use', FieldName: 'SourceRecordID' }],
            };
            expect((await nonProposedCreatePayloadTx.ValidateAsync()).Success).toBe(false);
            expect(nonProposedCreatePayloadTx.Validate().Success).toBe(false);
        } finally {
            sysSpy.mockRestore();
        }
    });
});

// Keep the imported ValidationResult referenced so the mock factory's dynamic import has a static twin.
void ValidationResult;
