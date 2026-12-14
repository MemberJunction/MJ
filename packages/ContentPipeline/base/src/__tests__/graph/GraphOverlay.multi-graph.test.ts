import { describe, expect, it } from 'vitest';
import {
    FinalizeGraphOverlayConfig,
    GraphAuthorityTierDescriptor,
    GraphOverlayMetadata,
    GraphTypeDescriptor,
    MergeGraphOverlayConfig,
    ResolveGraphOverlayConfig,
    ResolveTargetGraphConfigs,
    UnknownAuthorityTierError,
} from '../../graph/GraphOverlay.types.js';

const GRAPH_A_UPPER = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const GRAPH_A_LOWER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GRAPH_B = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
const GRAPH_C = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC';

const TIERS: GraphAuthorityTierDescriptor[] = [
    { ID: 'TIER-BYLAWS', Name: 'Bylaws', Rank: 100 },
    { ID: 'TIER-SOP', Name: 'Executive SOP', Rank: 60 },
    { ID: 'TIER-REF', Name: 'Reference', Rank: 20 },
];

const CANON_TYPE: GraphTypeDescriptor = {
    ID: 'GT-CANON',
    Name: 'Canon',
    IsCanon: true,
    Rank: 10,
    DefaultAuthorityTierID: 'TIER-SOP',
    DefaultConceptTaxonomyMode: 'propose-only',
    DefaultGroundingMode: 'full-canon',
};

const KNOWLEDGE_TYPE: GraphTypeDescriptor = {
    ID: 'GT-KNOWLEDGE',
    Name: 'Knowledge',
    IsCanon: false,
    Rank: 20,
    DefaultAuthorityTierID: 'TIER-REF',
    DefaultConceptTaxonomyMode: 'auto-grow',
    DefaultGroundingMode: 'none',
};

describe('GraphOverlay.types multi-graph resolution (Slice 1b.3 / D60)', () => {
    it('places ContentSource.GraphID first and deduplicates case-insensitively via UUIDsEqual while preserving overrides', () => {
        const merged = MergeGraphOverlayConfig(GRAPH_A_UPPER, {
            GraphOverlay: {
                Enabled: true,
                TargetGraphs: [
                    { GraphID: GRAPH_B, ConceptTaxonomyMode: 'constrained', AuthorityTier: 'Reference' },
                    { GraphID: GRAPH_A_LOWER, AuthorityTier: 'Bylaws', GroundingMode: 'full-canon' },
                    { GraphID: GRAPH_B.toLowerCase(), ConceptTaxonomyMode: 'auto-grow' }, // duplicate of GRAPH_B
                    { GraphID: GRAPH_C, MaxNewConceptsPerRun: 5 },
                ],
            },
        });

        const metadataByGraph = new Map<string, GraphOverlayMetadata>([
            [GRAPH_A_LOWER, { GraphType: CANON_TYPE, AuthorityTiers: TIERS }],
            [GRAPH_B, { GraphType: KNOWLEDGE_TYPE, AuthorityTiers: TIERS }],
            [GRAPH_C, { GraphType: KNOWLEDGE_TYPE, AuthorityTiers: TIERS }],
        ]);

        const targets = ResolveTargetGraphConfigs(GRAPH_A_UPPER, merged, metadataByGraph, TIERS);
        expect(targets.map((t) => t.GraphID)).toEqual([GRAPH_A_UPPER, GRAPH_B, GRAPH_C]);

        // Primary graph (A) kept its matching per-target overrides from TargetGraphs + Canon GraphType defaults
        expect(targets[0].AuthorityTier).toBe('Bylaws');
        expect(targets[0].AuthorityTierID).toBe('TIER-BYLAWS');
        expect(targets[0].IsCanon).toBe(true);
        expect(targets[0].ConceptTaxonomyMode).toBe('propose-only');
        expect(targets[0].GroundingMode).toBe('full-canon');

        // Second graph (B) kept first occurrence's overrides (duplicate ignored)
        expect(targets[1].ConceptTaxonomyMode).toBe('constrained');
        expect(targets[1].AuthorityTier).toBe('Reference');
        expect(targets[1].IsCanon).toBe(false);
        expect(targets[1].GroundingMode).toBe('none');

        // Third graph (C) inherited Knowledge defaults + its own MaxNewConceptsPerRun
        expect(targets[2].AuthorityTier).toBe('Reference');
        expect(targets[2].ConceptTaxonomyMode).toBe('auto-grow');
        expect(targets[2].MaxNewConceptsPerRun).toBe(5);
    });

    it('ensures explicit Enabled: false ALWAYS wins over GraphID and TargetGraphs', () => {
        const disabledViaEnabled = ResolveGraphOverlayConfig(GRAPH_A_UPPER, {
            GraphOverlay: {
                Enabled: false,
                TargetGraphs: [{ GraphID: GRAPH_A_UPPER }, { GraphID: GRAPH_B }],
            },
        });
        expect(disabledViaEnabled.Enabled).toBe(false);
        expect(disabledViaEnabled.EnableGraphOverlay).toBe(false);
        expect(disabledViaEnabled.TargetGraphs.every((t) => t.EnableGraphOverlay === false)).toBe(true);
    });

    it('defaults Enabled to false when omitted and rejects legacy/invalid enablement shapes (Finding 141 / D58)', () => {
        const empty = ResolveGraphOverlayConfig(null, {});
        expect(empty.Enabled).toBe(false);
        expect(empty.EnableGraphOverlay).toBe(false);
        expect(empty.TargetGraphs).toEqual([]);

        const graphIDOnly = ResolveGraphOverlayConfig(GRAPH_A_UPPER, {});
        expect(graphIDOnly.Enabled).toBe(false);
        expect(graphIDOnly.EnableGraphOverlay).toBe(false);
        expect(graphIDOnly.GraphID).toBe(GRAPH_A_UPPER);
        expect(graphIDOnly.TargetGraphs.every((t) => t.EnableGraphOverlay === false)).toBe(true);

        const targetsOnly = ResolveGraphOverlayConfig(null, {
            GraphOverlay: {
                TargetGraphs: [{ GraphID: GRAPH_A_UPPER }, { GraphID: GRAPH_B }],
            },
        });
        expect(targetsOnly.Enabled).toBe(false);

        // Finding 141: string "true", legacy EnableGraphOverlay, top-level EnableGraphOverlay, and Options.GraphOverlay are ALL off!
        expect(ResolveGraphOverlayConfig(GRAPH_A_UPPER, { GraphOverlay: { Enabled: 'true' } }).Enabled).toBe(false);
        expect(ResolveGraphOverlayConfig(GRAPH_A_UPPER, { GraphOverlay: { EnableGraphOverlay: true } }).Enabled).toBe(false);
        expect(ResolveGraphOverlayConfig(GRAPH_A_UPPER, { EnableGraphOverlay: true }).Enabled).toBe(false);
        expect(ResolveGraphOverlayConfig(GRAPH_A_UPPER, { Options: { GraphOverlay: { Enabled: true } } }).Enabled).toBe(false);
    });

    it('ignores legacy EnableGraphOverlay even when combined with Enabled (Finding 141)', () => {
        const enabledFalseWins = ResolveGraphOverlayConfig(GRAPH_A_UPPER, {
            GraphOverlay: {
                Enabled: false,
                EnableGraphOverlay: true,
                GraphID: GRAPH_A_UPPER,
            },
        });
        expect(enabledFalseWins.Enabled).toBe(false);
        expect(enabledFalseWins.EnableGraphOverlay).toBe(false);

        const enabledTrueWins = ResolveGraphOverlayConfig(GRAPH_A_UPPER, {
            GraphOverlay: {
                Enabled: true,
                EnableGraphOverlay: false,
                GraphID: GRAPH_A_UPPER,
            },
        });
        expect(enabledTrueWins.Enabled).toBe(true);
        expect(enabledTrueWins.EnableGraphOverlay).toBe(true);
    });

    it('supports per-target overrides for AuthorityTierID, ConceptMatchThreshold, and explicit null clears', () => {
        const merged = MergeGraphOverlayConfig(GRAPH_A_UPPER, {
            GraphOverlay: {
                Enabled: true,
                AuthorityTier: 'Bylaws',
                ConceptMatchThreshold: 0.85,
                TargetGraphs: [
                    { GraphID: GRAPH_A_UPPER, ConceptMatchThreshold: 0.92 },
                    { GraphID: GRAPH_B, AuthorityTierID: null, ConceptMatchThreshold: 0.65, GroundingMode: 'schema-and-queries' },
                ],
            },
        });

        const targets = ResolveTargetGraphConfigs(
            GRAPH_A_UPPER,
            merged,
            {
                [GRAPH_A_UPPER]: { GraphType: CANON_TYPE, AuthorityTiers: TIERS },
                [GRAPH_B]: { GraphType: KNOWLEDGE_TYPE, AuthorityTiers: TIERS },
            },
            TIERS,
        );

        expect(targets).toHaveLength(2);
        expect(targets[0].AuthorityTier).toBe('Bylaws');
        expect(targets[0].ConceptMatchThreshold).toBe(0.92);
        // Target B cleared AuthorityTierID: null so it falls back to Knowledge GraphType default (Reference)
        expect(targets[1].AuthorityTier).toBe('Reference');
        expect(targets[1].AuthorityTierID).toBe('TIER-REF');
        expect(targets[1].ConceptMatchThreshold).toBe(0.65);
        expect(targets[1].GroundingMode).toBe('schema-and-queries');
    });

    it('throws UnknownAuthorityTierError when a target names a tier that does not exist', () => {
        const merged = MergeGraphOverlayConfig(GRAPH_A_UPPER, {
            GraphOverlay: {
                Enabled: true,
                TargetGraphs: [
                    { GraphID: GRAPH_A_UPPER, AuthorityTier: 'Bylaws' },
                    { GraphID: GRAPH_B, AuthorityTier: 'NotARealTier' },
                ],
            },
        });

        expect(() => ResolveTargetGraphConfigs(GRAPH_A_UPPER, merged, undefined, TIERS)).toThrow(UnknownAuthorityTierError);
    });

    it('populates TargetGraphs on FinalizeGraphOverlayConfig without circular references (JSON-serializable)', () => {
        const merged = MergeGraphOverlayConfig(GRAPH_A_UPPER, {
            GraphOverlay: {
                Enabled: true,
                TargetGraphs: [{ GraphID: GRAPH_A_UPPER }, { GraphID: GRAPH_B }],
            },
        });
        const finalized = FinalizeGraphOverlayConfig(merged, { GraphType: CANON_TYPE, AuthorityTiers: TIERS });
        expect(finalized.TargetGraphs).toHaveLength(2);
        expect(finalized.TargetGraphs[0].TargetGraphs).toEqual([]);
        expect(finalized.TargetGraphs[1].TargetGraphs).toEqual([]);
        expect(() => JSON.stringify(finalized)).not.toThrow();
    });
});
