/**
 * @fileoverview Turns a `MJ: Record Processes` definition into a concrete RecordSetProcessor run:
 * builds the source from its Scope, the processor from its Work (+ output-mapping write-back), and
 * executes. Shared by the on-demand (RunNow) operation, the scheduled-job driver, and on-change.
 * @module @memberjunction/record-set-processor
 */

import { IMetadataProvider, LogError, Metadata, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual, type FieldRuleSet } from '@memberjunction/global';
import { MJRecordProcessEntity } from '@memberjunction/core-entities';
import {
    ArraySource,
    FilterSource,
    IRecordProcessor,
    IRecordSetSource,
    IProcessRunTracker,
    ListSource,
    ProcessRunResult,
    ProgressInfo,
    RecordProcessorBuildContext,
    RecordProcessorRegistry,
    RecordScopeResolution,
    TriggeredByValue,
    ViewSource,
} from '@memberjunction/record-set-processor-base';
// The Remote Operation base + its scope-override type are now CodeGen-emitted into @memberjunction/core-entities.
import { type RecordProcessScopeOverride } from '@memberjunction/core-entities';
import { GenericProcessRunTracker } from './trackers/GenericProcessRunTracker';
import { RecordSetProcessor } from './RecordSetProcessor';
import { ActionRecordProcessor } from './processors/ActionRecordProcessor';
import { AgentRecordProcessor } from './processors/AgentRecordProcessor';
import { FieldRulesProcessor } from './processors/FieldRulesProcessor';
import { WriteBackProcessor } from './processors/WriteBackProcessor';
import { OutputMappingConfig, RunProvenance } from './writeBack';

/** Open runtime scope override dispatched through `RecordProcessorRegistry.ResolveScope`. */
export interface RecordProcessCustomScopeOverride {
    Kind: string;
    [key: string]: unknown;
}

/** Runtime override that drains records from a Work Queue subscription instead of the stored scope. */
export interface RecordProcessQueueScopeOverride extends RecordProcessCustomScopeOverride {
    Kind: 'queue';
    /** Subscription name to claim from (either `SubscriptionName` or `SubscriptionID` is required). */
    SubscriptionName?: string;
    /** Subscription ID to claim from. */
    SubscriptionID?: string;
    /** Optional long-poll wait seconds per claim call (default 0). */
    MaxWaitSeconds?: number;
    /** Optional hung-record no-progress threshold in ms (off when omitted). */
    NoProgressTimeoutMs?: number;
}

/** Runtime scope override accepted by {@link RecordProcessExecutor}: built-in scopes plus any registered custom scope. */
export type RecordProcessExecutionScope =
    | RecordProcessScopeOverride
    | RecordProcessQueueScopeOverride
    | RecordProcessCustomScopeOverride;

/** Rate-limit settings parsed from `MJ: Record Processes.Configuration.runtime.rateLimit`. */
export interface RecordProcessRateLimitConfig {
    /** Maximum batches/requests per minute forwarded to `RecordSetProcessor.RateLimit.RequestsPerMinute`. */
    requestsPerMinute: number;
}

/**
 * Explicit aggregation scope for a Record Process daily spend ceiling.
 *
 * - `primary-scope`: sums top-level `MJ: AI Agent Runs` (`ParentRunID IS NULL`) matching
 *   `PrimaryScopeEntityID` + `PrimaryScopeRecordID` (resolved from `entityId` or `entityName`).
 * - `agent`: sums top-level `MJ: AI Agent Runs` (`ParentRunID IS NULL`) for a specific `AgentID`
 *   (uses `agentId` when specified, otherwise `rp.AgentID`). Note that an agent-scoped ceiling
 *   aggregates across every tenant that runs that agent.
 */
export type RecordProcessSpendCeilingScope =
    | {
          kind: 'primary-scope';
          entityName?: string;
          entityId?: string;
          recordId: string;
      }
    | {
          kind: 'agent';
          agentId?: string;
      };

/**
 * Aggregate expression used by the daily spend-ceiling gate on `MJ: AI Agent Runs`.
 * Falls back from `NULL` or `0` `TotalCostRollup` to `TotalCost` so standalone
 * `AgentRunner` runs (outside `TaskGraph`) are counted consistently with
 * `LimitsOperations` and `TaskGraphGovernanceCoordinator`.
 */
export const SPEND_CEILING_AGGREGATE_EXPRESSION = 'SUM(COALESCE(NULLIF(TotalCostRollup, 0), TotalCost, 0))';

/**
 * Daily spend-ceiling configuration parsed from `MJ: Record Processes.Configuration.runtime.spendCeiling`.
 *
 * **Agent-run accounting:** This ceiling aggregates
 * `SUM(COALESCE(NULLIF(TotalCostRollup, 0), TotalCost, 0))` across top-level
 * `MJ: AI Agent Runs` (`ParentRunID IS NULL`) in the current UTC day. Falling back from
 * `NULL` or `0` `TotalCostRollup` to `TotalCost` matches `LimitsOperations` and
 * `TaskGraphGovernanceCoordinator` so standalone `AgentRunner` runs (which leave `TotalCostRollup`
 * `NULL` outside `TaskGraph`) are counted instead of summing to `$0.00`. Filtering on
 * `ParentRunID IS NULL` avoids double-counting both `TaskGraph` trees (where the root's
 * `TotalCostRollup` already includes descendants) and standalone sub-agent trees (where the
 * parent's `TotalCost` already rolls up `Sub-Agent` step costs via
 * `AgentTreeBudgetTracker.CalculateRunTokenStats`). It only tracks work types
 * that produce `MJ: AI Agent Runs` (such as `WorkType = 'Agent'` or an `Action` that invokes
 * tracked agent runs); work types that do not create agent runs will observe `$0.00` spend.
 *
 * **Primary-scope attribution (`WorkType = 'Agent'`):** A `primary-scope` ceiling on an `Agent`
 * process requires a matching `Configuration.runtime.scope` so created agent runs carry the same
 * `PrimaryScopeEntityID` and `PrimaryScopeRecordID` (mismatched or missing `runtime.scope` is
 * rejected fail-closed at parse time). Per-record `InputMapping` overrides of
 * `PrimaryScopeEntityName` or `PrimaryScopeRecordID` cannot be statically detected at parse time.
 *
 * **Batch-boundary enforcement:** The ceiling is checked before batch 1 (`OnBeforeBatch`) and
 * after each batch (`OnAfterBatch`). Because checks run between batches rather than mid-batch, a
 * single in-flight batch can overshoot `maxUsdPerDay` by up to `BatchSize × per-run cost`. Size
 * `BatchSize` accordingly when tight spend caps matter.
 */
export interface RecordProcessSpendCeilingConfig {
    /** Maximum allowed USD spend within the rolling window (must be a finite number > 0). */
    maxUsdPerDay: number;
    /** Time window for aggregation. Currently only `'utc-day'` is supported. */
    window: 'utc-day';
    /** Explicit scope over which top-level agent runs are summed (no implicit fallback). */
    scope: RecordProcessSpendCeilingScope;
}

/**
 * Optional process-level default primary scope parsed from `MJ: Record Processes.Configuration.runtime.scope`.
 * For `WorkType = 'Agent'`, stamps `PrimaryScopeEntityName` and `PrimaryScopeRecordID` onto the agent's
 * input `data` (via `TrustReservedRunData: true`) unless overridden by `InputMapping`.
 */
export interface RecordProcessScopeConfig {
    entityName?: string;
    entityId?: string;
    recordId: string;
}

/**
 * Typed runtime execution controls nested under the reserved top-level `runtime` key of
 * `MJ: Record Processes.Configuration` (i.e. `{ runtime: { rateLimit, spendCeiling, scope } }`).
 * Nesting under `runtime` keeps sibling work-type-specific keys (e.g. `ML Model`, `Clone`,
 * `FieldRules`) completely untouched and collision-free.
 */
export interface RecordProcessRuntimeConfig {
    rateLimit?: RecordProcessRateLimitConfig;
    spendCeiling?: RecordProcessSpendCeilingConfig;
    scope?: RecordProcessScopeConfig;
}

/** Resolved, validated runtime execution controls derived from {@link RecordProcessRuntimeConfig}. */
interface ResolvedRuntimeConfig {
    RateLimit?: { RequestsPerMinute: number };
    SpendCeiling?: {
        MaxUsdPerDay: number;
        Window: 'utc-day';
        Scope:
            | { Kind: 'primary-scope'; EntityID: string; RecordID: string }
            | { Kind: 'agent'; AgentID: string };
    };
    DefaultAgentData?: Record<string, unknown>;
}

/** Options for executing a Record Process. */
export interface RunRecordProcessOptions {
    /** The acting user. */
    ContextUser: UserInfo;
    /** The owning provider (defaults to the active provider). */
    Provider?: IMetadataProvider;
    /** What triggered the run (default `OnDemand`). */
    TriggeredBy?: TriggeredByValue;
    /** Process a single record (the on-change / on-demand single-record case) instead of the scope. */
    SingleRecordID?: string;
    /**
     * Runtime scope override (selected rows / a view / a list / a filter / a queue subscription), used
     * instead of the stored Scope.
     */
    Scope?: RecordProcessExecutionScope;
    /**
     * Compute-only: produce each record's result and the write-back preview WITHOUT writing (see
     * {@link RecordProcessExecutor.BuildProcessor} for what each work type does). Powers the preview step of the
     * bulk-update UX.
     */
    DryRun?: boolean;
    /** Optional paused ProcessRunID to attach to rather than creating a new run header (RSP-2). */
    ResumeProcessRunID?: string;
    /** Dry runs preview at most this many records when no scope or single record is given and the processor declares a default sample size. */
    DryRunSampleSize?: number;
    /** Explicit hard cap on records claimed/processed in this run (e.g. bounded queue drain per scheduled tick). */
    MaxRecords?: number;
    /** FK to the owning `ScheduledJobRun` when launched by the scheduler (links the Process Run back). */
    ScheduledJobRunID?: string;
    /** Optional timestamp of the previous run, used for 'UpdatedAt' watermark strategy. */
    LastRunAt?: Date | null;
    /** Progress callback. */
    OnProgress?: (progress: ProgressInfo) => void;
    /** The tracker to record this run with. Defaults to the work type's registered tracker, else `GenericProcessRunTracker`. */
    Tracker?: IProcessRunTracker;
    /** Overwrite values a person entered, and retire their Human values (default false). */
    OverwriteHumanValues?: boolean;
    /**
     * Whether the run skips records its watermark says are unchanged (default: the Record Process's `SkipUnchanged`).
     * A version backfill passes false; it still refreshes the watermarks of the records it processes.
     */
    SkipUnchanged?: boolean;
    /** Stops the run from the calling code; see {@link RecordSetProcessOptions.Signal}. */
    Signal?: AbortSignal;
}

/** Builds and runs a RecordSetProcessor pass from a Record Process definition. */
export class RecordProcessExecutor {
    /** Loads the Record Process by ID and runs it. */
    public async RunByID(recordProcessID: string, options: RunRecordProcessOptions): Promise<ProcessRunResult> {
        const provider = options.Provider ?? Metadata.Provider;
        const rp = await provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', options.ContextUser);
        const loaded = await rp.Load(recordProcessID);
        if (!loaded) {
            throw new Error(`Record Process '${recordProcessID}' not found`);
        }
        return this.Run(rp, options);
    }

    /** Runs an already-loaded Record Process. */
    public async Run(rp: MJRecordProcessEntity, options: RunRecordProcessOptions): Promise<ProcessRunResult> {
        if (rp.Status !== undefined && rp.Status !== 'Active') {
            throw new Error(
                `Record Process '${rp.Name || rp.ID}' cannot run because its Status is '${rp.Status}'.`,
            );
        }
        const triggeredBy = options.TriggeredBy ?? 'OnDemand';
        if (triggeredBy === 'OnDemand' && rp.OnDemandEnabled === false) {
            throw new Error(
                `Record Process '${rp.Name || rp.ID}' is not enabled for on-demand execution (OnDemandEnabled is false).`,
            );
        }
        const provider = options.Provider ?? Metadata.Provider;
        const runtimeConfig = this.resolveRuntimeConfig(rp, provider);
        // `??`: false is a deliberate override of the Record Process's setting
        const skipUnchanged = options.SkipUnchanged ?? rp.SkipUnchanged;
        let lastRunAt = options.LastRunAt;
        if (!lastRunAt && skipUnchanged && rp.WatermarkStrategy === 'UpdatedAt') {
            try {
                const rv = RunView.FromMetadataProvider(provider);
                const lastRunRes = await rv.RunView<{ ID: string; StartTime?: Date }>({
                    EntityName: 'MJ: Process Runs',
                    Fields: ['ID', 'StartTime'],
                    ExtraFilter: `RecordProcessID = '${EscapeSQLString(rp.ID)}' AND Status = 'Completed'`,
                    OrderBy: 'StartTime DESC, __mj_CreatedAt DESC, ID DESC',
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                }, options.ContextUser);
                if (lastRunRes.Success && lastRunRes.Results && lastRunRes.Results.length > 0) {
                    lastRunAt = lastRunRes.Results[0].StartTime ?? null;
                }
            } catch (err) {
                LogError(`RecordProcessExecutor: failed to query last run for RecordProcess '${rp.ID}': ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        // Resolved here, not at each call site, so scheduled and on-change runs get the same tracker as manual ones.
        const scopeResolution = this.resolveScope(rp, provider, options.SingleRecordID, options.Scope, options.ContextUser);
        if (options.DryRun && scopeResolution.Source.Describe().SourceType === 'Queue') {
            throw new Error(
                `Record Process '${rp.Name}': DryRun is not supported on Queue scopes because claiming queue deliveries mutates transport state (receive counts / leases).`,
            );
        }
        const baseTracker = options.Tracker ?? this.resolveTracker(rp, options.DryRun, provider);
        const tracker = scopeResolution.WrapTracker
            ? scopeResolution.WrapTracker(baseTracker ?? new GenericProcessRunTracker())
            : baseTracker;
        const processor = this.BuildProcessor(rp, options.DryRun, provider, baseTracker ?? tracker, runtimeConfig.DefaultAgentData);
        // Spend ceiling stays active during DryRun because WorkType='Agent' still incurs live LLM spend.
        const spendGate = runtimeConfig.SpendCeiling
            ? this.buildSpendCeilingGate(runtimeConfig.SpendCeiling, rp, provider, options.ContextUser)
            : undefined;
        return RecordSetProcessor.Instance.Process({
            Source: scopeResolution.Source,
            Processor: processor,
            Tracker: tracker,
            ContextUser: options.ContextUser,
            Provider: provider,
            DryRun: options.DryRun,
            ResumeProcessRunID: options.ResumeProcessRunID,
            MaxRecords: options.MaxRecords ?? this.DryRunMaxRecords(rp, options, processor),
            RecordProcessID: rp.ID,
            ScheduledJobRunID: options.ScheduledJobRunID,
            EntityID: rp.EntityID,
            TriggeredBy: options.TriggeredBy ?? 'OnDemand',
            BatchSize: rp.BatchSize ?? undefined,
            MaxConcurrency: rp.MaxConcurrency ?? undefined,
            RateLimit: runtimeConfig.RateLimit,
            // `counts.Processed` starts at 0 on every `RecordSetProcessor.Process()` call; checking
            // only at `processed === 0` here guards batch 1 before it runs while `OnAfterBatch` gates
            // every subsequent batch without issuing duplicate back-to-back spend queries.
            OnBeforeBatch: spendGate
                ? (processed) => (processed === 0 ? spendGate() : Promise.resolve({ Continue: true }))
                : undefined,
            OnAfterBatch: spendGate ? () => spendGate() : undefined,
            SkipUnchanged: skipUnchanged,
            WatermarkStrategy: rp.WatermarkStrategy ?? 'Checksum',
            LastRunAt: lastRunAt,
            OnProgress: options.OnProgress,
            OverwriteHumanValues: options.OverwriteHumanValues,
            Signal: options.Signal,
            Configuration: { recordProcessName: rp.Name, workType: rp.WorkType, scopeType: rp.ScopeType },
        });
    }

    /**
     * Parses and validates runtime execution controls from the reserved top-level `runtime` key of
     * `rp.Configuration` (`{ runtime: { rateLimit, spendCeiling, scope } }`).
     *
     * Other work types (`FieldRules`, `ML Model`, `Clone`, custom registry processors) own the rest
     * of `Configuration`: when `Configuration` has no `runtime` key (or contains non-runtime JSON
     * managed by another work type), this method returns `{}` untouched. When a `runtime` block IS
     * present — or when malformed JSON appears to contain a `"runtime"` key — validation fails
     * closed so a misconfigured budget or rate limit is never silently ignored.
     */
    private resolveRuntimeConfig(rp: MJRecordProcessEntity, provider: IMetadataProvider): ResolvedRuntimeConfig {
        if (rp.WorkType === 'FieldRules') {
            return {};
        }
        const raw = rp.Configuration?.trim();
        if (!raw) {
            return {};
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch (err) {
            // Only fail closed on invalid JSON if the payload appears to declare a `runtime` block;
            // registry work types that tolerate or parse their own Configuration format stay unaffected.
            if (/"runtime"\s*:/.test(raw)) {
                throw new Error(
                    `Record Process '${rp.Name}': invalid JSON in Configuration.runtime: ${err instanceof Error ? err.message : String(err)}`,
                );
            }
            return {};
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return {};
        }

        const root = parsed as Record<string, unknown>;
        if (root.runtime === undefined) {
            return {};
        }
        if (!root.runtime || typeof root.runtime !== 'object' || Array.isArray(root.runtime)) {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime must be a JSON object`);
        }

        const cfg = root.runtime as Record<string, unknown>;
        const out: ResolvedRuntimeConfig = {};

        if (cfg.rateLimit !== undefined) {
            out.RateLimit = this.parseRateLimitConfig(rp, cfg.rateLimit);
        }
        let parsedScope:
            | { EntityID: string; EntityName: string; RecordID: string; DefaultAgentData: Record<string, unknown> }
            | undefined;
        if (cfg.scope !== undefined) {
            parsedScope = this.parseDefaultScopeConfig(rp, provider, cfg.scope);
            out.DefaultAgentData = parsedScope.DefaultAgentData;
        }
        if (cfg.spendCeiling !== undefined) {
            out.SpendCeiling = this.parseSpendCeilingConfig(rp, provider, cfg.spendCeiling);
            if (rp.WorkType === 'Agent' && out.SpendCeiling.Scope.Kind === 'primary-scope') {
                if (!parsedScope) {
                    throw new Error(
                        `Record Process '${rp.Name}': Configuration.runtime.spendCeiling with scope.kind 'primary-scope' requires a matching Configuration.runtime.scope on WorkType='Agent'`,
                    );
                }
                const sameEntity = UUIDsEqual(parsedScope.EntityID, out.SpendCeiling.Scope.EntityID);
                const sameRecord = UUIDsEqual(parsedScope.RecordID, out.SpendCeiling.Scope.RecordID);
                if (!sameEntity || !sameRecord) {
                    throw new Error(
                        `Record Process '${rp.Name}': Configuration.runtime.spendCeiling (primary-scope) must match Configuration.runtime.scope on WorkType='Agent'`,
                    );
                }
                // Canonicalize to runtime.scope's exact casing so PostgreSQL exact-case text comparisons match stamped runs.
                out.SpendCeiling.Scope.RecordID = parsedScope.RecordID;
            }
        }

        return out;
    }

    private parseRateLimitConfig(
        rp: MJRecordProcessEntity,
        raw: unknown,
    ): { RequestsPerMinute: number } {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime.rateLimit must be an object`);
        }
        const rl = raw as Record<string, unknown>;
        if (rl.tokensPerMinute !== undefined) {
            throw new Error(
                `Record Process '${rp.Name}': Configuration.runtime.rateLimit.tokensPerMinute is not supported because RecordSetProcessor does not report token usage to the rate limiter`,
            );
        }
        if (typeof rl.requestsPerMinute !== 'number' || !Number.isFinite(rl.requestsPerMinute) || rl.requestsPerMinute <= 0) {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime.rateLimit.requestsPerMinute must be a positive number`);
        }
        return { RequestsPerMinute: rl.requestsPerMinute };
    }

    private resolveScopeEntity(
        rp: MJRecordProcessEntity,
        provider: IMetadataProvider,
        fieldPath: string,
        entityId: unknown,
        entityName: unknown,
    ): { ID: string; Name: string } {
        const trimmedId = typeof entityId === 'string' ? entityId.trim() : '';
        if (trimmedId) {
            const entity = provider.EntityByID(trimmedId);
            if (!entity) {
                throw new Error(`Record Process '${rp.Name}': ${fieldPath} entity ID '${trimmedId}' not found in metadata`);
            }
            return { ID: entity.ID, Name: entity.Name };
        }
        const trimmedName = typeof entityName === 'string' ? entityName.trim() : '';
        if (trimmedName) {
            const entity = provider.EntityByName(trimmedName);
            if (!entity) {
                throw new Error(`Record Process '${rp.Name}': ${fieldPath} entity '${trimmedName}' not found in metadata`);
            }
            return { ID: entity.ID, Name: entity.Name };
        }
        throw new Error(`Record Process '${rp.Name}': ${fieldPath} requires entityId or entityName`);
    }

    private parseDefaultScopeConfig(
        rp: MJRecordProcessEntity,
        provider: IMetadataProvider,
        raw: unknown,
    ): { EntityID: string; EntityName: string; RecordID: string; DefaultAgentData: Record<string, unknown> } {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime.scope must be an object`);
        }
        const sc = raw as Record<string, unknown>;
        const entity = this.resolveScopeEntity(rp, provider, 'Configuration.runtime.scope', sc.entityId, sc.entityName);
        const recordId = typeof sc.recordId === 'string' ? sc.recordId.trim() : '';
        if (!recordId) {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime.scope requires a non-empty recordId`);
        }
        return {
            EntityID: entity.ID,
            EntityName: entity.Name,
            RecordID: recordId,
            DefaultAgentData: {
                PrimaryScopeEntityName: entity.Name,
                PrimaryScopeRecordID: recordId,
            },
        };
    }

    private parseSpendCeilingConfig(
        rp: MJRecordProcessEntity,
        provider: IMetadataProvider,
        raw: unknown,
    ): NonNullable<ResolvedRuntimeConfig['SpendCeiling']> {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime.spendCeiling must be an object`);
        }
        const sc = raw as Record<string, unknown>;
        if (typeof sc.maxUsdPerDay !== 'number' || !Number.isFinite(sc.maxUsdPerDay) || sc.maxUsdPerDay <= 0) {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime.spendCeiling.maxUsdPerDay must be a finite number > 0`);
        }
        if (sc.window !== 'utc-day') {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime.spendCeiling.window must be 'utc-day'`);
        }
        if (!sc.scope || typeof sc.scope !== 'object' || Array.isArray(sc.scope)) {
            throw new Error(`Record Process '${rp.Name}': Configuration.runtime.spendCeiling.scope is required and must be an object`);
        }
        const scope = sc.scope as Record<string, unknown>;
        if (scope.kind === 'primary-scope') {
            const entity = this.resolveScopeEntity(rp, provider, 'Configuration.runtime.spendCeiling.scope', scope.entityId, scope.entityName);
            const recordId = typeof scope.recordId === 'string' ? scope.recordId.trim() : '';
            if (!recordId) {
                throw new Error(`Record Process '${rp.Name}': Configuration.runtime.spendCeiling.scope (primary-scope) requires a non-empty recordId`);
            }
            return {
                MaxUsdPerDay: sc.maxUsdPerDay,
                Window: 'utc-day',
                Scope: { Kind: 'primary-scope', EntityID: entity.ID, RecordID: recordId },
            };
        }
        if (scope.kind === 'agent') {
            const explicitAgentId = typeof scope.agentId === 'string' ? scope.agentId.trim() : '';
            const resolvedAgentId = explicitAgentId || rp.AgentID?.trim() || '';
            if (!resolvedAgentId) {
                throw new Error(`Record Process '${rp.Name}': Configuration.runtime.spendCeiling.scope (agent) requires agentId or RecordProcess.AgentID`);
            }
            return {
                MaxUsdPerDay: sc.maxUsdPerDay,
                Window: 'utc-day',
                Scope: { Kind: 'agent', AgentID: resolvedAgentId },
            };
        }
        throw new Error(`Record Process '${rp.Name}': Configuration.runtime.spendCeiling.scope.kind must be 'primary-scope' or 'agent'`);
    }

    /**
     * Builds the fail-closed spend-ceiling gate invoked before and after each batch.
     *
     * Sums `COALESCE(NULLIF(TotalCostRollup, 0), TotalCost, 0)` directly in the database via
     * `RunViewParams.Aggregates` (`ResultType: 'count_only'`) under System user authority (never
     * the caller's RLS scope) so:
     * - standalone `AgentRunner` runs (where `TotalCostRollup` is `NULL` or `0`) are counted via `TotalCost`,
     * - entity `UserViewMaxRows` caps (e.g., 1,000 rows) can never truncate the spend sum at volume, and
     * - runs owned by other users in the same spend scope cannot be hidden and cause the ceiling to fail open.
     * Always catches its own errors and returns `{ Continue: false, Reason }` so neither `OnBeforeBatch`
     * nor `OnAfterBatch` can continue past a failed check.
     */
    private buildSpendCeilingGate(
        ceiling: NonNullable<ResolvedRuntimeConfig['SpendCeiling']>,
        rp: MJRecordProcessEntity,
        provider: IMetadataProvider,
        contextUser: UserInfo,
    ): () => Promise<{ Continue: boolean; Reason?: string }> {
        return async () => {
            try {
                const systemUser =
                    (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
                    (WellKnownUserSource.Instance.IsSystemUser(contextUser) ? contextUser : null);
                if (!systemUser) {
                    const reason = `Spend ceiling check failed for Record Process '${rp.Name}': system user unavailable to query cross-user spend`;
                    LogError(`RecordProcessExecutor: ${reason}`);
                    return { Continue: false, Reason: reason };
                }

                const now = new Date();
                const utcDayStartIso = new Date(
                    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
                ).toISOString();

                const scopeClause =
                    ceiling.Scope.Kind === 'primary-scope'
                        ? `PrimaryScopeEntityID = '${EscapeSQLString(ceiling.Scope.EntityID)}' AND PrimaryScopeRecordID = '${EscapeSQLString(ceiling.Scope.RecordID)}'`
                        : `AgentID = '${EscapeSQLString(ceiling.Scope.AgentID)}'`;

                const rv = RunView.FromMetadataProvider(provider);
                const res = await rv.RunView(
                    {
                        EntityName: 'MJ: AI Agent Runs',
                        ExtraFilter: `ParentRunID IS NULL AND StartedAt >= '${EscapeSQLString(utcDayStartIso)}' AND ${scopeClause}`,
                        Aggregates: [{ expression: SPEND_CEILING_AGGREGATE_EXPRESSION, alias: 'TotalUsd' }],
                        ResultType: 'count_only',
                    },
                    systemUser,
                );

                if (!res.Success) {
                    const reason = `Spend ceiling check failed: ${res.ErrorMessage ?? 'RunView query failed'}`;
                    LogError(`RecordProcessExecutor: ${reason}`);
                    return { Continue: false, Reason: reason };
                }

                const agg = res.AggregateResults?.[0];
                if (!agg) {
                    const reason = `Spend ceiling check failed: database did not return ${SPEND_CEILING_AGGREGATE_EXPRESSION} aggregate result`;
                    LogError(`RecordProcessExecutor: ${reason}`);
                    return { Continue: false, Reason: reason };
                }
                if (agg.error) {
                    const reason = `Spend ceiling check failed: ${agg.error}`;
                    LogError(`RecordProcessExecutor: ${reason}`);
                    return { Continue: false, Reason: reason };
                }

                const totalUsd = agg.value == null ? 0 : Number(agg.value);
                if (!Number.isFinite(totalUsd)) {
                    const reason = `Spend ceiling check failed: non-numeric spend aggregate '${String(agg.value)}'`;
                    LogError(`RecordProcessExecutor: ${reason}`);
                    return { Continue: false, Reason: reason };
                }

                if (totalUsd >= ceiling.MaxUsdPerDay) {
                    return {
                        Continue: false,
                        Reason: `Daily spend ceiling reached ($${totalUsd.toFixed(2)} / $${ceiling.MaxUsdPerDay.toFixed(2)} UTC day)`,
                    };
                }
                return { Continue: true };
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`RecordProcessExecutor: spend ceiling check threw for Record Process '${rp.Name}': ${msg}`);
                return { Continue: false, Reason: `Spend ceiling check failed: ${msg}` };
            }
        };
    }

    /** The tracker a work type's processor is paired with, if it registered one. */
    private resolveTracker(rp: MJRecordProcessEntity, dryRun?: boolean, provider?: IMetadataProvider): IProcessRunTracker | undefined {
        return RecordProcessorRegistry.Instance.ResolveTracker({
            WorkType: rp.WorkType,
            Configuration: rp.Configuration,
            InputMapping: rp.InputMapping,
            OutputMapping: rp.OutputMapping,
            EntityID: rp.EntityID,
            RecordProcessID: rp.ID,
            RecordProcessName: rp.Name,
            DryRun: dryRun,
            Provider: provider,
            RecordProcess: rp,
        });
    }

    /**
     * The record cap of a dry run over the stored scope (`DryRunSampleSize`, else `processor?.DefaultDryRunSampleSize`);
     * undefined for a real run, a processor without a default sample size, or a caller-chosen scope or record.
     */
    protected DryRunMaxRecords(_rp: MJRecordProcessEntity, options: RunRecordProcessOptions, processor?: IRecordProcessor): number | undefined {
        if (options.DryRun !== true || options.Scope || options.SingleRecordID) {
            return undefined;
        }
        return options.DryRunSampleSize || processor?.DefaultDryRunSampleSize;
    }

    /** Builds the record-set source from a single-record override, a runtime scope override, or the process's stored Scope. */
    public BuildSource(
        rp: MJRecordProcessEntity,
        provider: IMetadataProvider,
        singleRecordID?: string,
        scope?: RecordProcessExecutionScope,
    ): IRecordSetSource {
        return this.resolveScope(rp, provider, singleRecordID, scope).Source;
    }

    /** @deprecated Use {@link BuildSource}. */
    public buildSource(
        rp: MJRecordProcessEntity,
        provider: IMetadataProvider,
        singleRecordID?: string,
        scope?: RecordProcessExecutionScope,
    ): IRecordSetSource {
        return this.BuildSource(rp, provider, singleRecordID, scope);
    }

    /** Resolves both source and optional tracker wrapper (e.g. queue-aware settlement) for the run's scope. */
    private resolveScope(
        rp: MJRecordProcessEntity,
        provider: IMetadataProvider,
        singleRecordID?: string,
        scope?: RecordProcessExecutionScope,
        contextUser?: UserInfo,
    ): RecordScopeResolution {
        if (singleRecordID) {
            return { Source: new ArraySource([{ EntityID: rp.EntityID, RecordID: singleRecordID }], rp.EntityID, 'SingleRecord') };
        }
        if (scope) {
            return this.buildSourceFromScope(rp, provider, scope, contextUser);
        }
        switch (rp.ScopeType) {
            case 'View':
                if (!rp.ScopeViewID) {
                    throw new Error(`Record Process '${rp.Name}': ScopeType=View requires ScopeViewID`);
                }
                return { Source: new ViewSource(rp.ScopeViewID) };
            case 'List':
                if (!rp.ScopeListID) {
                    throw new Error(`Record Process '${rp.Name}': ScopeType=List requires ScopeListID`);
                }
                return { Source: new ListSource(rp.ScopeListID) };
            case 'Filter': {
                const entity = provider.EntityByID(rp.EntityID);
                if (!entity) {
                    throw new Error(`Record Process '${rp.Name}': entity '${rp.EntityID}' not found in metadata`);
                }
                return { Source: new FilterSource(entity.Name, rp.ScopeFilter ?? undefined) };
            }
            case 'SingleRecord':
                throw new Error(`Record Process '${rp.Name}': ScopeType=SingleRecord requires a record ID (pass SingleRecordID)`);
            default: {
                const registered = RecordProcessorRegistry.Instance.ResolveScope({
                    ScopeType: rp.ScopeType,
                    EntityID: rp.EntityID,
                    RecordProcessID: rp.ID,
                    RecordProcessName: rp.Name,
                    Configuration: rp.Configuration,
                    Provider: provider,
                    ContextUser: contextUser,
                    RecordProcess: rp,
                });
                if (registered) {
                    return registered;
                }
                throw new Error(`Record Process '${rp.Name}': unsupported ScopeType '${rp.ScopeType}'`);
            }
        }
    }

    /** Resolves a runtime scope override (selection / view / list / filter / registered custom scope) to a source. */
    private buildSourceFromScope(
        rp: MJRecordProcessEntity,
        provider: IMetadataProvider,
        scope: RecordProcessExecutionScope,
        contextUser?: UserInfo,
    ): RecordScopeResolution {
        switch (scope.Kind) {
            case 'records': {
                const recordIDs = (scope as Extract<RecordProcessScopeOverride, { Kind: 'records' }>).RecordIDs;
                return { Source: new ArraySource(recordIDs.map((id) => ({ EntityID: rp.EntityID, RecordID: id })), rp.EntityID, 'Array') };
            }
            case 'view':
                return { Source: new ViewSource((scope as Extract<RecordProcessScopeOverride, { Kind: 'view' }>).ViewID) };
            case 'list':
                return { Source: new ListSource((scope as Extract<RecordProcessScopeOverride, { Kind: 'list' }>).ListID) };
            case 'filter': {
                const entity = provider.EntityByID(rp.EntityID);
                if (!entity) {
                    throw new Error(`Record Process '${rp.Name}': entity '${rp.EntityID}' not found in metadata`);
                }
                return { Source: new FilterSource(entity.Name, (scope as Extract<RecordProcessScopeOverride, { Kind: 'filter' }>).Filter) };
            }
            default: {
                const registered = RecordProcessorRegistry.Instance.ResolveScope({
                    ScopeType: scope.Kind,
                    EntityID: rp.EntityID,
                    RecordProcessID: rp.ID,
                    RecordProcessName: rp.Name,
                    Configuration: rp.Configuration,
                    Provider: provider,
                    ContextUser: contextUser,
                    ScopeOverride: scope,
                    RecordProcess: rp,
                });
                if (registered) {
                    return registered;
                }
                throw new Error(`Record Process '${rp.Name}': unsupported runtime Scope Kind '${scope.Kind}'`);
            }
        }
    }

    /**
     * Builds the processor from the process's Work. `FieldRules` reads its rule set from `Configuration`
     * and writes itself (honoring `dryRun`); `Action` and `Agent` build their built-in processors; other work
     * types (including `Infer` and `'ML Model'`) resolve through {@link RecordProcessorRegistry}, then wrap
     * with output-mapping write-back when configured.
     */
    public BuildProcessor(
        rp: MJRecordProcessEntity,
        dryRun?: boolean,
        provider?: IMetadataProvider,
        tracker?: IProcessRunTracker,
        defaultAgentData?: Record<string, unknown>,
    ): IRecordProcessor {
        if (rp.WorkType === 'FieldRules') {
            const ruleSet = rp.Configuration ? SafeJSONParse<FieldRuleSet>(rp.Configuration) : undefined;
            if (!ruleSet || !Array.isArray(ruleSet.Rules)) {
                throw new Error(`Record Process '${rp.Name}': WorkType=FieldRules requires a FieldRuleSet (with a Rules array) in Configuration`);
            }
            // FieldRules owns its own write / dry-run preview — no output-mapping write-back wrapper.
            return new FieldRulesProcessor({ RuleSet: ruleSet, DryRun: dryRun });
        }

        // unparseable mapping JSON (SafeJSONParse answers null) falls back to the default mapping, as an absent one does
        const inputMapping = (rp.InputMapping ? SafeJSONParse<Record<string, string>>(rp.InputMapping) : null) || undefined;
        let base: IRecordProcessor;
        if (rp.WorkType === 'Action') {
            if (!rp.ActionID) {
                throw new Error(`Record Process '${rp.Name}': WorkType=Action requires ActionID`);
            }
            base = new ActionRecordProcessor(rp.ActionID, inputMapping);
        } else if (rp.WorkType === 'Agent') {
            if (!rp.AgentID) {
                throw new Error(`Record Process '${rp.Name}': WorkType=Agent requires AgentID`);
            }
            const resolvedDefaults =
                defaultAgentData ??
                (provider ? this.resolveRuntimeConfig(rp, provider).DefaultAgentData : undefined);
            base = new AgentRecordProcessor(rp.AgentID, inputMapping, resolvedDefaults);
        } else {
            // Consult the pluggable registry. This open seam lets external packages (e.g.
            // FeaturePipelinesEngine's 'Infer' and Predictive Studio's 'ML Model' scoring) register
            // a processor factory for their own work type WITHOUT this package depending on them.
            base = this.resolveFromRegistry(rp, dryRun, provider, tracker);
        }

        const rawOutputMapping = rp.OutputMapping ? SafeJSONParse<OutputMappingConfig>(rp.OutputMapping) ?? undefined : undefined;
        const prepared = base.PrepareOutputMapping?.(rawOutputMapping as Record<string, unknown> | undefined);
        const outputMapping = (prepared?.OutputMapping as OutputMappingConfig | undefined) ?? rawOutputMapping;

        const hasMappedWrites = !!outputMapping &&
            !!(outputMapping.fields ||
                outputMapping.childRecord ||
                (outputMapping.childRecords && outputMapping.childRecords.length > 0) ||
                (outputMapping.tags && outputMapping.tags.length > 0));
        const hasUnmappedWrites = prepared?.HasUnmappedWrites === true;
        if (hasMappedWrites || hasUnmappedWrites) {
            const run: RunProvenance = {
                RecordProcessID: rp.ID,
                PromptID: rp.PromptID ?? undefined,
            };
            const mapping: OutputMappingConfig = outputMapping ?? {};
            return new WriteBackProcessor(base, mapping, dryRun, run);
        }
        return base;
    }

    /** @deprecated Use {@link BuildProcessor}. */
    public buildProcessor(rp: MJRecordProcessEntity, dryRun?: boolean, provider?: IMetadataProvider): IRecordProcessor {
        return this.BuildProcessor(rp, dryRun, provider);
    }

    /**
     * Resolves a processor for a work type the built-in switch doesn't handle by consulting the
     * {@link RecordProcessorRegistry}. External packages register a factory keyed by their work-type
     * string; the factory builds (and closes over its own injected deps for) the processor from the
     * per-run context. Throws the same "unsupported WorkType" error as before when nothing is registered,
     * so behavior is unchanged for genuinely-unknown work types.
     */
    private resolveFromRegistry(
        rp: MJRecordProcessEntity,
        dryRun?: boolean,
        provider?: IMetadataProvider,
        tracker?: IProcessRunTracker,
    ): IRecordProcessor {
        const context: RecordProcessorBuildContext = {
            WorkType: rp.WorkType,
            Configuration: rp.Configuration,
            InputMapping: rp.InputMapping,
            OutputMapping: rp.OutputMapping,
            EntityID: rp.EntityID,
            RecordProcessID: rp.ID,
            RecordProcessName: rp.Name,
            DryRun: dryRun,
            Provider: provider,
            Tracker: tracker,
            RecordProcess: rp,
        };
        const resolved = RecordProcessorRegistry.Instance.Resolve(context);
        if (!resolved) {
            throw new Error(`Record Process '${rp.Name}': unsupported WorkType '${rp.WorkType}'`);
        }
        return resolved;
    }
}
