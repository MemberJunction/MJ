import type { DatabaseProviderBase, UserInfo, IMetadataProvider } from '@memberjunction/core';
import { LogError, Metadata, RunView } from '@memberjunction/core';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';
import type {
    MJCompanyIntegrationEntity,
    MJIntegrationObjectEntity,
    MJIntegrationObjectFieldEntity,
} from '@memberjunction/core-entities';
import {
    IntegrationProgressEmitter,
    type IntegrationRunManifest,
} from '@memberjunction/integration-progress-artifacts';
import {
    SoftPKClassifier,
    type LLMOneShotCallback,
} from '@memberjunction/integration-pk-classifier';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { BaseIntegrationConnector, type ExternalObjectSchema, type ExternalFieldSchema } from './BaseIntegrationConnector.js';
import { BuildCatalogWriter, ResolveCatalogSource } from './CatalogSource.js';
import {
    FIELD_ROW_BUDGET,
    LoadCatalogScope,
    RefreshCatalogScope,
    ReleaseTransientCatalogObjects,
    RunInCatalogScope,
    WarmCatalogObjects,
    type WarmCatalogObjectsResult,
} from './CatalogScope.js';
import { IntegrationSchemaSync, type PersistSchemaOptions, type PersistSchemaResult } from './IntegrationSchemaSync.js';
import type { IntrospectSchemaOptions, SourceObjectInfo, SourceSchemaInfo } from './types.js';
import { MergeDeclaredWithSample } from './DeclaredSampleMerge.js';
import { DescribePersistCounts } from './SchemaPersistCounts.js';
import { getHeapStatistics } from 'node:v8';
import { totalmem } from 'node:os';

/**
 * Has the heap reached the point where a long stage must stop taking on new work?
 *
 * Pure, so the boundary is testable without arranging real memory pressure — the same reason the
 * overlay deciders in IntegrationSchemaSync are pure.
 *
 * A limit of zero means V8 did not report a ceiling. That must read as "do not stop": a missing
 * reading is not evidence of pressure, and treating it as pressure would halt sampling everywhere
 * the statistic is unavailable.
 *
 * `minHeadroomBytes` (default 0 = off) also stops when no more than that many bytes remain below
 * the limit. A heap caller needs it; see {@link HEAP_STOP_MIN_HEADROOM_BYTES}. An RSS caller (limit
 * = the box) does not pass it.
 */
export function ShouldStopSamplingForHeap(
    usedBytes: number,
    limitBytes: number,
    stopFraction: number,
    minHeadroomBytes = 0,
): boolean {
    if (!(limitBytes > 0) || !(stopFraction > 0)) return false;
    if (usedBytes / limitBytes >= stopFraction) return true;
    return minHeadroomBytes > 0 && limitBytes - usedBytes <= minHeadroomBytes;
}

/**
 * The absolute headroom a HEAP reading must keep, beside its fraction.
 *
 * A fraction of `heap_size_limit` alone cannot fire on a small heap. That limit includes a fixed
 * young-generation reserve (192 MB on Node 20-24, constant across `--max-old-space-size` values)
 * which live data can never occupy: V8 aborts when the OLD space fills, i.e. at
 * `heap_size_limit - reserve`. At 0.92 the fractional stop sits ABOVE that line for every old space
 * under ~2.4 GB (1 GB: 95 MB above; 2 GB: 13 MB above; the ~2 GB ceiling a 4 GB box gets: 16 MB
 * above), so on such a box the gate could not fire before the abort it exists to prevent. Measured
 * 2026-09-24 on 888 objects / 97k fields: with the heap pre-filled to 92% of a 4 GB limit the gate
 * stopped after 25 objects; the same fill at a 1 GB limit aborted V8 before the stage ran.
 *
 * 320 MB is the reserve plus 128 MB of old space. Above ~4 GB the 8% margin already exceeds it, so
 * large workspaces are unaffected.
 */
export const HEAP_STOP_MIN_HEADROOM_BYTES = 320 * 1024 * 1024;

/** One reading of the two numbers the two memory ceilings are measured against. */
export interface MemorySample {
    /** V8 heap in use, bytes. */
    HeapUsed: number;
    /** V8's heap ceiling (`--max-old-space-size`), bytes; 0 when unknown. */
    HeapLimit: number;
    /** Resident set of this process, bytes. */
    RSS: number;
    /** Physical memory of the box, bytes; 0 when unknown. */
    TotalMemory: number;
}

/** The live reading. Cheap enough per object: counters V8 and the OS already maintain. */
export function ReadMemorySample(): MemorySample {
    const heap = getHeapStatistics();
    return {
        HeapUsed: heap.used_heap_size,
        HeapLimit: heap.heap_size_limit,
        RSS: process.memoryUsage().rss,
        TotalMemory: totalmem(),
    };
}

/**
 * Stop when EITHER ceiling is close. The heap gate alone cannot save a process the kernel kills:
 * the kernel measures resident memory against the box, V8 measures the heap against its own
 * limit, and the two diverge — parsed response bodies, driver buffers and heap fragmentation all
 * sit in RSS outside the live heap, so RSS runs well above it under load. Observed 2026-09-18 and
 * 2026-09-21 on a 15.7 GB box: node killed at 15.3 GB and 15.6 GB anon-RSS mid-discovery while
 * the heap was still under its ceiling, so the heap gate never fired. An unknown reading (a
 * limit or a box size of 0) is not evidence of pressure, as for the heap.
 *
 * `heapMinHeadroomBytes` applies to the HEAP reading only (see
 * {@link HEAP_STOP_MIN_HEADROOM_BYTES}); resident memory is judged against the whole box, where a
 * fraction is the right measure.
 */
export function ShouldStopForMemory(
    sample: MemorySample,
    heapStopFraction: number,
    rssStopFraction: number,
    heapMinHeadroomBytes = 0,
): boolean {
    return ShouldStopSamplingForHeap(sample.HeapUsed, sample.HeapLimit, heapStopFraction, heapMinHeadroomBytes)
        || ShouldStopSamplingForHeap(sample.RSS, sample.TotalMemory, rssStopFraction);
}

/** The run-deadline race `runInternal` wraps each stage in. */
type StageDeadline = <T>(stage: string, work: Promise<T>) => Promise<T>;

/**
 * Idempotent release handle owned by the pipeline's ConnectionTest wait so transient catalog pins
 * are released exactly once whether ConnectionTest settles normally, hits a timeout/deadline, or
 * finishes warming after the wait has already ended.
 */
interface ConnectionTestWarmHandle {
    readonly Signal: AbortSignal;
    readonly IsReleased: boolean;
    Track(warmed: WarmCatalogObjectsResult): void;
    Release(): void;
}

/** A persist result with nothing in it yet — the accumulator a streaming persist sums into. */
function emptyPersistResult(): PersistSchemaResult {
    return {
        ObjectsCreated: 0,
        ObjectsUpdated: 0,
        FieldsCreated: 0,
        FieldsUpdated: 0,
        ObjectMergeLog: [],
        FieldMergeLog: [],
        ObjectsDeactivated: [],
        FieldsDeactivated: [],
    };
}

/**
 * The first-discovery result once the healing pass has re-persisted the objects it sampled.
 *
 * Not a sum: the heal re-persists objects the first pass CREATED, so adding its counts would report
 * them a second time, as updates. The first pass's object and field counts stand; what the heal adds
 * is its provenance (the merge logs, now carrying the sampled evidence) and any field that sampling
 * found and the declaration did not. It is scoped and never authoritative, so it retires nothing.
 */
export function MergeHealedPersistResult(first: PersistSchemaResult, heal: PersistSchemaResult): PersistSchemaResult {
    return {
        ...first,
        FieldsCreated: first.FieldsCreated + heal.FieldsCreated,
        ObjectMergeLog: [...first.ObjectMergeLog, ...heal.ObjectMergeLog],
        FieldMergeLog: [...first.FieldMergeLog, ...heal.FieldMergeLog],
        ObjectsDeactivated: [...first.ObjectsDeactivated],
        FieldsDeactivated: [...first.FieldsDeactivated],
    };
}

/** Folds one per-object persist into the streaming total. */
function addPersistResult(total: PersistSchemaResult, part: PersistSchemaResult): void {
    total.ObjectsCreated += part.ObjectsCreated;
    total.ObjectsUpdated += part.ObjectsUpdated;
    total.FieldsCreated += part.FieldsCreated;
    total.FieldsUpdated += part.FieldsUpdated;
    total.ObjectMergeLog.push(...part.ObjectMergeLog);
    total.FieldMergeLog.push(...part.FieldMergeLog);
    total.ObjectsDeactivated.push(...part.ObjectsDeactivated);
    total.FieldsDeactivated.push(...part.FieldsDeactivated);
}

/**
 * A name-only object for the final pass of a streamed persist, which exists to tell the absent-
 * object retirement which objects the source still has. It must carry NO opinion: the persist
 * overlay treats any non-empty label or description as the source's, so a stub labelled with its
 * own name would overwrite every stored DisplayName with the raw object name. An empty label is
 * silence to the overlay, and a row that is somehow new still gets its name as display name.
 */
function nameStub(externalName: string): SourceObjectInfo {
    return { ExternalName: externalName, ExternalLabel: '', Fields: [], PrimaryKeyFields: [], Relationships: [] };
}

/**
 * Runs the work it is handed one item at a time, in arrival order, however many callers hand work
 * in at once. A failure belongs to the caller that handed it in; it never stalls the next one.
 */
function serialQueue(): <T>(work: () => Promise<T>) => Promise<T> {
    let tail: Promise<void> = Promise.resolve();
    return <T>(work: () => Promise<T>): Promise<T> => {
        const run = tail.then(work);
        tail = run.then(() => undefined, () => undefined);
        return run;
    };
}

/** How many field names a `pk.classifier.result` event carries — enough to read, bounded for a wide object. */
const PK_VERDICT_FIELD_NAMES = 12;

/** Options for the creation/refresh pipeline run. */
export interface ConnectorCreationPipelineOptions {
    /** The connector instance to drive (already constructed by caller). */
    Connector: BaseIntegrationConnector;
    /** CompanyIntegration row to authenticate with. */
    CompanyIntegration: MJCompanyIntegrationEntity;
    /** User context for all entity operations. */
    ContextUser: UserInfo;
    /** Optional metadata provider override (multi-provider scenarios). */
    Provider?: IMetadataProvider;
    /** Optional subset filter — limits introspection to a named set of objects. */
    IntrospectOptions?: IntrospectSchemaOptions;
    /** Optional vendor-wide PK convention hint (e.g. "id" for HubSpot). */
    UniversalPKConvention?: string;
    /** Optional one-shot LLM callback for the PK classifier's last-resort step. */
    LLMInference?: LLMOneShotCallback;
    /** Optional pre-fetched sample rows per object for statistical PK detection. */
    SampleRowsByObject?: Record<string, Array<Record<string, unknown>>>;
    /**
     * Directory for structured progress artifacts. Defaults to
     * `<cwd>/logs/integration-runs`. Each run gets its own `<runID>/` subdir
     * containing manifest.json, progress.jsonl, result.json.
     */
    ArtifactRootDir?: string;
    /** Mirror progress to console (default false). */
    ConsoleMirror?: boolean;
    /**
     * Optional explicit runID. When omitted, generated as `connector-<ts>-<rand>`.
     * Supply your own when resuming a previously-killed run.
     */
    RunID?: string;
    /** Trigger reason recorded in the manifest. */
    TriggerType?: 'Manual' | 'Scheduled' | 'Webhook' | 'Pipeline' | 'Restart';
    /**
     * §7 — when true, this is a COMPREHENSIVE re-discovery: declared/discovered objects (and their
     * fields) ABSENT from this run are deactivated (Status='Disabled', never deleted; reversible on a
     * later rediscovery). Only set on a full-surface refresh — a scoped/partial discovery must leave it
     * false so it never disables what it didn't look at. Threaded to PersistDiscoveredSchema.
     */
    DeactivateAbsent?: boolean;
    /**
     * Hard ceiling for the WHOLE run. `0` disables it.
     *
     * Resolution order — explicit argument, then the connection's own
     * `Configuration.runDeadlineMs`, then `MJ_INTEGRATION_RUN_DEADLINE_MS`, then
     * {@link DEFAULT_RUN_DEADLINE_MS}. Every other discovery bound
     * (`discoveryTimeBudgetMs`, `discoveryBatchSize`, `discoveryMaxRecords`) is already settable per
     * connection; this one — the OUTERMOST bound, the only one that can fail a whole run — was not,
     * so the sole way to change it was editing the constant and redeploying. A 5-object connector and
     * an 888-object one are not the same workload and should not share a hardcoded ceiling.
     *
     * Every other budget in this system bounds something INSIDE a stage, and none of them can preempt
     * an `await` that never settles. A connector's `outOfTime()` is only checked BETWEEN requests; an
     * HTTP abort signal governs only its own request; the discovery sample budget is spent by the code
     * reading the stream. There is always one more layer able to stall — and when one does, this
     * pipeline waits on it forever.
     *
     * Forever is literal. `complete()` and `fail()` are the only writers of `result.json` and both sit
     * inside the try/catch around the stages, so a stage that never returns reaches neither. Since
     * `isInFlight` is computed as "result.json is absent", the run then reports itself running for the
     * rest of time: no client can learn otherwise and no retry clears it.
     *
     * Observed live 2026-08-12 three times on one connector: ConnectionTest completes in ~1s, Introspect
     * starts, and the event stream is flat for ten minutes and counting — against a reference run that
     * finished the entire pipeline in 3m53s.
     *
     * This does NOT stop the stalled work; a promise is not cancellable, so it keeps running until the
     * process ends. It stops WAITING on it, so the run fails honestly, writes its artifact, and becomes
     * retryable. A reported failure you can act on beats silence you cannot.
     */
    RunDeadlineMs?: number;
    /**
     * Per-stage timeout (ms) for `ConnectionTest` (field warming + `Connector.TestConnection`),
     * applied independently of {@link RunDeadlineMs}.
     *
     * Resolution order: explicit argument → `CompanyIntegration.Configuration.connectionTestTimeoutMs`
     * → `MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS` → {@link DEFAULT_CONNECTION_TEST_TIMEOUT_MS}
     * (16min). Unlike `RunDeadlineMs`, `0` and non-positive values are ignored rather than disabling
     * the bound, because `ConnectionTest` may hold transient catalog pins while awaiting the
     * connector and must terminate well before `IN_FLIGHT_MAX_AGE_MS` (20min) permits a replacement
     * run.
     */
    ConnectionTestTimeoutMs?: number;
}

/** Outcome of a single pipeline invocation. */
export interface ConnectorCreationPipelineResult {
    RunID: string;
    Success: boolean;
    PersistResult?: PersistSchemaResult;
    PKVerdicts: Array<{
        ObjectName: string;
        Confident: boolean;
        Nominee?: string;
        Confidence: number;
        Strategy: string;
        Reason: string;
    }>;
    /** Objects that ended the run with no PK — these won't be entity-generated. */
    UnresolvedObjects: string[];
    /** Manifest used to identify the run on disk (for resumption tools). */
    Manifest: IntegrationRunManifest;
    /** Final fail reason if Success=false. */
    FailureMessage?: string;
}

/**
 * The unified pipeline that drives connector creation / refresh end-to-end:
 *
 *   1. ConnectionTest stage  — verifies credentials before any heavy work
 *   2. Introspect stage      — parallel describe via the connector
 *   3. Persist stage         — bounded-concurrency upsert with overlay precedence
 *   4. PKClassify stage      — soft PK classifier on objects still missing a PK
 *
 * Every stage emits structured events through IntegrationProgressEmitter so the
 * stream is identical regardless of vendor. Stages also emit checkpoint events
 * carrying enough resumableState that the orchestrator can pick up from a kill
 * or container restart without re-running prior stages.
 *
 * The pipeline does NOT generate MJ entities itself — that gate (D7) lives in
 * the CodeGen metadata layer: rows without a PK are simply not promoted to
 * `__mj.Entity`. The pipeline emits `entity.skipped-no-pk` events for visibility.
 */
export class IntegrationConnectorCreationPipeline {
    /**
     * In-flight runs by CompanyIntegrationID — coalesces a concurrent duplicate onto the same promise.
     *
     * Carries `at` because the entry is removed in a `finally`, which only fires when the promise
     * SETTLES. A run that hangs therefore owns this slot forever, and every later refresh for that
     * connector takes the `if (inFlight) return inFlight` path and attaches to a promise that will
     * never resolve. No new run starts, no run.start is emitted, nothing reaches the workspace log —
     * from outside the request simply vanishes, and the connector is unrefreshable until the process
     * restarts.
     *
     * That is the whole explanation for behaviour that looked random for two days: a fresh process
     * discovers in ~4 minutes; one hang poisons the slot; every attempt after it hangs; a restart
     * clears the map and it "works again" until the next hang. Observed live 2026-08-12 — a run stuck
     * at EventCount 5 with healthy runs on either side of it.
     *
     * Coalescing is right for concurrent callers, but it is only SAFE if runs terminate, and nothing
     * guarantees that. So the entry expires: past {@link IN_FLIGHT_MAX_AGE_MS} a caller stops trusting
     * it and runs fresh. That does not stop the stalled work (a promise is not cancellable) — it stops
     * one hang from costing every future attempt.
     */
    private static readonly inFlightRuns = new Map<string, { promise: Promise<ConnectorCreationPipelineResult>; at: number }>();
    /**
     * How long a coalescing entry may be trusted before a new caller runs fresh instead of joining it.
     *
     * Generous on purpose: a legitimate large discovery must still coalesce, and re-running one is
     * expensive. This is not a run deadline — it bounds how long ONE hang can hijack other people's
     * requests, nothing more.
     */
    private static readonly IN_FLIGHT_MAX_AGE_MS = 20 * 60_000;
    /**
     * Default whole-run ceiling, deliberately enormous: it exists ONLY to release a run that has hung
     * forever, never to bound work that is merely big. At 45 minutes it did the latter — an 888-object
     * catalog was failed at object 336, and because the failure precedes Persist, everything
     * introspected up to then was discarded. A connection that wants a tighter bound sets
     * `Configuration.runDeadlineMs`; the environment can set `MJ_INTEGRATION_RUN_DEADLINE_MS`.
     */
    private static readonly DEFAULT_RUN_DEADLINE_MS = 12 * 60 * 60_000;
    /**
     * Default per-stage ceiling for `ConnectionTest` (16min), independent of `RunDeadlineMs`
     * (default 12h, or disabled when `RunDeadlineMs = 0`). Generous enough to accommodate
     * cold-start field warming plus slow-but-healthy handshakes such as resuming a suspended
     * cloud data warehouse (e.g., Databricks SQL warehouse auto-resume uses a 15-minute SDK
     * retry budget), while still firing below `IN_FLIGHT_MAX_AGE_MS` (20min) so a truly hung
     * `TestConnection` fails and releases any transient catalog pins before a replacement run
     * can evict the in-flight slot. Overridable via `ConnectionTestTimeoutMs`,
     * `CompanyIntegration.Configuration.connectionTestTimeoutMs`, or
     * `MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS`.
     */
    private static readonly DEFAULT_CONNECTION_TEST_TIMEOUT_MS = 16 * 60_000; // 16min default bound: covers 15min warehouse auto-resume + warming, below IN_FLIGHT_MAX_AGE_MS (20min)

    /** Formats a millisecond duration as whole minutes (>=60s) or seconds (<60s) for error messages. */
    private static formatDurationLabel(ms: number): string {
        return ms >= 60_000
            ? `${Math.round(ms / 60_000)}min`
            : `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1)}s`;
    }

    /**
     * Resolves the per-stage `ConnectionTest` timeout: explicit `opts.ConnectionTestTimeoutMs`
     * → `CompanyIntegration.Configuration.connectionTestTimeoutMs` →
     * `MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS` → {@link DEFAULT_CONNECTION_TEST_TIMEOUT_MS}.
     *
     * Unlike `RunDeadlineMs`, `0` is NOT accepted as "disabled": `ConnectionTest` holds transient
     * catalog pins, so an unbounded wait would leak those pins until process restart. Non-positive,
     * non-finite, or malformed values fall through to the next source.
     */
    private static resolveConnectionTestTimeoutMs(opts: ConnectorCreationPipelineOptions): number {
        const valid = (v: unknown): number | undefined =>
            typeof v === 'number' && Number.isFinite(v) && Math.floor(v) > 0 ? Math.floor(v) : undefined;

        const explicit = valid(opts.ConnectionTestTimeoutMs);
        if (explicit != null) return explicit;

        let fromConfig: number | undefined;
        try {
            const raw = opts.CompanyIntegration?.Configuration;
            if (raw) fromConfig = valid((JSON.parse(raw) as Record<string, unknown>).connectionTestTimeoutMs);
        } catch { /* malformed Configuration → fall through to env/default */ }
        if (fromConfig != null) return fromConfig;

        const rawEnv = process.env.MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS?.trim();
        const fromEnv = rawEnv ? valid(Number(rawEnv)) : undefined;
        if (fromEnv != null) return fromEnv;

        return IntegrationConnectorCreationPipeline.DEFAULT_CONNECTION_TEST_TIMEOUT_MS;
    }

    /**
     * Creates an idempotent release handle for one `ConnectionTest` invocation.
     *
     * Calling `Release()` aborts any in-flight warm and calls `ReleaseTransientCatalogObjects`
     * exactly once; a late `Track()` call after `Release()` releases immediately, and a late
     * second `Release()` (e.g. when a hung `TestConnection` eventually settles) is a no-op so
     * another caller's pin cannot be decremented.
     */
    private static createConnectionTestWarmHandle(): ConnectionTestWarmHandle {
        const controller = new AbortController();
        let released = false;
        let tracked: WarmCatalogObjectsResult | null = null;
        return {
            get Signal(): AbortSignal {
                return controller.signal;
            },
            get IsReleased(): boolean {
                return released;
            },
            Track(warmed: WarmCatalogObjectsResult): void {
                if (warmed.Pinned.length === 0 && warmed.Loaded.length === 0) return;
                if (released) {
                    ReleaseTransientCatalogObjects(warmed);
                    return;
                }
                if (!tracked) {
                    tracked = { Pinned: [...warmed.Pinned], Loaded: [...warmed.Loaded] };
                } else {
                    tracked.Pinned.push(...warmed.Pinned);
                    tracked.Loaded.push(...warmed.Loaded);
                }
            },
            Release(): void {
                if (released) return;
                released = true;
                controller.abort();
                if (tracked) {
                    const toRelease = tracked;
                    tracked = null;
                    ReleaseTransientCatalogObjects(toRelease);
                }
            },
        };
    }

    /**
     * Resolves the whole-run ceiling: explicit argument → the connection's `Configuration.runDeadlineMs`
     * → `MJ_INTEGRATION_RUN_DEADLINE_MS` → {@link DEFAULT_RUN_DEADLINE_MS}.
     *
     * `0` is a MEANINGFUL value here (it disables the ceiling), which is why this does not reuse the
     * positive-only reader the inner discovery knobs share — that one treats 0 as absent and would make
     * "no ceiling" unexpressible. Negatives and non-numerics are rejected rather than honoured, so a
     * malformed Configuration falls through to the next source instead of disabling the one mechanism
     * that rescues a run stuck in-flight forever.
     */
    private static resolveRunDeadlineMs(opts: ConnectorCreationPipelineOptions): number {
        const valid = (v: unknown): number | undefined =>
            typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;

        const explicit = valid(opts.RunDeadlineMs);
        if (explicit != null) return explicit;

        let fromConfig: number | undefined;
        try {
            const raw = opts.CompanyIntegration?.Configuration;
            if (raw) fromConfig = valid((JSON.parse(raw) as Record<string, unknown>).runDeadlineMs);
        } catch { /* malformed Configuration → fall through to env/default */ }
        if (fromConfig != null) return fromConfig;

        const fromEnv = Number.parseInt(process.env.MJ_INTEGRATION_RUN_DEADLINE_MS ?? '', 10);
        if (Number.isFinite(fromEnv) && fromEnv >= 0) return fromEnv;

        return IntegrationConnectorCreationPipeline.DEFAULT_RUN_DEADLINE_MS;
    }
    /**
     * Heap fraction past which Introspect stops taking on NEW sampling work.
     *
     * Higher than a warning threshold on purpose. A warning exists to fire while there is still
     * room to act; this is the last exit before V8 gives up, and past it the next large allocation
     * is as likely to abort the process as to succeed. 0.92 leaves roughly the cost of one more
     * object's sample plus the persist that follows — enough to land what has already been
     * gathered, which is the entire point of stopping rather than being stopped.
     */
    private static readonly HEAP_STOP_FRACTION = 0.92;
    /**
     * Resident-set fraction of the box's memory past which the two long stages stop. Lower than
     * the heap fraction on purpose: the box is shared with everything else that runs on it, and
     * the kernel does not warn first. See ShouldStopForMemory.
     */
    private static readonly RSS_STOP_FRACTION = 0.80;
    /** Just-completed runs by CompanyIntegrationID — coalesces a *sequential* duplicate within the window. */
    private static readonly recentRuns = new Map<string, { result: ConnectorCreationPipelineResult; at: number }>();
    /** Default coalesce window (ms) when the env override is unset/invalid. */
    private static readonly DEFAULT_COALESCE_WINDOW_MS = 5000;

    /**
     * How long a just-completed run is reused for a duplicate invocation of the SAME CompanyIntegration.
     * Sized only to absorb the create-time double-fire (the `IsActive` Save-hook runs the pipeline, then
     * `IntegrationCreateConnection` calls it again milliseconds later) — short enough that a genuine,
     * later operator-initiated re-refresh always runs fresh. Override via the
     * `MJ_CONNECTOR_PIPELINE_COALESCE_WINDOW_MS` env var (a positive integer of milliseconds; set 0/unset
     * to use the default). Env-based, matching the RSU env-var convention (RSU_WORK_DIR, etc.).
     */
    private static get COALESCE_WINDOW_MS(): number {
        const override = Number(process.env.MJ_CONNECTOR_PIPELINE_COALESCE_WINDOW_MS);
        return Number.isFinite(override) && override > 0 ? override : IntegrationConnectorCreationPipeline.DEFAULT_COALESCE_WINDOW_MS;
    }

    /**
     * Public entry. De-dups the known create-time double-invocation: the connection's `IsActive`
     * false→true Save fires the entity-server hook (which runs this pipeline WITH LLM PK inference),
     * and the create resolver then calls it again. Both converge here, so we run the pipeline ONCE
     * per CompanyIntegration and hand both callers the same result — no double introspect/persist/
     * classify, no double live API calls, and the resolver still gets a real summary. A legitimate
     * re-refresh later (outside the window) runs fresh.
     *
     * COALESCING vs. A CALLER-SUPPLIED `RunID`. A coalesced call never reaches `runInternal`, so
     * `opts.RunID` is not the ID of the run that served it. That is fine for a caller who awaits the
     * result (it gets the real `RunID` back), but NOT for a caller that already handed `opts.RunID` to
     * a client as "the run to tail" — for that client, the ID would resolve to a run directory that
     * never gets created, and `IntegrationTailRunEvents` would answer "Run not found" forever, which
     * is indistinguishable from "the run hasn't opened its stream yet". So whenever a caller supplied
     * a `RunID` and coalescing served a different run, we publish a terminal ALIAS run under the
     * requested ID pointing at the run that actually did the work. See {@link honourRequestedRunID}.
     *
     * CATALOG SCOPE. Every read a discovery makes — the connector's GetCachedObject/GetCachedFields during
     * sampling, the dependency graph, the excluded-field resolution — happens with THIS connection
     * in catalog scope. Scope-aware getters answer from the connection's own rows once it has any
     * and fall back to the shared declared rows until then, so a first discovery still sees the
     * connector's declared floor and a re-discovery sees what this connection found last time,
     * not what some other connection of the same connector found.
     */
    public async Run(opts: ConnectorCreationPipelineOptions): Promise<ConnectorCreationPipelineResult> {
        // Entered SYNCHRONOUSLY. The de-dup below registers this run before the caller's next
        // statement, which is what lets a concurrent duplicate find it; awaiting the catalog load
        // first would open a window in which both callers start a run. The connection's catalog is
        // loaded inside the run instead (runInternal), where a failed read is a failed run.
        return RunInCatalogScope(opts.CompanyIntegration?.ID ?? '', () => this.runWithDedup(opts));
    }

    private async runWithDedup(opts: ConnectorCreationPipelineOptions): Promise<ConnectorCreationPipelineResult> {
        const ciID = opts.CompanyIntegration?.ID;
        if (!ciID) return this.runInternal(opts); // no key to de-dup on — run directly

        const cls = IntegrationConnectorCreationPipeline;
        const inFlight = cls.inFlightRuns.get(ciID);
        if (inFlight) {
            if (Date.now() - inFlight.at < cls.IN_FLIGHT_MAX_AGE_MS) {
                // A concurrent run is already going — share it, but THROUGH honourRequestedRunID so a
                // caller that supplied its own RunID still gets that ID published as a tailable alias.
                // Returning `inFlight.promise` directly (as this branch did before the rebase) discards
                // the requested ID, which is exactly the defect #3354 fixed: the client polls a run
                // directory that is never created and reads "Run not found" forever, indistinguishable
                // from "hasn't started yet".
                return this.honourRequestedRunID(opts, await inFlight.promise);
            }
            // Too old to be believed. Evicted rather than awaited: joining it is how one hang made a
            // connector permanently unrefreshable. The stalled work carries on unattended — nothing
            // here can cancel it — but this caller gets a real run instead of inheriting the stall.
            LogError(
                `[ConnectorCreationPipeline] Discarding an in-flight run for ${ciID} that has not settled in ` +
                `${Math.round((Date.now() - inFlight.at) / 60000)}min — starting a fresh run. The previous run is ` +
                `stuck and will never terminate; its artifact stays in-flight until the workspace restarts.`
            );
            cls.inFlightRuns.delete(ciID);
        }

        cls.pruneRecentRuns();
        const recent = cls.recentRuns.get(ciID);
        if (recent) return this.honourRequestedRunID(opts, recent.result); // just completed — reuse it

        const promise = this.runInternal(opts);
        cls.inFlightRuns.set(ciID, { promise, at: Date.now() });
        try {
            const result = await promise;
            cls.recentRuns.set(ciID, { result, at: Date.now() });
            return result;
        } finally {
            // Only clear the slot if it is still OURS. An eviction above may have handed it to a newer
            // run; deleting blindly would drop that entry and let a third caller start yet another
            // duplicate.
            if (cls.inFlightRuns.get(ciID)?.promise === promise) {
                cls.inFlightRuns.delete(ciID);
            }
        }
    }

    /**
     * Keeps a caller-supplied `opts.RunID` tailable even when coalescing served the call from a
     * DIFFERENT run.
     *
     * Why this exists: `IntegrationCreateConnection`/`IntegrationUpdateConnection` can launch the
     * refresh detached — they mint a run ID, hand it to the client as "tail this", and only then call
     * `Run()`. On create, the connection's `IsActive` false→true Save has ALREADY awaited a full
     * pipeline run for the same CompanyIntegration (MJCompanyIntegrationEntityServer), so the
     * resolver's call lands inside the coalesce window every time. Without this, the minted ID names
     * a run directory that is never created: the detached promise RESOLVES (so the launcher's
     * rejection handler never fires) and the client polls `IntegrationTailRunEvents` forever on
     * `Run '<id>' not found`, which reads exactly like "not started yet".
     *
     * So: publish a real, terminal, one-stage run under the requested ID whose events name the run
     * that actually did the work. The tail resolves, carries the served run's outcome, and
     * `data.servedByRunID` lets a client hop to the full stream. The returned result is the served
     * run unchanged — a caller that awaits still gets the true `RunID`.
     */
    private async honourRequestedRunID(
        opts: ConnectorCreationPipelineOptions,
        served: ConnectorCreationPipelineResult
    ): Promise<ConnectorCreationPipelineResult> {
        const requested = opts.RunID;
        if (!requested || requested === served.RunID) return served;
        await this.publishCoalescedAlias(requested, opts, served);
        return served;
    }

    /**
     * Writes the alias run described in {@link honourRequestedRunID}. Best-effort: an artifact-write
     * failure must never turn a schema refresh that genuinely succeeded into a thrown error, so this
     * only logs. The alias mirrors the served run's success/failure so a client tailing it cannot
     * read a failed refresh as a clean one.
     */
    private async publishCoalescedAlias(
        requestedRunID: string,
        opts: ConnectorCreationPipelineOptions,
        served: ConnectorCreationPipelineResult
    ): Promise<void> {
        try {
            const emitter = new IntegrationProgressEmitter({
                runID: requestedRunID,
                runKind: 'ConnectorCreation',
                integrationID: opts.CompanyIntegration.IntegrationID,
                companyIntegrationID: opts.CompanyIntegration.ID,
                triggerType: opts.TriggerType ?? 'Pipeline',
                startedAt: new Date().toISOString(),
                expectedStages: ['Coalesced'],
                context: { servedByRunID: served.RunID, coalesced: true },
            }, { rootDir: opts.ArtifactRootDir, consoleMirror: opts.ConsoleMirror });

            const pointer = `A schema refresh for this connection was already running (or had just ` +
                `completed), so this request was served by run ${served.RunID} instead of starting a ` +
                `second live introspect. Tail that run for the full event stream.`;
            emitter.runStart(pointer);
            emitter.stageComplete('Coalesced', { processed: 1, succeeded: served.Success ? 1 : 0 });

            if (served.Success) {
                const p = served.PersistResult;
                await emitter.complete(
                    `${pointer} Outcome: ${DescribePersistCounts(p)}, ` +
                    `${served.UnresolvedObjects.length} unresolved PKs.`
                );
            } else {
                emitter.stageError('Coalesced', served.FailureMessage ?? 'no reason reported', {
                    code: 'coalesced-run-failed',
                    servedByRunID: served.RunID,
                });
                await emitter.fail(
                    `${pointer} That run FAILED: ${served.FailureMessage ?? 'no reason reported'}`,
                    'coalesced-run-failed'
                );
            }
            await emitter.flush();
        } catch (err) {
            console.warn(
                `[IntegrationConnectorCreationPipeline] Could not publish coalesced-run alias ` +
                `${requestedRunID} → ${served.RunID}: ${err instanceof Error ? err.message : String(err)}`
            );
        }
    }

    /** Drops recent-run entries older than the coalesce window so the map stays bounded. */
    private static pruneRecentRuns(): void {
        const now = Date.now();
        for (const [key, entry] of IntegrationConnectorCreationPipeline.recentRuns) {
            if (now - entry.at >= IntegrationConnectorCreationPipeline.COALESCE_WINDOW_MS) {
                IntegrationConnectorCreationPipeline.recentRuns.delete(key);
            }
        }
    }

    private async runInternal(opts: ConnectorCreationPipelineOptions): Promise<ConnectorCreationPipelineResult> {
        const runID = opts.RunID ?? IntegrationProgressEmitter.newRunID('connector');
        const manifest: IntegrationRunManifest = {
            runID,
            runKind: 'ConnectorCreation',
            integrationID: opts.CompanyIntegration.IntegrationID,
            companyIntegrationID: opts.CompanyIntegration.ID,
            triggerType: opts.TriggerType ?? 'Pipeline',
            startedAt: new Date().toISOString(),
            expectedStages: ['ConnectionTest', 'Introspect', 'Persist', 'PKClassify'],
            context: {
                connectorClass: opts.Connector.constructor.name,
                integrationName: opts.CompanyIntegration.Integration ?? null,
            },
        };
        const emitter = new IntegrationProgressEmitter(manifest, {
            rootDir: opts.ArtifactRootDir,
            consoleMirror: opts.ConsoleMirror,
        });
        const startedMs = Date.now();
        emitter.runStart(`Connector creation pipeline started for ${opts.CompanyIntegration.Integration ?? '(integration)'} run=${runID}`);

        // THE RUN MUST END. Raced rather than awaited: a stage that never settles cannot be cancelled,
        // but it can be stopped being waited on — which is the difference between a run that fails and
        // one that is in-flight forever. See RunDeadlineMs.
        const deadlineMs = IntegrationConnectorCreationPipeline.resolveRunDeadlineMs(opts);
        // The ceiling is configurable and a caller (or a connection) may set seconds — in
        // which case rounding to minutes reported the failure as a "deadline of 0min", which reads as
        // a bug in the pipeline rather than the limit the caller actually asked for.
        const deadlineLabel = IntegrationConnectorCreationPipeline.formatDurationLabel(deadlineMs);
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
        const withDeadline = async <T>(stage: string, work: Promise<T>): Promise<T> => {
            if (deadlineMs <= 0) return work;
            const remaining = deadlineMs - (Date.now() - startedMs);
            if (remaining <= 0) {
                throw new Error(`Run deadline of ${deadlineLabel} exceeded before stage "${stage}" could start.`);
            }
            return Promise.race([
                work,
                new Promise<never>((_, reject) => {
                    deadlineTimer = setTimeout(
                        () => reject(new Error(
                            `Stage "${stage}" did not finish within the run deadline of ` +
                            `${deadlineLabel}. The work may still be running on this ` +
                            `process — it cannot be cancelled — but the run is being failed so it stops ` +
                            `reporting itself in-flight and can be retried.`)),
                        remaining,
                    );
                    // Never hold the process open for a deadline nobody is waiting on.
                    (deadlineTimer as unknown as { unref?: () => void }).unref?.();
                }),
            ]).finally(() => { if (deadlineTimer) clearTimeout(deadlineTimer); }) as Promise<T>;
        };

        try {
            // The connection's own catalog is no longer resident (MJ-RUN-43): load its objects and
            // dependency edges into the scope before any stage reads them synchronously.
            await LoadCatalogScope(opts.CompanyIntegration.ID, opts.ContextUser);
            await this.runBoundedConnectionTest(emitter, opts, withDeadline);
            // Introspect + Persist as ONE traversal of the source when the connector can stream;
            // the old whole-schema persist when it cannot. See streamIntrospectAndPersist.
            let persistResult = await this.streamIntrospectAndPersist(emitter, opts, withDeadline);

            // MJ-DISC-16 — heal first-discovery sampling in the SAME run.
            //
            // The Introspect above could not sample any net-new object: sampling reads the catalog,
            // and those rows only came into existence in the Persist that follows it. So a
            // brand-new object lands with the widths its catalog DESCRIPTION claims and no evidence
            // from actual records — and at sync, values longer than the guess are dropped. From the
            // outside that is indistinguishable from a clean discovery.
            //
            // Their rows exist now. Refresh the engine's catalog cache and run one more
            // Introspect+Persist, which this time can sample them. Verified live 2026-09-07: a
            // manual second refresh sampled all 258 custom types cleanly.
            //
            // Scoped to the objects that went unsampled. Re-running the whole source would double a
            // large connector's time and API calls for a handful of objects, inside the same run
            // deadline PKClassify still needs. A scoped introspection is never authoritative, and
            // DeactivateAbsent is off, so the heal cannot retire anything the first pass kept.
            //
            // Non-fatal by design — a failed heal leaves exactly the state we already had, and
            // failing the whole discovery over it would be worse than the guessed widths. So it is
            // a warning, which never fails the run, not a stage error.
            const unsampled = [...(this._firstDiscoveryFallbacks ?? [])];
            if (unsampled.length > 0) {
                try {
                    emitter.stageStart('Introspect', `${unsampled.length} first-discovered object(s) were persisted without sampling — sampling them now`);
                    await IntegrationEngineBase.Instance.RefreshCatalog(opts.ContextUser);
                    // The new rows are this connection's own, and those live in the catalog scope, not
                    // in the engine's shared arrays (MJ-RUN-43). The scope was loaded before Persist
                    // wrote them, so re-read it too, or the second pass samples the same empty
                    // catalog as the first (MJ-RUN-46; see RefreshCatalog).
                    await RefreshCatalogScope(opts.CompanyIntegration.ID, opts.ContextUser);
                    const healOpts: ConnectorCreationPipelineOptions = {
                        ...opts,
                        IntrospectOptions: { ...(opts.IntrospectOptions ?? {}), ObjectNames: unsampled },
                        DeactivateAbsent: false,
                    };
                    const healed = await this.streamIntrospectAndPersist(emitter, healOpts, withDeadline);
                    persistResult = MergeHealedPersistResult(persistResult, healed);
                } catch (healErr) {
                    const hm = healErr instanceof Error ? healErr.message : String(healErr);
                    emitter.Warning('Introspect', 'first-discovery-heal-failed', `First-discovery healing pass failed (run schema refresh once more to complete sampling evidence): ${hm}`);
                }
            }

            const { verdicts, unresolved } = await withDeadline('PKClassify', this.stagePKClassify(emitter, opts));

            emitter.stageComplete('Pipeline', {
                processed: persistResult.ObjectsCreated + persistResult.ObjectsUpdated,
                succeeded: verdicts.filter(v => v.Confident).length,
                skipped: unresolved.length,
            });
            await emitter.complete(`Pipeline complete. ${DescribePersistCounts(persistResult)}, ${unresolved.length} unresolved PKs.`);

            return {
                RunID: runID,
                Success: true,
                PersistResult: persistResult,
                PKVerdicts: verdicts,
                UnresolvedObjects: unresolved,
                Manifest: manifest,
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await emitter.fail(`Pipeline failed: ${msg}`);
            return {
                RunID: runID,
                Success: false,
                PKVerdicts: [],
                UnresolvedObjects: [],
                Manifest: manifest,
                FailureMessage: msg,
            };
        } finally {
            await emitter.flush();
        }
    }

    // ── Stage 1: connection ──────────────────────────────────────────────

    /**
     * Runs `ConnectionTest` bounded by both the per-stage `ConnectionTestTimeoutMs` ceiling and
     * the overall `RunDeadlineMs` race, owning the idempotent {@link ConnectionTestWarmHandle} so
     * transient catalog pins are released as soon as the pipeline stops waiting — even if
     * `TestConnection` or a warm query never settles.
     */
    private async runBoundedConnectionTest(
        emitter: IntegrationProgressEmitter,
        opts: ConnectorCreationPipelineOptions,
        withDeadline: StageDeadline,
    ): Promise<void> {
        const warmHandle = IntegrationConnectorCreationPipeline.createConnectionTestWarmHandle();
        const stageTimeoutMs = IntegrationConnectorCreationPipeline.resolveConnectionTestTimeoutMs(opts);
        let stageTimer: ReturnType<typeof setTimeout> | undefined;
        try {
            const stageWork = this.stageConnectionTest(emitter, opts, warmHandle);
            const boundedStageWork = new Promise<void>((resolve, reject) => {
                stageWork.then(resolve, reject);
                stageTimer = setTimeout(
                    () => reject(new Error(
                        `Stage "ConnectionTest" did not finish within the ConnectionTest timeout of ` +
                        `${IntegrationConnectorCreationPipeline.formatDurationLabel(stageTimeoutMs)}. ` +
                        `The work may still be running on this process — it cannot be cancelled — ` +
                        `but the run is being failed so it stops reporting itself in-flight and ` +
                        `releases any catalog pins. Increase Configuration.connectionTestTimeoutMs or ` +
                        `MJ_INTEGRATION_CONNECTION_TEST_TIMEOUT_MS if this connection legitimately needs longer.`
                    )),
                    stageTimeoutMs,
                );
                stageTimer.unref?.();
            });
            await withDeadline('ConnectionTest', boundedStageWork);
        } finally {
            if (stageTimer) clearTimeout(stageTimer);
            warmHandle.Release();
        }
    }

    private async stageConnectionTest(
        emitter: IntegrationProgressEmitter,
        opts: ConnectorCreationPipelineOptions,
        warmHandle: ConnectionTestWarmHandle,
    ): Promise<void> {
        emitter.stageStart('ConnectionTest', 'Validating credentials before heavy work');
        const startMs = Date.now();
        try {
            await this.warmConnectionTestFields(emitter, opts, warmHandle);
            if (warmHandle.IsReleased) return;

            const result = await opts.Connector.TestConnection(opts.CompanyIntegration, opts.ContextUser);
            if (warmHandle.IsReleased) return;

            if (!result.Success) {
                emitter.stageError('ConnectionTest', result.Message ?? 'Connection failed', { code: 'connection-failed' });
                throw new Error(`ConnectionTest failed: ${result.Message ?? 'unknown reason'}`);
            }
            emitter.stageComplete('ConnectionTest', { processed: 1, succeeded: 1 });
            emitter.checkpoint('ConnectionTest', { completedAt: new Date().toISOString(), durationMs: Date.now() - startMs });
        } finally {
            // Limit the warm strictly to ConnectionTest: release pins and drop any rows this stage
            // loaded (when no other caller holds a pin), so IntrospectSchema and subsequent runs do
            // not read stale pre-upgrade or pre-Persist field values back from the field cache.
            // Idempotent: if the deadline already released the handle, this is a no-op so a late
            // TestConnection settlement cannot decrement another caller's pin.
            warmHandle.Release();
        }
    }

    /**
     * Warms per-connection catalog object fields before `TestConnection` runs.
     *
     * `LoadCatalogScope` loads objects and dependency edges, NOT field rows. On a cold process
     * (first discovery after restart) for a connection that already has rows in
     * `CompanyIntegrationObject`/`CompanyIntegrationObjectField`, a connector's `TestConnection`
     * that calls `GetCachedFields` against one of those objects would otherwise receive `[]` and
     * fail before contacting the external system.
     *
     * Consults the connector's optional {@link BaseIntegrationConnector.GetConnectionTestObjectNames}
     * hook first:
     * - An empty array `[]` skips pre-warming entirely.
     * - A non-empty list warms those specific per-connection objects directly (bypassing the
     *   speculative batch budget so declared probe objects stay warm even on wide catalogs).
     * - `undefined` (or when no declared names exist in this connection's catalog) falls back to
     *   warming active objects in batches up to {@link FIELD_ROW_BUDGET} with the lowest-Sequence
     *   active object and Declared objects prioritized first, emitting a warning if any active
     *   objects remain cold.
     *
     * All warmed pins are registered on `warmHandle` so they are released — and any newly-loaded
     * rows dropped if no other caller holds a pin — either in `stageConnectionTest`'s `finally`
     * block or immediately when `runBoundedConnectionTest` stops waiting on timeout/deadline.
     */
    private async warmConnectionTestFields(
        emitter: IntegrationProgressEmitter,
        opts: ConnectorCreationPipelineOptions,
        warmHandle: ConnectionTestWarmHandle,
    ): Promise<void> {
        if (warmHandle.IsReleased) return;
        const companyIntegrationID = opts.CompanyIntegration?.ID;
        if (!companyIntegrationID) return;
        const allObjects = IntegrationEngineBase.Instance.GetCompanyIntegrationObjects?.(companyIntegrationID) ?? [];
        if (allObjects.length === 0) return;

        const declaredNames = await opts.Connector.GetConnectionTestObjectNames?.(
            opts.CompanyIntegration,
            opts.ContextUser
        );
        if (warmHandle.IsReleased) return;
        if (declaredNames != null) {
            if (declaredNames.length === 0) return;
            const matchedIDs = this.resolveCatalogObjectIDsByName(declaredNames, allObjects);
            if (matchedIDs.length > 0) {
                const warmed = await WarmCatalogObjects(matchedIDs, opts.ContextUser, { Signal: warmHandle.Signal });
                warmHandle.Track(warmed);
                return;
            }
        }

        const activeObjects = IntegrationEngineBase.Instance.GetActiveCompanyIntegrationObjects?.(companyIntegrationID) ?? [];
        if (activeObjects.length === 0) return;
        const orderedIDs = this.prioritizeObjectsForConnectionTest(activeObjects);
        const warmed = await WarmCatalogObjects(orderedIDs, opts.ContextUser, {
            StopAtBudget: true,
            Signal: warmHandle.Signal,
        });
        warmHandle.Track(warmed);
        if (warmHandle.IsReleased) return;
        const coldCount = orderedIDs.length - warmed.Pinned.length;
        if (coldCount > 0) {
            this.emitPartialWarmWarning(emitter, warmed.Pinned.length, orderedIDs.length, coldCount);
        }
    }

    /**
     * Resolves connector-declared object names to per-connection catalog object IDs, preferring
     * exact name matches over case-insensitive matches and Active rows over non-Active rows while
     * preserving the connector's declared order.
     */
    private resolveCatalogObjectIDsByName(
        objectNames: readonly string[],
        catalogObjects: readonly MJIntegrationObjectEntity[]
    ): string[] {
        const byExactName = new Map<string, MJIntegrationObjectEntity>();
        const byLowerName = new Map<string, MJIntegrationObjectEntity>();
        for (const obj of catalogObjects) {
            if (!obj.Name) continue;
            const prevExact = byExactName.get(obj.Name);
            if (!prevExact || (prevExact.Status !== 'Active' && obj.Status === 'Active')) {
                byExactName.set(obj.Name, obj);
            }
            const lower = obj.Name.toLowerCase();
            const prevLower = byLowerName.get(lower);
            if (!prevLower || (prevLower.Status !== 'Active' && obj.Status === 'Active')) {
                byLowerName.set(lower, obj);
            }
        }

        const matched: string[] = [];
        const seen = new UUIDSet();
        for (const rawName of objectNames) {
            const trimmed = rawName.trim();
            if (!trimmed) continue;
            const obj = byExactName.get(trimmed) ?? byLowerName.get(trimmed.toLowerCase());
            if (!obj?.ID?.trim() || seen.Has(obj.ID)) continue;
            seen.Add(obj.ID);
            matched.push(obj.ID);
        }
        return matched;
    }

    /** Emits a structured warning when budget-capped default pre-warming leaves active objects cold. */
    private emitPartialWarmWarning(
        emitter: IntegrationProgressEmitter,
        warmedCount: number,
        totalActiveObjects: number,
        coldCount: number
    ): void {
        emitter.Warning(
            'ConnectionTest',
            'CONNECTION_TEST_CATALOG_FIELDS_PARTIAL_WARM',
            `ConnectionTest field pre-warming stopped at the ${FIELD_ROW_BUDGET}-row cache budget: ` +
            `${warmedCount} of ${totalActiveObjects} active per-connection object(s) were warmed and ` +
            `${coldCount} object(s) were left cold. If TestConnection probes an unwarmed object by ` +
            `name, GetCachedFields will return []. Override GetConnectionTestObjectNames() on the ` +
            `connector to declare the specific object(s) TestConnection needs.`,
            {
                warmedCount,
                coldCount,
                totalActiveObjects,
                fieldRowBudget: FIELD_ROW_BUDGET,
            }
        );
    }

    /**
     * Orders active per-connection objects so the objects a `TestConnection` probe is most likely
     * to query are warmed first: lowest-Sequence active object, then Declared objects (in Sequence
     * order), then remaining active objects (in Sequence order).
     */
    private prioritizeObjectsForConnectionTest(activeObjects: readonly MJIntegrationObjectEntity[]): string[] {
        const ordered: string[] = [];
        const seen = new UUIDSet();
        const push = (obj: MJIntegrationObjectEntity): void => {
            if (!obj.ID?.trim() || seen.Has(obj.ID)) return;
            seen.Add(obj.ID);
            ordered.push(obj.ID);
        };
        if (activeObjects.length > 0) push(activeObjects[0]);
        for (const obj of activeObjects) {
            if (obj.MetadataSource === 'Declared') push(obj);
        }
        for (const obj of activeObjects) {
            push(obj);
        }
        return ordered;
    }

    // ── Stage 2: introspect ──────────────────────────────────────────────

    /**
     * Objects whose sampling fell back because they had no catalog row yet — the first-discovery
     * case. Reset at the start of every Introspect so a healing pass cannot inherit the first
     * pass's list and loop.
     */
    private _firstDiscoveryFallbacks?: Set<string>;

    private async stageIntrospect(
        emitter: IntegrationProgressEmitter,
        opts: ConnectorCreationPipelineOptions,
        onObject?: (obj: SourceObjectInfo) => Promise<void>,
    ): Promise<SourceSchemaInfo> {
        this._firstDiscoveryFallbacks = new Set<string>();
        emitter.stageStart('Introspect', 'Discovering objects and fields via connector');
        const startMs = Date.now();
        // Sampling is now per OBJECT, so this stage's cost scales with the catalog — and on a large
        // one it is the run's whole cost. Execute races the stage against the run deadline, but
        // `Promise.race` does not CANCEL the loser: without a check the sampling loops below keep
        // issuing vendor requests, for hours, on behalf of a run that has already been failed and
        // whose results nobody will read. So stop at the same wall the race enforces.
        //
        // Approximated from THIS stage's start rather than the run's: only ConnectionTest precedes
        // it, so the two differ by one connectivity probe. The approximation can only ever stop
        // work LATER than the race — never earlier — so it cannot truncate a run that would
        // otherwise have completed.
        const budgetMs = IntegrationConnectorCreationPipeline.resolveRunDeadlineMs(opts);
        const outOfTime = (): boolean => budgetMs > 0 && Date.now() - startMs >= budgetMs;
        // THE OTHER BUDGET. Introspect accumulates: `schema.Objects` holds every object with every
        // field for the whole stage and is handed to the persist stage only at the end, so memory
        // climbs monotonically with the size of the source and is never released mid-stage. On a
        // large catalog that reaches V8's ceiling before the time budget is anywhere near spent —
        // 888 objects, some with thousands of columns, is ~97k field descriptors held at once, and
        // a first discovery samples the whole set TWICE.
        //
        // Running out of memory here is not like running out of time. Time ends the stage with
        // everything gathered so far intact; the heap ceiling ends the PROCESS, so the run loses
        // every object it had already sampled, writes no result, and stays in flight forever.
        // Observed 2026-09-19: two hours of sampling discarded by
        // `FATAL ERROR: Ineffective mark-compacts near heap limit`.
        //
        // So memory gets the same treatment time already has — stop taking on new sampling, keep
        // what is gathered, let the stage finish and persist. A smaller catalog beats no catalog.
        // Read synchronously and per object: `used_heap_size` is a counter V8 already maintains,
        // and the alternative (the async whole-machine reading) cannot be afforded per item.
        // The heap side also keeps an absolute floor: on a small heap the fraction alone sits above
        // V8's real abort line (see HEAP_STOP_MIN_HEADROOM_BYTES).
        const outOfMemory = (): boolean => ShouldStopForMemory(
            ReadMemorySample(),
            IntegrationConnectorCreationPipeline.HEAP_STOP_FRACTION,
            IntegrationConnectorCreationPipeline.RSS_STOP_FRACTION,
            HEAP_STOP_MIN_HEADROOM_BYTES,
        );
        try {
            // U11 — determinate discovery progress: surface scanned/total on the structured
            // stream (IntegrationTailRunEvents carries counts) so a client can render a real
            // "scanned N of M objects" bar. Throttled to every 10 objects (+ the final one) so a
            // large catalog doesn't flood the artifact.
            let lastEmitted = 0;
            const onProgress = (scanned: number, total: number): void => {
                if (scanned - lastEmitted < 10 && scanned !== total) return;
                lastEmitted = scanned;
                emitter.heartbeat('Introspect', `scanned ${scanned}/${total} objects`, { processed: scanned, totalKnown: total });
            };

            // §7 — a SCOPED introspection asked about a named subset. IntrospectSchema already
            // honours the filter; DiscoverObjects does not take it, so without this the scoped run
            // pulled and sampled the whole runtime catalog anyway.
            const wantedNames = opts.IntrospectOptions?.ObjectNames;
            const wanted = wantedNames && wantedNames.length > 0
                ? new Set(wantedNames.map(n => n.toLowerCase()))
                : null;
            const inScope = (name: string): boolean => !wanted || wanted.has(name.toLowerCase());

            const declaredNames: string[] = [];
            const seen = new Set<string>();
            const sampledDeclared = new Set<string>();
            let runtimeAdded = 0;
            let unsampledForTime = 0;
            let unsampledForMemory = 0;

            // Per-object progress. Everything below this point is the expensive half of discovery —
            // one read-path sample per object — and it emitted nothing, so a consumer watching a
            // 23-object source saw the same silence as a 5-object one for however long it ran.
            // The denominator is the union BOTH passes will sample (in-scope runtime objects plus
            // in-scope declared ones) rather than either loop's own length, so the total is fixed
            // before the first sample instead of revising upward when the second pass starts. (A
            // STREAMED declared catalog is the exception: its size is unknown until the stream
            // ends, so the denominator grows as it arrives.)
            const sampleUniverse = new Set<string>();
            // Keyed, not counted: a name the connector surfaces twice is sampled twice by the loop
            // below, and a bare counter would then report "24 of 23".
            const announced = new Set<string>();
            const announceSample = (name: string): void => {
                const k = name.toLowerCase();
                if (announced.has(k)) return;
                announced.add(k);
                emitter.heartbeat('Introspect', `Sampling "${name}" (${announced.size} of ${sampleUniverse.size})`, {
                    processed: announced.size,
                    totalKnown: sampleUniverse.size,
                    skipped: unsampledForTime,
                });
            };

            // STREAMING. When the caller persists per object (onObject), each declared object is
            // sampled HERE, as the connector hands it over, and then handed on — never collected.
            // Everything after IntrospectSchema reads `schema.Objects`, which is empty by design
            // when the connector streamed, so without this nothing streamed would be sampled and
            // every runtime object would look brand new. Sampling stays serial, as it is when the
            // catalog is accumulated, even when the connector describes several objects at once.
            const streamedNames: string[] = [];
            let streamedFields = 0;
            const handOff = async (obj: SourceObjectInfo): Promise<void> => {
                streamedNames.push(obj.ExternalName);
                streamedFields += obj.Fields.length;
                await onObject!(obj);
            };
            const serially = serialQueue();
            const streamDeclared = async (obj: SourceObjectInfo): Promise<void> => {
                const key = obj.ExternalName.toLowerCase();
                declaredNames.push(obj.ExternalName);
                seen.add(key);
                if (inScope(obj.ExternalName)) {
                    sampleUniverse.add(key);
                    await serially(async () => {
                        // Two declared entries differing only by case are ONE object: sample it once.
                        if (sampledDeclared.has(key)) return;
                        announceSample(obj.ExternalName);
                        if (outOfTime()) { unsampledForTime++; return; }
                        if (outOfMemory()) { unsampledForMemory++; return; }
                        sampledDeclared.add(key);
                        await this.sampleDeclaredObjectInPlace(obj, obj.ExternalName, opts, emitter);
                    });
                }
                await handOff(obj);
            };

            const schema = await opts.Connector.IntrospectSchema(
                opts.CompanyIntegration,
                opts.ContextUser,
                { ...(opts.IntrospectOptions ?? {}), OnProgress: onProgress, OnObject: onObject ? streamDeclared : undefined }
            );
            // Streamed if the connector says so — or if it called the handler at all: an override
            // that forwards OnObject but rebuilds its result without the flag would otherwise get a
            // whole-schema persist of an EMPTY schema, which on an authoritative comprehensive
            // refresh finds every stored object absent and retires all of them.
            const streamed = !!onObject && (schema.Streamed === true || streamedNames.length > 0);
            if (streamed) {
                // Anything the connector returned rather than streamed goes through the same door.
                for (const leftover of schema.Objects.splice(0)) await streamDeclared(leftover);
            } else {
                for (const o of schema.Objects) {
                    declaredNames.push(o.ExternalName);
                    seen.add(o.ExternalName.toLowerCase());
                }
            }

            // UNIVERSAL additive runtime-object discovery — the single chokepoint EVERY connector
            // funnels through, regardless of which base it extends or whether that base's
            // IntrospectSchema only reflects already-declared metadata. IntrospectSchema gives the
            // rich declared/persisted catalog; we then ADD any objects the connector surfaces at
            // runtime that aren't already in it, via the abstract DiscoverObjects/DiscoverFields
            // primitives that EVERY connector implements (so a future connector on a different base
            // can't silently lose runtime discovery). PersistDiscoveredSchema is additive, so
            // declared objects are preserved and runtime-only objects (e.g. an auth-gated file
            // feed's streams) get created as Discovered. Errors are SURFACED, never swallowed.
            let runtimeObjects: ExternalObjectSchema[] = [];
            // A DiscoverObjects failure used to end sampling for the ENTIRE run: the loop below was
            // the only thing that sampled, and it iterated this (now empty) list. The declared
            // catalog is still in hand — IntrospectSchema already returned it — so the union pass
            // still samples every declared object. The failure is recorded on the checkpoint so a
            // consumer can tell "the source has no other objects" from "we never got to ask".
            let discoverObjectsFailed = false;
            try {
                runtimeObjects = await opts.Connector.DiscoverObjects(opts.CompanyIntegration, opts.ContextUser);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                discoverObjectsFailed = true;
                emitter.stageError('Introspect', `DiscoverObjects failed: ${msg}`, { code: 'discover-objects-failed' });
                console.error(`[IntrospectPipeline] DiscoverObjects failed: ${msg}`);
            }

            for (const d of runtimeObjects) if (inScope(d.Name)) sampleUniverse.add(d.Name.toLowerCase());
            for (const n of declaredNames) if (inScope(n)) sampleUniverse.add(n.toLowerCase());

            for (const d of runtimeObjects) {
                const key = d.Name.toLowerCase();
                if (!inScope(d.Name)) continue;
                // Streamed: a declared object was already sampled (or budget-skipped) and handed on
                // as it arrived — counting it again here would report it twice.
                if (streamed && seen.has(key)) continue;
                // Announced BEFORE the budget check so an exhausted budget reads as a run that
                // reached the end of its object list, not one that stalled partway through it.
                announceSample(d.Name);
                if (outOfTime()) { unsampledForTime++; continue; }
                if (outOfMemory()) { unsampledForMemory++; continue; }
                if (seen.has(key)) {
                    // §case-3 (data-only-discoverable): a DECLARED object the connector ALSO surfaces at
                    // runtime. Sampling populates it IN PLACE so a name-only declaration becomes syncable
                    // and a fully-declared one gets its true widths and undeclared columns.
                    const existing = schema.Objects.find(o => o.ExternalName.toLowerCase() === key);
                    if (existing) {
                        await this.sampleDeclaredObjectInPlace(existing, d.Name, opts, emitter);
                        sampledDeclared.add(key);
                    }
                    continue;
                }
                seen.add(key);
                let fields: ExternalFieldSchema[] = [];
                try {
                    // Discover fields + PROVABLE PK over the READ PATH (FetchChanges), time-bounded and
                    // SAVE-LESS — stream as much of the feed as the budget allows so the PK decision is
                    // made on a statistically-significant sample, not a single (possibly tiny) file. No
                    // DB write happens here; the real save is the later ApplyAll → StartSync.
                    fields = await opts.Connector.DiscoverFieldsViaFetch(
                        opts.CompanyIntegration, d.Name, opts.ContextUser,
                        { OnFallback: (err) => this.reportSampleFallback(d.Name, err, emitter) }
                    );
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    emitter.stageError('Introspect', `DiscoverFieldsViaFetch failed for "${d.Name}": ${msg}`, { code: 'discover-fields-failed' });
                    console.error(`[IntrospectPipeline] DiscoverFieldsViaFetch failed for "${d.Name}": ${msg}`);
                }
                if (fields.length === 0) {
                    // A RUNTIME-DISCOVERED object has no declaration behind it, so the sample is the
                    // only source of fields there is — an empty one is persisted verbatim as a
                    // fieldless object. Ask the connector's describe surface before accepting that.
                    fields = await this.describeAsLastResort(d.Name, opts, emitter);
                }
                const built: SourceObjectInfo = {
                    ExternalName: d.Name,
                    ExternalLabel: d.Label,
                    Description: d.Description,
                    Fields: fields.map(f => ({
                        Name: f.Name,
                        Label: f.Label,
                        Description: f.Description,
                        SourceType: f.DataType,
                        IsRequired: f.IsRequired,
                        AllowsNull: f.AllowsNull,
                        MaxLength: f.MaxLength ?? null,
                        Precision: f.Precision ?? null,
                        Scale: f.Scale ?? null,
                        DefaultValue: f.DefaultValue ?? null,
                        // U1 — preserve `undefined` (no opinion); `?? false` fabricated a "not a PK/FK" opinion
                        IsPrimaryKey: f.IsPrimaryKey,
                        IsUniqueKey: f.IsUniqueKey,
                        IsReadOnly: f.IsReadOnly,
                        IsForeignKey: f.IsForeignKey,
                        ForeignKeyTarget: f.ForeignKeyTarget ?? null,
                    })),
                    PrimaryKeyFields: fields.filter(f => f.IsPrimaryKey).map(f => f.Name),
                    Relationships: fields
                        .filter(f => (f.IsForeignKey ?? false) && f.ForeignKeyTarget)
                        .map(f => ({ FieldName: f.Name, TargetObject: f.ForeignKeyTarget!, TargetField: 'ID' })),
                };
                // Streamed: persisted now and released, like every other object of a streamed run.
                if (streamed) await handOff(built);
                else schema.Objects.push(built);
                runtimeAdded++;
            }

            // The union's second half: DECLARED objects the runtime pass never reached. Sampling used
            // to be reachable only through a DiscoverObjects hit, so an object the connector declares
            // but does not re-surface at runtime — the normal shape for a catalog-driven connector, and
            // for every object when DiscoverObjects fails — was never sampled at all. It kept whatever
            // widths the catalog guessed (a truncation waiting to happen) and could only ever gain its
            // undeclared columns later, one sync at a time, through the overflow path.
            // (Streamed: every declared object went through streamDeclared, which already sampled it.)
            let declaredOnlySampled = 0;
            for (const name of streamed ? [] : declaredNames) {
                const key = name.toLowerCase();
                if (sampledDeclared.has(key) || !inScope(name)) continue;
                announceSample(name);
                if (outOfTime()) { unsampledForTime++; continue; }
                if (outOfMemory()) { unsampledForMemory++; continue; }
                const existing = schema.Objects.find(o => o.ExternalName.toLowerCase() === key);
                if (!existing) continue;
                // Record it here too: two declared entries that differ only by case resolve to the
                // SAME object, and sampling it twice doubles the most expensive part of discovery.
                sampledDeclared.add(key);
                await this.sampleDeclaredObjectInPlace(existing, name, opts, emitter);
                declaredOnlySampled++;
            }

            if (unsampledForTime > 0) {
                // NOT a failure: every unsampled object keeps its declaration, which is exactly the
                // behaviour that shipped before sampling existed. But it is not the complete sample
                // the run appears to have done, and the difference is real — unsampled objects keep
                // catalog-guessed widths and gain undeclared columns only via the overflow path.
                const msg =
                    `Ran out of time after ${Math.round((Date.now() - startMs) / 1000)}s: ` +
                    `${unsampledForTime} object(s) were not sampled and keep their declared fields ` +
                    `and catalog widths. Raise RunDeadlineMs or introspect a named subset.`;
                emitter.stageError('Introspect', msg, { code: 'sample-budget-exhausted' });
                console.warn(`[IntrospectPipeline] ${msg}`);
            }
            if (unsampledForMemory > 0) {
                // Deliberately the code the sync path already emits and the UI already renders,
                // rather than a second vocabulary for the same condition.
                const msg =
                    `This workspace ran short of memory partway through reading your source, so ` +
                    `${unsampledForMemory} object(s) were not sampled and keep their declared fields ` +
                    `and catalog widths. Everything sampled before that point was kept. Re-run to ` +
                    `finish the rest, or give the workspace more memory for a source this size.`;
                emitter.warning('Introspect', 'HOST_MEMORY_PRESSURE', msg, {
                    unsampledForMemory,
                    sampled: announced.size - unsampledForMemory - unsampledForTime,
                });
                console.warn(`[IntrospectPipeline] ${msg}`);
            }
            // A streamed run handed its objects on instead of keeping them, so count what it handed.
            const discovered = streamedNames.length + schema.Objects.length;
            console.log(`[IntrospectPipeline] declared=${declaredNames.length} runtime-added=${runtimeAdded} declared-only-sampled=${declaredOnlySampled} unsampled-for-time=${unsampledForTime} unsampled-for-memory=${unsampledForMemory} streamed=${streamed} total=${discovered}`);

            const fieldCount = streamedFields + schema.Objects.reduce((acc, o) => acc + o.Fields.length, 0);
            emitter.stageComplete('Introspect', {
                processed: discovered,
                succeeded: discovered,
                totalKnown: discovered,
            });
            emitter.checkpoint('Introspect', {
                objectsDiscovered: discovered,
                fieldsDiscovered: fieldCount,
                durationMs: Date.now() - startMs,
                discoverObjectsFailed,
                unsampledForTime,
                unsampledForMemory,
            });
            return streamed ? { ...schema, Objects: [], Streamed: true } : schema;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            emitter.stageError('Introspect', msg, { code: 'introspect-failed' });
            throw err;
        }
    }

    // ── Stage 3: persist ─────────────────────────────────────────────────

    /**
     * Samples a DECLARED object over the read path and merges the result into it IN PLACE.
     *
     * Sampling is UNCONDITIONAL — it used to run only for a declared object with no fields, a gate
     * on the wrong question, because streaming answers three things and a declaration can only
     * pre-answer one of them. A declared key IS authoritative; which fields the source actually
     * sends, and how wide their values are, only the data knows.
     *
     * The merge is one-directional (see DeclaredSampleMerge): sampling fills gaps and widens, never
     * overrides. A fetch failure leaves the declaration exactly as it was, so the worst case is the
     * behaviour that shipped before sampling existed.
     */
    /**
     * Surfaces a silent degradation: streaming failed, so the fields came from the catalog's own
     * description instead of from records. That distinction is the whole value of sampling — the
     * catalog states no observed widths — but from the outside the two are indistinguishable, so
     * without this an object quietly keeps a guessed width and drops every longer value at sync.
     */
    private reportSampleFallback(objectName: string, err: unknown, emitter: IntegrationProgressEmitter): void {
        const msg = err instanceof Error ? err.message : String(err);
        // MJ-DISC-16: an object discovered for the FIRST time cannot be sampled in the run that
        // discovers it — sampling reads through the catalog, and its row only exists after Persist.
        // Remember exactly those, so the pipeline can heal them in the same run rather than leaving
        // a brand-new object with catalog-guessed widths until someone happens to refresh again.
        if (/IntegrationObject not found/i.test(msg)) {
            (this._firstDiscoveryFallbacks ??= new Set<string>()).add(objectName);
        }
        emitter.stageError(
            'Introspect',
            `Sampling fell back to the catalog description for "${objectName}" — real widths and ` +
            `undeclared columns are unknown for this run: ${msg}`,
            { code: 'discover-fields-fallback' }
        );
        console.warn(`[IntrospectPipeline] sample fallback for "${objectName}": ${msg}`);
    }

    /**
     * LAST RESORT before an object is persisted with NO FIELDS AT ALL.
     *
     * A sample returns zero fields whenever it saw zero records, and an empty source table is an
     * ordinary state rather than a malfunction — so it never throws, never takes the failure
     * fallback, and the empty result was written out as the object's schema. The object then maps
     * to nothing and syncs nothing, and because discovery does not re-run on its own, the emptiness
     * of a table at one moment becomes a permanent property of the schema. All while the connector's
     * own describe surface knew the columns the entire time.
     *
     * Only ever consulted when nothing else can supply fields. An object whose declaration already
     * names fields keeps them and merges normally — which is also what preserves the sampler's
     * deliberate "adjourn to declared-only fields" outcome for a composition child whose parent
     * tuple is unknowable: that returns zero fields ON PURPOSE, and it must stay a no-op rather
     * than become a fallback.
     */
    private async describeAsLastResort(
        objectName: string,
        opts: ConnectorCreationPipelineOptions,
        emitter: IntegrationProgressEmitter
    ): Promise<ExternalFieldSchema[]> {
        // Announce it either way. The condition being reported is "this discovery learned nothing",
        // which is true whether or not the catalog can rescue it — and a fieldless object that
        // nobody was told about is exactly how this stayed invisible.
        this.reportSampleFallback(
            objectName,
            new Error('the sample returned no fields (the source produced no records)'),
            emitter
        );
        try {
            return await opts.Connector.DiscoverFields(opts.CompanyIntegration, objectName, opts.ContextUser);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[IntrospectPipeline] catalog backstop also failed for "${objectName}": ${msg}`);
            return [];
        }
    }

    private async sampleDeclaredObjectInPlace(
        existing: SourceObjectInfo,
        objectName: string,
        opts: ConnectorCreationPipelineOptions,
        emitter: IntegrationProgressEmitter
    ): Promise<void> {
        try {
            let dfields = await opts.Connector.DiscoverFieldsViaFetch(
                opts.CompanyIntegration, objectName, opts.ContextUser,
                { OnFallback: (err) => this.reportSampleFallback(objectName, err, emitter) }
            );
            if (dfields.length === 0 && existing.Fields.length === 0) {
                // A name-only declaration plus a sample that saw nothing leaves NOTHING to persist,
                // and the branch below would assign that emptiness as the object's whole schema.
                // Gated on the declaration being empty too: an object that declared fields keeps
                // them and merges, so the sampler's deliberate zero-field "adjourn" stays a no-op.
                dfields = await this.describeAsLastResort(objectName, opts, emitter);
            }
            const sampled = dfields.map(f => ({
                Name: f.Name, Label: f.Label, Description: f.Description, SourceType: f.DataType,
                IsRequired: f.IsRequired, AllowsNull: f.AllowsNull, MaxLength: f.MaxLength ?? null,
                Precision: f.Precision ?? null, Scale: f.Scale ?? null, DefaultValue: f.DefaultValue ?? null,
                // U1 — preserve `undefined` (no opinion); `?? false` fabricated a "not a PK/FK" opinion
                IsPrimaryKey: f.IsPrimaryKey, IsUniqueKey: f.IsUniqueKey, IsReadOnly: f.IsReadOnly,
                IsForeignKey: f.IsForeignKey, ForeignKeyTarget: f.ForeignKeyTarget ?? null,
            }));
            if (existing.Fields.length === 0) {
                // Nothing was declared, so there is nothing to defer to — the
                // sample is the whole truth, exactly as before this change.
                existing.Fields = sampled;
                existing.PrimaryKeyFields = dfields.filter(f => f.IsPrimaryKey).map(f => f.Name);
                existing.Relationships = dfields
                    .filter(f => (f.IsForeignKey ?? false) && f.ForeignKeyTarget)
                    .map(f => ({ FieldName: f.Name, TargetObject: f.ForeignKeyTarget!, TargetField: 'ID' }));
                console.log(`[IntrospectPipeline] declared field-less object "${objectName}" → discovered ${dfields.length} field(s) via read path`);
            } else {
                const merged = MergeDeclaredWithSample(existing.Fields, sampled);
                existing.Fields = merged.Fields;
                // Only when the declaration named no key at all — a declared key
                // stays authoritative even if the sample nominates another column,
                // which is how a child table ends up keyed on its parent's FK.
                if (merged.AdoptedKeyNames.length > 0) {
                    existing.PrimaryKeyFields = merged.AdoptedKeyNames;
                }
                // Relationships come from the declaration when there is one; a
                // sampled FK target is a guess and must not rewrite a stated graph.
                const parts = [
                    merged.AddedFieldNames.length ? `added ${merged.AddedFieldNames.length} undeclared field(s): ${merged.AddedFieldNames.join(', ')}` : null,
                    merged.WidenedFieldNames.length ? `widened ${merged.WidenedFieldNames.length}: ${merged.WidenedFieldNames.join(', ')}` : null,
                    merged.AdoptedKeyNames.length ? `adopted key [${merged.AdoptedKeyNames.join(', ')}]` : null,
                ].filter(Boolean);
                console.log(`[IntrospectPipeline] declared object "${objectName}" sampled ${dfields.length} field(s) — ${parts.length ? parts.join('; ') : 'declaration already matched the data'}`);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            // The declaration stands exactly as it was — the worst case of sampling
            // failing is the behaviour that shipped before it. Say which was lost so
            // an operator can tell "no columns at all" from "possibly narrow ones".
            const lost = existing.Fields.length === 0
                ? 'object has NO fields and cannot be synced until this succeeds'
                : 'keeping the declared fields; undeclared columns and true widths are unknown for this run';
            emitter.stageError('Introspect', `DiscoverFieldsViaFetch failed for declared "${objectName}" — ${lost}: ${msg}`, { code: 'discover-fields-failed' });
            console.error(`[IntrospectPipeline] DiscoverFieldsViaFetch failed for declared "${objectName}" — ${lost}: ${msg}`);
        }
    }

    /**
     * Is the connection this run belongs to still THERE?
     *
     * The run holds an in-memory `CompanyIntegration`; a delete that lands mid-run removes its row and
     * nothing tells the pipeline. `startSchemaRefreshPipelineDetached` is fire-and-forget, nothing
     * cancels it, and ConnectionTest passed before the delete — so the run carries on, the per-object
     * credential lookups fail (the credential went with the connection), each failure is handled as a
     * legitimate SAMPLING fallback, and Persist then writes 27 description-only object shapes for a
     * connection that no longer exists. Observed live on the sandbox 2026-09-11: one full pass wrote
     * 27 objects while the connection list reported zero connections.
     *
     * Whether that is loud or silent depends entirely on which catalog is the target, which is why the
     * check belongs HERE and not in a writer. Per-connection, every row carries
     * `CompanyIntegrationID` and the FK rejects all 27 — noisy, atomic, nothing lands. SHARED, every
     * row is keyed by `IntegrationID`, which never goes away: the identical run SUCCEEDS and
     * overwrites the declared floor with description-only shapes, for this connector's every other
     * connection. That is the mechanism that corrupted a tenant's declared catalog earlier in this
     * programme; the FK is all that turned it from invisible damage into clean rollbacks.
     *
     * Read with BypassCache — a cached row is exactly the stale answer this question cannot accept.
     * A failed READ is NOT treated as a deleted connection: refusing a run because a SELECT failed
     * would turn a transient DB blip into a failed discovery, so only a definitive empty result stops
     * the write.
     */
    private async connectionStillExists(opts: ConnectorCreationPipelineOptions): Promise<boolean> {
        // The run's own provider, as every other read in this run uses.
        const rv = new RunView(opts.Provider as DatabaseProviderBase | undefined);
        const result = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Company Integrations',
            ExtraFilter: `ID='${EscapeSQLString(String(opts.CompanyIntegration.ID))}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        }, opts.ContextUser);
        if (!result.Success) return true;                 // could not ask ⇒ do not invent an answer
        return result.Results.length > 0;
    }

    /**
     * One traversal of the source, persisted object by object.
     *
     * Peak memory becomes one object's fields instead of the whole catalog. Only object NAMES are
     * carried to the end, because that is all absent-object retirement needs.
     *
     * Retirement is split across the two moments deliberately (see IntegrationSchemaSync):
     *   per object — its own field list is complete, so absent FIELDS may retire; absent OBJECTS may
     *                not, because from one object's vantage every other object looks absent.
     *   final pass — the complete name set is known, so absent OBJECTS may retire; absent FIELDS may
     *                not, because name stubs carry no fields and would retire every column.
     *
     * A connector whose IntrospectSchema override ignores OnObject simply returns a populated schema
     * with `Streamed` falsy, and the old whole-schema persist runs unchanged — which is what keeps
     * connector overrides in other repositories working untouched.
     */
    private async streamIntrospectAndPersist(
        emitter: IntegrationProgressEmitter,
        opts: ConnectorCreationPipelineOptions,
        withDeadline: StageDeadline,
    ): Promise<PersistSchemaResult> {
        const names: string[] = [];
        const agg = emptyPersistResult();
        const onObject = async (obj: SourceObjectInfo): Promise<void> => {
            names.push(obj.ExternalName);
            // Not authoritative: the source's claim is only known once the stream ends, so the
            // per-object persist cannot retire anything yet. Field retirement is requested here so
            // the intent is in one place, but it stays gated on that claim inside PersistDiscoveredSchema.
            const r = await this.stagePersist(
                emitter, opts,
                { Objects: [obj], IsAuthoritative: false },
                { DeactivateAbsentObjects: false, DeactivateAbsentFields: opts.DeactivateAbsent ?? false },
            );
            addPersistResult(agg, r);
        };
        const sourceSchema = await withDeadline('Introspect', this.stageIntrospect(emitter, opts, onObject));
        if (!sourceSchema.Streamed) {
            // The connector did not stream — persist the whole schema exactly as before.
            return withDeadline('Persist', this.stagePersist(emitter, opts, sourceSchema));
        }
        // The final name pass exists only to retire absent OBJECTS; with nothing to retire it would
        // be one no-op upsert per object.
        if (!opts.DeactivateAbsent) return agg;
        const tail = await this.stagePersist(
            emitter, opts,
            { Objects: names.map(n => nameStub(n)), IsAuthoritative: sourceSchema.IsAuthoritative },
            { DeactivateAbsentObjects: true, DeactivateAbsentFields: false },
        );
        agg.ObjectsDeactivated.push(...tail.ObjectsDeactivated);
        return agg;
    }

    private async stagePersist(
        emitter: IntegrationProgressEmitter,
        opts: ConnectorCreationPipelineOptions,
        sourceSchema: SourceSchemaInfo,
        retirement?: Pick<PersistSchemaOptions, 'DeactivateAbsentObjects' | 'DeactivateAbsentFields'>,
    ): Promise<PersistSchemaResult> {
        emitter.stageStart('Persist', 'Upserting IntegrationObject/Field rows with overlay precedence');
        const startMs = Date.now();

        // Liveness, re-checked at the WRITE — not only at the start of the run. See
        // connectionStillExists: the whole harm of a detached run outliving its connection lands in
        // this stage, and on a shared catalog it lands as a SUCCESS.
        if (!await this.connectionStillExists(opts)) {
            const msg =
                `Connection ${opts.CompanyIntegration.ID} was deleted while this discovery was running, so ` +
                `nothing was persisted. The objects introspected by this run describe a connection that no ` +
                `longer exists; writing them would overwrite the declared catalog every other connection of ` +
                `this connector rebases from.`;
            emitter.stageError('Persist', msg, { code: 'connection-deleted' });
            throw new Error(msg);
        }
        const persistResult = await IntegrationSchemaSync.PersistDiscoveredSchema({
            IntegrationID: opts.CompanyIntegration.IntegrationID,
            // The connection this discovery belongs to, and which catalog it writes into. Resolved
            // in ONE place (CatalogSource.ts) so the read side and the write side of the same run
            // can never disagree about which catalog they are on.
            CompanyIntegrationID: opts.CompanyIntegration.ID,
            CatalogSource: ResolveCatalogSource(opts.CompanyIntegration),
            SourceSchema: sourceSchema,
            ContextUser: opts.ContextUser,
            Provider: opts.Provider,
            UseTransactionGroup: true,
            // §7 comprehensive-refresh deactivation (objects + fields absent from this discovery).
            DeactivateAbsent: opts.DeactivateAbsent ?? false,
            // The streaming path drives the two halves separately (see streamIntrospectAndPersist);
            // every other caller leaves them undefined and inherits DeactivateAbsent exactly as before.
            DeactivateAbsentObjects: retirement?.DeactivateAbsentObjects,
            DeactivateAbsentFields: retirement?.DeactivateAbsentFields,
        });

        // Emit per-object + per-field structural-transparency events so the UI/audit
        // trail captures WHO won each attribute.
        for (const objLog of persistResult.ObjectMergeLog) {
            emitter.objectAdded(objLog.ObjectName, objLog.EffectiveSource);
        }
        for (const fieldLog of persistResult.FieldMergeLog) {
            emitter.fieldAdded(fieldLog.ObjectName, fieldLog.FieldName, fieldLog.EffectiveSource);
        }
        // A comprehensive refresh deactivates declared objects/fields it did not observe. That is
        // the intended behaviour, but it is also the point where a connector's declared field stops
        // being materialized by every later apply — so say which ones, on the progress stream the
        // caller is already reading, instead of only in a server console line.
        if (persistResult.ObjectsDeactivated.length > 0 || persistResult.FieldsDeactivated.length > 0) {
            emitter.warning(
                'Persist',
                'DECLARED_ROWS_DEACTIVATED',
                `${persistResult.ObjectsDeactivated.length} object(s) and ${persistResult.FieldsDeactivated.length} ` +
                `field(s) were declared but not observed by this authoritative discovery, so they were deactivated ` +
                `(never deleted) and will not be materialized by a later apply until they are observed again or ` +
                `re-enabled.`,
                {
                    objects: persistResult.ObjectsDeactivated,
                    fields: persistResult.FieldsDeactivated,
                },
            );
        }
        emitter.stageComplete('Persist', {
            processed: persistResult.ObjectsCreated + persistResult.ObjectsUpdated,
            succeeded: persistResult.ObjectsCreated + persistResult.ObjectsUpdated,
        });
        emitter.checkpoint('Persist', {
            objectsCreated: persistResult.ObjectsCreated,
            objectsUpdated: persistResult.ObjectsUpdated,
            fieldsCreated: persistResult.FieldsCreated,
            fieldsUpdated: persistResult.FieldsUpdated,
            durationMs: Date.now() - startMs,
        });
        return persistResult;
    }

    // ── Stage 4: PK classification ───────────────────────────────────────

    private async stagePKClassify(
        emitter: IntegrationProgressEmitter,
        opts: ConnectorCreationPipelineOptions
    ): Promise<{
        verdicts: ConnectorCreationPipelineResult['PKVerdicts'];
        unresolved: string[];
    }> {
        emitter.stageStart('PKClassify', 'Soft PK classifier for objects still missing a PK');
        const md = opts.Provider ?? Metadata.Provider;
        // NO engine reload here (MJ-RUN-42). This stage used to open with
        //     await IntegrationEngineBase.Instance.Config(true, opts.ContextUser, md);
        // to "see what Persist just wrote". Config(true) reloads ALL EIGHT engine datasets,
        // including every IntegrationObject and IntegrationObjectField row Persist has just written,
        // and then this stage reads none of them: every read below goes through the catalog writer,
        // which queries per call. So it bought nothing and cost a full second copy of the catalog in
        // process memory at the exact moment memory peaks, immediately after the run's largest write.
        // Observed 2026-09-19 (888 objects / 97,414 fields): the run persisted both passes and then
        // died here with `Ineffective mark-compacts near heap limit`, taking classification with it —
        // 412 keys instead of the 797 the same catalog produced the day before.
        //
        // Safe by ORDERING: this is the LAST stage of Run(), so no later stage can observe a staler
        // cache; the discovery heal opens its second pass with its own refresh; and the callers that
        // run this pipeline reload the engine once it returns. RefreshCatalog is no cheaper
        // substitute: the two arrays it reloads ARE the cost. Do not reintroduce a reload here.
        //
        // Read through the writer rather than the cache. On the per-connection catalog the cached
        // rows are read-only projections with no Save(), so the classifier's one write — promoting
        // its nominee to primary key — would have had nothing to write to.
        const writer = BuildCatalogWriter(md, opts.CompanyIntegration, opts.ContextUser);
        const objects = (await writer.ObjectsInScope()).filter(o => o.Status === 'Active');
        // Ask ONCE which objects already have a key. The loop below used to load every object's
        // fields as entity objects just to test `some(IsPrimaryKey)` — 97,414 BaseEntity instances
        // on an 888-object catalog, right after the run's largest write. The keyed majority needs
        // nothing else and is settled from one scan; the entity read is kept for the keyless
        // minority, whose nominee must be Saved.
        const keyedObjectIDs = await writer.KeyedObjectIDs(objects.map(o => String(o.ID)));

        const classifier = new SoftPKClassifier();
        const verdicts: ConnectorCreationPipelineResult['PKVerdicts'] = [];
        const unresolved: string[] = [];

        // The same reading, thresholds and heap floor Introspect uses, so the two long stages agree
        // about what "out of room" means.
        const outOfMemoryPK = (): boolean => ShouldStopForMemory(
            ReadMemorySample(),
            IntegrationConnectorCreationPipeline.HEAP_STOP_FRACTION,
            IntegrationConnectorCreationPipeline.RSS_STOP_FRACTION,
            HEAP_STOP_MIN_HEADROOM_BYTES,
        );
        // This stage runs right after the run's largest write, so it starts wherever Introspect
        // left the heap, and then works a tight loop: a classifier verdict per object and a Save()
        // for each nominee. Two things keep it from being the stage that dies where Introspect
        // learned to stop:
        //  1. YIELD. Every YIELD_EVERY objects, hand the loop back to the event loop so the
        //     collector can run — a loop with no await between allocations never lets it.
        //  2. GATE, and STOP rather than die. Past the memory fraction, stop classifying. The
        //     objects not reached come back unresolved, are emitted as skipped, and ONE warning
        //     says how many and why. A short key list is the symptom a customer sees, and
        //     "we stopped early under memory pressure" is the only honest explanation for it.
        // Observed 2026-09-22 on an 888-object catalog: Persist completed, this stage started the
        // same second, and 44 s later V8 aborted with `Ineffective mark-compacts near heap limit`
        // — 830 objects kept their fields, 46 kept a key, and the run was marked killed.
        const YIELD_EVERY = 25;
        let classifiedCount = 0;
        let shedForMemory = 0;

        for (const obj of objects) {
            if (classifiedCount > 0 && classifiedCount % YIELD_EVERY === 0) {
                await new Promise<void>(resolve => setImmediate(resolve));
                if (outOfMemoryPK()) {
                    shedForMemory = objects.length - classifiedCount;
                    break;
                }
            }
            classifiedCount++;
            if (keyedObjectIDs.has(String(obj.ID).toLowerCase())) {
                emitter.entityGenerated(obj.Name, obj.Name);
                continue;
            }
            const fields = await writer.FieldsForObject(obj.ID);
            const hasPK = fields.some(f => f.IsPrimaryKey);
            if (hasPK) {
                emitter.entityGenerated(obj.Name, obj.Name);
                continue;
            }
            emitter.pkClassifierInvoked(obj.Name);
            const verdict = await classifier.Classify({
                object: obj,
                fields,
                universalConvention: opts.UniversalPKConvention,
                sampleRows: opts.SampleRowsByObject?.[obj.Name],
                llmInference: opts.LLMInference,
            });
            emitter.pkClassifierResult(obj.Name, {
                // How many fields the classifier was actually shown, the names of the first few, and
                // the object id they were read against. Zero names a defect (an empty or failed
                // catalog read); a non-zero count with no nominee is an honest "no signal". The names
                // settle what the count cannot: on 2026-09-27 a connector reported all 34 objects
                // keyless while 30 carried a primary key in the catalog, and the classifier claimed
                // its naming strategy found nothing for objects whose field list contains a column
                // literally named "id" — four theories were argued from that one ambiguous verdict.
                FieldCount: fields.length,
                FieldNames: fields.slice(0, PK_VERDICT_FIELD_NAMES).map(f => f.Name),
                ObjectID: String(obj.ID),
                Confident: verdict.Confident,
                Nominee: verdict.Nominee,
                Confidence: verdict.Confidence,
                Strategy: verdict.Strategy,
                Reason: verdict.Reason,
            });
            verdicts.push({
                ObjectName: obj.Name,
                Confident: verdict.Confident,
                Nominee: verdict.Nominee,
                Confidence: verdict.Confidence,
                Strategy: verdict.Strategy,
                Reason: verdict.Reason,
            });

            if (verdict.Confident && verdict.Nominee) {
                const winning = fields.find(f => f.Name === verdict.Nominee);
                if (winning) {
                    winning.IsPrimaryKey = true;
                    const saved = await winning.Save();
                    if (!saved) {
                        emitter.stageError('PKClassify', `Failed to persist PK on ${obj.Name}.${verdict.Nominee}: ${winning.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                        unresolved.push(obj.Name);
                        continue;
                    }
                    emitter.entityGenerated(obj.Name, obj.Name);
                } else {
                    // Classifier nominated a field that's not in our cache — refuse silently and skip.
                    unresolved.push(obj.Name);
                    emitter.entitySkippedNoPK(obj.Name);
                }
            } else {
                unresolved.push(obj.Name);
                emitter.entitySkippedNoPK(obj.Name);
            }
        }

        if (shedForMemory > 0) {
            // Loud, and on the run stream rather than a server console.
            for (const skipped of objects.slice(objects.length - shedForMemory)) {
                unresolved.push(skipped.Name);
                emitter.entitySkippedNoPK(skipped.Name);
            }
            emitter.warning('PKClassify', 'HOST_MEMORY_PRESSURE',
                `Stopped classifying primary keys after ${classifiedCount} of ${objects.length} objects — the ` +
                `process was at its memory ceiling. The ${shedForMemory} object(s) not reached are reported ` +
                `without a key; re-run discovery with more memory, or a smaller selection, to classify them.`,
                { classified: classifiedCount, total: objects.length, shed: shedForMemory });
        }

        emitter.stageComplete('PKClassify', {
            processed: verdicts.length,
            succeeded: verdicts.filter(v => v.Confident).length,
            skipped: unresolved.length,
        });
        emitter.checkpoint('PKClassify', {
            totalObjects: objects.length,
            verdicts: verdicts.length,
            unresolved: unresolved.length,
        });

        return { verdicts, unresolved };
    }
}
