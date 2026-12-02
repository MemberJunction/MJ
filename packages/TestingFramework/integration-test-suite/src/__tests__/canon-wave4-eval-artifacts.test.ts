import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = resolve(fileURLToPath(new URL('.', import.meta.url)));
const FIXTURE_DIR = resolve(__dirname, '../../fixtures/canon-wave4-eval');
const PKG_JSON_PATH = resolve(__dirname, '../../package.json');

interface EvalModelRecord {
    readonly ModelName: string;
    readonly VendorName: string;
    readonly APIName: string;
    readonly ObservedRuntimeModelIDs: readonly string[];
}

interface DraftedQuestion {
    readonly QuestionID: string;
    readonly GraphName: string;
    readonly QuestionGroup: 'general-knowledge' | 'document-only';
    readonly QuestionText: string;
    readonly CanonicalAnswer: string;
    readonly SeedEntityNames: readonly string[];
}

interface DraftedQuestionsFile {
    readonly SchemaVersion: string;
    readonly DrafterModel: EvalModelRecord;
    readonly QuestionCounts: {
        readonly Total: number;
        readonly MJCanon: { readonly Total: number; readonly GeneralKnowledge: number; readonly DocumentOnly: number };
        readonly CWRSTestGraph: { readonly Total: number; readonly GeneralKnowledge: number; readonly DocumentOnly: number };
    };
    readonly Graphs: ReadonlyArray<{
        readonly GraphName: string;
        readonly Questions: readonly DraftedQuestion[];
    }>;
}

interface EvalReportFile {
    readonly SchemaVersion: string;
    readonly RunID?: string;
    readonly StartedAtIso?: string;
    readonly CompletedAtIso?: string;
    readonly CodeCommitSHA?: string;
    readonly DraftedQuestionsCommitSHA: string;
    readonly CacheProvenance?: {
        readonly CacheDirectory?: string;
        readonly EmptyAtStart: boolean;
        readonly ReusedPriorRunCache: boolean;
        readonly CachedVerdictsRead?: number;
        readonly SinglePassSingleJudgeModel?: boolean;
    };
    readonly PriorAttemptsSummary?: {
        readonly ExceedsSixDollarCeilingAcrossAllAttempts: boolean;
        readonly TotalExactMeasuredCompletedRunsUSD: number;
        readonly TotalEstimatedAcrossAllAttemptsUSD: number;
    };
    readonly ArmScopingAndLimitsDisclosure?: {
        readonly Summary: string;
    };
    readonly JudgeProtocol: string;
    readonly ExecutionPath: string;
    readonly Models: {
        readonly Answering: EvalModelRecord;
        readonly Drafter: EvalModelRecord;
        readonly Extractor: EvalModelRecord;
        readonly Judge: EvalModelRecord;
        readonly Embedding: EvalModelRecord;
    };
    readonly SpendAndTelemetry: {
        readonly ApprovedCeilingUSD: number;
        readonly TotalMeasuredCostUSD: number;
        readonly TotalAPICalls: number;
        readonly TotalTokens: number;
    };
    readonly CWRSTestGraphIngestSummary: {
        readonly DocumentsIngested: number;
        readonly PublicReferenceDocs: number;
        readonly FictionalOrgDocs: number;
        readonly ConceptsExtracted: number;
        readonly ConceptsApproved: number;
        readonly ConceptsProvisional: number;
        readonly ConceptsKeptProposedD61: number;
    };
    readonly OverallSummary: {
        readonly QuestionCount: number;
        readonly ContextMatchedCount: number;
        readonly D50Targets?: Record<string, { readonly Status: 'met' | 'missed' }>;
    };
    readonly ByGraph: {
        readonly MJCanon: {
            readonly Overall: { readonly QuestionCount: number };
            readonly GeneralKnowledge: { readonly QuestionCount: number };
            readonly DocumentOnly: { readonly QuestionCount: number };
        };
        readonly CWRSTestGraph: {
            readonly Overall: { readonly QuestionCount: number };
            readonly GeneralKnowledge: { readonly QuestionCount: number };
            readonly DocumentOnly: { readonly QuestionCount: number };
        };
    };
    readonly PerQuestionVerdicts: ReadonlyArray<{
        readonly QuestionID: string;
        readonly GraphName: string;
        readonly QuestionGroup: 'general-knowledge' | 'document-only';
        readonly CanonOnAnswerText: string;
        readonly CanonOffAnswerText: string;
        readonly Outcome: string;
        readonly JudgeInputStripped?: boolean;
        readonly JudgeModel?: {
            readonly ModelName: string;
            readonly VendorName: string;
            readonly APIName: string;
            readonly ObservedRuntimeModelID: string;
        };
    }>;
}

describe('Canon Wave 4 Slice 4.4 demonstration corpus & evaluation artifacts (D51 / D61)', () => {
    const publicDocs = [
        'public-snow-leopard.md',
        'public-sea-otter.md',
        'public-monarch-butterfly.md',
        'public-giant-pacific-octopus.md',
    ];
    const orgDocs = [
        'org-policy-cwrs-intake-and-release.md',
        'org-sop-marine-mammal-rehab.md',
        'org-decisions-2026-q1-field-notes.md',
    ];

    it('keeps demonstration fixtures inside a private non-published package with full CC BY-SA 4.0 and fictional provenance headers', () => {
        const pkg = JSON.parse(readFileSync(PKG_JSON_PATH, 'utf8')) as { private?: boolean };
        expect(pkg.private).toBe(true);

        for (const filename of publicDocs) {
            const fullPath = join(FIXTURE_DIR, filename);
            expect(existsSync(fullPath), `Missing public doc ${filename}`).toBe(true);
            const text = readFileSync(fullPath, 'utf8');
            expect(text).toContain('Source URL:');
            expect(text).toContain('Wikipedia contributors');
            expect(text).toContain('Retrieval Date:');
            expect(text).toContain('CC BY-SA 4.0');
            expect(text.toLowerCase()).toContain('abridged');
        }

        for (const filename of orgDocs) {
            const fullPath = join(FIXTURE_DIR, filename);
            expect(existsSync(fullPath), `Missing fictional org doc ${filename}`).toBe(true);
            const text = readFileSync(fullPath, 'utf8');
            expect(text.toLowerCase()).toContain('fictional');
            expect(text.toLowerCase()).toContain('not seeded or published');
        }
    });

    it('commits at least 30 drafted questions per graph split across both D51 question groups', () => {
        const draftedPath = join(FIXTURE_DIR, 'drafted-questions-v1.json');
        expect(existsSync(draftedPath)).toBe(true);
        const drafted = JSON.parse(readFileSync(draftedPath, 'utf8')) as DraftedQuestionsFile;

        expect(drafted.Graphs).toHaveLength(2);
        expect(drafted.QuestionCounts.Total).toBeGreaterThanOrEqual(60);
        expect(drafted.QuestionCounts.MJCanon.Total).toBeGreaterThanOrEqual(30);
        expect(drafted.QuestionCounts.CWRSTestGraph.Total).toBeGreaterThanOrEqual(30);

        for (const graph of drafted.Graphs) {
            expect(graph.Questions.length).toBeGreaterThanOrEqual(30);
            const gk = graph.Questions.filter((q) => q.QuestionGroup === 'general-knowledge');
            const docOnly = graph.Questions.filter((q) => q.QuestionGroup === 'document-only');
            expect(gk.length).toBeGreaterThanOrEqual(10);
            expect(docOnly.length).toBeGreaterThanOrEqual(10);
            for (const q of graph.Questions) {
                expect(q.QuestionText.trim().length).toBeGreaterThan(10);
                expect(q.CanonicalAnswer.trim().length).toBeGreaterThan(0);
            }
        }
    });

    it('preserves eval-report-v1.json and eval-report-v2.json (with no local user paths), and validates single-pass eval-report-v3.json', () => {
        // v1 & v2 preserved, with zero local /Users/ paths (Finding 569)
        const v1Path = join(FIXTURE_DIR, 'eval-report-v1.json');
        const v2Path = join(FIXTURE_DIR, 'eval-report-v2.json');
        expect(existsSync(v1Path)).toBe(true);
        expect(existsSync(v2Path)).toBe(true);
        const v2Raw = readFileSync(v2Path, 'utf8');
        expect(v2Raw).not.toContain('/Users/');
        const v2Report = JSON.parse(v2Raw) as EvalReportFile;

        // v3 is the authoritative single-pass single-model re-judge (Findings 565, 566, 569, 572)
        const v3Path = join(FIXTURE_DIR, 'eval-report-v3.json');
        expect(existsSync(v3Path)).toBe(true);
        const v3Raw = readFileSync(v3Path, 'utf8');
        expect(v3Raw).not.toContain('/Users/');
        const report = JSON.parse(v3Raw) as EvalReportFile;

        // Finding 551 & 565: provable run metadata + empty scratch cache + 0 cached verdicts + 1 judge model
        expect(report.SchemaVersion).toBe('canon-slice44-eval-report/v3');
        expect(report.RunID).toBeTruthy();
        expect(report.StartedAtIso).toBeTruthy();
        expect(report.CompletedAtIso).toBeTruthy();
        expect(report.CodeCommitSHA).toMatch(/^[0-9a-f]{40}$/i);
        expect(report.DraftedQuestionsCommitSHA).toMatch(/^[0-9a-f]{40}$/i);
        expect(report.CacheProvenance?.EmptyAtStart).toBe(true);
        expect(report.CacheProvenance?.ReusedPriorRunCache).toBe(false);
        expect(report.CacheProvenance?.CachedVerdictsRead).toBe(0);
        expect(report.CacheProvenance?.SinglePassSingleJudgeModel).toBe(true);
        expect(report.PriorAttemptsSummary).toBeDefined();
        expect(report.ArmScopingAndLimitsDisclosure?.Summary).toBeTruthy();
        expect(report.OverallSummary.D50Targets).toBeDefined();

        // Finding 550 & 565: strict 3-vendor separation AND single judge model (mistral-large-2512)
        const ansVendor = report.Models.Answering.VendorName.toLowerCase();
        const judgeVendor = report.Models.Judge.VendorName.toLowerCase();
        const extractorVendor = report.Models.Extractor.VendorName.toLowerCase();
        const drafterVendor = report.Models.Drafter.VendorName.toLowerCase();
        expect(judgeVendor).not.toBe(ansVendor);
        expect(judgeVendor).not.toBe(extractorVendor);
        expect(drafterVendor).not.toBe(ansVendor);
        expect(report.Models.Judge.APIName).toBe('mistral-large-2512');
        expect(report.Models.Judge.ObservedRuntimeModelIDs).toEqual(['mistral-large-2512']);
        expect(report.Models.Answering.ObservedRuntimeModelIDs.length).toBeGreaterThan(0);
        expect(report.Models.Extractor.ObservedRuntimeModelIDs.length).toBeGreaterThan(0);

        // Spend telemetry recorded
        expect(report.SpendAndTelemetry.TotalMeasuredCostUSD).toBeGreaterThan(0);
        expect(report.SpendAndTelemetry.TotalAPICalls).toBeGreaterThanOrEqual(240);

        // D61 ingest + promotion
        expect(report.CWRSTestGraphIngestSummary.DocumentsIngested).toBe(7);
        expect(report.CWRSTestGraphIngestSummary.ConceptsExtracted).toBeGreaterThan(0);
        expect(report.CWRSTestGraphIngestSummary.ConceptsApproved).toBeGreaterThan(0);
        expect(report.CWRSTestGraphIngestSummary.ConceptsProvisional).toBeGreaterThan(0);

        // D51: >=30 per graph, both groups, blinded judge, all 120 answers identical to v2, JudgeModel on every verdict
        expect(report.OverallSummary.QuestionCount).toBe(60);
        expect(report.ByGraph.MJCanon.Overall.QuestionCount).toBe(30);
        expect(report.ByGraph.CWRSTestGraph.Overall.QuestionCount).toBe(30);
        expect(report.ByGraph.MJCanon.GeneralKnowledge.QuestionCount).toBe(15);
        expect(report.ByGraph.MJCanon.DocumentOnly.QuestionCount).toBe(15);
        expect(report.ByGraph.CWRSTestGraph.GeneralKnowledge.QuestionCount).toBe(15);
        expect(report.ByGraph.CWRSTestGraph.DocumentOnly.QuestionCount).toBe(15);

        const v2ById = new Map(v2Report.PerQuestionVerdicts.map((v) => [v.QuestionID, v]));
        expect(report.PerQuestionVerdicts.length).toBe(60);
        for (const v of report.PerQuestionVerdicts) {
            const v2v = v2ById.get(v.QuestionID);
            expect(v2v).toBeDefined();
            expect(v.CanonOnAnswerText).toBe(v2v!.CanonOnAnswerText);
            expect(v.CanonOffAnswerText).toBe(v2v!.CanonOffAnswerText);
            expect(v.JudgeInputStripped).toBe(true);
            expect(v.JudgeModel?.APIName).toBe('mistral-large-2512');
            expect(v.JudgeModel?.ObservedRuntimeModelID).toBe('mistral-large-2512');
        }
    });
});
