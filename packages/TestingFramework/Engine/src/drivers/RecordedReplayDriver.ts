/**
 * @fileoverview Deterministic, zero-side-effect RecordedReplayDriver that replays
 * redacted Run Tapes without executing live LLM calls or external write tools.
 * @module @memberjunction/testing-engine
 */

import { RegisterClass, IsValidUUID } from '@memberjunction/global';
import type { MJTestEntity, MJTestEntity_ITestConfiguration } from '@memberjunction/core-entities';
import type {
    InspectableRunEntity,
    OracleResult,
    RunTape,
    TestRunOutputItem,
    ValidationError,
    ValidationResult,
} from '@memberjunction/testing-engine-base';
import { BaseTestDriver } from './BaseTestDriver';
import type { DriverExecutionContext, DriverExecutionResult, OracleInput } from '../types';
import { LoadAndBuildRunTape } from '../replay/run-tape-builder';
import {
    ReplayInterpreter,
    VerifyRunTapeClean,
    type ReplayInterpreterResult,
} from '../replay/replay-interpreter';
import type { PromptEvalActualOutput } from '../oracles/AgentDecisionOracle';
import type { RawTurn } from '../eval/decision';

const PROMPT_EVAL_SHAPE_ORACLES: ReadonlySet<string> = new Set([
    'agent-decision-match',
    'response-well-formed',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPromptEvalActualOutput(value: unknown): value is PromptEvalActualOutput {
    return isPlainRecord(value) && isPlainRecord(value.turn);
}

function isRawTurn(value: unknown): value is RawTurn {
    return isPlainRecord(value) && ('toolCalls' in value || 'controlToolMap' in value || 'toolNameMap' in value);
}

function wrapValueAsPromptEvalOutput(value: unknown, executionError: string | null): PromptEvalActualOutput {
    if (isPromptEvalActualOutput(value)) {
        return executionError && !value.executionError
            ? { ...value, executionError }
            : value;
    }
    if (isRawTurn(value)) {
        return { turn: value, executionError };
    }
    if (typeof value === 'string') {
        return { turn: { text: value }, executionError };
    }
    if (value !== null && value !== undefined) {
        return { turn: { text: JSON.stringify(value) }, executionError };
    }
    return { turn: { text: '' }, executionError };
}

function isAgentRunOutputWrapper(value: unknown): value is {
    finalPayload: unknown;
    message: unknown;
    errorMessage: unknown;
} {
    if (!isPlainRecord(value)) {
        return false;
    }
    const keys = Object.keys(value);
    return keys.length === 3
        && 'finalPayload' in value
        && 'message' in value
        && 'errorMessage' in value;
}

function unwrapAgentRunOutput(
    tape: RunTape,
    finalOutput: unknown,
): { hasWrapper: true; payload: unknown; message: string | null; errorMessage: string | null } | { hasWrapper: false } {
    if (tape.SourceEntity !== 'MJ: AI Agent Runs' || finalOutput !== tape.OutputSummary || !isAgentRunOutputWrapper(finalOutput)) {
        return { hasWrapper: false };
    }
    const errorMessage = typeof finalOutput.errorMessage === 'string' && finalOutput.errorMessage.trim().length > 0
        ? finalOutput.errorMessage
        : null;
    const message = typeof finalOutput.message === 'string' ? finalOutput.message : null;
    return {
        hasWrapper: true,
        payload: finalOutput.finalPayload,
        message,
        errorMessage,
    };
}

function adaptReplayOutputForOracle(
    oracleType: string,
    finalOutput: unknown,
    tape: RunTape,
): unknown {
    const unwrapped = unwrapAgentRunOutput(tape, finalOutput);
    if (!PROMPT_EVAL_SHAPE_ORACLES.has(oracleType)) {
        if (unwrapped.hasWrapper) {
            return unwrapped.payload !== null && unwrapped.payload !== undefined
                ? unwrapped.payload
                : unwrapped.message;
        }
        return finalOutput;
    }
    const stepError = tape.SourceEntity === 'MJ: AI Prompt Runs'
        ? (tape.Steps[0]?.ErrorMessage ?? null)
        : null;
    if (unwrapped.hasWrapper) {
        if (unwrapped.payload !== null && unwrapped.payload !== undefined) {
            return wrapValueAsPromptEvalOutput(unwrapped.payload, unwrapped.errorMessage);
        }
        return { turn: { text: unwrapped.message ?? '' }, executionError: unwrapped.errorMessage };
    }
    return wrapValueAsPromptEvalOutput(finalOutput, stepError);
}

/** One oracle configuration entry inside a RecordedReplay test configuration. */
export interface RecordedReplayOracleConfig {
    type: string;
    weight?: number;
    advisory?: boolean;
    config?: Record<string, unknown>;
}

/** Configuration shape accepted by {@link RecordedReplayDriver}. */
export interface RecordedReplayConfig extends MJTestEntity_ITestConfiguration {
    /** Optional inline pre-built redacted Run Tape for fully offline playback. */
    tape?: RunTape;
    /** Optional oracles evaluated deterministically against the replayed output. */
    oracles?: RecordedReplayOracleConfig[];
    /** Optional oracle scoring weights keyed by oracle type. */
    scoringWeights?: Record<string, number>;
    /** Optional override stopping playback at a 1-based step number. */
    stopAtStep?: number;
    /** Optional timeout override in milliseconds. */
    maxExecutionTime?: number;
}

const SUPPORTED_LIVE_SOURCE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: AI Agent Runs',
    'MJ: AI Prompt Runs',
]);

/**
 * Strict allowlist of pure, deterministic, zero-side-effect in-memory oracles permitted
 * during `RecordedReplayDriver` execution. Oracles that call live models (`llm-judge`,
 * `decision-judge`, `rubric`), run SQL (`sql-validate`), or query the database
 * (`trace-no-errors`, `trace-validate-sub-agents`) are refused to preserve the
 * zero-side-effect replay guarantee.
 */
export const RECORDED_REPLAY_ALLOWED_ORACLES: ReadonlySet<string> = new Set([
    'exact-match',
    'schema-validate',
    'agent-decision-match',
    'response-well-formed',
    'decision-label-match',
    'discovery-label-match',
]);

function isAllowedReplayOracle(oracleType: string): boolean {
    return RECORDED_REPLAY_ALLOWED_ORACLES.has(oracleType);
}

function isInspectableEntity(value: string | undefined): value is InspectableRunEntity {
    return typeof value === 'string' && SUPPORTED_LIVE_SOURCE_ENTITIES.has(value);
}

/**
 * Replays a recorded, PII-redacted {@link RunTape} deterministically with
 * **zero production side effects**.
 *
 * - Never calls `AIPromptRunner`, `AgentRunner`, `ActionEngine`, or any external tool.
 * - Verifies SHA-256 tape/step digests and `Redaction.VerifiedClean === true` before
 *   reporting success.
 * - Emits the redacted tape payload as a structured `TestRunOutputItem` (`outputTypeName: 'Data'`,
 *   with `metadata.artifactKind: 'Tape'`) so `TestEngine.persistOutputs()` saves it against the
 *   seeded `MJ: Test Run Output Types` lookup row without dropping it.
 */
@RegisterClass(BaseTestDriver, 'RecordedReplayDriver')
export class RecordedReplayDriver extends BaseTestDriver {
    private readonly interpreter = new ReplayInterpreter();

    /** Recorded playback is purely synchronous/in-memory and honors abort checks cleanly. */
    public override supportsCancellation(): boolean {
        return true;
    }

    /**
     * Executes a recorded replay test with zero external side effects.
     */
    public override async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const startedAt = Date.now();
        this.logToTestRun(context, 'info', 'Starting deterministic recorded replay (0 external side effects)');

        const config = this.parseConfig<RecordedReplayConfig>(context.test);
        this.validateReplayMode(config.replay?.mode);
        const expected = this.tryParseExpectedOutcomes(context.test);
        const tape = await this.resolveTape(config, context);
        const replayResult = this.interpreter.Replay(tape, {
            ExpectedSourceDigestSha256: config.replay?.sourceDigestSha256,
            StopAtStep: config.stopAtStep,
            RequireVerifiedClean: true,
        });

        const oracleResults = replayResult.RedactionVerifiedClean
            ? await this.evaluateOracles(config, tape, replayResult, expected, context)
            : [this.buildIntegrityOracle(replayResult)];
        const passedChecks = oracleResults.filter((r) => r.passed).length;
        const gatingOracles = oracleResults.filter((r) => !r.advisory);
        const status = replayResult.Success && this.determineStatus(gatingOracles.length > 0 ? gatingOracles : oracleResults) === 'Passed'
            ? 'Passed'
            : 'Failed';
        const score = this.calculateScore(oracleResults, config.scoringWeights);
        const targetEntityInfo = (context.provider ?? this.Provider).EntityByName(tape.SourceEntity);
        const outputs = replayResult.RedactionVerifiedClean ? this.buildOutputs(tape, replayResult) : [];

        return {
            targetType: 'RecordedReplay',
            targetLogEntityId: targetEntityInfo?.ID,
            targetLogId: tape.SourceRunId,
            status,
            score,
            oracleResults,
            passedChecks,
            failedChecks: oracleResults.length - passedChecks,
            totalChecks: oracleResults.length,
            inputData: replayResult.RedactionVerifiedClean ? tape.InputSummary : undefined,
            expectedOutput: expected,
            actualOutput: {
                finalOutput: replayResult.FinalOutput,
                sourceDigestSha256: replayResult.SourceDigestSha256,
                replayedStepCount: replayResult.ReplayedSteps.length,
                digestVerified: replayResult.DigestVerified,
                redactionVerifiedClean: replayResult.RedactionVerifiedClean,
                externalSideEffectsCount: replayResult.ExternalSideEffectsCount,
                liveModelCallsCount: replayResult.LiveModelCallsCount,
                writeToolCallsCount: replayResult.WriteToolCallsCount,
            },
            totalCost: 0,
            durationMs: Math.max(0, Date.now() - startedAt),
            errorMessage: replayResult.ErrorMessage,
            outputs,
            tier: 'replay',
            replay: {
                tier: 'replay',
                steps: replayResult.ReplayedSteps.length,
                healed: 0,
                diverged: replayResult.DivergedSteps.length,
                allStepsSucceeded: replayResult.Success,
                fellBackToLlm: false,
            },
        };
    }

    /**
     * Validates that a test specifies either an inline `tape` or a valid `replay` reference
     * pointing to an inspectable MJ run entity.
     */
    public override async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const base = await super.Validate(test);
        if (!base.valid) {
            return base;
        }
        try {
            const config = this.parseConfig<RecordedReplayConfig>(test);
            const errors: ValidationError[] = [...base.errors];
            this.validateReplaySource(config, errors);
            return {
                valid: errors.length === 0,
                errors,
                warnings: base.warnings,
            };
        } catch (error) {
            return {
                valid: false,
                errors: [
                    {
                        category: 'configuration',
                        message: `Configuration validation failed: ${error instanceof Error ? error.message : String(error)}`,
                        field: 'Configuration',
                    },
                ],
                warnings: [],
            };
        }
    }

    private validateReplayMode(mode: string | undefined, errors?: ValidationError[]): void {
        if (mode === undefined || mode === 'RecordedReplay') {
            return;
        }
        const message = mode === 'DecisionFork'
            ? 'DecisionFork mode is not executed by RecordedReplayDriver (use A/S-2 DecisionForkRunner)'
            : mode === 'SubstrateSandbox'
                ? 'SubstrateSandbox mode is not executed by RecordedReplayDriver (use Contract C HarborTaskDriver)'
                : `Unsupported replay.mode '${mode}' for RecordedReplayDriver (expected 'RecordedReplay')`;
        if (errors) {
            errors.push({
                category: 'configuration',
                message,
                field: 'Configuration.replay.mode',
            });
        } else {
            throw new Error(message);
        }
    }

    private validateReplaySource(config: RecordedReplayConfig, errors: ValidationError[]): void {
        this.validateReplayMode(config.replay?.mode, errors);
        if (config.oracles?.length) {
            for (const oracleCfg of config.oracles) {
                if (!isAllowedReplayOracle(oracleCfg.type)) {
                    errors.push({
                        category: 'configuration',
                        message: `Oracle '${oracleCfg.type}' is forbidden during zero-side-effect RecordedReplay. Allowed pure oracles: ${Array.from(RECORDED_REPLAY_ALLOWED_ORACLES).join(', ')}`,
                        field: 'Configuration.oracles',
                    });
                }
            }
        }
        if (config.tape) {
            if (!config.tape.SourceDigestSha256) {
                errors.push({
                    category: 'configuration',
                    message: 'Inline tape must include SourceDigestSha256',
                    field: 'Configuration.tape.SourceDigestSha256',
                });
            }
            if (config.tape.Redaction?.VerifiedClean !== true) {
                errors.push({
                    category: 'configuration',
                    message: 'Inline tape must be verified clean by the PII scrubber (VerifiedClean: true)',
                    field: 'Configuration.tape.Redaction.VerifiedClean',
                });
            } else if (!VerifyRunTapeClean(config.tape)) {
                errors.push({
                    category: 'configuration',
                    message: 'Inline tape failed independent PII verification despite claiming VerifiedClean: true',
                    field: 'Configuration.tape.Redaction.VerifiedClean',
                });
            }
            return;
        }
        if (!config.replay) {
            errors.push({
                category: 'configuration',
                message: 'RecordedReplayDriver requires either Configuration.tape or Configuration.replay',
                field: 'Configuration.replay',
            });
            return;
        }
        if (!isInspectableEntity(config.replay.sourceEntity)) {
            errors.push({
                category: 'configuration',
                message: `Unsupported replay.sourceEntity '${config.replay.sourceEntity ?? ''}' — expected 'MJ: AI Agent Runs' or 'MJ: AI Prompt Runs'`,
                field: 'Configuration.replay.sourceEntity',
            });
        }
        if (!config.replay.sourceRunId || !IsValidUUID(config.replay.sourceRunId)) {
            errors.push({
                category: 'configuration',
                message: 'Configuration.replay.sourceRunId must be a valid UUID',
                field: 'Configuration.replay.sourceRunId',
            });
        }
    }

    private async resolveTape(config: RecordedReplayConfig, context: DriverExecutionContext): Promise<RunTape> {
        if (config.tape) {
            return config.tape;
        }
        const replayCfg = config.replay;
        if (!replayCfg || !isInspectableEntity(replayCfg.sourceEntity) || !replayCfg.sourceRunId) {
            throw new Error(
                'RecordedReplayDriver requires either Configuration.tape or Configuration.replay with sourceEntity and sourceRunId',
            );
        }
        this.validateReplayMode(replayCfg.mode);
        const loaded = await LoadAndBuildRunTape({
            SourceEntity: replayCfg.sourceEntity,
            SourceRunId: replayCfg.sourceRunId,
            Provider: context.provider ?? this.Provider,
            ContextUser: context.contextUser,
            RedactionProfileId: replayCfg.redactionProfileId,
            IncludeSteps: true,
        });
        if (!loaded) {
            throw new Error(`Source run '${replayCfg.sourceEntity}/${replayCfg.sourceRunId}' was not found or is not readable`);
        }
        return loaded.Tape;
    }

    private tryParseExpectedOutcomes(test: MJTestEntity): Record<string, unknown> | undefined {
        if (!test.ExpectedOutcomes || test.ExpectedOutcomes.trim() === '') {
            return undefined;
        }
        try {
            return JSON.parse(test.ExpectedOutcomes) as Record<string, unknown>;
        } catch {
            return undefined;
        }
    }

    private buildIntegrityOracle(replayResult: ReplayInterpreterResult): OracleResult {
        return {
            oracleType: 'tape-integrity',
            passed: replayResult.Success,
            score: replayResult.Success ? 1 : 0,
            message: replayResult.Success
                ? `Replayed ${replayResult.ReplayedSteps.length} step(s) deterministically with verified SHA-256 digest and 0 external side effects`
                : (replayResult.ErrorMessage ?? `Replay diverged on step(s): ${replayResult.DivergedSteps.join(', ')}`),
            details: {
                sourceDigestSha256: replayResult.SourceDigestSha256,
                digestVerified: replayResult.DigestVerified,
                redactionVerifiedClean: replayResult.RedactionVerifiedClean,
                externalSideEffectsCount: replayResult.ExternalSideEffectsCount,
                liveModelCallsCount: replayResult.LiveModelCallsCount,
                writeToolCallsCount: replayResult.WriteToolCallsCount,
                divergedSteps: replayResult.DivergedSteps,
            },
        };
    }

    private async evaluateOracles(
        config: RecordedReplayConfig,
        tape: RunTape,
        replayResult: ReplayInterpreterResult,
        expected: Record<string, unknown> | undefined,
        context: DriverExecutionContext,
    ): Promise<OracleResult[]> {
        const results: OracleResult[] = [this.buildIntegrityOracle(replayResult)];
        if (!config.oracles?.length) {
            return results;
        }

        for (const oracleCfg of config.oracles) {
            if (!isAllowedReplayOracle(oracleCfg.type)) {
                results.push({
                    oracleType: oracleCfg.type,
                    passed: false,
                    score: 0,
                    advisory: false,
                    message: `Oracle '${oracleCfg.type}' is forbidden during zero-side-effect RecordedReplay (only pure deterministic oracles are allowed: ${Array.from(RECORDED_REPLAY_ALLOWED_ORACLES).join(', ')})`,
                    evaluationFailed: true,
                });
                continue;
            }
            const oracle = context.oracleRegistry.get(oracleCfg.type);
            if (!oracle) {
                results.push({
                    oracleType: oracleCfg.type,
                    passed: false,
                    score: 0,
                    advisory: oracleCfg.advisory,
                    message: `Oracle '${oracleCfg.type}' is not registered`,
                    evaluationFailed: true,
                });
                continue;
            }
            const oracleInput: OracleInput = {
                test: context.test,
                testRunId: context.testRun.ID,
                expectedOutput: expected,
                actualOutput: adaptReplayOutputForOracle(oracleCfg.type, replayResult.FinalOutput, tape),
                targetEntity: tape,
                contextUser: context.contextUser,
                provider: context.provider ?? this.Provider,
                judgeConfigurationId: context.options.judgeConfigurationId,
            };
            try {
                const outcome = await oracle.evaluate(oracleInput, oracleCfg.config ?? {});
                results.push({
                    ...outcome,
                    advisory: oracleCfg.advisory ?? outcome.advisory,
                });
            } catch (error) {
                results.push({
                    oracleType: oracleCfg.type,
                    passed: false,
                    score: 0,
                    advisory: oracleCfg.advisory,
                    message: `Oracle execution failed: ${error instanceof Error ? error.message : String(error)}`,
                    evaluationFailed: true,
                });
            }
        }
        return results;
    }

    private buildOutputs(tape: RunTape, replayResult: ReplayInterpreterResult): TestRunOutputItem[] {
        const serialized = JSON.stringify({
            tapeDigestSha256: tape.SourceDigestSha256,
            redactionProfileId: tape.RedactionProfileId,
            redaction: tape.Redaction,
            sourceEntity: tape.SourceEntity,
            sourceRunId: tape.SourceRunId,
            steps: replayResult.ReplayedSteps,
            finalOutput: replayResult.FinalOutput,
        });
        return [
            {
                outputTypeName: 'Data',
                sequence: 1,
                name: `Replay Tape (${tape.SourceRunId})`,
                description: `Deterministic redacted playback of ${tape.SourceEntity} ${tape.SourceRunId}`,
                mimeType: 'application/json',
                inlineData: serialized,
                fileSizeBytes: Buffer.byteLength(serialized, 'utf8'),
                metadata: {
                    artifactKind: 'Tape',
                    sourceDigestSha256: tape.SourceDigestSha256,
                    redactionProfileId: tape.RedactionProfileId,
                    verifiedClean: replayResult.RedactionVerifiedClean,
                    externalSideEffectsCount: 0,
                },
            },
        ];
    }
}
