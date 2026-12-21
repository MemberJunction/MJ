/**
 * Authoritative entity-server guard tests for Slice 5.3 automatic promotion
 * (`VerifyAutoApprovalInEntityServerAsync` + `ResolveProposalAutoApprovalScope`):
 * - Finding 587: non-router code opening `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION` /
 *   `GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION` is independently verified against stored DB facts.
 * - Finding 588: unsaved (`!IsSaved`) concept/edge create inside auto-approval scope is REFUSED.
 * - Finding 590 & 646: A36 acting-user & `frame.userId` `Use` permission and A43 start status are enforced.
 * - Findings 593, 634, 635, 637, 640: Frozen Tests #9 (default `'Review'` blocks BOTH concepts & edges),
 *   #10 (legitimate `'Auto'` / `'Auto With Audit'` / `'Policy'` Term or Edge returns `null` error from guard),
 *   and #11 (all 4 D32 DB hard floors block BOTH concepts & edges: Policy/Process, Contradicts/Supersedes
 *   Approved, real stored Untrusted External source, missing/`Review` `'Graph:ExternalAudience'`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    CompositeKey,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import {
    FormatAutoPromotionOperationToken,
    GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
    GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    TAXONOMY_IMPORT_SAMPLER_STRATEGY,
    type MJGraphConceptEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    ResolveProposalAutoApprovalScope,
    VerifyAutoApprovalInEntityServerAsync,
} from '../custom/canonAutoPromotionServerGuard';

const GRAPH_ID = '11111111-1111-4587-8587-000000000001';
const CONCEPT_ID = '22222222-2222-4587-8587-000000000001';
const APPROVED_CONCEPT_ID = '22222222-2222-4587-8587-000000000002';
const EDGE_ID = '22222222-2222-4587-8587-000000000009';
const PROPOSAL_ID = '33333333-3333-4587-8587-000000000001';
const MODEL_A_ID = '44444444-4444-4587-8587-000000000001';
const MODEL_B_ID = '44444444-4444-4587-8587-000000000002';
const ACTING_USER_ID = '55555555-5555-4587-8587-000000000001';
const OTHER_USER_ID = '55555555-5555-4587-8587-000000000002';
const SYS_USER_ID = '55555555-5555-4587-8587-000000000099';
const CONTENT_CHUNK_ID = '66666666-6666-4587-8587-000000000001';
const CONTENT_ITEM_ID = '66666666-6666-4587-8587-000000000002';
const CONTENT_SOURCE_ID = '66666666-6666-4587-8587-000000000003';

const ACTING_USER = new UserInfo(undefined, {
    ID: ACTING_USER_ID,
    Name: 'Steward',
    Email: 'steward@example.com',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
});

const OTHER_USER = new UserInfo(undefined, {
    ID: OTHER_USER_ID,
    Name: 'Other User',
    Email: 'other@example.com',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
});

const SYS_USER = new UserInfo(undefined, {
    ID: SYS_USER_ID,
    Name: 'System',
    Email: 'sys@example.com',
    Type: 'Owner',
    IsActive: true,
    UserRoles: [],
});

interface GuardFixtureOptions {
    readonly TargetKind?: 'Concept' | 'Edge';
    readonly ConceptType?: string;
    readonly EdgeType?: string;
    readonly EdgeTouchesApproved?: boolean;
    readonly ProposalStatus?: string;
    readonly SourceTrustTier?: 'Approved Canon' | 'Verified Active' | 'Provisional User' | 'Untrusted External';
    readonly DecisionClasses?: Array<{ GraphID: string; DecisionClass: string; Mode: 'Auto' | 'Auto With Audit' | 'Review' }>;
    readonly ContradictsApproved?: boolean;
    readonly SupersedesApproved?: boolean;
    readonly CanUse?: boolean;
    readonly FailUserRolesRead?: boolean;
    readonly SamplerStrategy?: string | null;
    readonly EmptyProposalSources?: boolean;
    readonly SingleNoteSource?: boolean;
}

function buildGuardFixture(opts: GuardFixtureOptions = {}) {
    const isEdge = opts.TargetKind === 'Edge';
    const conceptType = opts.ConceptType ?? 'Term';
    const decisionClasses = opts.DecisionClasses ?? [
        { GraphID: GRAPH_ID, DecisionClass: isEdge ? 'Create Graph Edge' : `Create Canon Concept:${conceptType}`, Mode: 'Auto' as const },
        { GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Auto' as const },
    ];
    const sourceTrustTier = opts.SourceTrustTier ?? 'Verified Active';
    const proposalRecord = {
        ID: PROPOSAL_ID,
        UserID: ACTING_USER_ID,
        Status: opts.ProposalStatus ?? 'Awaiting Approval',
        ProposalType: isEdge ? 'Create Graph Edge' : 'Create Canon Concept',
        SamplerStrategy: opts.SamplerStrategy ?? 'Document Extraction',
        SourceTrustCeiling: sourceTrustTier,
        DistinctUserCount: 2,
        ProposingModelID: MODEL_A_ID,
        AIReviewerModelID: MODEL_B_ID,
        AIReviewerDecision: 'Approve',
        AppliedGraphConceptID: isEdge ? null : CONCEPT_ID,
        AppliedGraphEdgeID: isEdge ? EDGE_ID : null,
        ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
        InnerLoad: async (key: CompositeKey) => String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase() === PROPOSAL_ID.toLowerCase(),
    };
    const conceptRecord = {
        ID: CONCEPT_ID,
        GraphID: GRAPH_ID,
        Status: 'Proposed' as MJGraphConceptEntity['Status'],
        ConceptType: conceptType,
        ConceptTypeID: 'ct-1',
        AuthorityTierID: null,
        InnerLoad: async (key: CompositeKey) => String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase() === CONCEPT_ID.toLowerCase(),
    };
    const edgeRecord = {
        ID: EDGE_ID,
        GraphID: GRAPH_ID,
        Status: 'Proposed' as const,
        EdgeType: opts.EdgeType ?? 'RelatesTo',
        EdgeTypeID: 'et-1',
        SourceEntityID: 'e-MJ: Graph Concepts',
        SourceRecordID: CONCEPT_ID,
        TargetEntityID: 'e-MJ: Graph Concepts',
        TargetRecordID: opts.EdgeTouchesApproved ? APPROVED_CONCEPT_ID : CONCEPT_ID,
        InnerLoad: async (key: CompositeKey) => String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase() === EDGE_ID.toLowerCase(),
    };

    const runView = async (params: RunViewParams) => {
        const filter = String(params.ExtraFilter ?? '');
        if (params.EntityName === 'MJ: Graph Decision Classes') {
            const filtered = filter.includes(GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                ? decisionClasses.filter((d) => d.DecisionClass === GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                : decisionClasses;
            return { Success: true, Results: filtered, RowCount: filtered.length, TotalRowCount: filtered.length };
        }
        if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
            if (opts.EmptyProposalSources) {
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
            }
            if (opts.SingleNoteSource) {
                return {
                    Success: true,
                    Results: [{ ID: 'ps-note-1', SourceEntityID: 'e-MJ: AI Agent Notes', SourceRecordID: '77777777-7777-4587-8587-000000000001' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            }
            return {
                Success: true,
                Results: [{ ID: 'ps-1', SourceEntityID: 'e-MJ: Content Item Chunks', SourceRecordID: CONTENT_CHUNK_ID }],
                RowCount: 1,
                TotalRowCount: 1,
            };
        }
        if (params.EntityName === 'MJ: AI Agent Notes') {
            return {
                Success: true,
                Results: [{ ID: '77777777-7777-4587-8587-000000000001', IsCanonical: false, Status: 'Active' }],
                RowCount: 1,
                TotalRowCount: 1,
            };
        }
        if (params.EntityName === 'MJ: Content Item Chunks') {
            return { Success: true, Results: [{ ID: CONTENT_CHUNK_ID, ContentItemID: CONTENT_ITEM_ID }], RowCount: 1, TotalRowCount: 1 };
        }
        if (params.EntityName === 'MJ: Content Items') {
            return { Success: true, Results: [{ ID: CONTENT_ITEM_ID, ContentSourceID: CONTENT_SOURCE_ID }], RowCount: 1, TotalRowCount: 1 };
        }
        if (params.EntityName === 'MJ: Content Sources') {
            return {
                Success: true,
                Results: [
                    {
                        ID: CONTENT_SOURCE_ID,
                        Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: sourceTrustTier } }),
                    },
                ],
                RowCount: 1,
                TotalRowCount: 1,
            };
        }
        if (params.EntityName === 'MJ: Graph Edges' && filter.includes("IN ('Contradicts', 'Supersedes')")) {
            const conflictRows: Array<Record<string, unknown>> = [];
            if (opts.ContradictsApproved) {
                conflictRows.push({
                    EdgeType: 'Contradicts',
                    SourceEntityID: 'e-MJ: Graph Concepts',
                    SourceRecordID: CONCEPT_ID,
                    TargetEntityID: 'e-MJ: Graph Concepts',
                    TargetRecordID: APPROVED_CONCEPT_ID,
                });
            }
            if (opts.SupersedesApproved) {
                conflictRows.push({
                    EdgeType: 'Supersedes',
                    SourceEntityID: 'e-MJ: Graph Concepts',
                    SourceRecordID: CONCEPT_ID,
                    TargetEntityID: 'e-MJ: Graph Concepts',
                    TargetRecordID: APPROVED_CONCEPT_ID,
                });
            }
            return { Success: true, Results: conflictRows, RowCount: conflictRows.length, TotalRowCount: conflictRows.length };
        }
        if (params.EntityName === 'MJ: Users') {
            const rows = [
                { ID: ACTING_USER_ID, Name: ACTING_USER.Name, Email: ACTING_USER.Email, Type: ACTING_USER.Type, IsActive: true },
                { ID: OTHER_USER_ID, Name: OTHER_USER.Name, Email: OTHER_USER.Email, Type: OTHER_USER.Type, IsActive: true },
                { ID: SYS_USER_ID, Name: SYS_USER.Name, Email: SYS_USER.Email, Type: SYS_USER.Type, IsActive: true },
            ].filter((u) => !filter || filter.toLowerCase().includes(u.ID.toLowerCase()));
            return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length };
        }
        if (params.EntityName === 'MJ: User Roles') {
            if (opts.FailUserRolesRead) {
                return { Success: false, ErrorMessage: 'Simulated User Roles DB read failure', Results: [], RowCount: 0, TotalRowCount: 0 };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        }
        if (params.EntityName === 'MJ: Graph Concepts' && (opts.ContradictsApproved || opts.SupersedesApproved || opts.EdgeTouchesApproved) && filter.includes(APPROVED_CONCEPT_ID)) {
            return { Success: true, Results: [{ ID: APPROVED_CONCEPT_ID, Status: 'Approved' }], RowCount: 1, TotalRowCount: 1 };
        }
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
    };

    const provider = {
        CurrentUser: ACTING_USER,
        Entities: [],
        EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
        GetEntityObject: async (name: string) => {
            if (name === PROPOSAL_LEDGER_ENTITY) return proposalRecord;
            if (name === 'MJ: Graph Concepts') return conceptRecord;
            if (name === 'MJ: Graph Edges') return edgeRecord;
            throw new Error(`Unexpected entity ${name}`);
        },
        RunView: runView,
        RunViews: async (list: RunViewParams[]) => Promise.all(list.map((p) => runView(p))),
    } as unknown as IMetadataProvider;

    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYS_USER);
    vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([ACTING_USER, OTHER_USER, SYS_USER]);
    vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(opts.CanUse ?? true);

    return { provider, token: FormatAutoPromotionOperationToken(PROPOSAL_ID, ACTING_USER_ID) };
}

describe('CanonAutoPromotionServerGuard (Findings 587, 588, 590, 593, 634, 635, 637, 640, 646)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 588, 646 & 663: refuses unsaved creates, missing/mismatched frameUserId (including Owner!), mismatched EntityContextUserID, and failed MJ: User Roles read', async () => {
        const { provider, token } = buildGuardFixture();

        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: ACTING_USER_ID,
                targetRecordId: CONCEPT_ID,
                operationToken: token,
            },
            async () => {
                expect(ResolveProposalAutoApprovalScope('MJ: Graph Concepts', CONCEPT_ID, false, SYS_USER)).toEqual({
                    Mode: 'AI Reviewer',
                    OperationToken: token,
                    FrameUserID: ACTING_USER_ID,
                });
                expect(ResolveProposalAutoApprovalScope('MJ: Graph Concepts', CONCEPT_ID, true, SYS_USER)).toEqual({
                    Mode: 'AI Reviewer',
                    OperationToken: token,
                    FrameUserID: ACTING_USER_ID,
                });
            },
        );

        const unsavedErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: false, PreviousStatus: null, NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            token,
            provider,
            ACTING_USER_ID,
        );
        expect(unsavedErr?.Message).toContain('cannot create new concept records');

        // Finding 646: non-Owner frameUserId !== token ActingUserID -> refused
        const mismatchErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            token,
            provider,
            OTHER_USER_ID,
        );
        expect(mismatchErr?.Message).toMatch(/does not match token acting user/i);

        // Finding 663: Owner/system frameUserId !== token ActingUserID -> STILL refused (no Owner skip!)
        const ownerMismatchErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            token,
            provider,
            SYS_USER_ID,
        );
        expect(ownerMismatchErr?.Message).toMatch(/does not match token acting user/i);

        // Finding 663: missing frameUserId -> refused
        const missingFrameErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            token,
            provider,
            undefined,
        );
        expect(missingFrameErr?.Message).toMatch(/must specify userId matching the acting user/i);

        // Finding 663: EntityContextUserID neither frameUserId nor system user -> refused
        const wrongCtxErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: OTHER_USER_ID },
            'AI Reviewer',
            token,
            provider,
            ACTING_USER_ID,
        );
        expect(wrongCtxErr?.Message).toMatch(/entity context user.*does not match/i);

        // Finding 663: failed MJ: User Roles read logs via LogError and fails closed
        vi.restoreAllMocks();
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const failRoles = buildGuardFixture({ FailUserRolesRead: true });
        (failRoles.provider as unknown as { CurrentUser: UserInfo }).CurrentUser = SYS_USER;
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([]);
        const roleFailErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            failRoles.token,
            failRoles.provider,
            ACTING_USER_ID,
        );
        expect(roleFailErr?.Message).toMatch(/could not be resolved/i);
        expect(errSpy).toHaveBeenCalled();
    });

    it('Finding 590 (A36 & A43): refuses Deprecated start status and acting user lacking graph Use permission', async () => {
        const { provider, token } = buildGuardFixture();

        const depErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Deprecated', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            token,
            provider,
            ACTING_USER_ID,
        );
        expect(depErr?.Message).toMatch(/Deprecated/i);

        vi.restoreAllMocks();
        const noUse = buildGuardFixture({ CanUse: false });
        const useErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            noUse.token,
            noUse.provider,
            ACTING_USER_ID,
        );
        expect(useErr?.Message).toMatch(/lacks Use permission/i);
    });

    it('Findings 587, 593, 640 & 660 (Frozen Test #9): refuses BOTH concepts AND edges in default Review mode with exact reason', async () => {
        const conceptFx = buildGuardFixture({
            DecisionClasses: [{ GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Auto' }],
        });
        const conceptErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            conceptFx.token,
            conceptFx.provider,
            ACTING_USER_ID,
        );
        expect(conceptErr?.Message).toMatch(/D30 Review mode: no concept or edge may become Approved or Provisional without a person/i);

        vi.restoreAllMocks();
        const edgeFx = buildGuardFixture({
            TargetKind: 'Edge',
            DecisionClasses: [{ GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Auto' }],
        });
        const edgeErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Edge', ID: EDGE_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            edgeFx.token,
            edgeFx.provider,
            ACTING_USER_ID,
        );
        expect(edgeErr?.Message).toMatch(/D30 Review mode: no concept or edge may become Approved or Provisional without a person/i);
    });

    it('Findings 587, 634, 635, 637, 640 & 660 (Frozen Test #11): refuses all D32 hard-floor DB facts for concepts AND edges', async () => {
        // 1. Policy concept
        let fx = buildGuardFixture({ ConceptType: 'Policy' });
        let err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/D32 hard floor: concept type 'Policy'/i);

        // 2. Process concept
        vi.restoreAllMocks();
        fx = buildGuardFixture({ ConceptType: 'Process' });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/D32 hard floor: concept type 'Process'/i);

        // 3. Contradicts Approved concept
        vi.restoreAllMocks();
        fx = buildGuardFixture({ ContradictsApproved: true });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/contradicting or superseding/i);

        // 4. Finding 635: Supersedes edge to Approved concept (concept target AND edge target)
        vi.restoreAllMocks();
        fx = buildGuardFixture({ SupersedesApproved: true });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/contradicting or superseding/i);

        vi.restoreAllMocks();
        fx = buildGuardFixture({ TargetKind: 'Edge', EdgeType: 'Supersedes', EdgeTouchesApproved: true });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Edge', ID: EDGE_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/contradicting or superseding/i);

        // 5. Finding 634: Real stored Content Source with Untrusted External trust tier (concept & edge)
        vi.restoreAllMocks();
        fx = buildGuardFixture({ SourceTrustTier: 'Untrusted External' });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/Untrusted External/i);

        vi.restoreAllMocks();
        fx = buildGuardFixture({ TargetKind: 'Edge', SourceTrustTier: 'Untrusted External' });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Edge', ID: EDGE_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/Untrusted External/i);

        // 6. Finding 637: Missing Graph:ExternalAudience row fails CLOSED, and Review row fails CLOSED
        vi.restoreAllMocks();
        fx = buildGuardFixture({
            DecisionClasses: [{ GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto' }],
        });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/external-audience/i);

        vi.restoreAllMocks();
        fx = buildGuardFixture({
            TargetKind: 'Edge',
            DecisionClasses: [
                { GraphID: GRAPH_ID, DecisionClass: 'Create Graph Edge', Mode: 'Auto' },
                { GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Review' },
            ],
        });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Edge', ID: EDGE_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err?.Message).toMatch(/external-audience/i);
    });

    it('Findings 587, 593, 640 & 663 (Frozen Test #10): approves legitimate Auto / Auto With Audit / Policy concept & edge when system writer uses acting-user frameUserId', async () => {
        // AI Reviewer + Auto (writer = SYS_USER_ID, frameUserId = ACTING_USER_ID)
        let fx = buildGuardFixture();
        let err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err).toBeNull();

        // Policy + Auto With Audit
        vi.restoreAllMocks();
        fx = buildGuardFixture({
            DecisionClasses: [
                { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto With Audit' },
                { GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Auto' },
            ],
        });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: ACTING_USER_ID },
            'Policy',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err).toBeNull();

        // Edge + Auto
        vi.restoreAllMocks();
        fx = buildGuardFixture({ TargetKind: 'Edge' });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Edge', ID: EDGE_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved', EntityContextUserID: SYS_USER_ID },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err).toBeNull();
    });

    it('Q4 (Slice 5): refuses automatic promotion for unbacked Taxonomy Import proposals on the entity server', async () => {
        const fx = buildGuardFixture({
            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
            EmptyProposalSources: true,
        });
        const err = await VerifyAutoApprovalInEntityServerAsync(
            {
                Kind: 'Concept',
                ID: CONCEPT_ID,
                GraphID: GRAPH_ID,
                GraphIDChanged: false,
                IsSaved: true,
                PreviousStatus: 'Proposed',
                NextStatus: 'Approved',
                EntityContextUserID: SYS_USER_ID,
            },
            'AI Reviewer',
            fx.token,
            fx.provider,
            ACTING_USER_ID,
        );
        expect(err).not.toBeNull();
        expect(err?.Message).toMatch(/Untrusted External|Taxonomy Import/i);

        // L1: Single-note Taxonomy Import (DistinctUserCount = 1, HasDocumentSource = false) is ALSO unbacked and refused!
        vi.restoreAllMocks();
        const noteFx = buildGuardFixture({
            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
            SingleNoteSource: true,
        });
        const noteErr = await VerifyAutoApprovalInEntityServerAsync(
            {
                Kind: 'Concept',
                ID: CONCEPT_ID,
                GraphID: GRAPH_ID,
                GraphIDChanged: false,
                IsSaved: true,
                PreviousStatus: 'Proposed',
                NextStatus: 'Approved',
                EntityContextUserID: SYS_USER_ID,
            },
            'AI Reviewer',
            noteFx.token,
            noteFx.provider,
            ACTING_USER_ID,
        );
        expect(noteErr).not.toBeNull();
        expect(noteErr?.Message).toMatch(/Untrusted External|Taxonomy Import/i);
    });

    it('Pro Finding #2 (1354/1355): refuses automatic promotion to Approved on unbacked Taxonomy Import Concept/Edge unless strict readable backing exists', async () => {
        for (const scenario of [
            { Kind: 'Concept' as const, CsEnabled: false, TargetGraphMatch: true, DocReadable: true },
            { Kind: 'Concept' as const, CsEnabled: true, TargetGraphMatch: false, DocReadable: true },
            { Kind: 'Concept' as const, CsEnabled: true, TargetGraphMatch: true, DocReadable: false },
            { Kind: 'Edge' as const, CsEnabled: false, TargetGraphMatch: true, DocReadable: true },
            { Kind: 'Concept' as const, CsEnabled: true, TargetGraphMatch: true, DocReadable: true },
        ]) {
            vi.restoreAllMocks();
            const isEdge = scenario.Kind === 'Edge';
            const decisionClasses = [
                { GraphID: GRAPH_ID, DecisionClass: isEdge ? 'Create Graph Edge' : 'Create Canon Concept:Term', Mode: 'Auto' as const },
                { GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Auto' as const },
            ];
            const originProposalId = '33333333-3333-4587-8587-000000000099';
            const proposalRecord = {
                ID: PROPOSAL_ID,
                UserID: SYS_USER_ID,
                Status: 'Awaiting Approval',
                ProposalType: isEdge ? 'Create Graph Edge' : 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                SourceTrustCeiling: 'Verified Active',
                DistinctUserCount: 0,
                ProposingModelID: MODEL_A_ID,
                AIReviewerModelID: MODEL_B_ID,
                AIReviewerDecision: 'Approve',
                AppliedGraphConceptID: isEdge ? null : CONCEPT_ID,
                AppliedGraphEdgeID: isEdge ? EDGE_ID : null,
                ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
                InnerLoad: async (key: CompositeKey) => String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase() === PROPOSAL_ID.toLowerCase(),
            };
            const targetConcept = {
                ID: CONCEPT_ID,
                GraphID: GRAPH_ID,
                Status: 'Proposed',
                ConceptType: 'Term',
                ConceptTypeID: 'ct-1',
                AuthorityTierID: null,
                InnerLoad: async () => true,
            };
            const targetEdge = {
                ID: EDGE_ID,
                GraphID: GRAPH_ID,
                Status: 'Proposed',
                EdgeType: 'RelatesTo',
                EdgeTypeID: 'et-1',
                SourceEntityID: 'e-MJ: Graph Concepts',
                SourceRecordID: CONCEPT_ID,
                TargetEntityID: 'e-MJ: Graph Concepts',
                TargetRecordID: APPROVED_CONCEPT_ID,
                InnerLoad: async () => true,
            };
            const OTHER_GRAPH = '11111111-1111-4587-8587-000000000088';
            const provider = {
                CurrentUser: ACTING_USER,
                Entities: [],
                EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
                RunView: async (params: RunViewParams, runAsUser?: UserInfo) => {
                    const filter = String(params.ExtraFilter ?? '');
                    if (params.EntityName === 'MJ: Graph Decision Classes') {
                        const filtered = filter.includes(GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                            ? decisionClasses.filter((d) => d.DecisionClass === GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                            : decisionClasses;
                        return { Success: true, Results: filtered, RowCount: filtered.length, TotalRowCount: filtered.length };
                    }
                    if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                        if (filter.includes("'Taxonomy Import'")) {
                            return {
                                Success: true,
                                Results: [{ ID: originProposalId, ApprovalRequestID: null, UserID: ACTING_USER_ID, Status: 'Applied', SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY }],
                                RowCount: 1,
                                TotalRowCount: 1,
                            };
                        }
                        return { Success: true, Results: [proposalRecord], RowCount: 1, TotalRowCount: 1 };
                    }
                    if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                        if (filter.includes(originProposalId)) {
                            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
                        }
                        return {
                            Success: true,
                            Results: [{ ID: 'ps-follow-up', SourceEntityID: 'e-MJ: Content Items', SourceRecordID: CONTENT_ITEM_ID }],
                            RowCount: 1,
                            TotalRowCount: 1,
                        };
                    }
                    if (params.EntityName === 'MJ: Content Items') {
                        const readable = scenario.DocReadable || runAsUser?.ID === SYS_USER_ID;
                        return {
                            Success: true,
                            Results: readable ? [{ ID: CONTENT_ITEM_ID, ContentSourceID: CONTENT_SOURCE_ID }] : [],
                            RowCount: readable ? 1 : 0,
                            TotalRowCount: readable ? 1 : 0,
                        };
                    }
                    if (params.EntityName === 'MJ: Content Sources') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: CONTENT_SOURCE_ID,
                                    GraphID: scenario.TargetGraphMatch ? GRAPH_ID : OTHER_GRAPH,
                                    Configuration: JSON.stringify({
                                        GraphOverlay: {
                                            Enabled: scenario.CsEnabled,
                                            TargetGraphs: scenario.TargetGraphMatch ? [{ GraphID: GRAPH_ID }] : [{ GraphID: OTHER_GRAPH }],
                                            SourceTrustTier: 'Verified Active',
                                        },
                                    }),
                                },
                            ],
                            RowCount: 1,
                            TotalRowCount: 1,
                        };
                    }
                    if (params.EntityName === 'MJ: Users') {
                        const matchedSys = filter.includes(SYS_USER_ID);
                        const u = matchedSys ? SYS_USER : ACTING_USER;
                        return {
                            Success: true,
                            Results: [{ ID: u.ID, Name: u.Name, Email: u.Email, Type: u.Type, IsActive: true }],
                            RowCount: 1,
                            TotalRowCount: 1,
                        };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
                },
                GetEntityObject: async (name: string) => {
                    if (name === PROPOSAL_LEDGER_ENTITY) return proposalRecord;
                    if (name === 'MJ: Graph Concepts') return targetConcept;
                    if (name === 'MJ: Graph Edges') return targetEdge;
                    if (name === 'MJ: Graph Concept Types') return { ID: 'ct-1', Name: 'Term', InnerLoad: async () => true };
                    if (name === 'MJ: Graph Edge Types') return { ID: 'et-1', Name: 'RelatesTo', InnerLoad: async () => true };
                    if (name === 'MJ: Graphs') return { ID: GRAPH_ID, Status: 'Active', InnerLoad: async () => true };
                    throw new Error(`Unexpected entity ${name}`);
                },
            } as unknown as IMetadataProvider;

            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYS_USER);
            vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
            vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([ACTING_USER]);

            const token = FormatAutoPromotionOperationToken(PROPOSAL_ID, ACTING_USER_ID);
            const err = await VerifyAutoApprovalInEntityServerAsync(
                {
                    Kind: scenario.Kind,
                    ID: isEdge ? EDGE_ID : CONCEPT_ID,
                    GraphID: GRAPH_ID,
                    GraphIDChanged: false,
                    IsSaved: true,
                    PreviousStatus: 'Proposed',
                    NextStatus: 'Approved',
                    EntityContextUserID: SYS_USER_ID,
                },
                'AI Reviewer',
                token,
                provider,
                ACTING_USER_ID,
            );
            const expectedPass = scenario.CsEnabled && scenario.TargetGraphMatch && scenario.DocReadable;
            if (expectedPass) {
                expect(err).toBeNull();
            } else {
                expect(err).not.toBeNull();
                expect(err?.Message).toMatch(/Unbacked Taxonomy Import/i);
            }
        }
    });
});
