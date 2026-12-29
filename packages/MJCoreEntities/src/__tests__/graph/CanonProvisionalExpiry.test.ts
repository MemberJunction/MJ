import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    MAX_PROVISIONAL_REVIEW_WINDOW_DAYS,
    ProcessExpiredProvisionalNoteProposals,
    ProcessExpiredProvisionalProposals,
    PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND,
    PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY,
    ReadProvisionalReviewWindowDays,
    ValidateProvisionalReviewByDate,
} from '../../graph/CanonProvisionalExpiry';
import {
    CountStoredProvisionalExtensions,
    DEFAULT_MAX_PROVISIONAL_EXTENSIONS,
    PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY,
    ReadProvisionalMaxExtensions,
} from '../../graph/CanonProvisionalExtensions';
import {
    ClassifyReviewBriefBlindSample,
    DidAIReviewerAgreeWithDecision,
    EvaluateHumanAIAgreement,
    IsHumanDecisionOverrulingAI,
    MapProposalStatusToHumanDecision,
    PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
} from '../../graph/CanonProposalOverrule';
import { ComputeDecisionClassAutonomySuggestion } from '../../graph/CanonAutonomySuggestionAdvisor';
import { SettleCanonProposal } from '../../graph/LearningCycleProposalMaterializer';
import { GraphEngine } from '../../graph/GraphEngine';
import * as LedgerModule from '../../graph/CanonProposalLedger';
import * as ScoringResolverModule from '../../graph/CanonProposalScoringInputsResolver';

const TEST_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
const PROPOSER_USER_ID = '22222222-2222-4222-8222-222222222222';
const GRAPH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONCEPT_EXPIRED_ID = 'c1111111-1111-4111-8111-111111111111';
const CONCEPT_FUTURE_ID = 'c2222222-2222-4222-8222-222222222222';
const CONCEPT_ALREADY_OPEN_ID = 'c3333333-3333-4333-8333-333333333333';
const CONCEPT_PAGE2_EXPIRED_ID = 'c4444444-4444-4444-8444-444444444444';
const EDGE_EXPIRED_ID = 'e1111111-1111-4111-8111-111111111111';
const APPROVER_USER_ID = '99999999-9999-4999-8999-999999999999';
const APPROVER_ROLE_ID = '88888888-8888-4888-8888-888888888888';
const ROLE_MEMBER_USER_ID = '77777777-7777-4777-8777-777777777777';

function makeProvider(): IMetadataProvider {
    return {
        EntityByName: (name: string) => ({ ID: `ent:${name}`, Name: name }),
    } as unknown as IMetadataProvider;
}

describe('CanonProposalOverrule canonical D41 semantics (Findings 741 & 753)', () => {
    it('applies one consistent overrule, human-settlement & agreement definition across Approve, Reject, and Needs Revision', () => {
        expect(IsHumanDecisionOverrulingAI('Approve', 'Approved')).toBe(false);
        expect(IsHumanDecisionOverrulingAI('Approve', 'Provisional')).toBe(false);
        expect(IsHumanDecisionOverrulingAI('Approve', 'Rejected')).toBe(true);

        expect(IsHumanDecisionOverrulingAI('Reject', 'Approved')).toBe(true);
        expect(IsHumanDecisionOverrulingAI('Reject', 'Provisional')).toBe(true);
        expect(IsHumanDecisionOverrulingAI('Reject', 'Rejected')).toBe(false);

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

        // Finding 753: auto-promoted settlements NEVER count as human agreements!
        const autoPromoted = EvaluateHumanAIAgreement({
            Status: 'Applied',
            AIReviewerDecision: 'Approve',
            PromotionRoute: 'Approved by Policy',
            ApprovalRequestID: 'req-auto',
            ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
        });
        expect(autoPromoted.IsHumanSettled).toBe(false);
        expect(autoPromoted.AgreedWithAI).toBeNull();

        // Finding 787: without HumanSettledRequestIds or ResponseByUserID, PromotionRoute label alone NEVER proves human settlement
        const unlabeledProof = EvaluateHumanAIAgreement({
            Status: 'Applied',
            AIReviewerDecision: 'Approve',
            PromotionRoute: 'Human',
            ApprovalRequestID: 'req-unverified',
            ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
        });
        expect(unlabeledProof.IsHumanSettled).toBe(false);
        expect(unlabeledProof.AgreedWithAI).toBeNull();

        // Finding 787: system user ResponseByUserID is excluded from human settlement
        const systemUserId = '55555555-5555-4555-8555-555555555555';
        const sysSettled = EvaluateHumanAIAgreement(
            {
                Status: 'Applied',
                AIReviewerDecision: 'Approve',
                PromotionRoute: 'Human',
                ApprovalRequestID: 'req-sys',
                ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
            },
            { ResponseByUserID: systemUserId, SystemUserID: systemUserId },
        );
        expect(sysSettled.IsHumanSettled).toBe(false);

        const humanSettled = EvaluateHumanAIAgreement(
            {
                Status: 'Applied',
                AIReviewerDecision: 'Approve',
                PromotionRoute: 'Human',
                ApprovalRequestID: 'req-human',
                ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
            },
            { HumanSettledRequestIds: new Set(['req-human']) },
        );
        expect(humanSettled.IsHumanSettled).toBe(true);
        expect(humanSettled.IsBlindSample).toBe(true);
        expect(humanSettled.AgreedWithAI).toBe(true);

        // Findings 753 & 762: advisor explicitly reports "Not enough data" on 0 blind decisions and blocks Ratify Provisional Item
        const advice = ComputeDecisionClassAutonomySuggestion([
            { GraphID: GRAPH_ID, DecisionClass: 'Add Synonym', CurrentMode: 'Review', DecisionCount: 0, AgreementCount: 0 },
            { GraphID: GRAPH_ID, DecisionClass: 'Ratify Provisional Item', CurrentMode: 'Review', DecisionCount: 60, AgreementCount: 60 },
        ]);
        expect(advice[0].ShouldSuggest).toBe(false);
        expect(advice[0].Reason).toMatch(/Not enough data/i);
        expect(advice[1].ShouldSuggest).toBe(false);
        expect(advice[1].Reason).toMatch(/hard floor|cannot be suggested/i);
    });
});

describe('CanonProvisionalExpiry (Findings 609, 742, 746, 760–765 & 770)', () => {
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

    it('ReadProvisionalReviewWindowDays reads canon.provisional.reviewWindowDays scoped to Knowledge Hub and clamps values > max (Finding 770)', async () => {
        const mockRunView = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.ExtraFilter?.includes(PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY)) {
                return { Success: true, Results: [{ Name: PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY, Value: '45' }] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: mockRunView } as unknown as RunView);
        expect(await ReadProvisionalReviewWindowDays(TEST_USER, makeProvider())).toBe(45);

        // Finding 770: value above max (365) clamps to 365 rather than falling back to 30!
        const overMaxRunView = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.ExtraFilter?.includes(PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY)) {
                return { Success: true, Results: [{ Name: PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY, Value: '999' }] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: overMaxRunView } as unknown as RunView);
        expect(await ReadProvisionalReviewWindowDays(TEST_USER, makeProvider())).toBe(MAX_PROVISIONAL_REVIEW_WINDOW_DAYS);
    });

    it('Findings 760, 761, 763, 764, 765, 770, 783, 790 & 794: pushes ReviewByDate <= now into SQL, pages role members past 50, checks Provisional status in SQL, uses Ratify Provisional Item + Provisional Expiry + plain-words warning, and clamps MaxRows > 1000', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        let factCall = 0;
        vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockImplementation(async () => {
            factCall++;
            return {
                SourceKind: 'OrganizingPolicy',
                DerivedSourceTrustCeiling: 'Approved Canon',
                DistinctUserCount: 1,
                SourcesVerifiedFromDb: true,
                SourceApproverUserID: factCall === 1 ? APPROVER_USER_ID : null,
                SourceApproverRoleID: factCall === 1 ? null : APPROVER_ROLE_ID,
                TargetConceptStatus: 'Provisional',
                TargetEdgeStatus: null,
            } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>;
        });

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
        const seenDueFilters: string[] = [];
        const seenConceptFilters: string[] = [];
        const seenEdgeFilters: string[] = [];
        const rvMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string; StartRow?: number }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
            if (params.EntityName === 'MJ: User Roles') {
                // Finding 790: first 50 members are inactive; 51st member on page 2 is active!
                if ((params.StartRow ?? 0) === 0) {
                    return {
                        Success: true,
                        Results: Array.from({ length: 50 }, (_, i) => ({
                            UserID: `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`,
                        })),
                    };
                }
                return { Success: true, Results: [{ UserID: ROLE_MEMBER_USER_ID }] };
            }
            if (params.EntityName === 'MJ: Users') {
                if (params.ExtraFilter?.includes(ROLE_MEMBER_USER_ID)) {
                    return { Success: true, Results: [{ ID: ROLE_MEMBER_USER_ID, IsActive: true }] };
                }
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Graph Concepts') {
                seenConceptFilters.push(params.ExtraFilter ?? '');
                const results = [];
                if (params.ExtraFilter?.includes(CONCEPT_FUTURE_ID)) results.push({ ID: CONCEPT_FUTURE_ID });
                if (params.ExtraFilter?.includes(CONCEPT_ALREADY_OPEN_ID)) results.push({ ID: CONCEPT_ALREADY_OPEN_ID });
                if (params.ExtraFilter?.includes(CONCEPT_PAGE2_EXPIRED_ID)) results.push({ ID: CONCEPT_PAGE2_EXPIRED_ID });
                return { Success: true, Results: results };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                seenEdgeFilters.push(params.ExtraFilter ?? '');
                if (params.ExtraFilter?.includes(EDGE_EXPIRED_ID)) return { Success: true, Results: [{ ID: EDGE_EXPIRED_ID }] };
                return { Success: true, Results: [] };
            }
            if (params.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY) {
                if (params.ExtraFilter?.includes('canon:provisional-expiry:')) {
                    return {
                        Success: true,
                        Results: [{ ProblemKey: `canon:provisional-expiry:concept:${CONCEPT_ALREADY_OPEN_ID}` }],
                    };
                }
                if (params.ExtraFilter?.includes('[ReviewByDate] >')) {
                    // CONCEPT_FUTURE_ID was extended with a newer future ReviewByDate -> must be excluded!
                    if (params.ExtraFilter?.includes(CONCEPT_FUTURE_ID)) {
                        return { Success: true, Results: [{ AppliedGraphConceptID: CONCEPT_FUTURE_ID }] };
                    }
                    return { Success: true, Results: [] };
                }
                if (params.ExtraFilter?.includes('[ReviewByDate] <=')) {
                    seenDueFilters.push(params.ExtraFilter ?? '');
                    if ((params.StartRow ?? 0) === 0) {
                        return {
                            Success: true,
                            Results: [
                                { ID: 'p-c-fut-old', Title: 'Extended Concept', Claim: 'C2', ReviewByDate: new Date('2026-11-20T00:00:00Z'), AppliedGraphConceptID: CONCEPT_FUTURE_ID, AppliedGraphEdgeID: null },
                                { ID: 'p-c-open', Title: 'Already Open', Claim: 'C3', ReviewByDate: new Date('2026-12-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_ALREADY_OPEN_ID, AppliedGraphEdgeID: null },
                                { ID: 'p-e-exp', Title: 'Expired Edge', Claim: 'E1', ReviewByDate: new Date('2026-12-02T00:00:00Z'), AppliedGraphConceptID: null, AppliedGraphEdgeID: EDGE_EXPIRED_ID },
                            ],
                        };
                    }
                    return {
                        Success: true,
                        Results: [
                            { ID: 'p-e-exp', Title: 'Expired Edge', Claim: 'E1', ReviewByDate: new Date('2026-12-02T00:00:00Z'), AppliedGraphConceptID: null, AppliedGraphEdgeID: EDGE_EXPIRED_ID },
                            { ID: 'p-c-p2', Title: 'Page2 Expired Concept', Claim: 'C4', ReviewByDate: new Date('2026-12-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_PAGE2_EXPIRED_ID, AppliedGraphEdgeID: null },
                        ],
                    };
                }
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: rvMock } as unknown as RunView);

        const res = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider(), { Now: now, MaxRows: 2 });

        // Findings 783 & 794: non-empty length guards before .every(...) + SQL ReviewByDate <= now & Status = 'Provisional'!
        expect(seenDueFilters.length).toBeGreaterThan(0);
        expect(seenDueFilters.every((f) => f.includes(`[ReviewByDate] <= '${now.toISOString()}'`))).toBe(true);
        expect(seenConceptFilters.length).toBeGreaterThan(0);
        expect(seenConceptFilters.every((f) => f.includes("[Status] = 'Provisional'"))).toBe(true);
        expect(seenEdgeFilters.length).toBeGreaterThan(0);
        expect(seenEdgeFilters.every((f) => f.includes("[Status] = 'Provisional'"))).toBe(true);
        expect(recordedInputs).toHaveLength(2);
        expect(res.SkippedAlreadyOpenCount).toBe(1);
        expect(res.CheckedCount).toBe(4);
        for (const rec of recordedInputs) {
            expect(rec.ProposalType).toBe(RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE);
            expect(rec.SamplerStrategy).toBe(PROVISIONAL_EXPIRY_SAMPLER_STRATEGY);
            expect(rec.ReviewRequest?.RequestText).toMatch(/Rejecting this request will retire the provisional item/i);
            expect(rec.ReviewRequest?.RequestText).toMatch(/requires a written reason/i);
            expect((rec.ProposedPayload as Record<string, unknown>)['proposalKind']).toBe(PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND);
        }
        // First addressed to D61 user approver, second resolved from 51st member on page 2 of D61 role approver (Findings 763 & 790)!
        expect(recordedInputs[0].ReviewRequest?.RequestForUserID).toBe(APPROVER_USER_ID);
        expect(recordedInputs[1].ReviewRequest?.RequestForUserID).toBe(ROLE_MEMBER_USER_ID);

        // Finding 770: caller MaxRows > 1000 clamps to 1000 (not 100!)
        const clampRes = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider(), { Now: now, MaxRows: 5000 });
        expect(clampRes.MaxRowsCap).toBe(1000);
    });

    it('Finding 786 (restored expiry coverage): refuses without Use permission, throws on failed reads, and reports HasMore + CheckedCount + NextStartRow', async () => {
        // 1. Caller lacking Use permission -> REFUSED (A36)
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(false);
        await expect(ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider())).rejects.toThrow(/lacks Use permission/i);

        // 2. Failed DB reads throw across ALL query stages (Finding 865: due proposals, open-problem keys,
        // status re-verify, future extensions, origin proposal sources, and role-member paging!)
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        const failAtStage = async (predicate: (p: { EntityName: string; ExtraFilter?: string }) => boolean, errMsg: string): Promise<void> => {
            vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
                SourceKind: 'OrganizingPolicy',
                DerivedSourceTrustCeiling: 'Approved Canon',
                DistinctUserCount: 1,
                SourcesVerifiedFromDb: true,
                SourceApproverUserID: null,
                SourceApproverRoleID: APPROVER_ROLE_ID,
                TargetConceptStatus: 'Provisional',
                TargetEdgeStatus: null,
            } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }) => {
                    if (p.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
                    if (p.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
                    if (predicate(p)) return { Success: false, ErrorMessage: errMsg };
                    if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && p.ExtraFilter?.includes('[ReviewByDate] <=')) {
                        return {
                            Success: true,
                            Results: [{ ID: 'p-f1', Title: 'Due', Claim: 'C', ReviewByDate: new Date('2026-12-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_EXPIRED_ID, AppliedGraphEdgeID: null }],
                        };
                    }
                    if (p.EntityName === 'MJ: Graph Concepts') return { Success: true, Results: [{ ID: CONCEPT_EXPIRED_ID }] };
                    return { Success: true, Results: [] };
                }),
            } as unknown as RunView);
            await expect(ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider(), { Now: new Date('2026-12-03T12:00:00Z') })).rejects.toThrow(errMsg);
        };
        await failAtStage((p) => p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && Boolean(p.ExtraFilter?.includes('[ReviewByDate] <=')), 'due query failed');
        await failAtStage((p) => p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && Boolean(p.ExtraFilter?.includes('canon:provisional-expiry:')), 'open-problem keys failed');
        await failAtStage((p) => p.EntityName === 'MJ: Graph Concepts', 'status re-verify failed');
        await failAtStage((p) => p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && Boolean(p.ExtraFilter?.includes('[ReviewByDate] >')), 'extension check failed');
        await failAtStage((p) => p.EntityName === LedgerModule.PROPOSAL_SOURCE_ENTITY, 'origin sources failed');
        // Opus R12-L2: Per-item role-member paging failure is isolated into FailedItemErrors so sibling items still process.
        vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
            SourceKind: 'ReferenceDocumentation',
            DerivedSourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 1,
            SourcesVerifiedFromDb: true,
            SourceApproverUserID: null,
            SourceApproverRoleID: APPROVER_ROLE_ID,
            TargetConceptStatus: 'Provisional',
            TargetEdgeStatus: null,
        } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }) => {
                if (p.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
                if (p.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
                if (p.EntityName === 'MJ: User Roles') return { Success: false, ErrorMessage: 'role-member paging failed' };
                if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && p.ExtraFilter?.includes('[ReviewByDate] <=')) {
                    return {
                        Success: true,
                        Results: [{ ID: 'p-f1', Title: 'Due', Claim: 'C', ReviewByDate: new Date('2026-12-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_EXPIRED_ID, AppliedGraphEdgeID: null }],
                    };
                }
                if (p.EntityName === 'MJ: Graph Concepts') return { Success: true, Results: [{ ID: CONCEPT_EXPIRED_ID }] };
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const isolatedRoleRes = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider(), {
            Now: new Date('2026-12-03T12:00:00Z'),
        });
        expect(isolatedRoleRes.RaisedProposalIDs).toEqual([]);
        expect(isolatedRoleRes.FailedItemErrors).toHaveLength(1);
        expect(isolatedRoleRes.FailedItemErrors?.[0]?.Error).toMatch(/role-member paging failed/);

        // 3. Findings 783 & 834: mid-page MaxRows cutoff returns NextStartRow pointing to the FIRST dropped candidate (no skipped items!)
        vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
            SourceKind: 'ReferenceDocumentation',
            DerivedSourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 1,
            SourcesVerifiedFromDb: true,
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            TargetConceptStatus: 'Provisional',
            TargetEdgeStatus: null,
        } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);
        let raiseSeq = 0;
        vi.spyOn(LedgerModule, 'RecordCanonProposal').mockImplementation(async () => {
            raiseSeq++;
            return {
                ProposalID: `rat-paged-${raiseSeq}`,
                ApprovalRequestID: `req-paged-${raiseSeq}`,
                ClaimHash: `h${raiseSeq}`,
                Status: 'Awaiting Approval',
            } as unknown as Awaited<ReturnType<typeof LedgerModule.RecordCanonProposal>>;
        });

        const now = new Date('2026-12-03T12:00:00Z');
        const CONCEPT_EXTRA_ID = 'c5555555-5555-4555-8555-555555555555';
        // Single authoritative 5-row SQL result set sliced by (StartRow, MaxRows) just like a real DB:
        // [0] already ratified (skipped), [1] p-due-1, [2] p-due-2, [3] p-due-3 (mid-page cutoff!), [4] p-due-4.
        const allDueRows = [
            { ID: 'p-skip-ratified', Title: 'Already Ratified', Claim: 'S', ReviewByDate: new Date('2026-11-29T00:00:00Z'), AppliedGraphConceptID: CONCEPT_ALREADY_OPEN_ID, AppliedGraphEdgeID: null },
            { ID: 'p-due-1', Title: 'Due 1', Claim: 'C1', ReviewByDate: new Date('2026-12-01T00:00:00Z'), AppliedGraphConceptID: CONCEPT_EXPIRED_ID, AppliedGraphEdgeID: null },
            { ID: 'p-due-2', Title: 'Due 2', Claim: 'C2', ReviewByDate: new Date('2026-12-02T00:00:00Z'), AppliedGraphConceptID: CONCEPT_PAGE2_EXPIRED_ID, AppliedGraphEdgeID: null },
            { ID: 'p-due-3', Title: 'Due 3', Claim: 'C3', ReviewByDate: new Date('2026-12-02T12:00:00Z'), AppliedGraphConceptID: null, AppliedGraphEdgeID: EDGE_EXPIRED_ID },
            { ID: 'p-due-4', Title: 'Due 4', Claim: 'C4', ReviewByDate: new Date('2026-12-02T18:00:00Z'), AppliedGraphConceptID: CONCEPT_EXTRA_ID, AppliedGraphEdgeID: null },
        ];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string; StartRow?: number; MaxRows?: number }) => {
                if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
                if (params.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
                if (params.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && params.ExtraFilter?.includes('[ReviewByDate] <=')) {
                    const start = params.StartRow ?? 0;
                    const limit = params.MaxRows ?? allDueRows.length;
                    return { Success: true, Results: allDueRows.slice(start, start + limit) };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const out = [];
                    if (params.ExtraFilter?.includes(CONCEPT_EXPIRED_ID)) out.push({ ID: CONCEPT_EXPIRED_ID });
                    if (params.ExtraFilter?.includes(CONCEPT_PAGE2_EXPIRED_ID)) out.push({ ID: CONCEPT_PAGE2_EXPIRED_ID });
                    if (params.ExtraFilter?.includes(CONCEPT_EXTRA_ID)) out.push({ ID: CONCEPT_EXTRA_ID });
                    return { Success: true, Results: out };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return { Success: true, Results: [{ ID: EDGE_EXPIRED_ID }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        // Pass 1 (MaxRows=2): page 0 takes [0..1] (1 valid), page 1 takes [2..3] (hits mid-page cutoff at index 3 = p-due-3!).
        const paged1 = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider(), { Now: now, MaxRows: 2, StartRow: 0 });
        expect(paged1.RaisedProposalIDs).toEqual(['rat-paged-1', 'rat-paged-2']);
        expect(paged1.HasMore).toBe(true);
        // Findings 834 & 932: NextStartRow MUST be 3 (p-due-3, first unconsumed candidate), NOT 4!
        expect(paged1.NextStartRow).toBe(3);

        // Pass 2 starting at NextStartRow=3 raises BOTH remaining items (p-due-3 and p-due-4) with zero skips!
        const paged2 = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, makeProvider(), {
            Now: now,
            MaxRows: 2,
            StartRow: paged1.NextStartRow,
        });
        expect(paged2.RaisedProposalIDs).toEqual(['rat-paged-3', 'rat-paged-4']);
        expect(paged2.HasMore).toBe(false);
    });

    it('Findings 761, 762, 764 & 765: settles Ratify Provisional Item (Approve, Extend with/without reason, Reject, non-Provisional refusal, spoofed Revise Concept, Needs Revision without reason)', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        vi.spyOn(LedgerModule, 'ResolveAuthoritativeProposalTargetGraphIDs').mockResolvedValue({
            GraphIDs: [GRAPH_ID],
            RequiresGlobalApproverIfNoGraph: false,
            ScopeKind: 'graph',
        });
        const factsSpy = vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
            SourceKind: 'ProcessDocumentation',
            DerivedSourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 1,
            SourcesVerifiedFromDb: true,
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            TargetConceptStatus: 'Provisional',
            TargetEdgeStatus: null,
        } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);

        const runSettlementTest = async (opts: {
            proposalType: 'Ratify Provisional Item' | 'Revise Concept';
            targetKind: 'concept' | 'edge';
            initialTargetStatus: string;
            decision: 'Approved' | 'Provisional' | 'Rejected';
            aiDecision?: 'Approve' | 'Reject' | 'Needs Revision' | null;
            extensionReason?: string | null;
            humanOverruleReason?: string | null;
            payloadKind?: string;
        }) => {
            factsSpy.mockResolvedValue({
                SourceKind: 'ReferenceDocumentation',
                DerivedSourceTrustCeiling: 'Verified Active',
                DistinctUserCount: 1,
                SourcesVerifiedFromDb: true,
                SourceApproverUserID: null,
                SourceApproverRoleID: null,
                TargetConceptStatus: opts.targetKind === 'concept' ? opts.initialTargetStatus : null,
                TargetEdgeStatus: opts.targetKind === 'edge' ? opts.initialTargetStatus : null,
            } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);
            const targetObj = {
                ID: opts.targetKind === 'concept' ? CONCEPT_EXPIRED_ID : EDGE_EXPIRED_ID,
                GraphID: GRAPH_ID,
                Status: opts.initialTargetStatus,
                LatestResult: { CompleteMessage: '' },
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            };
            const proposalObj = {
                ID: 'p-settle-1',
                Status: 'Awaiting Approval' as const,
                ProposalType: opts.proposalType,
                SamplerStrategy: opts.proposalType === 'Ratify Provisional Item' ? PROVISIONAL_EXPIRY_SAMPLER_STRATEGY : 'Document Extraction',
                UserID: PROPOSER_USER_ID,
                AppliedGraphConceptID: opts.targetKind === 'concept' ? targetObj.ID : null,
                AppliedGraphEdgeID: opts.targetKind === 'edge' ? targetObj.ID : null,
                ProposedPayload: JSON.stringify({
                    ...(opts.payloadKind ? { proposalKind: opts.payloadKind } : {}),
                    graphId: GRAPH_ID,
                }),
                AIReviewerDecision: opts.aiDecision ?? null,
                ReviewBrief: opts.aiDecision ? JSON.stringify({ IsRecommendationHidden: false }) : null,
                ApprovalRequestID: null,
                ReviewByDate: null,
                HumanOverruleReason: null,
                LatestResult: { CompleteMessage: '' },
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            };

            vi.spyOn(LedgerModule, 'LockAndReadProposalRowInTx').mockResolvedValue({
                ID: proposalObj.ID,
                Status: 'Awaiting Approval',
                ProposalType: opts.proposalType,
                SamplerStrategy: proposalObj.SamplerStrategy,
                UserID: PROPOSER_USER_ID,
                PrimaryScopeEntityID: 'ent:MJ: Graphs',
                PrimaryScopeRecordID: GRAPH_ID,
                ProposedPayload: proposalObj.ProposedPayload,
                SourceTrustCeiling: 'Verified Active',
                DistinctUserCount: 1,
                ProposingModelID: null,
                AIReviewerModelID: null,
                AIReviewerDecision: opts.aiDecision ?? null,
                AIReviewedAt: opts.aiDecision ? new Date() : null,
                AIReviewAttemptCount: 0,
                AIReviewState: null,
                AIReviewLastError: null,
                ReviewBrief: proposalObj.ReviewBrief,
                AppliedGraphConceptID: proposalObj.AppliedGraphConceptID,
                AppliedGraphEdgeID: proposalObj.AppliedGraphEdgeID,
                ApprovalRequestID: null,
            });

            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
                ID: '00000000-0000-4000-8000-000000000001',
                Name: 'System',
                Type: 'Owner',
                UserRoles: [],
            } as unknown as UserInfo);
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
            } as unknown as RunView);

            const provider = {
                SupportsEntityTransactions: true,
                BeginEntityTransaction: vi.fn().mockResolvedValue({
                    Commit: vi.fn().mockResolvedValue(undefined),
                    Rollback: vi.fn().mockResolvedValue(undefined),
                }),
                EntityByName: (name: string) => ({ ID: `ent:${name}`, Name: name }),
                GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                    if (name === LedgerModule.PROPOSAL_LEDGER_ENTITY) return proposalObj;
                    return targetObj;
                }),
            } as unknown as IMetadataProvider;

            const result = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(
                    proposalObj as unknown as Parameters<typeof SettleCanonProposal>[0],
                    opts.decision,
                    TEST_USER,
                    provider,
                    {
                        ExtensionReason: opts.extensionReason ?? undefined,
                        HumanOverruleReason: opts.humanOverruleReason ?? undefined,
                    },
                ),
            );
            return { result, targetObj, proposalObj };
        };

        // 1. Approve Ratify Provisional Item on Provisional concept -> Approved (Finding 765)
        const approvedConcept = await runSettlementTest({
            proposalType: 'Ratify Provisional Item',
            targetKind: 'concept',
            initialTargetStatus: 'Provisional',
            decision: 'Approved',
        });
        expect(approvedConcept.targetObj.Status).toBe('Approved');
        expect(approvedConcept.proposalObj.Status).toBe('Applied');

        // 2. Approve Ratify Provisional Item on Provisional edge -> Approved
        const approvedEdge = await runSettlementTest({
            proposalType: 'Ratify Provisional Item',
            targetKind: 'edge',
            initialTargetStatus: 'Provisional',
            decision: 'Approved',
        });
        expect(approvedEdge.targetObj.Status).toBe('Approved');

        // 3. Extend Ratify Provisional Item WITHOUT extensionReason -> REFUSED (Findings 764 & 785)
        await expect(
            runSettlementTest({
                proposalType: 'Ratify Provisional Item',
                targetKind: 'concept',
                initialTargetStatus: 'Provisional',
                decision: 'Provisional',
                extensionReason: null,
            }),
        ).rejects.toThrow(/requires a non-empty written 'extensionReason'/i);

        // 4. Extend Ratify Provisional Item (concept + edge) WITH extensionReason -> stays Provisional, stores in ReviewBrief.ProvisionalExtensions, NEVER mixes into HumanOverruleReason (Findings 785 & 786)
        const extended = await runSettlementTest({
            proposalType: 'Ratify Provisional Item',
            targetKind: 'concept',
            initialTargetStatus: 'Provisional',
            decision: 'Provisional',
            extensionReason: 'Awaiting Q4 audit committee sign-off',
        });
        expect(extended.targetObj.Status).toBe('Provisional');
        expect(extended.proposalObj.ReviewByDate).toBeInstanceOf(Date);
        expect(extended.proposalObj.HumanOverruleReason).toBeNull();
        expect(extended.proposalObj.ReviewBrief).toContain('Awaiting Q4 audit committee sign-off');

        const extendedEdge = await runSettlementTest({
            proposalType: 'Ratify Provisional Item',
            targetKind: 'edge',
            initialTargetStatus: 'Provisional',
            decision: 'Provisional',
            extensionReason: 'Pending upstream contract confirmation',
        });
        expect(extendedEdge.targetObj.Status).toBe('Provisional');
        expect(extendedEdge.proposalObj.ReviewByDate).toBeInstanceOf(Date);
        expect(extendedEdge.proposalObj.HumanOverruleReason).toBeNull();
        expect(extendedEdge.proposalObj.ReviewBrief).toContain('Pending upstream contract confirmation');

        // 4b. Finding 786: Rejecting Ratify Provisional Item retires Provisional concept -> Deprecated and edge -> Rejected
        const retiredConcept = await runSettlementTest({
            proposalType: 'Ratify Provisional Item',
            targetKind: 'concept',
            initialTargetStatus: 'Provisional',
            decision: 'Rejected',
        });
        expect(retiredConcept.targetObj.Status).toBe('Deprecated');
        expect(retiredConcept.proposalObj.Status).toBe('Rejected');

        const retiredEdge = await runSettlementTest({
            proposalType: 'Ratify Provisional Item',
            targetKind: 'edge',
            initialTargetStatus: 'Provisional',
            decision: 'Rejected',
        });
        expect(retiredEdge.targetObj.Status).toBe('Rejected');
        expect(retiredEdge.proposalObj.Status).toBe('Rejected');

        // 5. Finding 762: Ratify Provisional Item MUST REFUSE when edge is Rejected (NO resurrection!) or concept is Approved
        await expect(
            runSettlementTest({
                proposalType: 'Ratify Provisional Item',
                targetKind: 'edge',
                initialTargetStatus: 'Rejected',
                decision: 'Approved',
            }),
        ).rejects.toThrow(/expected 'Provisional'/i);
        await expect(
            runSettlementTest({
                proposalType: 'Ratify Provisional Item',
                targetKind: 'concept',
                initialTargetStatus: 'Approved',
                decision: 'Approved',
            }),
        ).rejects.toThrow(/expected 'Provisional'/i);

        // 6. Finding 761: client-spoofed Revise Concept with proposalKind='ProvisionalExpiryRatification' on Reject does NOT deprecate Provisional concept!
        const spoofedReject = await runSettlementTest({
            proposalType: 'Revise Concept',
            targetKind: 'concept',
            initialTargetStatus: 'Provisional',
            decision: 'Rejected',
            payloadKind: PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND,
        });
        expect(spoofedReject.targetObj.Status).toBe('Provisional');
        expect(spoofedReject.targetObj.Save).not.toHaveBeenCalled();

        // 7. Finding 765: settling a Needs Revision proposal as Approved WITHOUT a reason is REFUSED by server!
        await expect(
            runSettlementTest({
                proposalType: 'Revise Concept',
                targetKind: 'concept',
                initialTargetStatus: 'Approved',
                decision: 'Approved',
                aiDecision: 'Needs Revision',
                humanOverruleReason: null,
            }),
        ).rejects.toThrow(/humanOverruleReason is required/i);
    });

    it('Finding 841: caps Provisional extensions at canon.provisional.maxExtensions (default 2) counted strictly from stored rows', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
            SourceKind: 'Document',
            DerivedSourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 1,
            SourcesVerifiedFromDb: true,
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            TargetConceptStatus: 'Provisional',
            TargetEdgeStatus: null,
        } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);

        // 1. ReadProvisionalMaxExtensions reads named setting & defaults to 2 on invalid value
        const readMaxMock = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.EntityName === 'MJ: Application Settings') {
                return { Success: true, Results: [{ Name: PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY, Value: '2' }] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: readMaxMock } as unknown as RunView);
        expect(await ReadProvisionalMaxExtensions(TEST_USER, makeProvider())).toBe(DEFAULT_MAX_PROVISIONAL_EXTENSIONS);

        // 2. CountStoredProvisionalExtensions counts ONLY Applied Ratify Provisional Item rows with non-null ReviewByDate and fails closed on DB error
        const countFilters: string[] = [];
        const countMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            countFilters.push(params.ExtraFilter ?? '');
            return { Success: true, Results: [{ ID: 'ext-1' }, { ID: 'ext-2' }] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: countMock } as unknown as RunView);
        const count = await CountStoredProvisionalExtensions(
            { AppliedGraphConceptID: CONCEPT_EXPIRED_ID, ExcludeProposalID: 'prop-current' },
            TEST_USER,
            makeProvider(),
        );
        expect(count).toBe(2);
        expect(countFilters[0]).toContain(`[ProposalType] = '${RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE}'`);
        expect(countFilters[0]).toContain(`[Status] = 'Applied'`);
        expect(countFilters[0]).toContain(`[ReviewByDate] IS NOT NULL`);
        expect(countFilters[0]).toContain(`[AppliedGraphConceptID] = '${CONCEPT_EXPIRED_ID}'`);

        // 3. SettleCanonProposal allows 2nd extension (1 prior row) and REFUSES 3rd extension (2 prior rows), while still allowing Approve!
        const runCapSettlement = async (priorRowCount: number, decision: 'Provisional' | 'Approved') => {
            const conceptObj = {
                ID: CONCEPT_EXPIRED_ID,
                GraphID: GRAPH_ID,
                Status: 'Provisional',
                LatestResult: { CompleteMessage: '' },
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            };
            const proposalObj = {
                ID: 'prop-cap-test',
                ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
                SamplerStrategy: PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
                Status: 'Awaiting Approval',
                UserID: PROPOSER_USER_ID,
                PrimaryScopeEntityID: 'ent:MJ: Graphs',
                PrimaryScopeRecordID: GRAPH_ID,
                ProposedPayload: JSON.stringify({ proposalKind: PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND }),
                AppliedGraphConceptID: CONCEPT_EXPIRED_ID,
                AppliedGraphEdgeID: null,
                AIReviewerDecision: null,
                AIReviewedAt: null,
                ReviewBrief: null,
                ApprovalRequestID: null,
                ReviewByDate: null,
                HumanOverruleReason: null,
                LatestResult: { CompleteMessage: '' },
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            };
            vi.spyOn(LedgerModule, 'LockAndReadProposalRowInTx').mockResolvedValue({
                ID: proposalObj.ID,
                Status: 'Awaiting Approval',
                ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
                SamplerStrategy: PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
                UserID: PROPOSER_USER_ID,
                PrimaryScopeEntityID: 'ent:MJ: Graphs',
                PrimaryScopeRecordID: GRAPH_ID,
                ProposedPayload: proposalObj.ProposedPayload,
                SourceTrustCeiling: 'Verified Active',
                DistinctUserCount: 1,
                ProposingModelID: null,
                AIReviewerModelID: null,
                AIReviewerDecision: null,
                AIReviewedAt: null,
                AIReviewAttemptCount: 0,
                AIReviewState: null,
                AIReviewLastError: null,
                ReviewBrief: null,
                AppliedGraphConceptID: CONCEPT_EXPIRED_ID,
                AppliedGraphEdgeID: null,
                ApprovalRequestID: null,
            });
            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
                ID: '00000000-0000-4000-8000-000000000001',
                Name: 'System',
                Type: 'Owner',
                UserRoles: [],
            } as unknown as UserInfo);
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
                    if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
                    if (params.EntityName === 'MJ: Application Settings') {
                        return { Success: true, Results: [{ Name: PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY, Value: '2' }] };
                    }
                    if (params.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY) {
                        if (String(params.ExtraFilter ?? '').includes("'Taxonomy Import'")) {
                            return { Success: true, Results: [] };
                        }
                        return {
                            Success: true,
                            Results: Array.from({ length: priorRowCount }, (_, i) => ({ ID: `prior-ext-${i + 1}` })),
                        };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as RunView);
            const provider = {
                SupportsEntityTransactions: true,
                BeginEntityTransaction: vi.fn().mockResolvedValue({
                    Commit: vi.fn().mockResolvedValue(undefined),
                    Rollback: vi.fn().mockResolvedValue(undefined),
                }),
                EntityByName: (name: string) => ({ ID: `ent:${name}`, Name: name }),
                GetEntityObject: vi.fn().mockImplementation(async (name: string) =>
                    name === LedgerModule.PROPOSAL_LEDGER_ENTITY ? proposalObj : conceptObj,
                ),
            } as unknown as IMetadataProvider;
            return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(
                    proposalObj as unknown as Parameters<typeof SettleCanonProposal>[0],
                    decision,
                    TEST_USER,
                    provider,
                    { ExtensionReason: decision === 'Provisional' ? 'Pending external audit' : undefined },
                ),
            );
        };

        const secondExt = await runCapSettlement(1, 'Provisional');
        expect(secondExt.Settled).toBe(true);
        await expect(runCapSettlement(2, 'Provisional')).rejects.toThrow(/reaching the maximum of 2 extensions/i);
        const ratifyAtCap = await runCapSettlement(2, 'Approved');
        expect(ratifyAtCap.Settled).toBe(true);
        expect(ratifyAtCap.TargetStatus).toBe('Approved');
    });

    it('Astra R11-M9: passes RejectOpenDuplicate + BeforeCreateProposalInTx into RecordCanonProposal and treats concurrent duplicate race as SkippedAlreadyOpenCount', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
            SourceKind: 'ProcessDocumentation',
            DerivedSourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 1,
            SourcesVerifiedFromDb: true,
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            TargetConceptStatus: 'Provisional',
            TargetEdgeStatus: null,
        } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);

        const now = new Date('2026-12-03T12:00:00Z');
        let liveConceptStatus = 'Approved'; // Concurrently ratified before in-tx check!
        const rvMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
            if (params.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && params.ExtraFilter?.includes('[ReviewByDate] <=')) {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'p-m9-race',
                            Title: 'ICF Cave Aging Rule',
                            Claim: 'Maintain 88% humidity',
                            ReviewByDate: new Date('2026-12-01T00:00:00Z'),
                            AppliedGraphConceptID: CONCEPT_EXPIRED_ID,
                            AppliedGraphEdgeID: null,
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Graph Concepts') {
                return { Success: true, Results: [{ ID: CONCEPT_EXPIRED_ID }] };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: rvMock } as unknown as RunView);

        let capturedRejectDup = false;
        let inTxCheckThrewOnRatified = false;
        const providerM9 = {
            ...makeProvider(),
            GetEntityObject: vi.fn().mockImplementation(async () => ({
                Status: liveConceptStatus,
                InnerLoad: vi.fn().mockResolvedValue(true),
            })),
        } as unknown as IMetadataProvider;

        vi.spyOn(LedgerModule, 'RecordCanonProposal').mockImplementation(async (input) => {
            capturedRejectDup = Boolean(input.RejectOpenDuplicate);
            if (input.BeforeCreateProposalInTx) {
                try {
                    await input.BeforeCreateProposalInTx({
                        EffectiveStatus: 'Awaiting Approval',
                        ClaimHash: 'abc',
                    });
                } catch (err: unknown) {
                    inTxCheckThrewOnRatified = /__PROVISIONAL_TARGET_NO_LONGER_EXPIRED__/.test(
                        err instanceof Error ? err.message : String(err),
                    );
                    throw err;
                }
            }
            throw new Error("Duplicate ClaimHash suppression: open proposal already exists for ClaimHash 'abc'.");
        });

        // 1. Concurrently ratified concept (Status='Approved') is rejected inside BeforeCreateProposalInTx and skipped cleanly
        const resRatified = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, providerM9, { Now: now });
        expect(capturedRejectDup).toBe(true);
        expect(inTxCheckThrewOnRatified).toBe(true);
        expect(resRatified.RaisedProposalIDs).toEqual([]);
        expect(resRatified.SkippedAlreadyOpenCount).toBe(0);

        // 2. Concept still 'Provisional', but competing worker created duplicate open proposal -> SkippedAlreadyOpenCount++
        liveConceptStatus = 'Provisional';
        const resDup = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, providerM9, { Now: now });
        expect(resDup.RaisedProposalIDs).toEqual([]);
        expect(resDup.SkippedAlreadyOpenCount).toBe(1);
    });

    it('Astra R12-M9 + Opus R12-L2 + Opus R12-M9: in-tx ledger ReviewByDate re-query blocks concurrently extended targets, per-item errors stay isolated, and graphless Provisional Supersede Notes sweep + ratify cleanly', async () => {
        const now = new Date('2026-12-10T12:00:00Z');
        const concept1 = 'c1200000-0000-4000-8000-000000000001';
        const concept2 = 'c1200000-0000-4000-8000-000000000002';

        // 1. Astra R12-M9 + Opus R12-L2:
        //    - concept1 has a concurrent applied ledger ReviewByDate extension in the future -> BeforeCreateProposalInTx skips it cleanly (WITHOUT reading targetRow.ReviewByDate).
        //    - concept2 throws an error during RecordCanonProposal -> isolated into FailedItemErrors, while a 3rd sibling succeeds!
        const concept3 = 'c1200000-0000-4000-8000-000000000003';
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
            SourceKind: 'ReferenceDocumentation',
            DerivedSourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 1,
            SourcesVerifiedFromDb: true,
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            TargetConceptStatus: 'Provisional',
            TargetEdgeStatus: null,
        } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);

        let inTxExtChecked = false;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }) => {
                if (p.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
                if (p.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
                if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && p.ExtraFilter?.includes('[ReviewByDate] <=')) {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'p-ext-1', Title: 'Extended Concurrently', Claim: 'C1', ReviewByDate: new Date('2026-12-01T00:00:00Z'), AppliedGraphConceptID: concept1, AppliedGraphEdgeID: null },
                            { ID: 'p-bad-2', Title: 'Transient Bad Item', Claim: 'C2', ReviewByDate: new Date('2026-12-02T00:00:00Z'), AppliedGraphConceptID: concept2, AppliedGraphEdgeID: null },
                            { ID: 'p-ok-3', Title: 'Healthy Expired Item', Claim: 'C3', ReviewByDate: new Date('2026-12-03T00:00:00Z'), AppliedGraphConceptID: concept3, AppliedGraphEdgeID: null },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Graph Concepts') {
                    return { Success: true, Results: [{ ID: concept1 }, { ID: concept2 }, { ID: concept3 }] };
                }
                if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && p.ExtraFilter?.includes('[ReviewByDate] >')) {
                    // Bulk scan returns empty (simulating extension arriving concurrently right before tx!);
                    // Single-target in-tx re-query finds the future extension for concept1!
                    if (p.ExtraFilter.includes(`= '${concept1}'`)) {
                        inTxExtChecked = true;
                        return { Success: true, Results: [{ ID: 'p-future-ext', ReviewByDate: new Date('2026-12-28T00:00:00Z') }] };
                    }
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const provR12 = {
            ...makeProvider(),
            GetEntityObject: vi.fn().mockImplementation(async () => ({
                // Note: MJ: Graph Concepts has NO ReviewByDate property!
                Status: 'Provisional',
                InnerLoad: vi.fn().mockResolvedValue(true),
            })),
        } as unknown as IMetadataProvider;

        vi.spyOn(LedgerModule, 'RecordCanonProposal').mockImplementation(async (input) => {
            if (input.BeforeCreateProposalInTx) {
                await input.BeforeCreateProposalInTx({ EffectiveStatus: 'Awaiting Approval', ClaimHash: 'ch' });
            }
            if (input.AppliedGraphConceptID === concept2) {
                throw new Error('simulated transient SQL deadlock on concept2');
            }
            return {
                ProposalID: `rat-${input.AppliedGraphConceptID}`,
                ApprovalRequestID: `req-${input.AppliedGraphConceptID}`,
                ClaimHash: 'ch',
                Status: 'Awaiting Approval',
            } as unknown as Awaited<ReturnType<typeof LedgerModule.RecordCanonProposal>>;
        });

        const sweepRes = await ProcessExpiredProvisionalProposals(GRAPH_ID, TEST_USER, provR12, { Now: now });
        expect(inTxExtChecked).toBe(true);
        // concept1 skipped cleanly due to future ledger extension; concept2 isolated in FailedItemErrors; concept3 succeeded!
        expect(sweepRes.RaisedProposalIDs).toEqual([`rat-${concept3}`]);
        expect(sweepRes.FailedItemErrors).toHaveLength(1);
        expect(sweepRes.FailedItemErrors?.[0]?.TargetID).toBe(concept2);
        expect(sweepRes.FailedItemErrors?.[0]?.Error).toMatch(/deadlock/);

        // 2. Opus R12-M9: Graphless Provisional Supersede Notes sweep + human ratification archiving originals & clearing ExpiresAt!
        const replacementNoteId = 'c1200000-0000-4000-8000-000000009001';
        const oldNoteId = 'c1200000-0000-4000-8000-000000009002';
        const originSupersedePropId = 'c1200000-0000-4000-8000-000000009010';
        const agentId = 'c1200000-0000-4000-8000-000000009099';

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }) => {
                if (p.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
                if (p.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
                if (p.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY && p.ExtraFilter?.includes('[ReviewByDate] <=')) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: originSupersedePropId,
                                Title: 'Supersede stale cave temp rule',
                                Claim: 'Update Comté cave humidity to 90%',
                                ReviewByDate: new Date('2026-12-01T00:00:00Z'),
                                AppliedGraphConceptID: null,
                                AppliedGraphEdgeID: null,
                                AppliedNoteID: replacementNoteId,
                                TargetAgentID: agentId,
                                CompanyID: null,
                                UserID: TEST_USER.ID,
                            },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: AI Agent Notes') {
                    return { Success: true, Results: [{ ID: replacementNoteId }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        let capturedNoteRatificationInput: Parameters<typeof LedgerModule.RecordCanonProposal>[0] | null = null;
        vi.spyOn(LedgerModule, 'RecordCanonProposal').mockImplementation(async (input) => {
            capturedNoteRatificationInput = input;
            if (input.BeforeCreateProposalInTx) {
                await input.BeforeCreateProposalInTx({ EffectiveStatus: 'Awaiting Approval', ClaimHash: 'ch-note' });
            }
            return {
                ProposalID: 'rat-note-1',
                ApprovalRequestID: 'req-note-1',
                ClaimHash: 'ch-note',
                Status: 'Awaiting Approval',
            } as unknown as Awaited<ReturnType<typeof LedgerModule.RecordCanonProposal>>;
        });

        const noteSweepRes = await ProcessExpiredProvisionalNoteProposals(TEST_USER, provR12, { Now: now });
        expect(noteSweepRes.RaisedProposalIDs).toEqual(['rat-note-1']);
        expect(capturedNoteRatificationInput?.GraphID).toBeNull();
        expect(capturedNoteRatificationInput?.AppliedNoteID).toBe(replacementNoteId);
        expect(capturedNoteRatificationInput?.TargetAgentID).toBe(agentId);

        // Verify Ratify Provisional Item on AppliedNoteID promotes Provisional -> Active, clears ExpiresAt, and archives superseded original!
        const replacementNoteRow = {
            ID: replacementNoteId,
            AgentID: agentId,
            CompanyID: null,
            UserID: TEST_USER.ID,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            SecondaryScopes: null,
            Status: 'Provisional',
            IsCanonical: false,
            ExpiresAt: new Date('2026-12-01T00:00:00Z') as Date | null,
            OriginProposalID: originSupersedePropId,
            Comments: '',
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };
        const oldNoteRow = {
            ID: oldNoteId,
            AgentID: agentId,
            CompanyID: null,
            UserID: TEST_USER.ID,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            SecondaryScopes: null,
            Status: 'Active',
            IsCanonical: false,
            OriginProposalID: null as string | null,
            ProtectionTier: 'Standard',
            Comments: '',
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };
        const originSupersedeProposalRow = {
            ID: originSupersedePropId,
            ProposalType: 'Supersede Notes',
            AppliedNoteID: replacementNoteId,
            ProposedPayload: JSON.stringify({ supersededNoteIds: [oldNoteId] }),
            InnerLoad: vi.fn().mockResolvedValue(true),
        };
        const ratifyProposalRow = {
            ID: 'c1200000-0000-4000-8000-000000009020',
            ProposalType: 'Ratify Provisional Item',
            Status: 'Awaiting Approval',
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            AppliedNoteID: replacementNoteId,
            TargetAgentID: agentId,
            CompanyID: null,
            UserID: TEST_USER.ID,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            ReviewByDate: null as Date | null,
            DecisionReason: null as string | null,
            ProposedPayload: JSON.stringify({
                proposalKind: 'ProvisionalExpiryRatification',
                noteId: replacementNoteId,
                originProposalId: originSupersedePropId,
            }),
            Save: vi.fn().mockResolvedValue(true),
            InnerLoad: vi.fn().mockResolvedValue(true),
        };
        const provRatifyNote = {
            ...makeProvider(),
            PlatformKey: 'postgresql',
            ConfigData: { MJCoreSchemaName: '__mj' },
            SupportsEntityTransactions: true,
            QuoteIdentifier: (n: string) => `"${n}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            ExecuteSQL: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('pg_advisory_xact_lock')) return [];
                const targetId = typeof params?.[0] === 'string' ? params[0] : '';
                if (targetId === replacementNoteId) return [{ ...replacementNoteRow }];
                if (targetId === oldNoteId) return [{ ...oldNoteRow }];
                return [];
            }),
            BeginEntityTransaction: vi.fn().mockResolvedValue({
                Commit: vi.fn().mockResolvedValue(undefined),
                Rollback: vi.fn().mockResolvedValue(undefined),
            }),
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: AI Agent Notes') {
                    const holder: Record<string, unknown> = {
                        LatestResult: { CompleteMessage: '' },
                        InnerLoad: vi.fn().mockImplementation(async (key: { KeyValuePairs: Array<{ Value: string }> }) => {
                            const id = key.KeyValuePairs[0]?.Value;
                            const src = id === replacementNoteId ? replacementNoteRow : id === oldNoteId ? oldNoteRow : null;
                            if (!src) return false;
                            const { InnerLoad: _il, Save: _sv, ...dataFields } = src;
                            Object.assign(holder, dataFields);
                            return true;
                        }),
                        Save: vi.fn().mockImplementation(async () => {
                            const id = holder['ID'];
                            if (id === replacementNoteId) {
                                replacementNoteRow.Status = String(holder['Status']);
                                replacementNoteRow.ExpiresAt = holder['ExpiresAt'] as Date | null;
                            } else if (id === oldNoteId) {
                                oldNoteRow.Status = String(holder['Status']);
                            }
                            return true;
                        }),
                    };
                    return holder;
                }
                if (entityName === LedgerModule.PROPOSAL_LEDGER_ENTITY) {
                    const holder: Record<string, unknown> = {
                        LatestResult: { CompleteMessage: '' },
                        InnerLoad: vi.fn().mockImplementation(async (key: { KeyValuePairs: Array<{ Value: string }> }) => {
                            const id = key.KeyValuePairs[0]?.Value;
                            if (id === originSupersedePropId) {
                                Object.assign(holder, originSupersedeProposalRow);
                                return true;
                            }
                            if (id === ratifyProposalRow.ID) {
                                Object.assign(holder, ratifyProposalRow);
                                return true;
                            }
                            return false;
                        }),
                        Save: vi.fn().mockImplementation(async () => {
                            if (holder['ID'] === ratifyProposalRow.ID) {
                                ratifyProposalRow.Status = String(holder['Status']);
                            }
                            return true;
                        }),
                    };
                    return holder;
                }
                return { InnerLoad: vi.fn().mockResolvedValue(false), Save: vi.fn().mockResolvedValue(true) };
            }),
        } as unknown as IMetadataProvider;

        vi.spyOn(LedgerModule, 'LockAndReadProposalRowInTx').mockResolvedValue({
            ID: ratifyProposalRow.ID,
            Status: 'Awaiting Approval',
            ProposalType: 'Ratify Provisional Item',
            SamplerStrategy: 'ProvisionalExpiry',
            UserID: 'other-proposer-0000-4000-8000-000000000001',
            TargetAgentID: agentId,
            CompanyID: null,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            ProposedPayload: ratifyProposalRow.ProposedPayload,
            SourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 1,
            ProposingModelID: null,
            AIReviewerModelID: null,
            AIReviewerDecision: null,
            AIReviewedAt: null,
            AIReviewAttemptCount: 0,
            AIReviewState: null,
            AIReviewLastError: null,
            ReviewBrief: null,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            AppliedNoteID: replacementNoteId,
            ApprovalRequestID: null,
        } as unknown as Awaited<ReturnType<typeof LedgerModule.LockAndReadProposalRowInTx>>);

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
            ID: '00000000-0000-4000-8000-000000000001',
            Name: 'System',
            Type: 'Owner',
            UserRoles: [],
        } as unknown as UserInfo);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === LedgerModule.PROPOSAL_SOURCE_ENTITY) {
                    return { Success: true, Results: [{ SourceNoteID: oldNoteId }] };
                }
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const adminUser = {
            ...TEST_USER,
            ID: 'c1200000-0000-4000-8000-000000009999',
            Name: 'Marc Moreau',
            Type: 'Owner',
            UserRoles: [{ Role: 'Administrator' }],
        } as unknown as UserInfo;
        const settled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(
                ratifyProposalRow as unknown as Parameters<typeof SettleCanonProposal>[0],
                'Approved',
                adminUser,
                provRatifyNote,
            ),
        );
        expect(settled.ProposalStatus).toBe('Applied');
        expect(replacementNoteRow.Status).toBe('Active');
        expect(replacementNoteRow.ExpiresAt).toBeNull();
        expect(oldNoteRow.Status).toBe('Archived');

        // Rejection of Ratify Provisional Item on AppliedNoteID archives the Provisional replacement note!
        replacementNoteRow.Status = 'Provisional';
        replacementNoteRow.ExpiresAt = new Date('2026-12-01T00:00:00Z');
        ratifyProposalRow.Status = 'Awaiting Approval';
        const rejected = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(
                ratifyProposalRow as unknown as Parameters<typeof SettleCanonProposal>[0],
                'Rejected',
                adminUser,
                provRatifyNote,
            ),
        );
        expect(rejected.ProposalStatus).toBe('Rejected');
        expect(replacementNoteRow.Status).toBe('Archived');

        // Astra R13-H9 & R13-M8 / Opus R13-L6: Ratify Provisional Item MUST lock notes deterministically,
        // acquire shared target resource lock, refuse retiring an already-Archived original (no silent skip!),
        // and refuse retiring an approved canonical note (IsCanonical=true)!
        const lockedIds: string[] = [];
        const lockNoteSpy = vi.spyOn(LedgerModule, 'LockAndReadAgentNoteRowInTx').mockImplementation(async (id) => {
            lockedIds.push(id.toLowerCase());
            if (id.toLowerCase() === oldNoteId.toLowerCase()) {
                return {
                    ID: oldNoteId,
                    Status: oldNoteRow.Status,
                    IsCanonical: oldNoteRow.IsCanonical,
                    AgentID: oldNoteRow.AgentID,
                    CompanyID: oldNoteRow.CompanyID,
                    UserID: oldNoteRow.UserID,
                    PrimaryScopeEntityID: oldNoteRow.PrimaryScopeEntityID,
                    PrimaryScopeRecordID: oldNoteRow.PrimaryScopeRecordID,
                    SecondaryScopes: oldNoteRow.SecondaryScopes,
                    OriginProposalID: oldNoteRow.OriginProposalID,
                } as never;
            }
            return {
                ID: replacementNoteId,
                Status: replacementNoteRow.Status,
                IsCanonical: replacementNoteRow.IsCanonical,
                AgentID: replacementNoteRow.AgentID,
                CompanyID: replacementNoteRow.CompanyID,
                UserID: replacementNoteRow.UserID,
                PrimaryScopeEntityID: replacementNoteRow.PrimaryScopeEntityID,
                PrimaryScopeRecordID: replacementNoteRow.PrimaryScopeRecordID,
                SecondaryScopes: replacementNoteRow.SecondaryScopes,
                OriginProposalID: replacementNoteRow.OriginProposalID,
            } as never;
        });
        const resourceLocks: string[] = [];
        const resLockSpy = vi.spyOn(LedgerModule, 'AcquireCanonResourceLockInTx').mockImplementation(async (key) => {
            resourceLocks.push(key);
        });

        // 1. Already-Archived original MUST be refused instead of silently skipped!
        replacementNoteRow.Status = 'Provisional';
        oldNoteRow.Status = 'Archived';
        oldNoteRow.IsCanonical = false;
        ratifyProposalRow.Status = 'Awaiting Approval';
        await expect(
            ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(
                    ratifyProposalRow as unknown as Parameters<typeof SettleCanonProposal>[0],
                    'Approved',
                    adminUser,
                    provRatifyNote,
                ),
            ),
        ).rejects.toThrow(/no longer eligible for retirement|Archived/i);
        expect(resourceLocks).toContain(LedgerModule.BuildProvisionalTargetLockKey('Note', replacementNoteId));
        expect(lockedIds).toEqual([oldNoteId.toLowerCase(), replacementNoteId.toLowerCase()].sort());
        expect(replacementNoteRow.Status).toBe('Provisional');

        // 2. Approved canonical original (IsCanonical=true) MUST be refused!
        oldNoteRow.Status = 'Active';
        oldNoteRow.IsCanonical = true;
        ratifyProposalRow.Status = 'Awaiting Approval';
        await expect(
            ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(
                    ratifyProposalRow as unknown as Parameters<typeof SettleCanonProposal>[0],
                    'Approved',
                    adminUser,
                    provRatifyNote,
                ),
            ),
        ).rejects.toThrow(/approved canonical note|IsCanonical=true/i);
        expect(replacementNoteRow.Status).toBe('Provisional');

        // 3. Astra R14-H6: Extension -> re-expiry -> ratification sequence MUST still archive the original
        //    Supersede Notes target via the replacement note's authoritative OriginProposalID (even when
        //    ratify payload originProposalId points to an intermediate Ratify Provisional Item extension!),
        //    AND failing to load the authoritative root origin proposal MUST refuse approval fail-closed!
        const extensionProposalId = 'c1400000-0000-4000-8000-000000007701';
        oldNoteRow.Status = 'Active';
        oldNoteRow.IsCanonical = false;
        replacementNoteRow.Status = 'Provisional';
        replacementNoteRow.ExpiresAt = new Date('2026-12-01T00:00:00Z');
        ratifyProposalRow.Status = 'Awaiting Approval';
        // Payload points to an extension Ratify Provisional Item proposal instead of the root Supersede Notes proposal
        ratifyProposalRow.ProposedPayload = JSON.stringify({
            targetType: 'Note',
            targetId: replacementNoteId,
            originProposalId: extensionProposalId,
            originProposalType: 'Ratify Provisional Item',
        });
        const origGetEntity = provRatifyNote.GetEntityObject as unknown as ReturnType<typeof vi.fn>;
        const prevImpl = origGetEntity.getMockImplementation() as (entityName: string, user?: UserInfo) => Promise<unknown>;
        let failRootOriginLoad = false;
        origGetEntity.mockImplementation(async (entityName: string, user?: UserInfo) => {
            if (entityName === 'MJ: AI Agent Learning Cycle Proposals') {
                const holder: Record<string, unknown> = {
                    ID: '',
                    Status: 'Applied',
                    ProposalType: 'Supersede Notes',
                    AppliedNoteID: replacementNoteId,
                    ProposedPayload: JSON.stringify({
                        supersededNoteIds: [oldNoteId],
                        replacementNoteId,
                    }),
                    InnerLoad: vi.fn(async (key: { GetValueByIndex?: (i: number) => string; KeyValuePairs?: Array<{ Value: string }> }) => {
                        const targetId = key.KeyValuePairs?.[0]?.Value ?? key.GetValueByIndex?.(0) ?? '';
                        holder['ID'] = targetId;
                        if (targetId.toLowerCase() === extensionProposalId.toLowerCase()) {
                            holder['ProposalType'] = 'Ratify Provisional Item';
                            holder['AppliedNoteID'] = replacementNoteId;
                            holder['ProposedPayload'] = JSON.stringify({ targetType: 'Note', targetId: replacementNoteId });
                            return true;
                        }
                        if (targetId.toLowerCase() === originSupersedePropId.toLowerCase()) {
                            if (failRootOriginLoad) return false;
                            holder['ProposalType'] = 'Supersede Notes';
                            holder['AppliedNoteID'] = replacementNoteId;
                            holder['ProposedPayload'] = JSON.stringify({
                                supersededNoteIds: [oldNoteId],
                                replacementNoteId,
                            });
                            return true;
                        }
                        if (targetId.toLowerCase() === ratifyProposalRow.ID.toLowerCase()) {
                            Object.assign(holder, ratifyProposalRow);
                            return true;
                        }
                        return false;
                    }),
                    Save: vi.fn(async () => {
                        if (String(holder['ID']).toLowerCase() === ratifyProposalRow.ID.toLowerCase()) {
                            ratifyProposalRow.Status = String(holder['Status']);
                        }
                        return true;
                    }),
                };
                return holder;
            }
            return prevImpl(entityName, user);
        });

        // 3a. Extension originProposalId in payload -> follows locked replacement note's root OriginProposalID and archives original!
        const extRatified = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(
                ratifyProposalRow as unknown as Parameters<typeof SettleCanonProposal>[0],
                'Approved',
                adminUser,
                provRatifyNote,
            ),
        );
        expect(extRatified.ProposalStatus).toBe('Applied');
        expect(replacementNoteRow.Status).toBe('Active');
        expect(oldNoteRow.Status).toBe('Archived');

        // 3b. Failed root origin proposal load -> REFUSES approval fail-closed (never activates replacement while leaving original active)!
        oldNoteRow.Status = 'Active';
        replacementNoteRow.Status = 'Provisional';
        ratifyProposalRow.Status = 'Awaiting Approval';
        failRootOriginLoad = true;
        await expect(
            ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(
                    ratifyProposalRow as unknown as Parameters<typeof SettleCanonProposal>[0],
                    'Approved',
                    adminUser,
                    provRatifyNote,
                ),
            ),
        ).rejects.toThrow(/origin proposal.*could not be loaded|fail-closed/i);
        expect(replacementNoteRow.Status).toBe('Provisional');
        expect(oldNoteRow.Status).toBe('Active');

        lockNoteSpy.mockRestore();
        resLockSpy.mockRestore();
    });

    it('Opus R16-H2: walks multi-hop originProposalId chain on Concept & Edge Untrusted External ratifications after extension, blocking proposer/first-approver/extender, allowing a third steward, and failing closed on unloadable origin', async () => {
        const proposerUser = { ID: 'aa160000-0000-4000-8000-000000000001', Name: 'Claire Dubois', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const stewardA = { ID: 'aa160000-0000-4000-8000-000000000002', Name: 'Marc Moreau', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const stewardB = { ID: 'aa160000-0000-4000-8000-000000000003', Name: 'Henri Laurent', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const stewardC = { ID: 'aa160000-0000-4000-8000-000000000004', Name: 'Sophie Bernard', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;

        const runMultiHopCase = async (targetKind: 'concept' | 'edge') => {
            vi.restoreAllMocks();
            vi.spyOn(GraphEngine.Instance, 'CheckGraphPermission').mockResolvedValue(true);
            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(stewardC);
            vi.spyOn(ScoringResolverModule, 'ResolveAuthoritativeProposalFacts').mockResolvedValue({
                SourceKind: 'GeneralReference',
                HasDocumentSource: true,
                HasVerifiedNonEmployeeSource: true,
                DerivedSourceTrustCeiling: 'Untrusted External',
                DistinctUserCount: 2,
                SourcesVerifiedFromDb: true,
                SourceApproverUserID: null,
                SourceApproverRoleID: null,
                TargetConceptStatus: targetKind === 'concept' ? 'Provisional' : null,
                TargetEdgeStatus: targetKind === 'edge' ? 'Provisional' : null,
            } as unknown as Awaited<ReturnType<typeof ScoringResolverModule.ResolveAuthoritativeProposalFacts>>);

            const targetId = targetKind === 'concept' ? 'cc160000-0000-4000-8000-000000000010' : 'ee160000-0000-4000-8000-000000000010';
            const rootP0Id = 'pp160000-0000-4000-8000-000000000000';
            const extP1Id = 'pp160000-0000-4000-8000-000000000001';
            const ratifyP2Id = 'pp160000-0000-4000-8000-000000000002';
            const req0Id = 'rr160000-0000-4000-8000-000000000000';
            const req1Id = 'rr160000-0000-4000-8000-000000000001';
            const targetObj = {
                ID: targetId,
                GraphID: GRAPH_ID,
                Status: 'Provisional',
                LatestResult: { CompleteMessage: '' },
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            };
            const proposalsById = new Map<string, Record<string, unknown>>([
                [
                    rootP0Id,
                    {
                        ID: rootP0Id,
                        Status: 'Applied',
                        ProposalType: targetKind === 'concept' ? 'Create Canon Concept' : 'Create Canon Edge',
                        UserID: proposerUser.ID,
                        ApprovalRequestID: req0Id,
                        SourceTrustCeiling: 'Untrusted External',
                        ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
                        AppliedGraphConceptID: targetKind === 'concept' ? targetId : null,
                        AppliedGraphEdgeID: targetKind === 'edge' ? targetId : null,
                    },
                ],
                [
                    extP1Id,
                    {
                        ID: extP1Id,
                        Status: 'Applied',
                        ProposalType: 'Ratify Provisional Item',
                        UserID: '00000000-0000-4000-8000-000000000001',
                        ApprovalRequestID: req1Id,
                        SourceTrustCeiling: 'Untrusted External',
                        ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, originProposalId: rootP0Id }),
                        AppliedGraphConceptID: targetKind === 'concept' ? targetId : null,
                        AppliedGraphEdgeID: targetKind === 'edge' ? targetId : null,
                    },
                ],
                [
                    ratifyP2Id,
                    {
                        ID: ratifyP2Id,
                        Status: 'Awaiting Approval',
                        ProposalType: 'Ratify Provisional Item',
                        SamplerStrategy: PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
                        UserID: '00000000-0000-4000-8000-000000000001',
                        ApprovalRequestID: null,
                        SourceTrustCeiling: 'Untrusted External',
                        ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, originProposalId: extP1Id }),
                        AppliedGraphConceptID: targetKind === 'concept' ? targetId : null,
                        AppliedGraphEdgeID: targetKind === 'edge' ? targetId : null,
                        ReviewByDate: null,
                        HumanOverruleReason: null,
                        ReviewBrief: null,
                        LatestResult: { CompleteMessage: '' },
                        InnerLoad: vi.fn().mockResolvedValue(true),
                        Save: vi.fn().mockResolvedValue(true),
                    },
                ],
            ]);

            vi.spyOn(LedgerModule, 'LockAndReadProposalRowInTx').mockImplementation(async () => ({
                ...(proposalsById.get(ratifyP2Id) as Record<string, unknown>),
                PrimaryScopeEntityID: 'ent:MJ: Graphs',
                PrimaryScopeRecordID: GRAPH_ID,
                DistinctUserCount: 2,
                ProposingModelID: null,
                AIReviewerModelID: null,
                AIReviewerDecision: null,
                AIReviewedAt: null,
                AIReviewAttemptCount: 0,
                AIReviewState: null,
                AIReviewLastError: null,
            }) as never);
            vi.spyOn(LedgerModule, 'AcquireCanonResourceLockInTx').mockResolvedValue(undefined);
            const runViewHandler = vi.fn(async (q: { EntityName?: string; ExtraFilter?: string }) => {
                if (q.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'src-r16-h2',
                                ProposalID: ratifyP2Id,
                                SourceEntityID: 'ent:MJ: Content Item Chunks',
                                SourceRecordID: 'chunk-r16-h2',
                            },
                        ],
                    };
                }
                if (q.EntityName === 'MJ: Content Item Chunks') {
                    return {
                        Success: true,
                        Results: [{ ID: 'chunk-r16-h2', ContentItemID: 'ci-r16-h2' }],
                    };
                }
                if (q.EntityName === 'MJ: Content Items') {
                    return {
                        Success: true,
                        Results: [{ ID: 'ci-r16-h2', ContentSourceID: 'cs-r16-h2' }],
                    };
                }
                if (q.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [{ ID: 'cs-r16-h2', Name: 'External ICF Bulletin', TrustLevel: 'Untrusted External' }],
                    };
                }
                if (q.EntityName === 'MJ: Graph Concepts' && targetKind === 'concept') {
                    return { Success: true, Results: [{ ID: targetId, GraphID: GRAPH_ID, Status: 'Provisional' }] };
                }
                if (q.EntityName === 'MJ: Graph Edges' && targetKind === 'edge') {
                    return { Success: true, Results: [{ ID: targetId, GraphID: GRAPH_ID, Status: 'Provisional' }] };
                }
                if (q.EntityName === 'MJ: AI Agent Requests') {
                    if (q.ExtraFilter?.includes(req0Id)) {
                        return { Success: true, Results: [{ ID: req0Id, ResponseByUserID: stewardA.ID }] };
                    }
                    if (q.ExtraFilter?.includes(req1Id)) {
                        return { Success: true, Results: [{ ID: req1Id, ResponseByUserID: stewardB.ID }] };
                    }
                }
                return { Success: true, Results: [] };
            });
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: runViewHandler,
                RunViews: vi.fn(async (qs: Array<{ EntityName?: string; ExtraFilter?: string }>) =>
                    Promise.all(qs.map((q) => runViewHandler(q))),
                ),
            } as unknown as RunView);

            let blockRootLoad = false;
            const prov = {
                SupportsEntityTransactions: true,
                BeginEntityTransaction: vi.fn().mockResolvedValue({
                    Commit: vi.fn().mockResolvedValue(undefined),
                    Rollback: vi.fn().mockResolvedValue(undefined),
                }),
                EntityByName: (name: string) => ({ ID: `ent:${name}`, Name: name }),
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === LedgerModule.PROPOSAL_LEDGER_ENTITY) {
                        const holder: Record<string, unknown> = {
                            LatestResult: { CompleteMessage: '' },
                            InnerLoad: vi.fn(async (ck: { KeyValuePairs?: Array<{ Value?: unknown }> }) => {
                                const id = String(ck?.KeyValuePairs?.[0]?.Value ?? '');
                                if (blockRootLoad && id === rootP0Id) return false;
                                const row = proposalsById.get(id);
                                if (!row) return false;
                                Object.assign(holder, row);
                                return true;
                            }),
                            Save: vi.fn(async () => true),
                        };
                        return holder;
                    }
                    return targetObj;
                }),
            } as unknown as IMetadataProvider;

            const p2 = proposalsById.get(ratifyP2Id) as unknown as Parameters<typeof SettleCanonProposal>[0];
            // (a) Original proposer U1 is blocked even after an extension!
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => SettleCanonProposal(p2, 'Approved', proposerUser, prov)),
            ).rejects.toThrow(/proposed the originating proposal|cannot self-ratify/i);
            // (b) Initial Provisional approver Steward A is blocked even though P2 points directly to P1!
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => SettleCanonProposal(p2, 'Approved', stewardA, prov)),
            ).rejects.toThrow(/second independent human steward/i);
            // (c) Extending Steward B is blocked!
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => SettleCanonProposal(p2, 'Approved', stewardB, prov)),
            ).rejects.toThrow(/cannot self-ratify|second independent human steward/i);
            // (d) Unloadable root origin fails closed even for Steward C!
            blockRootLoad = true;
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => SettleCanonProposal(p2, 'Approved', stewardC, prov)),
            ).rejects.toThrow(/could not be loaded/i);
            blockRootLoad = false;
            // (e) Independent Steward C ratifies cleanly to Approved!
            const ok = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => SettleCanonProposal(p2, 'Approved', stewardC, prov));
            expect(ok.ProposalStatus).toBe('Applied');
            expect(targetObj.Status).toBe('Approved');
        };

        await runMultiHopCase('concept');
        await runMultiHopCase('edge');
    });
});
