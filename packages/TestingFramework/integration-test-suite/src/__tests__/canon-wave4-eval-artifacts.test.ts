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
    readonly DraftedQuestionsCommitSHA: string;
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

    it('keeps demonstration fixtures inside a private non-published package with full provenance headers', () => {
        const pkg = JSON.parse(readFileSync(PKG_JSON_PATH, 'utf8')) as { private?: boolean };
        expect(pkg.private).toBe(true);

        for (const filename of publicDocs) {
            const fullPath = join(FIXTURE_DIR, filename);
            expect(existsSync(fullPath), `Missing public doc ${filename}`).toBe(true);
            const text = readFileSync(fullPath, 'utf8');
            expect(text).toContain('Source URL:');
            expect(text).toContain('Retrieval Date:');
            expect(text).toContain('CC BY-SA 4.0');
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

    it('records the completed live evaluation report with distinct vendors, D61 promotion states, all 120 answer texts, and spend within ceiling', () => {
        const reportPath = join(FIXTURE_DIR, 'eval-report-v1.json');
        expect(existsSync(reportPath)).toBe(true);
        const report = JSON.parse(readFileSync(reportPath, 'utf8')) as EvalReportFile;

        // Condition #4: committed drafted questions before answering, strictly distinct drafter/judge vs answering vendor
        expect(report.DraftedQuestionsCommitSHA).toMatch(/^[0-9a-f]{40}$/i);
        expect(report.Models.Answering.VendorName.toLowerCase()).not.toBe(report.Models.Judge.VendorName.toLowerCase());
        expect(report.Models.Answering.VendorName.toLowerCase()).not.toBe(report.Models.Drafter.VendorName.toLowerCase());
        expect(report.Models.Answering.ObservedRuntimeModelIDs.length).toBeGreaterThan(0);
        expect(report.Models.Judge.ObservedRuntimeModelIDs.length).toBeGreaterThan(0);

        // Condition #1 & #2: measured cost within $6.00 approved ceiling
        expect(report.SpendAndTelemetry.TotalMeasuredCostUSD).toBeGreaterThan(0);
        expect(report.SpendAndTelemetry.TotalMeasuredCostUSD).toBeLessThanOrEqual(6.0);
        expect(report.SpendAndTelemetry.TotalAPICalls).toBeGreaterThanOrEqual(240);

        // D61 ingest + gated promotion states (Approved, Provisional SOP, Proposed employee note)
        expect(report.CWRSTestGraphIngestSummary.DocumentsIngested).toBe(7);
        expect(report.CWRSTestGraphIngestSummary.ConceptsApproved).toBeGreaterThan(0);
        expect(report.CWRSTestGraphIngestSummary.ConceptsProvisional).toBeGreaterThan(0);
        expect(report.CWRSTestGraphIngestSummary.ConceptsKeptProposedD61).toBeGreaterThan(0);

        // D51 & Condition #2 & #5: >=30 per graph, both groups reported, every answer's full text stored (120 answers)
        expect(report.OverallSummary.QuestionCount).toBeGreaterThanOrEqual(60);
        expect(report.ByGraph.MJCanon.Overall.QuestionCount).toBeGreaterThanOrEqual(30);
        expect(report.ByGraph.CWRSTestGraph.Overall.QuestionCount).toBeGreaterThanOrEqual(30);
        expect(report.ByGraph.MJCanon.GeneralKnowledge.QuestionCount).toBeGreaterThan(0);
        expect(report.ByGraph.MJCanon.DocumentOnly.QuestionCount).toBeGreaterThan(0);
        expect(report.ByGraph.CWRSTestGraph.GeneralKnowledge.QuestionCount).toBeGreaterThan(0);
        expect(report.ByGraph.CWRSTestGraph.DocumentOnly.QuestionCount).toBeGreaterThan(0);

        expect(report.PerQuestionVerdicts.length).toBe(report.OverallSummary.QuestionCount);
        for (const v of report.PerQuestionVerdicts) {
            expect(v.CanonOnAnswerText.trim().length, `Missing CanonOn answer text for ${v.QuestionID}`).toBeGreaterThan(0);
            expect(v.CanonOffAnswerText.trim().length, `Missing CanonOff answer text for ${v.QuestionID}`).toBeGreaterThan(0);
        }
    });
});
