/**
 * @fileoverview Restricted, non-destructive `DecisionForkRunner` that forks a redacted
 * {@link RunTape} at a specific `ForkedFromStep` with swapped overrides (`modelId`, `promptId`,
 * `policyId`, `skillIds`) using A-S1's {@link ReplayInterpreter}.
 *
 * Security & safety guarantees:
 * - Zero live side-effecting mutating actions or external tools are ever invoked.
 * - Mutating action/tool steps from `ForkedFromStep` onward are explicitly blocked and logged
 *   as `blocked_side_effect` diff events.
 * - Original tape is never mutated; forked tape receives recomputed SHA-256 digests and
 *   independent post-hoc PII verification.
 *
 * @module @memberjunction/testing-engine
 */

import type {
    DecisionForkDiffEvent,
    DecisionForkEventKind,
    DecisionForkExecutionMode,
    DecisionForkResult,
    DecisionForkStepOutcome,
    DecisionForkSwappedOverrides,
    RunTape,
    RunTapeStep,
    RunTapeStepDiff,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';
import { CreateDefaultRedactionProfile, DEFAULT_REDACTION_PROFILE_ID, PIIScrubber } from './pii-scrubber';
import { ReplayInterpreter, VerifyRunTapeClean } from './replay-interpreter';
import { ComputeStepDigest, ComputeTapeDigest } from './run-tape-builder';

const SHA256_DIGEST_REGEX = /^sha256:[0-9a-f]{64}$/;

/** Mutating verb markers indicating an action/tool step could cause external side effects. */
const MUTATING_ACTION_PATTERN =
    /\b(create|add|update|updates|modify|edit|delete|remove|insert|upsert|drop|truncate|alter|save|write|upload|send|email|notify|post|put|patch|publish|deploy|execute|run\s?sql|apply|mutate|refund|charge|pay|grant|revoke|set|cancel|kill|pause|resume|promote|archive|purge|transfer|submit)\b/i;

/** Strict read-only verb prefix allow-list for Actions/Tool steps lacking explicit readOnly metadata. */
const READ_ONLY_PREFIX_PATTERN =
    /^(get|read|fetch|list|find|search|lookup|query|inspect|describe|load|check|verify|validate|count|preview|view|show|resolve)\b/i;

/** Step types capable of executing external tools, actions, or sub-agents (fail closed). */
const SIDE_EFFECT_CAPABLE_STEP_TYPES: ReadonlySet<string> = new Set([
    'Actions',
    'Tool',
    'ClientTool',
    'Sub-Agent',
]);

/** Step types whose opaque execution requires an explicit `readOnly: true` flag. */
const EXPLICIT_READ_ONLY_REQUIRED_TYPES: ReadonlySet<string> = new Set([
    'Sub-Agent',
    'ClientTool',
]);

/** Safe read-only HTTP methods allowed on read-only action/tool steps. */
const READ_ONLY_HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Optional pure in-memory evaluator invoked only for non-mutating steps at/after the fork. */
export type ForkStepEvaluator = (
    step: RunTapeStep,
    overrides: DecisionForkSwappedOverrides,
) => Promise<{ Output: RunTapeValue; Status?: RunTapeStep['Status']; Success?: boolean | null }> | { Output: RunTapeValue; Status?: RunTapeStep['Status']; Success?: boolean | null };

/** Options accepted by {@link DecisionForkRunner.Fork}. */
export interface DecisionForkOptions {
    /** Optional expected SHA-256 digest of the base tape; mismatch fails closed. */
    ExpectedBaseDigestSha256?: string;
    /** Optional pure in-memory evaluator for non-mutating forked steps. */
    Evaluator?: ForkStepEvaluator;
    /** Optional list of additional action/step names treated as mutating side effects. */
    ExtraMutatingStepNames?: ReadonlyArray<string>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAgentRunOutputWrapper(value: RunTapeValue): value is Record<string, RunTapeValue> {
    return isPlainRecord(value)
        && 'finalPayload' in value
        && 'message' in value
        && 'errorMessage' in value;
}

function buildOverridesMetadata(overrides: DecisionForkSwappedOverrides): Record<string, RunTapeValue> {
    const metadata: Record<string, RunTapeValue> = {};
    if (overrides.modelId) {
        metadata.modelId = overrides.modelId;
    }
    if (overrides.promptId) {
        metadata.promptId = overrides.promptId;
    }
    if (overrides.policyId) {
        metadata.policyId = overrides.policyId;
    }
    if (overrides.skillIds) {
        metadata.skillIds = [...overrides.skillIds];
    }
    return metadata;
}

function hasMutatingFlag(value: RunTapeValue): boolean {
    if (!isPlainRecord(value)) {
        return false;
    }
    return value.mutating === true
        || value.sideEffect === true
        || value.sideEffects === true
        || value.write === true
        || value.destructive === true;
}

function hasReadOnlyFlag(value: RunTapeValue): boolean {
    return isPlainRecord(value) && value.readOnly === true;
}

function tokenizeStepName(name: string): string {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/[_\-./]+/g, ' ')
        .trim();
}

/**
 * Classifies whether a recorded tape step represents a potentially mutating/side-effecting
 * action that must be blocked during a restricted decision fork.
 *
 * Fails closed: `Actions`, `Tool`, `ClientTool`, and `Sub-Agent` steps are ALWAYS blocked
 * unless positively identified as read-only (explicit `readOnly: true` metadata, or for
 * `Actions`/`Tool` a safe HTTP method / read-only verb prefix with zero mutating indicators).
 */
export function DetectMutatingActionStep(
    step: RunTapeStep,
    extraNames?: ReadonlySet<string>,
): { IsMutating: boolean; Reason: string | null } {
    const normalizedName = step.StepName.trim().toLowerCase();
    if (extraNames && extraNames.has(normalizedName)) {
        return {
            IsMutating: true,
            Reason: `Blocked mutating step '${step.StepName}' (explicitly listed as side-effecting).`,
        };
    }
    if (hasMutatingFlag(step.Input) || hasMutatingFlag(step.PayloadAtStart)) {
        return {
            IsMutating: true,
            Reason: `Blocked mutating step '${step.StepName}' (input declares side-effecting/mutating flag).`,
        };
    }
    if (!SIDE_EFFECT_CAPABLE_STEP_TYPES.has(step.StepType)) {
        return { IsMutating: false, Reason: null };
    }

    const explicitReadOnly = hasReadOnlyFlag(step.Input) || hasReadOnlyFlag(step.PayloadAtStart);
    if (EXPLICIT_READ_ONLY_REQUIRED_TYPES.has(step.StepType)) {
        if (explicitReadOnly) {
            return { IsMutating: false, Reason: null };
        }
        return {
            IsMutating: true,
            Reason: `Blocked ${step.StepType} step '${step.StepName}' during read-only decision fork (fail-closed unless explicitly marked readOnly: true).`,
        };
    }

    const tokenizedName = tokenizeStepName(step.StepName);
    if (MUTATING_ACTION_PATTERN.test(tokenizedName)) {
        return {
            IsMutating: true,
            Reason: `Blocked mutating ${step.StepType} step '${step.StepName}' during read-only decision fork (zero live side effects allowed).`,
        };
    }
    if (isPlainRecord(step.Input) && typeof step.Input.method === 'string') {
        const method = step.Input.method.trim().toUpperCase();
        if (method && !READ_ONLY_HTTP_METHODS.has(method)) {
            return {
                IsMutating: true,
                Reason: `Blocked HTTP ${method} ${step.StepType} step '${step.StepName}' during read-only decision fork.`,
            };
        }
        if (method && READ_ONLY_HTTP_METHODS.has(method)) {
            return { IsMutating: false, Reason: null };
        }
    }
    if (explicitReadOnly || READ_ONLY_PREFIX_PATTERN.test(tokenizedName)) {
        return { IsMutating: false, Reason: null };
    }
    return {
        IsMutating: true,
        Reason: `Blocked unclassified ${step.StepType} step '${step.StepName}' during read-only decision fork (fail-closed: not positively identified as read-only).`,
    };
}

function hasAnyOverride(overrides: DecisionForkSwappedOverrides): boolean {
    return Boolean(
        overrides.modelId
        || overrides.promptId
        || overrides.policyId
        || (Array.isArray(overrides.skillIds) && overrides.skillIds.length > 0),
    );
}

function normalizeOverrides(overrides: DecisionForkSwappedOverrides): DecisionForkSwappedOverrides {
    const normalized: DecisionForkSwappedOverrides = {};
    if (typeof overrides.modelId === 'string' && overrides.modelId.trim()) {
        normalized.modelId = overrides.modelId.trim();
    }
    if (typeof overrides.promptId === 'string' && overrides.promptId.trim()) {
        normalized.promptId = overrides.promptId.trim();
    }
    if (typeof overrides.policyId === 'string' && overrides.policyId.trim()) {
        normalized.policyId = overrides.policyId.trim();
    }
    if (Array.isArray(overrides.skillIds)) {
        const cleaned = overrides.skillIds.map((id) => id.trim()).filter(Boolean);
        if (cleaned.length > 0) {
            normalized.skillIds = Array.from(new Set(cleaned));
        }
    }
    return normalized;
}

function classifyEventKind(
    outcome: DecisionForkStepOutcome,
    diff: RunTapeStepDiff | undefined,
    forkedFromStep: number,
): DecisionForkEventKind {
    if (outcome.BlockedSideEffect) {
        return 'blocked_side_effect';
    }
    if (outcome.ExecutionMode === 'SimulatedOverride') {
        return 'not_evaluated';
    }
    if (outcome.StepNumber === forkedFromStep) {
        return diff && diff.Status !== 'match' ? 'overridden' : 'unchanged';
    }
    if (outcome.StepNumber > forkedFromStep) {
        if (outcome.ExecutionMode === 'EvaluatedOverride') {
            return diff && diff.Status !== 'match' ? 'diverged' : 'unchanged';
        }
        return diff && diff.Status !== 'match' ? 'downstream_impacted' : 'unchanged';
    }
    return diff && diff.Status !== 'match' ? 'diverged' : 'unchanged';
}

function cloneStepWithDigest(
    step: RunTapeStep,
    patch: Partial<Omit<RunTapeStep, 'StepDigestSha256' | 'Diverged'>>,
    diverged: boolean,
): RunTapeStep {
    const merged: Omit<RunTapeStep, 'StepDigestSha256' | 'Diverged'> = {
        StepNumber: patch.StepNumber ?? step.StepNumber,
        SourceStepId: patch.SourceStepId !== undefined ? patch.SourceStepId : step.SourceStepId,
        StepType: patch.StepType ?? step.StepType,
        StepName: patch.StepName ?? step.StepName,
        Status: patch.Status ?? step.Status,
        Success: patch.Success !== undefined ? patch.Success : step.Success,
        DurationMS: patch.DurationMS ?? step.DurationMS,
        TargetId: patch.TargetId !== undefined ? patch.TargetId : step.TargetId,
        TargetLogId: patch.TargetLogId !== undefined ? patch.TargetLogId : step.TargetLogId,
        Input: patch.Input !== undefined ? patch.Input : step.Input,
        Output: patch.Output !== undefined ? patch.Output : step.Output,
        PayloadAtStart: patch.PayloadAtStart !== undefined ? patch.PayloadAtStart : step.PayloadAtStart,
        PayloadAtEnd: patch.PayloadAtEnd !== undefined ? patch.PayloadAtEnd : step.PayloadAtEnd,
        ErrorMessage: patch.ErrorMessage !== undefined ? patch.ErrorMessage : step.ErrorMessage,
        ToolCallingMode: patch.ToolCallingMode !== undefined ? patch.ToolCallingMode : step.ToolCallingMode,
        NativeToolCallCount: patch.NativeToolCallCount !== undefined ? patch.NativeToolCallCount : step.NativeToolCallCount,
        Fidelity: patch.Fidelity ?? step.Fidelity,
    };
    return {
        ...merged,
        StepDigestSha256: ComputeStepDigest(merged),
        Diverged: diverged,
    };
}

/**
 * Pure, non-destructive decision fork engine built on A-S1's {@link ReplayInterpreter}.
 * Replays prefix steps identically, blocks mutating actions in the fork suffix, and produces
 * recomputed SHA-256 digests plus structured diff events.
 */
export class DecisionForkRunner {
    private readonly interpreter = new ReplayInterpreter();

    /**
     * Forks `baseTape` at `forkedFromStep` with `swappedOverrides` under strict read-only semantics.
     */
    public async Fork(
        baseTape: RunTape,
        forkedFromStep: number,
        swappedOverrides: DecisionForkSwappedOverrides,
        options?: DecisionForkOptions,
    ): Promise<DecisionForkResult> {
        const normalizedOverrides = normalizeOverrides(swappedOverrides ?? {});
        const failResult = (message: string): DecisionForkResult => ({
            Success: false,
            ForkedFromStep: forkedFromStep,
            SwappedOverrides: normalizedOverrides,
            BaseTape: baseTape,
            ForkedTape: baseTape,
            DiffEvents: [],
            StepOutcomes: [],
            StepDiffs: [],
            BlockedSteps: [],
            BlockedMutatingActionsCount: 0,
            LiveMutatingActionsInvoked: 0,
            ExternalSideEffectsCount: 0,
            ErrorMessage: message,
        });

        if (!Number.isInteger(forkedFromStep) || forkedFromStep < 1) {
            return failResult('ForkedFromStep must be a positive integer (1-based step number).');
        }
        if (!hasAnyOverride(normalizedOverrides)) {
            return failResult('At least one override (modelId, promptId, policyId, or skillIds) is required to fork.');
        }

        const replayCheck = this.interpreter.Replay(baseTape, {
            ExpectedSourceDigestSha256: options?.ExpectedBaseDigestSha256,
            RequireVerifiedClean: true,
        });
        if (!replayCheck.DigestVerified || !replayCheck.RedactionVerifiedClean) {
            return failResult(replayCheck.ErrorMessage ?? 'Base Run Tape failed digest or PII cleanliness verification.');
        }

        const ordered = [...baseTape.Steps].sort((a, b) => a.StepNumber - b.StepNumber);
        const hasForkStep = ordered.some((s) => s.StepNumber === forkedFromStep);
        if (!hasForkStep) {
            return failResult(`ForkedFromStep ${forkedFromStep} was not found in the recorded Run Tape.`);
        }

        const scrubber = new PIIScrubber(
            CreateDefaultRedactionProfile(baseTape.RedactionProfileId || DEFAULT_REDACTION_PROFILE_ID),
        );
        const extraMutating = options?.ExtraMutatingStepNames
            ? new Set(options.ExtraMutatingStepNames.map((n) => n.trim().toLowerCase()))
            : undefined;

        const forkedSteps: RunTapeStep[] = [];
        const stepOutcomes: DecisionForkStepOutcome[] = [];
        const blockedSteps: number[] = [];

        for (const step of ordered) {
            if (step.StepNumber < forkedFromStep) {
                const preserved = cloneStepWithDigest(step, { Fidelity: 'RecordedReplay' }, false);
                forkedSteps.push(preserved);
                stepOutcomes.push({
                    StepNumber: step.StepNumber,
                    StepName: step.StepName,
                    StepType: step.StepType,
                    IsInForkSuffix: false,
                    ExecutionMode: 'RecordedPrefix',
                    OriginalStatus: step.Status,
                    ForkedStatus: preserved.Status,
                    OriginalSuccess: step.Success,
                    ForkedSuccess: preserved.Success,
                    BlockedSideEffect: false,
                    BlockedReason: null,
                    OriginalDigestSha256: step.StepDigestSha256,
                    ForkedDigestSha256: preserved.StepDigestSha256,
                });
                continue;
            }

            const mutatingCheck = DetectMutatingActionStep(step, extraMutating);
            if (mutatingCheck.IsMutating) {
                blockedSteps.push(step.StepNumber);
                const blockedStep = cloneStepWithDigest(
                    step,
                    {
                        Fidelity: 'DecisionFork',
                        Output: {
                            blocked: true,
                            reason: mutatingCheck.Reason,
                            liveExecutionPrevented: true,
                        },
                        ErrorMessage: mutatingCheck.Reason,
                        Success: false,
                    },
                    true,
                );
                forkedSteps.push(blockedStep);
                stepOutcomes.push({
                    StepNumber: step.StepNumber,
                    StepName: step.StepName,
                    StepType: step.StepType,
                    IsInForkSuffix: true,
                    ExecutionMode: 'BlockedMutatingAction',
                    OriginalStatus: step.Status,
                    ForkedStatus: blockedStep.Status,
                    OriginalSuccess: step.Success,
                    ForkedSuccess: blockedStep.Success,
                    BlockedSideEffect: true,
                    BlockedReason: mutatingCheck.Reason,
                    OriginalDigestSha256: step.StepDigestSha256,
                    ForkedDigestSha256: blockedStep.StepDigestSha256,
                });
                continue;
            }

            let executionMode: DecisionForkExecutionMode = 'PreservedReadOnly';
            let forkedOutput: RunTapeValue = step.Output;
            let forkedStatus: RunTapeStep['Status'] = step.Status;
            let forkedSuccess: boolean | null = step.Success;
            let diverged = false;

            const isOverrideTarget = step.StepNumber === forkedFromStep || step.StepType === 'Prompt';
            if (isOverrideTarget && options?.Evaluator) {
                const evaluated = await options.Evaluator(step, normalizedOverrides);
                const scrubbedOut = scrubber.ScrubValue(evaluated.Output, `fork.steps[${step.StepNumber}].output`);
                if (!scrubbedOut.VerifiedClean) {
                    return failResult(`Fork evaluator output at step ${step.StepNumber} failed PII verification.`);
                }
                forkedOutput = scrubbedOut.Value;
                forkedStatus = evaluated.Status ?? step.Status;
                forkedSuccess = evaluated.Success !== undefined ? evaluated.Success : step.Success;
                executionMode = 'EvaluatedOverride';
                diverged = true;
            } else if (isOverrideTarget) {
                // No evaluator ran — preserve original output and mark as not evaluated
                // instead of emitting a wrapper object that looks like output divergence.
                forkedOutput = step.Output;
                executionMode = 'SimulatedOverride';
                diverged = false;
            }

            const forkedStep = cloneStepWithDigest(
                step,
                {
                    Fidelity: 'DecisionFork',
                    Output: forkedOutput,
                    Status: forkedStatus,
                    Success: forkedSuccess,
                },
                diverged,
            );
            forkedSteps.push(forkedStep);
            stepOutcomes.push({
                StepNumber: step.StepNumber,
                StepName: step.StepName,
                StepType: step.StepType,
                IsInForkSuffix: true,
                ExecutionMode: executionMode,
                OriginalStatus: step.Status,
                ForkedStatus: forkedStep.Status,
                OriginalSuccess: step.Success,
                ForkedSuccess: forkedStep.Success,
                BlockedSideEffect: false,
                BlockedReason: null,
                OriginalDigestSha256: step.StepDigestSha256,
                ForkedDigestSha256: forkedStep.StepDigestSha256,
            });
        }

        const lastForkedStep = forkedSteps[forkedSteps.length - 1];
        const lastOutcome = stepOutcomes[stepOutcomes.length - 1];
        const terminalStepChangedByEvaluator = Boolean(
            lastForkedStep
            && lastOutcome
            && lastOutcome.ExecutionMode === 'EvaluatedOverride'
            && lastOutcome.ForkedDigestSha256 !== lastOutcome.OriginalDigestSha256,
        );
        const outputSummary: RunTapeValue = terminalStepChangedByEvaluator && lastForkedStep
            ? (isAgentRunOutputWrapper(baseTape.OutputSummary)
                ? {
                    ...baseTape.OutputSummary,
                    finalPayload: lastForkedStep.Output,
                }
                : lastForkedStep.Output)
            : baseTape.OutputSummary;
        const forkedDigest = ComputeTapeDigest(
            baseTape.SourceEntity,
            baseTape.SourceRunId,
            baseTape.RedactionProfileId,
            baseTape.InputSummary,
            outputSummary,
            forkedSteps,
        );

        const forkedTape: RunTape = {
            ...baseTape,
            SourceDigestSha256: forkedDigest,
            Fidelity: 'DecisionFork',
            ModelId: normalizedOverrides.modelId ?? baseTape.ModelId,
            PromptId: normalizedOverrides.promptId ?? baseTape.PromptId,
            OutputSummary: outputSummary,
            Steps: forkedSteps,
            Metadata: {
                ...baseTape.Metadata,
                forkedFromStep,
                baseDigestSha256: baseTape.SourceDigestSha256,
                swappedOverrides: buildOverridesMetadata(normalizedOverrides),
                simulatedOnly: !options?.Evaluator,
                blockedMutatingActionsCount: blockedSteps.length,
                liveMutatingActionsInvoked: 0,
            },
        };

        if (!VerifyRunTapeClean(forkedTape, scrubber)) {
            return failResult('Forked Run Tape failed independent post-hoc PII verification.');
        }

        const stepDiffs = this.interpreter.CompareTapes(baseTape, forkedTape);
        const diffByStep = new Map<number, RunTapeStepDiff>();
        for (const d of stepDiffs) {
            diffByStep.set(d.StepNumber, d);
        }

        const diffEvents: DecisionForkDiffEvent[] = stepOutcomes.map((outcome) => {
            const diff = diffByStep.get(outcome.StepNumber);
            const eventKind = classifyEventKind(outcome, diff, forkedFromStep);
            return {
                StepNumber: outcome.StepNumber,
                StepName: outcome.StepName,
                EventKind: eventKind,
                ExecutionMode: outcome.ExecutionMode,
                ChangedFields: diff?.ChangedFields ?? [],
                OriginalStatus: outcome.OriginalStatus,
                ForkedStatus: outcome.ForkedStatus,
                OriginalOutput: diff?.BaseStep?.Output ?? null,
                ForkedOutput: diff?.CandidateStep?.Output ?? null,
                AppliedOverrides: outcome.IsInForkSuffix ? normalizedOverrides : null,
                BlockedReason: outcome.BlockedReason,
            };
        });

        return {
            Success: true,
            ForkedFromStep: forkedFromStep,
            SwappedOverrides: normalizedOverrides,
            BaseTape: baseTape,
            ForkedTape: forkedTape,
            DiffEvents: diffEvents,
            StepOutcomes: stepOutcomes,
            StepDiffs: stepDiffs,
            BlockedSteps: blockedSteps,
            BlockedMutatingActionsCount: blockedSteps.length,
            LiveMutatingActionsInvoked: 0,
            ExternalSideEffectsCount: 0,
        };
    }
}

/** Result returned by {@link ReconstructAndVerifyForkedTape}. */
export interface ForkedTapeVerificationResult {
    Verified: boolean;
    ServerForkedTape: RunTape | null;
    Reason: string | null;
}

/**
 * Verifies a client-supplied `DecisionFork` tape against an authoritative server-loaded base tape
 * by re-running {@link DecisionForkRunner.Fork} server-side with the declared `forkedFromStep`
 * and `swappedOverrides` (no client evaluator). Never trusts client step or summary content.
 */
export async function ReconstructAndVerifyForkedTape(
    candidateForkTape: RunTape,
    authoritativeBaseTape: RunTape,
): Promise<ForkedTapeVerificationResult> {
    const baseDigest = typeof candidateForkTape.Metadata?.baseDigestSha256 === 'string'
        ? candidateForkTape.Metadata.baseDigestSha256
        : '';
    if (!SHA256_DIGEST_REGEX.test(baseDigest) || baseDigest !== authoritativeBaseTape.SourceDigestSha256) {
        return {
            Verified: false,
            ServerForkedTape: null,
            Reason: 'Forked tape baseDigestSha256 does not match the authoritative server-built source run.',
        };
    }

    const rawForkStep = candidateForkTape.Metadata?.forkedFromStep;
    if (typeof rawForkStep !== 'number' || !Number.isInteger(rawForkStep) || rawForkStep < 1) {
        return {
            Verified: false,
            ServerForkedTape: null,
            Reason: 'Forked tape is missing a valid Metadata.forkedFromStep integer.',
        };
    }

    const rawOverrides = candidateForkTape.Metadata?.swappedOverrides;
    if (!isPlainRecord(rawOverrides)) {
        return {
            Verified: false,
            ServerForkedTape: null,
            Reason: 'Forked tape is missing Metadata.swappedOverrides required for server-side verification.',
        };
    }

    const declaredOverrides: DecisionForkSwappedOverrides = {
        ...(typeof rawOverrides.modelId === 'string' ? { modelId: rawOverrides.modelId } : {}),
        ...(typeof rawOverrides.promptId === 'string' ? { promptId: rawOverrides.promptId } : {}),
        ...(typeof rawOverrides.policyId === 'string' ? { policyId: rawOverrides.policyId } : {}),
        ...(Array.isArray(rawOverrides.skillIds)
            ? { skillIds: rawOverrides.skillIds.filter((id): id is string => typeof id === 'string') }
            : {}),
    };
    const normalized = normalizeOverrides(declaredOverrides);
    if (!hasAnyOverride(normalized)) {
        return {
            Verified: false,
            ServerForkedTape: null,
            Reason: 'Forked tape Metadata.swappedOverrides must declare at least one override.',
        };
    }

    const runner = new DecisionForkRunner();
    const serverFork = await runner.Fork(authoritativeBaseTape, rawForkStep, normalized);
    if (!serverFork.Success) {
        return {
            Verified: false,
            ServerForkedTape: null,
            Reason: serverFork.ErrorMessage ?? 'Server-side decision fork reconstruction failed.',
        };
    }

    const expected = serverFork.ForkedTape;
    if (
        candidateForkTape.SourceDigestSha256 !== expected.SourceDigestSha256
        || candidateForkTape.ModelId !== expected.ModelId
        || candidateForkTape.PromptId !== expected.PromptId
        || candidateForkTape.Steps.length !== expected.Steps.length
    ) {
        return {
            Verified: false,
            ServerForkedTape: null,
            Reason: 'Forked tape content does not match the authoritative server-reconstructed decision fork.',
        };
    }

    return {
        Verified: true,
        ServerForkedTape: expected,
        Reason: null,
    };
}
