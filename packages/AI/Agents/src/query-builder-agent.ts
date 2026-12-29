import { BaseAgent } from './base-agent';
import { PayloadManager } from './PayloadManager';
import { SafeResolveEffectiveAgentProperties } from './helpers/AgentHelperResolver';
import {
    DEFAULT_QUERY_EXECUTION_ACTION_NAMES,
    ResolveTurnStartPayload,
    ValidateQueryBuilderPayloadGrounding,
    type QueryGroundingDialect,
    type QueryGroundingValidationResult,
} from './query-builder-grounding';
import { ExecuteAgentParams, BaseAgentNextStep, MJAIAgentRunEntityExtended, MJAIAgentRunStepEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJAIAgentEntity } from '@memberjunction/core-entities';
import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import { RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { BaseEntity, DatabasePlatform, ResolvePlatformKey, ResolveSQLFormatterLanguage } from '@memberjunction/core';
import { format as formatSQL, supportedDialects } from 'sql-formatter';
import type { SqlLanguage } from 'sql-formatter';

/**
 * Fallback retry ceiling when `agent.FinalPayloadValidationMaxRetries` is unset — matches
 * `BaseAgent`'s `FinalPayloadValidationMaxRetries || 3` default so grounding validation shares
 * the exact same retry budget as schema validation before terminating the run as Failed.
 */
const DEFAULT_MAX_GROUNDING_RETRIES = 3;

/**
 * Query Builder Agent - Orchestrator (and Strategist driver) for building data queries.
 *
 * Extends BaseAgent to enforce result integrity and post-process payloads on completion:
 *  - Verifies that any non-empty result rows introduced or updated in a turn are grounded
 *    in a succeeded, non-synthetic database query execution in the current turn (blocking
 *    fabricated rows, `FROM (VALUES ...)` placeholder queries, and failed query SQL).
 *  - Rolls back ungrounded payload mutations cleanly on retry/failure so fabricated rows
 *    are never persisted into `FinalPayloadObject` or carried into retry turns.
 *  - Formats SQL in `metadata.sql` using sql-formatter for consistent,
 *    readable output regardless of how the LLM emitted it. The formatter's
 *    language is derived from the tenant's own data provider, so a PostgreSQL
 *    tenant is not re-formatted as T-SQL.
 */
@RegisterClass(BaseAgent, 'QueryBuilderAgent')
export class QueryBuilderAgent extends BaseAgent {
    private groundingRetryRunId: string | null = null;
    private groundingRetryCount = 0;

    /**
     * After the base validation passes, verify query-result grounding and format SQL in the payload
     * so it is always backed by real query output and stored with consistent formatting.
     */
    protected override async validateSuccessNextStep<P>(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended
    ): Promise<BaseAgentNextStep<P>> {
        // Run base validation first (min-execution checks, payload schema, etc.)
        const baseResult = await super.validateSuccessNextStep(params, nextStep, currentPayload, agentRun, currentStep);
        if (baseResult.step !== 'Success') {
            return baseResult;
        }

        // Verify execution grounding, normalize format keys, and format SQL
        return this.postProcessQueryBuilderStep(params, baseResult, currentPayload, agentRun, currentStep);
    }

    /**
     * Query Builder is a conversational agent that finishes turns with `step: 'Chat'`
     * (`AwaitingFeedback`) rather than `step: 'Success'`. Apply the same grounding guard,
     * format normalization, and SQL formatting on Chat steps so every emitted artifact version
     * is verified and clean.
     */
    protected override async validateChatNextStep<P>(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended,
        chatHandlingOption?: MJAIAgentEntity['ChatHandlingOption']
    ): Promise<BaseAgentNextStep<P>> {
        const baseResult = await super.validateChatNextStep(
            params,
            nextStep,
            currentPayload,
            agentRun,
            currentStep,
            chatHandlingOption
        );
        if (baseResult.step !== 'Chat') {
            return baseResult;
        }
        return this.postProcessQueryBuilderStep(params, baseResult, currentPayload, agentRun, currentStep);
    }

    /**
     * Returns the action names treated as database query-execution actions for execution-grounding
     * checks (matched case-insensitively after trimming). Subclasses that expose custom query
     * actions can override this method to extend the recognized set.
     */
    protected GetQueryExecutionActionNames(): ReadonlySet<string> {
        return DEFAULT_QUERY_EXECUTION_ACTION_NAMES;
    }

    private postProcessQueryBuilderStep<P>(
        params: ExecuteAgentParams,
        baseResult: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended
    ): BaseAgentNextStep<P> {
        const effectivePayload = this.normalizePayloadFormat<P>(
            this.resolveEffectivePayload<P>(params, currentPayload, baseResult),
            baseResult
        );

        const groundingResult = ValidateQueryBuilderPayloadGrounding(
            effectivePayload,
            currentPayload,
            baseResult,
            agentRun,
            currentStep?.ID,
            this.resolveSqlDialect(params),
            params.payload,
            this.GetQueryExecutionActionNames()
        );
        if (!groundingResult.Valid) {
            return this.buildGroundingFailureStep<P>(params, agentRun, currentStep, groundingResult);
        }

        // Reset consecutive grounding retry count once a grounded turn passes so later turns start fresh.
        this.groundingRetryCount = 0;

        const formatted = this.formatPayloadSql<P>(effectivePayload, params) ?? effectivePayload;
        if (formatted !== currentPayload) {
            return {
                ...baseResult,
                newPayload: formatted
            };
        }

        return baseResult;
    }

    private buildGroundingFailureStep<P>(
        params: ExecuteAgentParams,
        agentRun: MJAIAgentRunEntityExtended | null | undefined,
        currentStep: MJAIAgentRunStepEntityExtended | null | undefined,
        validation: QueryGroundingValidationResult
    ): BaseAgentNextStep<P> {
        const runId = agentRun?.ID ?? null;
        if (runId === null) {
            if (this.groundingRetryRunId !== null) {
                this.groundingRetryRunId = null;
                this.groundingRetryCount = 0;
            }
        } else if (!this.groundingRetryRunId || !UUIDsEqual(this.groundingRetryRunId, runId)) {
            this.groundingRetryRunId = runId;
            this.groundingRetryCount = 0;
        }

        this.groundingRetryCount++;
        const effectiveProps = params.agent ? SafeResolveEffectiveAgentProperties(params.agent) : undefined;
        const maxRetries =
            effectiveProps?.FinalPayloadValidationMaxRetries ??
            params.agent?.FinalPayloadValidationMaxRetries ??
            DEFAULT_MAX_GROUNDING_RETRIES;
        const summary = validation.Reasons.join(' ');
        const isExhausted = this.groundingRetryCount >= maxRetries;

        // Roll back any ungrounded mutation already applied to finalPayload (e.g., on Chat steps)
        // and discard held completion changes so fabricated rows never survive into retries or FinalPayload.
        const rollbackPayload = (ResolveTurnStartPayload(agentRun, params.payload, currentStep?.ID) ?? {}) as P;
        this._heldCompletionChanges = [];

        if (currentStep) {
            currentStep.FinalPayloadValidationResult = isExhausted ? 'Fail' : 'Retry';
            currentStep.FinalPayloadValidationMessages = summary;
        }

        if (isExhausted) {
            return {
                step: 'Failed',
                terminate: true,
                errorMessage: summary,
                message: `${summary} Maximum query grounding retries (${maxRetries}) exceeded.`,
                newPayload: rollbackPayload,
                discardHeldCompletionChange: true,
            };
        }

        return {
            step: 'Retry',
            terminate: false,
            errorMessage: summary,
            retryInstructions: `${validation.RetryInstructions ?? summary}\n\nRetry attempt ${this.groundingRetryCount} of ${maxRetries}.`,
            newPayload: rollbackPayload,
            discardHeldCompletionChange: true,
        };
    }

    private resolveSqlDialect(params?: ExecuteAgentParams): QueryGroundingDialect {
        if (params?.provider) {
            return ClientClauseScreen.DialectFor(params.provider);
        }
        try {
            return ClientClauseScreen.DialectFor(BaseEntity.Provider);
        } catch {
            return ClientClauseScreen.DialectFor(undefined);
        }
    }

    private resolveEffectivePayload<P>(
        params: ExecuteAgentParams,
        currentPayload: P,
        nextStep: BaseAgentNextStep<P>
    ): P {
        if (nextStep.payloadChangeRequest && !this._turnPayloadChangeApplied) {
            const pm = new PayloadManager();
            const base = nextStep.artifactDirective?.behavior === 'create-new' ? ({} as P) : currentPayload;
            const effectiveProps = params.agent ? SafeResolveEffectiveAgentProperties(params.agent) : undefined;
            const allowedPaths =
                effectiveProps?.PayloadSelfWritePaths ??
                (params.agent?.PayloadSelfWritePaths
                    ? (SafeJSONParse<string[]>(params.agent.PayloadSelfWritePaths) ?? undefined)
                    : undefined);
            const result = pm.ApplyAgentChangeRequest<P>(base, nextStep.payloadChangeRequest, {
                ...(allowedPaths ? { allowedPaths } : {}),
            });
            return result.result || currentPayload;
        }
        if (nextStep.newPayload) {
            return nextStep.newPayload;
        }
        return currentPayload;
    }

    /**
     * Ensures a single-table DataArtifactSpec (`columns`/`rows`) does not retain stale `tables`
     * (and vice versa) when a turn transitions between single-table and multi-table formats.
     */
    protected normalizePayloadFormat<P>(payload: P, nextStep: BaseAgentNextStep<P>): P {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return payload;
        }
        const p = payload as Record<string, unknown>;
        const changeReq = nextStep.payloadChangeRequest;
        if (!changeReq) {
            return payload;
        }

        const touchedKeys = new Set<string>([
            ...Object.keys((changeReq.newElements as Record<string, unknown>) || {}),
            ...Object.keys((changeReq.updateElements as Record<string, unknown>) || {}),
            ...Object.keys((changeReq.replaceElements as Record<string, unknown>) || {}),
        ]);

        const wroteSingleTable = touchedKeys.has('columns') || touchedKeys.has('rows');
        const wroteMultiTable = touchedKeys.has('tables');

        if (wroteSingleTable && !wroteMultiTable && ('tables' in p || 'computations' in p || 'interpretation' in p)) {
            const cleaned: Record<string, unknown> = { ...p };
            delete cleaned.tables;
            delete cleaned.computations;
            if (!touchedKeys.has('interpretation')) {
                delete cleaned.interpretation;
            }
            return cleaned as P;
        }

        if (wroteMultiTable && !wroteSingleTable && ('columns' in p || 'rows' in p || 'metadata' in p || 'source' in p)) {
            const cleaned: Record<string, unknown> = { ...p };
            delete cleaned.columns;
            delete cleaned.rows;
            if (!touchedKeys.has('source')) {
                delete cleaned.source;
            }
            if (!touchedKeys.has('metadata')) {
                delete cleaned.metadata;
            }
            return cleaned as P;
        }

        return payload;
    }

    /**
     * Formats `metadata.sql` (single-table) and/or `tables[].metadata.sql` (multi-table)
     * with sql-formatter. Returns a new payload with formatted SQL, or null if unchanged.
     */
    private formatPayloadSql<P>(payload: P, params?: ExecuteAgentParams): P | null {
        const p = payload as Record<string, unknown>;
        if (!p || typeof p !== 'object') {
            return null;
        }

        let changed = false;
        const result: Record<string, unknown> = { ...p };

        const metadata = p.metadata as Record<string, unknown> | undefined;
        const rawSql = metadata?.sql;
        if (typeof rawSql === 'string' && rawSql.trim().length > 0) {
            const formatted = this.tryFormatSql(rawSql, params);
            if (formatted && formatted !== rawSql) {
                result.metadata = { ...metadata, sql: formatted };
                changed = true;
            }
        }

        if (Array.isArray(p.tables)) {
            const formattedTables = (p.tables as Array<Record<string, unknown>>).map((table) => {
                const tMeta = table?.metadata as Record<string, unknown> | undefined;
                const tSql = tMeta?.sql;
                if (typeof tSql === 'string' && tSql.trim().length > 0) {
                    const formatted = this.tryFormatSql(tSql, params);
                    if (formatted && formatted !== tSql) {
                        changed = true;
                        return {
                            ...table,
                            metadata: { ...tMeta, sql: formatted }
                        };
                    }
                }
                return table;
            });
            if (changed) {
                result.tables = formattedTables;
            }
        }

        return changed ? (result as P) : null;
    }

    private tryFormatSql(rawSql: string, params?: ExecuteAgentParams): string | null {
        try {
            return formatSQL(rawSql, {
                language: this.resolveFormatterLanguage(params),
                tabWidth: 4,
                keywordCase: 'upper',
                linesBetweenQueries: 2
            });
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            console.warn(`QueryBuilderAgent: sql-formatter failed, keeping original SQL. Error: ${message}`);
            return null;
        }
    }

    /**
     * The sql-formatter language matching the platform this tenant's SQL will
     * actually run on.
     *
     * Previously hardcoded to `'tsql'`, which re-formatted a PostgreSQL tenant's
     * SQL against T-SQL rules. The language is declared by the SQLDialect, so it
     * follows `provider.PlatformKey` with no per-dialect map here.
     *
     * Falls back to generic `'sql'` if a dialect ever names a language this
     * sql-formatter build does not ship — formatting is cosmetic, so degrading
     * beats throwing.
     *
     * The provider read is guarded: `BaseEntity.Provider` THROWS when there is no
     * global object store, and formatting used to work without one. A cosmetic
     * step must never be the reason a payload loses its SQL.
     */
    private resolveFormatterLanguage(params?: ExecuteAgentParams): SqlLanguage {
        let platform: DatabasePlatform;
        if (params?.provider) {
            platform = ResolvePlatformKey(params.provider);
        } else {
            try {
                platform = ResolvePlatformKey(BaseEntity.Provider);
            } catch {
                platform = ResolvePlatformKey(undefined);
            }
        }
        const language = ResolveSQLFormatterLanguage(platform);
        return (supportedDialects as readonly string[]).includes(language)
            ? (language as SqlLanguage)
            : 'sql';
    }
}
