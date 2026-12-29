/**
 * @fileoverview {@link PipelineProcessor} — the one Record Set Processing processor every pipeline stage
 * runs behind. Per record it hydrates, runs the configured stage(s), commits unless this is a test, and
 * returns the outcome.
 *
 * @module @memberjunction/content-pipeline
 */

import { IRecordProcessor, RecordProcessorContext, RecordRef, RecordResult } from '@memberjunction/record-set-processor-base';
import {
    BasePipelineStage,
    DEFAULT_ACCESS_ROLE,
    FatalStageError,
    Outcome,
    ResolvedPipelineTuning,
    ResolveTuning,
    RetryBackoff,
    StageContext,
    StageLogger,
    StageOutcome,
    TransientStageError,
    WorkingRecord,
    WorkingRecordEntity,
    WorkingRecordField,
} from '@memberjunction/content-pipeline-base';
import { NormalizeUUID, UUIDMap } from '@memberjunction/global';
import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { AccessResolver } from './AccessResolver.js';
import { GetEntityName } from './EntityFieldMap.js';
import { ChildCommitDefaults, CommitResult, WorkingRecordCommitter } from './WorkingRecordCommitter.js';
import { WorkingRecordHydrator } from './WorkingRecordHydrator.js';
import { ContentPipelineDeleteMarker } from './ContentPipelineDeleteMarker.js';
import { ContentSourceConfigurationResolver } from './ContentSourceConfigurationResolver.js';
import { MergeExtractAndRunPIIOptions, ResolveExtractProcessPIIOptions } from './ExtractPIIOptionsResolver.js';
import { DISCOVER_STAGE, IsSyncMode } from './stages/DiscoverStage.js';
import { SCRUB_PII_STAGE, ScrubPIIStage } from './stages/ScrubPIIStage.js';
import { WhereAnyOf, WhereEqual } from './Filters.js';
import { ItemEmbeddingRollup } from './ItemEmbeddingRollup.js';
import { OwningItemID } from './VectorRouting.js';

/** How a {@link PipelineProcessor} is configured for one run. */
export interface PipelineProcessorConfig {
    /** Stage names, in order. Production runs name one; a test run may chain several in memory. */
    Stages: readonly string[];
    /** When true nothing is committed; the run reports what would have been written. */
    IsTest: boolean;
    /** Configuration handed to every stage. */
    Configuration: Record<string, unknown>;
    /** Per-stage, per-record wall-clock budget in ms. Enforced by aborting the stage's signal. */
    StageBudgetMs?: number;
}

/** Builds the two storage-touching helpers per record; tests substitute doubles. */
export interface StorageFactories {
    Hydrator(provider: IMetadataProvider, contextUser: UserInfo): WorkingRecordHydrator;
    Committer(provider: IMetadataProvider, contextUser: UserInfo): WorkingRecordCommitter;
}

/** The real pair, reading and writing through the standard save path. */
export const DefaultStorageFactories: StorageFactories = {
    Hydrator: (provider, contextUser) => new WorkingRecordHydrator(provider, contextUser),
    Committer: (provider, contextUser) => new WorkingRecordCommitter(provider, contextUser),
};

/** Live per-record status, implemented by `PipelineProcessRunTracker`. */
export interface ProgressReporter {
    /** Open a record's status row before its stage starts. Failures are logged, never fatal. */
    OpenRecord(key: string, stageName: string): Promise<void>;
    ReportProgress(key: string, message: string): void;
    /** One detail row for a record the platform never handed us (Discover's items, an archive's members). */
    RecordChildOutcome?(parentRecord: RecordRef, childKey: string, result: RecordResult, childEntityID?: string): Promise<void>;
}

interface StageBudget {
    /** Fires when the budget runs out or the run is stopped, whichever comes first. */
    Signal: AbortSignal;
    Expired: boolean;
    Dispose(): void;
}

/** Snapshot of stored root metadata captured right after hydration before stages mutate the record. */
interface HydratedRootMetadataSnapshot {
    Title: WorkingRecordField | undefined;
    Decorator: WorkingRecordField | undefined;
    Description: string | null;
}

/** Outcome of preparing a root record's PII protection/sanitization immediately before commit. */
interface RootPIIPreparationResult {
    Outcome: StageOutcome;
    ProducingStage: BasePipelineStage;
    ScrubPIICompleted: boolean;
}

/**
 * Maps each {@link PipelineProcessor} run's `Configuration` copy and every per-record budget
 * `AbortSignal` it creates back to one stable per-run token object (Findings 137 & 139).
 * Weakly held so run-scoped caches and warning deduplication sets are GC'd as soon as the run ends.
 */
const PIPELINE_RUN_SCOPE_BY_HANDLE = new WeakMap<object, object>();

/**
 * Resolves the stable per-run scope token registered by {@link PipelineProcessor} for a per-record
 * `Signal` or run `Configuration`, so caches and warning deduplication span ALL records in one run
 * and reset cleanly on the next run (even when callers reuse the same input `Configuration` object).
 * Outside `PipelineProcessor` (e.g. direct unit tests), falls back to `primary ?? fallback ?? null`.
 */
export function ResolvePipelineRunScope(primary?: object | null, fallback?: object | null): object | null {
    if (primary) {
        const mapped = PIPELINE_RUN_SCOPE_BY_HANDLE.get(primary);
        if (mapped) return mapped;
    }
    if (fallback) {
        const mapped = PIPELINE_RUN_SCOPE_BY_HANDLE.get(fallback);
        if (mapped) return mapped;
    }
    return primary ?? fallback ?? null;
}

/** Runs the configured stages over one record at a time. Built once per run. */
export class PipelineProcessor implements IRecordProcessor {
    private static readonly MIN_GRAPH_POSTGRES_MAJOR_VERSION = 16; // PostgreSQL 16 introduced pg_input_is_valid() used by Graph ScopeFilter
    private readonly stages: BasePipelineStage[];
    /** How long a record left ready by a Retry waits before its next attempt. */
    private readonly retryBackoff: RetryBackoff;
    /** Stable per-run identity token shared by every record processed in this PipelineProcessor instance. */
    private readonly runScopeToken: object = {};
    /** Shallow per-run Configuration clone bound to `runScopeToken` so two runs never collide even if they pass the same config object. */
    private readonly runConfiguration: Record<string, unknown>;
    /** Per-run memoized `ScrubPII` options loaded from `Content Pipeline — Extract` for inline-text child scrubbing (F-6). */
    private extractPIIOptionsPromise?: Promise<Record<string, unknown>>;

    /** Present only when the last stage has a `Finalize`; Record Set Processing checks for it. */
    public ProcessBatch?: (records: RecordRef[], context: RecordProcessorContext) => Promise<Map<string, RecordResult>>;

    constructor(
        private readonly config: PipelineProcessorConfig,
        private readonly storage: StorageFactories = DefaultStorageFactories,
        private readonly progress?: ProgressReporter,
    ) {
        this.runConfiguration = { ...config.Configuration };
        PIPELINE_RUN_SCOPE_BY_HANDLE.set(this.runConfiguration, this.runScopeToken);
        this.stages = config.Stages.map((name) => {
            const stage = BasePipelineStage.Resolve(name);
            if (!stage) {
                throw new Error(
                    `Pipeline stage '${name}' is not registered. Check the Record Process configuration ` +
                        `and that the package registering the stage has been loaded.`,
                );
            }
            return stage;
        });
        if (this.stages.length === 0) {
            throw new Error('A pipeline Record Process must name at least one stage in its configuration.');
        }
        const tuning = ResolveTuning(this.runConfiguration);
        this.retryBackoff = { RetryBackoffBaseMs: tuning.RetryBackoffBaseMs, RetryBackoffMaxMs: tuning.RetryBackoffMaxMs };
        if (typeof this.lastStage.Finalize === 'function' || typeof this.stages[0].Prepare === 'function') {
            this.ProcessBatch = (records, context) => this.processBatch(records, context);
        }
    }

    /** The resolved stages, in run order. */
    public get Stages(): readonly BasePipelineStage[] {
        return this.stages;
    }

    /**
     * Run-level readiness check invoked by `RecordSetProcessor` BEFORE `ScopeFilter` executes (Finding 170).
     * When running the `Graph` stage against PostgreSQL < 16 (whose `ScopeFilter` relies on PG 16's
     * `pg_input_is_valid`), refuses the run upfront with a clear message so it never fails with
     * `"function pg_input_is_valid does not exist"` and selects zero items.
     */
    public async Preflight(context: RecordProcessorContext): Promise<void> {
        if (!this.stages.some((s) => s.Name === 'Graph')) {
            return;
        }
        const provider = context.Provider as IMetadataProvider & {
            readonly PlatformKey?: string;
            readonly ServerMajorVersion?: number | null;
        };
        if (
            provider?.PlatformKey === 'postgresql' &&
            typeof provider.ServerMajorVersion === 'number' &&
            provider.ServerMajorVersion < PipelineProcessor.MIN_GRAPH_POSTGRES_MAJOR_VERSION
        ) {
            const msg = `graph building needs PostgreSQL 16 or later (connected PostgreSQL major version: ${provider.ServerMajorVersion})`;
            LogError(`PipelineProcessor.Preflight: ${msg}`);
            throw new Error(msg);
        }
    }

    private get lastStage(): BasePipelineStage {
        return this.stages[this.stages.length - 1];
    }

    private get hasScrubPIIStage(): boolean {
        return this.stages.some((s) => s.Name === SCRUB_PII_STAGE);
    }

    private captureHydratedRootMetadata(working: WorkingRecord): HydratedRootMetadataSnapshot {
        const titleField = working.GetField('Title');
        const decoratorField = working.GetField('Decorator');
        const desc = working.GetExtension<unknown>('Pipeline', 'description');
        return {
            Title: titleField ? new WorkingRecordField(titleField.Value, titleField.Confidence, titleField.SetBy) : undefined,
            Decorator: decoratorField
                ? new WorkingRecordField(decoratorField.Value, decoratorField.Confidence, decoratorField.SetBy)
                : undefined,
            Description: typeof desc === 'string' && desc.length > 0 ? desc : null,
        };
    }

    /** Hydrate, run the stages, commit children then the record (unless a test), return the outcome. */
    public async ProcessRecord(record: RecordRef, context: RecordProcessorContext): Promise<RecordResult> {
        const started = Date.now();
        let working: WorkingRecord;
        try {
            working = await this.storage.Hydrator(context.Provider, context.ContextUser).Hydrate(this.stages[0].Entity, record.RecordID);
        } catch (error) {
            return this.toRecordResult(this.classify(error), started, null);
        }
        if (this.isPendingDelete(working)) {
            return this.toRecordResult(Outcome.Skipped('record is pending delete'), started, null);
        }
        return this.processHydrated(working, record, context, started);
    }

    /** Run the stages over a hydrated record, commit children then the record (unless a test), return the outcome. */
    private async processHydrated(working: WorkingRecord, record: RecordRef, context: RecordProcessorContext, started: number): Promise<RecordResult> {
        try {
            const hydratedSnapshot = this.hasScrubPIIStage ? this.captureHydratedRootMetadata(working) : undefined;
            const stageRun = await this.runStages(working, context, record.RecordID);
            let outcome = stageRun.Outcome;
            let producingStage = stageRun.Stage;
            let scrubPIICompleted = stageRun.ScrubPIICompleted;
            const rootScrubbed = stageRun.RootScrubbed;
            let syncOrphans: Orphan[] = [];
            if (outcome.Status === 'Complete' && working.Entity === 'Content Source' && IsSyncMode(this.config.Configuration)) {
                const syncCheck = await this.evaluateSyncWalk(working, context);
                if (syncCheck.Failure) {
                    outcome = syncCheck.Failure;
                } else {
                    syncOrphans = syncCheck.Orphans;
                }
            }
            if (this.shouldSuppressCommitForAbort(context)) {
                return this.toRecordResult(Outcome.Retry(`${producingStage.Name} stopped: ${reasonOf(context.Signal!)}`), started, null);
            }
            // Children before the parent: the parent's commit says "done" (Discover clears ForceDiscovery),
            // so a child that failed must leave the parent to be retried. Child commits are idempotent.
            let children = 0;
            if (outcome.Status === 'Complete') {
                const persisted = await this.persistChildren(working, record, context, producingStage);
                children = persisted.Committed;
                if (this.shouldSuppressCommitForAbort(context)) {
                    await this.withdrawOwnChunks(working, context);
                    return this.toRecordResult(Outcome.Retry(`${producingStage.Name} stopped: ${reasonOf(context.Signal!)}`), started, null);
                }
                if (persisted.Failed > 0) {
                    const detail = persisted.FirstError ? `: ${persisted.FirstError}` : '';
                    outcome = Outcome.Retry(
                        `${persisted.Failed} of ${working.Children.length} produced record(s) could not be committed${detail}`,
                    );
                } else if (!this.config.IsTest) {
                    await this.markOrphansForDeletion(syncOrphans, context);
                    await this.markReportedRemovals(working, context);
                }
            }
            if (this.shouldSuppressCommitForAbort(context)) {
                return this.toRecordResult(Outcome.Retry(`${producingStage.Name} stopped: ${reasonOf(context.Signal!)}`), started, null);
            }
            const rootPrep = await this.prepareRootPIIBeforePersist(
                working,
                outcome,
                context,
                producingStage,
                scrubPIICompleted,
                rootScrubbed,
                hydratedSnapshot,
                record.RecordID,
            );
            outcome = rootPrep.Outcome;
            producingStage = rootPrep.ProducingStage;
            scrubPIICompleted = rootPrep.ScrubPIICompleted;
            if (outcome.Status === 'Skipped' && !this.shouldSuppressCommitForAbort(context)) {
                await this.sweepOrphans(working, context, producingStage);
            }
            if (this.shouldSuppressCommitForAbort(context)) {
                return this.toRecordResult(Outcome.Retry(`${producingStage.Name} stopped: ${reasonOf(context.Signal!)}`), started, null);
            }
            const committed = await this.persist(working, outcome, context, producingStage, scrubPIICompleted, true);
            if (!this.shouldSuppressCommitForAbort(context)) {
                await this.settleOwningItems([working], context);
            }
            return this.toRecordResult(outcome, started, committed, children, working.Children.length);
        } catch (error) {
            return this.toRecordResult(this.classify(error), started, null);
        }
    }

    /**
     * Hydrate the page, let the first stage prepare it in bulk, then run it per record. With a last stage that
     * has a `Finalize`, the completed records go to it in one call; otherwise each record is finished on its own,
     * exactly as {@link ProcessRecord} does.
     */
    private async processBatch(records: RecordRef[], context: RecordProcessorContext): Promise<Map<string, RecordResult>> {
        const results = new Map<string, RecordResult>();
        const page = await this.hydratePage(records, context, results);
        await this.preparePage(page.map((p) => p.Working), context);
        if (typeof this.lastStage.Finalize !== 'function') {
            for (const { Record, Working, Started } of page) {
                if (context.Signal?.aborted) {
                    break; // the rest are left out of the results, unreached and still ready
                }
                const recordCtx = this.recordContextFor(context, Record);
                const resultKey = this.batchResultKey(Record);
                if (recordCtx.Signal?.aborted) {
                    results.set(resultKey, this.toRecordResult(Outcome.Retry('record signal aborted before stage ran'), Started, null));
                    continue;
                }
                results.set(resultKey, await this.processHydrated(Working, Record, recordCtx, Started));
            }
            return results;
        }
        // Partition into waves with unique RecordIDs so duplicate deliveries for the same RecordID never overwrite each other in Finalize.
        const waves = this.partitionUniqueRecordWaves(page);
        for (const wave of waves) {
            if (context.Signal?.aborted) {
                break;
            }
            const ready = new UUIDMap<{
                Record: RecordRef;
                RecordID: string;
                ResultKey: string;
                Working: WorkingRecord;
                Context: RecordProcessorContext;
                ScrubPIICompleted: boolean;
                RootScrubbed: boolean;
                HydratedSnapshot?: HydratedRootMetadataSnapshot;
            }>();
            const worked: Array<{ Working: WorkingRecord; Context: RecordProcessorContext }> = [];
            for (const { Record: record, Working: working, Started: started } of wave) {
                if (context.Signal?.aborted) {
                    break; // the rest are left out of the results, unreached and still ready
                }
                const recordCtx = this.recordContextFor(context, record);
                const resultKey = this.batchResultKey(record);
                if (recordCtx.Signal?.aborted) {
                    // Per-record signal already aborted (e.g. lease lost / cancelled); skip without DB mutation or stopping the page.
                    results.set(resultKey, this.toRecordResult(Outcome.Retry('record signal aborted before stage ran'), started, null));
                    continue;
                }
                try {
                    const hydratedSnapshot = this.hasScrubPIIStage ? this.captureHydratedRootMetadata(working) : undefined;
                    const {
                        Outcome: rawOutcome,
                        Stage: rawProducingStage,
                        ScrubPIICompleted: rawScrubPIICompleted,
                        RootScrubbed: rootScrubbed,
                    } = await this.runStages(working, recordCtx, record.RecordID);
                    if (this.shouldSuppressCommitForAbort(recordCtx)) {
                        // Lease lost or cancelled during stage execution: never mutate DB state.
                        results.set(resultKey, this.toRecordResult(Outcome.Retry(`${rawProducingStage.Name} stopped: ${reasonOf(recordCtx.Signal!)}`), started, null));
                        continue;
                    }
                    worked.push({ Working: working, Context: recordCtx });
                    if (rawOutcome.Status === 'Complete') {
                        ready.Set(record.RecordID, {
                            Record: record,
                            RecordID: record.RecordID,
                            ResultKey: resultKey,
                            Working: working,
                            Context: recordCtx,
                            ScrubPIICompleted: rawScrubPIICompleted,
                            RootScrubbed: rootScrubbed,
                            HydratedSnapshot: hydratedSnapshot,
                        });
                    } else {
                        const rootPrep = await this.prepareRootPIIBeforePersist(
                            working,
                            rawOutcome,
                            recordCtx,
                            rawProducingStage,
                            rawScrubPIICompleted,
                            rootScrubbed,
                            hydratedSnapshot,
                            record.RecordID,
                        );
                        if (rootPrep.Outcome.Status === 'Skipped' && !this.shouldSuppressCommitForAbort(recordCtx)) {
                            await this.sweepOrphans(working, recordCtx, rootPrep.ProducingStage);
                        }
                        if (this.shouldSuppressCommitForAbort(recordCtx)) {
                            results.set(
                                resultKey,
                                this.toRecordResult(Outcome.Retry(`${rootPrep.ProducingStage.Name} stopped: ${reasonOf(recordCtx.Signal!)}`), started, null),
                            );
                            continue;
                        }
                        // Commit the non-Complete outcome too: a status, or for a Retry the wait before the next attempt.
                        // Left alone, the record would be selected again by every run.
                        results.set(
                            resultKey,
                            this.toRecordResult(
                                rootPrep.Outcome,
                                started,
                                await this.persist(
                                    working,
                                    rootPrep.Outcome,
                                    recordCtx,
                                    rootPrep.ProducingStage,
                                    rootPrep.ScrubPIICompleted,
                                    true,
                                ),
                            ),
                        );
                    }
                } catch (error) {
                    results.set(resultKey, this.toRecordResult(this.classify(error), started, null));
                }
            }
            // Stopped before Finalize: its records are left out of the results, still ready for the next run.
            if (ready.Size > 0 && !context.Signal?.aborted) {
                await this.finalizeBatch(ready, results, context);
            }
            const committableWorked = worked
                .filter((w) => !this.shouldSuppressCommitForAbort(w.Context))
                .map((w) => w.Working);
            await this.settleOwningItems(committableWorked, context);
        }
        return results;
    }

    /**
     * Returns true when a record's abort signal revokes ownership of the record and DB writes must be suppressed.
     * Graceful run-level stops (`DeliveryID` absent and non-lease reason like `'shutting down'`) still allow an
     * already-completed stage outcome to commit, preserving existing stop-signal semantics.
     */
    private shouldSuppressCommitForAbort(context: RecordProcessorContext): boolean {
        if (!context.Signal?.aborted) {
            return false;
        }
        if (context.DeliveryID) {
            return true;
        }
        const reason = reasonOf(context.Signal);
        return reason === 'LeaseLost' || reason === 'Cancelled' || reason === 'NoProgress';
    }

    /** Key used in the batch results map: DeliveryID when present (prevents collisions on duplicate RecordIDs), else RecordID. */
    private batchResultKey(record: RecordRef): string {
        return record.DeliveryID ?? record.RecordID;
    }

    /** Splits a hydrated page into waves where each wave contains at most one entry per RecordID. */
    private partitionUniqueRecordWaves<T extends { Record: RecordRef }>(page: T[]): T[][] {
        const waves: T[][] = [];
        const nextWaveForId = new UUIDMap<number>();
        for (const item of page) {
            const waveIdx = nextWaveForId.Get(item.Record.RecordID) ?? 0;
            nextWaveForId.Set(item.Record.RecordID, waveIdx + 1);
            if (!waves[waveIdx]) {
                waves[waveIdx] = [];
            }
            waves[waveIdx].push(item);
        }
        return waves;
    }

    /** Hydrate each record of a page; a record that cannot be hydrated, or is pending delete, gets its result here. */
    private async hydratePage(
        records: RecordRef[],
        context: RecordProcessorContext,
        results: Map<string, RecordResult>,
    ): Promise<{ Record: RecordRef; Working: WorkingRecord; Started: number }[]> {
        const hydrator = this.storage.Hydrator(context.Provider, context.ContextUser);
        const page: { Record: RecordRef; Working: WorkingRecord; Started: number }[] = [];
        for (const record of records) {
            if (context.Signal?.aborted) {
                break; // the rest are left out of the results, unreached and still ready
            }
            const started = Date.now();
            const resultKey = this.batchResultKey(record);
            try {
                const working = await hydrator.Hydrate(this.stages[0].Entity, record.RecordID);
                if (this.isPendingDelete(working)) {
                    results.set(resultKey, this.toRecordResult(Outcome.Skipped('record is pending delete'), started, null));
                    continue;
                }
                page.push({ Record: record, Working: working, Started: started });
            } catch (error) {
                results.set(resultKey, this.toRecordResult(this.classify(error), started, null));
            }
        }
        return page;
    }

    /** The first stage's bulk step over the page. Best effort: a record it could not help runs as usual. */
    private async preparePage(workings: WorkingRecord[], context: RecordProcessorContext): Promise<void> {
        const first = this.stages[0];
        if (typeof first.Prepare !== 'function' || workings.length === 0 || context.Signal?.aborted) {
            return;
        }
        const budget = this.startBudget(context.Signal);
        try {
            await first.Prepare(workings, this.buildContext(first, context, 'batch', budget.Signal));
        } catch (error) {
            LogError(`PipelineProcessor: ${first.Name} could not prepare a page of ${workings.length}; each record runs on its own: ${messageOf(error)}`);
        } finally {
            budget.Dispose();
        }
    }

    private async finalizeBatch(
        ready: UUIDMap<{
            Record: RecordRef;
            RecordID: string;
            ResultKey: string;
            Working: WorkingRecord;
            Context: RecordProcessorContext;
            ScrubPIICompleted: boolean;
            RootScrubbed: boolean;
            HydratedSnapshot?: HydratedRootMetadataSnapshot;
        }>,
        results: Map<string, RecordResult>,
        context: RecordProcessorContext,
    ): Promise<void> {
        const started = Date.now();
        const budget = this.startBudget(context.Signal);
        // Forward batch Finalize progress to every ready record's queue progress buffer so leases stay fresh.
        const batchContext: RecordProcessorContext = {
            ...context,
            ReportProgress: (report) => {
                context.ReportProgress?.(report);
                for (const entry of ready.Values()) {
                    entry.Record.ReportProgress?.(report);
                }
            },
        };
        try {
            const workingList = [...ready.Values()].map((entry) => entry.Working);
            const finalized = await this.lastStage.Finalize!(workingList, this.buildContext(this.lastStage, batchContext, 'batch', budget.Signal));
            for (const { Key, Outcome: rawOutcome } of finalized) {
                const entry = ready.Get(Key);
                const recordCtx = entry?.Context ?? context;
                const resultKey = entry?.ResultKey ?? Key;
                // Lost lease or cancelled record: never mutate the DB (another worker may already own or have completed the row).
                if (this.shouldSuppressCommitForAbort(recordCtx)) {
                    results.set(
                        resultKey,
                        this.toRecordResult(Outcome.Retry(`${this.lastStage.Name} stopped: ${reasonOf(recordCtx.Signal!)}`), started, null),
                    );
                    continue;
                }
                let outcome =
                    budget.Expired && rawOutcome.Status === 'Complete'
                        ? Outcome.Retry(`${this.lastStage.Name} ran out of its ${this.config.StageBudgetMs}ms budget`)
                        : rawOutcome;
                try {
                    let children = 0;
                    if (entry && outcome.Status === 'Complete' && entry.Working.Children.length > 0) {
                        const persisted = await this.persistChildren(entry.Working, entry.Record, recordCtx, this.lastStage);
                        children = persisted.Committed;
                        if (!this.shouldSuppressCommitForAbort(recordCtx) && persisted.Failed > 0) {
                            const detail = persisted.FirstError ? `: ${persisted.FirstError}` : '';
                            outcome = Outcome.Retry(
                                `${persisted.Failed} of ${entry.Working.Children.length} produced record(s) could not be committed${detail}`,
                            );
                        }
                    } else if (entry && outcome.Status === 'Skipped' && !this.shouldSuppressCommitForAbort(recordCtx)) {
                        await this.sweepOrphans(entry.Working, recordCtx, this.lastStage);
                    }
                    if (this.shouldSuppressCommitForAbort(recordCtx)) {
                        if (entry) {
                            await this.withdrawOwnChunks(entry.Working, recordCtx);
                        }
                        results.set(
                            resultKey,
                            this.toRecordResult(Outcome.Retry(`${this.lastStage.Name} stopped: ${reasonOf(recordCtx.Signal!)}`), started, null),
                        );
                        continue;
                    }
                    let committed: string[] | null = null;
                    if (entry) {
                        const rootPrep = await this.prepareRootPIIBeforePersist(
                            entry.Working,
                            outcome,
                            recordCtx,
                            this.lastStage,
                            entry.ScrubPIICompleted,
                            entry.RootScrubbed,
                            entry.HydratedSnapshot,
                            entry.RecordID,
                        );
                        outcome = rootPrep.Outcome;
                        committed = await this.persist(
                            entry.Working,
                            outcome,
                            recordCtx,
                            rootPrep.ProducingStage,
                            rootPrep.ScrubPIICompleted,
                            true,
                        );
                    }
                    results.set(
                        resultKey,
                        this.toRecordResult(outcome, started, committed, children, entry?.Working.Children.length ?? 0),
                    );
                } catch (commitError) {
                    const failedOutcome = this.classify(commitError);
                    const committed = entry && !this.shouldSuppressCommitForAbort(recordCtx)
                        ? await this.persist(
                              entry.Working,
                              failedOutcome,
                              recordCtx,
                              this.lastStage,
                              entry.ScrubPIICompleted,
                          ).catch(() => null)
                        : null;
                    results.set(resultKey, this.toRecordResult(failedOutcome, started, committed));
                }
            }
        } catch (error) {
            const outcome = this.classify(error);
            for (const entry of ready.Values()) {
                if (this.shouldSuppressCommitForAbort(entry.Context)) {
                    results.set(
                        entry.ResultKey,
                        this.toRecordResult(Outcome.Retry(`${this.lastStage.Name} stopped: ${reasonOf(entry.Context.Signal!)}`), started, null),
                    );
                    continue;
                }
                const committed = await this.persist(
                    entry.Working,
                    outcome,
                    entry.Context,
                    this.lastStage,
                    entry.ScrubPIICompleted,
                ).catch(() => null);
                results.set(entry.ResultKey, this.toRecordResult(outcome, started, committed));
            }
        } finally {
            budget.Dispose();
        }
    }

    /** Enriches a batch-level context with a record's queue-supplied Signal, Attempt, MaxAttempts, DeliveryID, and ReportProgress. */
    private recordContextFor(base: RecordProcessorContext, record: RecordRef): RecordProcessorContext {
        if (!record.Signal && record.Attempt == null && record.MaxAttempts == null && !record.DeliveryID && !record.ReportProgress) {
            return base;
        }
        const signal = base.Signal && record.Signal
            ? AbortSignal.any([base.Signal, record.Signal])
            : (record.Signal ?? base.Signal);
        return {
            ...base,
            Signal: signal,
            Attempt: record.Attempt ?? base.Attempt,
            MaxAttempts: record.MaxAttempts ?? base.MaxAttempts,
            DeliveryID: record.DeliveryID ?? base.DeliveryID,
            ReportProgress: record.ReportProgress ?? base.ReportProgress,
        };
    }

    /**
     * Run each stage in order, stopping at the first non-Complete. A stage on the same entity continues over
     * the in-place record (or its expanded same-entity children for archives/multi-block items); a stage on a
     * different entity runs over the children produced by earlier stages.
     */
    private async runStages(
        working: WorkingRecord,
        context: RecordProcessorContext,
        key: string,
    ): Promise<{ Outcome: StageOutcome; Stage: BasePipelineStage; ScrubPIICompleted: boolean; RootScrubbed: boolean }> {
        let last: StageOutcome = Outcome.Complete();
        let producingStage: BasePipelineStage = this.stages[0];
        let scrubPIICompleted = false;
        let rootScrubbed = false;
        let current: WorkingRecord[] = [working];
        for (const stage of this.stages) {
            const targets = current.filter((c) => c.Entity === stage.Entity && !c.IsComplete);
            if (targets.length === 0) {
                return { Outcome: last, Stage: producingStage, ScrubPIICompleted: scrubPIICompleted, RootScrubbed: rootScrubbed }; // nothing of this entity was produced — not a failure
            }
            producingStage = stage;
            await this.openStatus(key, stage.Name);
            last = await this.runStageOver(stage, targets, context, key, working);
            if (last.Status !== 'Complete') {
                const quarantined =
                    stage.Name === SCRUB_PII_STAGE &&
                    last.Status === 'Skipped' &&
                    working.GetExtension<boolean>(SCRUB_PII_STAGE, 'quarantined') === true;
                return {
                    Outcome: last,
                    Stage: stage,
                    ScrubPIICompleted: scrubPIICompleted || quarantined,
                    RootScrubbed: rootScrubbed || quarantined,
                };
            }
            if (stage.Name === SCRUB_PII_STAGE) {
                scrubPIICompleted = true;
                if (targets.includes(working)) {
                    rootScrubbed = true;
                }
            }
            current = targets.flatMap((t) => this.expandNextStageRecords(t));
        }
        return { Outcome: last, Stage: producingStage, ScrubPIICompleted: scrubPIICompleted, RootScrubbed: rootScrubbed };
    }

    /**
     * Propagates `Pipeline.contentSourceID` recursively from a producing record to all of its
     * children and grandchildren, and flattens nested same-entity containers (e.g. an archive inside
     * an archive) so downstream same-entity stages (`ScrubPII`, `Segment`, `Tag`) visit every leaf
     * item with its source identity intact.
     */
    private expandNextStageRecords(record: WorkingRecord): WorkingRecord[] {
        this.propagateContentSourceID(record);
        const hasSameEntityChildren = record.Children.some((c) => c.Entity === record.Entity);
        if (!hasSameEntityChildren) {
            return [record, ...record.Children];
        }
        const expanded: WorkingRecord[] = [];
        for (const child of record.Children) {
            if (child.Entity === record.Entity) {
                expanded.push(...this.expandNextStageRecords(child));
            } else {
                expanded.push(child);
            }
        }
        return expanded;
    }

    /** Recursively copies a parent's contentSourceID onto children and grandchildren that lack one. */
    private propagateContentSourceID(parent: WorkingRecord): void {
        const sourceID =
            parent.Entity === 'Content Source'
                ? parent.Identity.RecordID
                : parent.GetExtension<string>('Pipeline', 'contentSourceID');
        if (!sourceID) {
            return;
        }
        for (const child of parent.Children) {
            if (!child.GetExtension<string>('Pipeline', 'contentSourceID')) {
                child.SetExtension('Pipeline', 'contentSourceID', sourceID);
            }
            if (child.Children.length > 0) {
                this.propagateContentSourceID(child);
            }
        }
    }

    /**
     * Run one stage over several records; one failure does not stop the rest, and the worst outcome is
     * reported. When running over child records produced by a container (`target !== rootRecord`), a
     * child-level `Skipped` outcome (such as a quarantined archive member) marks only that child
     * skipped/complete so clean siblings and the parent container still complete normally (F-2).
     * Progress goes to the run's record (`key`), the only one with an open status row.
     */
    private async runStageOver(
        stage: BasePipelineStage,
        targets: readonly WorkingRecord[],
        context: RecordProcessorContext,
        key: string,
        rootRecord?: WorkingRecord,
    ): Promise<StageOutcome> {
        let worst: StageOutcome = Outcome.Complete();
        for (const target of targets) {
            const outcome = await this.runOne(stage, target, context, key);
            if (outcome.Status === 'Skipped' && rootRecord && target !== rootRecord) {
                target.MarkComplete();
                target.SetExtension('Pipeline', 'childSkipped', true);
                if (outcome.Message) {
                    target.SetExtension('Pipeline', 'childSkipReason', outcome.Message);
                }
                continue;
            }
            if (outcome.Status !== 'Complete' && worst.Status === 'Complete') {
                worst = outcome;
            }
        }
        return worst;
    }

    private async runOne(stage: BasePipelineStage, target: WorkingRecord, context: RecordProcessorContext, key: string): Promise<StageOutcome> {
        const budget = this.startBudget(context.Signal);
        try {
            const outcome = await stage.Run(target, this.buildContext(stage, context, key, budget.Signal));
            // Finishing tidily after the budget ran out is a partial result, not a completed pass.
            if (budget.Expired && outcome.Status === 'Complete') {
                return Outcome.Retry(`${stage.Name} ran out of its ${this.config.StageBudgetMs}ms budget`);
            }
            return outcome.Status === 'Complete' ? outcome : this.unlessStopped(stage, outcome, context);
        } catch (error) {
            return this.unlessStopped(stage, this.classify(error), context);
        } finally {
            budget.Dispose();
        }
    }

    /**
     * A stage that did not complete because the run was stopped has not failed: whatever it threw or returned,
     * the outcome is a Retry. {@link persist} then leaves the record untouched, ready for the next run.
     */
    private unlessStopped(stage: BasePipelineStage, outcome: StageOutcome, context: RecordProcessorContext): StageOutcome {
        return context.Signal?.aborted ? Outcome.Retry(`${stage.Name} stopped: ${reasonOf(context.Signal)}`) : outcome;
    }

    /** A stop signal that fires when the configured per-stage budget runs out, or when the run is stopped. */
    private startBudget(runSignal?: AbortSignal): StageBudget {
        const controller = new AbortController();
        const ms = this.config.StageBudgetMs;
        const signal = runSignal ? AbortSignal.any([controller.signal, runSignal]) : controller.signal;
        PIPELINE_RUN_SCOPE_BY_HANDLE.set(signal, this.runScopeToken);
        const budget: StageBudget = { Signal: signal, Expired: false, Dispose: () => clearTimeout(timer) };
        const timer = ms && ms > 0
            ? setTimeout(() => {
                  budget.Expired = true;
                  controller.abort(new Error(`stage budget of ${ms}ms exhausted`));
              }, ms)
            : undefined;
        return budget;
    }

    private async openStatus(key: string, stageName: string): Promise<void> {
        try {
            await this.progress?.OpenRecord(key, stageName);
        } catch (error) {
            LogError(`PipelineProcessor: could not open status for '${key}': ${messageOf(error)}`);
        }
    }

    /**
     * Commit the record's outcome for the last stage, unless this is a test or the stage removed the row.
     *
     * A record the outcome leaves ready (a Retry, or a stage whose failure keeps the record ready, as Delete's does)
     * keeps its status and gets a wait instead: its retry schedule moves on, and the readiness filter skips it
     * until the backoff has passed. A record the run was stopped on is not committed at all: it did not fail,
     * so it is ready for the next run straight away.
     */
    private async persist(
        working: WorkingRecord,
        outcome: StageOutcome,
        context: RecordProcessorContext,
        producingStage: BasePipelineStage = this.lastStage,
        scrubPIICompleted = false,
        alreadyPrepared = false,
    ): Promise<string[] | null> {
        if (this.config.IsTest) {
            return null;
        }
        // Finding 133: check whether the stage that produced this outcome isolates retry state
        // (and when every stage in the chain isolates retry state), rather than only checking
        // `lastStage`, so mixed chains neither drop a normal stage's failure/retry nor overwrite
        // RetryCount/RetryAfter for an isolated stage's outcome.
        if (producingStage.IsolatesRetryState || this.stages.every((s) => s.IsolatesRetryState)) {
            return null;
        }
        if (working.GetExtension<boolean>('Pipeline', 'purged')) {
            return [];
        }
        if (this.shouldSuppressCommitForAbort(context)) {
            return null;
        }
        if (outcome.Status !== 'Complete' && context.Signal?.aborted) {
            return null;
        }
        const { StatusStage: statusStage, Status: status, Retry: retry } = this.resolveCommitTarget(
            outcome,
            context,
            producingStage,
        );
        if (status === null && !retry) {
            return null;
        }
        if (!alreadyPrepared && this.requiresUnscrubbedEarlyStopSanitization(outcome, scrubPIICompleted)) {
            this.sanitizeUnscrubbedEarlyStop(working, outcome, producingStage);
        }
        const committer = this.storage.Committer(context.Provider, context.ContextUser);
        const result = await committer.Commit(working, statusStage.StatusField, status, outcome.Status === 'Complete', retry);
        return [...result.ColumnsWritten];
    }

    /** Resolves the status stage, target status value, and retry backoff for `outcome`. */
    private resolveCommitTarget(
        outcome: StageOutcome,
        context: RecordProcessorContext,
        producingStage: BasePipelineStage,
    ): { StatusStage: BasePipelineStage; Status: string | null; Retry: RetryBackoff | undefined } {
        const statusStage = this.resolveStatusStage(producingStage);
        const isFinalAttempt =
            typeof context.Attempt === 'number' &&
            typeof context.MaxAttempts === 'number' &&
            context.Attempt >= context.MaxAttempts;
        // On the final attempt of a delivery-tracked source (e.g. Work Queue), a Retry will be
        // dead-lettered by the queue rather than retried, so stamp the record Failed now.
        const status =
            outcome.Status === 'Retry' && isFinalAttempt
                ? statusStage.StatusForOutcome('Failed')
                : this.statusFor(outcome, statusStage);
        const retry = status === null && outcome.Status !== 'Complete' ? this.retryBackoff : undefined;
        return { StatusStage: statusStage, Status: status, Retry: retry };
    }

    /**
     * Enforces both early-stop sanitization (discarding unscrubbed text proposals while preserving
     * safe non-text framework values) and root-metadata scrubbing whenever a stage chain contains
     * `ScrubPII` and the root `Content Item` itself was never scrubbed (Complete containers and
     * terminal `Skipped`/`Failed` outcomes from an earlier stage).
     */
    private async prepareRootPIIBeforePersist(
        working: WorkingRecord,
        outcome: StageOutcome,
        context: RecordProcessorContext,
        producingStage: BasePipelineStage,
        scrubPIICompleted: boolean,
        rootScrubbed: boolean,
        hydratedSnapshot: HydratedRootMetadataSnapshot | undefined,
        key: string,
    ): Promise<RootPIIPreparationResult> {
        if (!this.hasScrubPIIStage) {
            return { Outcome: outcome, ProducingStage: producingStage, ScrubPIICompleted: scrubPIICompleted };
        }
        if (this.requiresUnscrubbedEarlyStopSanitization(outcome, scrubPIICompleted)) {
            this.sanitizeUnscrubbedEarlyStop(working, outcome, producingStage, hydratedSnapshot);
        }
        if (
            rootScrubbed ||
            working.Entity !== 'Content Item' ||
            working.GetExtension<boolean>('Pipeline', 'purged') ||
            this.shouldSuppressCommitForAbort(context)
        ) {
            return { Outcome: outcome, ProducingStage: producingStage, ScrubPIICompleted: scrubPIICompleted };
        }
        const { Status: targetStatus } = this.resolveCommitTarget(outcome, context, producingStage);
        const needsRootMetadataScrub =
            outcome.Status === 'Complete' ||
            (targetStatus !== null && producingStage.Name !== SCRUB_PII_STAGE);
        if (!needsRootMetadataScrub) {
            return { Outcome: outcome, ProducingStage: producingStage, ScrubPIICompleted: scrubPIICompleted };
        }

        const scrubStage =
            (this.stages.find((s) => s.Name === SCRUB_PII_STAGE) as ScrubPIIStage | undefined) ??
            (BasePipelineStage.Resolve(SCRUB_PII_STAGE) as ScrubPIIStage | null) ??
            new ScrubPIIStage();
        const budget = this.startBudget(context.Signal);
        try {
            const stageCtx = this.buildContext(scrubStage, context, key, budget.Signal);
            await scrubStage.ScrubRootMetadata(working, stageCtx);
            if (budget.Expired) {
                throw new TransientStageError(
                    `${SCRUB_PII_STAGE} ran out of its ${this.config.StageBudgetMs}ms budget while scrubbing root metadata`,
                );
            }
            return { Outcome: outcome, ProducingStage: producingStage, ScrubPIICompleted: true };
        } catch (error) {
            const failedOutcome = this.unlessStopped(scrubStage, this.classify(error), context);
            this.sanitizeUnscrubbedEarlyStop(working, failedOutcome, scrubStage, hydratedSnapshot);
            return { Outcome: failedOutcome, ProducingStage: scrubStage, ScrubPIICompleted: false };
        } finally {
            budget.Dispose();
        }
    }

    /**
     * True when the stage chain includes `ScrubPII`, `ScrubPII` has not completed for this record,
     * and the run ended in a non-Complete outcome (e.g., `Extract` exceeding `StageBudgetMs`,
     * returning `Retry`/`Fatal`/`Skipped`, or throwing before `ScrubPII` ran).
     */
    private requiresUnscrubbedEarlyStopSanitization(outcome: StageOutcome, scrubPIICompleted: boolean): boolean {
        return (
            outcome.Status !== 'Complete' &&
            !scrubPIICompleted &&
            this.hasScrubPIIStage
        );
    }

    /**
     * Discards proposed text/PII well-known fields (`Text`/`Title`/`Decorator`/`Date`) and unscrubbed
     * extensions while preserving non-text framework values (`FileType`, `Modality`, `ContentType`,
     * and `SAFE_FRAMEWORK_PIPELINE_COLUMNS` such as `ExtractorKey` and `FileID`). Restores the
     * hydrated `Title`, `Decorator`, and `Pipeline.description` snapshot so a subsequent
     * `ScrubRootMetadata` pass evaluates only stored metadata rather than failed stage proposals.
     */
    private sanitizeUnscrubbedEarlyStop(
        working: WorkingRecord,
        outcome: StageOutcome,
        producingStage: BasePipelineStage,
        hydratedSnapshot?: HydratedRootMetadataSnapshot,
    ): void {
        ScrubPIIStage.ClearUnsafeChangedFields(working);
        this.restoreHydratedMetadataAfterEarlyStop(working, hydratedSnapshot);
        const safeColumns = ScrubPIIStage.FilterSafePipelineColumns(working);
        ScrubPIIStage.StripUnscrubbedTextExtensions(working);
        working.SetExtension('Pipeline', 'request', undefined);
        working.SetExtension('Pipeline', 'description', hydratedSnapshot?.Description ?? null);
        const stoppedBeforeScrub = producingStage.Name !== SCRUB_PII_STAGE;
        if (stoppedBeforeScrub || outcome.Status === 'Retry') {
            working.SetExtension('Pipeline', 'customColumns', undefined);
            working.SetExtension('Pipeline', 'columns', safeColumns);
            working.SetExtension('Pipeline', 'completionColumns', undefined);
            working.SetExtension('Pipeline', 'clearColumns', undefined);
            working.SetExtension('Pipeline', 'completionClears', undefined);
            working.SetExtension('Pipeline', 'checksum', undefined);
            working.SetExtension('Pipeline', 'commitStatusAndRetryOnly', true);
        }
    }

    /** Restores hydrated `Title`/`Decorator` and clears un-scrubbed `Text`/`Date` in memory without marking them changed. */
    private restoreHydratedMetadataAfterEarlyStop(
        working: WorkingRecord,
        hydratedSnapshot: HydratedRootMetadataSnapshot | undefined,
    ): void {
        working.Restore('Text', null, 0, 'Hydrate');
        working.Restore('Date', null, 0, 'Hydrate');
        if (hydratedSnapshot?.Title) {
            working.Restore('Title', hydratedSnapshot.Title.Value, hydratedSnapshot.Title.Confidence, hydratedSnapshot.Title.SetBy);
        } else {
            working.Restore('Title', null, 0, 'Hydrate');
        }
        if (hydratedSnapshot?.Decorator) {
            working.Restore(
                'Decorator',
                hydratedSnapshot.Decorator.Value,
                hydratedSnapshot.Decorator.Confidence,
                hydratedSnapshot.Decorator.SetBy,
            );
        } else {
            working.Restore('Decorator', null, 0, 'Hydrate');
        }
    }

    /**
     * Resolves which stage owns the status column committed by {@link persist}.
     * When the terminal stage has `StatusField = null` (for example `['Extract', 'ScrubPII']`),
     * walks backwards from `producingStage` so the preceding status-bearing stage's status column
     * (`ExtractionStatus`) is still advanced instead of leaving the item stuck in `Pending`.
     */
    private resolveStatusStage(producingStage: BasePipelineStage): BasePipelineStage {
        const initial = this.lastStage.IsolatesRetryState ? producingStage : this.lastStage;
        if (initial.StatusField !== null) {
            return initial;
        }
        const producingIndex = this.stages.lastIndexOf(producingStage);
        const start = producingIndex >= 0 ? producingIndex : this.stages.length - 1;
        for (let i = start; i >= 0; i--) {
            const candidate = this.stages[i];
            if (candidate.StatusField !== null && !candidate.IsolatesRetryState) {
                return candidate;
            }
        }
        return initial;
    }

    /**
     * After an Embed run over chunks has committed them, bring each owning item's `EmbeddingStatus` in line with
     * its chunks ({@link ItemEmbeddingRollup}). Best effort: the chunks are committed whatever happens here, and
     * the Settle Item Embedding process picks up an item this misses.
     */
    private async settleOwningItems(worked: readonly WorkingRecord[], context: RecordProcessorContext): Promise<void> {
        if (this.config.IsTest || !this.rollsUpItems || worked.length === 0) {
            return;
        }
        const itemIDs = worked.map(OwningItemID).filter((id): id is string => !!id);
        try {
            await new ItemEmbeddingRollup(context.Provider, context.ContextUser).Settle(itemIDs);
        } catch (error) {
            LogError(`PipelineProcessor: could not settle the items of ${worked.length} chunk(s): ${messageOf(error)}`);
        }
    }

    /** Whether this run embeds chunks, whose items take their status from them. */
    private get rollsUpItems(): boolean {
        const statusStage = this.resolveStatusStage(this.lastStage);
        return statusStage.Entity === 'Content Item Chunk' && statusStage.StatusField === 'EmbeddingStatus';
    }

    /** Commit what the stage produced and report one outcome per child. A test reports children by URL. */
    private async persistChildren(
        working: WorkingRecord,
        record: RecordRef,
        context: RecordProcessorContext,
        producingStage: BasePipelineStage = this.lastStage,
    ): Promise<{ Committed: number; Failed: number; FirstError?: string }> {
        if (this.shouldSuppressCommitForAbort(context)) {
            return { Committed: 0, Failed: 0 };
        }
        if (working.Children.length === 0) {
            await this.sweepOrphans(working, context, producingStage);
            return { Committed: 0, Failed: 0 };
        }
        const committer = this.storage.Committer(context.Provider, context.ContextUser);
        const defaults = this.childDefaults(working);
        const scrubFailures = await this.scrubUnscrubbedInlineTextChildren(
            working.Children,
            defaults,
            record.RecordID,
            context,
        );
        const chunkIdsBySequence = new Map<number, string>();
        let committed = 0;
        let failed = 0;
        let firstError: string | undefined;
        for (const child of working.Children) {
            if (this.shouldSuppressCommitForAbort(context)) {
                return { Committed: committed, Failed: failed, FirstError: firstError };
            }
            const scrubError = scrubFailures.get(child);
            if (scrubError !== undefined) {
                failed++;
                firstError ??= scrubError;
                await this.progress?.RecordChildOutcome?.(
                    record,
                    child.Identity.Key,
                    { Status: 'Failed', AttemptCount: 1, ErrorMessage: scrubError },
                    this.entityIDFor(child.Entity, context),
                );
                continue;
            }
            this.resolveParentChunkLink(child, chunkIdsBySequence);
            const outcome = await this.persistOneChild(child, working, defaults, committer, context);
            if (outcome.Status === 'Failed') {
                failed++;
                firstError ??= outcome.ErrorMessage;
            } else if (!this.config.IsTest) {
                committed++;
                this.recordCommittedChunkSequence(child, chunkIdsBySequence);
            }
            await this.progress?.RecordChildOutcome?.(record, child.Identity.Key, outcome, this.entityIDFor(child.Entity, context));
            if (outcome.Status !== 'Failed' && child.Children.length > 0) {
                if (this.shouldSuppressCommitForAbort(context)) {
                    return { Committed: committed, Failed: failed, FirstError: firstError };
                }
                if (typeof defaults.ContentSourceID === 'string' && !child.GetExtension<string>('Pipeline', 'contentSourceID')) {
                    child.SetExtension('Pipeline', 'contentSourceID', defaults.ContentSourceID);
                }
                const nested = await this.persistChildren(child, record, context, producingStage);
                committed += nested.Committed;
                failed += nested.Failed;
                firstError ??= nested.FirstError;
            }
        }
        if (failed === 0 && !this.shouldSuppressCommitForAbort(context)) {
            // Only a complete set of children says what no longer exists.
            await this.sweepOrphans(working, context, producingStage);
        }
        return { Committed: committed, Failed: failed, FirstError: firstError };
    }

    /**
     * Applies `ScrubPIIStage` (resolving the `ContentSource ?? ContentType` redaction cascade and
     * active Extract process PII options) to discovered `Content Item` children before `CommitChild`:
     * - Inline-text children (`childStatus === 'Complete'`) run full `Run()`.
     * - Metadata-only children (`Title`, `Decorator`, `Description`, or text `customColumns` without
     *   inline `Text`) run metadata-preserving scrubbing via `ScrubDiscoveredMetadataChild()` so
     *   re-discovery and Sync walks never write raw PII back over already-scrubbed, pseudonymized,
     *   or quarantined Content Items.
     *
     * Isolates failures per child: if page-level `Prepare()` fails or reports degraded Stage-2
     * results across a multi-child page, falls back to per-child detection; any child whose scrub
     * fails is sanitized, excluded from `CommitChild`, and returned in the failure map so clean
     * siblings still commit and the parent receives a normal Retry with backoff.
     */
    private async scrubUnscrubbedInlineTextChildren(
        children: readonly WorkingRecord[],
        defaults: ChildCommitDefaults,
        parentKey: string,
        context: RecordProcessorContext,
    ): Promise<Map<WorkingRecord, string>> {
        const failedChildren = new Map<WorkingRecord, string>();
        const { InlinePending: inlinePending, MetadataPending: metadataPending } =
            this.partitionPendingPIIChildren(children, defaults);
        const allPending = [...inlinePending, ...metadataPending];
        if (allPending.length === 0) {
            return failedChildren;
        }

        const scrubStage = (BasePipelineStage.Resolve(SCRUB_PII_STAGE) as ScrubPIIStage | null) ?? new ScrubPIIStage();
        let effectivePIIConfig: Record<string, unknown>;
        try {
            effectivePIIConfig = await this.resolveInlineChildPIIConfiguration(context);
        } catch (error) {
            const msg = messageOf(error);
            for (const child of allPending) {
                this.sanitizeFailedChild(child);
                failedChildren.set(child, msg);
            }
            return failedChildren;
        }

        if (allPending.length > 1) {
            await this.preparePendingChildrenBestEffort(scrubStage, allPending, parentKey, effectivePIIConfig, context);
        }

        for (const child of inlinePending) {
            const err = await this.scrubOneInlineChild(scrubStage, child, parentKey, effectivePIIConfig, context);
            if (err !== null) {
                failedChildren.set(child, err);
            }
        }
        for (const child of metadataPending) {
            const err = await this.scrubOneMetadataChild(scrubStage, child, parentKey, effectivePIIConfig, context);
            if (err !== null) {
                failedChildren.set(child, err);
            }
        }
        return failedChildren;
    }

    /** Partitions unscrubbed `Content Item` children into inline-text vs metadata-only queues and propagates `ContentSourceID`. */
    private partitionPendingPIIChildren(
        children: readonly WorkingRecord[],
        defaults: ChildCommitDefaults,
    ): { InlinePending: WorkingRecord[]; MetadataPending: WorkingRecord[] } {
        const inlinePending: WorkingRecord[] = [];
        const metadataPending: WorkingRecord[] = [];
        for (const child of children) {
            if (child.Entity !== 'Content Item' || child.GetExtension(SCRUB_PII_STAGE, 'action') !== undefined) {
                continue;
            }
            if (this.childStatus(child) === 'Complete') {
                inlinePending.push(child);
            } else if (this.hasDiscoveredMetadataToScrub(child)) {
                metadataPending.push(child);
            }
        }
        const defaultSourceID = typeof defaults.ContentSourceID === 'string' ? defaults.ContentSourceID : undefined;
        if (defaultSourceID) {
            for (const child of [...inlinePending, ...metadataPending]) {
                if (!child.GetExtension<string>('Pipeline', 'contentSourceID')) {
                    child.SetExtension('Pipeline', 'contentSourceID', defaultSourceID);
                }
            }
        }
        return { InlinePending: inlinePending, MetadataPending: metadataPending };
    }

    /**
     * Runs page-level `ScrubPIIStage.Prepare` across multiple pending children. On batch failure,
     * budget exhaustion, or Stage-2 degradation, clears affected prepared stashes so each child
     * falls back to independent per-child detection.
     */
    private async preparePendingChildrenBestEffort(
        scrubStage: ScrubPIIStage,
        allPending: readonly WorkingRecord[],
        parentKey: string,
        effectivePIIConfig: Record<string, unknown>,
        context: RecordProcessorContext,
    ): Promise<void> {
        if (context.Signal?.aborted) {
            return;
        }
        const budget = this.startBudget(context.Signal);
        try {
            const stageCtx = this.buildContext(scrubStage, context, parentKey, budget.Signal, effectivePIIConfig);
            await scrubStage.Prepare(allPending, stageCtx);
            if (budget.Expired) {
                for (const child of allPending) {
                    ScrubPIIStage.ClearPrepared(child);
                }
                return;
            }
            for (const child of allPending) {
                if (ScrubPIIStage.HasPreparedStage2Degraded(child)) {
                    ScrubPIIStage.ClearPrepared(child);
                }
            }
        } catch (error) {
            LogStatus(
                `WARNING: PipelineProcessor: page-level ScrubPII Prepare over ${allPending.length} child(ren) failed (${messageOf(error)}); falling back to per-child detection.`,
            );
            for (const child of allPending) {
                ScrubPIIStage.ClearPrepared(child);
            }
        } finally {
            budget.Dispose();
        }
    }

    /** Runs `ScrubPIIStage.Run` on one inline-text child; returns an error message on failure (fail-closed) or `null` on success/quarantine. */
    private async scrubOneInlineChild(
        scrubStage: ScrubPIIStage,
        child: WorkingRecord,
        parentKey: string,
        effectivePIIConfig: Record<string, unknown>,
        context: RecordProcessorContext,
    ): Promise<string | null> {
        if (context.Signal?.aborted) {
            this.sanitizeFailedChild(child);
            return `${SCRUB_PII_STAGE} stopped: ${reasonOf(context.Signal)}`;
        }
        const budget = this.startBudget(context.Signal);
        try {
            const stageCtx = this.buildContext(scrubStage, context, parentKey, budget.Signal, effectivePIIConfig);
            const outcome = await scrubStage.Run(child, stageCtx);
            if (budget.Expired && outcome.Status === 'Complete') {
                this.sanitizeFailedChild(child);
                return `${SCRUB_PII_STAGE} ran out of its ${this.config.StageBudgetMs}ms budget while scrubbing inline-text child '${child.Identity.Key}'`;
            }
            if (outcome.Status === 'Skipped') {
                child.MarkComplete();
                child.SetExtension('Pipeline', 'childSkipped', true);
                if (outcome.Message) {
                    child.SetExtension('Pipeline', 'childSkipReason', outcome.Message);
                }
                return null;
            }
            if (outcome.Status === 'Retry' || outcome.Status === 'Failed') {
                this.sanitizeFailedChild(child);
                return (
                    outcome.Message ??
                    `ScrubPII ${outcome.Status === 'Retry' ? 'requested retry' : 'failed'} for inline-text child '${child.Identity.Key}'`
                );
            }
            return null;
        } catch (error) {
            this.sanitizeFailedChild(child);
            return messageOf(error);
        } finally {
            budget.Dispose();
        }
    }

    /** Runs `ScrubPIIStage.ScrubDiscoveredMetadataChild` on one metadata-only child; returns an error message on failure or `null` on success. */
    private async scrubOneMetadataChild(
        scrubStage: ScrubPIIStage,
        child: WorkingRecord,
        parentKey: string,
        effectivePIIConfig: Record<string, unknown>,
        context: RecordProcessorContext,
    ): Promise<string | null> {
        if (context.Signal?.aborted) {
            this.sanitizeFailedChild(child);
            return `${SCRUB_PII_STAGE} stopped: ${reasonOf(context.Signal)}`;
        }
        const budget = this.startBudget(context.Signal);
        try {
            const stageCtx = this.buildContext(scrubStage, context, parentKey, budget.Signal, effectivePIIConfig);
            await scrubStage.ScrubDiscoveredMetadataChild(child, stageCtx);
            if (budget.Expired) {
                this.sanitizeFailedChild(child);
                return `${SCRUB_PII_STAGE} ran out of its ${this.config.StageBudgetMs}ms budget while scrubbing metadata child '${child.Identity.Key}'`;
            }
            return null;
        } catch (error) {
            this.sanitizeFailedChild(child);
            return messageOf(error);
        } finally {
            budget.Dispose();
        }
    }

    /** Clears unscrubbed text fields and extensions from a child that failed PII scrubbing so raw PII cannot leak. */
    private sanitizeFailedChild(child: WorkingRecord): void {
        ScrubPIIStage.ClearUnsafeChangedFields(child);
        ScrubPIIStage.StripUnscrubbedTextExtensions(child);
        ScrubPIIStage.ClearPrepared(child);
    }

    /** True when a metadata-only discovered `Content Item` child proposes any scannable metadata column (`Title`, `Decorator`, `Description`, or sensitive `customColumns`). */
    private hasDiscoveredMetadataToScrub(child: WorkingRecord): boolean {
        const title = child.Get('Title');
        if (typeof title === 'string' && title.length > 0) {
            return true;
        }
        const decorator = child.Get('Decorator');
        if (typeof decorator === 'string' && decorator.length > 0) {
            return true;
        }
        const descExt = child.GetExtension<unknown>('Pipeline', 'description');
        if (typeof descExt === 'string' && descExt.length > 0) {
            return true;
        }
        const cols = child.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        if (cols && typeof cols['Description'] === 'string' && (cols['Description'] as string).length > 0) {
            return true;
        }
        const customCols = child.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns');
        if (customCols && typeof customCols === 'object' && !Array.isArray(customCols)) {
            for (const [fieldName, val] of Object.entries(customCols)) {
                if (
                    (typeof val !== 'string' || val.length > 0) &&
                    ScrubPIIStage.IsPotentiallySensitiveExtensionValue(val, fieldName)
                ) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Resolves the effective `ScrubPII` configuration for inline-text children by merging the active
     * `Content Pipeline — Extract` process's PII options with `this.runConfiguration` once per run (F-6).
     * Never caches a rejected lookup so transient DB errors retry cleanly.
     */
    private async resolveInlineChildPIIConfiguration(
        context: RecordProcessorContext,
    ): Promise<Record<string, unknown>> {
        if (this.stages.some((s) => s.Name === SCRUB_PII_STAGE)) {
            return this.runConfiguration;
        }
        if (!this.extractPIIOptionsPromise) {
            const pending = ResolveExtractProcessPIIOptions(context.Provider, context.ContextUser);
            this.extractPIIOptionsPromise = pending;
            pending.catch(() => {
                if (this.extractPIIOptionsPromise === pending) {
                    this.extractPIIOptionsPromise = undefined;
                }
            });
        }
        const extractPIIOptions = await this.extractPIIOptionsPromise;
        return MergeExtractAndRunPIIOptions(this.runConfiguration, extractPIIOptions, (msg) =>
            LogStatus(`WARNING: ${msg}`),
        );
    }

    /** Link a hierarchical child chunk (`Pipeline.parentSequence`) to its already-saved parent chunk ID. */
    private resolveParentChunkLink(child: WorkingRecord, chunkIdsBySequence: ReadonlyMap<number, string>): void {
        if (child.Entity !== 'Content Item Chunk') {
            return;
        }
        const parentSequence = child.GetExtension<number>('Pipeline', 'parentSequence');
        if (typeof parentSequence !== 'number') {
            return;
        }
        const parentChunkID = chunkIdsBySequence.get(parentSequence);
        if (!parentChunkID) {
            return;
        }
        const existingColumns = child.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {};
        child.SetExtension('Pipeline', 'columns', { ...existingColumns, ParentChunkID: parentChunkID });
        child.SetExtension('Pipeline', 'parentChunkID', parentChunkID);
    }

    /** Remember a committed chunk's `RecordID` under its `Sequence` so downstream sub-chapters can reference it. */
    private recordCommittedChunkSequence(child: WorkingRecord, chunkIdsBySequence: Map<number, string>): void {
        if (child.Entity !== 'Content Item Chunk' || !child.Identity.RecordID) {
            return;
        }
        const seq =
            child.GetExtension<number>('Pipeline', 'sequence') ??
            (child.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.Sequence as number | undefined);
        if (typeof seq === 'number') {
            chunkIdsBySequence.set(seq, child.Identity.RecordID);
        }
    }

    /**
     * Evaluate a Sync walk against the source's live top-level items that existed when the walk started.
     * Enforces the zero-yield and `MaxSyncRemovalShare` safeguards before anything is committed or marked.
     */
    private async evaluateSyncWalk(
        working: WorkingRecord,
        context: RecordProcessorContext,
    ): Promise<{ Failure?: StageOutcome; Orphans: Orphan[] }> {
        if (this.config.IsTest || !working.Identity.RecordID) {
            return { Orphans: [] };
        }
        if (working.GetExtension<boolean>(DISCOVER_STAGE, 'incomplete') || working.GetExtension<boolean>(DISCOVER_STAGE, 'resumed')) {
            // A walk in parts saw only part of the source in this run, so what it did not see says nothing
            // about what is gone. A source whose Sync cannot finish in one run relies on its driver reporting
            // removals instead (DiscoveredItem.Removed).
            LogStatus(`PipelineProcessor: Sync of '${working.Identity.RecordID}' ran in parts; no item is marked for deletion by absence`);
            return { Orphans: [] };
        }
        const live = await RunView.FromMetadataProvider(context.Provider).RunView<{
            ID: string;
            URL: string;
            __mj_CreatedAt?: Date | string;
        }>(
            {
                EntityName: 'MJ: Content Items',
                ExtraFilter: WhereEqual({ ContentSourceID: working.Identity.RecordID, ParentID: null, DeleteStatus: null }),
                Fields: ['ID', 'URL', '__mj_CreatedAt'],
                ResultType: 'simple',
            },
            context.ContextUser,
        );
        if (!live.Success) {
            return {
                Failure: Outcome.Fatal(
                    `Sync reconciliation could not query live items for source '${working.Identity.RecordID}': ${live.ErrorMessage}`,
                ),
                Orphans: [],
            };
        }
        const tuning =
            working.GetExtension<ResolvedPipelineTuning>(DISCOVER_STAGE, 'tuning') ?? ResolveTuning(this.config.Configuration);
        return this.reconcileSyncOrphans(working, live.Results, tuning);
    }

    private reconcileSyncOrphans(
        working: WorkingRecord,
        liveRows: readonly { ID: string; URL: string; __mj_CreatedAt?: Date | string }[],
        tuning: ResolvedPipelineTuning,
    ): { Failure?: StageOutcome; Orphans: Orphan[] } {
        const walkStartedAt = working.GetExtension<Date>(DISCOVER_STAGE, 'walkStartedAt');
        const existingBeforeWalk = liveRows.filter((row) => {
            if (!walkStartedAt || !row.__mj_CreatedAt) {
                return true;
            }
            const createdMs = row.__mj_CreatedAt instanceof Date ? row.__mj_CreatedAt.getTime() : new Date(row.__mj_CreatedAt).getTime();
            return Number.isNaN(createdMs) || createdMs <= walkStartedAt.getTime() - tuning.ClockSkewOverlapMs;
        });
        if (existingBeforeWalk.length === 0) {
            return { Orphans: [] };
        }
        if (working.Children.length === 0) {
            return {
                Failure: Outcome.Fatal(
                    `Sync walk returned 0 items for source '${working.Identity.RecordID}' which has ${existingBeforeWalk.length} live item(s); refusing to mark existing items for deletion`,
                ),
                Orphans: [],
            };
        }
        const produced = new Set(working.Children.map((c) => c.Identity.EphemeralID));
        const missing = existingBeforeWalk.filter((r) => !produced.has(r.URL));
        const maxShare = tuning.MaxSyncRemovalShare;
        const share = missing.length / existingBeforeWalk.length;
        if (share > maxShare) {
            return {
                Failure: Outcome.Fatal(
                    `Sync walk would remove ${missing.length} of ${existingBeforeWalk.length} live item(s) (${(share * 100).toFixed(1)}%), exceeding MaxSyncRemovalShare (${(maxShare * 100).toFixed(1)}%); refusing to mark items for deletion`,
                ),
                Orphans: [],
            };
        }
        return { Orphans: missing.map((r) => ({ Entity: 'MJ: Content Items' as const, ID: r.ID })) };
    }

    /**
     * Mark for deletion the source's top-level items at the locators its driver reported gone. A child item (an
     * archive member, a manifest row) goes with its parent, never on its own, as with Sync.
     */
    private async markReportedRemovals(working: WorkingRecord, context: RecordProcessorContext): Promise<void> {
        if (this.shouldSuppressCommitForAbort(context)) {
            return;
        }
        const removed = working.GetExtension<string[]>(DISCOVER_STAGE, 'removed') ?? [];
        if (removed.length === 0 || working.Entity !== 'Content Source' || !working.Identity.RecordID) {
            return;
        }
        const items = await RunView.FromMetadataProvider(context.Provider).RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Content Items',
                ExtraFilter: `${WhereEqual({ ContentSourceID: working.Identity.RecordID, ParentID: null, DeleteStatus: null })} AND (${WhereAnyOf('URL', removed)})`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!items.Success || this.shouldSuppressCommitForAbort(context)) {
            if (!items.Success) {
                LogError(`PipelineProcessor: could not find the items reported gone from '${working.Identity.RecordID}': ${items.ErrorMessage}`);
            }
            return;
        }
        await this.markOrphansForDeletion(items.Results.map((r) => ({ Entity: 'MJ: Content Items' as const, ID: r.ID })), context);
    }

    private async markOrphansForDeletion(orphans: readonly Orphan[], context: RecordProcessorContext): Promise<void> {
        if (orphans.length === 0 || this.shouldSuppressCommitForAbort(context)) {
            return;
        }
        const marker = new ContentPipelineDeleteMarker(context.Provider, context.ContextUser);
        for (const orphan of orphans) {
            if (this.shouldSuppressCommitForAbort(context)) {
                return;
            }
            await marker.MarkForDeletion(orphan.Entity, orphan.ID);
        }
    }

    /** The MJ entity id for a child's detail row; undefined falls back to the parent's. */
    private entityIDFor(entity: WorkingRecordEntity, context: RecordProcessorContext): string | undefined {
        return context.Provider.EntityByName(GetEntityName(entity))?.ID;
    }

    private async persistOneChild(
        child: WorkingRecord,
        working: WorkingRecord,
        defaults: ChildCommitDefaults,
        committer: WorkingRecordCommitter,
        context: RecordProcessorContext,
    ): Promise<RecordResult> {
        try {
            if (!this.config.IsTest) {
                const commitResult = await committer.CommitChild(child, defaults, this.childStatusField(child), this.childStatus(child));
                child.SetExtension('Pipeline', 'createdByRun', commitResult.Created);
                if (!child.Identity.RecordID && commitResult?.RecordID) {
                    child.Identity.RecordID = commitResult.RecordID;
                }
                const postCommits = child.GetExtension<
                    Array<
                        (
                            committed: WorkingRecord,
                            ctx: RecordProcessorContext,
                            commitResult?: CommitResult,
                        ) => Promise<void>
                    >
                >('Pipeline', 'postCommit');
                if (postCommits && postCommits.length > 0) {
                    for (const hook of postCommits) {
                        await hook(child, context, commitResult);
                    }
                }
            }
            return {
                Status: 'Succeeded',
                AttemptCount: 1,
                ResultPayload: {
                    Stage: this.lastStage.Name,
                    ProducedBy: working.Identity.Key,
                    IsTest: this.config.IsTest,
                    URL: child.Identity.EphemeralID,
                    Complete: child.IsComplete,
                },
            };
        } catch (error) {
            return { Status: 'Failed', AttemptCount: 1, ErrorMessage: messageOf(error) };
        }
    }

    /** Housekeeping: a failed sweep must not fail a record whose stage succeeded; the next run sweeps again. */
    private async sweepOrphans(
        working: WorkingRecord,
        context: RecordProcessorContext,
        producingStage: BasePipelineStage = this.lastStage,
    ): Promise<void> {
        if (this.config.IsTest || !working.Identity.RecordID || working.Entity !== 'Content Item' || this.shouldSuppressCommitForAbort(context)) {
            return; // Discover over a source adds; Sync over a source reconciles via evaluateSyncWalk.
        }
        if (typeof (context.Provider as { RunView?: unknown })?.RunView !== 'function') {
            return;
        }
        try {
            const statusField = this.resolveStatusStage(producingStage).StatusField;
            const firstEntity = working.Children[0]?.Entity;
            const isSegment = firstEntity === 'Content Item Chunk' || (!firstEntity && statusField === 'SegmentationStatus');
            const isExtract = firstEntity === 'Content Item' || (!firstEntity && statusField === 'ExtractionStatus');
            if (!isSegment && !isExtract) {
                return;
            }
            const orphans = isSegment
                ? await this.supersededChunks(working, context)
                : await this.orphanedItems(working, context);
            if (this.shouldSuppressCommitForAbort(context)) {
                return;
            }
            await this.markOrphansForDeletion(orphans, context);
        } catch (error) {
            LogError(`PipelineProcessor: orphan reconciliation failed for '${working.Identity.Key}': ${messageOf(error)}`);
        }
    }

    /** Child items a re-extraction no longer produces, matched by URL. */
    private async orphanedItems(working: WorkingRecord, context: RecordProcessorContext): Promise<Orphan[]> {
        const existing = await RunView.FromMetadataProvider(context.Provider).RunView<{ ID: string; URL: string }>(
            {
                EntityName: 'MJ: Content Items',
                ExtraFilter: `${WhereEqual({ ParentID: working.Identity.RecordID })} AND (DeleteStatus IS NULL OR DeleteStatus <> 'Deleted')`,
                Fields: ['ID', 'URL'],
                ResultType: 'simple',
            },
            context.ContextUser,
        );
        if (!existing.Success) {
            return [];
        }
        const produced = new Set(working.Children.map((c) => c.Identity.EphemeralID));
        return existing.Results.filter((r) => !produced.has(r.URL)).map((r) => ({ Entity: 'MJ: Content Items' as const, ID: r.ID }));
    }

    /**
     * Every live chunk a re-segmentation replaced. Re-segmenting mints fresh chunks rather than overwriting
     * by position, so nothing that recorded chunk N ends up pointing at text it never saw. Chunks created at or
     * after this worker's own first chunk belong to a concurrent owner and are left alone.
     */
    private async supersededChunks(working: WorkingRecord, context: RecordProcessorContext): Promise<Orphan[]> {
        if (this.shouldSuppressCommitForAbort(context)) {
            return [];
        }
        const current = new Set(
            working.Children.map((c) => c.Identity.RecordID).filter((id): id is string => !!id).map(NormalizeUUID),
        );
        const live = await RunView.FromMetadataProvider(context.Provider).RunView<{ ID: string; __mj_CreatedAt?: Date | string }>(
            {
                EntityName: 'MJ: Content Item Chunks',
                ExtraFilter: WhereEqual({ ContentItemID: working.Identity.RecordID, DeleteStatus: null }),
                Fields: ['ID', '__mj_CreatedAt'],
                ResultType: 'simple',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!live.Success || this.shouldSuppressCommitForAbort(context)) {
            return [];
        }
        let minCurrentCreatedMs: number | null = null;
        for (const row of live.Results) {
            if (!current.has(NormalizeUUID(row.ID))) {
                continue;
            }
            const createdMs = timestampMs(row.__mj_CreatedAt);
            if (createdMs !== null && (minCurrentCreatedMs === null || createdMs < minCurrentCreatedMs)) {
                minCurrentCreatedMs = createdMs;
            }
        }
        return live.Results
            .filter((c) => {
                if (current.has(NormalizeUUID(c.ID))) {
                    return false;
                }
                if (minCurrentCreatedMs !== null) {
                    const createdMs = timestampMs(c.__mj_CreatedAt);
                    if (createdMs !== null && createdMs >= minCurrentCreatedMs) {
                        return false;
                    }
                }
                return true;
            })
            .map((c) => ({ Entity: 'MJ: Content Item Chunks' as const, ID: c.ID }));
    }

    /**
     * Marks the chunks this run created for deletion. For a run that lost ownership of the record: only the
     * chunks of the record's owner stay live. A failure is logged; it does not change the record's outcome.
     */
    private async withdrawOwnChunks(working: WorkingRecord, context: RecordProcessorContext): Promise<void> {
        const marker = new ContentPipelineDeleteMarker(context.Provider, context.ContextUser);
        for (const child of working.Children) {
            const id = child.Identity.RecordID;
            if (id && child.Entity === 'Content Item Chunk' && child.GetExtension<boolean>('Pipeline', 'createdByRun')) {
                try {
                    await marker.MarkForDeletion('MJ: Content Item Chunks', id);
                } catch (error) {
                    LogError(`PipelineProcessor: could not withdraw chunk '${id}': ${messageOf(error)}`);
                }
            }
            await this.withdrawOwnChunks(child, context);
        }
    }

    /**
     * What a child inherits. An item found under a source belongs to it; a record produced from a Content
     * Item is either a chunk (a slice of it, by ContentItemID) or a child item (a document it contained, by
     * ParentID) — the committer writes only the columns the child's entity has.
     */
    private childDefaults(working: WorkingRecord): Record<string, unknown> {
        if (working.Entity === 'Content Source') {
            return { ContentSourceID: working.Identity.RecordID };
        }
        return {
            ContentItemID: working.Identity.RecordID,
            ParentID: working.Identity.RecordID,
            ContentSourceID: working.GetExtension<string>('Pipeline', 'contentSourceID'),
        };
    }

    /** Every stage but Delete skips a record that is pending delete. */
    private isPendingDelete(working: WorkingRecord): boolean {
        if (this.stages.some((s) => s.StatusField === 'DeleteStatus')) {
            return false;
        }
        return working.GetExtension<string>('Pipeline', 'deleteStatus') === 'Pending';
    }

    /** A freshly produced record starts at the beginning of its own pipeline. */
    private childStatusField(child: WorkingRecord): string {
        return child.Entity === 'Content Item Chunk' ? 'TaggingStatus' : 'ExtractionStatus';
    }

    /**
     * Pending when it still needs its text; Complete when it was produced with it (an archive member —
     * re-fetching its URL would return the archive); Skipped when marked complete with nothing to read.
     */
    private childStatus(child: WorkingRecord): string {
        if (child.Entity === 'Content Item Chunk') {
            return 'Pending';
        }
        if (child.GetExtension<boolean>('Pipeline', 'childSkipped')) {
            return 'Skipped';
        }
        const text = child.Get('Text');
        if (typeof text === 'string' && text.length > 0) {
            return 'Complete';
        }
        return child.IsComplete ? 'Skipped' : 'Pending';
    }

    /**
     * The status to commit for the last stage, or `null` to leave it alone. A Retry leaves it alone: the record
     * stays ready for the stage, and its retry schedule decides when it runs again. Only a Fatal outcome is Failed.
     */
    private statusFor(outcome: StageOutcome, stage: BasePipelineStage = this.lastStage): string | null {
        switch (outcome.Status) {
            case 'Complete':
                return stage.CompleteStatus;
            case 'Skipped':
                return stage.StatusForOutcome('Skipped');
            case 'Retry':
                return null;
            default:
                return stage.StatusForOutcome('Failed');
        }
    }

    /**
     * One {@link AccessResolver} per run, built lazily so a run that never asks for access never
     * constructs one. Every stage in the run shares it, so a session opened by Discover is reused by
     * Extract rather than opened a second time.
     */
    private access(context: RecordProcessorContext): AccessResolver {
        this._access ??= new AccessResolver(
            context.Provider,
            context.ContextUser,
            new ContentSourceConfigurationResolver(context.Provider, context.ContextUser),
            this.runConfiguration,
        );
        return this._access;
    }
    private _access: AccessResolver | null = null;

    /** Build the per-record context a stage sees. */
    private buildContext(
        stage: BasePipelineStage,
        context: RecordProcessorContext,
        key: string,
        signal: AbortSignal,
        configurationOverride?: Record<string, unknown>,
    ): StageContext {
        const logger: StageLogger = {
            Info: (message) => LogStatus(`[${stage.Name}] ${message}`),
            Warning: (message) => LogStatus(`[${stage.Name}] WARNING: ${message}`),
            Error: (message) => LogError(`[${stage.Name}] ${message}`),
        };
        return {
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            Configuration: configurationOverride ?? this.runConfiguration,
            IsTest: this.config.IsTest,
            Signal: signal,
            ReportProgress: (message: string) => {
                this.progress?.ReportProgress(key, message);
                context.ReportProgress?.({ Message: message });
            },
            Log: logger,
            ResolveAccess: (contentSourceID: string) => this.access(context).Artifact(contentSourceID, DEFAULT_ACCESS_ROLE),
        };
    }

    /** A bare `Error` is fatal: a stage that never said its failure is worth retrying is not retried on a guess. */
    private classify(error: unknown): StageOutcome {
        if (error instanceof TransientStageError) {
            return Outcome.Retry(error.message);
        }
        if (error instanceof FatalStageError) {
            return Outcome.Fatal(error.message);
        }
        return Outcome.Fatal(messageOf(error));
    }

    private toRecordResult(
        outcome: StageOutcome,
        started: number,
        committed: string[] | null,
        childrenCommitted = 0,
        childrenProduced = 0,
    ): RecordResult {
        const status = outcome.Status === 'Complete' ? 'Succeeded' : outcome.Status === 'Skipped' ? 'Skipped' : 'Failed';
        const failureKind =
            status === 'Failed'
                ? outcome.Status === 'Retry'
                    ? ('Transient' as const)
                    : ('Fatal' as const)
                : undefined;
        return {
            Status: status,
            DurationMs: Date.now() - started,
            AttemptCount: 1,
            ...(failureKind ? { FailureKind: failureKind } : {}),
            ErrorMessage: status === 'Failed' ? (outcome.Message ?? undefined) : undefined,
            ResultPayload: {
                Stage: this.lastStage.Name,
                Stages: this.stages.map((s) => s.Name),
                Outcome: outcome.Status,
                IsTransient: outcome.IsTransient,
                IsTest: this.config.IsTest,
                CommittedColumns: committed,
                ChildrenProduced: childrenProduced,
                ChildrenCommitted: childrenCommitted,
                Message: outcome.Message,
            },
        };
    }
}

interface Orphan {
    Entity: 'MJ: Content Items' | 'MJ: Content Item Chunks';
    ID: string;
}

function reasonOf(signal: AbortSignal | undefined): string {
    const reason: unknown = signal?.reason;
    return reason instanceof Error ? reason.message : reason != null ? String(reason) : 'stop signal';
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function timestampMs(value: Date | string | undefined): number | null {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.getTime();
    }
    if (typeof value === 'string' && value.length > 0) {
        const parsed = new Date(value).getTime();
        return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
}
