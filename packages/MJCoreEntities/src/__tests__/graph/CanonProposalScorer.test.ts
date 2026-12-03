/**
 * Unit tests for CanonProposalScorer (Slice 5.1 / D29) and GraphOverlayConfig D61/D32 extensions.
 */
import { describe, expect, it, vi } from 'vitest';
import { ServerOperationScopeManager, UserInfo, WellKnownUserSource, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import type { MJGraphAuthorityTierEntity } from '../../generated/entity_subclasses';
import {
    ComputeProposalImpactAndConfidence,
    ExtractPreservedAssertedScoringSignals,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    SerializeDeterministicProposalJson,
    StampProposalImpactAndConfidence,
    VerifyStoredProposalScoreDeterminism,
    type ProposalScoringInput,
    type ProposalScoringTarget,
} from '../../graph/CanonProposalScorer';
import {
    DeriveDefaultSourceKindFromAuthorityTier,
    ResolveAuthoritativeProposalFacts,
    ResolveCanonProposalScoringInput,
} from '../../graph/CanonProposalScoringInputsResolver';
import { PROPOSAL_LEDGER_ENTITY, RecordCanonProposal } from '../../graph/CanonProposalLedger';
import { GraphEngine } from '../../graph/GraphEngine';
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

describe('GraphOverlayConfig D61 policy fields & Finding 591 graph-level external-audience rejection', () => {
    it('accepts valid D61 source policy fields and resolves them cleanly', () => {
        const cfg = {
            GraphOverlay: {
                Enabled: true,
                SourceKind: 'OrganizingPolicy',
                SourceTrustTier: 'Approved Canon',
                SourceApproverUserID: APPROVER_USER_ID,
                SourceApproverRoleID: APPROVER_ROLE_ID,
            },
        };
        expect(ValidateGraphOverlayConfigShape(cfg).Valid).toBe(true);
        const policy = ResolveGraphOverlaySourcePolicy(JSON.stringify(cfg));
        expect(policy).toEqual({
            Enabled: true,
            SourceKind: 'OrganizingPolicy',
            SourceTrustTier: 'Approved Canon',
            AuthorityTierID: null,
            AuthorityTier: null,
            SourceApproverUserID: APPROVER_USER_ID,
            SourceApproverRoleID: APPROVER_ROLE_ID,
        });
    });

    it('rejects invalid D61 SourceKind, non-UUID approver IDs, and graph-level ExternalAudience flags on ContentSource (Finding 591)', () => {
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
            GraphOverlay: { Enabled: true, ExternalAudienceGraph: true },
        });
        expect(badExternal.Valid).toBe(false);
        expect(badExternal.Errors[0]).toContain('Graph:ExternalAudience');

        const badAllow = ValidateGraphOverlayConfigShape({
            GraphOverlay: { Enabled: true, AllowAutoApprovalForExternalAudience: true },
        });
        expect(badAllow.Valid).toBe(false);
        expect(badAllow.Errors[0]).toContain('Graph:ExternalAudience');
    });

    it('returns null SourceKind from ResolveGraphOverlaySourcePolicy when omitted or malformed so D61 falls back to authority tier', () => {
        const emptyDefaults = {
            Enabled: false,
            SourceKind: null,
            SourceTrustTier: null,
            AuthorityTierID: null,
            AuthorityTier: null,
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
        };
        expect(ResolveGraphOverlaySourcePolicy(null)).toEqual(emptyDefaults);
        expect(ResolveGraphOverlaySourcePolicy('{bad json')).toEqual(emptyDefaults);
        expect(DeriveDefaultSourceKindFromAuthorityTier('Bylaws', 100, true, false)).toBe('OrganizingPolicy');
        expect(DeriveDefaultSourceKindFromAuthorityTier('Board Policy', 80, true, false)).toBe('OrganizingPolicy');
        expect(DeriveDefaultSourceKindFromAuthorityTier('Executive SOP', 60, true, false)).toBe('ProcessDocumentation');
        expect(DeriveDefaultSourceKindFromAuthorityTier('Reference', 20, true, false)).toBe('GeneralReference');
        expect(DeriveDefaultSourceKindFromAuthorityTier('Inferred', 10, false, true)).toBe('EmployeeStatement');
    });
});

describe('Slice 5.1 end-to-end wiring & Findings 625, 626, 627, 630', () => {
    it('automatically computes and stamps deterministic ImpactLevel, ImpactInputs, ConfidenceScore, and ConfidenceInputs inside GRAPH_PROPOSAL_SCORE_STAMP_OPERATION', async () => {
        const graphId = '33333333-3333-4333-8333-333333333331';
        const conceptId = '44444444-4444-4444-8444-444444444441';
        const policyTypeId = '55555555-5555-4555-8555-555555555551';
        const tierId = '66666666-6666-4666-8666-666666666661';
        const userId = '77777777-7777-4777-8777-777777777771';
        const user = new UserInfo(undefined, { ID: userId, Name: 'Proposer', Email: 'p@example.com', Type: 'User', UserRoles: [] });
        const sysUser = new UserInfo(undefined, { ID: '77777777-7777-4777-8777-777777777799', Name: 'System', Email: 'sys@example.com', Type: 'Owner', UserRoles: [] });

        const savedFields: Record<string, unknown> = {};
        let scoreFrameActiveDuringSave = false;

        const fakeConcept = {
            ID: conceptId,
            GraphID: graphId,
            Status: 'Proposed',
            ConceptTypeID: policyTypeId,
            ConceptType: 'Policy',
            AuthorityTierID: tierId,
            InnerLoad: async () => true,
        };
        const fakeProposal = {
            ID: '88888888-8888-4888-8888-888888888881',
            NewRecord: () => undefined,
            GetFieldByName: () => ({ Name: 'DistinctUserCount' }),
            Save: async () => {
                scoreFrameActiveDuringSave = ServerOperationScopeManager.Instance.IsOperationActive(
                    [GRAPH_PROPOSAL_SCORE_STAMP_OPERATION],
                    PROPOSAL_LEDGER_ENTITY,
                );
                Object.assign(savedFields, fakeProposal);
                return true;
            },
            LatestResult: { CompleteMessage: '' },
        } as Record<string, unknown>;

        const capturedQueries: RunViewParams[] = [];
        const provider = {
            Entities: [],
            EntityByName: (name: string) => {
                if (name === PROPOSAL_LEDGER_ENTITY) return { ID: 'e-prop', Name: name };
                if (name === 'MJ: Graphs') return { ID: 'e-graph', Name: name };
                if (name === 'MJ: Graph Concepts') return { ID: 'e-concept', Name: name };
                if (name === 'MJ: Graph Edges') return { ID: 'e-edge', Name: name };
                if (name === 'MJ: Graph Authority Tiers') return { ID: 'e-tier', Name: name };
                return undefined;
            },
            GetEntityObject: async (name: string) => {
                if (name === 'MJ: Graph Concepts') return fakeConcept;
                if (name === PROPOSAL_LEDGER_ENTITY) return fakeProposal;
                throw new Error(`Unexpected entity ${name}`);
            },
            RunView: async (params: RunViewParams) => {
                capturedQueries.push(params);
                if (params.EntityName === 'MJ: Graph Authority Tiers') {
                    return { Success: true, Results: [{ ID: tierId, Name: 'Reference', Rank: 90 }], TotalRowCount: 1, RowCount: 1 };
                }
                return { Success: true, Results: [], TotalRowCount: 0, RowCount: 0 };
            },
        } as unknown as IMetadataProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);

        try {
            const recorded = await RecordCanonProposal(
                {
                    ProposalType: 'Create Canon Concept',
                    SamplerStrategy: 'Document Extraction',
                    GraphID: graphId,
                    Title: 'Policy Retention Rule',
                    Claim: 'Records must be retained for 365 days.',
                    Rationale: 'Extracted from compliance policy.',
                    ProblemKey: 'canon:test:policy-retention',
                    SourceTrustCeiling: 'Verified Active',
                    AppliedGraphConceptID: conceptId,
                    ProposedPayload: { graphId, conceptId, confidence: 0.92 },
                },
                user,
                provider,
            );

            expect(scoreFrameActiveDuringSave).toBe(true);
            expect(recorded.Proposal.ImpactLevel).toBe('High');
            expect(recorded.Proposal.ConfidenceScore).toBeGreaterThan(0.4);
            expect(recorded.Proposal.ConfidenceScore).toBeLessThanOrEqual(1);
            expect(recorded.Proposal.ImpactInputs).toContain('"ConceptTypeName":"Policy"');
            expect(recorded.Proposal.ConfidenceInputs).toContain('"SourceAuthorityTierRank":90');
            expect(recorded.Proposal.ConfidenceInputs).toContain('"ExtractionConfidence":0.92');
            expect(recorded.Proposal.ConfidenceInputs).toContain('"SignalProvenance":{');
            expect(recorded.Proposal.ConfidenceInputs).toContain('"ExtractionConfidence":"Asserted"');

            // Finding 630: DependentCount query uses ResultType: 'count_only' and excludes SourcedFrom/Contradicts/Supersedes
            const depQuery = capturedQueries.find(
                (q) => q.EntityName === 'MJ: Graph Edges' && String(q.ExtraFilter ?? '').includes("NOT IN ('SourcedFrom'"),
            );
            expect(depQuery?.ResultType).toBe('count_only');

            // Finding 626: VerifyStoredProposalScoreDeterminism verifies byte-identical recomputation without mutating DB
            const det = VerifyStoredProposalScoreDeterminism(recorded.Proposal);
            expect(det.Matches).toBe(true);
            expect(det.Reason).toBeNull();
            const resolvedAgain = await ResolveCanonProposalScoringInput(
                {
                    ProposalType: 'Create Canon Concept',
                    SourceTrustCeiling: recorded.Proposal.SourceTrustCeiling,
                    AppliedGraphConceptID: conceptId,
                    ProposedPayload: recorded.Proposal.ProposedPayload,
                    DistinctUserCount: 1,
                },
                user,
                provider,
            );
            const target: ProposalScoringTarget = { ImpactLevel: null, ImpactInputs: null, ConfidenceScore: null, ConfidenceInputs: null };
            StampProposalImpactAndConfidence(target, resolvedAgain.ScoringInput);
            expect(target.ImpactLevel).toBe(recorded.Proposal.ImpactLevel);
            expect(target.ImpactInputs).toBe(recorded.Proposal.ImpactInputs);
            expect(target.ConfidenceScore).toBe(recorded.Proposal.ConfidenceScore);
            expect(target.ConfidenceInputs).toBe(recorded.Proposal.ConfidenceInputs);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('Findings 625 & 627: Update Concept Profile on Approved concept sets SupersedesApproved, and ResolveAuthoritativeProposalFacts fails closed on DB error or missing system user', async () => {
        const graphId = '33333333-3333-4333-8333-333333333332';
        const conceptId = '44444444-4444-4444-8444-444444444442';
        const sysUser = new UserInfo(undefined, { ID: '77777777-7777-4777-8777-777777777798', Name: 'System', Email: 'sys@example.com', Type: 'Owner', UserRoles: [] });
        const approvedConcept = {
            ID: conceptId,
            GraphID: graphId,
            Status: 'Approved',
            ConceptTypeID: '55555555-5555-4555-8555-555555555552',
            ConceptType: 'Term',
            AuthorityTierID: null,
            InnerLoad: async () => true,
        };
        const okProvider = {
            Entities: [],
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            GetEntityObject: async () => approvedConcept,
            RunView: async () => ({ Success: true, Results: [], TotalRowCount: 0, RowCount: 0 }),
        } as unknown as IMetadataProvider;

        // Missing system user -> throws fail-closed (Finding 627)
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        try {
            await expect(
                ResolveAuthoritativeProposalFacts(
                    { ProposalType: 'Update Concept Profile', GraphID: graphId, SourceTrustCeiling: 'Verified Active', AppliedGraphConceptID: conceptId },
                    okProvider,
                ),
            ).rejects.toThrow(/system user/i);

            sysSpy.mockResolvedValue(sysUser);
            const facts = await ResolveAuthoritativeProposalFacts(
                { ProposalType: 'Update Concept Profile', GraphID: graphId, SourceTrustCeiling: 'Verified Active', AppliedGraphConceptID: conceptId },
                okProvider,
            );
            expect(facts.SupersedesApproved).toBe(true);

            // DB RunView failure -> throws fail-closed (Finding 627)
            const failingProvider = {
                ...okProvider,
                RunView: async () => ({ Success: false, Results: [], ErrorMessage: 'simulated DB error' }),
            } as unknown as IMetadataProvider;
            await expect(
                ResolveAuthoritativeProposalFacts(
                    { ProposalType: 'Create Canon Concept', GraphID: graphId, SourceTrustCeiling: 'Verified Active', AppliedGraphConceptID: conceptId },
                    failingProvider,
                ),
            ).rejects.toThrow(/failed/i);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('Findings 657, 658, 659, 665, 671 & 673: fail-closed absent trust, proposer readability, Record Changes creator count, LOWER() PG filters, corrupt JSON throw, Absent provenance, and directional PartOf/IsA', async () => {
        // Finding 665: corrupt ConfidenceInputs JSON throws & logs (never silently returns null)
        expect(() => ExtractPreservedAssertedScoringSignals('{not-valid-json')).toThrow(/corrupt/i);
        expect(() => ExtractPreservedAssertedScoringSignals('[]')).toThrow(/must be an object/i);
        expect(ExtractPreservedAssertedScoringSignals(JSON.stringify({ ExtractionConfidence: 0.87 }))?.ExtractionConfidence).toBe(0.87);

        // Finding 658: 0-source proposal resolves to EmployeeStatement (never permissive GeneralReference)
        expect(DeriveDefaultSourceKindFromAuthorityTier(null, null, false, false, false)).toBe('EmployeeStatement');

        const graphId = '11111111-1111-4111-8111-111111111111';
        const conceptId = '22222222-2222-4222-8222-222222222222';
        const chunkId = '33333333-3333-4333-8333-333333333333';
        const note1Id = '44444444-4444-4444-8444-444444444441';
        const note2Id = '44444444-4444-4444-8444-444444444442';
        const note3Id = '44444444-4444-4444-8444-444444444443';
        const sysUser = { ID: '99999999-9999-4999-8999-999999999999', Type: 'Owner', IsActive: true } as unknown as UserInfo;
        const proposerUser = { ID: '88888888-8888-4888-8888-888888888888', Type: 'User', IsActive: true } as unknown as UserInfo;
        const stewardUser = { ID: '77777777-7777-4777-8777-777777777777', Type: 'Owner', IsActive: true } as unknown as UserInfo;
        const inactiveUserId = '66666666-6666-4666-8666-666666666666';
        const serviceUserId = '55555555-5555-4555-8555-555555555555';
        const seenFilters: string[] = [];

        const makeMockProvider = (opts: {
            readonly proposerCanReadChunk: boolean;
            readonly stewardCanReadChunk?: boolean;
            readonly contentSourceConfig: Record<string, unknown>;
            readonly noteCreatorIds: readonly string[];
            readonly conceptAuthorityTierId?: string | null;
            readonly includeConceptSourcedFromChunk?: boolean;
        }): IMetadataProvider => {
            const runViewFn = async (params: { EntityName?: string; ExtraFilter?: string }, user?: UserInfo) => {
                const filter = params.ExtraFilter ?? '';
                seenFilters.push(`${params.EntityName}:${filter}`);
                if (params.EntityName === 'MJ: Content Item Chunks') {
                    if (user?.ID === proposerUser.ID && !opts.proposerCanReadChunk) {
                        return { Success: true, Results: [], TotalRowCount: 0, RowCount: 0 };
                    }
                    if (user?.ID === stewardUser.ID && opts.stewardCanReadChunk === false) {
                        return { Success: true, Results: [], TotalRowCount: 0, RowCount: 0 };
                    }
                    return { Success: true, Results: [{ ID: chunkId, ContentItemID: 'item-1' }], TotalRowCount: 1, RowCount: 1 };
                }
                if (params.EntityName === 'MJ: Content Items') {
                    return { Success: true, Results: [{ ID: 'item-1', ContentSourceID: 'cs-1' }], TotalRowCount: 1, RowCount: 1 };
                }
                if (params.EntityName === 'MJ: Content Sources') {
                    return { Success: true, Results: [{ ID: 'cs-1', Configuration: JSON.stringify({ GraphOverlay: opts.contentSourceConfig }) }], TotalRowCount: 1, RowCount: 1 };
                }
                if (params.EntityName === 'MJ: Graph Edges' && opts.includeConceptSourcedFromChunk && filter.includes('SourcedFrom')) {
                    return {
                        Success: true,
                        Results: [{ TargetEntityID: 'e-MJ: Content Item Chunks', TargetRecordID: chunkId }],
                        TotalRowCount: 1,
                        RowCount: 1,
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Notes') {
                    return {
                        Success: true,
                        Results: [
                            { ID: note1Id, IsCanonical: false, Status: 'Active' },
                            { ID: note2Id, IsCanonical: false, Status: 'Active' },
                            { ID: note3Id, IsCanonical: false, Status: 'Active' },
                        ],
                        TotalRowCount: 3,
                        RowCount: 3,
                    };
                }
                if (params.EntityName === 'MJ: Record Changes') {
                    const noteIds = [note1Id, note2Id, note3Id];
                    return {
                        Success: true,
                        Results: opts.noteCreatorIds.map((uid, idx) => ({ RecordID: noteIds[idx], UserID: uid })),
                        TotalRowCount: opts.noteCreatorIds.length,
                        RowCount: opts.noteCreatorIds.length,
                    };
                }
                if (params.EntityName === 'MJ: Users') {
                    const allUsers = [
                        { ID: proposerUser.ID, Name: 'Proposer', Email: 'p@test.local', Type: 'User', IsActive: true },
                        { ID: stewardUser.ID, Name: 'Steward', Email: 'st@test.local', Type: 'Owner', IsActive: true },
                        { ID: sysUser.ID, Name: 'System', Email: 'sys@test.local', Type: 'Owner', IsActive: true },
                        { ID: inactiveUserId, Name: 'Inactive', Email: 'in@test.local', Type: 'User', IsActive: false },
                        { ID: serviceUserId, Name: 'AgentService', Email: 'agent@test.local', Type: 'Agent', IsActive: true },
                    ];
                    const matched = allUsers.filter((u) => filter.toLowerCase().includes(u.ID.toLowerCase()));
                    return { Success: true, Results: matched, TotalRowCount: matched.length, RowCount: matched.length };
                }
                if (params.EntityName === 'MJ: Graph Authority Tiers') {
                    return { Success: true, Results: [{ ID: 'tier-ref', Name: 'Reference', Rank: 20 }], TotalRowCount: 1, RowCount: 1 };
                }
                return { Success: true, Results: [], TotalRowCount: 0, RowCount: 0 };
            };
            return {
                EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
                RunView: runViewFn,
                RunViews: async (list: Array<{ EntityName?: string; ExtraFilter?: string }>, user?: UserInfo) =>
                    Promise.all(list.map((p) => runViewFn(p, user))),
                GetEntityObject: async () => ({
                    GraphID: graphId,
                    ConceptTypeID: 'ct-term',
                    ConceptType: 'Term',
                    AuthorityTierID: opts.conceptAuthorityTierId ?? null,
                    Status: 'Proposed',
                    InnerLoad: async () => true,
                }),
            } as unknown as IMetadataProvider;
        };

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            // 1. Finding 657: Enabled Content Source with ABSENT SourceTrustTier fails closed -> Untrusted External
            const absentTier = await ResolveCanonProposalScoringInput(
                {
                    ProposalType: 'Create Canon Concept',
                    GraphID: graphId,
                    AppliedGraphConceptID: conceptId,
                    PendingSources: [{ Kind: 'Record', EntityID: 'e-MJ: Content Item Chunks', RecordID: chunkId }],
                    ProposerUser: proposerUser,
                },
                proposerUser,
                makeMockProvider({ proposerCanReadChunk: true, contentSourceConfig: { Enabled: true, SourceKind: 'OrganizingPolicy' }, noteCreatorIds: [] }),
            );
            expect(absentTier.Facts.DerivedSourceTrustCeiling).toBe('Untrusted External');
            // Finding 671: absent ReplayWinDelta & SourceAuthorityTierRank have 'Absent' provenance
            expect(absentTier.ScoringInput.SignalProvenance?.ReplayWinDelta).toBe('Absent');
            expect(absentTier.ScoringInput.SignalProvenance?.SourceAuthorityTierRank).toBe('Absent');
            // Finding 659 & 673: LOWER() used on polymorphic edge filters, PartOf/IsA excluded from outgoing dep count
            expect(seenFilters.some((f) => f.includes('LOWER([SourceRecordID])') && f.includes("'Contradicts', 'Supersedes'"))).toBe(true);
            expect(seenFilters.some((f) => f.includes("'DependsOn', 'PartOf', 'IsA'"))).toBe(true);

            // 2. Finding 657 & 658: Unreadable chunk fails closed -> HasDocumentSource = false & Untrusted External
            const unreadable = await ResolveAuthoritativeProposalFacts(
                {
                    ProposalType: 'Create Canon Concept',
                    GraphID: graphId,
                    AppliedGraphConceptID: conceptId,
                    PendingSources: [{ Kind: 'Record', EntityID: 'e-MJ: Content Item Chunks', RecordID: chunkId }],
                    ProposerUser: proposerUser,
                },
                makeMockProvider({ proposerCanReadChunk: false, contentSourceConfig: { Enabled: true, SourceTrustTier: 'Verified Active' }, noteCreatorIds: [] }),
            );
            expect(unreadable.HasDocumentSource).toBe(false);
            expect(unreadable.DerivedSourceTrustCeiling).toBe('Untrusted External');

            // 3. Findings 658 & 675: Target concept's Reference tier AND Approved SourcedFrom document edge
            //    MUST NOT give a note-only Revise Concept proposal HasDocumentSource or override EmployeeStatement!
            const noteOnRefWithSourcedFrom = await ResolveAuthoritativeProposalFacts(
                {
                    ProposalType: 'Revise Concept',
                    GraphID: graphId,
                    AppliedGraphConceptID: conceptId,
                    PendingSources: [
                        { Kind: 'Note', NoteID: note1Id },
                        { Kind: 'Note', NoteID: note2Id },
                    ],
                    ProposerUser: proposerUser,
                },
                makeMockProvider({
                    proposerCanReadChunk: true,
                    contentSourceConfig: { Enabled: true, SourceKind: 'GeneralReference', SourceTrustTier: 'Approved Canon' },
                    noteCreatorIds: [proposerUser.ID, proposerUser.ID],
                    conceptAuthorityTierId: 'tier-ref',
                    includeConceptSourcedFromChunk: true,
                }),
            );
            expect(noteOnRefWithSourcedFrom.HasDocumentSource).toBe(false);
            expect(noteOnRefWithSourcedFrom.SourceKind).toBe('EmployeeStatement');
            expect(noteOnRefWithSourcedFrom.DerivedDistinctUserCount).toBe(1);
            expect(noteOnRefWithSourcedFrom.DerivedSourceTrustCeiling).toBe('Untrusted External');

            // 4. Finding 676: Caller (steward) saving Draft owned by proposerUser MUST check readability as proposerUser!
            const callerDiffFromProposer = await ResolveCanonProposalScoringInput(
                {
                    ProposalType: 'Create Canon Concept',
                    GraphID: graphId,
                    AppliedGraphConceptID: conceptId,
                    PendingSources: [{ Kind: 'Record', EntityID: 'e-MJ: Content Item Chunks', RecordID: chunkId }],
                    ProposerUser: null,
                    ProposerUserID: proposerUser.ID,
                },
                stewardUser,
                makeMockProvider({
                    proposerCanReadChunk: false,
                    stewardCanReadChunk: true,
                    contentSourceConfig: { Enabled: true, SourceTrustTier: 'Approved Canon', SourceKind: 'GeneralReference' },
                    noteCreatorIds: [],
                }),
            );
            expect(callerDiffFromProposer.Facts.HasDocumentSource).toBe(false);
            expect(callerDiffFromProposer.Facts.DerivedSourceTrustCeiling).toBe('Untrusted External');
            expect(callerDiffFromProposer.Facts.SourceKind).toBe('EmployeeStatement');

            // 5. Finding 677: Nonexistent AgentRun, opaque Record, or self-citation MUST NOT reach GeneralReference
            for (const bogusSources of [
                [{ Kind: 'AgentRun' as const, AgentRunID: '99999999-9999-4677-8677-000000000001' }],
                [{ Kind: 'Record' as const, EntityID: 'e-opaque', RecordID: '99999999-9999-4677-8677-000000000002' }],
                [{ Kind: 'GraphConcept' as const, GraphConceptID: conceptId }],
            ]) {
                const bogusFacts = await ResolveAuthoritativeProposalFacts(
                    {
                        ProposalType: 'Create Canon Concept',
                        GraphID: graphId,
                        AppliedGraphConceptID: conceptId,
                        PendingSources: bogusSources,
                        ProposerUser: proposerUser,
                    },
                    makeMockProvider({ proposerCanReadChunk: true, contentSourceConfig: { Enabled: true }, noteCreatorIds: [] }),
                );
                expect(bogusFacts.HasDocumentSource).toBe(false);
                expect(bogusFacts.SourceKind).toBe('EmployeeStatement');
                expect(bogusFacts.DerivedDistinctUserCount).toBe(0);
            }

            // 6. Finding 679: System user, inactive users, and non-person service/agent accounts MUST NOT count as distinct people
            const mixedAuthors = await ResolveAuthoritativeProposalFacts(
                {
                    ProposalType: 'Create Canon Concept',
                    GraphID: graphId,
                    AppliedGraphConceptID: conceptId,
                    PendingSources: [
                        { Kind: 'Note', NoteID: note1Id },
                        { Kind: 'Note', NoteID: note2Id },
                        { Kind: 'Note', NoteID: note3Id },
                    ],
                    ProposerUser: proposerUser,
                },
                makeMockProvider({
                    proposerCanReadChunk: true,
                    contentSourceConfig: { Enabled: true },
                    noteCreatorIds: [proposerUser.ID, sysUser.ID, serviceUserId],
                }),
            );
            expect(mixedAuthors.DerivedDistinctUserCount).toBe(1);
        } finally {
            sysSpy.mockRestore();
        }
    });
});
