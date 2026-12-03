import { describe, expect, it } from 'vitest';
import {
    BuildCanonReviewBrief,
    ClampBlindRecommendationSampleRate,
    DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE,
    RenderCanonReviewBriefMarkdown,
    ShouldHideRecommendationForBlindSample,
    type BuildCanonReviewBriefInput,
} from '../canon/CanonReviewBriefBuilder';

const SAMPLE_PROPOSAL_ID = '11111111-2222-3333-4444-555555555555';
const REVIEWER_MODEL_ID = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';

function makeBriefInput(overrides: Partial<BuildCanonReviewBriefInput> = {}): BuildCanonReviewBriefInput {
    return {
        ProposalID: SAMPLE_PROPOSAL_ID,
        ProposalType: 'Create Canon Concept',
        Title: 'Define Net Dollar Retention (NDR)',
        Claim: 'NDR equals (Starting ARR + Expansion - Contraction - Churn) / Starting ARR over trailing 12 months.',
        TargetSummary: 'Graph: Finance Canon -> Concept: Net Dollar Retention',
        EvidenceLinks: [
            {
                SourceEntityName: 'MJ: Content Item Chunks',
                SourceRecordID: '22222222-3333-4444-5555-666666666666',
                Label: 'FY26 CFO Metrics Handbook §2.4',
                AuthorityTier: 'Board Policy',
                Excerpt: 'Net Dollar Retention measures recurring revenue retained from an existing cohort including expansion and churn.',
            },
        ],
        Dependents: [
            {
                Kind: 'Query',
                ID: '33333333-4444-5555-6666-777777777777',
                Name: 'Quarterly Retention Cohorts',
                Relationship: 'Measures',
            },
        ],
        CaseFor: ['Backed by Board Policy handbook', 'Aligns with quarterly CFO reporting'],
        CaseAgainst: ['Does not yet specify multi-year ramp exclusion edge cases'],
        ImpactLevel: 'High',
        ConfidenceScore: 0.87,
        Recommendation: {
            Decision: 'Approve',
            Rationale: 'Strong primary authority source with clear formula and single downstream consumer.',
            Confidence: 0.91,
            ReviewerModelID: REVIEWER_MODEL_ID,
            CalibratedConfidence: 0.785,
        },
        ...overrides,
    };
}

describe('CanonReviewBriefBuilder (Slice 5.2 / D33 / D41)', () => {
    describe('ShouldHideRecommendationForBlindSample & ClampBlindRecommendationSampleRate', () => {
        it('defaults to 10% blind sampling and clamps out-of-range rates to [0, 1]', () => {
            expect(DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE).toBe(0.10);
            expect(ClampBlindRecommendationSampleRate(undefined)).toBe(0.10);
            expect(ClampBlindRecommendationSampleRate(Number.NaN)).toBe(0.10);
            expect(ClampBlindRecommendationSampleRate(-0.5)).toBe(0);
            expect(ClampBlindRecommendationSampleRate(1.8)).toBe(1);
            expect(ClampBlindRecommendationSampleRate(0.25)).toBe(0.25);
        });

        it('never hides at rate 0 and always hides at rate 1', () => {
            expect(ShouldHideRecommendationForBlindSample(SAMPLE_PROPOSAL_ID, 0)).toBe(false);
            expect(ShouldHideRecommendationForBlindSample(SAMPLE_PROPOSAL_ID, 1)).toBe(true);
        });

        it('is deterministic and UUID-case-insensitive for the same proposal ID', () => {
            const upper = 'ABCDEF01-2345-6789-ABCD-EF0123456789';
            const lower = upper.toLowerCase();
            const first = ShouldHideRecommendationForBlindSample(upper, 0.5);
            const second = ShouldHideRecommendationForBlindSample(lower, 0.5);
            expect(first).toBe(second);
        });

        it('samples approximately 10% across 1000 distinct proposal IDs at default 0.10 rate', () => {
            let hiddenCount = 0;
            for (let i = 0; i < 1000; i++) {
                const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
                if (ShouldHideRecommendationForBlindSample(id)) {
                    hiddenCount++;
                }
            }
            expect(hiddenCount).toBeGreaterThanOrEqual(60);
            expect(hiddenCount).toBeLessThanOrEqual(140);
        });
    });

    describe('BuildCanonReviewBrief & RenderCanonReviewBriefMarkdown', () => {
        it('populates DisplayedRecommendation and renders complete markdown when NOT blind-sampled', () => {
            const brief = BuildCanonReviewBrief(makeBriefInput({ BlindSampleRate: 0 }));

            expect(brief.IsRecommendationHidden).toBe(false);
            expect(brief.DisplayedRecommendation).toEqual(brief.Recommendation);
            expect(brief.WhatIsProposed.ProposalID).toBe(SAMPLE_PROPOSAL_ID);
            expect(brief.EvidenceLinks).toHaveLength(1);
            expect(brief.Dependents).toHaveLength(1);
            expect(brief.CaseFor).toHaveLength(2);
            expect(brief.CaseAgainst).toHaveLength(1);
            expect(brief.ImpactLevel).toBe('High');
            expect(brief.ConfidenceScore).toBe(0.87);

            const md = RenderCanonReviewBriefMarkdown(brief);
            expect(md).toContain('# Canon Proposal Review Brief: Define Net Dollar Retention (NDR)');
            expect(md).toContain('## What Is Proposed');
            expect(md).toContain('## Evidence Links');
            expect(md).toContain('FY26 CFO Metrics Handbook §2.4');
            expect(md).toContain('Board Policy');
            expect(md).toContain('## Dependents');
            expect(md).toContain('Quarterly Retention Cohorts');
            expect(md).toContain('## Case For');
            expect(md).toContain('## Case Against');
            expect(md).toContain('## AI Reviewer Recommendation');
            expect(md).toContain('**Decision**: Approve');
            expect(md).toContain('78.5%');
            expect(md).toContain('Strong primary authority source');
            expect(md).not.toContain('Blind Review Sample (D41)');
        });

        it('hides DisplayedRecommendation and strips AI decision/rationale from markdown on D41 blind sample', () => {
            const brief = BuildCanonReviewBrief(makeBriefInput({ BlindSampleRate: 1 }));

            expect(brief.IsRecommendationHidden).toBe(true);
            // Underlying Recommendation is preserved for audit/calibration, DisplayedRecommendation is null!
            expect(brief.Recommendation).not.toBeNull();
            expect(brief.Recommendation?.Decision).toBe('Approve');
            expect(brief.DisplayedRecommendation).toBeNull();

            const md = RenderCanonReviewBriefMarkdown(brief);
            expect(md).toContain('Blind Review Sample (D41)');
            expect(md).not.toContain('Strong primary authority source');
            expect(md).not.toContain(REVIEWER_MODEL_ID);
            expect(md).not.toContain('78.5%');
            expect(md).not.toContain('**Decision**: Approve');
            // Finding 773: CaseFor and CaseAgainst arguments must also be withheld on blind samples
            expect(md).not.toContain('Backed by Board Policy handbook');
            expect(md).not.toContain('multi-year ramp exclusion');
            expect(md).not.toContain('## Case For');
            expect(md).not.toContain('## Case Against');
        });

        it('truncates long evidence excerpts cleanly in markdown rendering', () => {
            const longExcerpt = 'A'.repeat(250);
            const brief = BuildCanonReviewBrief(
                makeBriefInput({
                    BlindSampleRate: 0,
                    EvidenceLinks: [
                        {
                            SourceEntityName: 'MJ: Content Item Chunks',
                            SourceRecordID: 'chunk-1',
                            Label: 'Long Doc',
                            AuthorityTier: null,
                            Excerpt: longExcerpt,
                        },
                    ],
                }),
            );

            const md = RenderCanonReviewBriefMarkdown(brief, { MaxExcerptChars: 50 });
            expect(md).toContain(`${'A'.repeat(49)}…`);
            expect(md).not.toContain('A'.repeat(60));
        });
    });
});
