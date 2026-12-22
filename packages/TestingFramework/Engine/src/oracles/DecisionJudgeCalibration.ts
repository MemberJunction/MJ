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
    DEFAULT_CALIBRATION_PASS_THRESHOLD,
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

function isValidOracleEntry(entry: OracleResult | undefined): entry is OracleResult {
    return Boolean(
        entry &&
        entry.evaluationFailed !== true &&
        typeof entry.score === 'number' &&
        Number.isFinite(entry.score)
    );
}

function extractEntriesOfType(
    oracleResults: readonly OracleResult[] | null | undefined,
    oracleType: string
): OracleResult[] {
    if (!oracleResults || oracleResults.length === 0) {
        return [];
    }
    const target = oracleType.trim().toLowerCase();
    return oracleResults.filter((r) => (r.oracleType ?? '').trim().toLowerCase() === target);
}

/**
 * Pairs valid `decision-judge` and `llm-judge` entries in turn order, preserving raw slot
 * alignment so a failed entry in turn N never mispairs turn N+1's decision score with turn N's
 * llm score.
 */
function pairJudgeEntries(
    oracleResults: readonly OracleResult[] | null | undefined
): Array<{ decision: OracleResult; llm: OracleResult }> {
    const decisionEntries = extractEntriesOfType(oracleResults, DECISION_JUDGE_ORACLE_TYPE);
    const llmEntries = extractEntriesOfType(oracleResults, LLM_JUDGE_ORACLE_TYPE);
    const pairCount = Math.min(decisionEntries.length, llmEntries.length);
    const pairs: Array<{ decision: OracleResult; llm: OracleResult }> = [];
    for (let i = 0; i < pairCount; i++) {
        const decision = decisionEntries[i];
        const llm = llmEntries[i];
        if (isValidOracleEntry(decision) && isValidOracleEntry(llm)) {
            pairs.push({ decision, llm });
        }
    }
    return pairs;
}

/**
 * Extracts the first valid matching {@link OracleResult} entry for an oracle type (case-insensitive).
 * Skips entries that are non-finite or marked `evaluationFailed: true`.
 */
export function ExtractOracleEntry(
    oracleResults: readonly OracleResult[] | null | undefined,
    oracleType: string
): OracleResult | undefined {
    return extractEntriesOfType(oracleResults, oracleType).find(isValidOracleEntry);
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
 * Pairs all valid `decision-judge` and `llm-judge` entries in turn order, persists the worst pair
 * (verdict mismatch first, then largest delta), and ORs `hasDisagreement` / `flaggedForCalibration`
 * across every pair. Returns `undefined` when no valid pair exists.
 */
export function EvaluateTestRunOracleDisagreement(
    oracleResults: readonly OracleResult[] | null | undefined,
    options: JudgeCalibrationOptions = {}
): OracleDisagreementPayload | undefined {
    const pairs = pairJudgeEntries(oracleResults);
    if (pairs.length === 0) {
        return undefined;
    }
    const dThreshold = options.DecisionThreshold ?? DEFAULT_CALIBRATION_PASS_THRESHOLD;
    const rThreshold = options.ReferenceThreshold ?? DEFAULT_CALIBRATION_PASS_THRESHOLD;

    let worstPayload: OracleDisagreementPayload | undefined;
    let worstMismatch = false;
    let worstDelta = -1;
    let anyDisagreement = false;
    let anyFlagged = false;

    for (const { decision, llm } of pairs) {
        const payload = EvaluateOracleDisagreement(decision.score, llm.score, {
            ...options,
            DecisionPassed: decision.passed,
            ReferencePassed: llm.passed,
        });
        const dPassed = decision.passed ?? decision.score >= dThreshold;
        const rPassed = llm.passed ?? llm.score >= rThreshold;
        const verdictMismatch = dPassed !== rPassed;
        const delta = payload.delta ?? 0;

        anyDisagreement = anyDisagreement || payload.hasDisagreement;
        anyFlagged = anyFlagged || Boolean(payload.flaggedForCalibration);

        if (
            !worstPayload ||
            (verdictMismatch && !worstMismatch) ||
            (verdictMismatch === worstMismatch && delta > worstDelta)
        ) {
            worstPayload = payload;
            worstMismatch = verdictMismatch;
            worstDelta = delta;
        }
    }

    return {
        ...worstPayload!,
        hasDisagreement: anyDisagreement,
        flaggedForCalibration: anyFlagged,
    };
}

/**
 * Builds {@link JudgeComparisonPair} entries from test-run oracle results (preferring an explicit
 * human reference score when supplied, otherwise pairing every valid `decision-judge` and
 * `llm-judge` entry in turn order) and computes full calibration statistics (balanced agreement,
 * Cohen's kappa, Pearson r, Spearman rho, MAE, confusion counts, disagreement rate). Infrastructure
 * failures (`evaluationFailed: true`) are excluded and each oracle's own `passed` verdict is preserved.
 */
export function CalibrateDecisionJudgeAgainstReference(
    samples: readonly DecisionJudgeCalibrationSample[],
    options: JudgeCalibrationOptions = {}
): JudgeCalibrationMetrics {
    const pairs: JudgeComparisonPair[] = [];
    for (const sample of samples) {
        const hasHuman = typeof sample.HumanReferenceScore === 'number' && Number.isFinite(sample.HumanReferenceScore);
        if (hasHuman) {
            const decisionEntry = ExtractOracleEntry(sample.OracleResults, DECISION_JUDGE_ORACLE_TYPE);
            if (!decisionEntry) {
                continue;
            }
            pairs.push({
                Id: sample.Id,
                DecisionScore: decisionEntry.score,
                ReferenceScore: sample.HumanReferenceScore as number,
                DecisionPassed: decisionEntry.passed,
            });
            continue;
        }
        const matchedPairs = pairJudgeEntries(sample.OracleResults);
        for (let i = 0; i < matchedPairs.length; i++) {
            const { decision, llm } = matchedPairs[i];
            const id = matchedPairs.length > 1 && sample.Id ? `${sample.Id}#${i + 1}` : sample.Id;
            pairs.push({
                Id: id,
                DecisionScore: decision.score,
                ReferenceScore: llm.score,
                DecisionPassed: decision.passed,
                ReferencePassed: llm.passed,
            });
        }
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
