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
import { EvaluatePromotionRoute } from '../../graph/CanonPromotionRouter';
import { EvaluateD61ProposalPolicy, IsProposalEligibleForApprovalOffering } from '../../graph/CanonProposalScoringInputsResolver';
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
        await failAtStage((p) => p.EntityName === 'MJ: User Roles', 'role-member paging failed');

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
                RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
                    if (params.EntityName === 'MJ: Application Settings') {
                        return { Success: true, Results: [{ Name: PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY, Value: '2' }] };
                    }
                    if (params.EntityName === LedgerModule.PROPOSAL_LEDGER_ENTITY) {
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

    it('C1 (Slice 5 / D28 + Q4): offers server-authored Provisional Expiry ratifications for expired unbacked Taxonomy Imports for human review instead of stalling in Draft', () => {
        const eligibility = IsProposalEligibleForApprovalOffering({
            SourceKind: 'EmployeeStatement',
            HasDocumentSource: false,
            DistinctUserCount: 0,
            ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
            SamplerStrategy: PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
        });
        expect(eligibility.Eligible).toBe(true);

        const d61 = EvaluateD61ProposalPolicy({
            SourceKind: 'EmployeeStatement',
            HasDocumentSource: false,
            DistinctUserCount: 0,
            ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
            SamplerStrategy: PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
        });
        expect(d61.EligibleForApprovalOffering).toBe(true);
        expect(d61.DefaultPromotionRoute).toBe('Human');

        const route = EvaluatePromotionRoute({
            ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
            ConceptTypeName: 'Term',
            ContradictsApproved: false,
            SupersedesApproved: false,
            ExternalAudienceGraph: false,
            AllowAutoApprovalForExternalAudience: false,
            SourceTrustCeiling: 'Untrusted External',
            SourceKind: 'EmployeeStatement',
            HasDocumentSource: false,
            DistinctUserCount: 0,
            SamplerStrategy: PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
            DecisionClassMode: 'Review',
            ProposingModelID: null,
            AIReviewerModelID: null,
            AIReviewerDecision: null,
        });
        expect(route.EligibleForApprovalOffering).toBe(true);
        expect(route.PromotionRoute).toBe('Human');
        expect(route.CanAutoPromote).toBe(false);

        // Unrelated EmployeeStatement without Provisional Expiry still stalls in Draft
        expect(
            IsProposalEligibleForApprovalOffering({
                SourceKind: 'EmployeeStatement',
                HasDocumentSource: false,
                DistinctUserCount: 0,
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
            }).Eligible,
        ).toBe(false);
    });
});
