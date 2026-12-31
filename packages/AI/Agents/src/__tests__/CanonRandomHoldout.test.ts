import { describe, expect, it } from 'vitest';
import {
    ApplyRandomHoldout,
    ComputeRandomHoldoutBucket,
    DEFAULT_RANDOM_HOLDOUT_ENABLED,
    DEFAULT_RANDOM_HOLDOUT_RATE,
    IsD34ProtectedConcept,
    ShouldApplyRandomHoldoutForClass,
    ValidateConfigRandomHoldoutRate,
    type CanonHoldoutConceptCandidate,
} from '../canon/CanonRandomHoldout';
import { CANON_CONTEXT_SETTING_KEYS, DEFAULT_CANON_CONTEXT_CONFIG } from '../canon/CanonContextConfig';
import {
    AssembleCanonContextPrompt,
    FormatConceptCitationToken,
    FormatStructuralNodeCitationToken,
    ResolveCanonContextBudget,
} from '../canon/CanonContextFormatting';
import type { CanonResolvedConceptItem, CanonStructuralEdgeItem, CanonStructuralNodeItem } from '../canon/canon-context-resolver.types';

const POLICY_ID = '70000000-0000-4000-8000-000000000001';
const METRIC_A_ID = '70000000-0000-4000-8000-000000000002';
const METRIC_B_ID = '70000000-0000-4000-8000-000000000003';
const PROV_POLICY_ID = '70000000-0000-4000-8000-000000000004';
const AI_POLICY_ID = '70000000-0000-4000-8000-000000000005';
const RUN_ID = '80000000-0000-4000-8000-000000000001';

function makeConcept(overrides: Partial<CanonHoldoutConceptCandidate> & { ConceptID: string }): CanonHoldoutConceptCandidate {
    return {
        ConceptType: 'Metric',
        Status: 'Approved',
        ApprovalMode: 'Person',
        ...overrides,
    };
}

function makeResolvedConcept(overrides: Partial<CanonResolvedConceptItem> & { ConceptID: string; Name: string }): CanonResolvedConceptItem {
    return {
        ConceptType: 'Metric',
        Description: `${overrides.Name} definition`,
        Specification: null,
        Synonyms: [],
        Status: 'Approved',
        AuthorityTier: 'Standard',
        AuthorityRank: 50,
        GraphID: '11111111-1111-4111-8111-111111111111',
        GraphName: 'Finance Canon',
        Score: 0.9,
        CitationToken: FormatConceptCitationToken(overrides.ConceptID, overrides.Name),
        VisibilityOutcome: 'Allowed',
        OriginRoute: 'Semantic',
        EffectiveFrom: null,
        EffectiveTo: null,
        IsConstraintPolicy: false,
        ApprovalMode: 'Person',
        ...overrides,
    };
}

describe('CanonRandomHoldout (Slice 5.5 / D34)', () => {
    it('ships OFF by default in both module defaults and CanonContextConfig', () => {
        expect(DEFAULT_RANDOM_HOLDOUT_ENABLED).toBe(false);
        expect(DEFAULT_RANDOM_HOLDOUT_RATE).toBe(0.0);
        expect(DEFAULT_CANON_CONTEXT_CONFIG.RandomHoldoutEnabled).toBe(false);
        expect(DEFAULT_CANON_CONTEXT_CONFIG.RandomHoldoutRate).toBe(0.0);
        expect(CANON_CONTEXT_SETTING_KEYS.RandomHoldoutEnabled).toBe('canon.randomHoldout.enabled');
        expect(CANON_CONTEXT_SETTING_KEYS.RandomHoldoutRate).toBe('canon.randomHoldout.rate');
    });

    it('Findings 597 & 1174 / D38: validates host config random holdout rate in [0, 1] without silently clamping values > 0.5', () => {
        expect(ValidateConfigRandomHoldoutRate(undefined)).toBe(0);
        expect(ValidateConfigRandomHoldoutRate(-0.2)).toBe(0);
        expect(ValidateConfigRandomHoldoutRate(0.25)).toBe(0.25);
        expect(ValidateConfigRandomHoldoutRate(0.75)).toBe(0.75);
        expect(ValidateConfigRandomHoldoutRate(1.0)).toBe(1.0);
        expect(ValidateConfigRandomHoldoutRate(1.5)).toBe(0);
    });

    it('Finding 1172: returns deterministic HoldoutArm and HoldoutBucket on both arms including empty concept lists', () => {
        const bucket = ComputeRandomHoldoutBucket(RUN_ID, 'revenue-qa');
        expect(bucket).toBeGreaterThanOrEqual(0);
        expect(bucket).toBeLessThan(1);
        expect(ComputeRandomHoldoutBucket(RUN_ID, 'revenue-qa')).toBe(bucket);

        const emptyHeldOut = ApplyRandomHoldout([], {
            Enabled: true,
            HoldoutRate: 1.0,
            RunID: RUN_ID,
            DecisionClass: 'revenue-qa',
        });
        expect(emptyHeldOut.HoldoutApplied).toBe(true);
        expect(emptyHeldOut.HoldoutArm).toBe('Holdout');
        expect(emptyHeldOut.HoldoutBucket).toBe(bucket);

        const emptyControl = ApplyRandomHoldout([], {
            Enabled: true,
            HoldoutRate: 0.0,
            RunID: RUN_ID,
            DecisionClass: 'revenue-qa',
        });
        expect(emptyControl.HoldoutApplied).toBe(false);
        expect(emptyControl.HoldoutArm).toBe('Control');
        expect(emptyControl.HoldoutBucket).toBe(bucket);
    });

    it('returns all concepts untouched when disabled (even if HoldoutRate = 1.0)', () => {
        const concepts = [
            makeConcept({ ConceptID: METRIC_A_ID }),
            makeConcept({ ConceptID: METRIC_B_ID }),
        ];
        const res = ApplyRandomHoldout(concepts, {
            Enabled: false,
            HoldoutRate: 1.0,
            RunID: RUN_ID,
            DecisionClass: 'revenue-qa',
        });

        expect(res.HoldoutApplied).toBe(false);
        expect(res.HoldoutArm).toBeNull();
        expect(res.HoldoutBucket).toBeNull();
        expect(res.KeptConcepts).toHaveLength(2);
        expect(res.WithheldConceptIDs).toEqual([]);
        expect(res.ProtectedFromHoldoutIDs).toEqual([]);
    });

    it('identifies ONLY Approved + Person + Policy (case-insensitive) as D34-protected', () => {
        expect(
            IsD34ProtectedConcept({ ConceptID: POLICY_ID, ConceptType: 'Policy', Status: 'Approved', ApprovalMode: 'Person' }),
        ).toBe(true);
        expect(
            IsD34ProtectedConcept({ ConceptID: POLICY_ID, ConceptType: '  pOlIcY  ', Status: 'Approved', ApprovalMode: 'Person' }),
        ).toBe(true);
        // Non-Policy concept
        expect(
            IsD34ProtectedConcept({ ConceptID: METRIC_A_ID, ConceptType: 'Metric', Status: 'Approved', ApprovalMode: 'Person' }),
        ).toBe(false);
        // Provisional Policy (not Approved)
        expect(
            IsD34ProtectedConcept({ ConceptID: PROV_POLICY_ID, ConceptType: 'Policy', Status: 'Provisional', ApprovalMode: 'Person' }),
        ).toBe(false);
        // Non-Person approved Policy (AI Reviewer / Policy / null)
        expect(
            IsD34ProtectedConcept({ ConceptID: AI_POLICY_ID, ConceptType: 'Policy', Status: 'Approved', ApprovalMode: 'AI Reviewer' }),
        ).toBe(false);
        expect(
            IsD34ProtectedConcept({ ConceptID: AI_POLICY_ID, ConceptType: 'Policy', Status: 'Approved', ApprovalMode: 'Policy' }),
        ).toBe(false);
        expect(
            IsD34ProtectedConcept({ ConceptID: AI_POLICY_ID, ConceptType: 'Policy', Status: 'Approved', ApprovalMode: null }),
        ).toBe(false);
    });

    it('NEVER withholds human-approved Policy concepts even at 100% holdout rate', () => {
        const concepts = [
            makeConcept({ ConceptID: POLICY_ID, ConceptType: 'Policy', Status: 'Approved', ApprovalMode: 'Person' }),
            makeConcept({ ConceptID: METRIC_A_ID, ConceptType: 'Metric', Status: 'Approved', ApprovalMode: 'Person' }),
            makeConcept({ ConceptID: PROV_POLICY_ID, ConceptType: 'Policy', Status: 'Provisional', ApprovalMode: 'Person' }),
            makeConcept({ ConceptID: AI_POLICY_ID, ConceptType: 'Policy', Status: 'Approved', ApprovalMode: 'AI Reviewer' }),
        ];

        const res = ApplyRandomHoldout(concepts, {
            Enabled: true,
            HoldoutRate: 1.0,
            RunID: RUN_ID,
            DecisionClass: 'compliance-check',
        });

        expect(res.HoldoutApplied).toBe(true);
        expect(res.DecisionClass).toBe('compliance-check');
        expect(res.KeptConcepts.map((c) => c.ConceptID)).toEqual([POLICY_ID]);
        expect(res.ProtectedFromHoldoutIDs).toEqual([POLICY_ID]);
        expect(res.WithheldConceptIDs).toEqual([METRIC_A_ID, PROV_POLICY_ID, AI_POLICY_ID]);
    });

    it('evaluates holdout coherently per (RunID, DecisionClass), never per individual concept', () => {
        // Find a (runId, class) that triggers at rate 0.5 and one that does not
        let triggerClass = '';
        let keepClass = '';
        for (let i = 0; i < 100; i++) {
            const cls = `decision-class-${i}`;
            const fired = ShouldApplyRandomHoldoutForClass(RUN_ID, cls, 0.5);
            if (fired && !triggerClass) triggerClass = cls;
            if (!fired && !keepClass) keepClass = cls;
            if (triggerClass && keepClass) break;
        }
        expect(triggerClass).not.toBe('');
        expect(keepClass).not.toBe('');

        const nonProtected = [
            makeConcept({ ConceptID: METRIC_A_ID, ConceptType: 'Metric' }),
            makeConcept({ ConceptID: METRIC_B_ID, ConceptType: 'Term' }),
        ];

        const triggeredRes = ApplyRandomHoldout(nonProtected, {
            Enabled: true,
            HoldoutRate: 0.5,
            RunID: RUN_ID,
            DecisionClass: triggerClass,
        });
        expect(triggeredRes.HoldoutApplied).toBe(true);
        // All non-protected concepts in the triggered decision class are withheld together
        expect(triggeredRes.KeptConcepts).toHaveLength(0);
        expect(triggeredRes.WithheldConceptIDs).toEqual([METRIC_A_ID, METRIC_B_ID]);

        const keptRes = ApplyRandomHoldout(nonProtected, {
            Enabled: true,
            HoldoutRate: 0.5,
            RunID: RUN_ID,
            DecisionClass: keepClass,
        });
        expect(keptRes.HoldoutApplied).toBe(false);
        expect(keptRes.KeptConcepts).toHaveLength(2);
        expect(keptRes.WithheldConceptIDs).toEqual([]);
    });

    it('Finding 629: deterministic v2 FNV-1a+Murmur3 bucketing matches empirical holdout rates within tolerance across 2,000 runs', () => {
        const sampleCount = 2000;
        let firedAt25 = 0;
        let firedAt10 = 0;
        for (let i = 0; i < sampleCount; i++) {
            const runId = `80000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
            if (ShouldApplyRandomHoldoutForClass(runId, 'Create Canon Concept:Term', 0.25)) {
                firedAt25++;
            }
            if (ShouldApplyRandomHoldoutForClass(runId, 'Create Canon Concept:Term', 0.1)) {
                firedAt10++;
            }
        }
        const rate25 = firedAt25 / sampleCount;
        const rate10 = firedAt10 / sampleCount;
        expect(rate25).toBeGreaterThanOrEqual(0.21);
        expect(rate25).toBeLessThanOrEqual(0.29);
        expect(rate10).toBeGreaterThanOrEqual(0.07);
        expect(rate10).toBeLessThanOrEqual(0.13);
    });
});

describe('D28 [Provisional] concept & edge rendering and ranking (CanonContextFormatting)', () => {
    it('renders [Provisional] label on Provisional concepts and structural edges and ranks Approved above Provisional', () => {
        const approvedConcept = makeResolvedConcept({
            ConceptID: METRIC_A_ID,
            Name: 'Approved ARR',
            Status: 'Approved',
            Score: 0.5,
        });
        const provisionalConcept = makeResolvedConcept({
            ConceptID: METRIC_B_ID,
            Name: 'Provisional Churn Rate',
            Status: 'Provisional',
            Score: 0.99,
        });

        const entityId = '99999999-0000-4000-8000-000000000001';
        const nodeA: CanonStructuralNodeItem = {
            Key: `${entityId}|rec-1`,
            EntityID: entityId,
            EntityName: 'MJ: Entities',
            RecordID: 'rec-1',
            Label: 'Orders',
            Description: 'Orders table',
            CitationToken: FormatStructuralNodeCitationToken('MJ: Entities', 'rec-1', 'Orders'),
        };
        const provisionalEdge: CanonStructuralEdgeItem = {
            ID: 'edge-prov',
            TypeName: 'Measures',
            Source: { EntityName: 'MJ: Entities', EntityID: entityId, RecordID: 'rec-1' },
            Target: { EntityName: 'MJ: Graph Concepts', RecordID: METRIC_B_ID },
            IsDirected: true,
            Weight: 0.95,
            Description: 'Provisional metric link',
            Status: 'Provisional',
        };
        const approvedEdge: CanonStructuralEdgeItem = {
            ID: 'edge-appr',
            TypeName: 'Defines',
            Source: { EntityName: 'MJ: Entities', EntityID: entityId, RecordID: 'rec-1' },
            Target: { EntityName: 'MJ: Graph Concepts', RecordID: METRIC_A_ID },
            IsDirected: true,
            Weight: 0.8,
            Description: 'Approved metric link',
            Status: 'Approved',
        };

        const assembled = AssembleCanonContextPrompt({
            Concepts: [provisionalConcept, approvedConcept],
            Notes: [],
            Examples: [],
            EvidenceChunks: [],
            OpenContradictions: [],
            StructuralNodes: [nodeA],
            StructuralEdges: [provisionalEdge, approvedEdge],
            Budget: ResolveCanonContextBudget(),
            IncludeSynonymsInPrompt: false,
            DuplicateConceptsCollapsed: 0,
        });

        const prompt = assembled.PromptText;
        // Approved concept appears before Provisional concept, and Provisional carries explicit [Provisional] label
        expect(prompt.indexOf('Approved ARR')).toBeLessThan(prompt.indexOf('Provisional Churn Rate'));
        expect(prompt).toContain('Provisional Churn Rate]] [Metric | [Provisional]');

        // Approved edge appears before Provisional edge, and Provisional edge carries explicit [Provisional] label
        expect(assembled.StructuralEdges.map((e) => e.ID)).toEqual(['edge-appr', 'edge-prov']);
        expect(prompt.indexOf('Approved metric link')).toBeLessThan(prompt.indexOf('Provisional metric link'));
        expect(prompt).toContain('[Provisional] (Provisional metric link)');
        expect(prompt).not.toContain('[Provisional] (Approved metric link)');
    });
});
