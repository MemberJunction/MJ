import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    MAX_PROVISIONAL_REVIEW_WINDOW_DAYS,
    ProcessExpiredProvisionalProposals,
    PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND,
    PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY,
    ReadProvisionalReviewWindowDays,
    ValidateProvisionalReviewByDate,
} from '../../graph/CanonProvisionalExpiry';
import {
    ClassifyReviewBriefBlindSample,
    DidAIReviewerAgreeWithDecision,
    IsHumanDecisionOverrulingAI,
    MapProposalStatusToHumanDecision,
} from '../../graph/CanonProposalOverrule';
import { GraphEngine } from '../../graph/GraphEngine';
import * as LedgerModule from '../../graph/CanonProposalLedger';
import * as ScoringResolverModule from '../../graph/CanonProposalScoringInputsResolver';

const TEST_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward', UserRoles: [] } as unknown as UserInfo;
const GRAPH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONCEPT_EXPIRED_ID = 'c1111111-1111-4111-8111-111111111111';
const CONCEPT_FUTURE_ID = 'c2222222-2222-4222-8222-222222222222';
const CONCEPT_ALREADY_OPEN_ID = 'c3333333-3333-4333-8333-333333333333';
const EDGE_EXPIRED_ID = 'e1111111-1111-4111-8111-111111111111';
const APPROVER_USER_ID = '99999999-9999-4999-8999-999999999999';

function makeProvider(): IMetadataProvider {
    return {
        EntityByName: (name: string) => ({ ID: `ent:${name}`, Name: name }),
    } as unknown as IMetadataProvider;
}

describe('CanonProposalOverrule canonical D41 semantics (Finding 741)', () => {
    it('applies one consistent overrule & agreement definition across Approve, Reject, and Needs Revision', () => {
        expect(IsHumanDecisionOverrulingAI('Approve', 'Approved')).toBe(false);
        expect(IsHumanDecisionOverrulingAI('Approve', 'Provisional')).toBe(false);
        expect(IsHumanDecisionOverrulingAI('Approve', 'Rejected')).toBe(true);

        expect(IsHumanDecisionOverrulingAI('Reject', 'Approved')).toBe(true);
        expect(IsHumanDecisionOverrulingAI('Reject', 'Provisional')).toBe(true);
        expect(IsHumanDecisionOverrulingAI('Reject', 'Rejected')).toBe(false);

        // Approving a Needs Revision recommendation IS an overrule; rejecting agrees with Needs Revision.
        expect(IsHumanDecisionOverrulingAI('Needs Revision', 'Approved')).toBe(true);
        expect(IsHumanDecisionOverrulingAI('Needs Revision', 'Provisional')).toBe(true);
        expect(IsHumanDecisionOverrulingAI('Needs Revision', 'Rejected')).toBe(false);

        expect(IsHumanDecisionOverrulingAI(null, 'Rejected')).toBe(false);
        expect(DidAIReviewerAgreeWithDecision(null, 'Approved')).toBe(false);
        expect(DidAIReviewerAgreeWithDecision('Needs Revision', 'Rejected')).toBe(true);
        expect(DidAIReviewerAgreeWithDecision('Needs Revision', 'Approved')).toBe(false);

        expect(MapProposalStatusToHumanDecision('Applied')).toBe('Approved');
        expect(MapProposalStatusToHumanDecision('Approved')).toBe('Approved');
        expect(MapProposalStatusToHumanDecision('Rejected')).toBe('Rejected');
        expect(MapProposalStatusToHumanDecision('Awaiting Approval')).toBeNull();

        expect(ClassifyReviewBriefBlindSample(null)).toBe('none');
        expect(ClassifyReviewBriefBlindSample('')).toBe('none');
        expect(ClassifyReviewBriefBlindSample('{invalid-json')).toBe('invalid');
        expect(ClassifyReviewBriefBlindSample(JSON.stringify({ IsRecommendationHidden: true }))).toBe('blind');
        expect(ClassifyReviewBriefBlindSample(JSON.stringify({ IsRecommendationHidden: false }))).toBe('visible');
    });
});

describe('CanonProvisionalExpiry (Findings 609, 742 & 746)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('ValidateProvisionalReviewByDate accepts future dates within 1..365 days and refuses malformed, past, or >max dates', () => {
        const now = new Date('2026-12-03T00:00:00Z');
        const ok = ValidateProvisionalReviewByDate('2027-01-02T00:00:00Z', now);
        expect(ok.toISOString()).toBe('2027-01-02T00:00:00.000Z');

        expect(() => ValidateProvisionalReviewByDate('not-a-date', now)).toThrow(/Invalid reviewByDate/i);
        expect(() => ValidateProvisionalReviewByDate('2026-12-02T23:59:59Z', now)).toThrow(/strictly in the future/i);
        expect(() => ValidateProvisionalReviewByDate('2026-12-03T00:00:00Z', now)).toThrow(/strictly in the future/i);
        expect(() => ValidateProvisionalReviewByDate('2028-01-15T00:00:00Z', now)).toThrow(
            new RegExp(`${MAX_PROVISIONAL_REVIEW_WINDOW_DAYS} days`),
        );
    });

    it('ReadProvisionalReviewWindowDays reads canon.provisional.reviewWindowDays scoped to Knowledge Hub and defaults on out-of-range', async () => {
        const mockRunView = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.ExtraFilter?.includes(PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY)) {
                return { Success: true, Results: [{ Name: PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY, Value: '45' }] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: mockRunView } as unknown as RunView);
        expect(await ReadProvisionalReviewWindowDays(TEST_USER, makeProvider())).toBe(45);

        const outOfRangeRunView = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.ExtraFilter?.includes(PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY)) {
                return { Success: true, Results: [{ Name: PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY, Value: '999' }] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: outOfRangeRunView } as unknown as RunView);
        expect(await ReadProvisionalReviewWindowDays(TEST_USER, makeProvider())).toBe(30);
    });

    it('ProcessExpiredProvisionalProposals handles date boundary, concept+edge targets, idempotency, D61 approver, Workflow Telemetry strategy, and cap/HasMore', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
            SourceKind: 'OrganizingPolicy',
            DerivedSourceTrustCeiling: 'Approved Canon',
            DistinctUserCount: 1,
            SourcesVerifiedFromDb: true,
            SourceApproverUserID: APPROVER_USER_ID,
            SourceApproverRoleID: null,
            TargetConceptStatus: 'Provisional',
            TargetEdgeStatus: null,
        } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);

        const recordedInputs: LedgerModule.RecordCanonProposalInput[] = [];
        vi.spyOn(LedgerModule, 'RecordCanonProposal').mockImplementation(async (input) => {
            recordedInputs.push(input);
            return {
                ProposalID: `rat-${recordedInputs.length}`,
                ApprovalRequestID: `req-${recordedInputs.length}`,
                ClaimHash: `hash-${recordedInputs.length}`,
                Status: 'Awaiting Approval',
            } as unknown as Awaited<ReturnType<typeof LedgerModule.RecordCanonProposal>>;
        });

        const now = new Date('2026-12-03T12:00:00Z');
        const rvMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
            if (params.EntityName === 'MJ: Graph Concepts') {
                // Return MaxRows + 1 = 4 concepts (when MaxRows = 3) so HasMore === true!
                return {
                    Success: true,
                    Results: [
                        { ID: CONCEPT_EXPIRED_ID },
                        { ID: CONCEPT_FUTURE_ID },
                        { ID: CONCEPT_ALREADY_OPEN_ID },
                        { ID: 'c4444444-4444-4444-8444-444444444444' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                return { Success: true, Results: [{ ID: EDGE_EXPIRED_ID }] };
            }
            if (params.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY) {
                if (params.ExtraFilter?.includes('canon:provisional-expiry:')) {
                    return {
                        Success: true,
                        Results: [{ ProblemKey: `canon:provisional-expiry:concept:${CONCEPT_ALREADY_OPEN_ID}` }],
                    };
                }
                if (params.ExtraFilter?.includes('[AppliedGraphConceptID]')) {
                    return {
                        Success: true,
                        Results: [
                            // Exact boundary == now -> expired!
                            { ID: 'p-c-exp', Title: 'Expired Concept', Claim: 'C1', ReviewByDate: new Date('2026-12-03T12:00:00Z'), AppliedGraphConceptID: CONCEPT_EXPIRED_ID, AppliedGraphEdgeID: null },
                            // Future -> NOT expired (even if an older proposal had past date, newer extension wins!)
                            { ID: 'p-c-fut-old', Title: 'Extended Concept', Claim: 'C2', ReviewByDate: new Date('2026-11-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_FUTURE_ID, AppliedGraphEdgeID: null },
                            { ID: 'p-c-fut-new', Title: 'Extended Concept', Claim: 'C2', ReviewByDate: new Date('2026-12-10T00:00:00Z'), AppliedGraphConceptID: CONCEPT_FUTURE_ID, AppliedGraphEdgeID: null },
                            // Expired but already open -> skipped for idempotency
                            { ID: 'p-c-open', Title: 'Already Open', Claim: 'C3', ReviewByDate: new Date('2026-12-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_ALREADY_OPEN_ID, AppliedGraphEdgeID: null },
                        ],
                    };
                }
                if (params.ExtraFilter?.includes('[AppliedGraphEdgeID]')) {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'p-e-exp', Title: 'Expired Edge', Claim: 'E1', ReviewByDate: new Date('2026-12-02T00:00:00Z'), AppliedGraphConceptID: null, AppliedGraphEdgeID: EDGE_EXPIRED_ID },
                        ],
                    };
                }
            }
            if (params.EntityName === LedgerModule.PROPOSAL_SOURCE_ENTITY) {
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: rvMock } as unknown as RunView);

        const res = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider(), { Now: now, MaxRows: 3 });

        expect(res.HasMore).toBe(true);
        expect(res.MaxRowsCap).toBe(3);
        expect(res.CheckedCount).toBe(4); // 3 concepts + 1 edge
        expect(res.ExpiredCount).toBe(3); // CONCEPT_EXPIRED_ID, CONCEPT_ALREADY_OPEN_ID, EDGE_EXPIRED_ID
        expect(res.SkippedAlreadyOpenCount).toBe(1);
        expect(res.RaisedProposalIDs).toEqual(['rat-1', 'rat-2']);
        expect(recordedInputs).toHaveLength(2);
        // Never reuses 'Usage Retrospective'; uses 'Workflow Telemetry' and addresses D61 approver!
        for (const rec of recordedInputs) {
            expect(rec.SamplerStrategy).toBe('Workflow Telemetry');
            expect(rec.SamplerStrategy).not.toBe('Usage Retrospective');
            expect(rec.ReviewRequest?.RequestForUserID).toBe(APPROVER_USER_ID);
            expect((rec.ProposedPayload as Record<string, unknown>)['proposalKind']).toBe(PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND);
        }
        expect(recordedInputs.some((r) => r.AppliedGraphConceptID === CONCEPT_EXPIRED_ID)).toBe(true);
        expect(recordedInputs.some((r) => r.AppliedGraphEdgeID === EDGE_EXPIRED_ID)).toBe(true);
    });

    it('ProcessExpiredProvisionalProposals throws on Use denial and on ANY failed DB lookup (never returns silent empty)', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(false);
        await expect(ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider())).rejects.toThrow(/lacks Use permission/i);

        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);

        // 1. Failed concepts query throws
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: Graph Concepts') return { Success: false, ErrorMessage: 'db down concepts' };
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        await expect(ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider())).rejects.toThrow(/db down concepts/);

        // 2. Failed open-problem-keys query throws
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }) => {
                if (p.EntityName === 'MJ: Graph Concepts') return { Success: true, Results: [{ ID: CONCEPT_EXPIRED_ID }] };
                if (p.EntityName === 'MJ: Graph Edges') return { Success: true, Results: [] };
                if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && p.ExtraFilter?.includes('canon:provisional-expiry:')) {
                    return { Success: false, ErrorMessage: 'open keys failed' };
                }
                if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY) {
                    return {
                        Success: true,
                        Results: [{ ID: 'p-1', Title: 'T', Claim: 'C', ReviewByDate: new Date('2020-01-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_EXPIRED_ID, AppliedGraphEdgeID: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        await expect(ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider())).rejects.toThrow(/open keys failed/);

        // 3. Failed origin-sources query throws
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }) => {
                if (p.EntityName === 'MJ: Graph Concepts') return { Success: true, Results: [{ ID: CONCEPT_EXPIRED_ID }] };
                if (p.EntityName === 'MJ: Graph Edges') return { Success: true, Results: [] };
                if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && p.ExtraFilter?.includes('canon:provisional-expiry:')) {
                    return { Success: true, Results: [] };
                }
                if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY) {
                    return {
                        Success: true,
                        Results: [{ ID: 'p-1', Title: 'T', Claim: 'C', ReviewByDate: new Date('2020-01-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_EXPIRED_ID, AppliedGraphEdgeID: null }],
                    };
                }
                if (p.EntityName === LedgerModule.PROPOSAL_SOURCE_ENTITY) {
                    return { Success: false, ErrorMessage: 'sources read error' };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        await expect(ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider())).rejects.toThrow(/sources read error/);
    });
});
