/**
 * @fileoverview Test driver for AI Agent evaluation
 * @module @memberjunction/testing-engine
 */

import { UserInfo, Metadata, EntityInfo, IMetadataProvider, RunView } from '@memberjunction/core';
import { EscapeSQLString, MJLruCache, RegisterClass, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { MJAIAgentEntity, MJAIAgentRunEntity, MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import type { MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import { AgentRunner } from '@memberjunction/ai-agents';
import { ChatMessage } from '@memberjunction/ai';
import { BaseTestDriver } from './BaseTestDriver';
import { BuildJudgeOutputEvidence, JudgeOutputEvidence } from '../utils/judge-evidence';
import type { JudgeCriterionInput } from '../oracles/judge-trace';
import { ComponentRegistryFetcher, LoadJudgeArtifacts } from './agent-run-evidence';
import { EnsureImplicitRubricOracle, PublishedVersionPin, ResolveRubric, WeightsForImplicitRubric, type RubricSuiteRow } from '../oracles/rubric-resolution';
import { BuildModelSubstitutionDiagnostics, MergeDiagnostics } from '../oracles/judge-diagnostics';
import {
    BenchmarkDiagnosticInfo,
    DriverExecutionContext,
    SuiteFixtureContext,
    DriverExecutionResult,
    OracleInput,
    OracleResult,
    TurnResult,
    ValidationResult,
    ValidationError,
    ValidationWarning
} from '../types';

export interface AgentRubricResolution {
    rubricId: string;
    evaluatorConfig?: Record<string, unknown> | string;
}

/**
 * Extract output payload from an agent run.
 * Parses the FinalPayload string property; falls back to `{ message: agentRun.Message }`
 * for conversational agents whose output sits in Message, or `{}` when both are empty.
 */
export function ExtractOutputPayload(agentRun: { FinalPayload?: string | null; Message?: string | null }): Record<string, unknown> {
    const finalPayloadObject = SafeJSONParse(agentRun.FinalPayload ?? '');
    if (finalPayloadObject && Object.keys(finalPayloadObject).length > 0) {
        return finalPayloadObject;
    }
    if (agentRun.Message) {
        return { message: agentRun.Message };
    }
    return finalPayloadObject ?? {};
}

/**
 * Configuration for Agent Evaluation tests.
 */
export interface AgentEvalConfig {
    /**
     * Agent to test
     */
    agentId: string;

    /**
     * Oracles to run for evaluation
     */
    oracles: {
        type: string;
        config?: Record<string, unknown>;
        weight?: number;
    }[];

    /**
     * Scoring weights by oracle type
     */
    scoringWeights?: Record<string, number>;

    /**
     * Maximum execution time in milliseconds
     */
    maxExecutionTime?: number;

    /**
     * When to evaluate with oracles in multi-turn tests
     * - "final-turn-only": Run oracles only on final turn (default)
     * - "each-turn": Run oracles after each turn
     * - "all-turns-aggregate": Evaluate all turns together at the end
     */
    evaluationStrategy?: 'final-turn-only' | 'each-turn' | 'all-turns-aggregate';

    /**
     * What judge oracles (llm-judge, decision-judge, rubric) see besides the bare output. By default
     * they see the agent's final message, final payload and output artifacts — with registry
     * component manifests resolved to full specs — whenever that adds to the payload alone.
     */
    judgeEvidence?: AgentEvalJudgeEvidenceConfig;
}

/** Controls the evidence judge oracles see for an agent run. */
export interface AgentEvalJudgeEvidenceConfig {
    /** False sends judges only the bare output, as before this option existed. Default true. */
    enabled?: boolean;
    /** Include the run's output artifacts. Default true. */
    includeArtifacts?: boolean;
    /** Resolve `location: "registry"` component manifests to their full spec. Default true. */
    resolveRegistryComponents?: boolean;
    /** Characters any one item may contribute. Default 40,000. */
    maxCharsPerItem?: number;
    /** Characters all items together may contribute. Default 120,000. */
    maxTotalChars?: number;
}

/** The oracle types that judge the output's substance and so read judge evidence. */
export const JUDGE_ORACLE_TYPES: ReadonlySet<string> = new Set(['llm-judge', 'decision-judge', 'rubric']);

/**
 * Single turn in a multi-turn test
 */
export interface AgentEvalTurn {
    /**
     * User message for this turn
     */
    userMessage: string;

    /**
     * Input payload for this turn.
     * - Turn 1: Use this payload (if provided)
     * - Turn N (N>1): Automatically populated from previous turn's output
     */
    inputPayload?: Record<string, unknown>;

    /**
     * Optional: Override execution params for this specific turn
     */
    executionParams?: {
        modelOverride?: string;
        temperatureOverride?: number;
        maxTokensOverride?: number;
    };

    /**
     * Optional: Expected outcomes specific to this turn
     * (for per-turn oracle evaluation)
     */
    expectedOutcomes?: AgentEvalExpectedOutcomes;
}

/**
 * Input definition for Agent Evaluation tests.
 */
export interface AgentEvalInput {
    /**
     * Single-turn: User message to send to agent (backward compatible)
     */
    userMessage?: string;

    /**
     * Single-turn: Input payload (backward compatible)
     */
    inputPayload?: Record<string, unknown>;

    /**
     * Multi-turn: Array of turns to execute
     */
    turns?: AgentEvalTurn[];

    /**
     * Optional conversation context
     */
    conversationContext?: {
        conversationId?: string;
        priorMessages?: Array<{
            role: 'user' | 'assistant';
            content: string;
        }>;
    };

    /**
     * Optional agent execution parameters (applies to all turns unless overridden)
     */
    executionParams?: {
        modelOverride?: string;
        temperatureOverride?: number;
        maxTokensOverride?: number;
    };
}

/**
 * Expected outcomes for Agent Evaluation tests.
 */
export interface AgentEvalExpectedOutcomes {
    /**
     * Expected response patterns (for regex matching)
     */
    responsePatterns?: string[];

    /**
     * Expected entities mentioned in response
     */
    expectedEntities?: string[];

    /**
     * Expected actions taken
     */
    expectedActions?: string[];

    /**
     * Schema for response validation
     */
    responseSchema?: Record<string, unknown>;

    /**
     * SQL queries to validate database state
     */
    sqlValidations?: Array<{
        query: string;
        expectedResult: unknown;
    }>;

    /**
     * Validation criteria for the judge oracles (`LLMJudgeOracle` and `DecisionJudgeOracle`), each a
     * string or `{ criterion, weight }`. Both judges read the list with `ReadJudgeCriteria`, so they
     * accept and reject the same entries; the weights apply to the weighted score.
     */
    judgeValidationCriteria?: JudgeCriterionInput[];
}

/**
 * Test driver for AI Agent evaluation.
 *
 * Executes an AI agent with test input, runs configured oracles,
 * and creates bidirectional link between TestRun and AgentRun.
 *
 * @example
 * ```typescript
 * // Configuration JSON in Test entity
 * {
 *   "agentId": "agent-123",
 *   "oracles": [
 *     { "type": "trace-no-errors", "weight": 0.2 },
 *     { "type": "llm-judge", "weight": 0.5, "config": { "criteria": [...] } },
 *     { "type": "schema-validate", "weight": 0.3, "config": { "schema": {...} } }
 *   ],
 *   "scoringWeights": { "trace-no-errors": 0.2, "llm-judge": 0.5, "schema-validate": 0.3 }
 * }
 *
 * // InputDefinition JSON in Test entity
 * {
 *   "userMessage": "Create a report showing sales by region",
 *   "conversationContext": null,
 *   "executionParams": { "temperatureOverride": 0.3 }
 * }
 *
 * // ExpectedOutcomes JSON in Test entity
 * {
 *   "responsePatterns": ["sales.*region", "chart|graph"],
 *   "expectedEntities": ["Report", "Dashboard"],
 *   "responseSchema": { "type": "object", "properties": {...} },
 *   "judgeValidationCriteria": [
 *     "Response accurately answers the user's question",
 *     "Report includes proper data visualization",
 *     "Response is professional and clear"
 *   ]
 * }
 * ```
 */
/** Said on a completed run whose oracle list is empty, so the failure is not a silent status. */
export function MessageWhenNoOracleJudged(results: unknown[]): string | undefined {
    return results.length === 0 ? 'No oracle judged this run.' : undefined;
}

function isAgentRunFailed(agentRun: MJAIAgentRunEntity): boolean {
    return !agentRun.Success || agentRun.Status === 'Failed' || agentRun.Status === 'Cancelled';
}

function extractStepOutputErrorDiagnostics(
    outputData: string | null | undefined,
): Partial<BenchmarkDiagnosticInfo> | undefined {
    if (!outputData || outputData.trim().length === 0) {
        return undefined;
    }
    const parsed = SafeJSONParse(outputData);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return undefined;
    }
    const errorInfo = (parsed as Record<string, unknown>).errorInfo;
    if (!errorInfo || typeof errorInfo !== 'object' || Array.isArray(errorInfo)) {
        return undefined;
    }
    const candidate = errorInfo as Record<string, unknown>;
    const diag: Partial<BenchmarkDiagnosticInfo> = {};
    if (typeof candidate.httpStatusCode === 'number' && Number.isFinite(candidate.httpStatusCode)) {
        diag.HttpStatusCode = candidate.httpStatusCode;
    }
    if (typeof candidate.errorType === 'string' && candidate.errorType.trim().length > 0) {
        diag.AIErrorType = candidate.errorType.trim();
    }
    return Object.keys(diag).length > 0 ? diag : undefined;
}

function extractAgentRunErrorDiagnostics(
    agentRun: MJAIAgentRunEntity,
    visited: Set<MJAIAgentRunEntity>,
): Partial<BenchmarkDiagnosticInfo> | undefined {
    if (visited.has(agentRun)) {
        return undefined;
    }
    visited.add(agentRun);

    let errorDiag: Partial<BenchmarkDiagnosticInfo> | undefined;
    const steps = (agentRun as Partial<MJAIAgentRunEntityExtended>).Steps ?? [];
    for (const step of steps) {
        const isFailedPromptStep =
            (!step.StepType || step.StepType === 'Prompt') &&
            (step.Success === false ||
                step.Status === 'Failed' ||
                step.Status === 'Cancelled' ||
                (step.PromptRun != null && !step.PromptRun.Success));
        const outputDiag = isFailedPromptStep ? extractStepOutputErrorDiagnostics(step.OutputData) : undefined;
        const subDiag =
            step.SubAgentRun && isAgentRunFailed(step.SubAgentRun)
                ? extractAgentRunErrorDiagnostics(step.SubAgentRun, visited)
                : undefined;
        errorDiag = MergeDiagnostics(errorDiag, outputDiag, subDiag);
        if (errorDiag?.HttpStatusCode !== undefined && errorDiag?.AIErrorType !== undefined) {
            break;
        }
    }
    return errorDiag;
}

function extractAgentRunErrorMessageRecursive(
    agentRun: MJAIAgentRunEntity,
    visited: Set<MJAIAgentRunEntity>,
): string | undefined {
    if (visited.has(agentRun)) {
        return undefined;
    }
    visited.add(agentRun);

    if (agentRun.ErrorMessage && agentRun.ErrorMessage.trim().length > 0) {
        return agentRun.ErrorMessage.trim();
    }
    const steps = (agentRun as Partial<MJAIAgentRunEntityExtended>).Steps ?? [];
    for (const step of steps) {
        const promptErr = step.PromptRun?.ErrorMessage?.trim();
        if (step.PromptRun && !step.PromptRun.Success && promptErr) {
            return promptErr;
        }
        const stepErr = step.ErrorMessage?.trim();
        if ((!step.Success || step.Status === 'Failed' || step.Status === 'Cancelled') && stepErr) {
            return stepErr;
        }
        if (step.SubAgentRun && isAgentRunFailed(step.SubAgentRun)) {
            const subErr = extractAgentRunErrorMessageRecursive(step.SubAgentRun, visited);
            if (subErr) {
                return subErr;
            }
        }
    }
    return undefined;
}

/**
 * Extracts the first execution error message from failed agent runs (checking
 * `agentRun.ErrorMessage`, failed prompt-run steps, failed steps, and failed
 * sub-agent runs) so downstream benchmark diagnostics can classify infrastructure
 * failures when structured provider error codes are absent.
 */
export function ExtractFailedAgentRunErrorMessage(
    agentRuns: ReadonlyArray<MJAIAgentRunEntity>,
): string | undefined {
    const visited = new Set<MJAIAgentRunEntity>();
    for (const agentRun of agentRuns) {
        if (!isAgentRunFailed(agentRun)) {
            continue;
        }
        const msg = extractAgentRunErrorMessageRecursive(agentRun, visited);
        if (msg) {
            return msg;
        }
    }
    return undefined;
}

/**
 * Extracts typed {@link BenchmarkDiagnosticInfo} across completed agent turns,
 * capturing structured error diagnostics (`HttpStatusCode` / `AIErrorType`) on
 * failed runs and their prompt-run/sub-agent steps, plus model substitution when
 * a requested override model differs from the model recorded on a turn's prompt
 * run step.
 */
export function BuildAgentRunDiagnostics(
    agentRuns: ReadonlyArray<MJAIAgentRunEntity>,
    turnExpectedModelIds: ReadonlyArray<string | undefined> = [],
): BenchmarkDiagnosticInfo | undefined {
    let modelDiag: Partial<BenchmarkDiagnosticInfo> | undefined;
    let errorDiag: Partial<BenchmarkDiagnosticInfo> | undefined;
    let isExecutionError = false;
    const visitedForErrors = new Set<MJAIAgentRunEntity>();

    for (let i = 0; i < agentRuns.length; i += 1) {
        const agentRun = agentRuns[i];
        if (isAgentRunFailed(agentRun)) {
            isExecutionError = true;
            errorDiag = MergeDiagnostics(errorDiag, extractAgentRunErrorDiagnostics(agentRun, visitedForErrors));
        }
        const expectedModelId = (turnExpectedModelIds[i] ?? agentRun.OverrideModelID)?.trim();
        if (!modelDiag && expectedModelId) {
            const steps = (agentRun as Partial<MJAIAgentRunEntityExtended>).Steps ?? [];
            for (const step of steps) {
                const promptRun = step.PromptRun;
                if (!promptRun?.ModelID) {
                    continue;
                }
                if (!UUIDsEqual(promptRun.ModelID, expectedModelId)) {
                    modelDiag = BuildModelSubstitutionDiagnostics(
                        { Id: expectedModelId, Name: agentRun.OverrideModel ?? undefined },
                        { Id: promptRun.ModelID, Name: promptRun.Model },
                    );
                    if (modelDiag) {
                        break;
                    }
                }
            }
        }
    }

    return MergeDiagnostics(errorDiag, modelDiag, isExecutionError ? { IsExecutionError: true } : undefined);
}

@RegisterClass(BaseTestDriver, 'AgentEvalDriver')
export class AgentEvalDriver extends BaseTestDriver {
    /**
     * Entity name for AI Agent Runs - used for proper FK linkage in TestRun
     */
    private static readonly AI_AGENT_RUNS_ENTITY_NAME = 'MJ: AI Agent Runs';

    /**
     * Cached Entity ID for AI Agent Runs
     */
    private _aiAgentRunsEntityId: string | null = null;

    /**
     * Returns true as this driver supports cancellation via AbortSignal.
     * When timeout occurs, the AbortController signals the agent to stop execution.
     */
    public override supportsCancellation(): boolean {
        return true;
    }

    /**
     * Get the Entity ID for "MJ: AI Agent Runs" for proper FK linkage.
     * Caches the result after first lookup.
     * @private
     */
    private getAIAgentRunsEntityId(provider?: IMetadataProvider): string | null {
        if (this._aiAgentRunsEntityId === null) {
            const md = provider ?? this.Provider;
            const entityInfo = md.EntityByName(AgentEvalDriver.AI_AGENT_RUNS_ENTITY_NAME);
            this._aiAgentRunsEntityId = entityInfo?.ID || null;
            if (!this._aiAgentRunsEntityId) {
                this.logError(`Could not find Entity ID for ${AgentEvalDriver.AI_AGENT_RUNS_ENTITY_NAME}`);
            }
        }
        return this._aiAgentRunsEntityId;
    }

    /**
     * Execute agent evaluation test.
     *
     * Steps:
     * 1. Parse configuration and input
     * 2. Load and execute agent via AgentRunner (single or multi-turn)
     * 3. Create bidirectional link (TestRun ↔ AgentRun(s))
     * 4. Run oracles to evaluate results
     * 5. Calculate score and determine status
     * 6. Return structured results
     *
     * @param context - Execution context
     * @returns Execution result
     */
    public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        this.logToTestRun(context, 'info', 'Starting agent evaluation');

        try {
            // Parse configuration
            const config = this.parseConfig<AgentEvalConfig>(context.test);
            const input = this.parseInputDefinition<AgentEvalInput>(context.test);
            const expected = this.parseExpectedOutcomes<AgentEvalExpectedOutcomes>(context.test);

            // Load agent
            const agent = await this.loadAgent(config.agentId, context.contextUser, context.provider);

            // Normalize input to multi-turn format
            const turns = this.normalizeTurns(input);
            const isMultiTurn = turns.length > 1;

            this.logToTestRun(context, 'info', `Executing agent: ${agent.Name} (${turns.length} turn${turns.length > 1 ? 's' : ''})`);

            // Execute agent (single or multi-turn) with timeout/cancellation support
            const { agentRuns, turnResults, timedOut, timeoutMessage } = await this.executeAgent(
                agent,
                input,
                context.contextUser,
                context.test,
                config.maxExecutionTime,
                context.testRun,
                context
            );

            // Handle timeout case
            if (timedOut) {
                this.logToTestRun(context, 'error', timeoutMessage || 'Test execution timed out');

                const diagnostics = MergeDiagnostics(
                    BuildAgentRunDiagnostics(agentRuns, turns.map((t) => context.options.modelOverrideId ?? t.executionParams?.modelOverride)),
                    { IsExecutionError: true },
                );
                // Build timeout result with partial data if available
                const result: DriverExecutionResult = {
                    targetType: 'AI Agent',
                    targetLogEntityId: this.getAIAgentRunsEntityId(context.provider) || undefined,
                    targetLogId: agentRuns.length > 0 ? agentRuns[agentRuns.length - 1].ID : '',
                    status: 'Timeout',
                    score: 0,
                    oracleResults: [],
                    passedChecks: 0,
                    failedChecks: 0,
                    totalChecks: 0,
                    inputData: input,
                    expectedOutput: expected,
                    actualOutput: agentRuns.length > 0 ? this.extractAgentOutput(agentRuns[agentRuns.length - 1]) : undefined,
                    errorMessage: timeoutMessage,
                    ...(diagnostics ? { diagnostics } : {}),
                    totalCost: turnResults.reduce((sum, tr) => sum + (tr.cost || 0), 0),
                    durationMs: turnResults.reduce((sum, tr) => sum + (tr.durationMs || 0), 0),
                    totalTurns: isMultiTurn ? turns.length : undefined,
                    turnResults: isMultiTurn ? turnResults : undefined,
                    allAgentRunIds: agentRuns.length > 0 ? agentRuns.map(ar => ar.ID) : undefined
                };

                // Note: Linking already happened via onAgentRunCreated callback for completed turns
                return result;
            }

            // Note: Bidirectional linking already happened via onAgentRunCreated callback

            // Get final agent run and output (persist capped final payload for re-judging/debugging, G-I)
            const finalAgentRun = agentRuns[agentRuns.length - 1];
            const finalOutputPayload = turnResults[turnResults.length - 1]?.outputPayload;
            const actualOutput = this.extractAgentOutput(finalAgentRun, finalOutputPayload);

            // Run oracles
            this.logToTestRun(context, 'info', 'Running oracles for evaluation');
            const oracleResults = await this.runOraclesForMultiTurn(
                config,
                turns,
                turnResults,
                expected,
                context
            );

            // A completed run with no oracle results stays Failed. A resolved rubric
            // adds an oracle before this point; an empty list means nothing judged the run.
            const score = this.calculateScore(oracleResults, config.scoringWeights);
            const status = this.determineStatus(oracleResults);
            const failedRunErrorMessage = status !== 'Passed'
                ? ExtractFailedAgentRunErrorMessage(agentRuns)
                : undefined;
            const errorMessage = failedRunErrorMessage ?? MessageWhenNoOracleJudged(oracleResults);

            // Count checks
            const passedChecks = oracleResults.filter(r => r.passed).length;
            const totalChecks = oracleResults.length;

            // Calculate total cost across turns, optional external payload cost, and oracle/judge costs (G-I)
            const turnCost = turnResults.reduce((sum, tr) => sum + (tr.cost || 0), 0);
            const externalCost = this.extractExternalCost(finalOutputPayload);
            const oracleCost = oracleResults.reduce((sum, or) => {
                const c = (or.details as Record<string, unknown> | undefined)?.CostUSD;
                return sum + (typeof c === 'number' && Number.isFinite(c) && c > 0 ? c : 0);
            }, 0);
            const totalCost = turnCost + externalCost + oracleCost;
            const durationMs = turnResults.reduce((sum, tr) => sum + (tr.durationMs || 0), 0);
            const resolvedModels = await this.collectResolvedModelsFromAgentRuns(
                agentRuns.map(ar => ar.ID),
                context.contextUser,
                context.provider ?? this.Provider ?? undefined,
                context
            );

            const diagnostics = BuildAgentRunDiagnostics(
                agentRuns,
                turns.map((t) => context.options.modelOverrideId ?? t.executionParams?.modelOverride),
            );
            // Build result
            const persistedAgentRunId = finalAgentRun.IsSaved === false ? '' : (finalAgentRun.ID ?? '');
            const result: DriverExecutionResult = {
                targetType: 'AI Agent',
                targetLogEntityId: persistedAgentRunId ? (this.getAIAgentRunsEntityId(context.provider) || undefined) : undefined,
                targetLogId: persistedAgentRunId,
                status,
                score,
                oracleResults,
                passedChecks,
                failedChecks: totalChecks - passedChecks,
                totalChecks,
                inputData: input,
                expectedOutput: expected,
                actualOutput,
                errorMessage,
                ...(diagnostics ? { diagnostics } : {}),
                totalCost,
                durationMs,
                // Multi-turn specific fields
                totalTurns: isMultiTurn ? turns.length : undefined,
                turnResults: isMultiTurn ? turnResults : undefined,
                allAgentRunIds: isMultiTurn ? agentRuns.map(ar => ar.ID) : undefined,
                ...(resolvedModels.length > 0 ? { resolvedModels } : {})
            };

            this.logToTestRun(context, 'info', `Agent evaluation completed: ${status} (Score: ${score})`);
            return result;

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            this.logToTestRun(context, 'error', `Agent evaluation failed: ${errorMessage}`);
            throw error;
        }
    }

    /**
     * Validate agent evaluation test configuration.
     *
     * Checks:
     * - Base validation (InputDefinition, ExpectedOutcomes, Configuration)
     * - Agent ID is valid
     * - At least one oracle is configured
     * - Oracle types are registered
     * - Scoring weights are valid
     *
     * @param test - Test entity to validate
     * @returns Validation result
     */
    public override async Validate(test: MJTestEntity): Promise<ValidationResult> {
        // Run base validation
        const baseResult = await super.Validate(test);
        if (!baseResult.valid) {
            return baseResult;
        }

        const errors = [...baseResult.errors];
        const warnings = [...baseResult.warnings];

        try {
            // Parse and validate configuration
            const config = this.parseConfig<AgentEvalConfig>(test);

            // Validate agent ID
            if (!config.agentId) {
                errors.push({
                    category: 'configuration',
                    message: 'agentId is required in Configuration',
                    field: 'Configuration.agentId',
                    suggestion: 'Specify the ID of the agent to test'
                });
            }
            // Note: We cannot validate agent existence without contextUser
            // That validation will happen at execution time

            // Validate oracles configuration exists
            if (!config.oracles || config.oracles.length === 0) {
                errors.push({
                    category: 'configuration',
                    message: 'At least one oracle is required',
                    field: 'Configuration.oracles',
                    suggestion: 'Add oracle configurations (e.g., trace-no-errors, llm-judge)'
                });
            }
            // Note: Oracle type validation requires registry from execution context
            // That validation will happen at execution time

            // Validate scoring weights
            if (config.scoringWeights) {
                const totalWeight = Object.values(config.scoringWeights).reduce(
                    (sum, w) => sum + w,
                    0
                );
                if (Math.abs(totalWeight - 1.0) > 0.01) {
                    warnings.push({
                        category: 'best-practice',
                        message: 'Scoring weights should sum to 1.0',
                        recommendation: `Current sum: ${totalWeight.toFixed(2)}`
                    });
                }
            }

            // Validate input definition
            const input = this.parseInputDefinition<AgentEvalInput>(test);

            // Validate either userMessage OR turns is provided
            if (!input.userMessage && (!input.turns || input.turns.length === 0)) {
                errors.push({
                    category: 'input',
                    message: 'Either userMessage or turns array is required in InputDefinition',
                    field: 'InputDefinition',
                    suggestion: 'Provide userMessage for single-turn or turns array for multi-turn tests'
                });
            }

            // Validate turns array if provided
            if (input.turns) {
                if (input.turns.length === 0) {
                    errors.push({
                        category: 'input',
                        message: 'turns array cannot be empty',
                        field: 'InputDefinition.turns',
                        suggestion: 'Provide at least one turn in the turns array'
                    });
                }

                // Validate each turn
                input.turns.forEach((turn, index) => {
                    if (!turn.userMessage || turn.userMessage.trim() === '') {
                        errors.push({
                            category: 'input',
                            message: `Turn ${index + 1}: userMessage is required`,
                            field: `InputDefinition.turns[${index}].userMessage`,
                            suggestion: 'Each turn must have a non-empty userMessage'
                        });
                    }
                });

                // Warning if inputPayload provided on non-first turns
                input.turns.forEach((turn, index) => {
                    if (index > 0 && turn.inputPayload) {
                        warnings.push({
                            category: 'best-practice',
                            message: `Turn ${index + 1}: inputPayload will be overridden by previous turn output`,
                            recommendation: 'Only the first turn should have inputPayload defined; subsequent turns automatically receive output from previous turn'
                        });
                    }
                });
            }

        } catch (error) {
            errors.push({
                category: 'configuration',
                message: `Configuration validation failed: ${(error as Error).message}`,
                field: 'Configuration',
                suggestion: 'Fix configuration JSON structure'
            });
        }

        return {
            valid: errors.length === 0,
            errors,
            warnings
        };
    }

    /**
     * Load agent entity.
     * @private
     */
    private async loadAgent(agentId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<MJAIAgentEntity> {
        const md = provider ?? this.Provider;
        const agent = await md.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', contextUser);
        await agent.Load(agentId);
        return agent;
    }

    /**
     * Execute agent (single or multi-turn) and return results.
     * Uses AbortController for proper cancellation support when timeout occurs.
     * @private
     */
    private async executeAgent(
        agent: MJAIAgentEntity,
        input: AgentEvalInput,
        contextUser: UserInfo,
        test: MJTestEntity,
        maxExecutionTime: number | undefined,
        testRun: MJTestRunEntity,
        context: DriverExecutionContext
    ): Promise<{ agentRuns: MJAIAgentRunEntity[], turnResults: TurnResult[], timedOut: boolean, timeoutMessage?: string }> {
        // Normalize to multi-turn format
        const turns = this.normalizeTurns(input);

        const agentRuns: MJAIAgentRunEntity[] = [];
        const turnResults: TurnResult[] = [];

        // Get effective timeout using priority: runtime configOverride > config JSON > entity field > default
        const config = this.parseConfig<AgentEvalConfig>(test);
        const effectiveTimeout = this.getEffectiveTimeout(test, config, context.options.configOverride);

        // Create AbortController for cancellation
        const abortController = new AbortController();
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        let timedOut = false;
        let timeoutMessage: string | undefined;

        // Set up timeout to abort execution
        if (effectiveTimeout > 0) {
            timeoutId = setTimeout(() => {
                timedOut = true;
                timeoutMessage = `Test execution timed out after ${effectiveTimeout}ms`;
                this.logToTestRun(context, 'warn', timeoutMessage);
                abortController.abort();
            }, effectiveTimeout);
        }

        let conversationId: string | undefined = input.conversationContext?.conversationId;
        let previousOutputPayload: Record<string, unknown> | undefined;

        try {
            // Execute each turn sequentially
            for (let i = 0; i < turns.length; i++) {
                // Check if aborted before starting turn
                if (abortController.signal.aborted) {
                    this.logToTestRun(context, 'info', `Skipping turn ${i + 1} due to timeout/cancellation`);
                    break;
                }

                const turn = turns[i];
                const turnNumber = i + 1;

                // Determine input payload for this turn
                const inputPayload = i === 0
                    ? turn.inputPayload  // First turn: use provided payload
                    : previousOutputPayload;  // Subsequent turns: use previous output

                this.logToTestRun(context, 'info', `Executing turn ${turnNumber} of ${turns.length}`);

                // Execute single turn with cancellation token and resolved variables
                const turnResult = await this.executeSingleTurn({
                    agent,
                    turn,
                    turnNumber,
                    totalTurns: turns.length,
                    conversationId,
                    inputPayload,
                    priorMessages: input.conversationContext?.priorMessages,
                    contextUser,
                    test,
                    testRun,
                    cancellationToken: abortController.signal,
                    resolvedVariables: context.resolvedVariables,
                    provider: context.provider ?? this.Provider,
                    configurationId: context.options.aiConfigurationId,
                    modelOverrideId: context.options.modelOverrideId
                });

                agentRuns.push(turnResult.agentRun);
                turnResults.push(turnResult);

                this.logToTestRun(context, 'info', `Turn ${turnNumber} completed: ${turnResult.agentRun.Status}`);

                // Update context for next turn
                conversationId = turnResult.agentRun.ConversationID ?? undefined;
                previousOutputPayload = this.extractOutputPayload(turnResult.agentRun);
            }
        } finally {
            // Clean up timeout
            if (timeoutId) {
                clearTimeout(timeoutId);
            }
        }

        return { agentRuns, turnResults, timedOut, timeoutMessage };
    }

    /**
     * Execute a single turn in a multi-turn test.
     * Passes cancellation token to agent for proper timeout handling.
     * @private
     */
    private async executeSingleTurn(params: {
        agent: MJAIAgentEntity;
        turn: AgentEvalTurn;
        turnNumber: number;
        totalTurns: number;
        conversationId?: string;
        inputPayload?: Record<string, unknown>;
        priorMessages?: Array<{ role: 'user' | 'assistant'; content: string }>;
        contextUser: UserInfo;
        test: MJTestEntity;
        testRun: MJTestRunEntity;
        cancellationToken?: AbortSignal;
        resolvedVariables?: { values: Record<string, unknown>; sources: Record<string, string> };
        provider?: IMetadataProvider;
        configurationId?: string;
        modelOverrideId?: string;
    }): Promise<TurnResult> {
        const runner = new AgentRunner(params.provider);

        // Build conversation messages (only for first turn with priorMessages)
        const conversationMessages: ChatMessage[] = [];

        // Add prior messages only if this is the first turn and they're provided
        if (params.turnNumber === 1 && params.priorMessages) {
            for (const msg of params.priorMessages) {
                conversationMessages.push({
                    role: msg.role,
                    content: msg.content
                } as ChatMessage);
            }
        }

        // Add current user message
        conversationMessages.push({
            role: 'user',
            content: params.turn.userMessage
        } as ChatMessage);

        // Build conversation name with format:
        // - Individual test (no suite): "[Test] TestName" or "[Test][tag1, tag2] TestName"
        // - Suite test: "[1] TestName" or "[1][tag1, tag2] TestName"
        const conversationName = this.buildConversationName(
            params.test.Name,
            params.testRun.Sequence,
            params.testRun.Tags,
            params.turnNumber,
            params.totalTurns
        );

        // Get Entity ID for AI Agent Runs for proper FK linkage
        const aiAgentRunsEntityId = this.getAIAgentRunsEntityId(params.provider);

        // Build override from turn execution params, benchmark single-model override, and resolved variables
        const override = this.buildExecutionOverride(params.turn.executionParams, params.resolvedVariables, params.modelOverrideId);

        // Build execution parameters with cancellation token and onAgentRunCreated callback
        const runParams = {
            agent: params.agent as any,
            conversationMessages,
            contextUser: params.contextUser,
            provider: params.provider,
            payload: params.inputPayload,  // Pass payload from previous turn
            override,
            ...(params.configurationId ? { configurationId: params.configurationId } : {}),
            cancellationToken: params.cancellationToken,  // Pass cancellation token to agent
            // Callback to immediately link TestRun <-> AgentRun when AgentRun is created
            onAgentRunCreated: async (agentRunId: string) => {
                // For the first turn (or single-turn tests), link TestRun.TargetLogID to this AgentRun
                // Subsequent turns still get TestRunID set on their AgentRun (via testRunId param below)
                // but the TestRun only points to the first/primary AgentRun
                if (params.turnNumber === 1) {
                    params.testRun.TargetLogID = agentRunId;
                    if (aiAgentRunsEntityId) {
                        params.testRun.TargetLogEntityID = aiAgentRunsEntityId;
                    }
                    const saved = await params.testRun.Save();
                    if (saved) {
                        this.log(`✓ Linked TestRun ${params.testRun.ID} -> AgentRun ${agentRunId}`, true);
                    } else {
                        this.logError(`Failed to link TestRun to AgentRun: ${params.testRun.LatestResult?.Message}`);
                    }
                }
                // Note: AgentRun.TestRunID is set by BaseAgent via the testRunId param passed to RunAgentInConversation
            }
        };

        const startTime = Date.now();

        // Execute agent - cancellation is handled via AbortSignal, not Promise.race
        // Note: BaseAgent already sets AgentRun.TestRunID from the testRunId param and invokes onAgentRunCreated callback
        const runResult = await runner.RunAgentInConversation(runParams, {
            conversationId: params.conversationId,  // Continue same conversation for multi-turn
            userMessage: params.turn.userMessage,
            createArtifacts: true,
            conversationName: conversationName,
            testRunId: params.testRun.ID
        });

        const endTime = Date.now();

        const agentRun = runResult.agentResult.agentRun;

        return {
            turnNumber: params.turnNumber,
            agentRun,
            inputPayload: params.inputPayload,
            outputPayload: this.extractOutputPayload(agentRun),
            durationMs: endTime - startTime,
            cost: agentRun.TotalCost || 0
        };
    }

    /**
     * Normalize input to multi-turn format for consistent processing.
     * @private
     */
    private normalizeTurns(input: AgentEvalInput): AgentEvalTurn[] {
        // If turns array provided, use it
        if (input.turns && input.turns.length > 0) {
            return input.turns;
        }

        // Backward compatibility: convert single message to single turn
        if (input.userMessage) {
            return [{
                userMessage: input.userMessage,
                inputPayload: input.inputPayload
            }];
        }

        throw new Error('Either userMessage or turns must be provided in InputDefinition');
    }

    /**
     * The agent run's output, used both as the payload chained into the next
     * turn and as `outputPayload`, the actualOutput every oracle judges.
     * Delegates to {@link ExtractOutputPayload}: the parsed FinalPayload, else
     * `{ message }` for conversational agents whose output is in Message, else `{}`.
     */
    private extractOutputPayload(agentRun: MJAIAgentRunEntity): Record<string, unknown> {
        return ExtractOutputPayload(agentRun);
    }


    /**
     * Extract agent output from agent run, including a capped copy of the final payload
     * so stored Test Runs can be debugged and re-judged (G-I).
     * @private
     */
    private extractAgentOutput(
        agentRun: MJAIAgentRunEntity,
        outputPayload?: Record<string, unknown>
    ): Record<string, unknown> {
        const output: Record<string, unknown> = {
            status: agentRun.Status,
            success: agentRun.Success,
            errorMessage: agentRun.ErrorMessage,
            conversationId: agentRun.ConversationID
        };
        if (outputPayload && Object.keys(outputPayload).length > 0) {
            output.payload = this.capPersistedPayload(outputPayload);
        }
        return output;
    }

    /** Caps a persisted payload at 32 KB serialized so TestRun.ActualOutputData stays bounded. */
    private capPersistedPayload(payload: Record<string, unknown>): Record<string, unknown> {
        const MAX_CHARS = 32_000;
        try {
            const serialized = JSON.stringify(payload);
            if (serialized.length <= MAX_CHARS) {
                return payload;
            }
            return {
                _truncated: true,
                _originalLength: serialized.length,
                _preview: serialized.slice(0, MAX_CHARS - 200),
            };
        } catch {
            return { _truncated: true, _error: 'Payload could not be serialized' };
        }
    }

    /** Reads an optional external cost reported by a remote agent (e.g. Skip) on its final payload. */
    private extractExternalCost(payload?: Record<string, unknown>): number {
        if (!payload) return 0;
        const candidate = payload.externalCostUSD ?? payload.costUSD ?? payload.totalCost;
        return typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0 ? candidate : 0;
    }

    /**
     * Build execution override object from turn params and resolved variables.
     *
     * Priority (highest to lowest):
     * 1. Turn-level execution params (modelOverride, temperatureOverride, etc.)
     * 2. Resolved variables (AIConfiguration, Temperature, etc.)
     *
     * @private
     */
    private buildExecutionOverride(
        turnExecutionParams?: {
            modelOverride?: string;
            temperatureOverride?: number;
            maxTokensOverride?: number;
        },
        resolvedVariables?: { values: Record<string, unknown>; sources: Record<string, string> },
        benchmarkModelOverrideId?: string
    ): Record<string, unknown> | undefined {
        const override: Record<string, unknown> = {};

        // Apply resolved variables (lower priority)
        if (resolvedVariables?.values) {
            // AIConfiguration variable maps to aiConfigurationId
            if (resolvedVariables.values['AIConfiguration']) {
                override.aiConfigurationId = resolvedVariables.values['AIConfiguration'];
            }

            // Temperature variable maps to temperature override
            if (resolvedVariables.values['Temperature'] !== undefined) {
                override.temperature = resolvedVariables.values['Temperature'];
            }

            // MaxTokens variable maps to maxTokens override
            if (resolvedVariables.values['MaxTokens'] !== undefined) {
                override.maxTokens = resolvedVariables.values['MaxTokens'];
            }
        }

        // Apply turn execution params (higher priority - overwrites variables)
        if (turnExecutionParams) {
            if (turnExecutionParams.modelOverride) {
                override.modelId = turnExecutionParams.modelOverride;
            }
            if (turnExecutionParams.temperatureOverride !== undefined) {
                override.temperature = turnExecutionParams.temperatureOverride;
            }
            if (turnExecutionParams.maxTokensOverride !== undefined) {
                override.maxTokens = turnExecutionParams.maxTokensOverride;
            }
        }

        // Apply benchmark-level single-model override (--model) with highest precedence (matching PromptEvalDriver)
        if (benchmarkModelOverrideId) {
            override.modelId = benchmarkModelOverrideId;
        }

        // Return undefined if no overrides
        return Object.keys(override).length > 0 ? override : undefined;
    }

    /**
     * Run oracles for multi-turn evaluation.
     * @private
     */
    private readonly versionPins = new PublishedVersionPin();
    // Bounded for the same reason as PublishedVersionPin: this driver is cached for the process lifetime.
    private readonly versionLabels = new MJLruCache<string, string>({ maxSize: 5000, ttlMs: 6 * 60 * 60 * 1000 });

    /** Pins the suite's rubric version before any test runs. */
    public override async SetupSuite(context: SuiteFixtureContext, contextUser: UserInfo): Promise<void> {
        await super.SetupSuite(context, contextUser);
        const execution = {
            contextUser,
            fixtures: context,
            test: { ID: '' },
            testRun: { ID: context.SuiteRunID, TestSuiteRunID: context.SuiteRunID },
            options: {},
            oracleRegistry: new Map(),
        } as unknown as DriverExecutionContext;
        const loaded = await this.LoadSuites(execution);
        const choice = ResolveRubric({ suites: loaded.suites, suiteId: loaded.suiteId });
        if (!choice.RubricId || context.PinnedRubricVersions?.[choice.RubricId]) return;
        const found = await this.LookupLatestPublished(execution, choice.RubricId);
        if (!found) return;
        context.PinnedRubricVersions = { ...context.PinnedRubricVersions, [choice.RubricId]: found };
    }

    protected async WithResolvedRubric(config: AgentEvalConfig, context: DriverExecutionContext): Promise<AgentEvalConfig> {
        const named = config.oracles?.find(oracle => oracle.type === 'rubric')?.config as { rubricId?: string; rubricVersionId?: string; evaluator?: Record<string, unknown> | string } | undefined;
        const loaded = await this.LoadSuites(context);
        const agentRubricRaw = context.options.agentEvaluationRubricId
            ? { rubricId: context.options.agentEvaluationRubricId }
            : await this.LoadAgentEvaluationRubric(context, config.agentId);
        const choice = ResolveRubric({
            run: context.options.rubricId ? { rubricId: context.options.rubricId, versionId: context.options.rubricVersionId } : undefined,
            oracle: named,
            testRubricId: context.test.RubricID,
            suites: loaded.suites,
            suiteId: loaded.suiteId,
            agentRubricId: agentRubricRaw?.rubricId,
            agentEvaluatorConfig: agentRubricRaw?.evaluatorConfig,
        });
        const hadRubric = (config.oracles ?? []).some(oracle => oracle.type === 'rubric');
        const suiteRunId = (context.testRun as { TestSuiteRunID?: string }).TestSuiteRunID || context.testRun.ID;
        const labelKey = choice.RubricId ? `${suiteRunId}:${choice.RubricId}` : '';
        let versionId: string | undefined;
        let versionLabel: string | undefined;
        if (choice.RubricId && choice.ExplicitVersion && choice.VersionId) {
            versionId = choice.VersionId;
            versionLabel = await this.LookupVersionLabel(context, choice.VersionId);
        } else if (choice.RubricId) {
            const pinned = context.fixtures?.PinnedRubricVersions?.[choice.RubricId];
            if (pinned) {
                versionId = pinned.id;
                versionLabel = pinned.label;
            } else {
                versionId = await this.versionPins.Remember(suiteRunId, choice.RubricId, undefined, async () => {
                    const found = await this.LookupLatestPublished(context, choice.RubricId!);
                    if (found) this.versionLabels.Set(labelKey, found.label);
                    return found?.id;
                });
                versionLabel = this.versionLabels.Get(labelKey);
                if (versionId && context.fixtures) {
                    context.fixtures.PinnedRubricVersions = {
                        ...context.fixtures.PinnedRubricVersions,
                        [choice.RubricId]: { id: versionId, label: versionLabel ?? '' },
                    };
                }
            }
        }
        const oracles = EnsureImplicitRubricOracle(config.oracles, choice, versionId, versionLabel);
        return { ...config, oracles, scoringWeights: WeightsForImplicitRubric(config.scoringWeights, oracles.length > (config.oracles?.length ?? 0) && !hadRubric) };
    }

    /**
     * Suites for this run, loaded once. The suite id comes from the test run's
     * Test Suite Run. MJ: Tests has no suite id. ResolveRubric walks ParentID
     * on these rows in memory. A test subclass can supply this without a database.
     */
    protected async LoadSuites(context: DriverExecutionContext): Promise<{ suiteId?: string; suites: RubricSuiteRow[] }> {
        const suiteRunId = context.testRun.TestSuiteRunID;
        if (!suiteRunId) return { suites: [] };
        const suiteRun = await this.ReadOne(context, 'MJ: Test Suite Runs', `ID='${suiteRunId.replace(/'/g, "''")}'`);
        const suiteId = suiteRun?.SuiteID == null || suiteRun.SuiteID === '' ? undefined : String(suiteRun.SuiteID);
        if (!suiteId) return { suites: [] };
        const rows = await this.ReadMany(context, 'MJ: Test Suites', '', 5000);
        return {
            suiteId,
            suites: rows.map(row => ({
                Id: String(row.ID ?? ''),
                ParentId: row.ParentID == null ? null : String(row.ParentID),
                RubricId: row.RubricID == null ? null : String(row.RubricID),
            })).filter(row => row.Id.length > 0),
        };
    }

    /** The agent's Active default Evaluation rubric, when this test is an agent eval. */
    protected async LoadAgentEvaluationRubric(context: DriverExecutionContext, agentId: string): Promise<AgentRubricResolution | undefined> {
        const rows = await this.ReadMany(context, 'MJ: AI Agent Rubrics', `AgentID='${agentId}' AND Purpose='Evaluation' AND Status='Active'`);
        const chosen = rows.find(row => row.IsDefault === true || row.IsDefault === 1) ?? rows[0];
        if (!chosen || chosen.RubricID == null) return undefined;
        const rawConfig = chosen.EvaluatorConfig;
        const evaluatorConfig = (typeof rawConfig === 'string' || (typeof rawConfig === 'object' && rawConfig !== null))
            ? (rawConfig as Record<string, unknown> | string)
            : undefined;
        return {
            rubricId: String(chosen.RubricID),
            evaluatorConfig,
        };
    }

    /** Latest Published version of the chosen rubric. The suite pin stores the first answer. */
    protected async LookupLatestPublished(context: DriverExecutionContext, rubricId: string): Promise<{ id: string; label: string } | undefined> {
        const rows = await this.ReadMany(context, 'MJ: Rubric Versions', `RubricID='${rubricId}' AND Status='Published'`);
        const best = [...rows].sort((a, b) => Number(b.MajorVersion ?? 0) - Number(a.MajorVersion ?? 0) || Number(b.MinorVersion ?? 0) - Number(a.MinorVersion ?? 0) || Number(b.PatchVersion ?? 0) - Number(a.PatchVersion ?? 0))[0];
        if (!best) return undefined;
        return { id: String(best.ID), label: `${best.MajorVersion ?? 0}.${best.MinorVersion ?? 0}.${best.PatchVersion ?? 0}` };
    }

    /** Major.Minor.Patch for an explicitly named version. This does not change the suite pin. */
    protected async LookupVersionLabel(context: DriverExecutionContext, versionId: string): Promise<string | undefined> {
        const row = await this.ReadOne(context, 'MJ: Rubric Versions', `ID='${versionId}'`);
        if (!row) return undefined;
        return `${row.MajorVersion ?? 0}.${row.MinorVersion ?? 0}.${row.PatchVersion ?? 0}`;
    }

    protected async ReadOne(context: DriverExecutionContext, entityName: string, filter: string): Promise<Record<string, unknown> | undefined> {
        const rows = await this.ReadMany(context, entityName, filter);
        return rows[0];
    }

    protected async ReadMany(context: DriverExecutionContext, entityName: string, filter: string, maxRows = 100): Promise<Record<string, unknown>[]> {
        const provider = context.provider ?? this.Provider;
        if (!provider) throw new Error(`Could not read ${entityName}.`);
        const view = RunView.FromMetadataProvider(provider);
        const found = await view.RunView({ EntityName: entityName, ExtraFilter: filter, ResultType: 'simple', MaxRows: maxRows }, context.contextUser);
        if (!found.Success) throw new Error(found.ErrorMessage || `Could not read ${entityName}.`);
        return (found.Results ?? []) as Record<string, unknown>[];
    }

    private async runOraclesForMultiTurn(
        config: AgentEvalConfig,
        turns: AgentEvalTurn[],
        turnResults: TurnResult[],
        expected: AgentEvalExpectedOutcomes,
        context: DriverExecutionContext
    ): Promise<OracleResult[]> {
        config = await this.WithResolvedRubric(config, context);
        const strategy = config.evaluationStrategy || 'final-turn-only';

        switch (strategy) {
            case 'final-turn-only':
                return this.runOraclesForFinalTurn(config, turns, turnResults, expected, context);

            case 'each-turn':
                return this.runOraclesForEachTurn(config, turns, turnResults, expected, context);

            case 'all-turns-aggregate':
                return this.runOraclesForAllTurns(config, turns, turnResults, expected, context);

            default:
                throw new Error(`Unknown evaluation strategy: ${strategy}`);
        }
    }

    /**
     * Run oracles only on the final turn.
     * @private
     */
    private async runOraclesForFinalTurn(
        config: AgentEvalConfig,
        turns: AgentEvalTurn[],
        turnResults: TurnResult[],
        expected: AgentEvalExpectedOutcomes,
        context: DriverExecutionContext
    ): Promise<OracleResult[]> {
        const finalTurnResult = turnResults[turnResults.length - 1];
        const finalTurn = turns[turns.length - 1];

        return this.runOraclesForSingleTurn(
            config,
            finalTurn,
            finalTurnResult,
            finalTurn.expectedOutcomes || expected,
            context
        );
    }

    /**
     * Run oracles after each turn and aggregate results.
     * @private
     */
    private async runOraclesForEachTurn(
        config: AgentEvalConfig,
        turns: AgentEvalTurn[],
        turnResults: TurnResult[],
        expected: AgentEvalExpectedOutcomes,
        context: DriverExecutionContext
    ): Promise<OracleResult[]> {
        const allResults: OracleResult[] = [];

        for (let i = 0; i < turnResults.length; i++) {
            const turn = turns[i];
            const turnResult = turnResults[i];

            const turnOracles = await this.runOraclesForSingleTurn(
                config,
                turn,
                turnResult,
                turn.expectedOutcomes || expected,
                context,
                `Turn ${i + 1}: `
            );

            allResults.push(...turnOracles);
        }

        return allResults;
    }

    /**
     * Run oracles with all turns data for holistic evaluation.
     * @private
     */
    private async runOraclesForAllTurns(
        config: AgentEvalConfig,
        turns: AgentEvalTurn[],
        turnResults: TurnResult[],
        expected: AgentEvalExpectedOutcomes,
        context: DriverExecutionContext
    ): Promise<OracleResult[]> {
        const oracleResults: OracleResult[] = [];
        const judgeEvidence = await this.buildJudgeEvidence(config, turnResults[turnResults.length - 1], context);

        for (const oracleConfig of config.oracles) {
            const oracle = context.oracleRegistry.get(oracleConfig.type);
            if (!oracle) {
                this.logError(`Oracle not found: ${oracleConfig.type}`);
                // Never pass silently when a configured oracle is missing (G-J).
                oracleResults.push({
                    oracleType: oracleConfig.type,
                    passed: false,
                    score: 0,
                    message: `Oracle not registered: ${oracleConfig.type}`,
                    evaluationFailed: true,
                });
                continue;
            }

            try {
                // Pass all turns data to oracle
                const oracleInput: OracleInput = {
                    test: context.test,
                    expectedOutput: expected,
                    actualOutput: {
                        turns: turnResults.map(tr => ({
                            turnNumber: tr.turnNumber,
                            inputPayload: tr.inputPayload,
                            outputPayload: tr.outputPayload,
                            agentRunId: tr.agentRun.ID
                        })),
                        finalOutput: turnResults[turnResults.length - 1].outputPayload
                    },
                    targetEntity: turnResults[turnResults.length - 1].agentRun,
                    contextUser: context.contextUser,
                    testRunId: context.testRun.ID,
                    provider: context.provider ?? this.Provider ?? undefined,
                    judgeConfigurationId: context.options.judgeConfigurationId,
                    judgeEvidence,
                };

                const result = await oracle.evaluate(oracleInput, oracleConfig.config || {});
                oracleResults.push(result);

                this.log(
                    `Oracle ${oracleConfig.type}: ${result.passed ? 'PASSED' : 'FAILED'} (Score: ${result.score})`,
                    context.options.verbose
                );

            } catch (error) {
                this.logError(`Oracle ${oracleConfig.type} failed`, error as Error);
                oracleResults.push({
                    oracleType: oracleConfig.type,
                    passed: false,
                    score: 0,
                    message: `Oracle execution failed: ${(error as Error).message}`,
                    evaluationFailed: true,
                });
            }
        }

        return oracleResults;
    }

    /**
     * Run oracles for a single turn.
     * @private
     */
    private async runOraclesForSingleTurn(
        config: AgentEvalConfig,
        turn: AgentEvalTurn,
        turnResult: TurnResult,
        expected: AgentEvalExpectedOutcomes,
        context: DriverExecutionContext,
        messagePrefix: string = ''
    ): Promise<OracleResult[]> {
        const oracleResults: OracleResult[] = [];
        const judgeEvidence = await this.buildJudgeEvidence(config, turnResult, context);

        for (const oracleConfig of config.oracles) {
            const oracle = context.oracleRegistry.get(oracleConfig.type);
            if (!oracle) {
                this.logError(`Oracle not found: ${oracleConfig.type}`);
                // Never pass silently when a configured oracle is missing (G-J).
                oracleResults.push({
                    oracleType: oracleConfig.type,
                    passed: false,
                    score: 0,
                    message: `Oracle not registered: ${oracleConfig.type}`,
                    evaluationFailed: true,
                });
                continue;
            }

            try {
                const oracleInput: OracleInput = {
                    test: context.test,
                    expectedOutput: expected,
                    actualOutput: turnResult.outputPayload,
                    targetEntity: turnResult.agentRun,
                    contextUser: context.contextUser,
                    testRunId: context.testRun.ID,
                    provider: context.provider ?? this.Provider ?? undefined,
                    judgeConfigurationId: context.options.judgeConfigurationId,
                    judgeEvidence,
                };

                const result = await oracle.evaluate(oracleInput, oracleConfig.config || {});

                // Add message prefix if provided (for per-turn evaluation)
                if (messagePrefix) {
                    result.message = messagePrefix + result.message;
                }

                oracleResults.push(result);

                this.log(
                    `${messagePrefix}Oracle ${oracleConfig.type}: ${result.passed ? 'PASSED' : 'FAILED'} (Score: ${result.score})`,
                    context.options.verbose
                );

            } catch (error) {
                this.logError(`${messagePrefix}Oracle ${oracleConfig.type} failed`, error as Error);
                oracleResults.push({
                    oracleType: oracleConfig.type,
                    passed: false,
                    score: 0,
                    message: `${messagePrefix}Oracle execution failed: ${(error as Error).message}`,
                    evaluationFailed: true,
                });
            }
        }

        return oracleResults;
    }

    /**
     * Builds the evidence judge oracles see for one turn: the agent's final message, final payload
     * and output artifacts (registry component manifests resolved to full specs). Returns undefined
     * when no judge oracle is configured, when evidence is disabled, or when it would add nothing to
     * the bare output — so agents whose payload is the whole answer are judged exactly as before.
     * Never throws; a failure is logged and judging proceeds on the bare output.
     * @private
     */
    /**
     * Collects unique executed model names for the given agent runs by recursively walking
     * `MJ: AI Agent Run Steps` (`StepType IN ('Prompt', 'Tool', 'Sub-Agent')`) across child
     * sub-agent runs (with a visited-ID cycle guard) and resolving `MJ: AI Prompt Runs.Model`.
     * Compaction steps are excluded from config-match verification because cross-turn compaction
     * may invoke its prompt without the candidate `configurationId`.
     * Best-effort so unit-test mocks without RunView stay safe.
     */
    private async collectResolvedModelsFromAgentRuns(
        agentRunIds: readonly string[],
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        context?: DriverExecutionContext
    ): Promise<string[]> {
        const initialIds = agentRunIds.map(id => id?.trim()).filter((id): id is string => Boolean(id));
        if (initialIds.length === 0) return [];
        const viewProvider = provider ?? this.Provider;
        if (!viewProvider || typeof (viewProvider as { RunView?: unknown }).RunView !== 'function') {
            return [];
        }
        const warn = (message: string): void => {
            if (context) {
                this.logToTestRun(context, 'warn', message);
            } else {
                console.warn(`[AgentEvalDriver WARNING] ${message}`);
            }
        };
        try {
            const rv = RunView.FromMetadataProvider(viewProvider);
            const visitedAgentRunIds = new UUIDSet();
            const promptRunIds = new UUIDSet();
            let frontier: string[] = [];
            for (const id of initialIds) {
                if (!visitedAgentRunIds.Has(id)) {
                    visitedAgentRunIds.Add(id);
                    frontier.push(id);
                }
            }

            while (frontier.length > 0) {
                const inList = frontier.map(id => `'${EscapeSQLString(id)}'`).join(',');
                const stepsRes = await rv.RunView<{ StepType: string | null; TargetLogID: string | null }>({
                    EntityName: 'MJ: AI Agent Run Steps',
                    Fields: ['StepType', 'TargetLogID'],
                    ExtraFilter: `AgentRunID IN (${inList}) AND StepType IN ('Prompt', 'Tool', 'Sub-Agent')`,
                    ResultType: 'simple',
                }, contextUser);
                if (!stepsRes.Success) {
                    warn(
                        `Model verification incomplete: failed to query MJ: AI Agent Run Steps (${stepsRes.ErrorMessage || 'unknown error'}).`,
                    );
                    return [];
                }
                if (!stepsRes.Results?.length) break;

                const nextFrontier: string[] = [];
                for (const step of stepsRes.Results) {
                    const targetLogId = step.TargetLogID?.trim();
                    if (!targetLogId) continue;
                    if (step.StepType === 'Sub-Agent') {
                        if (!visitedAgentRunIds.Has(targetLogId)) {
                            visitedAgentRunIds.Add(targetLogId);
                            nextFrontier.push(targetLogId);
                        }
                    } else {
                        promptRunIds.Add(targetLogId);
                    }
                }
                frontier = nextFrontier;
            }

            const promptIdList = [...promptRunIds];
            if (promptIdList.length === 0) return [];

            const prInList = promptIdList.map(id => `'${EscapeSQLString(id)}'`).join(',');
            const prRes = await rv.RunView<{ Model: string | null }>({
                EntityName: 'MJ: AI Prompt Runs',
                Fields: ['Model'],
                ExtraFilter: `ID IN (${prInList})`,
                ResultType: 'simple',
            }, contextUser);
            if (!prRes.Success) {
                warn(
                    `Model verification incomplete: failed to query MJ: AI Prompt Runs (${prRes.ErrorMessage || 'unknown error'}).`,
                );
                return [];
            }
            if (!prRes.Results?.length) return [];

            return [...new Set(
                prRes.Results.map(r => r.Model?.trim()).filter((m): m is string => Boolean(m))
            )];
        } catch (error) {
            warn(
                `Model verification incomplete: unexpected error collecting resolved models (${error instanceof Error ? error.message : String(error)}).`,
            );
            return [];
        }
    }

    private async buildJudgeEvidence(
        config: AgentEvalConfig,
        turnResult: TurnResult | undefined,
        context: DriverExecutionContext
    ): Promise<JudgeOutputEvidence | undefined> {
        const settings = config.judgeEvidence ?? {};
        if (!turnResult || settings.enabled === false || !config.oracles.some(oracle => JUDGE_ORACLE_TYPES.has(oracle.type))) {
            return undefined;
        }
        try {
            const agentRun = turnResult.agentRun;
            const provider = context.provider ?? this.Provider;
            const artifacts = settings.includeArtifacts === false || !provider
                ? []
                : await LoadJudgeArtifacts(
                    agentRun.ConversationDetailID,
                    provider,
                    context.contextUser,
                    settings.resolveRegistryComponents === false ? undefined : new ComponentRegistryFetcher(provider)
                );
            const evidence = BuildJudgeOutputEvidence(
                { FinalPayload: agentRun.FinalPayload, Message: agentRun.Message, Artifacts: artifacts },
                { MaxCharsPerItem: settings.maxCharsPerItem, MaxTotalChars: settings.maxTotalChars }
            );
            if (evidence) {
                this.logToTestRun(context, 'info', `Judge evidence: ${evidence.Items.map(item => item.Label).join('; ')}${evidence.Truncated ? ' (truncated)' : ''}`);
            }
            return evidence;
        } catch (error) {
            this.logError('Could not build judge evidence; judging the bare output', error as Error);
            return undefined;
        }
    }

    /**
     * Calculate total cost from agent run.
     * @private
     */
    private calculateTotalCost(agentRun: MJAIAgentRunEntity): number {
        return agentRun.TotalCost || 0;
    }

    /**
     * Calculate duration in milliseconds from agent run.
     * @private
     */
    private calculateDurationMs(agentRun: MJAIAgentRunEntity): number {
        if (!agentRun.StartedAt || !agentRun.CompletedAt) {
            return 0;
        }
        const start = new Date(agentRun.StartedAt).getTime();
        const end = new Date(agentRun.CompletedAt).getTime();
        return end - start;
    }

    /**
     * Build conversation name with standardized format.
     *
     * Format:
     * - Individual test (no suite): "[Test] TestName" or "[Test][tag1, tag2] TestName"
     * - Suite test: "[1] TestName" or "[1][tag1, tag2] TestName"
     * - Multi-turn adds " - Turn N" suffix
     *
     * @param testName - Name of the test
     * @param sequence - Sequence number within suite (null for standalone tests)
     * @param tagsJson - JSON string array of tags (null if no tags)
     * @param turnNumber - Current turn number (1-indexed)
     * @param totalTurns - Total number of turns
     * @returns Formatted conversation name
     * @private
     */
    private buildConversationName(
        testName: string,
        sequence: number | null,
        tagsJson: string | null,
        turnNumber: number,
        totalTurns: number
    ): string {
        // Build prefix: [Test] for standalone, [sequence] for suite
        const sequencePrefix = sequence != null ? `[${sequence}]` : '[Test]';

        // Build tags suffix if tags exist
        let tagsPrefix = '';
        if (tagsJson) {
            try {
                const tags = JSON.parse(tagsJson) as string[];
                if (tags && tags.length > 0) {
                    tagsPrefix = `[${tags.join(', ')}]`;
                }
            } catch {
                // Invalid JSON, skip tags
            }
        }

        // Build base name
        const baseName = `${sequencePrefix}${tagsPrefix} ${testName}`;

        // Add turn suffix for multi-turn tests
        if (totalTurns > 1) {
            return `${baseName} - Turn ${turnNumber}`;
        }

        return baseName;
    }
}
