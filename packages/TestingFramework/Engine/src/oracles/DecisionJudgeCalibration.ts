/**
 * @fileoverview DecisionJudgeOracle calibration & disagreement evaluation helpers.
 *
 * Bridges raw `OracleResult[]` / `MJTestRunEntity` records from `@memberjunction/testing-engine`
 * directly into the pure calibration math in `@memberjunction/testing-engine-base`.
 * Excludes oracle infrastructure failures (`evaluationFailed: true`) so outages never count as
 * genuine zero scores, and forwards each oracle's own `passed` verdict to disagreement/calibration.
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
 * Extracts the matching {@link OracleResult} entry for an oracle type (case-insensitive).
 * Returns `undefined` when missing, non-finite, or marked `evaluationFailed: true`.
 */
export function ExtractOracleEntry(
    oracleResults: readonly OracleResult[] | null | undefined,
    oracleType: string
): OracleResult | undefined {
    if (!oracleResults || oracleResults.length === 0) {
        return undefined;
    }
    const target = oracleType.trim().toLowerCase();
    const match = oracleResults.find((r) => (r.oracleType ?? '').trim().toLowerCase() === target);
    if (!match || match.evaluationFailed === true || typeof match.score !== 'number' || !Number.isFinite(match.score)) {
        return undefined;
    }
    return match;
}

/**
 * Extracts the numeric score for a given oracle type from an array of {@link OracleResult}s.
 * Returns `undefined` when the oracle did not run, failed with an infrastructure error, or
 * produced a non-finite score.
 */
export function ExtractOracleScore(
    oracleResults: readonly OracleResult[] | null | undefined,
    oracleType: string
): number | undefined {
    return ExtractOracleEntry(oracleResults, oracleType)?.score;
}

/**
 * Evaluates structured `oracleDisagreement` telemetry directly from a test run's oracle results.
 * Returns `undefined` when fewer than two valid (non-failed) judge results are present.
 * Forwards each oracle's own `passed` verdict so differing judge thresholds are preserved.
 */
export function EvaluateTestRunOracleDisagreement(
    oracleResults: readonly OracleResult[] | null | undefined,
    options: JudgeCalibrationOptions = {}
): OracleDisagreementPayload | undefined {
    const decisionEntry = ExtractOracleEntry(oracleResults, DECISION_JUDGE_ORACLE_TYPE);
    const llmEntry = ExtractOracleEntry(oracleResults, LLM_JUDGE_ORACLE_TYPE);
    if (!decisionEntry || !llmEntry) {
        return undefined;
    }
    return EvaluateOracleDisagreement(decisionEntry.score, llmEntry.score, {
        ...options,
        DecisionPassed: decisionEntry.passed,
        ReferencePassed: llmEntry.passed,
    });
}

/**
 * Builds {@link JudgeComparisonPair} entries from test-run oracle results (preferring an explicit
 * human reference score when supplied, otherwise falling back to `llm-judge`) and computes full
 * calibration statistics (balanced agreement, Cohen's kappa, Pearson r, Spearman rho, MAE,
 * confusion counts, disagreement rate). Infrastructure failures (`evaluationFailed: true`) are
 * excluded and each oracle's own `passed` verdict is preserved.
 */
export function CalibrateDecisionJudgeAgainstReference(
    samples: readonly DecisionJudgeCalibrationSample[],
    options: JudgeCalibrationOptions = {}
): JudgeCalibrationMetrics {
    const pairs: JudgeComparisonPair[] = [];
    for (const sample of samples) {
        const decisionEntry = ExtractOracleEntry(sample.OracleResults, DECISION_JUDGE_ORACLE_TYPE);
        if (!decisionEntry) {
            continue;
        }
        const hasHuman = typeof sample.HumanReferenceScore === 'number' && Number.isFinite(sample.HumanReferenceScore);
        if (hasHuman) {
            pairs.push({
                Id: sample.Id,
                DecisionScore: decisionEntry.score,
                ReferenceScore: sample.HumanReferenceScore as number,
                DecisionPassed: decisionEntry.passed,
            });
            continue;
        }
        const llmEntry = ExtractOracleEntry(sample.OracleResults, LLM_JUDGE_ORACLE_TYPE);
        if (!llmEntry) {
            continue;
        }
        pairs.push({
            Id: sample.Id,
            DecisionScore: decisionEntry.score,
            ReferenceScore: llmEntry.score,
            DecisionPassed: decisionEntry.passed,
            ReferencePassed: llmEntry.passed,
        });
    }
    return ComputeJudgeCalibrationMetrics(pairs, options);
}

/**
 * Writes structured `oracleDisagreement` telemetry onto a `MJTestRunEntity`'s strongly-typed
 * `ConfigurationObject` without clobbering sibling sections (`trial`, `replay`, `sandbox`, etc.).
 * Returns the computed payload when both judges produced valid results, or `undefined` otherwise.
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
