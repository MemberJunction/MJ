import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    SLICE44_CWRS_CORPUS_FILES,
    SLICE44_PLANTED_CONTRADICTIONS,
    type Slice56LiveContradictionReport,
} from '../checks/canon-wave5-contradiction-live.driver.js';

const __dirname = resolve(fileURLToPath(new URL('.', import.meta.url)));
const WAVE5_FIXTURE_DIR = resolve(__dirname, '../../fixtures/canon-wave5-eval');
const REPORT_PATH = join(WAVE5_FIXTURE_DIR, 'wave5-slice56-contradiction-sweep-report.json');
const DRAFT_REPORT_PATH = join(WAVE5_FIXTURE_DIR, 'wave5-slice56-contradiction-sweep-report-draft.json');

function assertCommonReportInvariants(
    reportPath: string,
    expectedAIConfigurationName: string,
    requireEmbeddingMetadata: boolean
): Slice56LiveContradictionReport {
    expect(existsSync(reportPath)).toBe(true);
    const raw = readFileSync(reportPath, 'utf8');
    expect(raw).not.toMatch(/\/Users\/|\/home\/|[A-Za-z]:\\\\/);

    const report = JSON.parse(raw) as Slice56LiveContradictionReport;
    expect(report.SchemaVersion).toBe('canon-wave5-slice56-contradiction-sweep-report/v2');
    expect(report.RecordedAtIso).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(report.CorpusSource).toContain('fixtures/canon-wave4-eval');
    expect(report.AIConfigurationName).toBe(expectedAIConfigurationName);
    if (requireEmbeddingMetadata) {
        expect(report.EmbeddingModelName).toBeTruthy();
        expect(report.EmbeddingModelID).toBeTruthy();
    }

    // Exact Slice 4.4 CWRS corpus counts (4 public reference + 3 fictional org docs).
    expect(report.DocumentsIngested).toBe(SLICE44_CWRS_CORPUS_FILES.length);
    expect(report.PublicReferenceDocs).toBe(4);
    expect(report.FictionalOrgDocs).toBe(3);

    // Un-gamed protocol (Finding 1216): concepts approved verbatim with zero edits.
    expect(report.ConceptsEditedBeforeSweep).toBe(0);
    expect(report.ConceptsExtracted).toBeGreaterThanOrEqual(10);
    expect(report.ConceptsApprovedWithoutEditing).toBe(report.ConceptsExtracted);

    // Default Knowledge Hub settings (no caller overrides).
    expect(report.SettingsUsed.TopK).toBe(8);
    expect(report.SettingsUsed.MinSimilarity).toBeCloseTo(0.4, 5);
    expect(report.SettingsUsed.OverfetchFactor).toBe(2);
    expect(report.SettingsUsed.MaxCostUSD).toBeCloseTo(2.0, 5);

    // Vector narrowing proof (D63): strictly fewer candidate pairs judged than all pairs.
    expect(report.AllPairsCount).toBe((report.ConceptsApprovedWithoutEditing * (report.ConceptsApprovedWithoutEditing - 1)) / 2);
    expect(report.CandidatePairsEvaluated).toBeGreaterThan(0);
    expect(report.CandidatePairsEvaluated).toBeLessThan(report.AllPairsCount);
    expect(report.VectorNarrowingRatio).toBeGreaterThan(0);
    expect(report.VectorNarrowingRatio).toBeLessThan(1);
    expect(report.HitsDroppedBySimilarityFloor).toBeGreaterThanOrEqual(0);
    expect(report.RunAuditLogID).toBeTruthy();

    // Honest planted-contradiction evaluation structure (both planted CWRS clauses accounted for).
    expect(report.PlantedContradictionsTotal).toBe(SLICE44_PLANTED_CONTRADICTIONS.length);
    expect(report.PlantedEvaluations).toHaveLength(SLICE44_PLANTED_CONTRADICTIONS.length);
    for (const planted of SLICE44_PLANTED_CONTRADICTIONS) {
        const entry = report.PlantedEvaluations.find((e) => e.ID === planted.ID);
        expect(entry).toBeDefined();
        expect(typeof entry?.DetectedByExtraction).toBe('boolean');
        expect(typeof entry?.DetectedByPostApprovalSweep).toBe('boolean');
    }

    // Sweep match count consistency.
    expect(report.SweepMatches).toHaveLength(report.ContradictionsFoundBySweep);
    for (const match of report.SweepMatches) {
        expect(match.ConceptAID).toBeTruthy();
        expect(match.ConceptBID).toBeTruthy();
        expect(match.EdgeID).toBeTruthy();
        expect(match.ProposalID).toBeTruthy();
        expect(match.ApprovalRequestID).toBeTruthy();
        expect(match.Similarity).toBeGreaterThanOrEqual(report.SettingsUsed.MinSimilarity);
    }

    return report;
}

describe('Canon Wave 5 Slice 5.6 live contradiction sweep report artifact (D37 / D63 / F605 / F1216 / F1232)', () => {
    it('commits a valid, un-gamed Strong-tier Slice 4.4 CWRS live contradiction sweep report without local paths', () => {
        const report = assertCommonReportInvariants(REPORT_PATH, 'Canon Extraction Strong', true);
        expect(report.PlantedDetectedCombinedCount).toBe(SLICE44_PLANTED_CONTRADICTIONS.length);
    });

    it('commits a valid companion Draft-tier Slice 4.4 CWRS report completing all candidate pairs', () => {
        const report = assertCommonReportInvariants(DRAFT_REPORT_PATH, 'Canon Extraction Draft', false);
        expect(report.StopReason).toBe('Completed');
        expect(report.ContradictionsFoundBySweep).toBeGreaterThan(0);
    });
});
