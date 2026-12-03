/**
 * Unit tests for CanonProposalScorer (Slice 5.1 / D29) and GraphOverlayConfig D61/D32 extensions.
 */
import { describe, expect, it } from 'vitest';
import {
    ComputeProposalImpactAndConfidence,
    SerializeDeterministicProposalJson,
    StampProposalImpactAndConfidence,
    type ProposalScoringInput,
    type ProposalScoringTarget,
} from '../../graph/CanonProposalScorer';
import {
    ResolveGraphOverlaySourcePolicy,
    ValidateGraphOverlayConfigShape,
} from '../../graph/GraphOverlayConfig';

const APPROVER_USER_ID = '11111111-1111-4111-8111-111111111111';
const APPROVER_ROLE_ID = '22222222-2222-4222-8222-222222222222';

describe('CanonProposalScorer (Slice 5.1 / D29)', () => {
    it('classifies Low, Medium, High, and Critical impact levels deterministically', () => {
        const low = ComputeProposalImpactAndConfidence({
            ProposalType: 'Add Synonym',
            ConceptTypeName: 'Entity',
            DependentCount: 0,
            ContradictsApproved: false,
            SupersedesApproved: false,
            ExternalAudienceGraph: false,
            SourceTrustCeiling: 'Approved Canon',
        });
        expect(low.ImpactLevel).toBe('Low');

        const medium = ComputeProposalImpactAndConfidence({
            ProposalType: 'Create Graph Edge',
            ConceptTypeName: 'Metric',
            DependentCount: 4,
            SourceTrustCeiling: 'Verified Active',
        });
        expect(medium.ImpactLevel).toBe('Medium');

        const policyHigh = ComputeProposalImpactAndConfidence({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Policy',
            DependentCount: 0,
            SourceTrustCeiling: 'Approved Canon',
        });
        expect(policyHigh.ImpactLevel).toBe('High');

        const processHigh = ComputeProposalImpactAndConfidence({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'process',
            DependentCount: 0,
            SourceTrustCeiling: 'Approved Canon',
        });
        expect(processHigh.ImpactLevel).toBe('High');

        const critical = ComputeProposalImpactAndConfidence({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Policy',
            DependentCount: 5,
            ContradictsApproved: true,
            SupersedesApproved: true,
            ExternalAudienceGraph: true,
            SourceTrustCeiling: 'Untrusted External',
        });
        expect(critical.ImpactLevel).toBe('Critical');
    });

    it('computes clamped [0, 1] confidence from trust, authority rank, users, cross-model, outlier, extraction, evidence, replay, and class history', () => {
        const strong = ComputeProposalImpactAndConfidence({
            ProposalType: 'Create Canon Concept',
            SourceTrustCeiling: 'Approved Canon',
            SourceAuthorityTierRank: 100,
            DistinctUserCount: 4,
            CrossModelAgreementCount: 3,
            IsSingleModelOutlier: false,
            ExtractionConfidence: 0.96,
            EvidenceSourceCount: 5,
            ReplayWinDelta: 0.5,
            ClassHistoricalAgreementRate: 0.98,
        });
        expect(strong.ConfidenceScore).toBeGreaterThan(0.9);
        expect(strong.ConfidenceScore).toBeLessThanOrEqual(1);

        const weakOutlier = ComputeProposalImpactAndConfidence({
            ProposalType: 'Create Canon Concept',
            SourceTrustCeiling: 'Untrusted External',
            SourceAuthorityTierRank: 10,
            DistinctUserCount: 0,
            CrossModelAgreementCount: 1,
            IsSingleModelOutlier: true,
            ExtractionConfidence: 0.2,
            EvidenceSourceCount: 0,
            ReplayWinDelta: -0.8,
            ClassHistoricalAgreementRate: 0.2,
        });
        expect(weakOutlier.ConfidenceScore).toBeGreaterThanOrEqual(0);
        expect(weakOutlier.ConfidenceScore).toBeLessThan(0.3);

        const nonOutlier = ComputeProposalImpactAndConfidence({
            ProposalType: 'Create Canon Concept',
            SourceTrustCeiling: 'Verified Active',
            ExtractionConfidence: 0.8,
            CrossModelAgreementCount: 2,
            IsSingleModelOutlier: false,
        });
        const outlier = ComputeProposalImpactAndConfidence({
            ProposalType: 'Create Canon Concept',
            SourceTrustCeiling: 'Verified Active',
            ExtractionConfidence: 0.8,
            CrossModelAgreementCount: 2,
            IsSingleModelOutlier: true,
        });
        expect(outlier.ConfidenceScore).toBeLessThan(nonOutlier.ConfidenceScore);
    });

    it('produces byte-identical ImpactLevel, ImpactInputs, ConfidenceScore, and ConfidenceInputs across repeated StampProposalImpactAndConfidence calls', () => {
        const inputA: ProposalScoringInput = {
            ProposalType: 'Revise Concept',
            ConceptTypeName: 'Process',
            DependentCount: 3,
            ContradictsApproved: false,
            SupersedesApproved: true,
            ExternalAudienceGraph: false,
            SourceTrustCeiling: 'Verified Active',
            SourceAuthorityTierRank: 80,
            DistinctUserCount: 2,
            CrossModelAgreementCount: 2,
            IsSingleModelOutlier: false,
            ExtractionConfidence: 0.875,
            EvidenceSourceCount: 3,
            ReplayWinDelta: 0.125,
            ClassHistoricalAgreementRate: 0.96,
        };
        // Same values supplied in different property order
        const inputB: ProposalScoringInput = {
            ClassHistoricalAgreementRate: 0.96,
            ReplayWinDelta: 0.125,
            EvidenceSourceCount: 3,
            ExtractionConfidence: 0.875,
            IsSingleModelOutlier: false,
            CrossModelAgreementCount: 2,
            DistinctUserCount: 2,
            SourceAuthorityTierRank: 80,
            SourceTrustCeiling: 'Verified Active',
            ExternalAudienceGraph: false,
            SupersedesApproved: true,
            ContradictsApproved: false,
            DependentCount: 3,
            ConceptTypeName: 'Process',
            ProposalType: 'Revise Concept',
        };

        const proposalA: ProposalScoringTarget = {
            ImpactLevel: null,
            ImpactInputs: null,
            ConfidenceScore: null,
            ConfidenceInputs: null,
        };
        const proposalB: ProposalScoringTarget = {
            ImpactLevel: null,
            ImpactInputs: null,
            ConfidenceScore: null,
            ConfidenceInputs: null,
        };

        StampProposalImpactAndConfidence(proposalA, inputA);
        StampProposalImpactAndConfidence(proposalB, inputB);

        expect(proposalA.ImpactLevel).toBe(proposalB.ImpactLevel);
        expect(proposalA.ImpactInputs).toBe(proposalB.ImpactInputs);
        expect(proposalA.ConfidenceScore).toBe(proposalB.ConfidenceScore);
        expect(proposalA.ConfidenceInputs).toBe(proposalB.ConfidenceInputs);
        expect(SerializeDeterministicProposalJson({ b: 1, a: 2 })).toBe(
            SerializeDeterministicProposalJson({ a: 2, b: 1 }),
        );
    });
});

describe('GraphOverlayConfig D61 & D32 policy fields', () => {
    it('accepts valid D61 source policy fields and resolves them with typed defaults', () => {
        const cfg = {
            GraphOverlay: {
                Enabled: true,
                SourceKind: 'OrganizingPolicy',
                SourceApproverUserID: APPROVER_USER_ID,
                SourceApproverRoleID: APPROVER_ROLE_ID,
                ExternalAudienceGraph: true,
                AllowAutoApprovalForExternalAudience: false,
            },
        };
        expect(ValidateGraphOverlayConfigShape(cfg).Valid).toBe(true);
        const policy = ResolveGraphOverlaySourcePolicy(JSON.stringify(cfg));
        expect(policy).toEqual({
            SourceKind: 'OrganizingPolicy',
            SourceApproverUserID: APPROVER_USER_ID,
            SourceApproverRoleID: APPROVER_ROLE_ID,
            ExternalAudienceGraph: true,
            AllowAutoApprovalForExternalAudience: false,
        });
    });

    it('rejects invalid D61 SourceKind, non-UUID approver IDs, and non-boolean external audience flags', () => {
        const badKind = ValidateGraphOverlayConfigShape({
            GraphOverlay: { Enabled: true, SourceKind: 'InvalidKind' },
        });
        expect(badKind.Valid).toBe(false);
        expect(badKind.Errors[0]).toContain('SourceKind');

        const badUser = ValidateGraphOverlayConfigShape({
            GraphOverlay: { Enabled: true, SourceApproverUserID: 'not-a-uuid' },
        });
        expect(badUser.Valid).toBe(false);
        expect(badUser.Errors[0]).toContain('SourceApproverUserID');

        const badRole = ValidateGraphOverlayConfigShape({
            GraphOverlay: { Enabled: true, SourceApproverRoleID: 'not-a-uuid' },
        });
        expect(badRole.Valid).toBe(false);
        expect(badRole.Errors[0]).toContain('SourceApproverRoleID');

        const badExternal = ValidateGraphOverlayConfigShape({
            GraphOverlay: { Enabled: true, ExternalAudienceGraph: 'true' },
        });
        expect(badExternal.Valid).toBe(false);
        expect(badExternal.Errors[0]).toContain('ExternalAudienceGraph');

        const badAllow = ValidateGraphOverlayConfigShape({
            GraphOverlay: { Enabled: true, AllowAutoApprovalForExternalAudience: 1 },
        });
        expect(badAllow.Valid).toBe(false);
        expect(badAllow.Errors[0]).toContain('AllowAutoApprovalForExternalAudience');
    });

    it('returns fail-closed defaults from ResolveGraphOverlaySourcePolicy when omitted or malformed', () => {
        expect(ResolveGraphOverlaySourcePolicy(null)).toEqual({
            SourceKind: 'GeneralReference',
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            ExternalAudienceGraph: false,
            AllowAutoApprovalForExternalAudience: false,
        });
        expect(ResolveGraphOverlaySourcePolicy('{bad json')).toEqual({
            SourceKind: 'GeneralReference',
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            ExternalAudienceGraph: false,
            AllowAutoApprovalForExternalAudience: false,
        });
    });
});
