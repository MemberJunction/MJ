import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    AUTHORITATIVE_FOR_EDGE_TYPE,
    BROADER_THAN_EDGE_TYPE,
    ClampAuthorityAncestorDepth,
    FormatAuthorityQualificationLabel,
    MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH,
    RankSourcesForConcepts,
    RankSourcesForConceptsPure,
    ResolveAuthorityTierFromSourceConfig,
    ResolveConceptAuthorityPure,
    ResolveSourceAuthorityForConcept,
    type AuthorityTierSnapshot,
    type ConceptAuthorityConceptSnapshot,
    type ConceptAuthorityEdgeSnapshot,
    type ConceptAuthoritySourceInput,
} from '../../graph/ConceptAuthorityResolver';
import { CanonGraphEngine } from '../../engines/CanonGraphEngine';
import { GraphEngine } from '../../graph/GraphEngine';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    NODE,
    StandardEntitySpecs,
    StoredEdge,
    type FakeEntityRule,
    type FakeEntitySpec,
    type FakeRow,
} from './graphTestFixtures';

const TIER = {
    Bylaws: { ID: '631B9519-0A5E-45CA-8810-D638D1F91E79', Name: 'Bylaws', Rank: 100, Status: 'Active' as const },
    BoardPolicy: { ID: 'A9127DAB-7D11-4256-9E9F-AAB32E01A17C', Name: 'Board Policy', Rank: 80, Status: 'Active' as const },
    ExecutiveSOP: { ID: 'DC982FCF-3BED-4B25-96C1-832E88C2F5EA', Name: 'Executive SOP', Rank: 60, Status: 'Active' as const },
    DepartmentPractice: { ID: 'E42C6FAA-5808-49D9-AE67-A0D7B9B5929D', Name: 'Department Practice', Rank: 40, Status: 'Active' as const },
    Reference: { ID: 'A3DD0B43-75E5-48B3-BE53-CC777729BAA7', Name: 'Reference', Rank: 20, Status: 'Active' as const },
    InactiveLegacy: { ID: '99999999-9999-4999-8999-999999999901', Name: 'Legacy Charter', Rank: 200, Status: 'Inactive' as const },
};

const ALL_TIERS: AuthorityTierSnapshot[] = [
    TIER.Bylaws,
    TIER.BoardPolicy,
    TIER.ExecutiveSOP,
    TIER.DepartmentPractice,
    TIER.Reference,
    TIER.InactiveLegacy,
];

const EXTRA_IDS = {
    ContentSourcesMeta: '22222222-2222-4222-8222-222222222230',
    ContentItemsMeta: '22222222-2222-4222-8222-222222222231',
    EdgeTypeAuthoritativeFor: '3C4E0BA3-1EEB-4C9E-B1E5-52BC12F0E2D5',
    EdgeTypeBroaderThan: '12797109-63C1-4581-BDB4-F1816020ACBF',
    ConceptCompetitionScoring: '77777777-7777-4777-8777-777777777711',
    ConceptMembershipEligibility: '77777777-7777-4777-8777-777777777712',
    ConceptParentGovernance: '77777777-7777-4777-8777-777777777713',
    ConceptGrandparentCharter: '77777777-7777-4777-8777-777777777714',
    SourceHandbook: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01',
    SourceCharter: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02',
    SourceMemo: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03',
    ItemRulebook2026: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01',
    ItemBylawsAmendment: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02',
} as const;

describe('ConceptAuthorityResolver (pure logic — MJ #6757, Decision D17)', () => {
    const concepts: ConceptAuthorityConceptSnapshot[] = [
        { ID: EXTRA_IDS.ConceptCompetitionScoring, Name: 'Competition Scoring', AuthorityTierID: TIER.ExecutiveSOP.ID },
        { ID: EXTRA_IDS.ConceptMembershipEligibility, Name: 'Membership Eligibility', AuthorityTierID: TIER.DepartmentPractice.ID },
    ];

    it('ranks two sources with opposite authority on two concepts independently (no query-wide max flattening)', () => {
        const sourceA: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceHandbook,
            Label: 'Competition Handbook',
            DefaultAuthorityTierID: TIER.Reference.ID,
        };
        const sourceB: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceCharter,
            Label: 'Governance Charter',
            DefaultAuthorityTierID: TIER.Reference.ID,
        };

        const edges: ConceptAuthorityEdgeSnapshot[] = [
            {
                ID: 'e-1',
                SubjectKind: 'ContentSource',
                SubjectRecordID: EXTRA_IDS.SourceHandbook,
                TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Status: 'Approved',
                AuthorityTierID: TIER.BoardPolicy.ID,
            },
            {
                ID: 'e-2',
                SubjectKind: 'ContentSource',
                SubjectRecordID: EXTRA_IDS.SourceCharter,
                TargetConceptID: EXTRA_IDS.ConceptMembershipEligibility,
                Status: 'Approved',
                AuthorityTierID: TIER.Bylaws.ID,
            },
        ];

        const rankings = RankSourcesForConceptsPure({
            ConceptIDs: [EXTRA_IDS.ConceptCompetitionScoring, EXTRA_IDS.ConceptMembershipEligibility],
            Sources: [sourceA, sourceB],
            Concepts: concepts,
            Edges: edges,
            AuthorityTiers: ALL_TIERS,
        });

        expect(rankings).toHaveLength(2);

        // Concept 1 (Competition Scoring): Source A (80) outranks Source B (20)
        const scoring = rankings[0];
        expect(scoring.ConceptName).toBe('Competition Scoring');
        expect(scoring.RankedSources.map((r) => r.ContentSourceID)).toEqual([
            EXTRA_IDS.SourceHandbook,
            EXTRA_IDS.SourceCharter,
        ]);
        expect(scoring.RankedSources[0].Rank).toBe(80);
        expect(scoring.RankedSources[0].AuthorityTier).toBe('Board Policy');
        expect(scoring.RankedSources[0].QualificationLabel).toBe('Board Policy (for Competition Scoring)');
        expect(scoring.RankedSources[1].Rank).toBe(20);
        expect(scoring.RankedSources[1].ResolutionSource).toBe('SourceDefault');

        // Concept 2 (Membership Eligibility): Source B (100) outranks Source A (20)
        const eligibility = rankings[1];
        expect(eligibility.ConceptName).toBe('Membership Eligibility');
        expect(eligibility.RankedSources.map((r) => r.ContentSourceID)).toEqual([
            EXTRA_IDS.SourceCharter,
            EXTRA_IDS.SourceHandbook,
        ]);
        expect(eligibility.RankedSources[0].Rank).toBe(100);
        expect(eligibility.RankedSources[0].AuthorityTier).toBe('Bylaws');
        expect(eligibility.RankedSources[0].QualificationLabel).toBe('Bylaws (for Membership Eligibility)');
        expect(eligibility.RankedSources[1].Rank).toBe(20);
        expect(eligibility.RankedSources[1].ResolutionSource).toBe('SourceDefault');
    });

    it('D17: edge tier wins when HIGHER than source default AND when LOWER than source default', () => {
        const highDefaultSource: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceCharter,
            Label: 'Charter (Default Bylaws)',
            DefaultAuthorityTierID: TIER.Bylaws.ID, // Rank 100
        };
        const lowDefaultSource: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceHandbook,
            Label: 'Handbook (Default Reference)',
            DefaultAuthorityTierID: TIER.Reference.ID, // Rank 20
        };
        const midDefaultSource: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceMemo,
            Label: 'SOP Manual (Default Executive SOP)',
            DefaultAuthorityTierID: TIER.ExecutiveSOP.ID, // Rank 60, no edge
        };

        const edges: ConceptAuthorityEdgeSnapshot[] = [
            // Edge LOWER than source default (Reference 20 < Bylaws 100) — edge MUST win!
            {
                ID: 'e-lower',
                SubjectKind: 'ContentSource',
                SubjectRecordID: EXTRA_IDS.SourceCharter,
                TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Status: 'Approved',
                AuthorityTierID: TIER.Reference.ID,
            },
            // Edge HIGHER than source default (Board Policy 80 > Reference 20) — edge MUST win!
            {
                ID: 'e-higher',
                SubjectKind: 'ContentSource',
                SubjectRecordID: EXTRA_IDS.SourceHandbook,
                TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Status: 'Approved',
                AuthorityTierID: TIER.BoardPolicy.ID,
            },
        ];

        const demoted = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: highDefaultSource,
            Concepts: concepts,
            Edges: edges,
            AuthorityTiers: ALL_TIERS,
        });
        expect(demoted.AuthorityTier).toBe('Reference');
        expect(demoted.Rank).toBe(20);
        expect(demoted.ResolutionSource).toBe('ContentSourceEdge');
        expect(demoted.MatchedEdgeID).toBe('e-lower');

        const promoted = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: lowDefaultSource,
            Concepts: concepts,
            Edges: edges,
            AuthorityTiers: ALL_TIERS,
        });
        expect(promoted.AuthorityTier).toBe('Board Policy');
        expect(promoted.Rank).toBe(80);
        expect(promoted.ResolutionSource).toBe('ContentSourceEdge');
        expect(promoted.MatchedEdgeID).toBe('e-higher');

        // Confirm full ranking: Handbook (80) > SOP Manual (60) > Charter demoted to Reference (20)
        const [ranking] = RankSourcesForConceptsPure({
            ConceptIDs: [EXTRA_IDS.ConceptCompetitionScoring],
            Sources: [highDefaultSource, lowDefaultSource, midDefaultSource],
            Concepts: concepts,
            Edges: edges,
            AuthorityTiers: ALL_TIERS,
        });
        expect(ranking.RankedSources.map((r) => r.ContentSourceID)).toEqual([
            EXTRA_IDS.SourceHandbook,
            EXTRA_IDS.SourceMemo,
            EXTRA_IDS.SourceCharter,
        ]);
    });

    it('Finding 242: empty, inactive, or unusable edge tier ranks at source default (keeping edge label) or unranked — never uses concept AuthorityTierID', () => {
        const sourceWithDefault: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceHandbook,
            DefaultAuthorityTierID: TIER.Reference.ID, // Rank 20
        };
        const sourceWithoutDefault: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceMemo,
        };
        // Concept itself carries ExecutiveSOP (60) — must NEVER be used to rank a source (D17 / Finding 242)
        const edgeWithNullTier: ConceptAuthorityEdgeSnapshot = {
            ID: 'e-null-tier',
            SubjectKind: 'ContentSource',
            SubjectRecordID: EXTRA_IDS.SourceHandbook,
            TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Status: 'Approved',
            AuthorityTierID: null,
        };
        const edgeWithInactiveTier: ConceptAuthorityEdgeSnapshot = {
            ID: 'e-inactive-tier',
            SubjectKind: 'ContentSource',
            SubjectRecordID: EXTRA_IDS.SourceHandbook,
            TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Status: 'Approved',
            AuthorityTierID: TIER.InactiveLegacy.ID,
        };

        // Case 1: Empty (null) edge tier -> source default (Reference 20), keeps edge label
        const nullTierWithDefault = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: sourceWithDefault,
            Concepts: concepts,
            Edges: [edgeWithNullTier],
            AuthorityTiers: ALL_TIERS,
        });
        expect(nullTierWithDefault.AuthorityTier).toBe('Reference');
        expect(nullTierWithDefault.Rank).toBe(20);
        expect(nullTierWithDefault.ResolutionSource).toBe('ContentSourceEdge');
        expect(nullTierWithDefault.MatchedEdgeID).toBe('e-null-tier');
        expect(nullTierWithDefault.QualificationLabel).toBe('Reference (for Competition Scoring)');

        // Case 2: Inactive edge tier -> source default (Reference 20), keeps edge label
        const inactiveTierWithDefault = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: sourceWithDefault,
            Concepts: concepts,
            Edges: [edgeWithInactiveTier],
            AuthorityTiers: ALL_TIERS,
        });
        expect(inactiveTierWithDefault.AuthorityTier).toBe('Reference');
        expect(inactiveTierWithDefault.Rank).toBe(20);
        expect(inactiveTierWithDefault.ResolutionSource).toBe('ContentSourceEdge');
        expect(inactiveTierWithDefault.MatchedEdgeID).toBe('e-inactive-tier');
        expect(inactiveTierWithDefault.QualificationLabel).toBe('Reference (for Competition Scoring)');

        // Case 3: No source default + null or inactive edge tier -> Unranked (concept tier NOT used!)
        const nullTierNoDefault = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: sourceWithoutDefault,
            Concepts: concepts,
            Edges: [{ ...edgeWithNullTier, SubjectRecordID: EXTRA_IDS.SourceMemo }],
            AuthorityTiers: ALL_TIERS,
        });
        expect(nullTierNoDefault.ResolutionSource).toBe('Unranked');
        expect(nullTierNoDefault.AuthorityTier).toBeNull();
        expect(nullTierNoDefault.Rank).toBe(0);
    });

    it('prefers ContentItem edge over ContentSource edge at the same concept hop (even when item tier is lower)', () => {
        const source: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceHandbook,
            ContentItemID: EXTRA_IDS.ItemRulebook2026,
            DefaultAuthorityTierID: TIER.Bylaws.ID,
        };
        const edges: ConceptAuthorityEdgeSnapshot[] = [
            {
                ID: 'e-source',
                SubjectKind: 'ContentSource',
                SubjectRecordID: EXTRA_IDS.SourceHandbook,
                TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Status: 'Approved',
                AuthorityTierID: TIER.Bylaws.ID, // Rank 100
            },
            {
                ID: 'e-item',
                SubjectKind: 'ContentItem',
                SubjectRecordID: EXTRA_IDS.ItemRulebook2026,
                TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Status: 'Approved',
                AuthorityTierID: TIER.DepartmentPractice.ID, // Rank 40 — more specific document overrides source
            },
        ];

        const resolved = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: source,
            Concepts: concepts,
            Edges: edges,
            AuthorityTiers: ALL_TIERS,
        });
        expect(resolved.ResolutionSource).toBe('ContentItemEdge');
        expect(resolved.AuthorityTier).toBe('Department Practice');
        expect(resolved.Rank).toBe(40);
        expect(resolved.MatchedEdgeID).toBe('e-item');
        expect(resolved.ConceptHop).toBe(0);
    });

    it('inherits along ParentID / BroaderThan hierarchy with nearest-hop precedence and depth <= 4 cap', () => {
        // Chain: leaf -> hop1 -> hop2 -> hop3 -> hop4 -> hop5 (beyond cap)
        const chain: ConceptAuthorityConceptSnapshot[] = [
            { ID: '00000000-0000-4000-8000-000000000000', Name: 'Leaf Rule', ParentID: '00000000-0000-4000-8000-000000000001' },
            { ID: '00000000-0000-4000-8000-000000000001', Name: 'Near Parent', BroaderConceptIDs: ['00000000-0000-4000-8000-000000000002'] },
            { ID: '00000000-0000-4000-8000-000000000002', Name: 'Far Grandparent', ParentID: '00000000-0000-4000-8000-000000000003' },
            { ID: '00000000-0000-4000-8000-000000000003', Name: 'Hop 3 Ancestor', ParentID: '00000000-0000-4000-8000-000000000004' },
            { ID: '00000000-0000-4000-8000-000000000004', Name: 'Hop 4 Ancestor', ParentID: '00000000-0000-4000-8000-000000000005' },
            { ID: '00000000-0000-4000-8000-000000000005', Name: 'Hop 5 Too Far', ParentID: '00000000-0000-4000-8000-000000000000' }, // cycle back
        ];

        const source: ConceptAuthoritySourceInput = { ContentSourceID: EXTRA_IDS.SourceCharter };

        // Hop 1 (Department Practice 40) MUST beat Hop 2 (Bylaws 100)
        const nearestWins = ResolveConceptAuthorityPure({
            ConceptID: chain[0].ID,
            Source: source,
            Concepts: chain,
            Edges: [
                {
                    ID: 'e-hop1',
                    SubjectKind: 'ContentSource',
                    SubjectRecordID: EXTRA_IDS.SourceCharter,
                    TargetConceptID: chain[1].ID,
                    Status: 'Approved',
                    AuthorityTierID: TIER.DepartmentPractice.ID,
                },
                {
                    ID: 'e-hop2',
                    SubjectKind: 'ContentSource',
                    SubjectRecordID: EXTRA_IDS.SourceCharter,
                    TargetConceptID: chain[2].ID,
                    Status: 'Approved',
                    AuthorityTierID: TIER.Bylaws.ID,
                },
            ],
            AuthorityTiers: ALL_TIERS,
        });
        expect(nearestWins.ResolutionSource).toBe('InheritedContentSourceEdge');
        expect(nearestWins.ConceptHop).toBe(1);
        expect(nearestWins.AuthorityTier).toBe('Department Practice');
        expect(nearestWins.Rank).toBe(40);
        expect(nearestWins.MatchedConceptName).toBe('Near Parent');
        expect(nearestWins.QualificationLabel).toBe('Department Practice (for Leaf Rule, via Near Parent)');

        // Hop 4 is reached, Hop 5 is NOT reached (bounded depth <= 4)
        const hop4 = ResolveConceptAuthorityPure({
            ConceptID: chain[0].ID,
            Source: source,
            Concepts: chain,
            Edges: [
                {
                    ID: 'e-hop4',
                    SubjectKind: 'ContentSource',
                    SubjectRecordID: EXTRA_IDS.SourceCharter,
                    TargetConceptID: chain[4].ID,
                    Status: 'Approved',
                    AuthorityTierID: TIER.BoardPolicy.ID,
                },
            ],
            AuthorityTiers: ALL_TIERS,
        });
        expect(hop4.ConceptHop).toBe(4);
        expect(hop4.Rank).toBe(80);

        const hop5Ignored = ResolveConceptAuthorityPure({
            ConceptID: chain[0].ID,
            Source: source,
            Concepts: chain,
            Edges: [
                {
                    ID: 'e-hop5',
                    SubjectKind: 'ContentSource',
                    SubjectRecordID: EXTRA_IDS.SourceCharter,
                    TargetConceptID: chain[5].ID,
                    Status: 'Approved',
                    AuthorityTierID: TIER.Bylaws.ID,
                },
            ],
            AuthorityTiers: ALL_TIERS,
        });
        expect(hop5Ignored.ResolutionSource).toBe('Unranked');
        expect(hop5Ignored.Rank).toBe(0);
        expect(ClampAuthorityAncestorDepth(99)).toBe(MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH);
    });

    it('breaks ties at the same ancestor hop by ContentItem > ContentSource, then higher Rank', () => {
        const diamond: ConceptAuthorityConceptSnapshot[] = [
            {
                ID: 'c-child',
                Name: 'Child',
                ParentID: 'c-parent-a',
                BroaderConceptIDs: ['c-parent-b'],
            },
            { ID: 'c-parent-a', Name: 'Parent A' },
            { ID: 'c-parent-b', Name: 'Parent B' },
        ];
        const source: ConceptAuthoritySourceInput = {
            ContentSourceID: EXTRA_IDS.SourceHandbook,
            ContentItemID: EXTRA_IDS.ItemRulebook2026,
        };

        // Same hop (1): ContentItem edge (Rank 40) beats ContentSource edge (Rank 100)
        const itemBeatsSource = ResolveConceptAuthorityPure({
            ConceptID: 'c-child',
            Source: source,
            Concepts: diamond,
            Edges: [
                {
                    ID: 'e-src-a',
                    SubjectKind: 'ContentSource',
                    SubjectRecordID: EXTRA_IDS.SourceHandbook,
                    TargetConceptID: 'c-parent-a',
                    Status: 'Approved',
                    AuthorityTierID: TIER.Bylaws.ID,
                },
                {
                    ID: 'e-item-b',
                    SubjectKind: 'ContentItem',
                    SubjectRecordID: EXTRA_IDS.ItemRulebook2026,
                    TargetConceptID: 'c-parent-b',
                    Status: 'Approved',
                    AuthorityTierID: TIER.DepartmentPractice.ID,
                },
            ],
            AuthorityTiers: ALL_TIERS,
        });
        expect(itemBeatsSource.ResolutionSource).toBe('InheritedContentItemEdge');
        expect(itemBeatsSource.Rank).toBe(40);

        // Same hop (1) & same subject kind (ContentSource): higher Rank (80 > 40) wins
        const higherRankWins = ResolveConceptAuthorityPure({
            ConceptID: 'c-child',
            Source: source,
            Concepts: diamond,
            Edges: [
                {
                    ID: 'e-src-low',
                    SubjectKind: 'ContentSource',
                    SubjectRecordID: EXTRA_IDS.SourceHandbook,
                    TargetConceptID: 'c-parent-a',
                    Status: 'Approved',
                    AuthorityTierID: TIER.DepartmentPractice.ID,
                },
                {
                    ID: 'e-src-high',
                    SubjectKind: 'ContentSource',
                    SubjectRecordID: EXTRA_IDS.SourceHandbook,
                    TargetConceptID: 'c-parent-b',
                    Status: 'Approved',
                    AuthorityTierID: TIER.BoardPolicy.ID,
                },
            ],
            AuthorityTiers: ALL_TIERS,
        });
        expect(higherRankWins.AuthorityTier).toBe('Board Policy');
        expect(higherRankWins.Rank).toBe(80);
    });

    it('ignores Proposed edges by default, honors them when IncludeProposed is true, and always ignores Rejected edges & Inactive tiers', () => {
        const source: ConceptAuthoritySourceInput = { ContentSourceID: EXTRA_IDS.SourceHandbook };
        const proposedEdge: ConceptAuthorityEdgeSnapshot = {
            ID: 'e-prop',
            SubjectKind: 'ContentSource',
            SubjectRecordID: EXTRA_IDS.SourceHandbook,
            TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Status: 'Proposed',
            AuthorityTierID: TIER.BoardPolicy.ID,
        };
        const rejectedEdge: ConceptAuthorityEdgeSnapshot = {
            ID: 'e-rej',
            SubjectKind: 'ContentSource',
            SubjectRecordID: EXTRA_IDS.SourceHandbook,
            TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Status: 'Rejected',
            AuthorityTierID: TIER.Bylaws.ID,
        };

        const defaultRes = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: source,
            Concepts: concepts,
            Edges: [proposedEdge, rejectedEdge],
            AuthorityTiers: ALL_TIERS,
        });
        expect(defaultRes.ResolutionSource).toBe('Unranked');
        expect(defaultRes.Rank).toBe(0);

        const withProposed = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: source,
            Concepts: concepts,
            Edges: [proposedEdge, rejectedEdge],
            AuthorityTiers: ALL_TIERS,
            IncludeProposed: true,
        });
        expect(withProposed.AuthorityTier).toBe('Board Policy');
        expect(withProposed.Rank).toBe(80);
        expect(withProposed.MatchedEdgeID).toBe('e-prop');

        // Inactive tier never confers authority
        const inactiveEdge: ConceptAuthorityEdgeSnapshot = {
            ID: 'e-inactive',
            SubjectKind: 'ContentSource',
            SubjectRecordID: EXTRA_IDS.SourceHandbook,
            TargetConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Status: 'Approved',
            AuthorityTierID: TIER.InactiveLegacy.ID,
        };
        const noInactive = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: source,
            Concepts: [{ ID: EXTRA_IDS.ConceptCompetitionScoring, Name: 'Competition Scoring', AuthorityTierID: null }],
            Edges: [inactiveEdge],
            AuthorityTiers: ALL_TIERS,
        });
        expect(noInactive.ResolutionSource).toBe('Unranked');
        expect(noInactive.Rank).toBe(0);
    });

    it('resolves source default from GraphOverlay TargetGraphs, GraphOverlay default, and GraphType default', () => {
        const configJson = JSON.stringify({
            GraphOverlay: {
                Enabled: true,
                DefaultAuthorityTier: 'Department Practice',
                TargetGraphs: [
                    { GraphID: IDS.GraphCanon, AuthorityTier: 'Executive SOP' },
                    { GraphID: IDS.GraphNetwork, AuthorityTierID: TIER.Reference.ID },
                ],
            },
        });
        expect(ResolveAuthorityTierFromSourceConfig(configJson, IDS.GraphCanon, ALL_TIERS)?.Name).toBe('Executive SOP');
        expect(ResolveAuthorityTierFromSourceConfig(configJson, IDS.GraphNetwork, ALL_TIERS)?.Name).toBe('Reference');
        expect(ResolveAuthorityTierFromSourceConfig(configJson, '00000000-0000-4000-8000-999999999999', ALL_TIERS)?.Name).toBe('Department Practice');

        // GraphType default fallback when source has no config
        const graphTypeDefault = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: { ContentSourceID: EXTRA_IDS.SourceMemo },
            Concepts: concepts,
            Edges: [],
            AuthorityTiers: ALL_TIERS,
            GraphTypeDefaultAuthorityTierID: TIER.Reference.ID,
        });
        expect(graphTypeDefault.ResolutionSource).toBe('GraphTypeDefault');
        expect(graphTypeDefault.AuthorityTier).toBe('Reference');
        expect(graphTypeDefault.Rank).toBe(20);
        expect(FormatAuthorityQualificationLabel('Reference', 'Competition Scoring', null, 'GraphTypeDefault')).toBe(
            'Reference (source default for Competition Scoring)',
        );
    });
});

// ─── Engine-backed tests (GraphEngine FLS + RLS + CanonGraphEngine) ───────────

const sharedProvider = new FakeGraphProvider();

function specsWithContentEntities(overrides: Partial<Record<string, FakeEntityRule>> = {}): FakeEntitySpec[] {
    return [
        ...StandardEntitySpecs(overrides),
        {
            ID: EXTRA_IDS.ContentSourcesMeta,
            Name: 'MJ: Content Sources',
            NameField: 'Name',
            Fields: [{ ID: 'f-cs-cfg', Name: 'Configuration' }],
            Rule: overrides['MJ: Content Sources'],
        },
        {
            ID: EXTRA_IDS.ContentItemsMeta,
            Name: 'MJ: Content Items',
            NameField: 'Name',
            Fields: [{ ID: 'f-ci-src', Name: 'ContentSourceID' }],
            Rule: overrides['MJ: Content Items'],
        },
    ];
}

function makeAuthorityRows(overrides: Partial<Record<string, FakeRow[]>> = {}): Record<string, FakeRow[]> {
    const base = CanonMetadataRows();
    return {
        ...base,
        'MJ: Graph Types': [
            {
                ID: IDS.GraphTypeCanon,
                Name: 'Canon',
                IsCanon: true,
                Status: 'Active',
                DefaultAuthorityTierID: TIER.Reference.ID,
            },
        ],
        'MJ: Graph Authority Tiers': ALL_TIERS.map((t) => ({ ...t })),
        'MJ: Graph Edge Types': [
            ...base['MJ: Graph Edge Types'],
            {
                ID: EXTRA_IDS.EdgeTypeAuthoritativeFor,
                Name: AUTHORITATIVE_FOR_EDGE_TYPE,
                InverseName: 'HasAuthoritativeSource',
                IsDirected: true,
                DefaultWeight: 1,
                AllowStored: true,
                GraphID: null,
            },
            {
                ID: EXTRA_IDS.EdgeTypeBroaderThan,
                Name: BROADER_THAN_EDGE_TYPE,
                InverseName: 'NarrowerThan',
                IsDirected: true,
                DefaultWeight: 0.85,
                AllowStored: true,
                GraphID: null,
            },
        ],
        'MJ: Graph Concepts': [
            {
                ID: EXTRA_IDS.ConceptGrandparentCharter,
                GraphID: IDS.GraphCanon,
                Graph: 'MJ Canon',
                Name: 'Organization Charter',
                ParentID: null,
                AuthorityTierID: TIER.Bylaws.ID,
                Description: 'Top-level charter',
                Status: 'Approved',
            },
            {
                ID: EXTRA_IDS.ConceptParentGovernance,
                GraphID: IDS.GraphCanon,
                Graph: 'MJ Canon',
                Name: 'Competition Governance',
                ParentID: EXTRA_IDS.ConceptGrandparentCharter,
                AuthorityTierID: TIER.BoardPolicy.ID,
                Description: 'Parent competition governance concept',
                Status: 'Approved',
            },
            {
                ID: EXTRA_IDS.ConceptCompetitionScoring,
                GraphID: IDS.GraphCanon,
                Graph: 'MJ Canon',
                Name: 'Competition Scoring',
                ParentID: EXTRA_IDS.ConceptParentGovernance,
                AuthorityTierID: null,
                Description: 'Scoring rules for competitions',
                Status: 'Approved',
            },
            {
                ID: EXTRA_IDS.ConceptMembershipEligibility,
                GraphID: IDS.GraphCanon,
                Graph: 'MJ Canon',
                Name: 'Membership Eligibility',
                ParentID: null,
                AuthorityTierID: null,
                Description: 'Rules for member eligibility',
                Status: 'Approved',
            },
        ],
        'MJ: Content Sources': [
            {
                ID: EXTRA_IDS.SourceHandbook,
                Name: 'Competition Handbook',
                Configuration: JSON.stringify({
                    GraphOverlay: { Enabled: true, DefaultAuthorityTier: 'Reference' },
                }),
            },
            {
                ID: EXTRA_IDS.SourceCharter,
                Name: 'Governance Charter',
                Configuration: JSON.stringify({
                    GraphOverlay: { Enabled: true, DefaultAuthorityTier: 'Bylaws' },
                }),
            },
        ],
        'MJ: Content Items': [
            {
                ID: EXTRA_IDS.ItemRulebook2026,
                Name: '2026 Rulebook PDF',
                ContentSourceID: EXTRA_IDS.SourceHandbook,
                ParentID: null,
                RootParentID: EXTRA_IDS.ItemRulebook2026,
                EntityRecordDocumentID: null,
            },
        ],
        'MJ: Graph Edges': [],
        ...overrides,
    };
}

const NODE_SOURCE = (id: string) => ({
    EntityID: EXTRA_IDS.ContentSourcesMeta,
    EntityName: 'MJ: Content Sources',
    RecordID: id,
});

const NODE_ITEM = (id: string) => ({
    EntityID: EXTRA_IDS.ContentItemsMeta,
    EntityName: 'MJ: Content Items',
    RecordID: id,
});

describe('ConceptAuthorityResolver + GraphEngine + CanonGraphEngine (engine-backed)', () => {
    const analyst = MakeUser('u-analyst', ['Analyst']);
    const intern = MakeUser('u-intern', ['Intern']);

    beforeEach(async () => {
        sharedProvider.Reset(makeAuthorityRows(), specsWithContentEntities());
        await GraphEngine.Instance.Config(true, analyst, sharedProvider);
    });

    it('hydrates AuthorityTierID, AuthorityTier, and AuthorityTierRank on GraphEdgeView and hides them under FLS', async () => {
        const authEdge: FakeRow = {
            ...StoredEdge(
                IDS.GraphCanon,
                EXTRA_IDS.EdgeTypeAuthoritativeFor,
                AUTHORITATIVE_FOR_EDGE_TYPE,
                NODE_SOURCE(EXTRA_IDS.SourceHandbook),
                NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
                1.0,
            ),
            AuthorityTierID: TIER.BoardPolicy.ID,
        };
        sharedProvider.Reset(
            makeAuthorityRows({ 'MJ: Graph Edges': [authEdge] }),
            specsWithContentEntities({
                'MJ: Graph Edges': { ReadRoles: 'all', DeniedReadFieldsByRole: { Intern: ['AuthorityTierID'] } },
            }),
        );
        await GraphEngine.Instance.Config(true, analyst, sharedProvider);

        // Analyst sees hydrated AuthorityTier fields
        const analystEdges = await GraphEngine.Instance.GetEdges(
            'MJ Canon',
            NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
            { Direction: 'In', EdgeTypes: [AUTHORITATIVE_FOR_EDGE_TYPE] },
            analyst,
            sharedProvider,
        );
        expect(analystEdges).toHaveLength(1);
        expect(analystEdges[0].AuthorityTierID).toBe(TIER.BoardPolicy.ID);
        expect(analystEdges[0].AuthorityTier).toBe('Board Policy');
        expect(analystEdges[0].AuthorityTierRank).toBe(80);

        // Intern (denied AuthorityTierID by FLS) gets null — even from the Preload cache!
        const internEdges = await GraphEngine.Instance.GetEdges(
            'MJ Canon',
            NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
            { Direction: 'In', EdgeTypes: [AUTHORITATIVE_FOR_EDGE_TYPE] },
            intern,
            sharedProvider,
        );
        expect(internEdges).toHaveLength(1);
        expect(internEdges[0].AuthorityTierID).toBeNull();
        expect(internEdges[0].AuthorityTier).toBeNull();
        expect(internEdges[0].AuthorityTierRank).toBeNull();

        // Analyst + Intern in AudienceReaders also hides AuthorityTierID
        const audienceEdges = await GraphEngine.Instance.GetEdges(
            'MJ Canon',
            NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
            { Direction: 'In', EdgeTypes: [AUTHORITATIVE_FOR_EDGE_TYPE], AudienceReaders: [intern] },
            analyst,
            sharedProvider,
        );
        expect(audienceEdges).toHaveLength(1);
        expect(audienceEdges[0].AuthorityTierID).toBeNull();
        expect(audienceEdges[0].AuthorityTier).toBeNull();
        expect(audienceEdges[0].AuthorityTierRank).toBeNull();

        // ConceptAuthorityResolver with Intern (FLS-denied) never leaks Board Policy (80);
        // Finding 242: ranks at source default Reference (20) and keeps edge label (never uses concept's own tier)
        const resolvedAsIntern = await ResolveSourceAuthorityForConcept(
            {
                ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
                GraphNameOrID: 'MJ Canon',
                Provider: sharedProvider,
            },
            intern,
            sharedProvider,
        );
        expect(resolvedAsIntern.AuthorityTier).toBe('Reference');
        expect(resolvedAsIntern.Rank).toBe(20);
        expect(resolvedAsIntern.ResolutionSource).toBe('ContentSourceEdge');
        expect(resolvedAsIntern.QualificationLabel).toBe('Reference (for Competition Scoring)');
        expect(JSON.stringify(resolvedAsIntern)).not.toContain('Board Policy');
    });

    it('Finding 574: resolves the same concept first as a permitted user and then as an FLS-denied user, returning Reference the second time across both Preload and OnDemand modes', async () => {
        for (const loadMode of ['Preload', 'OnDemand'] as const) {
            const edges: FakeRow[] = [
                {
                    ...StoredEdge(
                        IDS.GraphCanon,
                        EXTRA_IDS.EdgeTypeAuthoritativeFor,
                        AUTHORITATIVE_FOR_EDGE_TYPE,
                        NODE_SOURCE(EXTRA_IDS.SourceHandbook),
                        NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
                        1.0,
                    ),
                    AuthorityTierID: TIER.BoardPolicy.ID,
                },
            ];
            const specs = specsWithContentEntities({
                'MJ: Graph Edges': { ReadRoles: 'all', DeniedReadFieldsByRole: { Intern: ['AuthorityTierID'] } },
            });
            const rows = makeAuthorityRows({ 'MJ: Graph Edges': edges });
            rows['MJ: Graphs'] = rows['MJ: Graphs'].map((g) =>
                g.ID === IDS.GraphCanon ? { ...g, LoadMode: loadMode } : g,
            );
            sharedProvider.Reset(rows, specs);
            await GraphEngine.Instance.Config(true, analyst, sharedProvider);

            // 1. Permitted user resolves first -> receives Board Policy (80)
            const asPermitted = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                {
                    ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                    Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
                    GraphNameOrID: 'MJ Canon',
                    Provider: sharedProvider,
                },
                analyst,
                sharedProvider,
            );
            expect(asPermitted.AuthorityTier).toBe('Board Policy');
            expect(asPermitted.Rank).toBe(80);
            expect(asPermitted.ResolutionSource).toBe('ContentSourceEdge');

            // 2. Denied user resolves the exact same concept immediately after -> MUST receive Reference (20), never Board Policy
            const asDenied = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                {
                    ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                    Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
                    GraphNameOrID: 'MJ Canon',
                    Provider: sharedProvider,
                },
                intern,
                sharedProvider,
            );
            expect(asDenied.AuthorityTier).toBe('Reference');
            expect(asDenied.Rank).toBe(20);
            expect(asDenied.ResolutionSource).toBe('ContentSourceEdge');
            expect(asDenied.QualificationLabel).toBe('Reference (for Competition Scoring)');
            expect(JSON.stringify(asDenied)).not.toContain('Board Policy');

            // 3. Permitted user resolves again -> still receives Board Policy (80)
            const asPermittedAgain = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                {
                    ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                    Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
                    GraphNameOrID: 'MJ Canon',
                    Provider: sharedProvider,
                },
                analyst,
                sharedProvider,
            );
            expect(asPermittedAgain.AuthorityTier).toBe('Board Policy');
            expect(asPermittedAgain.Rank).toBe(80);
        }
    });

    it('CanonGraphEngine.RankSourcesForConcepts enforces D17 (edge wins higher AND lower) and hydrates ContentSource config', async () => {
        // SourceCharter default = Bylaws (100), but edge on Competition Scoring sets Reference (20) -> edge wins!
        // SourceHandbook default = Reference (20), but edge on Competition Scoring sets Board Policy (80) -> edge wins!
        // On Membership Eligibility: no edges -> SourceCharter keeps Bylaws (100), SourceHandbook keeps Reference (20).
        const edges: FakeRow[] = [
            {
                ...StoredEdge(
                    IDS.GraphCanon,
                    EXTRA_IDS.EdgeTypeAuthoritativeFor,
                    AUTHORITATIVE_FOR_EDGE_TYPE,
                    NODE_SOURCE(EXTRA_IDS.SourceCharter),
                    NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
                    1.0,
                ),
                AuthorityTierID: TIER.Reference.ID,
            },
            {
                ...StoredEdge(
                    IDS.GraphCanon,
                    EXTRA_IDS.EdgeTypeAuthoritativeFor,
                    AUTHORITATIVE_FOR_EDGE_TYPE,
                    NODE_SOURCE(EXTRA_IDS.SourceHandbook),
                    NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
                    1.0,
                ),
                AuthorityTierID: TIER.BoardPolicy.ID,
            },
        ];
        sharedProvider.Reset(makeAuthorityRows({ 'MJ: Graph Edges': edges }), specsWithContentEntities());
        await GraphEngine.Instance.Config(true, analyst, sharedProvider);

        const rankings = await CanonGraphEngine.Instance.RankSourcesForConcepts(
            {
                ConceptIDs: [EXTRA_IDS.ConceptCompetitionScoring, EXTRA_IDS.ConceptMembershipEligibility],
                Sources: [
                    { ContentSourceID: EXTRA_IDS.SourceCharter, Label: 'Charter' },
                    { ContentSourceID: EXTRA_IDS.SourceHandbook, Label: 'Handbook' },
                ],
                GraphNameOrID: 'MJ Canon',
                Provider: sharedProvider,
            },
            analyst,
            sharedProvider,
        );

        expect(rankings).toHaveLength(2);
        // Competition Scoring: Handbook (80) > Charter (20, demoted from Bylaws 100 by edge!)
        expect(rankings[0].RankedSources.map((r) => r.Label)).toEqual(['Handbook', 'Charter']);
        expect(rankings[0].RankedSources[0].Rank).toBe(80);
        expect(rankings[0].RankedSources[0].QualificationLabel).toBe('Board Policy (for Competition Scoring)');
        expect(rankings[0].RankedSources[1].Rank).toBe(20);
        expect(rankings[0].RankedSources[1].QualificationLabel).toBe('Reference (for Competition Scoring)');

        // Membership Eligibility: Charter (100, default) > Handbook (20, default)
        expect(rankings[1].RankedSources.map((r) => r.Label)).toEqual(['Charter', 'Handbook']);
        expect(rankings[1].RankedSources[0].Rank).toBe(100);
        expect(rankings[1].RankedSources[1].Rank).toBe(20);
    });

    it('resolves ContentItem edges, inherits along visible ParentID ancestors, and blocks inheritance through hidden ancestors', async () => {
        const edges: FakeRow[] = [
            {
                ...StoredEdge(
                    IDS.GraphCanon,
                    EXTRA_IDS.EdgeTypeAuthoritativeFor,
                    AUTHORITATIVE_FOR_EDGE_TYPE,
                    NODE_SOURCE(EXTRA_IDS.SourceHandbook),
                    NODE.Concept(EXTRA_IDS.ConceptGrandparentCharter),
                    1.0,
                ),
                AuthorityTierID: TIER.Bylaws.ID,
            },
            {
                ...StoredEdge(
                    IDS.GraphCanon,
                    EXTRA_IDS.EdgeTypeAuthoritativeFor,
                    AUTHORITATIVE_FOR_EDGE_TYPE,
                    NODE_ITEM(EXTRA_IDS.ItemRulebook2026),
                    NODE.Concept(EXTRA_IDS.ConceptParentGovernance),
                    1.0,
                ),
                AuthorityTierID: TIER.ExecutiveSOP.ID,
            },
        ];
        sharedProvider.Reset(makeAuthorityRows({ 'MJ: Graph Edges': edges }), specsWithContentEntities());
        await GraphEngine.Instance.Config(true, analyst, sharedProvider);

        // Analyst sees both ParentGovernance (hop 1, ContentItem -> Executive SOP 60) and GrandparentCharter (hop 2, Bylaws 100).
        // Nearest hop (1) wins! Also tests automatic ContentSourceID resolution from ContentItemID.
        const asAnalyst = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
            {
                ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Source: { ContentItemID: EXTRA_IDS.ItemRulebook2026 },
                GraphNameOrID: 'MJ Canon',
                Provider: sharedProvider,
            },
            analyst,
            sharedProvider,
        );
        expect(asAnalyst.ResolutionSource).toBe('InheritedContentItemEdge');
        expect(asAnalyst.ConceptHop).toBe(1);
        expect(asAnalyst.AuthorityTier).toBe('Executive SOP');
        expect(asAnalyst.Rank).toBe(60);
        expect(asAnalyst.ContentSourceID).toBe(EXTRA_IDS.SourceHandbook);

        // Hide ParentGovernance from intern via RLS: intern cannot cross the hidden parent to reach GrandparentCharter either!
        sharedProvider.HiddenFor[intern.ID] = [`MJ: Graph Concepts|${EXTRA_IDS.ConceptParentGovernance}`];
        const asIntern = await RankSourcesForConcepts(
            {
                ConceptIDs: [EXTRA_IDS.ConceptCompetitionScoring],
                Sources: [{ ContentItemID: EXTRA_IDS.ItemRulebook2026 }],
                GraphNameOrID: 'MJ Canon',
                Provider: sharedProvider,
            },
            intern,
            sharedProvider,
        );
        expect(asIntern).toHaveLength(1);
        expect(asIntern[0].RankedSources[0].ResolutionSource).toBe('SourceDefault');
        expect(asIntern[0].RankedSources[0].AuthorityTier).toBe('Reference');
        expect(asIntern[0].RankedSources[0].Rank).toBe(20);
    });

    it('Findings 240, 243, 244, 253: batches GetEdgesForNodes, logs unknown graph, reports AncestorDepthClamped, and honors AsOfDate', async () => {
        // Finding 244: AncestorDepthClamped flag surfaced when requested > MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH
        const clamped = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
            Concepts: [{ ID: EXTRA_IDS.ConceptCompetitionScoring, Name: 'Competition Scoring' }],
            Edges: [],
            AuthorityTiers: ALL_TIERS,
            MaxAncestorDepth: 10,
        });
        expect(clamped.AncestorDepthClamped).toBe(true);
        expect(clamped.EffectiveMaxAncestorDepth).toBe(MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH);

        const unclamped = ResolveConceptAuthorityPure({
            ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
            Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
            Concepts: [{ ID: EXTRA_IDS.ConceptCompetitionScoring, Name: 'Competition Scoring' }],
            Edges: [],
            AuthorityTiers: ALL_TIERS,
            MaxAncestorDepth: 2,
        });
        expect(unclamped.AncestorDepthClamped).toBeUndefined();
        expect(unclamped.EffectiveMaxAncestorDepth).toBeUndefined();

        // Finding 240: RankSourcesForConcepts batches edge queries via GetEdgesForNodes (never N per-concept GetEdges calls)
        const batchSpy = vi.spyOn(GraphEngine.Instance, 'GetEdgesForNodes');
        const singleSpy = vi.spyOn(GraphEngine.Instance, 'GetEdges');
        const rankings = await RankSourcesForConcepts(
            {
                ConceptIDs: [EXTRA_IDS.ConceptCompetitionScoring, EXTRA_IDS.ConceptMembershipEligibility],
                Sources: [{ ContentSourceID: EXTRA_IDS.SourceHandbook }],
                GraphNameOrID: 'MJ Canon',
                MaxAncestorDepth: 9,
                Provider: sharedProvider,
            },
            analyst,
            sharedProvider,
        );
        expect(rankings).toHaveLength(2);
        expect(rankings[0].AncestorDepthClamped).toBe(true);
        expect(rankings[0].EffectiveMaxAncestorDepth).toBe(MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH);
        // Finding 311: exact batch call count = hops + 1 (3 ancestor-frontier hops + 1 AuthoritativeFor read)
        expect(batchSpy).toHaveBeenCalledTimes(4);
        expect(singleSpy).not.toHaveBeenCalled();

        // Finding 243: unknown graph logs via LogError and returns unranked
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const unknownGraphRes = await ResolveSourceAuthorityForConcept(
            {
                ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
                GraphNameOrID: 'No Such Graph',
                Provider: sharedProvider,
            },
            analyst,
            sharedProvider,
        );
        expect(unknownGraphRes.ResolutionSource).toBe('Unranked');
        expect(errSpy).toHaveBeenCalled();
        errSpy.mockRestore();

        // Finding 253: AsOfDate controls whether expired ancestor/target concept is visible during authority resolution
        const rows = makeAuthorityRows({
            'MJ: Graph Concepts': [
                {
                    ID: EXTRA_IDS.ConceptParentGovernance,
                    GraphID: IDS.GraphCanon,
                    Graph: 'MJ Canon',
                    Name: '2024 Governance Policy',
                    ParentID: null,
                    AuthorityTierID: null,
                    Description: 'Expired in 2025',
                    Status: 'Approved',
                    EffectiveFrom: new Date('2024-01-01T00:00:00Z'),
                    EffectiveTo: new Date('2024-12-31T23:59:59Z'),
                },
                {
                    ID: EXTRA_IDS.ConceptCompetitionScoring,
                    GraphID: IDS.GraphCanon,
                    Graph: 'MJ Canon',
                    Name: 'Competition Scoring',
                    ParentID: EXTRA_IDS.ConceptParentGovernance,
                    AuthorityTierID: null,
                    Description: 'Active concept with expired parent',
                    Status: 'Approved',
                    EffectiveFrom: null,
                    EffectiveTo: null,
                },
            ],
            'MJ: Graph Edges': [
                {
                    ...StoredEdge(
                        IDS.GraphCanon,
                        EXTRA_IDS.EdgeTypeAuthoritativeFor,
                        AUTHORITATIVE_FOR_EDGE_TYPE,
                        NODE_SOURCE(EXTRA_IDS.SourceHandbook),
                        NODE.Concept(EXTRA_IDS.ConceptParentGovernance),
                        1.0,
                    ),
                    AuthorityTierID: TIER.Bylaws.ID,
                },
            ],
        });
        sharedProvider.Reset(
            rows,
            specsWithContentEntities().map((s) =>
                s.Name === 'MJ: Graph Concepts'
                    ? {
                          ...s,
                          Fields: [
                              ...(s.Fields ?? []),
                              { ID: 'f-ef', Name: 'EffectiveFrom' },
                              { ID: 'f-et', Name: 'EffectiveTo' },
                          ],
                      }
                    : s,
            ),
        );
        await GraphEngine.Instance.Config(true, analyst, sharedProvider);

        // Today: expired parent is filtered out -> falls back to source default (Reference 20)
        const todayAuth = await ResolveSourceAuthorityForConcept(
            {
                ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
                GraphNameOrID: 'MJ Canon',
                Provider: sharedProvider,
            },
            analyst,
            sharedProvider,
        );
        expect(todayAuth.AuthorityTier).toBe('Reference');
        expect(todayAuth.Rank).toBe(20);

        // Historical 2024-06-15: parent is effective -> inherits Bylaws (100)
        const pastAuth = await ResolveSourceAuthorityForConcept(
            {
                ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
                GraphNameOrID: 'MJ Canon',
                AsOfDate: '2024-06-15',
                Provider: sharedProvider,
            },
            analyst,
            sharedProvider,
        );
        expect(pastAuth.AuthorityTier).toBe('Bylaws');
        expect(pastAuth.Rank).toBe(100);
        expect(pastAuth.ResolutionSource).toBe('InheritedContentSourceEdge');
    });

    it('Finding 311: pushes EdgeTypeID into SQL WHERE and paginates OnDemand stored edges past 1,000 rows without dropping authority edges', async () => {
        // Put MJ Canon into OnDemand mode so readStoredEdgesAsPrincipals is exercised directly.
        const onDemandRows = makeAuthorityRows();
        onDemandRows['MJ: Graphs'] = onDemandRows['MJ: Graphs'].map((g) =>
            g.ID === IDS.GraphCanon ? { ...g, LoadMode: 'OnDemand' } : g,
        );

        const bulkEdges: FakeRow[] = [];
        // 1. Add 1,050 unrelated Describes edges on the frontier (must be filtered out in SQL via EdgeTypeID IN (...))
        for (let i = 1; i <= 1050; i++) {
            const hex = String(i).padStart(12, '0');
            bulkEdges.push(
                StoredEdge(
                    IDS.GraphCanon,
                    IDS.EdgeTypeDescribes,
                    'Describes',
                    NODE.Entity(IDS.Accounts),
                    NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
                    0.5,
                    'Approved',
                    `00000001-0000-4000-8000-${hex}`,
                ),
            );
        }
        // 2. Add 1,050 filler AuthoritativeFor edges from another source sorting BEFORE our target edge,
        //    plus our target edge at row 1,051 (past the 1,000-row page size — requires pagination!).
        for (let i = 1; i <= 1050; i++) {
            const hex = String(i).padStart(12, '0');
            bulkEdges.push({
                ...StoredEdge(
                    IDS.GraphCanon,
                    EXTRA_IDS.EdgeTypeAuthoritativeFor,
                    AUTHORITATIVE_FOR_EDGE_TYPE,
                    NODE_SOURCE(EXTRA_IDS.SourceCharter),
                    NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
                    1.0,
                    'Approved',
                    `00000002-0000-4000-8000-${hex}`,
                ),
                AuthorityTierID: TIER.Reference.ID,
            });
        }
        bulkEdges.push({
            ...StoredEdge(
                IDS.GraphCanon,
                EXTRA_IDS.EdgeTypeAuthoritativeFor,
                AUTHORITATIVE_FOR_EDGE_TYPE,
                NODE_SOURCE(EXTRA_IDS.SourceHandbook),
                NODE.Concept(EXTRA_IDS.ConceptCompetitionScoring),
                1.0,
                'Approved',
                'ffffffff-ffff-4fff-8fff-ffffffffffff',
            ),
            AuthorityTierID: TIER.Bylaws.ID,
        });

        onDemandRows['MJ: Graph Edges'] = bulkEdges;
        sharedProvider.Reset(onDemandRows, specsWithContentEntities());
        await GraphEngine.Instance.Config(true, analyst, sharedProvider);
        sharedProvider.ReadLog = [];

        const resolved = await ResolveSourceAuthorityForConcept(
            {
                ConceptID: EXTRA_IDS.ConceptCompetitionScoring,
                Source: { ContentSourceID: EXTRA_IDS.SourceHandbook },
                GraphNameOrID: 'MJ Canon',
                MaxAncestorDepth: 0,
                Provider: sharedProvider,
            },
            analyst,
            sharedProvider,
        );

        // Edge at row 1,051 MUST be found via pagination (never silently dropped past 1,000 rows)
        expect(resolved.ResolutionSource).toBe('ContentSourceEdge');
        expect(resolved.AuthorityTier).toBe('Bylaws');
        expect(resolved.Rank).toBe(100);

        // Verify EdgeTypeID pushdown in SQL WHERE AND 2 paginated reads (page 1 = 1000 rows, page 2 = 51 rows)
        const edgeReads = sharedProvider.ReadsOf('MJ: Graph Edges');
        expect(edgeReads).toHaveLength(2);
        expect(edgeReads.every((r) => r.Filter.includes('[EdgeTypeID] IN'))).toBe(true);
        expect(edgeReads.every((r) => r.Filter.includes(EXTRA_IDS.EdgeTypeAuthoritativeFor))).toBe(true);
    });
});
