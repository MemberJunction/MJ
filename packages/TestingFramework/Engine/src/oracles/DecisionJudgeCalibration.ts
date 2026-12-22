/**
 * @fileoverview DecisionJudgeOracle calibration & disagreement evaluation helpers.
 *
 * Bridges raw `OracleResult[]` / `MJTestRunEntity` records from `@memberjunction/testing-engine`
 * directly into the pure calibration math in `@memberjunction/testing-engine-base`.
 *
 * @module @memberjunction/testing-engine
 */

import type { MJTestRunEntity } from '@memberjunction/core-entities';
import {
    ComputeJudgeCalibrationMetrics,
    EvaluateOracleDisagreement,
    type JudgeCalibrationMetrics,
    type JudgeCalibrationOptions,
    type JudgeComparisonPair,
    type OracleDisagreementPayload,
    type OracleResult,
} from '@memberjunction/testing-engine-base';

/** Canonical oracle type identifier for {@link DecisionJudgeOracle}. */
export const DECISION_JUDGE_ORACLE_TYPE = 'decision-judge';

/** Canonical oracle type identifier for {@link LLMJudgeOracle}. */
export const LLM_JUDGE_ORACLE_TYPE = 'llm-judge';

/** Optional reference oracle/human score sample paired with a run's oracle results. */
export interface DecisionJudgeCalibrationSample {
    /** Optional identifier (test run ID, criterion key, etc.). */
    Id?: string;
    /** Oracle results emitted during the test run. */
    OracleResults: readonly OracleResult[];
    /** Optional human rubric score overriding `llm-judge` as the reference score. */
    HumanReferenceScore?: number | null;
}

/**
 * Extracts the numeric score for a given oracle type from an array of {@link OracleResult}s.
 * Returns `undefined` when the oracle type did not run or produced a non-finite score.
 */
export function ExtractOracleScore(
    oracleResults: readonly OracleResult[] | null | undefined,
    oracleType: string
): number | undefined {
    if (!oracleResults || oracleResults.length === 0) {
        return undefined;
    }
    const target = oracleType.trim().toLowerCase();
    const match = oracleResults.find((r) => (r.oracleType ?? '').trim().toLowerCase() === target);
    if (!match || typeof match.score !== 'number' || !Number.isFinite(match.score)) {
        return undefined;
    }
    return match.score;
}

/**
 * Evaluates structured `oracleDisagreement` telemetry directly from a test run's oracle results.
 * Returns `undefined` when fewer than two judge scores are present (i.e. not a paired run).
 */
export function EvaluateTestRunOracleDisagreement(
    oracleResults: readonly OracleResult[] | null | undefined,
    options: JudgeCalibrationOptions = {}
): OracleDisagreementPayload | undefined {
    const decisionScore = ExtractOracleScore(oracleResults, DECISION_JUDGE_ORACLE_TYPE);
    const llmJudgeScore = ExtractOracleScore(oracleResults, LLM_JUDGE_ORACLE_TYPE);
    if (decisionScore === undefined || llmJudgeScore === undefined) {
        return undefined;
    }
    return EvaluateOracleDisagreement(decisionScore, llmJudgeScore, options);
}

/**
 * Builds {@link JudgeComparisonPair} entries from test-run oracle results (preferring an explicit
 * human reference score when supplied, otherwise falling back to `llm-judge`) and computes full
 * calibration statistics (balanced agreement, Cohen's kappa, Pearson r, Spearman rho, MAE,
 * confusion counts, disagreement rate).
 */
export function CalibrateDecisionJudgeAgainstReference(
    samples: readonly DecisionJudgeCalibrationSample[],
    options: JudgeCalibrationOptions = {}
): JudgeCalibrationMetrics {
    const pairs: JudgeComparisonPair[] = [];
    for (const sample of samples) {
        const decisionScore = ExtractOracleScore(sample.OracleResults, DECISION_JUDGE_ORACLE_TYPE);
        const referenceScore = typeof sample.HumanReferenceScore === 'number' && Number.isFinite(sample.HumanReferenceScore)
            ? sample.HumanReferenceScore
            : ExtractOracleScore(sample.OracleResults, LLM_JUDGE_ORACLE_TYPE);
        if (decisionScore === undefined || referenceScore === undefined) {
            continue;
        }
        pairs.push({
            Id: sample.Id,
            DecisionScore: decisionScore,
            ReferenceScore: referenceScore,
        });
    }
    return ComputeJudgeCalibrationMetrics(pairs, options);
}

/**
 * Writes structured `oracleDisagreement` telemetry onto a `MJTestRunEntity`'s strongly-typed
 * `ConfigurationObject` without clobbering sibling sections (`trial`, `replay`, `sandbox`, etc.).
 * Returns the computed payload when both judges were present, or `undefined` otherwise.
 */
export function FlagOracleDisagreementForCalibration(
    testRun: MJTestRunEntity,
    oracleResults: readonly OracleResult[] | null | undefined,
    options: JudgeCalibrationOptions = {}
): OracleDisagreementPayload | undefined {
    const payload = EvaluateTestRunOracleDisagreement(oracleResults, options);
    if (!payload) {
        return undefined;
    }
    const existing = testRun.ConfigurationObject;
    testRun.ConfigurationObject = {
        schemaVersion: existing?.schemaVersion ?? 1,
        ...(existing ?? {}),
        oracleDisagreement: payload,
    };
    return payload;
}
