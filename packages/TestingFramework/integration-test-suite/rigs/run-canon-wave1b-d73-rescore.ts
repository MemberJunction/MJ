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
    PRE_D72_ARCHIVE_FILENAME,
    REAL_DOCS_GOLD_CORPUS,
    VerifyD73ScorerRescoreArtifact,
    VerifyDraftTierVarianceReport,
    VerifyModelTierBaselineSnapshot,
    type PreD72PredictionsArchive,
} from '@memberjunction/content-pipeline';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const GOLD_SET_DIR = resolve(REPO_ROOT, 'packages/ContentPipeline/engine/src/evaluation/gold-set');

const archive = JSON.parse(
    readFileSync(resolve(GOLD_SET_DIR, PRE_D72_ARCHIVE_FILENAME), 'utf8'),
) as PreD72PredictionsArchive;

VerifyModelTierBaselineSnapshot(archive.Strong, REAL_DOCS_GOLD_CORPUS, 'STRONG');
VerifyModelTierBaselineSnapshot(archive.Draft, REAL_DOCS_GOLD_CORPUS, 'DRAFT');
VerifyDraftTierVarianceReport(archive.DraftVariance, REAL_DOCS_GOLD_CORPUS.Version);

const artifact = BuildD73ScorerRescoreArtifact(
    REAL_DOCS_GOLD_CORPUS,
    archive.Strong,
    archive.Draft,
    archive.DraftVariance,
    PRE_D72_ARCHIVE_FILENAME,
);
VerifyD73ScorerRescoreArtifact(
    artifact,
    REAL_DOCS_GOLD_CORPUS,
    archive.Strong,
    archive.Draft,
    archive.DraftVariance,
    PRE_D72_ARCHIVE_FILENAME,
);

const outPath = resolve(GOLD_SET_DIR, 'wave1b-d73-scorer-rescore.json');
writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');

console.log(`Wrote ${outPath} (from immutable archive ${PRE_D72_ARCHIVE_FILENAME} @ ${archive.SourceCommit}, scorer=${artifact.RescoredScorerVersion})`);
console.log(
    `STRONG: 1.3.0 Concept R=${artifact.Strong.V1_3_0.MicroConceptMetrics.Recall} (${artifact.Strong.V1_3_0.MicroConceptMetrics.TruePositives}/${artifact.Strong.V1_3_0.MicroConceptMetrics.GoldCount}), Edge R=${artifact.Strong.V1_3_0.MicroEdgeMetrics.Recall} (${artifact.Strong.V1_3_0.MicroEdgeMetrics.TruePositives}/${artifact.Strong.V1_3_0.MicroEdgeMetrics.GoldCount}), TypeDiffers=${artifact.Strong.V1_3_0.NameMatchedTypeDiffers.Count}` +
        ` -> ${artifact.RescoredScorerVersion} Concept R=${artifact.Strong.Rescored.MicroConceptMetrics.Recall} (${artifact.Strong.Rescored.MicroConceptMetrics.TruePositives}/${artifact.Strong.Rescored.MicroConceptMetrics.GoldCount}), Edge R=${artifact.Strong.Rescored.MicroEdgeMetrics.Recall} (${artifact.Strong.Rescored.MicroEdgeMetrics.TruePositives}/${artifact.Strong.Rescored.MicroEdgeMetrics.GoldCount}), TypeDiffers=${artifact.Strong.Rescored.NameMatchedTypeDiffers.Count}`,
);
console.log(
    `DRAFT:  1.3.0 Concept R=${artifact.Draft.V1_3_0.MicroConceptMetrics.Recall} (${artifact.Draft.V1_3_0.MicroConceptMetrics.TruePositives}/${artifact.Draft.V1_3_0.MicroConceptMetrics.GoldCount}), Edge R=${artifact.Draft.V1_3_0.MicroEdgeMetrics.Recall} (${artifact.Draft.V1_3_0.MicroEdgeMetrics.TruePositives}/${artifact.Draft.V1_3_0.MicroEdgeMetrics.GoldCount}), TypeDiffers=${artifact.Draft.V1_3_0.NameMatchedTypeDiffers.Count}` +
        ` -> ${artifact.RescoredScorerVersion} Concept R=${artifact.Draft.Rescored.MicroConceptMetrics.Recall} (${artifact.Draft.Rescored.MicroConceptMetrics.TruePositives}/${artifact.Draft.Rescored.MicroConceptMetrics.GoldCount}), Edge R=${artifact.Draft.Rescored.MicroEdgeMetrics.Recall} (${artifact.Draft.Rescored.MicroEdgeMetrics.TruePositives}/${artifact.Draft.Rescored.MicroEdgeMetrics.GoldCount}), TypeDiffers=${artifact.Draft.Rescored.NameMatchedTypeDiffers.Count}`,
);
console.log(
    `DRAFT 5-run recall: 1.3.0 [${artifact.DraftVariance.V1_3_0.ConceptRecallStats.Min}..${artifact.DraftVariance.V1_3_0.ConceptRecallStats.Max}, mean=${artifact.DraftVariance.V1_3_0.ConceptRecallStats.Mean}]` +
        ` -> ${artifact.RescoredScorerVersion} [${artifact.DraftVariance.Rescored.ConceptRecallStats.Min}..${artifact.DraftVariance.Rescored.ConceptRecallStats.Max}, mean=${artifact.DraftVariance.Rescored.ConceptRecallStats.Mean}]`,
);
