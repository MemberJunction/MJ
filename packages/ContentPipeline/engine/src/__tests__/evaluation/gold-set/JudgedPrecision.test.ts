import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    AssertDistinctExtractionJudgeVendor,
    DistinctJudgeVendorError,
    EvaluateExtractionPrecisionWithJudge,
    ExtractionJudgeParseError,
    ParseJudgeVerdictPayload,
    VerifyJudgedPrecisionSnapshot,
    type IExtractionJudgeRunner,
    type JudgedPrecisionSnapshot,
    type RealPipelineGoldCorpus,
} from '../../../evaluation/gold-set/index.js';

const GOLD_SET_DIR = resolve(__dirname, '../../../evaluation/gold-set');
const EXPECTED_CONFIDENCE = 0.9;

describe('D49 Cross-Vendor Judged Precision Evaluator (AC-1B2-4)', () => {
    it('rejects same-vendor judge configurations including Google / Vertex AI / Gemini aliases', () => {
        expect(() => AssertDistinctExtractionJudgeVendor(['Google'], 'Google')).toThrow(DistinctJudgeVendorError);
        expect(() => AssertDistinctExtractionJudgeVendor(['Google'], 'Vertex AI')).toThrow(DistinctJudgeVendorError);
        expect(() => AssertDistinctExtractionJudgeVendor(['Vertex AI'], 'Google')).toThrow(DistinctJudgeVendorError);
        expect(() => AssertDistinctExtractionJudgeVendor(['Google'], 'Gemini')).toThrow(DistinctJudgeVendorError);
        expect(() => AssertDistinctExtractionJudgeVendor(['Google'], 'OpenAI')).not.toThrow();
        expect(() => AssertDistinctExtractionJudgeVendor(['Google', 'Vertex AI'], 'Anthropic')).not.toThrow();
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

    it('aggregates concept and edge judged precision cleanly and verifies snapshot integrity', async () => {
        const stubCorpus: RealPipelineGoldCorpus = {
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

        const runner: IExtractionJudgeRunner = {
            ConfigurationName: 'Canon Extraction Judge',
            ConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
            PromptName: 'Graph Extraction Judge',
            JudgeModelName: 'CrossVendor-Judge-Model',
            JudgeVendorName: 'OpenAI',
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

        expect(() => VerifyJudgedPrecisionSnapshot(snapshot)).not.toThrow();

        // Tampering with JudgedPrecision or vendor separation must fail verification
        const tamperedPrecision: JudgedPrecisionSnapshot = { ...snapshot, JudgedPrecision: 1 };
        expect(() => VerifyJudgedPrecisionSnapshot(tamperedPrecision)).toThrow('JudgedPrecision');

        const sameVendorSnapshot: JudgedPrecisionSnapshot = { ...snapshot, JudgeVendorName: 'Vertex AI' };
        expect(() => VerifyJudgedPrecisionSnapshot(sameVendorSnapshot)).toThrow(DistinctJudgeVendorError);
    });

    const committedJudgeArtifactPath = resolve(GOLD_SET_DIR, 'wave1b-judged-precision.json');

    it.runIf(existsSync(committedJudgeArtifactPath))(
        'validates the committed wave1b-judged-precision.json artifact uses a non-Google vendor and recorded spend',
        () => {
            const artifact = JSON.parse(readFileSync(committedJudgeArtifactPath, 'utf8')) as JudgedPrecisionSnapshot;
            expect(() => VerifyJudgedPrecisionSnapshot(artifact)).not.toThrow();
        },
    );
});
