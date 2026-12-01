#!/usr/bin/env npx tsx
/**
 * @fileoverview Deterministic D73 scorer re-score rig (zero DB / zero model calls).
 *
 * Re-scores the exact unchanged stored predictions in `wave1b-model-baseline-strong.json`,
 * `wave1b-model-baseline-draft.json`, and `wave1b-draft-tier-variance.json` under both scorer
 * `1.3.0` and `1.4.0` (`GOLD_SET_SCORER_VERSION`) and writes `wave1b-d73-scorer-rescore.json`.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    BuildD73ScorerRescoreArtifact,
    REAL_DOCS_GOLD_CORPUS,
    VerifyD73ScorerRescoreArtifact,
    type DraftTierVarianceReport,
    type ModelTierBaselineSnapshot,
} from '@memberjunction/content-pipeline';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const GOLD_SET_DIR = resolve(REPO_ROOT, 'packages/ContentPipeline/engine/src/evaluation/gold-set');

const strongBaseline = JSON.parse(
    readFileSync(resolve(GOLD_SET_DIR, 'wave1b-model-baseline-strong.json'), 'utf8'),
) as ModelTierBaselineSnapshot;
const draftBaseline = JSON.parse(
    readFileSync(resolve(GOLD_SET_DIR, 'wave1b-model-baseline-draft.json'), 'utf8'),
) as ModelTierBaselineSnapshot;
const draftVariance = JSON.parse(
    readFileSync(resolve(GOLD_SET_DIR, 'wave1b-draft-tier-variance.json'), 'utf8'),
) as DraftTierVarianceReport;

const artifact = BuildD73ScorerRescoreArtifact(REAL_DOCS_GOLD_CORPUS, strongBaseline, draftBaseline, draftVariance);
VerifyD73ScorerRescoreArtifact(artifact, REAL_DOCS_GOLD_CORPUS, strongBaseline, draftBaseline, draftVariance);

const outPath = resolve(GOLD_SET_DIR, 'wave1b-d73-scorer-rescore.json');
writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');

console.log(`Wrote ${outPath}`);
console.log(
    `STRONG: 1.3.0 Concept R=${artifact.Strong.V1_3_0.MicroConceptMetrics.Recall} (${artifact.Strong.V1_3_0.MicroConceptMetrics.TruePositives}/${artifact.Strong.V1_3_0.MicroConceptMetrics.GoldCount}), Edge R=${artifact.Strong.V1_3_0.MicroEdgeMetrics.Recall} (${artifact.Strong.V1_3_0.MicroEdgeMetrics.TruePositives}/${artifact.Strong.V1_3_0.MicroEdgeMetrics.GoldCount}), TypeDiffers=${artifact.Strong.V1_3_0.NameMatchedTypeDiffers.Count}` +
        ` -> 1.4.0 Concept R=${artifact.Strong.V1_4_0.MicroConceptMetrics.Recall} (${artifact.Strong.V1_4_0.MicroConceptMetrics.TruePositives}/${artifact.Strong.V1_4_0.MicroConceptMetrics.GoldCount}), Edge R=${artifact.Strong.V1_4_0.MicroEdgeMetrics.Recall} (${artifact.Strong.V1_4_0.MicroEdgeMetrics.TruePositives}/${artifact.Strong.V1_4_0.MicroEdgeMetrics.GoldCount}), TypeDiffers=${artifact.Strong.V1_4_0.NameMatchedTypeDiffers.Count}`,
);
console.log(
    `DRAFT:  1.3.0 Concept R=${artifact.Draft.V1_3_0.MicroConceptMetrics.Recall} (${artifact.Draft.V1_3_0.MicroConceptMetrics.TruePositives}/${artifact.Draft.V1_3_0.MicroConceptMetrics.GoldCount}), Edge R=${artifact.Draft.V1_3_0.MicroEdgeMetrics.Recall} (${artifact.Draft.V1_3_0.MicroEdgeMetrics.TruePositives}/${artifact.Draft.V1_3_0.MicroEdgeMetrics.GoldCount}), TypeDiffers=${artifact.Draft.V1_3_0.NameMatchedTypeDiffers.Count}` +
        ` -> 1.4.0 Concept R=${artifact.Draft.V1_4_0.MicroConceptMetrics.Recall} (${artifact.Draft.V1_4_0.MicroConceptMetrics.TruePositives}/${artifact.Draft.V1_4_0.MicroConceptMetrics.GoldCount}), Edge R=${artifact.Draft.V1_4_0.MicroEdgeMetrics.Recall} (${artifact.Draft.V1_4_0.MicroEdgeMetrics.TruePositives}/${artifact.Draft.V1_4_0.MicroEdgeMetrics.GoldCount}), TypeDiffers=${artifact.Draft.V1_4_0.NameMatchedTypeDiffers.Count}`,
);
console.log(
    `DRAFT 5-run recall: 1.3.0 [${artifact.DraftVariance.V1_3_0.ConceptRecallStats.Min}..${artifact.DraftVariance.V1_3_0.ConceptRecallStats.Max}, mean=${artifact.DraftVariance.V1_3_0.ConceptRecallStats.Mean}]` +
        ` -> 1.4.0 [${artifact.DraftVariance.V1_4_0.ConceptRecallStats.Min}..${artifact.DraftVariance.V1_4_0.ConceptRecallStats.Max}, mean=${artifact.DraftVariance.V1_4_0.ConceptRecallStats.Mean}]`,
);
