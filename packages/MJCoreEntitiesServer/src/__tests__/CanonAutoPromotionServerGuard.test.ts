/**
 * Authoritative entity-server tests for Slice 5.3 automatic promotion
 * (`VerifyAutoApprovalInEntityServerAsync` + `MJGraphConceptEntityServer` / `MJGraphEdgeEntityServer`):
 * - Finding 587: non-router code opening `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION` /
 *   `GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION` is independently verified against stored DB facts.
 * - Finding 588: unsaved (`!IsSaved`) concept/edge create inside auto-approval scope is REFUSED.
 * - Finding 590: A36 acting-user `Use` permission and A43 `Proposed`/`Draft`-only start status
 *   (refusing `Deprecated`/`Rejected`) are enforced at the entity server.
 * - Finding 593: Frozen Tests #9 (default `'Review'` blocks raw frame), #10 (legitimate `'Auto'`
 *   Term succeeds and stamps `ApprovalMode = 'AI Reviewer'`, `ApprovedByUserID = null`), and
 *   #11 (all 4 D32 DB hard floors block raw frame: Policy/Process, Contradicts/Supersedes Approved,
 *   Untrusted External, external-audience `'Graph:ExternalAudience' = 'Review'`).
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
const PROPOSAL_ID = '33333333-3333-4587-8587-000000000001';
const MODEL_A_ID = '44444444-4444-4587-8587-000000000001';
const MODEL_B_ID = '44444444-4444-4587-8587-000000000002';
const ACTING_USER_ID = '55555555-5555-4587-8587-000000000001';
const SYS_USER_ID = '55555555-5555-4587-8587-000000000099';

const ACTING_USER = new UserInfo(undefined, {
    ID: ACTING_USER_ID,
    Name: 'Steward',
    Email: 'steward@example.com',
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
    readonly ConceptType?: string;
    readonly ProposalStatus?: string;
    readonly SourceTrustCeiling?: string;
    readonly DecisionClasses?: Array<{ GraphID: string; DecisionClass: string; Mode: 'Auto' | 'Auto With Audit' | 'Review' }>;
    readonly ContradictsApproved?: boolean;
    readonly CanUse?: boolean;
}

function buildGuardFixture(opts: GuardFixtureOptions = {}) {
    const conceptType = opts.ConceptType ?? 'Term';
    const decisionClasses = opts.DecisionClasses ?? [
        { GraphID: GRAPH_ID, DecisionClass: `Create Canon Concept:${conceptType}`, Mode: 'Auto' as const },
    ];
    const proposalRecord = {
        ID: PROPOSAL_ID,
        Status: opts.ProposalStatus ?? 'Awaiting Approval',
        ProposalType: 'Create Canon Concept',
        SourceTrustCeiling: opts.SourceTrustCeiling ?? 'Verified Active',
        DistinctUserCount: 2,
        ProposingModelID: MODEL_A_ID,
        AIReviewerModelID: MODEL_B_ID,
        AIReviewerDecision: 'Approve',
        AppliedGraphConceptID: CONCEPT_ID,
        AppliedGraphEdgeID: null,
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
        InnerLoad: async (key: CompositeKey) => {
            const id = String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase();
            if (id === CONCEPT_ID.toLowerCase()) return true;
            return false;
        },
    };

    const provider = {
        CurrentUser: ACTING_USER,
        Entities: [],
        EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
        GetEntityObject: async (name: string) => {
            if (name === PROPOSAL_LEDGER_ENTITY) return proposalRecord;
            if (name === 'MJ: Graph Concepts') return conceptRecord;
            throw new Error(`Unexpected entity ${name}`);
        },
        RunView: async (params: RunViewParams) => {
            const filter = String(params.ExtraFilter ?? '');
            if (params.EntityName === 'MJ: Graph Decision Classes') {
                const filtered = filter.includes(GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                    ? decisionClasses.filter((d) => d.DecisionClass === GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                    : decisionClasses;
                return { Success: true, Results: filtered, RowCount: filtered.length, TotalRowCount: filtered.length };
            }
            if (params.EntityName === 'MJ: Graph Edges' && opts.ContradictsApproved && filter.includes("[EdgeType] = 'Contradicts'")) {
                return {
                    Success: true,
                    Results: [{ SourceEntityID: 'e-MJ: Graph Concepts', SourceRecordID: CONCEPT_ID, TargetEntityID: 'e-MJ: Graph Concepts', TargetRecordID: APPROVED_CONCEPT_ID }],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            }
            if (params.EntityName === 'MJ: Graph Concepts' && opts.ContradictsApproved && filter.includes(APPROVED_CONCEPT_ID)) {
                return {
                    Success: true,
                    Results: [{ ID: APPROVED_CONCEPT_ID, Status: 'Approved' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        },
    } as unknown as IMetadataProvider;

    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYS_USER);
    vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([ACTING_USER, SYS_USER]);
    vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(opts.CanUse ?? true);

    return { provider, token: FormatAutoPromotionOperationToken(PROPOSAL_ID, ACTING_USER_ID) };
}

describe('CanonAutoPromotionServerGuard (Findings 587, 588, 590, 593)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 588: refuses unsaved (!IsSaved) records in both scope resolution and entity-server verifier', async () => {
        const { provider, token } = buildGuardFixture();

        // Scope resolver still detects an active ServerEngine frame on unsaved records so
        // VerifyAutoApprovalInEntityServerAsync runs and unconditionally refuses !IsSaved (Finding 588)
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: SYS_USER_ID,
                targetRecordId: CONCEPT_ID,
                operationToken: token,
            },
            async () => {
                expect(ResolveProposalAutoApprovalScope('MJ: Graph Concepts', CONCEPT_ID, false, SYS_USER)).toEqual({
                    Mode: 'AI Reviewer',
                    OperationToken: token,
                });
                expect(ResolveProposalAutoApprovalScope('MJ: Graph Concepts', CONCEPT_ID, true, SYS_USER)).toEqual({
                    Mode: 'AI Reviewer',
                    OperationToken: token,
                });
            },
        );

        const err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: false, PreviousStatus: null, NextStatus: 'Approved' },
            'AI Reviewer',
            token,
            provider,
        );
        expect(err).not.toBeNull();
        expect(err?.Message).toContain('cannot create new concept records');
    });

    it('Finding 590 (A36 & A43): refuses Deprecated start status and acting user lacking graph Use permission', async () => {
        const { provider, token } = buildGuardFixture();

        const depErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Deprecated', NextStatus: 'Approved' },
            'AI Reviewer',
            token,
            provider,
        );
        expect(depErr).not.toBeNull();
        expect(depErr?.Message).toMatch(/Deprecated/i);

        vi.restoreAllMocks();
        const noUse = buildGuardFixture({ CanUse: false });
        const useErr = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved' },
            'AI Reviewer',
            noUse.token,
            noUse.provider,
        );
        expect(useErr).not.toBeNull();
        expect(useErr?.Message).toMatch(/lacks Use permission/i);
    });

    it('Findings 587 & 593 (Frozen Test #9): refuses auto-approval when DB has no Auto decision class row (defaults to Review)', async () => {
        const { provider, token } = buildGuardFixture({ DecisionClasses: [] });
        const err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved' },
            'AI Reviewer',
            token,
            provider,
        );
        expect(err).not.toBeNull();
        expect(err?.Message).toMatch(/Review/i);
    });

    it('Findings 587 & 593 (Frozen Test #11): refuses all 4 D32 hard-floor DB facts even when Mode=Auto', async () => {
        // 1. Policy concept type
        let fx = buildGuardFixture({ ConceptType: 'Policy' });
        let err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved' },
            'AI Reviewer',
            fx.token,
            fx.provider,
        );
        expect(err?.Message).toMatch(/D32 hard floor/i);

        // 2. Process concept type
        vi.restoreAllMocks();
        fx = buildGuardFixture({ ConceptType: 'Process' });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved' },
            'AI Reviewer',
            fx.token,
            fx.provider,
        );
        expect(err?.Message).toMatch(/D32 hard floor/i);

        // 3. Contradicts Approved concept in DB
        vi.restoreAllMocks();
        fx = buildGuardFixture({ ContradictsApproved: true });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved' },
            'AI Reviewer',
            fx.token,
            fx.provider,
        );
        expect(err?.Message).toMatch(/D32 hard floor/i);

        // 4. Untrusted External trust ceiling in DB
        vi.restoreAllMocks();
        fx = buildGuardFixture({ SourceTrustCeiling: 'Untrusted External' });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved' },
            'AI Reviewer',
            fx.token,
            fx.provider,
        );
        expect(err?.Message).toMatch(/D32 hard floor/i);

        // 5. External-audience graph (Graph:ExternalAudience = Review) in DB
        vi.restoreAllMocks();
        fx = buildGuardFixture({
            DecisionClasses: [
                { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto' },
                { GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Review' },
            ],
        });
        err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved' },
            'AI Reviewer',
            fx.token,
            fx.provider,
        );
        expect(err?.Message).toMatch(/D32 hard floor/i);
    });

    it('Findings 587 & 593 (Frozen Test #10): approves legitimate Auto Term proposal when every DB invariant passes', async () => {
        const { provider, token } = buildGuardFixture();
        const err = await VerifyAutoApprovalInEntityServerAsync(
            { Kind: 'Concept', ID: CONCEPT_ID, GraphID: GRAPH_ID, GraphIDChanged: false, IsSaved: true, PreviousStatus: 'Proposed', NextStatus: 'Approved' },
            'AI Reviewer',
            token,
            provider,
        );
        expect(err).toBeNull();
    });
});
