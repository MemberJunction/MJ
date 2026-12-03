import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import { PROPOSAL_LEDGER_ENTITY } from '@memberjunction/core-entities';
import {
    CanonProposalBlindSamplePostRunViewHook,
    CanonProposalBlindSamplePreRunViewHook,
    IsProposalBlindSampled,
    RedactBlindSampledProposalRow,
    ShouldWithholdBlindSampledProposal,
} from '../custom/CanonProposalBlindSampleRedactor';

const OWNER_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Owner Alice', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
const STEWARD_USER = { ID: '22222222-2222-4222-8222-222222222222', Name: 'Steward Bob', Type: 'User', UserRoles: [] } as unknown as UserInfo;
const SYSTEM_USER = { ID: '33333333-3333-4333-8333-333333333333', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;

const BLIND_BRIEF = JSON.stringify({
    WhatIsProposed: { ProposalID: 'p-1', ProposalType: 'Create Canon Concept', Title: 'Test', Claim: 'Claim', TargetSummary: 'Target' },
    IsRecommendationHidden: true,
    Recommendation: { Decision: 'Approve', Rationale: 'Secret AI rationale', Confidence: 0.9, ReviewerModelID: 'm-rev', CalibratedConfidence: 0.88 },
    DisplayedRecommendation: null,
});

const VISIBLE_BRIEF = JSON.stringify({
    WhatIsProposed: { ProposalID: 'p-2', ProposalType: 'Create Canon Concept', Title: 'Test 2', Claim: 'Claim', TargetSummary: 'Target' },
    IsRecommendationHidden: false,
    Recommendation: { Decision: 'Approve', Rationale: 'Visible AI rationale', Confidence: 0.9, ReviewerModelID: 'm-rev', CalibratedConfidence: 0.88 },
    DisplayedRecommendation: { Decision: 'Approve', Rationale: 'Visible AI rationale', Confidence: 0.9, ReviewerModelID: 'm-rev', CalibratedConfidence: 0.88 },
});

const mockProvider = {
    ProviderType: 'Database',
    EntityByName: (name: string) => (name === PROPOSAL_LEDGER_ENTITY ? { ID: 'ent-prop', Name: PROPOSAL_LEDGER_ENTITY } : undefined),
    Entities: [{ ID: 'ent-prop', Name: PROPOSAL_LEDGER_ENTITY }],
} as unknown as IMetadataProvider;

describe('CanonProposalBlindSampleRedactor (Finding 595)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === SYSTEM_USER.ID),
        );
    });

    it('withholds AI recommendation fields on unsettled blind-sampled proposals for ALL human users including Owners, but not SystemUser', () => {
        expect(IsProposalBlindSampled(BLIND_BRIEF)).toBe(true);
        expect(IsProposalBlindSampled(VISIBLE_BRIEF)).toBe(false);

        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', BLIND_BRIEF, OWNER_USER)).toBe(true);
        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', BLIND_BRIEF, STEWARD_USER)).toBe(true);
        expect(ShouldWithholdBlindSampledProposal('Draft', BLIND_BRIEF, OWNER_USER)).toBe(true);
        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', BLIND_BRIEF, SYSTEM_USER)).toBe(false);

        // Once settled (Applied/Rejected), fields become readable for audit & blind-sample agreement measurement!
        expect(ShouldWithholdBlindSampledProposal('Applied', BLIND_BRIEF, OWNER_USER)).toBe(false);
        expect(ShouldWithholdBlindSampledProposal('Rejected', BLIND_BRIEF, STEWARD_USER)).toBe(false);

        // Non-blind proposals are never withheld
        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', VISIBLE_BRIEF, STEWARD_USER)).toBe(false);
    });

    it('redacts full and narrow-Fields RunView results server-side until settled', async () => {
        const narrowParams: RunViewParams = {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'AIReviewerDecision', 'AIReviewerRationale'],
            ResultType: 'simple',
        };
        const preParams = await CanonProposalBlindSamplePreRunViewHook(narrowParams, OWNER_USER, mockProvider);
        expect(preParams.Fields).toContain('Status');
        expect(preParams.Fields).toContain('ReviewBrief');

        const rawResult: RunViewResult<Record<string, unknown>> = {
            Success: true,
            Results: [
                {
                    ID: 'p-blind-open',
                    Status: 'Awaiting Approval',
                    AIReviewerDecision: 'Approve',
                    AIReviewerRationale: 'Secret AI rationale',
                    ReviewBrief: BLIND_BRIEF,
                },
                {
                    ID: 'p-blind-settled',
                    Status: 'Applied',
                    AIReviewerDecision: 'Approve',
                    AIReviewerRationale: 'Now visible after settlement',
                    ReviewBrief: BLIND_BRIEF,
                },
            ],
            UserViewObject: null,
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
        };

        const postResult = (await CanonProposalBlindSamplePostRunViewHook(
            preParams,
            rawResult,
            OWNER_USER,
            mockProvider,
        )) as RunViewResult<Record<string, unknown>>;

        expect(postResult.Results).toHaveLength(2);
        // Unsettled blind row: redacted AND synthetic Status/ReviewBrief stripped back to requested Fields
        expect(postResult.Results[0]).toEqual({
            ID: 'p-blind-open',
            AIReviewerDecision: null,
            AIReviewerRationale: null,
        });
        // Settled blind row: unredacted AND synthetic Status/ReviewBrief stripped
        expect(postResult.Results[1]).toEqual({
            ID: 'p-blind-settled',
            AIReviewerDecision: 'Approve',
            AIReviewerRationale: 'Now visible after settlement',
        });

        // Full row redaction strips ReviewBrief.Recommendation too
        const fullRedacted = RedactBlindSampledProposalRow({
            ID: 'p-blind-open',
            AIReviewerDecision: 'Approve',
            AIReviewerRationale: 'Secret',
            AIReviewerConfidence: 0.9,
            AIReviewerModelID: 'm-rev',
            ReviewBrief: BLIND_BRIEF,
        }) as Record<string, unknown>;
        expect(fullRedacted['AIReviewerDecision']).toBeNull();
        expect(fullRedacted['AIReviewerRationale']).toBeNull();
        expect(fullRedacted['AIReviewerConfidence']).toBeNull();
        expect(fullRedacted['AIReviewerModelID']).toBeNull();
        const briefObj = JSON.parse(String(fullRedacted['ReviewBrief'])) as Record<string, unknown>;
        expect(briefObj['IsRecommendationHidden']).toBe(true);
        expect(briefObj['Recommendation']).toBeNull();
        expect(briefObj['DisplayedRecommendation']).toBeNull();
    });
});
