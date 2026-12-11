/**
 * @fileoverview Integration check bundle `'canon-wave5-contradiction-live'` (`IT223`, `W5CL1`):
 * Live-model end-to-end Contradiction Sweep over the Slice 4.4 CWRS invented-document corpus
 * (Wave 5 Slice 5.6 / D37 / D63 / Findings 605 & 1216).
 *
 * Belongs to the `Integration Tests — Live Model` suite (`RequiresLiveModel: true`).
 * Skips cleanly via `SkipCheck` when required live LLM keys or a writable Canon vector index are
 * not configured in the environment.
 *
 * When `CANON_CONTRADICTION_SWEEP_WRITE_REPORT=1`, persists the verbatim honest run report to
 * `packages/TestingFramework/integration-test-suite/fixtures/canon-wave5-eval/wave5-slice56-contradiction-sweep-report.json`.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import '@memberjunction/ai-gemini';
import '@memberjunction/ai-anthropic';
import '@memberjunction/ai-openai';
import '@memberjunction/ai-segmentation';
import '@memberjunction/actions-content-autotag';
import {
    CheckSlice56LivePrerequisites,
    LocateSlice44FixtureDir,
    RunSlice44ContradictionSweepLive,
    SLICE44_CWRS_CORPUS_FILES,
    type Slice56LiveContradictionReport,
} from './canon-wave5-contradiction-live.driver';

const BUNDLE = 'canon-wave5-contradiction-live';

/** Formats the concise `[W5CL1]` summary line including the resolved extraction tier and configuration name. */
export function FormatContradictionSweepSummaryLine(report: Slice56LiveContradictionReport): string {
    const configName = report.AIConfigurationName;
    const tier = report.Tier ?? 'UNKNOWN';
    return (
        `[W5CL1] Tier=${tier} Config=${configName} CWRS 7 docs: ` +
        `raw=${report.RawConceptsExtracted} persisted=${report.PersistedNewConceptsCount} ` +
        `matched=${report.MatchedExistingConceptsCount} dropped=${report.DroppedConceptsCount} ` +
        `concepts=${report.ConceptsApprovedWithoutEditing} (edited=0), ` +
        `passes=${report.CoveragePassesCount}, considered=${report.CandidatePairsConsidered}/${report.AllPairsCount} (ratio=${report.VectorNarrowingRatio}), ` +
        `judged=${report.CandidatePairsEvaluated}, covered=${report.CoveredNeighborPairsCount}/${report.TotalOverlappingNeighborPairs} ` +
        `(${(report.NeighborPairCoverageRatio * 100).toFixed(1)}%), finalUnchangedJudged=${report.UnchangedSecondSweep.CandidatePairsEvaluated} ` +
        `(skippedVerdicts=${report.UnchangedSecondSweep.SkippedUnchangedVerdictPairs}), ` +
        `droppedLowSim=${report.HitsDroppedBySimilarityFloor}, ` +
        `sweepFound=${report.ContradictionsFoundBySweep}, extractionProposed=${report.ExtractionContradictsEdgesProposed}, ` +
        `plantedSweep=${report.PlantedDetectedBySweepCount}/${report.PlantedContradictionsTotal}, ` +
        `plantedExtraction=${report.PlantedDetectedByExtractionCount}/${report.PlantedContradictionsTotal}, ` +
        `sweepMeetsTarget=${report.SweepMeetsPlantedTarget}, stop=${report.StopReason}, ` +
        `extractionCost=$${report.ExtractionTotalCostUSD.toFixed(6)} (${report.ExtractionDurationMs}ms), ` +
        `sweepCost=$${report.TotalSweepCostUSD.toFixed(6)} (${report.SweepDurationMs}ms), audit=${report.RunAuditLogID}`
    );
}

async function runW5ContradictionLiveCheck(ctx: IntegrationCheckContext): Promise<void> {
    const prereq = await CheckSlice56LivePrerequisites(ctx.User, ctx.Provider);
    if (!prereq.Ready) {
        SkipCheck(`canon-wave5-contradiction-live skipped: ${prereq.SkipReason ?? 'prerequisites not configured'}`);
        return;
    }

    const report = await RunSlice44ContradictionSweepLive({
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });

    AssertEqual(report.DocumentsIngested, SLICE44_CWRS_CORPUS_FILES.length, 'W5CL1: must ingest all 7 Slice 4.4 CWRS corpus documents');
    AssertEqual(report.ConceptAccountingReconciles, true, 'W5CL1 (F1254): raw vs persisted/matched/dropped concept accounting must reconcile');
    AssertEqual(report.ConceptsEditedBeforeSweep, 0, 'W5CL1 (F1216): concepts must be approved verbatim without editing');
    Assert(report.ConceptsApprovedWithoutEditing >= 10, `W5CL1: expected >=10 Approved CWRS concepts, got ${report.ConceptsApprovedWithoutEditing}`);
    Assert(report.AllPairsCount > 45, `W5CL1: expected AllPairsCount > 45 for CWRS corpus, got ${report.AllPairsCount}`);
    Assert(
        report.CandidatePairsConsidered > 0 && report.CandidatePairsConsidered < report.AllPairsCount,
        `W5CL1 (D63/F1216/F1241): vector narrowing must hold on CandidatePairsConsidered (${report.CandidatePairsConsidered} of ${report.AllPairsCount} all-pairs)`,
    );
    Assert(
        report.CandidatePairsEvaluated > 0 && report.CandidatePairsEvaluated <= report.CandidatePairsConsidered,
        `W5CL1 (D63): CandidatePairsEvaluated (${report.CandidatePairsEvaluated}) must be in (0, ${report.CandidatePairsConsidered}]`,
    );
    Assert(report.CoveragePassesCount >= 1 && report.CoveragePasses.length === report.CoveragePassesCount, 'W5CL1 (1339): CoveragePasses must record all $2.00 passes');
    for (const pass of report.CoveragePasses) {
        AssertEqual(pass.RejudgedPriorCoveredPairsCount, 0, `W5CL1 (1346): CoveragePass #${pass.PassNumber} re-judged prior covered pairs`);
        if (pass.StopReason !== 'Completed') {
            Assert(
                Boolean(pass.StoppingDiagnostic && pass.StoppingDiagnostic.Error.trim().length > 0),
                `W5CL1 (F1253): CoveragePass #${pass.PassNumber} must record StoppingDiagnostic whenever StopReason=${pass.StopReason}`,
            );
        }
    }
    AssertEqual(report.StopReason, 'Completed', 'W5CL1 (1339): sequential $2.00 default-cap passes must reach StopReason=Completed');
    AssertEqual(report.UncoveredNeighborPairsCount, 0, 'W5CL1 (1339): sequential $2.00 default-cap passes must cover 100% of overlapping neighbor pairs (Uncovered=0)');
    AssertEqual(report.NeighborPairCoverageRatio, 1, 'W5CL1 (1339): NeighborPairCoverageRatio must reach 1');
    AssertEqual(
        report.UnchangedSecondSweep.RejudgedPriorCoveredPairsCount,
        0,
        'W5CL1 (Q5/F1215/1346): unchanged final sweep must re-judge 0 prior covered pairs',
    );
    AssertEqual(
        report.UnchangedSecondSweep.CandidatePairsConsidered,
        0,
        'W5CL1 (Q5/1339): unchanged sweep on fully covered graph must consider 0 candidate pairs',
    );
    AssertEqual(
        report.UnchangedSecondSweep.CandidatePairsEvaluated,
        0,
        'W5CL1 (Q5/1339): unchanged sweep on fully covered graph MUST make ZERO judge calls',
    );
    AssertEqual(
        report.UnchangedSecondSweep.TotalCostUSD,
        0,
        'W5CL1 (Q5/1339): unchanged sweep on fully covered graph MUST spend $0',
    );
    Assert(Boolean(report.RunAuditLogID), 'W5CL1 (F603): sweep must persist an MJ: Audit Logs run record');

    console.log(FormatContradictionSweepSummaryLine(report));

    if (process.env['CANON_CONTRADICTION_SWEEP_WRITE_REPORT'] === '1') {
        const suiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
        const outPath = join(suiteRoot, 'fixtures', 'canon-wave5-eval', 'wave5-slice56-contradiction-sweep-report.json');
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        console.log(`[W5CL1] Wrote verbatim CWRS contradiction sweep report to ${outPath}`);
    }
}

export const CanonWave5ContradictionLiveChecks: readonly NamedCheck[] = [
    {
        Id: `${BUNDLE}.W5CL1`,
        Name: 'W5CL1: Live-model Contradiction Sweep over Slice 4.4 CWRS invented-document corpus without concept edits (D37/D63/605/1216)',
        RequiresLiveModel: true,
        Fn: runW5ContradictionLiveCheck,
    },
];

for (const check of CanonWave5ContradictionLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
