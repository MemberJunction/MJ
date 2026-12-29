import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    AssertAllJudgeBindingsDistinctFromExtractor,
    AssertDistinctExtractionJudgeVendor,
    BuildExtractedSectionLookup,
    DistinctJudgeVendorError,
    EvaluateExtractionPrecisionWithJudge,
    ExtractVerifiedSourcePassage,
    ExtractionJudgeParseError,
    JUDGED_PRECISION_SCHEMA_VERSION,
    MAX_JUDGE_SECTION_CHARS,
    MULTI_SECTION_PASSAGE_SEPARATOR,
    ParseJudgeVerdictPayload,
    ResolveRuntimeJudgeModelAndVendor,
    SelectSeededRandomSample,
    VerifyJudgedPrecisionSnapshot,
    type IExtractionJudgeRunner,
    type JudgedPrecisionSnapshot,
    type RealPipelineGoldCorpus,
} from '../../../evaluation/gold-set/index.js';

const GOLD_SET_DIR = resolve(__dirname, '../../../evaluation/gold-set');
const EXPECTED_CONFIDENCE = 0.9; // Standard unit-test verdict confidence value
const EXPECTED_HUMAN_AUDIT_SHARE = 0.2; // D49 mandates 20% human spot-audit share
const SAMPLE_POOL_SIZE = 20; // Pool size large enough to detect positional vs random sampling
const SAMPLE_TAKE_COUNT = 5; // Subset size drawn from SAMPLE_POOL_SIZE

function makeUnitStubCorpus(): RealPipelineGoldCorpus {
    return {
        CorpusName: 'JudgeUnitCorpus',
        Version: '1.0.0',
        Documents: [
            {
                DocumentID: 'doc-1',
                Title: 'Doc 1',
                Domain: 'Governance & Policy',
                ContentSourceID: 'src-1',
                ContentSourceName: 'Unit Docs',
                AuthorityTier: 'ExecutiveSOP',
                RepoRelativePath: 'guides/doc-1.md',
                Chunks: [],
                RawMarkdown: '# Doc 1\nPolicy A governs Process B.',
                Concepts: [],
                Edges: [],
            },
        ],
    };
}

describe('D49 Cross-Vendor Judged Precision Evaluator (AC-1B2-4)', () => {
    it('rejects same-vendor judge configurations including Google / Vertex AI / Gemini aliases and all fallback bindings', () => {
        expect(() => AssertDistinctExtractionJudgeVendor(['Google'], 'Google')).toThrow(DistinctJudgeVendorError);
        expect(() => AssertDistinctExtractionJudgeVendor(['Google'], 'Vertex AI')).toThrow(DistinctJudgeVendorError);
        expect(() => AssertDistinctExtractionJudgeVendor(['Vertex AI'], 'Google')).toThrow(DistinctJudgeVendorError);
        expect(() => AssertDistinctExtractionJudgeVendor(['Google'], 'Gemini')).toThrow(DistinctJudgeVendorError);
        expect(() => AssertDistinctExtractionJudgeVendor(['Google'], 'OpenAI')).not.toThrow();
        expect(() => AssertDistinctExtractionJudgeVendor(['Google', 'Vertex AI'], 'Anthropic')).not.toThrow();

        // Finding 132: ALL judge bindings must be checked, not only the primary binding
        expect(() =>
            AssertAllJudgeBindingsDistinctFromExtractor(
                ['Google'],
                [
                    { ModelName: 'Judge-Primary', VendorName: 'OpenAI' },
                    { ModelName: 'Judge-Fallback', VendorName: 'Vertex AI' },
                ],
            ),
        ).toThrow(DistinctJudgeVendorError);
        expect(() =>
            AssertAllJudgeBindingsDistinctFromExtractor(
                ['Google'],
                [
                    { ModelName: 'Judge-Primary', VendorName: 'OpenAI' },
                    { ModelName: 'Judge-Fallback', VendorName: 'Anthropic' },
                ],
            ),
        ).not.toThrow();
    });

    it('samples unbiasedly and reproducibly via seeded deterministic PRNG (not first-N slicing)', () => {
        const pool = Array.from({ length: SAMPLE_POOL_SIZE }, (_, idx) => `item-${idx}`);
        const firstRun = SelectSeededRandomSample(pool, SAMPLE_TAKE_COUNT, 'seed-alpha');
        const repeatRun = SelectSeededRandomSample(pool, SAMPLE_TAKE_COUNT, 'seed-alpha');
        const otherSeedRun = SelectSeededRandomSample(pool, SAMPLE_TAKE_COUNT, 'seed-beta');

        expect(firstRun).toHaveLength(SAMPLE_TAKE_COUNT);
        expect(new Set(firstRun).size).toBe(SAMPLE_TAKE_COUNT);
        expect(repeatRun).toEqual(firstRun);
        expect(otherSeedRun).not.toEqual(firstRun);
        expect(firstRun).not.toEqual(pool.slice(0, SAMPLE_TAKE_COUNT));
    });

    it('strictly validates judge JSON responses and rejects malformed output', () => {
        const valid = ParseJudgeVerdictPayload(
            JSON.stringify({
                supported: true,
                confidence: EXPECTED_CONFIDENCE,
                rationale: 'Directly stated in document section 2.',
                evidenceQuote: 'Agent Permissions inherit across prototype tiers.',
            }),
        );
        expect(valid.Supported).toBe(true);
        expect(valid.Confidence).toBe(EXPECTED_CONFIDENCE);
        expect(valid.EvidenceQuote).toContain('Agent Permissions');

        expect(() => ParseJudgeVerdictPayload('{ "confidence": 0.9 }')).toThrow(ExtractionJudgeParseError);
        expect(() => ParseJudgeVerdictPayload('not-json')).toThrow(ExtractionJudgeParseError);
    });

    it('aggregates concept and edge judged precision, stamps per-verdict judge model/vendor & D49 audit metadata, and verifies snapshot integrity', async () => {
        const stubCorpus = makeUnitStubCorpus();

        const runner: IExtractionJudgeRunner = {
            ConfigurationName: 'Canon Extraction Judge',
            ConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
            PromptName: 'Graph Extraction Judge',
            JudgeModelName: 'CrossVendor-Judge-Model',
            JudgeVendorName: 'OpenAI',
            AllBindings: [
                { ModelName: 'CrossVendor-Judge-Model', VendorName: 'OpenAI' },
                { ModelName: 'CrossVendor-Fallback-Model', VendorName: 'Anthropic' },
            ],
            JudgeItem: async (input) => ({
                Verdict: {
                    Supported: !input.CandidateDetailsJson.includes('Hallucinated'),
                    Confidence: EXPECTED_CONFIDENCE,
                    Rationale: 'Unit evaluation',
                    EvidenceQuote: input.CandidateDetailsJson.includes('Hallucinated') ? null : 'Policy A governs Process B.',
                },
                PromptRunID: `run-${input.ItemKind}`,
                CostUSD: 0.001,
            }),
        };

        const snapshot = await EvaluateExtractionPrecisionWithJudge(
            stubCorpus,
            [
                {
                    DocumentID: 'doc-1',
                    Concepts: [
                        { Name: 'Policy A', ConceptType: 'Policy' },
                        { Name: 'Hallucinated Z', ConceptType: 'Term' },
                    ],
                    Edges: [{ SourceName: 'Policy A', EdgeTypeName: 'Governs', TargetName: 'Process B' }],
                },
            ],
            {
                RepoRoot: GOLD_SET_DIR,
                ExtractorTier: 'STRONG',
                ExtractorModelName: 'Extractor-Strong',
                ExtractorVendorNames: ['Google'],
                SampleSeed: 'unit-test-seed-1',
                JudgeRunner: runner,
            },
        );

        expect(snapshot.SchemaVersion).toBe(JUDGED_PRECISION_SCHEMA_VERSION);
        expect(snapshot.TotalEvaluatedCount).toBe(3);
        expect(snapshot.SupportedCount).toBe(2);
        expect(snapshot.UnsupportedCount).toBe(1);
        expect(snapshot.MissingPassageCount).toBe(1);
        expect(snapshot.ConceptEvaluatedCount).toBe(2);
        expect(snapshot.ConceptJudgedCount).toBe(2);
        expect(snapshot.ConceptSupportedCount).toBe(1);
        expect(snapshot.ConceptJudgedPrecision).toBe(0.5);
        expect(snapshot.EdgeEvaluatedCount).toBe(1);
        expect(snapshot.EdgeJudgedCount).toBe(1);
        expect(snapshot.EdgeSupportedCount).toBe(1);
        expect(snapshot.EdgeJudgedPrecision).toBe(1);
        expect(snapshot.JudgedPrecision).toBeCloseTo(2 / 3, 4);
        expect(snapshot.SampleSeed).toBe('unit-test-seed-1');
        expect(snapshot.HumanAuditStatus).toBe('pending');
        expect(snapshot.HumanAuditRequiredShare).toBe(EXPECTED_HUMAN_AUDIT_SHARE);
        expect(snapshot.HumanAuditSampleIndices.length).toBeGreaterThanOrEqual(1);
        expect(snapshot.Verdicts[0].SourcePassageFound).toBe(true);
        expect(snapshot.Verdicts[0].SourcePassage).toContain('Policy A');
        expect(snapshot.Verdicts[1].SourcePassageFound).toBe(false);
        expect(snapshot.Verdicts[1].SourcePassage).toBe('');
        expect(snapshot.Verdicts[1].SourcePassageMissingParts).toEqual(['Hallucinated Z']);
        expect(snapshot.Verdicts[2].SourcePassageFound).toBe(true);
        expect(snapshot.Verdicts[2].SourcePassage).toContain('Process B');
        for (const verdict of snapshot.Verdicts) {
            expect(verdict.JudgeModelName).toBe('CrossVendor-Judge-Model');
            expect(verdict.JudgeVendorName).toBe('OpenAI');
        }

        expect(() => VerifyJudgedPrecisionSnapshot(snapshot)).not.toThrow();

        // Tampering with SchemaVersion (e.g. old '1.0.0'), MissingPassageCount, JudgedPrecision, split, or vendor must fail
        const legacyV1Snapshot = { ...snapshot, SchemaVersion: '1.0.0' } as unknown as JudgedPrecisionSnapshot;
        expect(() => VerifyJudgedPrecisionSnapshot(legacyV1Snapshot)).toThrow(/SchemaVersion/i);

        const tamperedMissingCount: JudgedPrecisionSnapshot = { ...snapshot, MissingPassageCount: 0 };
        expect(() => VerifyJudgedPrecisionSnapshot(tamperedMissingCount)).toThrow('MissingPassageCount');

        const tamperedPrecision: JudgedPrecisionSnapshot = { ...snapshot, JudgedPrecision: 1 };
        expect(() => VerifyJudgedPrecisionSnapshot(tamperedPrecision)).toThrow('JudgedPrecision');

        const tamperedConceptPrecision: JudgedPrecisionSnapshot = { ...snapshot, ConceptJudgedPrecision: 1 };
        expect(() => VerifyJudgedPrecisionSnapshot(tamperedConceptPrecision)).toThrow('ConceptJudgedPrecision');

        const tamperedEdgePrecision: JudgedPrecisionSnapshot = { ...snapshot, EdgeJudgedPrecision: 0 };
        expect(() => VerifyJudgedPrecisionSnapshot(tamperedEdgePrecision)).toThrow('EdgeJudgedPrecision');

        const sameVendorSnapshot: JudgedPrecisionSnapshot = { ...snapshot, JudgeVendorName: 'Vertex AI' };
        expect(() => VerifyJudgedPrecisionSnapshot(sameVendorSnapshot)).toThrow(DistinctJudgeVendorError);
    });

    it('passes the WHOLE document to the AI judge while recording bounded multi-section human-audit passages and MissingPassageCount without silent fallback (Finding 177)', async () => {
        const secIntro = '## Overview\n' + 'Unrelated background prose. '.repeat(260);
        const secSource = '## Billing Ledger\nThe Billing Ledger tracks finalized customer invoice postings across periods.';
        const secMiddle = '## Mid Filler\n' + 'Middle operational filler text. '.repeat(260);
        const secTarget = '## Dues Grace Period\nMembers receive a 60-day Dues Grace Period after invoice issuance.';
        const fullDoc = `${secIntro}\n\n${secSource}\n\n${secMiddle}\n\n${secTarget}`;

        // 1. Two-section edge combines BOTH sections joined by '\n\n---\n\n' within MAX_JUDGE_SECTION_CHARS.
        const twoSec = ExtractVerifiedSourcePassage(fullDoc, {
            ItemKind: 'edge',
            EdgeSourceName: 'Billing Ledger',
            EdgeTargetName: 'Dues Grace Period',
        });
        expect(twoSec.Found).toBe(true);
        expect(twoSec.MissingParts).toEqual([]);
        expect(twoSec.Passage).toBe(`${secSource}${MULTI_SECTION_PASSAGE_SEPARATOR}${secTarget}`);
        expect(twoSec.Passage.length).toBeLessThanOrEqual(MAX_JUDGE_SECTION_CHARS);

        // 2. Missing-endpoint edge returns Found=false, Passage='', MatchMethod='not-found', MissingParts=['Nonexistent Policy'].
        const missingTarget = ExtractVerifiedSourcePassage(fullDoc, {
            ItemKind: 'edge',
            EdgeSourceName: 'Billing Ledger',
            EdgeTargetName: 'Nonexistent Policy',
        });
        expect(missingTarget).toEqual({
            Found: false,
            Passage: '',
            MatchMethod: 'not-found',
            MissingParts: ['Nonexistent Policy'],
        });

        // 2b. Entity-name ('MJ: ...'), synonym, and extracted-section fallback record exact MatchMethod & MatchedTerm (Finding 173).
        const entityDoc = [
            '## Cost Telemetry',
            'Each execution writes a row to AIPromptRun tracking Unpriced Runs and token counts.',
            '',
            '## Prototype Inheritance',
            'A Derived Agent inherits permissions from its parent prototype.',
            '',
            '## 2. Cross-record invariants → `ValidateAsync` (not DB triggers)',
            'Server-side entity overrides run async checks before saving across related records.',
        ].join('\n');

        const entityEdge = ExtractVerifiedSourcePassage(entityDoc, {
            ItemKind: 'edge',
            EdgeSourceName: 'MJ: AI Prompt Runs',
            EdgeTargetName: 'Unpriced Runs',
        });
        expect(entityEdge.Found).toBe(true);
        expect(entityEdge.MatchMethod).toBe('entity-name');
        expect(entityEdge.MatchedTerm).toBe('source (entity-name: "AIPromptRun") + target (exact: "Unpriced Runs")');
        expect(entityEdge.Passage).toContain('AIPromptRun');

        const synConcept = ExtractVerifiedSourcePassage(entityDoc, {
            ItemKind: 'concept',
            Name: 'AI Agent Instance',
            Synonyms: ['Derived Agent'],
        });
        expect(synConcept.Found).toBe(true);
        expect(synConcept.MatchMethod).toBe('synonym');
        expect(synConcept.MatchedTerm).toBe('Derived Agent');

        // Finding 189: recorded extracted-section MUST outrank a short synonym (e.g. "Metric") for both concepts and edges
        const metricPriorityDoc = [
            '## Intro Summary',
            'Every dashboard tracks at least one Metric across departments.',
            '',
            '## 2. Cross-record invariants → `ValidateAsync` (not DB triggers)',
            'Server-side entity overrides run async checks before saving across related records.',
        ].join('\n');
        const extractedSectionBeatsSynonym = ExtractVerifiedSourcePassage(metricPriorityDoc, {
            ItemKind: 'concept',
            Name: 'ValidateAsync Cross-Record Validation',
            Synonyms: ['Metric'],
            ExtractedSectionHints: [
                { SectionID: 'doc-entity#segment-2', HeadingPath: '2. Cross-record invariants → `ValidateAsync` (not DB triggers)', Excerpt: 'Server-side entity overrides run async checks' },
            ],
        });
        expect(extractedSectionBeatsSynonym.Found).toBe(true);
        expect(extractedSectionBeatsSynonym.MatchMethod).toBe('extracted-section');
        expect(extractedSectionBeatsSynonym.MatchedTerm).toBe('2. Cross-record invariants → `ValidateAsync` (not DB triggers)');
        expect(extractedSectionBeatsSynonym.Passage).toContain('Server-side entity overrides');

        // Finding 189: mixed-method edge records BOTH endpoints' provenance cleanly in MatchedTerm (and extracted-section beats target synonym)
        const mixedEdge = ExtractVerifiedSourcePassage(entityDoc, {
            ItemKind: 'edge',
            EdgeSourceName: 'MJ: AI Prompt Runs',
            EdgeTargetName: 'ValidateAsync Cross-Record Validation',
            EdgeTargetSynonyms: ['Derived Agent'],
            EdgeTargetExtractedSectionHints: [
                { SectionID: 'doc-entity#segment-2', HeadingPath: '2. Cross-record invariants → `ValidateAsync` (not DB triggers)', Excerpt: 'Server-side entity overrides run async checks' },
            ],
        });
        expect(mixedEdge.Found).toBe(true);
        expect(mixedEdge.MatchMethod).toBe('extracted-section');
        expect(mixedEdge.MatchedTerm).toBe(
            'source (entity-name: "AIPromptRun") + target (extracted-section: "2. Cross-record invariants → `ValidateAsync` (not DB triggers)")',
        );
        expect(mixedEdge.Passage).toContain('AIPromptRun');
        expect(mixedEdge.Passage).toContain('Server-side entity overrides');

        const lookup = BuildExtractedSectionLookup([
            {
                DocumentID: 'doc-entity',
                Sections: [
                    {
                        SectionID: 'doc-entity#segment-2',
                        PromptRunID: 'pr-1',
                        CostUSD: 0.01,
                        ModelResolved: true,
                        Concepts: [
                            {
                                Name: 'ValidateAsync Cross-Record Validation',
                                ConceptType: 'Process',
                                Description: 'Async validation',
                                Synonyms: [],
                                AuthorityTier: 'ExecutiveSOP',
                                Confidence: 0.9,
                                Citations: [
                                    {
                                        ChunkID: 'doc-entity#segment-2',
                                        ContentItemID: 'doc-entity',
                                        HeadingPath: '2. Cross-record invariants → `ValidateAsync` (not DB triggers)',
                                        AuthorityTier: 'ExecutiveSOP',
                                        Excerpt: 'Server-side entity overrides run async checks',
                                    },
                                ],
                            },
                        ],
                        Edges: [],
                    },
                ],
            },
        ]);
        const extractedSectionConcept = ExtractVerifiedSourcePassage(entityDoc, {
            ItemKind: 'concept',
            Name: 'ValidateAsync Cross-Record Validation',
            ExtractedSectionHints: lookup.ConceptsByDoc.get('doc-entity')?.get('validateasync cross-record validation'),
        });
        expect(extractedSectionConcept.Found).toBe(true);
        expect(extractedSectionConcept.MatchMethod).toBe('extracted-section');
        expect(extractedSectionConcept.MatchedTerm).toBe('2. Cross-record invariants → `ValidateAsync` (not DB triggers)');
        expect(extractedSectionConcept.Passage).toContain('Server-side entity overrides');

        // 3. Oversized single-section doc is strictly bounded to maxSectionChars (never unbounded whole doc).
        const hugeSingleSection = `Intro ${'x'.repeat(15_000)} Billing Ledger details ${'y'.repeat(15_000)}`;
        const bounded = ExtractVerifiedSourcePassage(
            hugeSingleSection,
            { ItemKind: 'concept', Name: 'Billing Ledger' },
            500,
        );
        expect(bounded.Found).toBe(true);
        expect(bounded.Passage.length).toBeLessThanOrEqual(500);
        expect(bounded.Passage).toContain('Billing Ledger');

        // 4. End-to-end: judge ALWAYS receives fullDoc, while verdicts record exact two-section passage or SourcePassageFound=false.
        const docsSeenByJudge: string[] = [];
        const multiCorpus: RealPipelineGoldCorpus = {
            CorpusName: 'WholeDocJudgeCorpus',
            Version: '1.0.0',
            Documents: [
                {
                    DocumentID: 'doc-multi-177',
                    Title: 'Billing & Grace Guide',
                    Domain: 'Finance',
                    ContentSourceID: 'src-1',
                    ContentSourceName: 'Unit Docs',
                    AuthorityTier: 'ExecutiveSOP',
                    RepoRelativePath: 'guides/billing.md',
                    Chunks: [],
                    RawMarkdown: fullDoc,
                    Concepts: [],
                    Edges: [],
                },
            ],
        };
        const runner: IExtractionJudgeRunner = {
            ConfigurationName: 'Canon Extraction Judge',
            ConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
            PromptName: 'Graph Extraction Judge',
            JudgeModelName: 'CrossVendor-Judge-Model',
            JudgeVendorName: 'OpenAI',
            JudgeItem: async (input) => {
                docsSeenByJudge.push(input.DocumentText);
                return {
                    Verdict: { Supported: true, Confidence: EXPECTED_CONFIDENCE, Rationale: 'Whole doc verified', EvidenceQuote: 'Billing Ledger' },
                    PromptRunID: `run-${docsSeenByJudge.length}`,
                    CostUSD: 0.002,
                };
            },
        };

        const snap = await EvaluateExtractionPrecisionWithJudge(
            multiCorpus,
            [
                {
                    DocumentID: 'doc-multi-177',
                    Concepts: [{ Name: 'Billing Ledger', ConceptType: 'Term' }],
                    Edges: [
                        { SourceName: 'Billing Ledger', EdgeTypeName: 'RelatesTo', TargetName: 'Dues Grace Period' },
                        { SourceName: 'Billing Ledger', EdgeTypeName: 'Governs', TargetName: 'Phantom Endpoint' },
                    ],
                },
            ],
            {
                RepoRoot: GOLD_SET_DIR,
                ExtractorTier: 'STRONG',
                ExtractorModelName: 'Extractor-Strong',
                ExtractorVendorNames: ['Google'],
                SampleSeed: 'finding-177-seed',
                JudgeRunner: runner,
            },
        );

        expect(snap.SchemaVersion).toBe(JUDGED_PRECISION_SCHEMA_VERSION);
        expect(docsSeenByJudge).toHaveLength(3);
        for (const seenDoc of docsSeenByJudge) {
            expect(seenDoc).toBe(fullDoc);
        }
        expect(snap.MissingPassageCount).toBe(1);
        expect(snap.Verdicts[0].SourcePassageFound).toBe(true);
        expect(snap.Verdicts[0].SourcePassage).toBe(secSource);
        expect(snap.Verdicts[1].SourcePassageFound).toBe(true);
        expect(snap.Verdicts[1].SourcePassage).toBe(`${secSource}${MULTI_SECTION_PASSAGE_SEPARATOR}${secTarget}`);
        expect(snap.Verdicts[2].SourcePassageFound).toBe(false);
        expect(snap.Verdicts[2].SourcePassage).toBe('');
        expect(snap.Verdicts[2].SourcePassageMissingParts).toEqual(['Phantom Endpoint']);
        expect(() => VerifyJudgedPrecisionSnapshot(snap)).not.toThrow();
    });

    it('records the actual runtime judge model & vendor per verdict (including failover) and resolves promptRun over stale modelInfo (Finding 145)', async () => {
        const primaryModelID = '11111111-1111-1111-1111-111111111111';
        const fallbackModelID = '22222222-2222-2222-2222-222222222222';
        const primaryVendorID = '33333333-3333-3333-3333-333333333333';
        const fallbackVendorID = '44444444-4444-4444-4444-444444444444';

        const resolvedAfterFailover = ResolveRuntimeJudgeModelAndVendor(
            {
                promptRun: { ModelID: fallbackModelID, VendorID: fallbackVendorID } as NonNullable<
                    Parameters<typeof ResolveRuntimeJudgeModelAndVendor>[0]['promptRun']
                >,
                modelInfo: {
                    modelId: primaryModelID,
                    modelName: 'Primary-Judge',
                    vendorId: primaryVendorID,
                    vendorName: 'OpenAI',
                },
            },
            { ModelName: 'Primary-Judge', VendorName: 'OpenAI' },
            [
                { ModelID: primaryModelID, ModelName: 'Primary-Judge', VendorName: 'OpenAI' },
                { ModelID: fallbackModelID, ModelName: 'Fallback-Judge', VendorName: 'Anthropic' },
            ],
            {
                Models: [
                    { ID: primaryModelID, Name: 'Primary-Judge' },
                    { ID: fallbackModelID, Name: 'Fallback-Judge' },
                ],
                Vendors: [
                    { ID: primaryVendorID, Name: 'OpenAI' },
                    { ID: fallbackVendorID, Name: 'Anthropic' },
                ],
            },
        );
        expect(resolvedAfterFailover).toEqual({
            JudgeModelName: 'Fallback-Judge',
            JudgeVendorName: 'Anthropic',
        });

        const resolvedFallbackToPrimary = ResolveRuntimeJudgeModelAndVendor(
            {},
            { ModelName: 'Primary-Judge', VendorName: 'OpenAI' },
            [],
            { Models: [], Vendors: [] },
        );
        expect(resolvedFallbackToPrimary).toEqual({
            JudgeModelName: 'Primary-Judge',
            JudgeVendorName: 'OpenAI',
        });

        // Per-verdict runtime judge model/vendor overrides configured primary when failover happens
        const stubCorpus = makeUnitStubCorpus();
        const failoverRunner: IExtractionJudgeRunner = {
            ConfigurationName: 'Canon Extraction Judge',
            ConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
            PromptName: 'Graph Extraction Judge',
            JudgeModelName: 'Primary-Judge',
            JudgeVendorName: 'OpenAI',
            AllBindings: [
                { ModelName: 'Primary-Judge', VendorName: 'OpenAI' },
                { ModelName: 'Fallback-Judge', VendorName: 'Anthropic' },
            ],
            JudgeItem: async (input) => ({
                Verdict: { Supported: true, Confidence: EXPECTED_CONFIDENCE, Rationale: 'ok', EvidenceQuote: 'Policy A' },
                PromptRunID: `run-${input.ItemKind}`,
                CostUSD: 0.001,
                ...(input.ItemKind === 'edge'
                    ? { JudgeModelName: 'Fallback-Judge', JudgeVendorName: 'Anthropic' }
                    : {}),
            }),
        };

        const snapshot = await EvaluateExtractionPrecisionWithJudge(
            stubCorpus,
            [
                {
                    DocumentID: 'doc-1',
                    Concepts: [{ Name: 'Policy A', ConceptType: 'Policy' }],
                    Edges: [{ SourceName: 'Policy A', EdgeTypeName: 'Governs', TargetName: 'Process B' }],
                },
            ],
            {
                RepoRoot: GOLD_SET_DIR,
                ExtractorTier: 'STRONG',
                ExtractorModelName: 'Extractor-Strong',
                ExtractorVendorNames: ['Google'],
                JudgeRunner: failoverRunner,
            },
        );
        expect(snapshot.Verdicts[0].JudgeModelName).toBe('Primary-Judge');
        expect(snapshot.Verdicts[0].JudgeVendorName).toBe('OpenAI');
        expect(snapshot.Verdicts[1].JudgeModelName).toBe('Fallback-Judge');
        expect(snapshot.Verdicts[1].JudgeVendorName).toBe('Anthropic');
        expect(() => VerifyJudgedPrecisionSnapshot(snapshot)).not.toThrow();
    });

    it('rejects ephemeral-concept: edge endpoints BEFORE invoking the judge LLM (Finding 129)', async () => {
        const stubCorpus = makeUnitStubCorpus();
        let judgeCalls = 0;
        const runner: IExtractionJudgeRunner = {
            ConfigurationName: 'Canon Extraction Judge',
            ConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
            PromptName: 'Graph Extraction Judge',
            JudgeModelName: 'CrossVendor-Judge-Model',
            JudgeVendorName: 'OpenAI',
            JudgeItem: async () => {
                judgeCalls++;
                return {
                    Verdict: { Supported: true, Confidence: 1, Rationale: 'ok', EvidenceQuote: null },
                    PromptRunID: 'run-1',
                    CostUSD: 0.001,
                };
            },
        };

        await expect(
            EvaluateExtractionPrecisionWithJudge(
                stubCorpus,
                [
                    {
                        DocumentID: 'doc-1',
                        Concepts: [{ Name: 'Policy A', ConceptType: 'Policy' }],
                        Edges: [
                            {
                                SourceName: 'Policy A',
                                EdgeTypeName: 'Governs',
                                TargetName: 'ephemeral-concept:canon-wave0-real-eval-graph:process-b',
                            },
                        ],
                    },
                ],
                {
                    RepoRoot: GOLD_SET_DIR,
                    ExtractorTier: 'STRONG',
                    ExtractorModelName: 'Extractor-Strong',
                    ExtractorVendorNames: ['Google'],
                    JudgeRunner: runner,
                },
            ),
        ).rejects.toThrow('ephemeral-concept:');
        expect(judgeCalls).toBe(0);
    });

    it('rejects a judge runner when ANY fallback binding in AllBindings shares the extractor vendor (Finding 132)', async () => {
        const stubCorpus = makeUnitStubCorpus();
        const runner: IExtractionJudgeRunner = {
            ConfigurationName: 'Canon Extraction Judge',
            ConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
            PromptName: 'Graph Extraction Judge',
            JudgeModelName: 'CrossVendor-Judge-Model',
            JudgeVendorName: 'OpenAI',
            AllBindings: [
                { ModelName: 'CrossVendor-Judge-Model', VendorName: 'OpenAI' },
                { ModelName: 'SameVendor-Fallback', VendorName: 'Google' },
            ],
            JudgeItem: async () => ({
                Verdict: { Supported: true, Confidence: 1, Rationale: 'ok', EvidenceQuote: null },
                PromptRunID: 'run-1',
                CostUSD: 0.001,
            }),
        };

        await expect(
            EvaluateExtractionPrecisionWithJudge(
                stubCorpus,
                [{ DocumentID: 'doc-1', Concepts: [{ Name: 'Policy A', ConceptType: 'Policy' }], Edges: [] }],
                {
                    RepoRoot: GOLD_SET_DIR,
                    ExtractorTier: 'STRONG',
                    ExtractorModelName: 'Extractor-Strong',
                    ExtractorVendorNames: ['Google'],
                    JudgeRunner: runner,
                },
            ),
        ).rejects.toThrow(DistinctJudgeVendorError);
    });

    const committedJudgeArtifactPath = resolve(GOLD_SET_DIR, 'wave1b-judged-precision.json');

    it.runIf(existsSync(committedJudgeArtifactPath))(
        'validates the committed wave1b-judged-precision.json artifact uses a non-Google vendor, zero ephemeral-concept strings, 0 missing passages, match methods, and recorded spend',
        () => {
            const artifact = JSON.parse(readFileSync(committedJudgeArtifactPath, 'utf8')) as JudgedPrecisionSnapshot;
            expect(() => VerifyJudgedPrecisionSnapshot(artifact)).not.toThrow();
            expect(artifact.MissingPassageCount).toBe(0);
            for (const verdict of artifact.Verdicts) {
                expect(verdict.SourcePassageFound).toBe(true);
                expect(verdict.SourcePassageMatchMethod).toBeDefined();
                expect(verdict.SourcePassageMatchMethod).not.toBe('not-found');
                expect(verdict.SourcePassageMatchedTerm?.trim().length).toBeGreaterThan(0);
            }
        },
    );
});
