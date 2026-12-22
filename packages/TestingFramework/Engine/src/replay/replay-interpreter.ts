/**
 * @fileoverview Pure, deterministic, zero-side-effect ReplayInterpreter for playing back
 * recorded Run Tapes without executing live LLM calls or external write tools.
 * @module @memberjunction/testing-engine
 */

import type {
    RunTape,
    RunTapeStep,
    RunTapeStepDiff,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';
import {
    CanonicalizeJSON,
    ComputeStepDigest,
    ComputeTapeDigest,
    ComputeTapeDigestWithStepDigests,
} from './run-tape-builder';
import {
    CreateDefaultRedactionProfile,
    DEFAULT_REDACTION_PROFILE_ID,
    PIIScrubber,
} from './pii-scrubber';

/**
 * Independently scans a {@link RunTape}'s content fields (`InputSummary`, `OutputSummary`,
 * `Metadata`, and all step payloads/names/errors) with {@link PIIScrubber.VerifyClean} so
 * callers never trust an inline tape's `Redaction.VerifiedClean` flag blindly.
 */
export function VerifyRunTapeClean(tape: RunTape, scrubber?: PIIScrubber): boolean {
    const verifier = scrubber ?? new PIIScrubber(
        CreateDefaultRedactionProfile(tape.RedactionProfileId || DEFAULT_REDACTION_PROFILE_ID),
    );
    if (!verifier.VerifyClean(tape.InputSummary) || !verifier.VerifyClean(tape.OutputSummary)) {
        return false;
    }
    if (tape.Metadata && !verifier.VerifyClean(tape.Metadata as RunTapeValue)) {
        return false;
    }
    for (const step of tape.Steps) {
        if (
            !verifier.VerifyClean(step.StepName)
            || !verifier.VerifyClean(step.Input)
            || !verifier.VerifyClean(step.Output)
            || !verifier.VerifyClean(step.PayloadAtStart)
            || !verifier.VerifyClean(step.PayloadAtEnd)
            || !verifier.VerifyClean(step.ErrorMessage)
        ) {
            return false;
        }
    }
    return true;
}

/** Options controlling {@link ReplayInterpreter.Replay}. */
export interface ReplayOptions {
    /** Optional expected SHA-256 tape digest; mismatch fails replay deterministically. */
    ExpectedSourceDigestSha256?: string;
    /** Optional 1-based step number at which to stop playback (inclusive). */
    StopAtStep?: number;
    /** Whether to reject tapes whose `Redaction.VerifiedClean` flag is `false` (default `true`). */
    RequireVerifiedClean?: boolean;
    /** Whether to allow replaying a truncated tape without failing for omitted tail steps (default `false`). */
    AllowTruncated?: boolean;
}

const SHA256_DIGEST_REGEX = /^sha256:[0-9a-f]{64}$/;

interface TruncationProof {
    totalStepCount: number;
    omittedStepDigests: string[];
}

function readTruncationProof(tape: RunTape): TruncationProof | null {
    if (tape.Metadata?.truncated !== true) {
        return null;
    }
    const totalStepCount = tape.Metadata?.totalStepCount;
    const omitted = tape.Metadata?.omittedStepDigests;
    if (typeof totalStepCount !== 'number' || !Number.isInteger(totalStepCount) || !Array.isArray(omitted)) {
        return null;
    }
    if (omitted.length === 0 || tape.Steps.length + omitted.length !== totalStepCount) {
        return null;
    }
    const digests: string[] = [];
    for (const item of omitted) {
        if (typeof item !== 'string' || !SHA256_DIGEST_REGEX.test(item)) {
            return null;
        }
        digests.push(item);
    }
    return { totalStepCount, omittedStepDigests: digests };
}

/** Outcome of replaying a single recorded step. */
export interface ReplayedStepResult {
    StepNumber: number;
    StepName: string;
    StepType: RunTapeStep['StepType'];
    Status: RunTapeStep['Status'];
    Success: boolean | null;
    Output: RunTapeValue;
    DurationMS: number;
    DigestValid: boolean;
    ExpectedDigestSha256: string;
    ComputedDigestSha256: string;
    ExternalSideEffects: 0;
}

/** Aggregated result returned by {@link ReplayInterpreter.Replay}. */
export interface ReplayInterpreterResult {
    Success: boolean;
    SourceEntity: RunTape['SourceEntity'];
    SourceRunId: string;
    SourceDigestSha256: string;
    DigestVerified: boolean;
    RedactionVerifiedClean: boolean;
    ExternalSideEffectsCount: 0;
    LiveModelCallsCount: 0;
    WriteToolCallsCount: 0;
    ReplayedSteps: ReplayedStepResult[];
    DivergedSteps: number[];
    FinalOutput: RunTapeValue;
    TotalDurationMS: number;
    ErrorMessage?: string;
}

const DIFFABLE_FIELDS: ReadonlyArray<RunTapeStepDiff['ChangedFields'][number]> = [
    'StepType',
    'StepName',
    'Status',
    'Success',
    'Input',
    'Output',
    'PayloadAtStart',
    'PayloadAtEnd',
    'ErrorMessage',
];

function computeChangedFields(base: RunTapeStep, candidate: RunTapeStep): RunTapeStepDiff['ChangedFields'] {
    const changed: RunTapeStepDiff['ChangedFields'] = [];
    for (const field of DIFFABLE_FIELDS) {
        if (CanonicalizeJSON(base[field]) !== CanonicalizeJSON(candidate[field])) {
            changed.push(field);
        }
    }
    return changed;
}

/**
 * Pure deterministic playback engine for {@link RunTape} records.
 *
 * Guarantees **zero production side effects**: no database writes, no network requests,
 * no live LLM invocations, and no external tool execution.
 */
export class ReplayInterpreter {
    /**
     * Verifies both the per-step SHA-256 digests and the overall tape digest.
     * Returns `true` only if every recorded step and the tape header match their computed digests.
     */
    public VerifyTapeDigest(tape: RunTape): boolean {
        for (const step of tape.Steps) {
            const computedStep = ComputeStepDigest(step);
            if (computedStep !== step.StepDigestSha256) {
                return false;
            }
        }
        if (tape.Metadata?.truncated === true) {
            const proof = readTruncationProof(tape);
            if (!proof) {
                return false;
            }
            const combinedDigests = [
                ...tape.Steps.map((s) => s.StepDigestSha256),
                ...proof.omittedStepDigests,
            ];
            const computedFull = ComputeTapeDigestWithStepDigests(
                tape.SourceEntity,
                tape.SourceRunId,
                tape.RedactionProfileId,
                tape.InputSummary,
                tape.OutputSummary,
                combinedDigests,
            );
            return computedFull === tape.SourceDigestSha256;
        }
        const computedTape = ComputeTapeDigest(
            tape.SourceEntity,
            tape.SourceRunId,
            tape.RedactionProfileId,
            tape.InputSummary,
            tape.OutputSummary,
            tape.Steps,
        );
        return computedTape === tape.SourceDigestSha256;
    }

    /**
     * Replays recorded steps from `tape` in strict deterministic order with zero side effects.
     */
    public Replay(tape: RunTape, options?: ReplayOptions): ReplayInterpreterResult {
        const requireClean = options?.RequireVerifiedClean !== false;
        const declaredClean = tape.Redaction?.VerifiedClean === true;
        const redactionClean = declaredClean && VerifyRunTapeClean(tape);
        if (requireClean && !redactionClean) {
            const reason = !declaredClean
                ? 'Tape failed redaction cleanliness check (VerifiedClean=false)'
                : 'Tape failed independent post-hoc PII verification despite VerifiedClean=true';
            return this.buildFailure(tape, false, false, reason);
        }
        if (options?.ExpectedSourceDigestSha256 && tape.SourceDigestSha256 !== options.ExpectedSourceDigestSha256) {
            return this.buildFailure(
                tape,
                false,
                redactionClean,
                `Tape digest mismatch: expected '${options.ExpectedSourceDigestSha256}', got '${tape.SourceDigestSha256}'`,
            );
        }

        const digestVerified = this.VerifyTapeDigest(tape);
        if (!digestVerified) {
            return this.buildFailure(tape, false, redactionClean, 'Tape integrity check failed: computed SHA-256 digest does not match recorded digest');
        }

        const ordered = [...tape.Steps].sort((a, b) => a.StepNumber - b.StepNumber);
        const truncation = readTruncationProof(tape);
        const maxRetainedStep = ordered.length > 0 ? ordered[ordered.length - 1].StepNumber : 0;
        const stopCoversOnlyRetained = options?.StopAtStep !== undefined && options.StopAtStep <= maxRetainedStep;
        if (truncation && !stopCoversOnlyRetained && options?.AllowTruncated !== true) {
            return this.buildFailure(
                tape,
                true,
                redactionClean,
                `Cannot perform full replay on truncated tape (retained ${ordered.length} of ${truncation.totalStepCount} steps); pass StopAtStep <= ${maxRetainedStep} or AllowTruncated=true`,
            );
        }

        const replayedSteps: ReplayedStepResult[] = [];
        const divergedSteps: number[] = [];
        let totalDurationMS = 0;

        for (const step of ordered) {
            if (options?.StopAtStep !== undefined && step.StepNumber > options.StopAtStep) {
                break;
            }
            const computed = ComputeStepDigest(step);
            const digestValid = computed === step.StepDigestSha256;
            if (!digestValid || step.Diverged) {
                divergedSteps.push(step.StepNumber);
            }
            totalDurationMS += Math.max(0, step.DurationMS);
            replayedSteps.push({
                StepNumber: step.StepNumber,
                StepName: step.StepName,
                StepType: step.StepType,
                Status: step.Status,
                Success: step.Success,
                Output: step.Output,
                DurationMS: Math.max(0, step.DurationMS),
                DigestValid: digestValid,
                ExpectedDigestSha256: step.StepDigestSha256,
                ComputedDigestSha256: computed,
                ExternalSideEffects: 0,
            });
        }

        const totalExpectedSteps = truncation ? truncation.totalStepCount : ordered.length;
        const stoppedEarly = (options?.StopAtStep !== undefined || truncation !== null) && replayedSteps.length < totalExpectedSteps;
        const lastStep = replayedSteps[replayedSteps.length - 1];
        const finalOutput: RunTapeValue = stoppedEarly
            ? (lastStep ? lastStep.Output : null)
            : (tape.OutputSummary !== null && tape.OutputSummary !== undefined
                ? tape.OutputSummary
                : (lastStep ? lastStep.Output : null));

        return {
            Success: divergedSteps.length === 0,
            SourceEntity: tape.SourceEntity,
            SourceRunId: tape.SourceRunId,
            SourceDigestSha256: tape.SourceDigestSha256,
            DigestVerified: true,
            RedactionVerifiedClean: redactionClean,
            ExternalSideEffectsCount: 0,
            LiveModelCallsCount: 0,
            WriteToolCallsCount: 0,
            ReplayedSteps: replayedSteps,
            DivergedSteps: divergedSteps,
            FinalOutput: finalOutput,
            TotalDurationMS: totalDurationMS,
        };
    }

    /**
     * Compares two redacted tapes step-by-step and reports matches, modifications, additions,
     * and removals along with changed field names.
     */
    public CompareTapes(base: RunTape, candidate: RunTape): RunTapeStepDiff[] {
        const baseMap = new Map<number, RunTapeStep>();
        const candidateMap = new Map<number, RunTapeStep>();
        const stepNumbers = new Set<number>();

        for (const step of base.Steps) {
            baseMap.set(step.StepNumber, step);
            stepNumbers.add(step.StepNumber);
        }
        for (const step of candidate.Steps) {
            candidateMap.set(step.StepNumber, step);
            stepNumbers.add(step.StepNumber);
        }

        const sortedNums = Array.from(stepNumbers).sort((a, b) => a - b);
        const diffs: RunTapeStepDiff[] = [];
        for (const num of sortedNums) {
            const b = baseMap.get(num) ?? null;
            const c = candidateMap.get(num) ?? null;
            if (b && c) {
                const changedFields = computeChangedFields(b, c);
                diffs.push({
                    StepNumber: num,
                    StepName: c.StepName || b.StepName,
                    Status: changedFields.length === 0 && b.StepDigestSha256 === c.StepDigestSha256 ? 'match' : 'modified',
                    BaseDigestSha256: b.StepDigestSha256,
                    CandidateDigestSha256: c.StepDigestSha256,
                    BaseStep: b,
                    CandidateStep: c,
                    ChangedFields: changedFields,
                });
            } else if (b && !c) {
                diffs.push({
                    StepNumber: num,
                    StepName: b.StepName,
                    Status: 'removed',
                    BaseDigestSha256: b.StepDigestSha256,
                    CandidateDigestSha256: null,
                    BaseStep: b,
                    CandidateStep: null,
                    ChangedFields: [],
                });
            } else if (!b && c) {
                diffs.push({
                    StepNumber: num,
                    StepName: c.StepName,
                    Status: 'added',
                    BaseDigestSha256: null,
                    CandidateDigestSha256: c.StepDigestSha256,
                    BaseStep: null,
                    CandidateStep: c,
                    ChangedFields: [],
                });
            }
        }
        return diffs;
    }

    private buildFailure(
        tape: RunTape,
        digestVerified: boolean,
        redactionClean: boolean,
        errorMessage: string,
    ): ReplayInterpreterResult {
        return {
            Success: false,
            SourceEntity: tape.SourceEntity,
            SourceRunId: tape.SourceRunId,
            SourceDigestSha256: tape.SourceDigestSha256,
            DigestVerified: digestVerified,
            RedactionVerifiedClean: redactionClean,
            ExternalSideEffectsCount: 0,
            LiveModelCallsCount: 0,
            WriteToolCallsCount: 0,
            ReplayedSteps: [],
            DivergedSteps: [],
            FinalOutput: null,
            TotalDurationMS: 0,
            ErrorMessage: errorMessage,
        };
    }
}
