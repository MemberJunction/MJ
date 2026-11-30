import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    AssertAllJudgeBindingsDistinctFromExtractor,
    AssertDistinctExtractionJudgeVendor,
    DistinctJudgeVendorError,
    EvaluateExtractionPrecisionWithJudge,
    ExtractionJudgeParseError,
    ParseJudgeVerdictPayload,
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

        expect(snapshot.TotalEvaluatedCount).toBe(3);
        expect(snapshot.SupportedCount).toBe(2);
        expect(snapshot.UnsupportedCount).toBe(1);
        expect(snapshot.ConceptEvaluatedCount).toBe(2);
        expect(snapshot.ConceptSupportedCount).toBe(1);
        expect(snapshot.EdgeEvaluatedCount).toBe(1);
        expect(snapshot.EdgeSupportedCount).toBe(1);
        expect(snapshot.JudgedPrecision).toBeCloseTo(2 / 3, 4);
        expect(snapshot.SampleSeed).toBe('unit-test-seed-1');
        expect(snapshot.HumanAuditRequiredShare).toBe(EXPECTED_HUMAN_AUDIT_SHARE);
        expect(snapshot.HumanAuditSampleIndices.length).toBeGreaterThanOrEqual(1);
        for (const verdict of snapshot.Verdicts) {
            expect(verdict.JudgeModelName).toBe('CrossVendor-Judge-Model');
            expect(verdict.JudgeVendorName).toBe('OpenAI');
        }

        expect(() => VerifyJudgedPrecisionSnapshot(snapshot)).not.toThrow();

        // Tampering with JudgedPrecision or vendor separation must fail verification
        const tamperedPrecision: JudgedPrecisionSnapshot = { ...snapshot, JudgedPrecision: 1 };
        expect(() => VerifyJudgedPrecisionSnapshot(tamperedPrecision)).toThrow('JudgedPrecision');

        const sameVendorSnapshot: JudgedPrecisionSnapshot = { ...snapshot, JudgeVendorName: 'Vertex AI' };
        expect(() => VerifyJudgedPrecisionSnapshot(sameVendorSnapshot)).toThrow(DistinctJudgeVendorError);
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
        'validates the committed wave1b-judged-precision.json artifact uses a non-Google vendor, zero ephemeral-concept strings, and recorded spend',
        () => {
            const artifact = JSON.parse(readFileSync(committedJudgeArtifactPath, 'utf8')) as JudgedPrecisionSnapshot;
            expect(() => VerifyJudgedPrecisionSnapshot(artifact)).not.toThrow();
        },
    );
});
