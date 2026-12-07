import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    EXTRACTION_MAX_COST_PER_DOC_USD,
    MatchesPlantedContradiction,
    ResolveContradictionSweepTier,
    SLICE44_CONTRADICTION_GROUNDING_MODE,
    SLICE44_CWRS_CORPUS_FILES,
    SLICE44_PLANTED_CONTRADICTIONS,
    type Slice56LiveContradictionReport,
} from '../checks/canon-wave5-contradiction-live.driver.js';
import { DEFAULT_CANON_EVAL_TARGETS } from '@memberjunction/content-pipeline';
import { AssertGoldSetRecallFloors, ResolveLiveEvalTier } from '../checks/canon-wave1b-extraction-live.checks.js';
import { FormatContradictionSweepSummaryLine } from '../checks/canon-wave5-contradiction-live.checks.js';

const __dirname = resolve(fileURLToPath(new URL('.', import.meta.url)));
const WAVE5_FIXTURE_DIR = resolve(__dirname, '../../fixtures/canon-wave5-eval');
const REPORT_PATH = join(WAVE5_FIXTURE_DIR, 'wave5-slice56-contradiction-sweep-report.json');

describe('Canon Wave 5 Slice 5.6 live contradiction sweep report artifact (D37 / D38 / D63 / F605 / F1216 / F1232 / F1233 / F1241)', () => {
    it('commits a valid, un-gamed Strong-tier Slice 4.4 CWRS live contradiction sweep report satisfying Decision A70 without local paths', () => {
        expect(existsSync(REPORT_PATH)).toBe(true);
        const raw = readFileSync(REPORT_PATH, 'utf8');
        expect(raw).not.toMatch(/\/Users\/|\/home\/|[A-Za-z]:\\\\/);

        const report = JSON.parse(raw) as Slice56LiveContradictionReport;
        expect(report.SchemaVersion).toBe('canon-wave5-slice56-contradiction-sweep-report/v3');
        expect(report.RecordedAtIso).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(report.CorpusSource).toContain('fixtures/canon-wave4-eval');
        expect(report.AIConfigurationName).toBe('Canon Extraction Strong');
        expect(report.EmbeddingModelName).toBeTruthy();
        expect(report.EmbeddingModelID).toBeTruthy();

        // Exact Slice 4.4 CWRS corpus counts and per-document D38 extraction budget/stop accounting (Finding 1241).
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
            expect(docRec?.CostUSD).toBeGreaterThanOrEqual(0);
            expect(docRec?.DurationMs).toBeGreaterThanOrEqual(0);
            expect(typeof docRec?.StoppedAtCostCap).toBe('boolean');
            expect(docRec?.StopReason).toBeTruthy();
        }

        // Un-gamed protocol (Finding 1216 / 1226): concepts approved verbatim with zero edits.
        expect(report.ConceptsEditedBeforeSweep).toBe(0);
        expect(report.ConceptsExtracted).toBeGreaterThanOrEqual(10);
        expect(report.ConceptsApprovedWithoutEditing).toBe(report.ConceptsExtracted);

        // Pre-sweep Contradicts edges and skipped pair keys explicitly listed for auditability (Decision A70 / Finding 1241).
        expect(report.PreSweepContradictsEdges).toHaveLength(report.ExtractionContradictsEdgesProposed);
        expect(report.SkippedExistingPairKeys).toHaveLength(report.SkippedExistingPairs);
        const skippedSet = new Set(report.SkippedExistingPairKeys);
        for (const edge of report.PreSweepContradictsEdges) {
            expect(edge.EdgeID).toBeTruthy();
            expect(edge.PairKey).toContain('|');
            expect(edge.SkippedBySweepAsExisting).toBe(skippedSet.has(edge.PairKey));
        }

        // Default Knowledge Hub settings (no caller overrides).
        expect(report.SettingsUsed.TopK).toBe(8);
        expect(report.SettingsUsed.MinSimilarity).toBeCloseTo(0.4, 5);
        expect(report.SettingsUsed.OverfetchFactor).toBe(2);
        expect(report.SettingsUsed.MaxCostUSD).toBeCloseTo(2.0, 5);

        // Real vector narrowing proof (D63 / Finding 1241): computed strictly from CandidatePairsConsidered, NOT CostCap-truncated CandidatePairsEvaluated.
        expect(report.AllPairsCount).toBe((report.ConceptsApprovedWithoutEditing * (report.ConceptsApprovedWithoutEditing - 1)) / 2);
        expect(report.CandidatePairsConsidered).toBeGreaterThan(0);
        expect(report.CandidatePairsConsidered).toBeLessThan(report.AllPairsCount);
        expect(report.CandidatePairsEvaluated).toBeGreaterThan(0);
        expect(report.CandidatePairsEvaluated).toBeLessThanOrEqual(report.CandidatePairsConsidered);
        const expectedNarrowingRatio = Number((report.CandidatePairsConsidered / report.AllPairsCount).toFixed(4));
        expect(report.VectorNarrowingRatio).toBeCloseTo(expectedNarrowingRatio, 4);
        expect(report.HitsDroppedBySimilarityFloor).toBeGreaterThanOrEqual(0);
        expect(report.RunAuditLogID).toBeTruthy();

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

    it('configures valid GroundingMode none for IT223 Slice 4.4 CWRS live runs (never unsupported concepts-only fallback to full-canon)', () => {
        expect(SLICE44_CONTRADICTION_GROUNDING_MODE).toBe('none');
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

    it('defaults IT202 and IT223 live tier selectors to DRAFT/draft under the 7 Dec ruling while preserving STRONG opt-in', () => {
        expect(ResolveLiveEvalTier(undefined)).toBe('DRAFT');
        expect(ResolveLiveEvalTier('')).toBe('DRAFT');
        expect(ResolveLiveEvalTier('draft')).toBe('DRAFT');
        expect(ResolveLiveEvalTier('STRONG')).toBe('STRONG');
        expect(() => ResolveLiveEvalTier('unknown')).toThrow("Invalid CANON_EVAL_TIER");

        expect(ResolveContradictionSweepTier(undefined)).toBe('draft');
        expect(ResolveContradictionSweepTier('')).toBe('draft');
        expect(ResolveContradictionSweepTier('DRAFT')).toBe('draft');
        expect(ResolveContradictionSweepTier('strong')).toBe('strong');
        expect(() => ResolveContradictionSweepTier('unknown')).toThrow("Invalid CANON_CONTRADICTION_SWEEP_TIER");
    });

    it('1373: AssertGoldSetRecallFloors enforces Draft recall floors under DRAFT and D50 Strong floors under STRONG', () => {
        const targets = DEFAULT_CANON_EVAL_TARGETS;
        // Draft below concept floor fails
        expect(() =>
            AssertGoldSetRecallFloors({
                Tier: 'DRAFT',
                ConceptRecall: targets.DraftTargetConceptRecall - 0.01,
                EdgeRecall: targets.DraftTargetEdgeRecall + 0.05,
                Targets: targets,
                ArtifactPath: 'draft-fail-concept.json',
            }),
        ).toThrow('canon.eval.draftTargetConceptRecall');

        // Draft below edge floor fails
        expect(() =>
            AssertGoldSetRecallFloors({
                Tier: 'DRAFT',
                ConceptRecall: targets.DraftTargetConceptRecall + 0.08,
                EdgeRecall: targets.DraftTargetEdgeRecall - 0.01,
                Targets: targets,
                ArtifactPath: 'draft-fail-edge.json',
            }),
        ).toThrow('canon.eval.draftTargetEdgeRecall');

        // Draft meeting/exceeding Draft floors (while still below D50 Strong floors) passes
        expect(() =>
            AssertGoldSetRecallFloors({
                Tier: 'DRAFT',
                ConceptRecall: 0.4783,
                EdgeRecall: 0.3333,
                Targets: targets,
                ArtifactPath: 'draft-pass.json',
            }),
        ).not.toThrow();

        // Strong above Draft floors but below D50 Strong floors still fails
        expect(() =>
            AssertGoldSetRecallFloors({
                Tier: 'STRONG',
                ConceptRecall: 0.5435,
                EdgeRecall: 0.4583,
                Targets: targets,
                ArtifactPath: 'strong-fail.json',
            }),
        ).toThrow('canon.eval.targetConceptRecall');

        // Strong meeting/exceeding D50 Strong floors passes
        expect(() =>
            AssertGoldSetRecallFloors({
                Tier: 'STRONG',
                ConceptRecall: targets.TargetConceptRecall,
                EdgeRecall: targets.TargetEdgeRecall,
                Targets: targets,
                ArtifactPath: 'strong-pass.json',
            }),
        ).not.toThrow();
    });

    it('1375: FormatContradictionSweepSummaryLine prints resolved report.Tier and Config name directly without guessing', () => {
        const strongReport = JSON.parse(readFileSync(REPORT_PATH, 'utf8')) as Slice56LiveContradictionReport;
        const strongLine = FormatContradictionSweepSummaryLine({
            ...strongReport,
            Tier: 'STRONG',
        });
        expect(strongLine).toContain('[W5CL1] Tier=STRONG Config=Canon Extraction Strong ');

        // Explicit report.Tier overrides any naming convention on AIConfigurationName
        const customDraftLine = FormatContradictionSweepSummaryLine({
            ...strongReport,
            Tier: 'DRAFT',
            AIConfigurationName: 'Custom Strong-Named Config',
        });
        expect(customDraftLine).toContain('[W5CL1] Tier=DRAFT Config=Custom Strong-Named Config ');

        // Legacy frozen artifacts without Tier do not infer from config name
        const legacyLine = FormatContradictionSweepSummaryLine(strongReport);
        expect(legacyLine).toContain('[W5CL1] Tier=UNKNOWN Config=Canon Extraction Strong ');
    });
});
