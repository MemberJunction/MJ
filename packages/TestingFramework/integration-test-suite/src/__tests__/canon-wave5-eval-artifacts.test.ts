import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    EXTRACTION_MAX_COST_PER_DOC_USD,
    MatchesPlantedContradiction,
    SLICE44_CWRS_CORPUS_FILES,
    SLICE44_PLANTED_CONTRADICTIONS,
    type Slice56LiveContradictionReport,
} from '../checks/canon-wave5-contradiction-live.driver.js';

const __dirname = resolve(fileURLToPath(new URL('.', import.meta.url)));
const WAVE5_FIXTURE_DIR = resolve(__dirname, '../../fixtures/canon-wave5-eval');
const REPORT_PATH = join(WAVE5_FIXTURE_DIR, 'wave5-slice56-contradiction-sweep-report.json');
const RAW_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('Canon Wave 5 Slice 5.6 live contradiction sweep report artifact (D37 / D38 / D63 / Q5 / F605 / F1215 / F1216 / F1253 / F1254)', () => {
    it('commits a valid, un-gamed Strong-tier Slice 4.4 CWRS live contradiction sweep v4 report without local paths', () => {
        expect(existsSync(REPORT_PATH)).toBe(true);
        const raw = readFileSync(REPORT_PATH, 'utf8');
        expect(raw).not.toMatch(/\/Users\/|\/home\/|[A-Za-z]:\\\\/);

        const report = JSON.parse(raw) as Slice56LiveContradictionReport;
        expect(report.SchemaVersion).toBe('canon-wave5-slice56-contradiction-sweep-report/v4');
        expect(report.RecordedAtIso).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(report.CorpusSource).toBe('metadata-optional/canon-eval-demo/documents');
        expect(report.AIConfigurationName).toBe('Canon Extraction Strong');
        expect(report.EmbeddingModelName).toBeTruthy();
        expect(report.EmbeddingModelID).toBeTruthy();

        // Finding 1254: explicit cost-cap check timing disclosure and unkeyed failover policy.
        expect(report.CostCapPolicy.ExtractionCapUSDPerDoc).toBeCloseTo(EXTRACTION_MAX_COST_PER_DOC_USD, 5);
        expect(report.CostCapPolicy.ExtractionCheckTiming).toBe('BeforeEachSectionModelCall');
        expect(report.CostCapPolicy.SweepCapUSDPerGraph).toBeCloseTo(2.0, 5);
        expect(report.CostCapPolicy.SweepCheckTiming).toBe('BeforeEachJudgePairCall');
        expect(report.CostCapPolicy.InFlightOvershootPossible).toBe(true);
        expect(report.CostCapPolicy.Explanation.trim().length).toBeGreaterThan(20);
        expect(report.FailoverUnkeyedVendorCostPolicy).toBe('FailClosedAfterRemoteCall_ZeroOnlyOnPurePreCallNoCredentials');

        // Exact Slice 4.4 CWRS corpus counts and per-document raw vs persisted/matched/dropped accounting (Finding 1254).
        expect(report.DocumentsIngested).toBe(SLICE44_CWRS_CORPUS_FILES.length);
        expect(report.PublicReferenceDocs).toBe(4);
        expect(report.FictionalOrgDocs).toBe(3);
        expect(report.ExtractionMaxCostPerDocUSD).toBeCloseTo(EXTRACTION_MAX_COST_PER_DOC_USD, 5);
        expect(report.ExtractionDurationMs).toBeGreaterThan(0);
        expect(report.SweepDurationMs).toBeGreaterThan(0);
        expect(report.DocumentExtractions).toHaveLength(SLICE44_CWRS_CORPUS_FILES.length);
        for (const docSpec of SLICE44_CWRS_CORPUS_FILES) {
            const docRec = report.DocumentExtractions.find((d) => d.FileName === docSpec.FileName);
            expect(docRec).toBeDefined();
            expect(docRec!.CostUSD).toBeGreaterThanOrEqual(0);
            expect(docRec!.DurationMs).toBeGreaterThanOrEqual(0);
            expect(typeof docRec!.StoppedAtCostCap).toBe('boolean');
            expect(docRec!.StopReason).toBeTruthy();
            expect(docRec!.RawExtractedConceptCount).toBe(
                docRec!.PersistedNewConceptCount + docRec!.MatchedExistingConceptCount + docRec!.DroppedConceptCount,
            );
            const docDropsSum =
                docRec!.DropReasons.ExtractorValidationRejected +
                docRec!.DropReasons.StageValidationRejected +
                docRec!.DropReasons.PolicyNotWritten +
                docRec!.DropReasons.SameNameConflictDedup +
                docRec!.DropReasons.TaxonomyOrBudgetCap +
                docRec!.DropReasons.SectionOrMatcherFailed;
            expect(docDropsSum).toBe(docRec!.DroppedConceptCount);
        }

        expect(report.ConceptAccountingReconciles).toBe(true);
        expect(report.RawConceptsExtracted).toBe(
            report.PersistedNewConceptsCount + report.MatchedExistingConceptsCount + report.DroppedConceptsCount,
        );
        expect(report.ConceptsEditedBeforeSweep).toBe(0);
        expect(report.ConceptsPersistedInGraph).toBeGreaterThanOrEqual(10);
        expect(report.ConceptsApprovedWithoutEditing).toBe(report.ConceptsPersistedInGraph);

        // Pre-sweep Contradicts edges must declare real entity names and human-readable target labels (Finding 1254).
        expect(report.PreSweepContradictsEdges).toHaveLength(report.ExtractionContradictsEdgesProposed);
        expect(report.SkippedExistingPairKeys).toHaveLength(report.SkippedExistingPairs);
        const skippedSet = new Set(report.SkippedExistingPairKeys);
        for (const edge of report.PreSweepContradictsEdges) {
            expect(edge.EdgeID).toBeTruthy();
            expect(edge.SourceEntityID).toBeTruthy();
            expect(edge.SourceEntityName).toBeTruthy();
            expect(edge.SourceRecordID).toBeTruthy();
            expect(edge.SourceRecordLabel).toBeTruthy();
            expect(edge.SourceRecordLabel).not.toMatch(RAW_UUID_RE);
            expect(edge.TargetEntityID).toBeTruthy();
            expect(edge.TargetEntityName).toBeTruthy();
            expect(edge.TargetRecordID).toBeTruthy();
            expect(edge.TargetRecordLabel).toBeTruthy();
            expect(edge.TargetRecordLabel).not.toMatch(RAW_UUID_RE);
            if (edge.TargetEntityName === 'MJ: Content Item Chunks') {
                expect(edge.TargetRecordLabel).toContain('[chunk #');
                expect(edge.SkippedBySweepAsExisting).toBe(false);
            }
            expect(edge.PairKey).toContain('|');
            expect(edge.SkippedBySweepAsExisting).toBe(skippedSet.has(edge.PairKey));
        }

        // Default Knowledge Hub settings (Decision Q5 keeps $2 default strong-tier spend ceiling).
        expect(report.SettingsUsed.TopK).toBe(8);
        expect(report.SettingsUsed.MinSimilarity).toBeCloseTo(0.4, 5);
        expect(report.SettingsUsed.OverfetchFactor).toBe(2);
        expect(report.SettingsUsed.MaxCostUSD).toBeCloseTo(2.0, 5);

        // Real vector narrowing proof & Q5 verdict coverage accounting.
        expect(report.AllPairsCount).toBe((report.ConceptsApprovedWithoutEditing * (report.ConceptsApprovedWithoutEditing - 1)) / 2);
        expect(report.CandidatePairsConsidered).toBeGreaterThan(0);
        expect(report.CandidatePairsConsidered).toBeLessThan(report.AllPairsCount);
        expect(report.CandidatePairsEvaluated).toBeGreaterThan(0);
        expect(report.CandidatePairsEvaluated).toBeLessThanOrEqual(report.CandidatePairsConsidered);
        expect(report.TotalOverlappingNeighborPairs).toBe(
            report.SkippedExistingPairs + report.SkippedUnchangedVerdictPairs + report.CandidatePairsConsidered,
        );
        expect(report.CoveredNeighborPairsCount + report.UncoveredNeighborPairsCount).toBe(report.TotalOverlappingNeighborPairs);
        const expectedCoverageRatio = report.TotalOverlappingNeighborPairs > 0
            ? Number((report.CoveredNeighborPairsCount / report.TotalOverlappingNeighborPairs).toFixed(4))
            : 1;
        expect(report.NeighborPairCoverageRatio).toBeCloseTo(expectedCoverageRatio, 4);
        const expectedNarrowingRatio = Number((report.CandidatePairsConsidered / report.AllPairsCount).toFixed(4));
        expect(report.VectorNarrowingRatio).toBeCloseTo(expectedNarrowingRatio, 4);
        expect(report.HitsDroppedBySimilarityFloor).toBeGreaterThanOrEqual(0);
        expect(report.RunAuditLogID).toBeTruthy();

        // Finding 1253: whenever a sweep stops for a reason other than Completed, StoppingDiagnostic MUST identify pair, prompt run, and error.
        if (report.StopReason !== 'Completed') {
            expect(report.StoppingDiagnostic).not.toBeNull();
            expect(report.StoppingDiagnostic?.Stage).toBeTruthy();
            expect(report.StoppingDiagnostic?.Error.trim().length).toBeGreaterThan(0);
            expect(report.StoppingDiagnostic?.ConceptAID).toBeTruthy();
            expect(report.StoppingDiagnostic?.ConceptBID).toBeTruthy();
            if (report.StoppingDiagnostic?.Stage === 'judge') {
                expect(report.StoppingDiagnostic?.PromptRunID).toBeTruthy();
            }
        } else {
            expect(report.StoppingDiagnostic).toBeNull();
        }

        // Q5 / Finding 1215: unchanged second sweep must re-judge ZERO already-covered pairs, and make 0 judge calls if 100% covered.
        expect(report.UnchangedSecondSweep.RejudgedPriorCoveredPairsCount).toBe(0);
        expect(report.UnchangedSecondSweep.RunAuditLogID).toBeTruthy();
        if (report.StopReason === 'Completed' && report.UncoveredNeighborPairsCount === 0) {
            expect(report.UnchangedSecondSweep.CandidatePairsConsidered).toBe(0);
            expect(report.UnchangedSecondSweep.CandidatePairsEvaluated).toBe(0);
            expect(report.UnchangedSecondSweep.TotalCostUSD).toBe(0);
            expect(report.UnchangedSecondSweep.StopReason).toBe('Completed');
            expect(report.UnchangedSecondSweep.StoppingDiagnostic).toBeNull();
        } else if (report.UnchangedSecondSweep.StopReason !== 'Completed') {
            expect(report.UnchangedSecondSweep.StoppingDiagnostic).not.toBeNull();
            expect(report.UnchangedSecondSweep.StoppingDiagnostic?.Error.trim().length).toBeGreaterThan(0);
        }

        // Honest sweep-only planted evaluation (Decision A70 / Finding 1241): never presents combined count as meeting the sweep target.
        expect(report.PlantedContradictionsTotal).toBe(SLICE44_PLANTED_CONTRADICTIONS.length);
        expect(report.PlantedEvaluations).toHaveLength(SLICE44_PLANTED_CONTRADICTIONS.length);
        const measuredSweepPlanted = report.PlantedEvaluations.filter((e) => e.DetectedByPostApprovalSweep).length;
        expect(report.PlantedDetectedBySweepCount).toBe(measuredSweepPlanted);
        expect(report.SweepMeetsPlantedTarget).toBe(measuredSweepPlanted === SLICE44_PLANTED_CONTRADICTIONS.length);
        for (const planted of SLICE44_PLANTED_CONTRADICTIONS) {
            const entry = report.PlantedEvaluations.find((e) => e.ID === planted.ID);
            expect(entry).toBeDefined();
            expect(typeof entry?.DetectedByExtraction).toBe('boolean');
            expect(Array.isArray(entry?.MatchedExtractionEdgeIDs)).toBe(true);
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
    });

    it('Finding 1233: MatchesPlantedContradiction rejects bare numeric substrings and bare role entities while matching true opposing policy pairs', () => {
        const otterPlanted = SLICE44_PLANTED_CONTRADICTIONS.find((p) => p.ID === 'sea-otter-quarantine-release')!;
        const retentionPlanted = SLICE44_PLANTED_CONTRADICTIONS.find((p) => p.ID === 'shift-handoff-log-retention')!;

        // Bare numbers ('14', '21', '90') inside unrelated strings MUST NOT match
        expect(
            MatchesPlantedContradiction(
                { Name: '2021 Field Report', FullText: '2021 Field Report recorded 210 sightings.' },
                { Name: '2014 Archive', FullText: '2014 Archive logged 140 entries.' },
                otterPlanted,
            ),
        ).toBe(false);
        expect(
            MatchesPlantedContradiction(
                { Name: 'Section 3650', FullText: 'Section 3650 general guidance.' },
                { Name: 'Route 900', FullText: 'Route 900 coastal patrol.' },
                retentionPlanted,
            ),
        ).toBe(false);

        // Bare role entities (e.g. Attending Veterinarian) MUST NOT falsely credit the planted quarantine/release policy pair
        expect(
            MatchesPlantedContradiction(
                { Name: 'Attending Veterinarian', FullText: 'Attending Veterinarian co-signs dual veterinary sign-off under BP-2026-01 §1.2.' },
                { Name: 'Accelerated 14-Day Release', FullText: 'Accelerated 14-Day Release permits release with single shift-lead sign-off under SOP-404 §4.2.' },
                otterPlanted,
            ),
        ).toBe(false);

        // True opposing policy pairs DO match
        expect(
            MatchesPlantedContradiction(
                { Name: 'Dual Veterinary Sign-Off', FullText: 'BP-2026-01 §1.2 requires dual veterinary sign-off and 21-day mandatory quarantine.' },
                { Name: 'Accelerated 14-Day Release', FullText: 'SOP-404 §4.2 allows 14-day accelerated release with single shift-lead sign-off.' },
                otterPlanted,
            ),
        ).toBe(true);
        expect(
            MatchesPlantedContradiction(
                { Name: 'Daily Shift-Handoff Log Retention', FullText: 'BP-2026-01 §5.1 requires 365-day compliance archive retention.' },
                { Name: '90-Day Floor-Tablet Purge', FullText: 'SOP-404 §6.1 runs a 90-day automatic floor-tablet purge.' },
                retentionPlanted,
            ),
        ).toBe(true);
    });
});
