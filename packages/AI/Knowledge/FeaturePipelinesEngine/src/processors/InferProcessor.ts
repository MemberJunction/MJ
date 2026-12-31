/**
 * @fileoverview Infer processor — for each record, runs an AI Prompt over the record's data and
 * returns the structured result as the record's `ResultPayload`. Write-back is NOT done here: the
 * `WriteBackProcessor` wrapper (added by `RecordProcessExecutor` when an OutputMapping is set, or when any
 * output of the spec has no write target, so its Feature Values commit, preview and report an outcome there)
 * applies the Record Process's OutputMapping uniformly across Action / Agent / Infer work types.
 *
 * Supports DataFeatureSpec context (EntityDocumentID template rendering with __Parent context,
 * QueryID parameterized execution, Field projections), Layer-1 constraint injection, Layer-2
 * constraint validation with OnViolation policies, and lifecycle hooks (P1-6). A Decision pipeline
 * whose spec sets `Escalation` re-runs its below-floor records through an LLM pipeline
 * (see `FeaturePipelineEscalation`).
 *
 * @module @memberjunction/feature-pipelines-engine
 */

import { createHash, randomUUID } from 'node:crypto';
import { BaseEntity, EntityInfo, GetIndexRestrictedFieldNames, type IMetadataProvider, LogError, LogStatus, Metadata, OmitDeniedFieldKeys, RunQuery, RunView } from '@memberjunction/core';
import { MJGlobal, UUIDsEqual, Canonicalize, ComputeContentHashAsync, EscapeSQLString, ResolveMappingRef, ResolveValueMapping, SafeJSONParse } from '@memberjunction/global';
import {
    KnowledgeHubMetadataEngine,
    type MJFeatureValueCacheEntity,
    type MJFeatureValueEntity,
    type MJFeaturePipelineTypeEntity,
    type MJRecordProcessEntity,
    type MJRecordProcessEntity_IRecordProcessChallengerConfig,
} from '@memberjunction/core-entities';
import { ChatMessageRole } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIPromptParams, type AIPromptRunResult, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import {
    IRecordProcessor,
    ProcessorRunSummaryContext,
    RecordProcessorContext,
    RecordRef,
    RecordResult,
    RecordIDs,
    WriteBackValuePreview,
} from '@memberjunction/record-set-processor-base';
import type {
    DeferredRecordWriteSource,
    HumanValueGuard,
    HumanValueGuardSource,
    OutputMappingConfig,
    WithheldTargetSource,
    WithheldWriteBackTargets,
} from '@memberjunction/record-set-processor';
import {
    DataFeatureSpec,
    DataFeatureOutput,
    FeatureValueCacheService,
    type ResolvedConstraint,
    LookupConstraintValues,
    ModelAnswer,
    OutputConstraintResolver,
    ValidateOutputItems,
    RenderConstraintBlock,
    BuildEntityFieldValueLookup,
    type CacheKeyResult,
    type FeatureValueOutputItem,
    ConstraintBlockMissingError,
    ConstraintPromptTemplate,
    IsDecisionPipelineType,
    IsLLMPipelineType,
    LLM_PIPELINE_TYPE,
    validateMaterializationTargets,
    validateSpec,
    type ViolationPolicy,
    type FeaturePipelineFieldValueLookup,
    FindOutputByName,
    OutputTargets,
    FeaturePipelinePin,
    type FeaturePipelinePinData,
    FeaturePipelineVersionRefusedError,
    FeaturePipelineVersionService,
    FeaturePipelineRunResults,
    RederivationRun,
    RederivationSlice,
    type RederivationConfig,
    type FeaturePipelineRecordResult,
    type FeaturePipelineRunPin,
    type RecordFeatureValuesOutcome,
    type TypedFeatureValue,
    FeatureValueWriteAuthorisations,
    ConfidenceFloor,
    type BelowConfidenceOutput,
    PromptTemplateContent,
    type PromptTemplateContentRow,
    type ValueConstraint,
} from '@memberjunction/feature-pipelines';
import { TemplateEngineServer } from '@memberjunction/templates';
import { EntityDocumentCache, EntityDocumentTemplateParser } from '@memberjunction/entity-documents';
import { FeaturePipelineHumanValueGuard } from './FeaturePipelineHumanValueGuard';
import { FeaturePipelinePIIScrubber } from './FeaturePipelinePIIScrubber';
import { EscalationTargetUnresolvableError, FeaturePipelineUnresolvableError } from './FeaturePipelineErrors';
import type { RedactionModeResolver } from '@memberjunction/pii-protection-mj';
import {
    BaseFeaturePipelineDriver,
    type FeaturePipelineComputeHooks,
    type FeaturePipelineComputeResult,
    type FeaturePipelineComputeSuccess,
} from '../drivers/BaseFeaturePipelineDriver';
import { LLMFeaturePipelineDriver } from '../drivers/LLMFeaturePipelineDriver';
import {
    DescribeEscalationFailure,
    FeaturePipelineEscalator,
    type BelowFloorOutput,
    type EscalatedAnswer,
    type EscalationOutcome,
    type FeatureValueKeyParts,
} from './FeaturePipelineEscalation';

/** On a dry run, a Feature Value that would be stored for an output with no write target. */
export interface FeatureValuePreview {
    FeatureName: string;
    Previous: unknown;
    Proposed: unknown;
}

/** What one processing pass has resolved: the pipeline's prompt and driver, and the hashes that version its answers. */
interface PipelineRunState {
    Prompt: MJAIPromptEntityExtended;
    Driver: BaseFeaturePipelineDriver;
    IsCacheable: boolean;
    PromptVersionHash: string;
    ConstraintHash: string;
    /** The pipeline's pin: prompt version, primary model, parameters and spec. */
    Pin: FeaturePipelinePinData;
    /** SHA-256 of {@link Pin}. */
    PinHash: string;
    /** Each output's resolved constraint, lookup rows included (see {@link InferProcessor.ResolveConstraints}). */
    ResolvedConstraints: Map<string, ResolvedConstraint | null>;
}

/** Records that share a Dedup Cache key, computed once through the first of them. */
interface CacheKeyGroup {
    keyInfo?: CacheKeyResult;
    records: RecordRef[];
}

/** A key group's first record, what the driver computed for it, and the outputs below the escalation floor. */
interface ComputedSample {
    Group: CacheKeyGroup;
    Sample: RecordRef;
    Computed: FeaturePipelineComputeResult;
    BelowFloor: BelowFloorOutput[];
    /** The sample is a stale value the run's re-derivation budget could not pay for: no call was made. */
    Deferred?: boolean;
}

/** What {@link InferProcessor.UpsertFeatureValues} writes for one record; the key parts (pin, input hash) are required. */
export interface FeatureValueWriteParams {
    Record: RecordRef;
    Context: RecordProcessorContext;
    /** The pipeline's payload the outputs are read from (by each output's Ref); `unknown` at that boundary. */
    Payload: unknown;
    OmitValues?: boolean;
    Reasoning?: string | null;
    Confidence?: number | null;
    OutputConfidence?: Record<string, number>;
    PromptID?: string | null;
    ConstraintHash?: string | null;
    AIPromptRunID?: string | null;
    FeatureValueCacheID?: string | null;
    /** SHA-256 of the record's normalised inputs (its cache key hash), part of the Feature Value key. */
    InputHash: string | null;
    /** The pin that computed the values: its prompt version hash, primary model and parameters hash are part of the key. */
    Pin: FeaturePipelinePinData;
}

/** Target-scoped materialization state for escalated key-group siblings (F-3). */
interface EscalatedSiblingMaterializer {
    /** Pre-rehydration scrubbed payload in the target pipeline's output shape. */
    TargetScrubbedPayload: unknown;
    /** Target pipeline outputs used to project rehydrated payloads into the parent's Refs. */
    TargetOutputs: DataFeatureOutput[];
    /** Target pipeline display name for failure reporting if a sibling violates parent constraints. */
    PipelineName: string;
    /** Escalation trigger reason for failure reporting. */
    EscalationReason: string;
    /** Escalation note header line without target model reasoning. */
    EscalationNotePrefix: string;
    /** Rehydrates `TargetScrubbedPayload` using the target processor's own scrubber, spec, and field order. */
    MaterializeOnTarget: (record: RecordRef, scrubbedPayload: unknown) => Promise<{ Payload: unknown; Rehydrated: boolean }>;
}

/** The Feature Value fields a key group's sample was written with, shared by the group's other records. */
type GroupFeatureValues = Omit<FeatureValueWriteParams, 'Record'> & {
    /** Present on escalated key groups so siblings materialize through the target processor (F-3). */
    EscalatedSibling?: EscalatedSiblingMaterializer;
};

/** A sample's final result, and the Feature Values its group's other records get (absent when it failed). */
interface FinalizedSample {
    Result: FeaturePipelineRecordResult;
    FeatureValues?: GroupFeatureValues;
}

/** Whether a value is a plain JSON object (not null, not an array). */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Runs an AI Prompt per record and returns its structured output (write-back is the wrapper's job).
 * After a version change the run re-derives only a budgeted, single-flight slice of the stale values:
 * {@link Preflight} estimates the re-derivation, stores the estimate on the run before its first prompt call, takes the
 * Record Process's re-derivation lease and picks the slice (the oldest stale values, up to `maxValuesPerRun`); a stale
 * record outside the slice is `Skipped` with no call, each call of a stale record reserves its estimated cost first
 * (`maxUsdPerRun`), the lease is renewed before each batch, the run summary carries `Rederivation`, and
 * {@link BuildRunSummary} releases the lease.
 *
 * A pipeline whose spec sets `Escalation` computes a whole batch before recording any of it, so its batch
 * path does not call {@link ProcessRecord} once per record: an extension that overrides `ProcessRecord`
 * does not see those records.
 */
export class InferProcessor implements IRecordProcessor, HumanValueGuardSource, DeferredRecordWriteSource, WithheldTargetSource {
    /** Default dry-run sample cap for Infer pipelines over a stored scope (every previewed record calls the model). */
    public readonly DefaultDryRunSampleSize = 25;

    /** An Infer run that completed with one or more failed records ends with status `Failed`. */
    public readonly FailRunOnRecordError = true;

    /** The driver resolution, started on first use and shared by every record this processor runs. */
    private driverResolution?: Promise<BaseFeaturePipelineDriver>;

    /** The escalation of below-floor decisions, created on first use when the spec has `Escalation`. */
    private _escalator?: FeaturePipelineEscalator;

    /** How many records this processor has escalated. */
    private escalatedRecordCount = 0;

    /** Whether this processor writes its records' `MJ: Feature Values` (off on a Decision pipeline's escalation target). */
    public WritesHistory = true;

    /** The pipeline version this run computes under (part of the Feature Value key); null until resolved. */
    protected PipelineVersion: number | null = null;

    /** The pin hash the run resolved {@link PipelineVersion} for; a record computed under another pin is not written under it. */
    private versionPinHash: string | null = null;

    /** Dry runs only: why the real run would be refused by the version registry; each record's result warns of it. */
    private dryRunRefusal: string | null = null;

    /** Each record's Feature Values before this batch first wrote them, by record ID then feature (one batch only). */
    private previousFeatureValues = new Map<string, Record<string, TypedFeatureValue | null>>();

    /** The pin and input hash each record of the current batch was written under, by record ID; same lifecycle. */
    private featureValueKeys = new Map<string, FeatureValueKeyParts>();

    /** What each record of the current dry-run batch would store for its outputs with no write target, by record ID; same lifecycle. */
    private featureValuePreviews = new Map<string, FeatureValuePreview[]>();

    /** The last pin resolved, and the inputs it was computed from (see {@link ResolvePin}). */
    private resolvedPin?: { Fingerprint: string; Pin: FeaturePipelinePinData };

    /** The prompt's template text in the database at the last {@link SyncPromptTemplateText}; what the pin hashes. */
    private promptTemplateText?: string;

    /** The template content read for a run (see {@link SyncPromptTemplateText}): reused while the run and template match. */
    private templateRead?: { ProcessRunID: string | undefined; TemplateID: string; Row: PromptTemplateContentRow | undefined };

    /** The run and template the template engine was last reloaded for, and whether a reload that did not help was logged. */
    private templateReload?: { ProcessRunID: string | undefined; TemplateID: string; Logged: boolean };

    /** Resolved constraints per output name, with lookup rows loaded; started once (a processor serves one run). */
    private resolvedConstraints?: Promise<Map<string, ResolvedConstraint | null>>;

    /** The map {@link ResolveConstraints} last produced, for the synchronous {@link ConstraintHash} getter. */
    private lastResolvedConstraints?: Map<string, ResolvedConstraint | null>;

    /** Whether Feature Value writes wait for the record's write-back unit ({@link DeferFeatureValuesToWriteBack}). */
    private deferFeatureValues = false;

    /** Each record's Feature Value writes waiting for its write-back, in order, by record ID (deferred mode only). */
    private pendingFeatureValues = new Map<string, FeatureValueWriteParams[]>();

    /** Champion prompt data captured during compute hooks, keyed by record ID, for mirror invocation by the shadow challenger. */
    private championPromptDataByRecord = new Map<string, Record<string, unknown>>();

    /** Champion user message captured during compute hooks, keyed by record ID, for mirror invocation by the shadow challenger. */
    private championUserMessageByRecord = new Map<string, string | null>();

    private _challengerConfig: MJRecordProcessEntity_IRecordProcessChallengerConfig | null = null;

    /** The per-run re-derivation budget (`rederivation` in the Record Process configuration; the defaults when absent). */
    public RederivationConfig: RederivationConfig = RederivationSlice.ConfigOf(null);

    /** This run's re-derivation slice, when the pipeline had stale values at {@link Preflight}. */
    private rederivation: RederivationRun | null = null;

    /** Each record's prompt-call cost, as its prompt result reported it (the re-derivation budget settles on it). */
    private readonly callCosts = new Map<string, number>();

    /**
     * Optional shadow challenger configuration read from `RecordProcess.ChallengerConfigurationObject`.
     * Only `'Infer'` challenger configurations are accepted on `InferProcessor`; a mismatched `WorkType` is logged
     * once at configuration time and ignored.
     */
    public get ChallengerConfig(): MJRecordProcessEntity_IRecordProcessChallengerConfig | null {
        return this._challengerConfig;
    }

    public set ChallengerConfig(value: MJRecordProcessEntity_IRecordProcessChallengerConfig | null) {
        if (value && value.WorkType !== 'Infer') {
            LogError(
                `InferProcessor: skipping ChallengerConfigurationObject with mismatched WorkType '${String(value.WorkType)}' (expected 'Infer').`,
            );
            this._challengerConfig = null;
            return;
        }
        this._challengerConfig = value;
    }

    /** Injectable RNG (`[0, 1)`) for deterministic shadow sampling in tests. */
    public ChallengerRng: () => number = () => Math.random();

    /** Optional injectable `RedactionModeResolver` override for unit tests without live DB access. */
    public PIIModeResolver?: RedactionModeResolver;

    /** Number of PII scrub calls in this run where Stage-2 verification degraded under a Stage-1-only fallback profile. */
    public get PIIStage2DegradedCount(): number {
        return this.piiScrubber?.Stage2DegradedCount ?? 0;
    }

    /** Lazily created per-processor PII scrubber when `redactionModeID` is configured. */
    private piiScrubber?: FeaturePipelinePIIScrubber;

    /** True when `redactionModeID` was inherited from an escalating Decision pipeline rather than set on this row. */
    private piiRedactionInherited = false;

    /** Effective PII protection policy from `spec.PIIProtection` or inherited from an escalating Decision pipeline. */
    private effectivePIIProtection?: DataFeatureSpec['PIIProtection'];

    /**
     * Pre-rehydration scrubbed payload retained briefly during batch cache-miss fan-out so each
     * non-sample record in the key group rehydrates against its own vault rather than inheriting
     * the sample record's rehydrated PII.
     */
    private readonly scrubbedPayloadByRecord = new Map<string, unknown>();

    /** Maximum number of concurrent in-flight shadow challenger tasks per processor. */
    public MaxInFlightShadow = 64;

    private readonly inFlightShadowTasks = new Set<Promise<void>>();
    private droppedShadowCount = 0;

    /** Number of currently active background shadow challenger tasks. */
    public get InFlightShadowCount(): number {
        return this.inFlightShadowTasks.size;
    }

    /** Number of sampled shadow challenger tasks dropped because `InFlightShadowCount >= MaxInFlightShadow`. */
    public get DroppedShadowCount(): number {
        return this.droppedShadowCount;
    }

    /** Wait for all currently in-flight background shadow challenger tasks to settle. */
    public async FlushShadowInFlight(): Promise<void> {
        while (this.inFlightShadowTasks.size > 0) {
            await Promise.allSettled(Array.from(this.inFlightShadowTasks));
        }
    }

    /**
     * @param promptID - The `MJ: AI Prompts` ID to run for each record.
     * @param inputMapping - Mapping shaping the data passed to the prompt; undefined for the default (`{ record }`).
     * @param spec - The DataFeatureSpec defining outputs, constraints, and caching policy; undefined when there is none.
     * @param outputMappingText - The Record Process's OutputMapping text, part of the spec hash (null when it has none).
     */
    constructor(
        protected readonly promptID: string,
        protected readonly inputMapping: Record<string, string> | undefined,
        protected spec: DataFeatureSpec | undefined,
        protected readonly outputMappingText: string | null,
        protected redactionModeID: string | null = null,
    ) {}

    /**
     * Builds the processor for an Infer Feature Pipeline from its `MJ: Record Processes` row: parses and
     * validates the DataFeatureSpec in `Configuration` (and its materialization targets), and creates the
     * spec's `ProcessorExtensionKey` subclass when it names one. `RecordProcessExecutor` builds every
     * Infer pipeline this way, and so does a Decision pipeline's escalation to an LLM pipeline.
     *
     * @param rp - The pipeline's row (WorkType `Infer`).
     * @param provider - The provider whose metadata the materialization targets are checked against (default: the global one).
     * @param inheritedPII - Optional PII protection inherited from an escalating Decision pipeline when the target row sets no `RedactionModeID` (F-6).
     * @throws Error when the row has no PromptID, its Configuration is not valid JSON, its spec or
     * materialization targets are invalid, or its ProcessorExtensionKey is not registered.
     */
    public static FromRecordProcess(
        rp: MJRecordProcessEntity,
        provider?: IMetadataProvider,
        inheritedPII?: {
            RedactionModeID?: string | null;
            PIIProtection?: DataFeatureSpec['PIIProtection'];
            PIIModeResolver?: RedactionModeResolver;
        }
    ): InferProcessor {
        if (!rp.PromptID) {
            throw new Error(`Record Process '${rp.Name}': WorkType=Infer requires PromptID`);
        }
        // unparseable mapping JSON (SafeJSONParse answers null) falls back to the default mapping, as an absent one does
        const inputMapping = (rp.InputMapping ? SafeJSONParse<Record<string, string>>(rp.InputMapping) : null) || undefined;
        let spec = InferProcessor.parseSpec(rp, provider);
        const ownRedactionModeID = rp.RedactionModeID?.trim() || null;
        const inheritedRedactionModeID = !ownRedactionModeID ? (inheritedPII?.RedactionModeID?.trim() || null) : null;
        const redactionModeID = ownRedactionModeID ?? inheritedRedactionModeID ?? null;
        const effectivePIIProtection =
            spec?.PIIProtection ?? (inheritedRedactionModeID ? inheritedPII?.PIIProtection : undefined);
        if (spec && !spec.PIIProtection && effectivePIIProtection) {
            spec = { ...spec, PIIProtection: effectivePIIProtection };
        }
        let processor: InferProcessor;
        if (spec?.ProcessorExtensionKey) {
            const custom = MJGlobal.Instance.ClassFactory.CreateInstance<InferProcessor>(InferProcessor, spec.ProcessorExtensionKey, rp.PromptID, inputMapping, spec, rp.OutputMapping || null, redactionModeID);
            if (custom && custom.constructor !== InferProcessor) {
                processor = custom;
            } else {
                throw new Error(`Record Process '${rp.Name}': ProcessorExtensionKey '${spec.ProcessorExtensionKey}' not found in ClassFactory`);
            }
        } else {
            processor = new InferProcessor(rp.PromptID, inputMapping, spec, rp.OutputMapping || null, redactionModeID);
        }
        // Always assign PII policy post-construction so ProcessorExtensionKey subclasses written against
        // the legacy 4-argument constructor cannot silently drop RedactionModeID or inherited PIIProtection (F-1).
        processor.applyEffectivePIIPolicy(redactionModeID, effectivePIIProtection, inheritedRedactionModeID !== null);
        if (inheritedPII?.PIIModeResolver) {
            processor.PIIModeResolver = inheritedPII.PIIModeResolver;
        }
        processor.RederivationConfig = RederivationSlice.ConfigOf(rp.Configuration);

        try {
            if (rp.ChallengerConfigurationObject) {
                processor.ChallengerConfig = rp.ChallengerConfigurationObject;
            }
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            LogError(`InferProcessor.CreateFromRecordProcess: invalid ChallengerConfiguration on RecordProcess '${rp.ID}': ${msg}`);
            processor.ChallengerConfig = null;
        }
        return processor;
    }

    /** Parses and validates the DataFeatureSpec in an Infer pipeline row's `Configuration`; undefined when it has none. */
    private static parseSpec(rp: MJRecordProcessEntity, provider?: IMetadataProvider): DataFeatureSpec | undefined {
        let spec: DataFeatureSpec | undefined;
        if (rp.Configuration && rp.Configuration.trim().length > 0) {
            try {
                spec = JSON.parse(rp.Configuration) as DataFeatureSpec;
            } catch (e) {
                throw new Error(`Record Process '${rp.Name}': Configuration is invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
            }
            const issues = validateSpec(spec);
            const errors = issues.filter((i) => i.Severity === 'error');
            if (errors.length > 0) {
                throw new Error(`Record Process '${rp.Name}': invalid DataFeatureSpec in Configuration: ${errors.map((err) => err.Message).join('; ')}`);
            }

            const targetProvider = provider ?? Metadata.Provider;
            if (targetProvider && rp.EntityID) {
                const materializationIssues = validateMaterializationTargets(spec, targetProvider, rp.EntityID);
                const matErrors = materializationIssues.filter((i) => i.Severity === 'error');
                if (matErrors.length > 0) {
                    throw new Error(`Record Process '${rp.Name}': invalid materialization targets: ${matErrors.map((err) => `${err.Field ? `[${err.Field}] ` : ''}${err.Message} Fix: ${err.FixRecommendation}`).join('; ')}`);
                }
            }
        }
        return spec;
    }

    /** The pipeline's DataFeatureSpec, when it has one. */
    public get Spec(): DataFeatureSpec | undefined {
        return this.spec;
    }

    /** The `MJ: AI Prompts` ID this processor runs for each record. */
    public get PromptID(): string {
        return this.promptID;
    }

    /** The hash that versions this pipeline's output constraints, including the allowed values the run resolved. */
    public get ConstraintHash(): string {
        return this.computeConstraintHash(this.spec, this.lastResolvedConstraints);
    }

    /**
     * How many records this processor has escalated to its spec's `Escalation` pipeline. A processor
     * serves one run, so this is the run's count. It counts every record whose answer was escalated,
     * including the records that shared a Dedup Cache key with one, and the escalations that failed.
     */
    public get EscalatedRecordCount(): number {
        return this.escalatedRecordCount;
    }

    /** A record's Feature Values before this processor first wrote them in the current batch; undefined when it wrote none. */
    public PreviousFeatureValues(recordID: string): Readonly<Record<string, TypedFeatureValue | null>> | undefined {
        return this.previousFeatureValues.get(recordID);
    }

    /** The guard write-back uses to keep values a person entered; undefined when the run has no pipeline, entity or spec. */
    public CreateHumanValueGuard(record: RecordRef, context: RecordProcessorContext): HumanValueGuard | undefined {
        if (!context.RecordProcessID || !context.EntityID || !this.spec) {
            return undefined;
        }
        return new FeaturePipelineHumanValueGuard({
            RecordProcessID: context.RecordProcessID, EntityID: context.EntityID, Record: record, Context: context, Spec: this.spec,
            PreviousValues: () => this.PreviousFeatureValues(record.RecordID),
        });
    }

    /** Enriches the output mapping with `fieldLookups` from `spec.Outputs` and reports whether any output has no write target. */
    public PrepareOutputMapping(mapping: Record<string, unknown> | undefined): { OutputMapping?: Record<string, unknown>; HasUnmappedWrites?: boolean } {
        const outputMapping = mapping ? ({ ...mapping } as OutputMappingConfig) : undefined;
        if (outputMapping?.fields && this.spec?.Outputs) {
            for (const out of this.spec.Outputs) {
                if (out.Target && out.Target.Mode === 'field') {
                    const fieldName = out.Target.EntityFieldName;
                    if (outputMapping.fields[fieldName] && (out.Target.LookupMatchField || out.Target.OnLookupMiss)) {
                        outputMapping.fieldLookups = outputMapping.fieldLookups ? { ...outputMapping.fieldLookups } : {};
                        if (!outputMapping.fieldLookups[fieldName]) {
                            outputMapping.fieldLookups[fieldName] = {
                                matchField: out.Target.LookupMatchField ?? 'Name',
                                onLookupMiss: out.Target.OnLookupMiss ?? 'null',
                            };
                        }
                    }
                }
            }
        }
        return {
            OutputMapping: outputMapping as Record<string, unknown> | undefined,
            HasUnmappedWrites: this.spec?.Outputs?.some((o) => !OutputTargets.HasWriteTarget(o)) === true,
        };
    }

    /** Builds the Feature Pipeline run summary (and `WouldRefuse` on a dry run) from the run's counts and per-record results. */
    public BuildRunSummary(context: ProcessorRunSummaryContext): { ResultSummary?: unknown; WouldRefuse?: string } {
        const built = FeaturePipelineRunResults.Build(
            context.RecordProcessID || '',
            context.Counts,
            context.Results,
            context.Status,
            this.CurrentRunPin(),
            this.CurrentRunRefusal(),
            context.DryRun,
        );
        if (this.rederivation) {
            built.ResultSummary.Rederivation = this.rederivation.Result();
            // The run is over: stop renewing and release the lease. The record-set processor offers no awaited
            // end-of-run hook, so the release is not awaited; a failed release is logged, and the lease lapses on
            // its own once the run has ended.
            this.rederivation.End().catch((e: unknown) =>
                LogError(`InferProcessor: releasing the re-derivation lease failed: ${e instanceof Error ? e.message : String(e)}`),
            );
        }
        return built;
    }

    /** Queues this processor's Feature Value writes for the write-back unit that wraps it ({@link WriteDeferredFeatureValues}). */
    public DeferFeatureValuesToWriteBack(): void {
        this.deferFeatureValues = true;
    }

    /** Generic `DeferredRecordWriteSource` hook delegating to {@link DeferFeatureValuesToWriteBack}. */
    public DeferRecordWritesToWriteBack(): void {
        this.DeferFeatureValuesToWriteBack();
    }

    /**
     * Saves a record's queued Feature Value writes on the write-back unit's `provider`; null when none were queued.
     * @throws Error naming the record when a write fails (the write-back unit then rolls back)
     */
    public async WriteDeferredFeatureValues(recordID: string, provider: IMetadataProvider): Promise<RecordFeatureValuesOutcome | null> {
        const queued = this.pendingFeatureValues.get(recordID);
        this.pendingFeatureValues.delete(recordID);
        if (!queued || queued.length === 0) {
            return null;
        }
        // The capture belongs to this unit's first write, not to an earlier pass over the same record.
        this.previousFeatureValues.delete(recordID);
        const total: RecordFeatureValuesOutcome = { Upserted: 0, Unchanged: 0, Closed: 0, Previous: {} };
        for (const params of queued) {
            const outcome = await this.WriteFeatureValuesOn(params, provider);
            total.Upserted += outcome.Upserted;
            total.Unchanged += outcome.Unchanged;
            total.Closed += outcome.Closed;
        }
        total.Previous = { ...this.previousFeatureValues.get(recordID) };
        this.rederivation?.MarkRederived(recordID);
        return total;
    }

    /** Generic `DeferredRecordWriteSource` hook delegating to {@link WriteDeferredFeatureValues}. */
    public async WriteDeferredRecordValues(recordID: string, provider: IMetadataProvider): Promise<RecordFeatureValuesOutcome | null> {
        return this.WriteDeferredFeatureValues(recordID, provider);
    }

    /** Drops a record's queued Feature Value writes: its result failed, so it gets no write-back. */
    public DiscardDeferredFeatureValues(recordID: string): void {
        this.pendingFeatureValues.delete(recordID);
    }

    /** Generic `DeferredRecordWriteSource` hook delegating to {@link DiscardDeferredFeatureValues}. */
    public DiscardDeferredRecordValues(recordID: string): void {
        this.DiscardDeferredFeatureValues(recordID);
    }

    /** One queued write on the unit's provider; a failure names the record. */
    protected async WriteFeatureValuesOn(params: FeatureValueWriteParams, provider: IMetadataProvider): Promise<RecordFeatureValuesOutcome> {
        try {
            return await this.WriteFeatureValues({ ...params, Context: { ...params.Context, Provider: provider } });
        } catch (e) {
            throw new Error(`Feature Value write failed for record '${params.Record.RecordID}': ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        }
    }

    /** The pin and input hash a record's result was computed under in this batch; undefined when it did not succeed. */
    public FeatureValueKeyOf(recordID: string): FeatureValueKeyParts | undefined {
        return this.featureValueKeys.get(recordID);
    }

    /** The pre-rehydration scrubbed payload computed for a record in this batch when PII redaction is active (F-2). */
    public ScrubbedPayloadOf(recordID: string): unknown | undefined {
        return this.scrubbedPayloadByRecord.get(recordID);
    }

    /**
     * Materializes a pre-rehydration scrubbed payload for `record` using THIS processor's own PII
     * scrubber, spec, and canonical field order, releasing the record's ephemeral vault on exit (F-3).
     */
    public async MaterializeScrubbedPayload(
        record: RecordRef,
        scrubbedPayload: unknown,
        context: RecordProcessorContext
    ): Promise<{ Payload: unknown; Rehydrated: boolean }> {
        const scrubber = this.getPiiScrubber();
        if (!scrubber || !(await scrubber.ShouldRehydrateOutputs(context.ContextUser, context.Provider))) {
            return { Payload: scrubbedPayload, Rehydrated: false };
        }
        await this.ensureRecordsLoaded([record], context);
        try {
            const { Payload, Rehydrated } = await this.materializeScrubbedPayloadForRecord(
                record,
                scrubbedPayload,
                context
            );
            return { Payload, Rehydrated };
        } finally {
            scrubber.ClearRecordVault(record.RecordID);
        }
    }

    /**
     * Run-level checks before the first record: the prompt template renders the constraint block, and the version
     * registry's run gate resolves the version the run writes under.
     * @throws Error when the prompt or driver cannot be resolved
     * @throws ConstraintBlockMissingError when the prompt template does not render the constraint block
     * @throws FeaturePipelineVersionRefusedError when the run may not write under the pipeline's current version
     */
    public async Preflight(context: RecordProcessorContext): Promise<void> {
        const run = await this.resolveRunState(context);
        if ('ErrorMessage' in run) {
            throw new Error(run.ErrorMessage);
        }
        const missingBlock = ConstraintPromptTemplate.DescribeMissingBlock(this.spec, run.Prompt.Name, this.promptTemplateText ?? run.Prompt.TemplateText);
        if (missingBlock) {
            throw new ConstraintBlockMissingError(run.Prompt.Name, missingBlock);
        }
        if (!context.RecordProcessID) {
            return;
        }
        if (this.WritesHistory) {
            await this.ResolvePipelineVersion(context, context.RecordProcessID, run.Pin, run.PinHash);
            await this.BeginRederivation(context, context.RecordProcessID, run);
        } else if (this.spec?.Activation) {
            // an escalation target registers no versions of its own; a gated one may still only compute a passed version
            this.assertInheritedRedactionAllowedOnGatedTarget(context.RecordProcessID, this.spec.Activation.GoldenSetTestID);
            await FeaturePipelineVersionService.Instance.AssertRunnable({
                RecordProcessID: context.RecordProcessID, Pin: run.Pin, Activation: this.spec.Activation,
                ContextUser: context.ContextUser, Provider: context.Provider,
            });
        }
    }

    /**
     * Enforces effective PII redaction settings post-construction so custom `ProcessorExtensionKey`
     * subclasses using the legacy 4-argument constructor cannot silently drop `redactionModeID` or
     * inherited `PIIProtection` settings (F-1).
     */
    private applyEffectivePIIPolicy(
        redactionModeID: string | null,
        effectivePIIProtection: DataFeatureSpec['PIIProtection'] | undefined,
        inheritedFromEscalationParent: boolean
    ): void {
        this.redactionModeID = redactionModeID;
        if (this.redactionModeID !== redactionModeID) {
            throw new Error(
                `InferProcessor subclass '${this.constructor.name}' failed to retain RedactionModeID '${redactionModeID}'; refusing to run without PII protection.`
            );
        }
        this.piiRedactionInherited = inheritedFromEscalationParent;
        this.effectivePIIProtection = effectivePIIProtection;
        if (effectivePIIProtection && this.spec && !this.spec.PIIProtection) {
            this.spec = { ...this.spec, PIIProtection: effectivePIIProtection };
        }
        this.piiScrubber = undefined;
        this.resolvedPin = undefined;
    }

    /**
     * Rejects an activation-gated escalation target whose `RedactionModeID` was inherited from its
     * escalating Decision pipeline: the target's golden-set test and Version Steward evaluate only
     * the target row's own configuration, so an inherited pin could never be activated (F-2).
     */
    private assertInheritedRedactionAllowedOnGatedTarget(recordProcessID: string, goldenSetTestID: string): void {
        if (!this.piiRedactionInherited || !this.redactionModeID) {
            return;
        }
        throw new FeaturePipelineVersionRefusedError(
            `Feature Pipeline ${recordProcessID} is activation-gated (MJ: Tests ID ${goldenSetTestID}) and has no RedactionModeID of its own, ` +
            `so inheriting RedactionModeID '${this.redactionModeID}' from its escalating Decision pipeline produces a pin that its golden-set test ` +
            `and Version Steward cannot evaluate or activate. Set RedactionModeID (and matching PIIProtection settings, if needed) directly on ` +
            `the target pipeline and re-run its golden-set test (MJ: Tests ID ${goldenSetTestID}).`,
            null
        );
    }

    /**
     * The re-derivation slice of a real run after a version change: reads the stale values,
     * estimates them, takes the lease and stores the estimate on the run's own Process Run before any prompt call. A
     * dry run, a run with no Process Run or no version, and a pipeline with nothing stale take no slice.
     * @throws Error when a read, the lease or the store fails (the run is refused before its first record)
     */
    protected async BeginRederivation(context: RecordProcessorContext, recordProcessID: string, run: PipelineRunState): Promise<void> {
        this.rederivation = null;
        // a provider that describes no Feature Value store holds no stale value
        const hasValueStore = context.Provider.EntityByName('MJ: Feature Values') !== undefined;
        if (context.DryRun === true || !context.ProcessRunID || this.PipelineVersion === null || !hasValueStore) {
            return;
        }
        this.rederivation = await RederivationRun.Begin({
            RecordProcessID: recordProcessID, ProcessRunID: context.ProcessRunID, Config: this.RederivationConfig,
            Change: {
                ToVersion: this.PipelineVersion, PromptID: run.Pin.PromptID, PromptVersionHash: run.Pin.PromptVersionHash, ConstraintHash: run.ConstraintHash,
                AIModelID: run.Pin.AIModelID, ParametersHash: run.Pin.ParametersHash,
            },
            Provider: context.Provider, ContextUser: context.ContextUser,
        });
        if (this.rederivation) {
            const interim = FeaturePipelineRunResults.Interim(recordProcessID, this.RunPinOf(run.Pin), this.rederivation.Result());
            await FeaturePipelineRunResults.StoreInterim(context.ProcessRunID, interim, context.Provider, context.ContextUser);
        }
    }

    /** The result of a stale record this run does not re-derive: Skipped, no call, no watermark (a later run continues). */
    protected static DeferredResult(): FeaturePipelineRecordResult {
        return { Status: 'Skipped', RederivationDeferred: true };
    }

    /** True when this run's re-derivation slice keeps `recordID` from being computed now. */
    protected IsRederivationDeferred(recordID: string): boolean {
        return this.rederivation !== null && !this.rederivation.Admits(recordID);
    }

    /**
     * Keeps the version this run writes under, the pin hash it was resolved for and, on a dry run, why a real run would be refused.
     * @throws FeaturePipelineVersionRefusedError when the run may not write under the pipeline's current version
     */
    protected async ResolvePipelineVersion(context: RecordProcessorContext, recordProcessID: string, pin: FeaturePipelinePinData, pinHash: string): Promise<void> {
        const resolved = await FeaturePipelineVersionService.Instance.ResolveForRun({
            RecordProcessID: recordProcessID, Pin: pin, Activation: this.spec?.Activation,
            TriggeredBy: context.TriggeredBy, DryRun: context.DryRun, ContextUser: context.ContextUser, Provider: context.Provider,
        });
        this.PipelineVersion = resolved.Version;
        this.versionPinHash = pinHash;
        this.dryRunRefusal = resolved.WouldRefuse || null;
    }

    /**
     * The pin of this processor's current run state (prompt, model, parameters, spec).
     * @throws FeaturePipelineUnresolvableError when the prompt or driver cannot be resolved
     */
    public async ResolveRunPin(context: RecordProcessorContext): Promise<FeaturePipelinePinData> {
        const run = await this.resolveRunState(context);
        if ('ErrorMessage' in run) {
            throw new FeaturePipelineUnresolvableError(run.ErrorMessage);
        }
        return run.Pin;
    }

    /** The resolved output constraints (with lookup rows) of this processor; the golden-set driver scores with them. */
    public async GetResolvedConstraints(context: RecordProcessorContext): Promise<Map<string, ResolvedConstraint | null>> {
        return this.ResolveConstraints(context);
    }

    /**
     * Computes and records one record. The champion inputs its compute captured for a challenger
     * ({@link dispatchChallengerIfConfigured}) are dropped when it ends, however it ends: the challenger has taken them by
     * then, or never will (the record failed before its Feature Value write). A run that calls this per record, as
     * `RecordSetProcessor` does, never starts a batch ({@link ResetBatchState}), so they would otherwise stay in memory.
     */
    public async ProcessRecord(
        record: RecordRef,
        context: RecordProcessorContext,
        options?: { skipLookup?: boolean; keyInfo?: CacheKeyResult; retainScrubbedForFanOut?: boolean }
    ): Promise<FeaturePipelineRecordResult> {
        if (this.IsRederivationDeferred(record.RecordID)) {
            return InferProcessor.DeferredResult();
        }
        try {
            return await this.processOneRecord(record, context, options);
        } finally {
            this.championPromptDataByRecord.delete(record.RecordID);
            this.championUserMessageByRecord.delete(record.RecordID);
            this.piiScrubber?.ClearRecordVault(record.RecordID);
            if (!options?.retainScrubbedForFanOut && this.WritesHistory) {
                this.scrubbedPayloadByRecord.delete(record.RecordID);
            }
        }
    }

    /** {@link ProcessRecord}'s work: the Dedup Cache lookup, then the driver's compute and the record's finalization. */
    private async processOneRecord(
        record: RecordRef,
        context: RecordProcessorContext,
        options?: { skipLookup?: boolean; keyInfo?: CacheKeyResult; retainScrubbedForFanOut?: boolean }
    ): Promise<FeaturePipelineRecordResult> {
        const dry = context.DryRun === true;
        await this.ensureRecordsLoaded([record], context);
        const run = await this.resolveRunState(context);
        if ('ErrorMessage' in run) {
            return { Status: 'Failed', ErrorMessage: run.ErrorMessage };
        }
        const { Prompt: prompt, PromptVersionHash: promptVersionHash, ConstraintHash: constraintHash } = run;
        let keyInfo: CacheKeyResult | undefined;

        // P1-7c Dedup Cache lookup
        if (run.IsCacheable) {
            keyInfo =
                options?.keyInfo ??
                (await this.computeCacheKeyForRecord(record, this.spec?.Caching?.KeyFields, context));

            // BypassCache treats every key as a miss (an evaluation measures the model, not the cache)
            if (!options?.skipLookup && context.BypassCache !== true) {
                const cached = await FeatureValueCacheService.Instance.Lookup({
                    recordProcessID: context.RecordProcessID,
                    scope: this.spec?.Caching?.Scope,
                    promptID: prompt.ID,
                    promptVersionHash,
                    constraintHash,
                    aiModelID: run.Pin.AIModelID,
                    parametersHash: run.Pin.ParametersHash,
                    keyHash: keyInfo.keyHash,
                    // A dry run reads the cache without counting the hit
                    recordHit: !dry,
                    contextUser: context.ContextUser,
                    provider: context.Provider,
                });

                if (cached) {
                    if (this.IsRederivationDeferred(record.RecordID)) {
                        return InferProcessor.DeferredResult();
                    }
                    let cachedPayload = JSON.parse(cached.OutputsJSON);
                    if (typeof cachedPayload === 'string') {
                        try {
                            cachedPayload = JSON.parse(cachedPayload);
                        } catch {
                            // keep as string
                        }
                    }
                    if (this.getPiiScrubber()) {
                        this.scrubbedPayloadByRecord.set(record.RecordID, cachedPayload);
                    }
                    const { Payload: materializedPayload, Annotations: annotations } =
                        await this.materializeScrubbedPayloadForRecord(record, cachedPayload, context);
                    return this.WithFeatureValues({
                        Status: 'Succeeded',
                        ResultPayload: materializedPayload,
                        AIPromptRunID: cached.AIPromptRunID ?? undefined,
                        PromptVersionHash: promptVersionHash,
                        FeatureValueCacheID: cached.ID,
                        ...(annotations.OutputConfidence ? { Confidence: annotations.OutputConfidence } : {}),
                    }, {
                        Record: record,
                        Context: context,
                        Payload: materializedPayload,
                        ...annotations,
                        PromptID: prompt.ID,
                        ConstraintHash: constraintHash,
                        AIPromptRunID: cached.AIPromptRunID,
                        FeatureValueCacheID: cached.ID,
                        InputHash: keyInfo.keyHash,
                        Pin: run.Pin,
                    });
                }
            }
        }

        // The pipeline type's driver turns the record's context into its outputs (for LLM: the prompt run and its hooks)
        const sample = await this.computeSample({ keyInfo, records: [record] }, context, run);
        // A decision below the escalation floor escalates; any other answer is validated and recorded as it is
        const [finalized] = await this.finalizeSamples([sample], context, run);
        return finalized.Result;
    }

    /** Prefers a non-stale record as the key-group sample so re-derivation budget or lease state does not defer fresh records. */
    private selectGroupSample(group: CacheKeyGroup): RecordRef {
        if (!this.rederivation) {
            return group.records[0];
        }
        return group.records.find((r) => !this.rederivation!.IsStale(r.RecordID)) ?? group.records[0];
    }

    /**
     * Runs the driver on a key group's selected sample record and notes the outputs below the escalation floor. An uncacheable
     * group gets a key from the context fields, used only as its Feature Values' input hash.
     */
    private async computeSample(group: CacheKeyGroup, context: RecordProcessorContext, run: PipelineRunState): Promise<ComputedSample> {
        const sample = this.selectGroupSample(group);
        group.keyInfo ??= await this.computeCacheKeyForRecord(sample, this.spec?.Context?.Fields, context);
        const fieldValues = this.buildFieldValuesLookup(context);
        const reserved = this.reserveRederivationCall(sample.RecordID);
        if (reserved === null) {
            return { Group: group, Sample: sample, Computed: { Success: false, ErrorMessage: 'over the re-derivation budget' }, BelowFloor: [], Deferred: true };
        }
        let computed: FeaturePipelineComputeResult;
        try {
            computed = await run.Driver.ComputeOutputs({
                Record: sample,
                Context: context,
                Prompt: run.Prompt,
                Spec: this.spec,
                Hooks: this.buildComputeHooks(),
                FieldValues: fieldValues,
            });
        } finally {
            this.settleRederivationCall(sample.RecordID, reserved);
        }
        return { Group: group, Sample: sample, Computed: computed, BelowFloor: this.belowFloor(computed) };
    }

    /**
     * Reserves a stale record's call in this run's re-derivation budget: the amount reserved, null when the call would
     * pass the budget (or the lease is lost), undefined when the record is not budgeted (not stale, or no slice).
     */
    private reserveRederivationCall(recordID: string): number | null | undefined {
        if (!this.rederivation || !this.rederivation.IsStale(recordID)) {
            return undefined;
        }
        return this.rederivation.TryReserve();
    }

    /** Replaces a reserved call's reservation with what the call cost (the reservation when its cost is unknown). */
    private settleRederivationCall(recordID: string, reserved: number | undefined): void {
        const cost = this.callCosts.get(recordID);
        this.callCosts.delete(recordID);
        if (reserved !== undefined && this.rederivation) {
            this.rederivation.Settle(reserved, cost ?? null);
        }
    }

    /**
     * Finishes a computed sample: a driver failure fails it, a below-floor decision takes its escalation's
     * outcome, and any other answer is validated, cached and recorded.
     */
    private async finalizeSample(
        sample: ComputedSample,
        outcomes: Map<string, EscalationOutcome>,
        context: RecordProcessorContext,
        run: PipelineRunState
    ): Promise<FinalizedSample> {
        const computed = sample.Computed;
        if (sample.Deferred) {
            return { Result: InferProcessor.DeferredResult() };
        }
        if ('ErrorMessage' in computed) {
            return {
                Result: {
                    Status: 'Failed',
                    ErrorMessage: computed.ErrorMessage,
                    AIPromptRunID: computed.AIPromptRunID,
                },
            };
        }
        if (sample.BelowFloor.length > 0) {
            return this.finalizeEscalated(sample, computed, outcomes.get(sample.Sample.RecordID), context, run);
        }
        const result = await this.finalizeComputed(sample.Sample, context, run, sample.Group.keyInfo, computed);
        return { Result: result, FeatureValues: this.missFanOutFeatureValues(result, context, run, sample.Group.keyInfo, sample.Sample.RecordID) };
    }

    /**
     * Validates a driver's outputs against the constraints (applying each OnViolation policy), stores
     * them in the Dedup Cache, and records their history.
     */
    private async finalizeComputed(
        record: RecordRef,
        context: RecordProcessorContext,
        run: PipelineRunState,
        keyInfo: CacheKeyResult | undefined,
        computed: FeaturePipelineComputeSuccess
    ): Promise<FeaturePipelineRecordResult> {
        const { Prompt: prompt, PromptVersionHash: promptVersionHash, ConstraintHash: constraintHash } = run;
        const dry = context.DryRun === true;
        const aiPromptRunID = computed.AIPromptRunID;
        const rawResult = computed.RawResult;

        // Layer 2: Validate outputs against constraints and apply OnViolation policy
        const validationOutcome = await this.validateOutputs(
            this.spec?.Outputs ?? [],
            rawResult,
            record,
            context
        );

        if (!validationOutcome.valid) {
            // Nothing is cached or recorded for an answer outside the constraints; the run counts it as rejected
            return {
                Status: 'Failed',
                FailureKind: 'RejectedInvalid',
                ErrorMessage: validationOutcome.errorMessage ?? 'Constraint violation',
                AIPromptRunID: aiPromptRunID,
            };
        }

        // The payload carries the driver's own confidences, so the Dedup Cache stores them and a hit replays them
        // An output below its floor is withheld: the payload holds null for it and names it, so a cache hit replays that
        const payload = this.ApplyConfidenceFloors(InferProcessor.WithDriverConfidence(
            validationOutcome.payload,
            this.confidenceOfKeptValues(computed.Confidence, validationOutcome.replacedOutputs)
        ));
        const annotations = this.RecordedAnnotations(payload);
        let featureValueCacheID: string | undefined;

        // P1-7c Dedup Cache store (never on a dry run: it persists nothing)
        const warnings: string[] = [];
        if (run.IsCacheable && keyInfo && !dry) {
            try {
                const stored = await FeatureValueCacheService.Instance.Store({
                    recordProcessID: context.RecordProcessID,
                    scope: this.spec?.Caching?.Scope,
                    promptID: prompt.ID,
                    promptVersionHash,
                    constraintHash,
                    aiModelID: run.Pin.AIModelID,
                    parametersHash: run.Pin.ParametersHash,
                    keyHash: keyInfo.keyHash,
                    keyDisplay: keyInfo.keyDisplay,
                    keyJSON: keyInfo.keyJSON,
                    outputsJSON: JSON.stringify(payload),
                    reasoning: annotations.Reasoning || null,
                    aiPromptRunID: aiPromptRunID ?? null,
                    ttlSeconds: this.spec?.Caching?.TTLSeconds,
                    contextUser: context.ContextUser,
                    provider: context.Provider,
                });
                featureValueCacheID = stored.ID;
            } catch (e) {
                const message = `failed storing cache entry: ${e instanceof Error ? e.message : String(e)}`;
                LogError(`InferProcessor: ${message}`);
                warnings.push(message);
            }
        }

        // Optionally rehydrate string outputs for materialization when mode is reversible and RehydrateOutputs is true
        // (while keeping FeatureValueCache keys/outputs and LLM prompt inputs scrubbed)
        const scrubber = this.getPiiScrubber();
        if (scrubber) {
            this.scrubbedPayloadByRecord.set(record.RecordID, payload);
        }
        const materializedPayload = scrubber
            ? await scrubber.RehydrateOutputPayload(record.RecordID, payload, context.ContextUser, context.Provider)
            : payload;
        const materializedAnnotations = materializedPayload === payload ? annotations : this.RecordedAnnotations(materializedPayload);

        // Feature Values (upserted on their key)
        return this.WithFeatureValues({
            Status: 'Succeeded',
            ResultPayload: materializedPayload,
            AIPromptRunID: aiPromptRunID,
            PromptVersionHash: promptVersionHash,
            FeatureValueCacheID: featureValueCacheID,
            ...(materializedAnnotations.OutputConfidence ? { Confidence: materializedAnnotations.OutputConfidence } : {}),
            ...(warnings.length > 0 ? { Warnings: warnings } : {}),
        }, {
            Record: record,
            Context: context,
            Payload: materializedPayload,
            ...materializedAnnotations,
            PromptID: prompt.ID,
            ConstraintHash: constraintHash,
            AIPromptRunID: aiPromptRunID,
            FeatureValueCacheID: featureValueCacheID,
            InputHash: keyInfo?.keyHash || null,
            Pin: run.Pin,
        });
    }

    /**
     * Two-phase batch execution (P1-7c). Resolves distinct keys across the batch first,
     * checks the dedup cache in one batch query, executes LLM prompts ONCE per distinct key,
     * and fans results back across all matching rows.
     */
    public async ProcessBatch(records: RecordRef[], context: RecordProcessorContext): Promise<Map<string, FeaturePipelineRecordResult>> {
        this.ResetBatchState();
        // renew before each batch: a lost lease makes no further re-derivation call
        await this.rederivation?.Renew();
        const admitted = records.filter((r) => !this.IsRederivationDeferred(r.RecordID));
        try {
            const results = await this.processAdmittedBatch(admitted, context);
            for (const r of records) {
                if (!results.has(r.RecordID) && this.IsRederivationDeferred(r.RecordID)) {
                    results.set(r.RecordID, InferProcessor.DeferredResult());
                }
            }
            return results;
        } finally {
            this.piiScrubber?.ClearAllVaults();
        }
    }

    /** {@link ProcessBatch}'s work over the records the re-derivation slice admits. */
    private async processAdmittedBatch(records: RecordRef[], context: RecordProcessorContext): Promise<Map<string, FeaturePipelineRecordResult>> {
        const dry = context.DryRun === true;
        await this.ensureRecordsLoaded(records, context);
        const results = new Map<string, FeaturePipelineRecordResult>();
        if (!this.spec?.Caching?.Cacheable || records.length === 0) {
            if (this.escalator && records.length > 0) {
                return this.processUncachedBatchWithEscalation(records, context);
            }
            for (const r of records) {
                results.set(r.RecordID, await this.ProcessRecord(r, context));
            }
            return results;
        }

        // Resolve before the cache phases, so a type that cannot run fails every record rather than serving cache hits
        const run = await this.resolveRunState(context);
        if ('ErrorMessage' in run) {
            return this.failEvery(records, run.ErrorMessage, results);
        }
        const { Prompt: prompt, PromptVersionHash: promptVersionHash, ConstraintHash: constraintHash } = run;

        // Phase 1: Compute distinct cache keys across the batch
        const keyGroupMap = new Map<string, CacheKeyGroup>();
        for (const record of records) {
            const keyInfo = await this.computeCacheKeyForRecord(record, this.spec.Caching.KeyFields, context);
            let group = keyGroupMap.get(keyInfo.keyHash);
            if (!group) {
                group = { keyInfo, records: [] };
                keyGroupMap.set(keyInfo.keyHash, group);
            }
            group.records.push(record);
        }

        // Phase 2: Batch lookup existing cache entries for all distinct keys. BypassCache treats every key as a miss
        // (an evaluation measures the model, not the cache); a dry run reads the cache without counting the hits.
        const distinctKeyHashes = Array.from(keyGroupMap.keys());
        const cacheMap = context.BypassCache === true
            ? new Map<string, MJFeatureValueCacheEntity>()
            : await FeatureValueCacheService.Instance.BatchLookup({
                recordProcessID: context.RecordProcessID,
                scope: this.spec.Caching.Scope,
                promptID: prompt.ID,
                promptVersionHash,
                constraintHash,
                aiModelID: run.Pin.AIModelID,
                parametersHash: run.Pin.ParametersHash,
                keyHashes: distinctKeyHashes,
                recordHit: !dry,
                contextUser: context.ContextUser,
                provider: context.Provider,
            });

        // Phase 3: Fan out hits; execute misses ONCE per distinct key and fan out
        const escalatingMisses: CacheKeyGroup[] = [];
        for (const [keyHash, group] of keyGroupMap.entries()) {
            const cached = cacheMap.get(keyHash);
            if (cached) {
                // CACHE HIT: fan out immediately to all matching records without calling LLM!
                let cachedPayload = JSON.parse(cached.OutputsJSON);
                if (typeof cachedPayload === 'string') {
                    try {
                        cachedPayload = JSON.parse(cachedPayload);
                    } catch {
                        // keep as string
                    }
                }
                for (const rec of group.records) {
                    if (this.IsRederivationDeferred(rec.RecordID)) {
                        results.set(rec.RecordID, InferProcessor.DeferredResult());
                        continue;
                    }
                    if (this.getPiiScrubber()) {
                        this.scrubbedPayloadByRecord.set(rec.RecordID, cachedPayload);
                    }
                    const { Payload: materializedPayload, Annotations: annotations } =
                        await this.materializeScrubbedPayloadForRecord(rec, cachedPayload, context);
                    results.set(rec.RecordID, await this.WithFeatureValues({
                        Status: 'Succeeded',
                        ResultPayload: materializedPayload,
                        AIPromptRunID: cached.AIPromptRunID ?? undefined,
                        PromptVersionHash: promptVersionHash,
                        FeatureValueCacheID: cached.ID,
                        ...(annotations.OutputConfidence ? { Confidence: annotations.OutputConfidence } : {}),
                    }, {
                        Record: rec,
                        Context: context,
                        Payload: materializedPayload,
                        ...annotations,
                        PromptID: prompt.ID,
                        ConstraintHash: constraintHash,
                        AIPromptRunID: cached.AIPromptRunID,
                        FeatureValueCacheID: cached.ID,
                        InputHash: keyHash,
                        Pin: run.Pin,
                    }));
                }
            } else if (this.escalator) {
                // CACHE MISS, escalating pipeline: computed together below, so the below-floor records escalate together
                escalatingMisses.push(group);
            } else {
                // CACHE MISS: Execute prompt ONCE for the distinct key (preferring a non-stale sample)
                const sampleRecord = this.selectGroupSample(group);
                const singleResult = await this.ProcessRecord(sampleRecord, context, {
                    skipLookup: true,
                    keyInfo: group.keyInfo,
                    retainScrubbedForFanOut: group.records.length > 1,
                });

                // Fan out result to all records in this group (rehydrating per record when reversible)
                await this.fanOutGroupResult(group, sampleRecord, singleResult, this.missFanOutFeatureValues(singleResult, context, run, group.keyInfo, sampleRecord.RecordID), results);
            }
        }
        await this.computeGroupsWithEscalation(escalatingMisses, context, run, results);

        return results;
    }

    /** Fails every record with one message. */
    private failEvery(records: RecordRef[], errorMessage: string, results: Map<string, FeaturePipelineRecordResult>): Map<string, FeaturePipelineRecordResult> {
        for (const r of records) {
            results.set(r.RecordID, { Status: 'Failed', ErrorMessage: errorMessage });
        }
        return results;
    }

    /**
     * Resolves what one processing pass needs: the prompt, the driver, and the hashes that version the
     * pipeline's answers. Returns why the pipeline cannot run instead, when the prompt is missing or the
     * driver cannot be resolved.
     */
    private async resolveRunState(context: RecordProcessorContext): Promise<PipelineRunState | { ErrorMessage: string }> {
        await AIEngine.Instance.Config(false, context.ContextUser);
        const prompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, this.promptID));
        if (!prompt) {
            return { ErrorMessage: `AI Prompt '${this.promptID}' not found` };
        }
        const resolution = await this.resolveDriverOrError(context);
        if ('ErrorMessage' in resolution) {
            return { ErrorMessage: resolution.ErrorMessage };
        }
        const pin = await this.ResolvePin(prompt as MJAIPromptEntityExtended, context);
        const pinHash = await FeaturePipelinePin.ComputeHash(pin);
        if (this.versionPinHash && pinHash !== this.versionPinHash) {
            const versionLabel = this.PipelineVersion !== null ? `version v${this.PipelineVersion}` : 'its initial pin';
            return {
                ErrorMessage: `The Feature Pipeline's prompt, model, parameters or spec changed during the run, after it resolved ${versionLabel}. This record was not computed; run the pipeline again to compute it under the new version.`,
            };
        }
        const resolved = await this.ResolveConstraints(context);
        return {
            Prompt: prompt,
            Driver: resolution.Driver,
            IsCacheable: this.spec?.Caching?.Cacheable === true,
            PromptVersionHash: pin.PromptVersionHash,
            ConstraintHash: this.computeConstraintHash(this.spec, resolved),
            Pin: pin,
            PinHash: pinHash,
            ResolvedConstraints: resolved,
        };
    }

    /**
     * Starts a batch: drops the previous batch's per-record state ({@link PreviousFeatureValues}, {@link FeatureValueKeyOf}),
     * including champion inputs captured for a challenger but never used (a record that failed, was not sampled, or wrote nothing).
     */
    protected ResetBatchState(): void {
        this.previousFeatureValues.clear();
        this.featureValuePreviews.clear();
        this.featureValueKeys.clear();
        this.pendingFeatureValues.clear();
        this.championPromptDataByRecord.clear();
        this.championUserMessageByRecord.clear();
        this.piiScrubber?.ClearAllVaults();
        this.scrubbedPayloadByRecord.clear();
    }

    /**
     * The pin this processor's prompt and spec give right now: prompt version hash, primary model, parameters hash and
     * spec hash. Resolved per record but re-hashed only when a fingerprint of its inputs (prompt text and parameters,
     * primary model, escalation target pin) changed, so an edited prompt takes effect on the next record.
     */
    public async ResolvePin(prompt: MJAIPromptEntityExtended, context: RecordProcessorContext): Promise<FeaturePipelinePinData> {
        await this.SyncPromptTemplateText(prompt, context);
        const resolved = await this.ResolveConstraints(context);
        const models = (AIEngine.Instance.PromptModels ?? []).filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID));
        const primary = FeaturePipelinePin.SelectPrimaryModel(models);
        // `??` keeps a configured 0 (temperature, seed, effort) distinct from an unset value
        const parameters = {
            Temperature: prompt.Temperature ?? null, TopP: prompt.TopP ?? null, TopK: prompt.TopK ?? null, MinP: prompt.MinP ?? null,
            FrequencyPenalty: prompt.FrequencyPenalty ?? null, PresencePenalty: prompt.PresencePenalty ?? null,
            Seed: prompt.Seed ?? null, ResponseFormat: prompt.ResponseFormat,
            EffortLevel: primary?.EffortLevel ?? prompt.EffortLevel ?? null, ModelParameters: primary?.ModelParameters || null,
        };
        const escalationTargetPinHash = await this.ResolveEscalationTargetPinHash(context);
        const fingerprint = Canonicalize({
            PromptID: prompt.ID, PromptText: this.promptVersionHashBasis(prompt, this.spec, resolved), Parameters: parameters, AIModelID: primary?.ModelID || null,
            EscalationTargetPinHash: escalationTargetPinHash,
            ...(this.redactionModeID ? { RedactionModeID: this.redactionModeID } : {}),
        });
        if (this.resolvedPin?.Fingerprint === fingerprint) {
            return this.resolvedPin.Pin;
        }
        const pin: FeaturePipelinePinData = {
            PromptID: prompt.ID,
            PromptVersionHash: this.computePromptVersionHash(prompt, this.spec, resolved),
            AIModelID: primary?.ModelID || null,
            ParametersHash: await FeaturePipelinePin.ComputeParametersHash(parameters),
            SpecHash: this.spec ? await FeaturePipelinePin.ComputeSpecHash(this.spec, this.outputMappingText, escalationTargetPinHash, this.redactionModeID) : 'no-spec',
        };
        this.resolvedPin = { Fingerprint: fingerprint, Pin: pin };
        return pin;
    }

    /**
     * F-FP-6: the pin hashes the template text that is in the database at run start, not the text the prompt loaded
     * when the process started, and the template engine is reloaded when its cache holds other text — so an edited
     * template changes the next run's pin and is what the next run renders, without a restart. The text is read once
     * per run (per `ProcessRunID` and template); a call without a `ProcessRunID` reads every time.
     */
    protected async SyncPromptTemplateText(prompt: MJAIPromptEntityExtended, context: RecordProcessorContext): Promise<void> {
        const templateID = prompt.TemplateID;
        if (!templateID) {
            this.promptTemplateText = undefined;
            return;
        }
        const memo = this.templateRead;
        if (memo && context.ProcessRunID !== undefined && memo.ProcessRunID === context.ProcessRunID && UUIDsEqual(memo.TemplateID, templateID)) {
            this.promptTemplateText = memo.Row?.TemplateText ?? '';
            return;
        }
        const row = await PromptTemplateContent.ReadCurrent(context.Provider, templateID, context.ContextUser);
        this.templateRead = { ProcessRunID: context.ProcessRunID, TemplateID: templateID, Row: row };
        this.promptTemplateText = row?.TemplateText ?? '';
        await this.syncTemplateEngine(templateID, row, context);
    }

    /**
     * Reloads the template engine when its cache holds other text than `row` — at most once per run and template, so
     * a cache that still differs after the reload (another load in flight, or equal-Priority rows the engine orders by
     * load order) is logged once instead of reloading on every record.
     */
    private async syncTemplateEngine(templateID: string, row: PromptTemplateContentRow | undefined, context: RecordProcessorContext): Promise<void> {
        const engine = TemplateEngineServer.Instance;
        await engine.Config(false, context.ContextUser);
        if (this.engineHoldsCurrentText(engine, templateID, row)) {
            return;
        }
        let reload = this.templateReload;
        if (!reload || reload.ProcessRunID !== context.ProcessRunID || !UUIDsEqual(reload.TemplateID, templateID)) {
            reload = { ProcessRunID: context.ProcessRunID, TemplateID: templateID, Logged: false };
            this.templateReload = reload;
            await engine.Config(true, context.ContextUser);
            if (this.engineHoldsCurrentText(engine, templateID, row)) {
                return;
            }
        }
        if (!reload.Logged) {
            reload.Logged = true;
            LogStatus(`InferProcessor: the template engine still holds other text for template ${templateID} after a reload; the pin is computed from the database text, and the engine is not reloaded again in this run.`);
        }
    }

    /**
     * True when the engine's cached rendered content for `templateID` has the text of `current` (no content in the
     * database ↔ no cached content). Text only, not the row ID: the engine breaks equal-Priority ties by load order.
     */
    private engineHoldsCurrentText(engine: TemplateEngineServer, templateID: string, current: PromptTemplateContentRow | undefined): boolean {
        const cached = engine.Templates.find((t) => UUIDsEqual(t.ID, templateID))?.GetHighestPriorityContent();
        if (!current || !cached) {
            return !current && !cached;
        }
        return (cached.TemplateText || '') === (current.TemplateText || '');
    }

    /**
     * The pin hash of this Decision pipeline's escalation target, which its spec hash covers; null when it does not
     * escalate, or the target is unusable as configured (each escalating record then fails with the reason).
     * @throws Error when the target cannot be loaded (hashing without it would make a spurious new version)
     */
    protected async ResolveEscalationTargetPinHash(context: RecordProcessorContext): Promise<string | null> {
        const escalator = this.escalator;
        if (!escalator || !context.EntityID) {
            return null;
        }
        let targetPin: FeaturePipelinePinData;
        try {
            targetPin = await escalator.ResolveTargetPin(context, context.EntityID);
        } catch (e) {
            if (e instanceof EscalationTargetUnresolvableError) {
                return null;
            }
            throw e;
        }
        return FeaturePipelinePin.ComputeHash(targetPin);
    }

    /** The pipeline's resolved output constraints, lookup rows included; loaded once per processor (a failed load too). */
    protected async ResolveConstraints(context: RecordProcessorContext): Promise<Map<string, ResolvedConstraint | null>> {
        this.resolvedConstraints ||= this.LoadResolvedConstraints(context);
        this.lastResolvedConstraints = await this.resolvedConstraints;
        return this.lastResolvedConstraints;
    }

    /** Resolves every output's constraint and loads lookup rows through the run's provider ({@link OutputConstraintResolver.Resolve}). */
    protected async LoadResolvedConstraints(context: RecordProcessorContext): Promise<Map<string, ResolvedConstraint | null>> {
        const outputs = this.spec?.Outputs || [];
        const needsField = outputs.some((o) => o.Constraint && OutputTargets.HasWriteTarget(o) && o.Target.Mode === 'field');
        const entity = needsField && context.EntityID ? context.Provider.EntityByID(context.EntityID) : undefined;
        return OutputConstraintResolver.Resolve(outputs, entity, (resolved) => LookupConstraintValues.Load(resolved, context.Provider, context.ContextUser));
    }

    /** Gives every record in a key group its sample's result, each with its own Feature Values (rehydrated per record when reversible). */
    private async fanOutGroupResult(
        group: CacheKeyGroup,
        sample: RecordRef,
        result: FeaturePipelineRecordResult,
        featureValues: GroupFeatureValues | undefined,
        results: Map<string, FeaturePipelineRecordResult>
    ): Promise<void> {
        for (const rec of group.records) {
            if (rec.RecordID === sample.RecordID) {
                results.set(rec.RecordID, result);
            } else if (this.IsRederivationDeferred(rec.RecordID)) {
                results.set(rec.RecordID, InferProcessor.DeferredResult());
            } else if (featureValues) {
                const { EscalatedSibling: escalatedSibling, ...baseFeatureValues } = featureValues;
                if (escalatedSibling) {
                    results.set(rec.RecordID, await this.fanOutEscalatedSibling(rec, result, baseFeatureValues, escalatedSibling));
                    continue;
                }
                const { Payload: materializedPayload, Rehydrated: rehydrated, Annotations: annotations } =
                    await this.materializeScrubbedPayloadForRecord(rec, baseFeatureValues.Payload, baseFeatureValues.Context);
                if (!rehydrated) {
                    // When per-record rehydration is inactive (including RedactionModeID=null), pass featureValues
                    // through verbatim so escalation notes and non-PII behavior stay 100% unchanged (F-1).
                    const copy: FeaturePipelineRecordResult = {
                        ...result,
                        ...(result.Warnings ? { Warnings: [...result.Warnings] } : {}),
                    };
                    results.set(rec.RecordID, await this.WithFeatureValues(copy, { ...baseFeatureValues, Record: rec }));
                    continue;
                }
                const copy: FeaturePipelineRecordResult = {
                    ...result,
                    ResultPayload: materializedPayload,
                    ...(annotations.OutputConfidence ? { Confidence: annotations.OutputConfidence } : {}),
                    ...(result.Warnings ? { Warnings: [...result.Warnings] } : {}),
                };
                results.set(rec.RecordID, await this.WithFeatureValues(copy, {
                    ...baseFeatureValues,
                    ...annotations,
                    Payload: materializedPayload,
                    Record: rec,
                }));
            } else {
                const copy: FeaturePipelineRecordResult = { ...result, ...(result.Warnings ? { Warnings: [...result.Warnings] } : {}) };
                results.set(rec.RecordID, copy);
            }
        }
    }

    /**
     * Materializes an escalated key-group sibling through the escalation target processor so the target's
     * own PII scrubber, `RehydrateOutputs` setting, and canonical field order resolve its placeholders (F-3).
     */
    private async fanOutEscalatedSibling(
        rec: RecordRef,
        sampleResult: FeaturePipelineRecordResult,
        baseFeatureValues: Omit<FeatureValueWriteParams, 'Record'>,
        escalated: EscalatedSiblingMaterializer
    ): Promise<FeaturePipelineRecordResult> {
        const { Payload: targetPayload, Rehydrated: rehydrated } = await escalated.MaterializeOnTarget(
            rec,
            escalated.TargetScrubbedPayload
        );
        if (!rehydrated) {
            const copy: FeaturePipelineRecordResult = {
                ...sampleResult,
                ...(sampleResult.Warnings ? { Warnings: [...sampleResult.Warnings] } : {}),
            };
            return this.WithFeatureValues(copy, { ...baseFeatureValues, Record: rec });
        }
        const projected = this.projectEscalatedPayloadFrom(targetPayload, escalated.TargetOutputs);
        const checked = await this.validateOutputs(
            this.spec?.Outputs ?? [],
            projected,
            rec,
            baseFeatureValues.Context
        );
        if (!checked.valid) {
            const reason = `its answer is outside this Decision pipeline's own constraints: ${checked.errorMessage ?? 'Constraint violation'}`;
            const message = DescribeEscalationFailure(escalated.EscalationReason, escalated.PipelineName, reason);
            return {
                Status: 'Failed',
                FailureKind: 'RejectedInvalid',
                ErrorMessage: message,
                AIPromptRunID: sampleResult.AIPromptRunID,
            };
        }
        const materializedPayload = this.ApplyConfidenceFloors(checked.payload);
        const annotations = this.RecordedAnnotations(materializedPayload);
        const targetReasoning = ModelAnswer.Reasoning(targetPayload);
        const reasoning = targetReasoning
            ? `${escalated.EscalationNotePrefix}\n\n${targetReasoning}`
            : escalated.EscalationNotePrefix;
        const copy: FeaturePipelineRecordResult = {
            ...sampleResult,
            ResultPayload: materializedPayload,
            ...(annotations.OutputConfidence ? { Confidence: annotations.OutputConfidence } : {}),
            ...(sampleResult.Warnings ? { Warnings: [...sampleResult.Warnings] } : {}),
        };
        return this.WithFeatureValues(copy, {
            ...baseFeatureValues,
            ...annotations,
            Reasoning: reasoning,
            Payload: materializedPayload,
            Record: rec,
        });
    }

    /** The Feature Values a key group's other records get from its sample's computed result: none when it failed. */
    private missFanOutFeatureValues(
        result: FeaturePipelineRecordResult,
        context: RecordProcessorContext,
        run: PipelineRunState,
        keyInfo: CacheKeyResult | undefined,
        sampleRecordID?: string
    ): GroupFeatureValues | undefined {
        const scrubbedPayload = sampleRecordID !== undefined ? this.scrubbedPayloadByRecord.get(sampleRecordID) : undefined;
        if (result.Status !== 'Succeeded') {
            return undefined;
        }
        const fanOutPayload = scrubbedPayload !== undefined ? scrubbedPayload : result.ResultPayload;
        return {
            Context: context,
            Payload: fanOutPayload,
            PromptID: run.Prompt.ID,
            ConstraintHash: run.ConstraintHash,
            AIPromptRunID: result.AIPromptRunID,
            FeatureValueCacheID: result.FeatureValueCacheID,
            InputHash: keyInfo?.keyHash || null,
            Pin: run.Pin,
            // The same reasoning and confidences the sample recorded, from the same payload a later hit replays
            ...this.RecordedAnnotations(fanOutPayload),
        };
    }

    // -------------------------------------------------------------------------------------------------
    // Escalation (DataFeatureSpec.Escalation): below-floor decisions re-run through an LLM pipeline
    // -------------------------------------------------------------------------------------------------

    /**
     * The escalation of below-floor decisions, when the spec is a Decision pipeline's and has `Escalation`;
     * created once. `ValidateSpec` already refuses `Escalation` on any other type, but a processor built
     * directly from a spec skips it, and an LLM pipeline returns no confidence, so every record would escalate.
     */
    private get escalator(): FeaturePipelineEscalator | undefined {
        if (!this.spec?.Escalation || !IsDecisionPipelineType(this.spec.PipelineType)) {
            return undefined;
        }
        this._escalator ??= new FeaturePipelineEscalator(
            this.spec.Escalation,
            this.spec.Outputs ?? [],
            (pipeline, provider) =>
                InferProcessor.FromRecordProcess(
                    pipeline,
                    provider,
                    this.redactionModeID || this.PIIModeResolver
                        ? {
                              RedactionModeID: this.redactionModeID,
                              PIIProtection: this.spec?.PIIProtection ?? this.effectivePIIProtection,
                              PIIModeResolver: this.PIIModeResolver,
                          }
                        : undefined
                )
        );
        return this._escalator;
    }

    /** A successful decision's outputs below the escalation floor; empty when the pipeline does not escalate. */
    private belowFloor(computed: FeaturePipelineComputeResult): BelowFloorOutput[] {
        const escalator = this.escalator;
        if (!escalator || 'ErrorMessage' in computed) {
            return [];
        }
        return escalator.BelowFloor(computed.Confidence);
    }

    /** An uncached batch of a pipeline that escalates: every record is its own group, computed together. */
    private async processUncachedBatchWithEscalation(records: RecordRef[], context: RecordProcessorContext): Promise<Map<string, FeaturePipelineRecordResult>> {
        const results = new Map<string, FeaturePipelineRecordResult>();
        const run = await this.resolveRunState(context);
        if ('ErrorMessage' in run) {
            return this.failEvery(records, run.ErrorMessage, results);
        }
        await this.computeGroupsWithEscalation(records.map((r) => ({ records: [r] })), context, run, results);
        return results;
    }

    /**
     * Computes key groups for a pipeline that escalates. The driver answers each group's first record; the
     * below-floor answers escalate together, in one pass through the target; then each group's final
     * answer is recorded once and fanned out to its records.
     */
    private async computeGroupsWithEscalation(
        groups: CacheKeyGroup[],
        context: RecordProcessorContext,
        run: PipelineRunState,
        results: Map<string, FeaturePipelineRecordResult>
    ): Promise<void> {
        const samples: ComputedSample[] = [];
        for (const group of groups) {
            samples.push(await this.computeSample(group, context, run));
        }
        const finalized = await this.finalizeSamples(samples, context, run);
        for (let i = 0; i < samples.length; i++) {
            await this.fanOutGroupResult(samples[i].Group, samples[i].Sample, finalized[i].Result, finalized[i].FeatureValues, results);
        }
    }

    /**
     * Escalates the below-floor samples together, then finalizes every sample, in order. The escalations are
     * counted and logged by each escalated sample's final result, so an escalated answer that fails this
     * pipeline's own constraints counts as failed.
     */
    private async finalizeSamples(samples: ComputedSample[], context: RecordProcessorContext, run: PipelineRunState): Promise<FinalizedSample[]> {
        const outcomes = await this.escalateBelowFloor(samples, context);
        const finalized: FinalizedSample[] = [];
        for (const sample of samples) {
            finalized.push(await this.finalizeSample(sample, outcomes, context, run));
        }
        this.countEscalations(samples, finalized);
        return finalized;
    }

    /**
     * Escalates, together, the samples whose decision was below the floor. Returns each escalated sample's
     * outcome by record ID; empty when none escalated.
     */
    private async escalateBelowFloor(samples: ComputedSample[], context: RecordProcessorContext): Promise<Map<string, EscalationOutcome>> {
        const escalator = this.escalator;
        const escalating = samples.filter((s) => s.BelowFloor.length > 0);
        if (!escalator || escalating.length === 0) {
            return new Map<string, EscalationOutcome>();
        }
        return escalator.Escalate(escalating.map((s) => ({ Record: s.Sample, BelowFloor: s.BelowFloor })), context);
    }

    /**
     * Adds a pass's escalated records (each group's records, fan-out included) to the run's count, and logs
     * it, counting as failed each escalated group whose final result failed.
     */
    private countEscalations(samples: ComputedSample[], finalized: FinalizedSample[]): void {
        const escalator = this.escalator;
        let escalated = 0;
        let failed = 0;
        samples.forEach((sample, i) => {
            if (sample.BelowFloor.length === 0) {
                return;
            }
            escalated += sample.Group.records.length;
            if (finalized[i].Result.Status !== 'Succeeded') {
                failed += sample.Group.records.length;
            }
        });
        if (!escalator || escalated === 0) {
            return;
        }
        this.escalatedRecordCount += escalated;
        LogStatus(
            `InferProcessor: escalated ${escalated} record(s) whose decision confidence was below ${escalator.BelowConfidence} ` +
            `to Feature Pipeline '${escalator.PipelineID}' (${failed} failed); ${this.escalatedRecordCount} escalated in this run.`
        );
    }

    /**
     * Finishes a record whose decision was below the escalation floor. A failed escalation fails the record
     * with both reasons, and the low-confidence decision is never cached, recorded or returned. A successful
     * one replaces the decision: the target's validated payload, in this pipeline's shape, is recorded in
     * history under the target's prompt, prompt run, hashes and cache entry, with the escalation note as the
     * history row's reasoning, and the record's result names the target's prompt with that prompt run and
     * hash, so write-back's `$run` provenance describes one run. It is not written to this pipeline's Dedup
     * Cache, which holds only answers the decision model gave with confidence; the target caches its own answers.
     *
     * The target validated its answer against its own constraints only, and those may be looser than this
     * pipeline's (a wider enum, or none). So the answer, in this pipeline's shape, is validated again against
     * this pipeline's own output constraints, with each output's OnViolation policy, exactly as a decision's
     * answer is: `fail` fails the record with both reasons, `null` and `coerce-to-other` apply. A value
     * outside the Decision pipeline's domain is never recorded or written back.
     *
     * The record paid for two model calls, and `MJ: Feature Values` is what links a prompt run to the process
     * run. So before the answer's row, one more history row records the superseded decision: its prompt run,
     * prompt, hashes and confidence, with no values (the low-confidence answer is never recorded as a value)
     * and a reasoning that says it was superseded. It is written once per decision call: a key group's other
     * records get only the answer's row.
     */
    private async finalizeEscalated(
        sample: ComputedSample,
        decision: FeaturePipelineComputeSuccess,
        outcome: EscalationOutcome | undefined,
        context: RecordProcessorContext,
        run: PipelineRunState
    ): Promise<FinalizedSample> {
        const record = sample.Sample;
        const decisionRunID = decision.AIPromptRunID;
        if (!outcome) {
            const message = `Escalation to Feature Pipeline '${this.spec?.Escalation?.PipelineID}' returned no outcome`;
            return { Result: { Status: 'Failed', ErrorMessage: message, AIPromptRunID: decisionRunID } };
        }
        if ('ErrorMessage' in outcome) {
            return { Result: { Status: 'Failed', ErrorMessage: outcome.ErrorMessage, AIPromptRunID: outcome.AIPromptRunID || decisionRunID } };
        }
        const checked = await this.validateOutputs(this.spec?.Outputs ?? [], this.projectEscalatedPayload(outcome), record, context);
        if (!checked.valid) {
            const reason = `its answer is outside this Decision pipeline's own constraints: ${checked.errorMessage ?? 'Constraint violation'}`;
            const message = DescribeEscalationFailure(outcome.EscalationReason, outcome.PipelineName, reason);
            return { Result: { Status: 'Failed', FailureKind: 'RejectedInvalid', ErrorMessage: message, AIPromptRunID: outcome.AIPromptRunID || decisionRunID } };
        }
        // The escalated answer is recorded under this pipeline's outputs, so it is held to their confidence floors too
        const payload = this.ApplyConfidenceFloors(checked.payload);
        if (this.IsRederivationDeferred(record.RecordID)) {
            return { Result: InferProcessor.DeferredResult() };
        }
        try {
            await this.recordSupersededDecision(sample, decision, outcome, context, run);
        } catch (e) {
            const message = this.FeatureValueWriteFailure(e, record);
            return { Result: { Status: 'Failed', ErrorMessage: message, AIPromptRunID: outcome.AIPromptRunID || decisionRunID } };
        }
        // The answer is keyed under the target's pin and its input hash: the target computed it.
        // When the target returned a pre-rehydration scrubbed payload, delegate key-group sibling
        // materialization to the target processor so siblings use the target's own scrubber, spec,
        // and canonical field order instead of the parent's (F-3).
        const escalationPrefix = outcome.EscalationPrefix ?? this.deriveEscalationNotePrefix(outcome.Note, outcome.Payload);
        const sampleFeatureValues: Omit<FeatureValueWriteParams, 'Record'> = {
            Context: context,
            Payload: payload,
            Reasoning: outcome.Note,
            PromptID: outcome.PromptID,
            ConstraintHash: outcome.ConstraintHash,
            AIPromptRunID: outcome.AIPromptRunID,
            FeatureValueCacheID: outcome.FeatureValueCacheID,
            InputHash: outcome.InputHash,
            Pin: outcome.Pin,
        };
        const escalatedSibling: EscalatedSiblingMaterializer | undefined =
            outcome.ScrubbedPayload !== undefined && outcome.MaterializeSibling
                ? {
                      TargetScrubbedPayload: outcome.ScrubbedPayload,
                      TargetOutputs: outcome.TargetOutputs,
                      PipelineName: outcome.PipelineName,
                      EscalationReason: outcome.EscalationReason,
                      EscalationNotePrefix: escalationPrefix,
                      MaterializeOnTarget: outcome.MaterializeSibling,
                  }
                : undefined;
        const fanOutFeatureValues: GroupFeatureValues = {
            ...sampleFeatureValues,
            ...(escalatedSibling ? { EscalatedSibling: escalatedSibling } : {}),
        };
        const result = await this.WithFeatureValues({
            Status: 'Succeeded',
            ResultPayload: payload,
            PromptID: outcome.PromptID,
            AIPromptRunID: outcome.AIPromptRunID,
            PromptVersionHash: outcome.PromptVersionHash,
            FeatureValueCacheID: outcome.FeatureValueCacheID,
            Escalated: true,
        }, { ...sampleFeatureValues, Record: record });
        return { Result: result, FeatureValues: result.Status === 'Succeeded' ? fanOutFeatureValues : undefined };
    }

    /**
     * Writes the valueless Feature Values row of a decision an escalation superseded (its prompt run and confidence);
     * nothing when the decision has no prompt run.
     * @throws Error when the row cannot be written (the caller fails the record).
     */
    private async recordSupersededDecision(
        sample: ComputedSample,
        decision: FeaturePipelineComputeSuccess,
        outcome: EscalatedAnswer,
        context: RecordProcessorContext,
        run: PipelineRunState
    ): Promise<void> {
        if (!decision.AIPromptRunID) {
            return;
        }
        // On a dry run UpsertFeatureValues writes nothing, so this row is not written either
        await this.UpsertFeatureValues({
            Record: sample.Sample,
            Context: context,
            Payload: null,
            OmitValues: true,
            Reasoning: outcome.SupersededNote,
            PromptID: run.Prompt.ID,
            ConstraintHash: run.ConstraintHash,
            AIPromptRunID: decision.AIPromptRunID,
            InputHash: sample.Group.keyInfo?.keyHash || null,
            Pin: run.Pin,
            ...(decision.Confidence ? { OutputConfidence: decision.Confidence } : {}),
        });
    }

    /**
     * The escalated payload in this pipeline's shape: the target's validated payload, with each output's
     * value also placed at this pipeline's Ref for it, so write-back and history (which read this
     * pipeline's Refs) find the escalated values. When both pipelines use the same Refs, it is the target's
     * payload as is.
     */
    private projectEscalatedPayload(outcome: EscalatedAnswer): unknown {
        return this.projectEscalatedPayloadFrom(outcome.Payload, outcome.TargetOutputs);
    }

    private projectEscalatedPayloadFrom(sourcePayload: unknown, targetOutputs: DataFeatureOutput[]): unknown {
        let projected: unknown = isPlainRecord(sourcePayload) ? structuredClone(sourcePayload) : sourcePayload;
        for (const output of this.spec?.Outputs ?? []) {
            const source = FindOutputByName(targetOutputs, output.Name);
            if (!source || source.Ref === output.Ref) {
                continue;
            }
            const value = ResolveMappingRef(source.Ref, { $: sourcePayload });
            if (output.Ref === '$') {
                projected = value;
            } else if (output.Ref.startsWith('$.')) {
                const target: Record<string, unknown> = isPlainRecord(projected) ? projected : {};
                SetNestedValue(target, output.Ref.substring(2), value);
                projected = target;
            }
        }
        return projected;
    }

    /** Extracts the escalation header line from a combined escalation note when `EscalationPrefix` was not supplied explicitly. */
    private deriveEscalationNotePrefix(note: string, targetPayload: unknown): string {
        const modelReasoning = ModelAnswer.Reasoning(targetPayload);
        if (modelReasoning) {
            const suffix = `\n\n${modelReasoning}`;
            if (note.endsWith(suffix)) {
                return note.slice(0, -suffix.length);
            }
        }
        return note;
    }

    /**
     * Computes a deterministic SHA-256 hash representing the prompt version and constraint instructions.
     * A pipeline type other than `LLM` is part of the hash, so switching a pipeline's type never serves
     * the old type's cached values. An LLM pipeline's hash is unchanged by the type's introduction.
     * So are the `Escalation` settings: the floor decides which decision answers are confident enough to
     * keep, so changing it (or the target) invalidates the answers cached under the old settings. A
     * pipeline without `Escalation` keeps its hash.
     */
    protected computePromptVersionHash(prompt: MJAIPromptEntityExtended, spec?: DataFeatureSpec, resolved?: Map<string, ResolvedConstraint | null>): string {
        return createHash('sha256').update(this.promptVersionHashBasis(prompt, spec, resolved)).digest('hex');
    }

    /** The text {@link computePromptVersionHash} hashes: prompt text, outputs, the rendered constraint block and suffixes. */
    private promptVersionHashBasis(prompt: MJAIPromptEntityExtended, spec?: DataFeatureSpec, resolved?: Map<string, ResolvedConstraint | null>): string {
        const promptText = this.promptTemplateText ?? prompt.TemplateText ?? prompt.Description ?? prompt.Name ?? '';
        const outputsStr = spec?.Outputs ? JSON.stringify(spec.Outputs) : '';
        const constraintBlock = spec?.Outputs ? RenderConstraintBlock(spec.Outputs, resolved) : '';
        return `${prompt.ID}::${promptText}::${outputsStr}::${constraintBlock}${this.pipelineTypeHashSuffix(spec)}${this.escalationHashSuffix(spec)}${this.userMessageHashSuffix(spec)}`;
    }

    /** The user-turn option's part of the prompt version hash: empty when `RecordAsUserMessage` is off. */
    private userMessageHashSuffix(spec?: DataFeatureSpec): string {
        return spec?.Context?.RecordAsUserMessage === true ? '::RecordAsUserMessage' : '';
    }

    /** The pipeline type's part of the prompt version hash: empty when the type is absent or `LLM`. */
    private pipelineTypeHashSuffix(spec?: DataFeatureSpec): string {
        const pipelineType = spec?.PipelineType?.trim();
        if (!pipelineType || IsLLMPipelineType(pipelineType)) {
            return '';
        }
        return `::PipelineType=${pipelineType.toLowerCase()}`;
    }

    /** The escalation settings' part of the prompt version hash: empty without `Escalation`. */
    private escalationHashSuffix(spec?: DataFeatureSpec): string {
        const escalation = spec?.Escalation;
        if (!escalation) {
            return '';
        }
        const settings = { PipelineID: escalation.PipelineID?.trim().toLowerCase(), BelowConfidence: escalation.BelowConfidence };
        return `::Escalation=${Canonicalize(settings)}`;
    }

    /** Computes a deterministic SHA-256 hash representing the output constraints and their resolved allowed values. */
    protected computeConstraintHash(spec?: DataFeatureSpec, resolved?: Map<string, ResolvedConstraint | null>): string {
        if (!spec?.Outputs || spec.Outputs.length === 0) {
            return 'no-constraints';
        }
        const constraints = spec.Outputs.map((o) => {
            const allowed = InferProcessor.ResolvedAllowedValuesOf(o, resolved?.get(o.Name));
            return allowed ? { name: o.Name, constraint: o.Constraint, allowed } : { name: o.Name, constraint: o.Constraint };
        });
        const canonical = Canonicalize(constraints);
        return createHash('sha256').update(canonical).digest('hex');
    }

    /**
     * Writes one record's Feature Values and returns its result: Failed when the write failed, else with `Outcome`,
     * `PipelineVersion` and `PipelinePin`. A dry run writes nothing: `DryRun: true` and no `Outcome`.
     */
    protected async WithFeatureValues(result: FeaturePipelineRecordResult, featureValues: FeatureValueWriteParams): Promise<FeaturePipelineRecordResult> {
        if (this.IsRederivationDeferred(featureValues.Record.RecordID)) {
            return InferProcessor.DeferredResult();
        }
        let outcome: RecordFeatureValuesOutcome | null;
        try {
            outcome = await this.UpsertFeatureValues(featureValues);
        } catch (e) {
            // on a dry run nothing is written: only the preview's read of the stored values can have failed
            const message = featureValues.Context.DryRun === true ? this.FeatureValuePreviewFailure(e, featureValues.Record) : this.FeatureValueWriteFailure(e, featureValues.Record);
            return { ...result, Status: 'Failed', ErrorMessage: message };
        }
        this.featureValueKeys.set(featureValues.Record.RecordID, { Pin: featureValues.Pin, InputHash: featureValues.InputHash });
        const withheld = InferProcessor.WithheldOutputsOf(featureValues.Payload).map((w) => w.OutputName);
        const pinned: FeaturePipelineRecordResult = {
            ...result, PipelineVersion: this.PipelineVersion, PipelinePin: this.RunPinOf(featureValues.Pin),
            ...(withheld.length > 0 ? { BelowConfidenceOutputs: withheld } : {}),
        };
        if (featureValues.Context.DryRun === true) {
            // Nothing was written, so the result claims no Outcome; it says it is a dry run instead
            const warnings = this.dryRunRefusal ? [...(result.Warnings || []), `A real run would be refused: ${this.dryRunRefusal}`] : result.Warnings;
            return { ...pinned, DryRun: true, ...(warnings ? { Warnings: warnings } : {}) };
        }
        if (!featureValues.OmitValues && this.WritesHistory) {
            this.dispatchChallengerIfConfigured(featureValues);
        }
        if (this.deferFeatureValues) {
            return pinned; // the write-back sets Outcome once it wrote them
        }
        this.rederivation?.MarkRederived(featureValues.Record.RecordID);
        const unchanged = outcome !== null && outcome.Upserted === 0 && outcome.Unchanged > 0;
        return { ...pinned, Outcome: unchanged ? 'Unchanged' : 'Upserted' };
    }

    /**
     * Determine whether a live `'Infer'` champion invocation should be mirrored to its shadow challenger prompt.
     */
    public ShouldSampleChallenger(
        config: MJRecordProcessEntity_IRecordProcessChallengerConfig | null | undefined = this.ChallengerConfig,
    ): boolean {
        if (!config || !InferProcessor.challengerCanSample(config)) {
            return false;
        }
        if (config.SampleRate >= 1) {
            return true;
        }
        return this.ChallengerRng() < config.SampleRate;
    }

    /** Whether a challenger configuration can sample at all: enabled, `'Infer'`, a positive SampleRate and a prompt. */
    private static challengerCanSample(config: MJRecordProcessEntity_IRecordProcessChallengerConfig): boolean {
        return config.Enabled === true && config.WorkType === 'Infer'
            && typeof config.SampleRate === 'number' && Number.isFinite(config.SampleRate) && config.SampleRate > 0
            && typeof config.ChallengerPromptID === 'string' && config.ChallengerPromptID.trim().length > 0;
    }

    /** Whether the compute hooks keep each record's champion prompt inputs: only while a challenger can sample them. */
    private get capturesChampionInputs(): boolean {
        return !!this.ChallengerConfig && InferProcessor.challengerCanSample(this.ChallengerConfig);
    }

    /**
     * Overridable seam for executing the challenger `AIPromptParams` so tests and subclasses can observe
     * or customize challenger prompt execution.
     */
    protected async ExecuteChallengerPrompt(
        params: AIPromptParams,
        signal: AbortSignal,
    ): Promise<AIPromptRunResult<unknown>> {
        params.cancellationToken = params.cancellationToken ?? signal;
        return new AIPromptRunner().ExecutePrompt(params);
    }

    private dispatchChallengerIfConfigured(featureValues: FeatureValueWriteParams): void {
        const recordId = featureValues.Record.RecordID;
        const capturedPromptData = recordId ? this.championPromptDataByRecord.get(recordId) : undefined;
        const capturedUserMessage = recordId ? this.championUserMessageByRecord.get(recordId) : undefined;
        if (recordId) {
            this.championPromptDataByRecord.delete(recordId);
            this.championUserMessageByRecord.delete(recordId);
        }

        const config = this.ChallengerConfig;
        if (!config || !this.ShouldSampleChallenger(config)) {
            return;
        }
        if (this.inFlightShadowTasks.size >= this.MaxInFlightShadow) {
            this.droppedShadowCount++;
            return;
        }

        const frozenRecord: RecordRef = {
            ...featureValues.Record,
            Record: Object.freeze({ ...this.recordToPlain(featureValues.Record) }),
        };
        const contextSnapshot: RecordProcessorContext = { ...featureValues.Context };

        const task: Promise<void> = new Promise<void>((resolve) => {
            setImmediate(resolve);
        })
            .then(() =>
                this.executeChallengerShadow(
                    frozenRecord,
                    contextSnapshot,
                    config,
                    capturedPromptData,
                    capturedUserMessage,
                ),
            )
            .catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`InferProcessor: unhandled shadow challenger error for record '${frozenRecord.RecordID}': ${msg}`);
            })
            .finally(() => {
                this.inFlightShadowTasks.delete(task);
            });

        this.inFlightShadowTasks.add(task);
    }

    private async executeChallengerShadow(
        record: RecordRef,
        context: RecordProcessorContext,
        config: MJRecordProcessEntity_IRecordProcessChallengerConfig,
        capturedPromptData?: Record<string, unknown>,
        capturedUserMessage?: string | null,
    ): Promise<void> {
        const challengerPromptID = config.ChallengerPromptID?.trim();
        if (!challengerPromptID) {
            return;
        }

        const maxLatencyMs =
            typeof config.MaxLatencyMs === 'number' && Number.isFinite(config.MaxLatencyMs) && config.MaxLatencyMs > 0
                ? config.MaxLatencyMs
                : 5000;

        let rawAnswer: unknown;
        let aiPromptRunID: string | null = null;
        let aiModelID: string | null = null;
        let timedOut = false;
        let errorMessage: string | undefined;

        const abortController = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                const timeoutErr = new Error(`SHADOW_TIMEOUT: Challenger prompt exceeded MaxLatencyMs (${maxLatencyMs}ms)`);
                abortController.abort(timeoutErr);
                reject(timeoutErr);
            }, maxLatencyMs);
        });

        const shadowVaultKey = `shadow:${record.RecordID}:${randomUUID()}`;
        let runPromise: Promise<unknown> | undefined;
        try {
            runPromise = (async () => {
                await AIEngine.Instance.Config(false, context.ContextUser);
                const challengerPrompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, challengerPromptID));
                if (!challengerPrompt) {
                    throw new Error(`Challenger AI Prompt '${challengerPromptID}' not found`);
                }
                const models = (AIEngine.Instance.PromptModels ?? []).filter((pm) =>
                    UUIDsEqual(pm.PromptID, challengerPrompt.ID),
                );
                aiModelID = FeaturePipelinePin.SelectPrimaryModel(models)?.ModelID ?? null;

                const params = new AIPromptParams();
                params.prompt = challengerPrompt as MJAIPromptEntityExtended;
                params.data = capturedPromptData ?? (await this.buildScrubbedPromptData(record, context, shadowVaultKey));
                const userMessage =
                    capturedUserMessage !== undefined
                        ? capturedUserMessage
                        : await this.buildScrubbedUserMessage(record, context, shadowVaultKey);
                if (userMessage !== null) {
                    params.templateMessageRole = 'system';
                    params.conversationMessages = [{ role: ChatMessageRole.user, content: userMessage }];
                }
                params.contextUser = context.ContextUser;
                params.templateAutoescape = false;
                params.cancellationToken = abortController.signal;

                const promptResult = await this.ExecuteChallengerPrompt(params, abortController.signal);
                aiPromptRunID = promptResult.promptRun?.ID ?? null;
                if (!promptResult.success) {
                    throw new Error(promptResult.errorMessage ?? 'Challenger AI prompt execution failed');
                }
                let parsed = await this.afterPromptExecute(promptResult, record, context);
                if (typeof parsed === 'string') {
                    try {
                        parsed = JSON.parse(parsed);
                    } catch {
                        // keep raw string
                    }
                }
                return parsed;
            })();

            rawAnswer = await Promise.race([runPromise, timeoutPromise]);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.startsWith('SHADOW_TIMEOUT:')) {
                timedOut = true;
            }
            errorMessage = msg;
            LogError(`InferProcessor: challenger prompt '${challengerPromptID}' failed for record '${record.RecordID}': ${msg}`);
        } finally {
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            this.piiScrubber?.ClearRecordVault(shadowVaultKey);
        }

        await this.persistChallengerFeatureValues({
            record,
            context,
            challengerPromptID,
            aiModelID,
            aiPromptRunID,
            rawAnswer,
            timedOut,
            errorMessage,
        });

        if (runPromise) {
            await runPromise.catch(() => {});
        }
    }

    private async persistChallengerFeatureValues(options: {
        record: RecordRef;
        context: RecordProcessorContext;
        challengerPromptID: string;
        aiModelID: string | null;
        aiPromptRunID: string | null;
        rawAnswer: unknown;
        timedOut: boolean;
        errorMessage?: string;
    }): Promise<void> {
        const { record, context, challengerPromptID, aiModelID, aiPromptRunID, rawAnswer, timedOut, errorMessage } = options;
        const activeProvider = context.Provider ?? Metadata.Provider; // global-provider-ok: fallback when caller does not supply a per-request provider
        const entityID = context.EntityID || record.EntityID;
        if (!activeProvider || !entityID) {
            return;
        }

        const outputs =
            this.spec?.Outputs && this.spec.Outputs.length > 0
                ? this.spec.Outputs
                : [{ Name: 'Prediction', Ref: '$' } as DataFeatureOutput];

        const annotations = errorMessage ? { Reasoning: null, OutputConfidence: undefined } : this.RecordedAnnotations(rawAnswer);
        const now = new Date();

        for (const output of outputs) {
            try {
                const fv = await activeProvider.GetEntityObject<MJFeatureValueEntity>('MJ: Feature Values', context.ContextUser);
                fv.NewRecord();
                fv.RecordProcessID = context.RecordProcessID ?? null;
                fv.ProcessRunID = context.ProcessRunID ?? null;
                fv.EntityID = entityID;
                fv.RecordID = record.RecordID;
                fv.FeatureName = output.Name;
                fv.Role = 'Challenger';
                fv.Source = 'Pipeline';
                // ValueKeyHash is intentionally NULL on Challenger rows so they never collide with
                // the Champion row on UQ_FeatureValue_ValueKey (RecordProcessID, ValueKeyHash).
                fv.ValueKeyHash = null;
                fv.PromptID = challengerPromptID;
                fv.AIModelID = aiModelID;
                fv.AIPromptRunID = aiPromptRunID;
                fv.ComputedAt = now;

                if (errorMessage) {
                    fv.ValueNumeric = null;
                    fv.ValueText = null;
                    fv.ValueBoolean = null;
                    fv.ValueDate = null;
                    fv.ValueJSON = null;
                    fv.Confidence = null;
                    // One prefix: a timeout's message already starts with SHADOW_TIMEOUT:
                    const prefix = timedOut ? 'SHADOW_TIMEOUT:' : 'SHADOW_ERROR:';
                    fv.Reasoning = errorMessage.startsWith(prefix) ? errorMessage : `${prefix} ${errorMessage}`;
                } else {
                    const resolved = ResolveMappingRef(output.Ref, { $: rawAnswer });
                    const constraintType = OutputTargets.HasWriteTarget(output) ? undefined : output.Constraint?.Type;
                    const typed = FeatureValueCacheService.ToTypedValue(resolved !== undefined ? resolved : null, constraintType);
                    fv.ValueNumeric = typed.ValueNumeric;
                    fv.ValueText = typed.ValueText;
                    fv.ValueBoolean = typed.ValueBoolean;
                    fv.ValueDate = typed.ValueDate;
                    fv.ValueJSON = typed.ValueJSON;
                    fv.Confidence = annotations.OutputConfidence?.[output.Name] ?? null;
                    fv.Reasoning = annotations.Reasoning ?? null;
                }

                // the shadow row is a Pipeline Feature Value: saved through the write path's authorisation
                const saved = await FeatureValueWriteAuthorisations.Save(fv);
                if (!saved) {
                    LogError(
                        `InferProcessor: failed to save Challenger FeatureValue '${output.Name}' for record '${record.RecordID}': ${fv.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            } catch (saveErr: unknown) {
                const msg = saveErr instanceof Error ? saveErr.message : String(saveErr);
                LogError(`InferProcessor: error persisting Challenger FeatureValue '${output.Name}' for record '${record.RecordID}': ${msg}`);
            }
        }
    }

    /** The run-result pin of a Feature Value pin: this processor's pipeline version plus the pin's three key hashes. */
    protected RunPinOf(pin: FeaturePipelinePinData): FeaturePipelineRunPin {
        return { PipelineVersion: this.PipelineVersion, PromptVersionHash: pin.PromptVersionHash, AIModelID: pin.AIModelID, ParametersHash: pin.ParametersHash };
    }

    /** The pin this run computes under once resolved, else null (the run result of skipped records reports it). */
    public CurrentRunPin(): FeaturePipelineRunPin | null {
        return this.resolvedPin ? this.RunPinOf(this.resolvedPin.Pin) : null;
    }

    /** On a dry run, why the version registry would refuse the real run, else null. */
    public CurrentRunRefusal(): string | null {
        return this.dryRunRefusal;
    }

    /** The message a record fails with when its Feature Values cannot be written; also logged. */
    protected FeatureValueWriteFailure(e: unknown, record: RecordRef): string {
        const message = `Feature Value write failed: ${e instanceof Error ? e.message : String(e)}`;
        LogError(`InferProcessor: ${message} (record '${record.RecordID}')`);
        return message;
    }

    /** The message a dry-run record fails with when its stored Feature Values cannot be read for the preview; also logged. */
    protected FeatureValuePreviewFailure(e: unknown, record: RecordRef): string {
        const message = `Feature Value preview read failed: ${e instanceof Error ? e.message : String(e)}`;
        LogError(`InferProcessor: ${message} (record '${record.RecordID}')`);
        return message;
    }

    /**
     * Upserts a record's Feature Values for all outputs, on their key. `OutputConfidence` sets each output's confidence
     * ahead of `Confidence`; `OmitValues` writes every value as null (a superseded decision's row). When deferred
     * ({@link DeferFeatureValuesToWriteBack}) the write is queued for the record's write-back unit instead.
     * @returns What the upsert did; null when nothing is written now (a dry run, nothing to write, or deferred).
     */
    protected async UpsertFeatureValues(params: FeatureValueWriteParams): Promise<RecordFeatureValuesOutcome | null> {
        if (params.Context.DryRun === true) {
            if (!params.OmitValues) {
                await this.PreviewFeatureValuesOf(params);
            }
            return null;
        }
        if (!this.WritesHistory || !this.spec?.Outputs || this.spec.Outputs.length === 0 || !params.Context.RecordProcessID || !params.Context.EntityID) {
            return null;
        }
        if (this.deferFeatureValues) {
            const queued = this.pendingFeatureValues.get(params.Record.RecordID) || [];
            queued.push(params);
            this.pendingFeatureValues.set(params.Record.RecordID, queued);
            return null;
        }
        return this.WriteFeatureValues(params);
    }

    /**
     * On a dry run, works out what the record's outputs with no write target would store and keeps it for
     * {@link PreviewFeatureValues}: each one whose typed answer differs from the record's latest stored value
     * (its Pipeline value), or that has none. A withheld output stores nothing, so it is omitted.
     */
    protected async PreviewFeatureValuesOf(params: FeatureValueWriteParams): Promise<void> {
        const recordProcessID = params.Context.RecordProcessID;
        const entityID = params.Context.EntityID;
        const provider = params.Context.Provider;
        const targetless = (this.spec?.Outputs || []).filter((o) => !OutputTargets.HasWriteTarget(o));
        // a pipeline that writes no history stores nothing, so it previews nothing (as UpsertFeatureValues writes nothing)
        if (!this.WritesHistory || !recordProcessID || !entityID || !provider || targetless.length === 0) {
            return;
        }
        const withheld = new Set(InferProcessor.WithheldOutputsOf(params.Payload).map((w) => w.OutputName));
        const outputs = targetless.filter((o) => !withheld.has(o.Name));
        if (outputs.length === 0) {
            this.featureValuePreviews.delete(params.Record.RecordID);
            return;
        }
        // the Pipeline value only: that is what a real run decides Upserted / Unchanged against
        const stored = await FeatureValueCacheService.Instance.GetLatestPipelineValues({
            RecordProcessID: recordProcessID, EntityID: entityID, RecordID: params.Record.RecordID, FeatureNames: outputs.map((o) => o.Name),
            ContextUser: params.Context.ContextUser, Provider: provider,
        });
        const previews: FeatureValuePreview[] = [];
        for (const output of outputs) {
            const resolved = ResolveMappingRef(output.Ref, { $: params.Payload });
            const proposed = FeatureValueCacheService.ToTypedValue(resolved !== undefined ? resolved : null, output.Constraint?.Type);
            const latest = stored.get(output.Name.toLowerCase());
            const proposedValue = FeatureValueCacheService.NativeValueOf(proposed);
            const previousValue = latest ? FeatureValueCacheService.NativeValueOf(latest) : null;
            if (!latest || !InferProcessor.sameFeatureValue(previousValue, proposedValue)) {
                previews.push({ FeatureName: output.Name, Previous: previousValue ?? null, Proposed: proposedValue });
            }
        }
        if (previews.length > 0) {
            this.featureValuePreviews.set(params.Record.RecordID, previews);
        } else {
            this.featureValuePreviews.delete(params.Record.RecordID);
        }
    }

    /**
     * The TSType a constraint implies for an output with no write target (no column to take one from): `'number'` for
     * numeric and money, `'boolean'` for boolean, `'Date'` for date; undefined for the others.
     */
    public static ConstraintTSType(constraintType: ValueConstraint['Type']): string | undefined {
        switch (constraintType) {
            case 'numeric':
            case 'money':
                return 'number';
            case 'boolean':
                return 'boolean';
            case 'date':
                return 'Date';
            default:
                return undefined;
        }
    }

    /** Whether two native Feature Values are the same value (dates by instant, objects by content). `unknown`: a Feature Value is of any output type. */
    private static sameFeatureValue(a: unknown, b: unknown): boolean {
        return Canonicalize(a instanceof Date ? a.toISOString() : a) === Canonicalize(b instanceof Date ? b.toISOString() : b);
    }

    /** What the record's outputs with no write target would store on this dry-run batch; empty when none would change. */
    public PreviewFeatureValues(recordID: string): FeatureValuePreview[] {
        return this.featureValuePreviews.get(recordID) || [];
    }

    /** What the record's unmapped outputs would store on this dry-run batch (`WriteBackProcessor` hook). */
    public PreviewRecordValues(recordID: string): WriteBackValuePreview[] {
        return this.PreviewFeatureValues(recordID).map((p) => ({
            Name: p.FeatureName,
            Label: `${p.FeatureName} (feature value)`,
            Previous: p.Previous,
            Proposed: p.Proposed,
        }));
    }

    /** Writes one record's Feature Values now, on `params.Context.Provider`, and keeps the values they replaced. */
    protected async WriteFeatureValues(params: FeatureValueWriteParams): Promise<RecordFeatureValuesOutcome> {
        const outputs = this.spec?.Outputs || [];
        const recordProcessID = params.Context.RecordProcessID;
        const entityID = params.Context.EntityID;
        if (!recordProcessID || !entityID) {
            throw new Error('InferProcessor: a Feature Value write needs the run\'s pipeline and entity');
        }

        const outputsList: FeatureValueOutputItem[] = [];
        const sources = { $: params.Payload };
        // an output withheld below its confidence floor records the abstention: a row with no value
        const withheld = new Set(InferProcessor.WithheldOutputsOf(params.Payload).map((w) => w.OutputName));

        for (const output of outputs) {
            const val = params.OmitValues || withheld.has(output.Name) ? null : ResolveMappingRef(output.Ref, sources);
            outputsList.push({
                featureName: output.Name,
                value: val !== undefined ? val : null,
                reasoning: params.Reasoning,
                // `??` because 0 is a valid confidence
                confidence: params.OutputConfidence?.[output.Name] ?? params.Confidence,
                // typed storage by constraint applies to outputs with no write target only: a written output keeps its storage
                constraintType: OutputTargets.HasWriteTarget(output) ? undefined : output.Constraint?.Type,
            });
        }

        const outcome = await FeatureValueCacheService.Instance.RecordFeatureValues({
            recordProcessID,
            entityID,
            recordID: params.Record.RecordID,
            outputs: outputsList,
            promptID: params.PromptID,
            constraintHash: params.ConstraintHash,
            processRunID: params.Context.ProcessRunID,
            aiPromptRunID: params.AIPromptRunID,
            featureValueCacheID: params.FeatureValueCacheID,
            pipelineVersion: this.PipelineVersion,
            promptVersionHash: params.Pin.PromptVersionHash,
            aiModelID: params.Pin.AIModelID,
            parametersHash: params.Pin.ParametersHash,
            inputHash: params.InputHash,
            source: 'Pipeline',
            // a superseded decision's row (no values) is history: it never takes the latest value back from the answer
            historyOnly: params.OmitValues === true,
            // effective from the instant the input took its current value, not the computation time
            inputAsOf: InferProcessor.InputAsOfOf(params.Record),
            contextUser: params.Context.ContextUser,
            provider: params.Context.Provider,
        });
        this.KeepPreviousValues(params.Record.RecordID, outcome.Previous);
        return outcome;
    }

    /**
     * The input-as-of instant of a record as the run loop read it: its update timestamp (the field
     * {@link EntityInfo.UpdatedAtFieldName} names, matched case-insensitively; a Date or the text a view returns). It is
     * the source row's own timestamp, so an input that the mapping reads from a related row does not move it. Null when
     * the record carries none or it does not parse, so the value is effective from its computation time.
     */
    public static InputAsOfOf(record: RecordRef): Date | null {
        const stamp = InferProcessor.updatedAtOf(record.Record);
        if (stamp === null) {
            return null;
        }
        const instant = new Date(stamp);
        return Number.isNaN(instant.getTime()) ? null : instant;
    }

    /**
     * The update timestamp of the record the run loop holds (an entity object's field, or the plain row's), when it is a
     * Date or text; null otherwise.
     */
    private static updatedAtOf(held: RecordRef['Record']): Date | string | null {
        const fieldName = EntityInfo.UpdatedAtFieldName;
        let stamp: RecordRef['Record'];
        if (held instanceof BaseEntity) {
            stamp = held.GetFieldByName(fieldName)?.Value;
        } else if (isPlainRecord(held)) {
            const wanted = fieldName.trim().toLowerCase();
            const key = Object.keys(held).find((k) => k.trim().toLowerCase() === wanted);
            stamp = key === undefined ? undefined : held[key];
        }
        return stamp instanceof Date || typeof stamp === 'string' ? stamp : null;
    }

    /** Keeps a record's pre-run values: the first write's capture per feature in this batch. */
    protected KeepPreviousValues(recordID: string, previous: Record<string, TypedFeatureValue | null>): void {
        const kept = this.previousFeatureValues.get(recordID) || {};
        for (const [featureName, value] of Object.entries(previous)) {
            if (!(featureName in kept)) {
                kept[featureName] = value;
            }
        }
        this.previousFeatureValues.set(recordID, kept);
    }

    /** Computes the watermark basis hash for Checksum strategy: the record's prompt data and the pin. */
    public async ComputeBasisHash(record: RecordRef, context: RecordProcessorContext): Promise<string> {
        await this.ensureRecordsLoaded([record], context);
        await AIEngine.Instance.Config(false, context.ContextUser);
        const prompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, this.promptID));
        const pin = prompt ? await this.ResolvePin(prompt as MJAIPromptEntityExtended, context) : null;
        const promptData = await this.buildPromptData(record, context);
        return ComputeContentHashAsync({
            promptData,
            promptVersionHash: pin?.PromptVersionHash || '',
            aiModelID: pin?.AIModelID || null,
            parametersHash: pin?.ParametersHash || null,
            specHash: pin?.SpecHash || null,
        });
    }

    // -------------------------------------------------------------------------------------------------
    // Feature Pipeline driver (resolved from MJ: Feature Pipeline Types by DataFeatureSpec.PipelineType)
    // -------------------------------------------------------------------------------------------------

    /**
     * Resolves the driver for this pipeline's type, once per processor instance.
     *
     * The type is `DataFeatureSpec.PipelineType`, or `LLM` when absent. It is matched by name
     * (case-insensitive, trimmed) against the `MJ: Feature Pipeline Types` catalog cached by
     * `KnowledgeHubMetadataEngine`, and its `DriverClass` is created through the ClassFactory. `LLM`
     * resolves to {@link LLMFeaturePipelineDriver} when the catalog has no `LLM` row, or cannot be read,
     * so a database without the seed row keeps working. The driver's `ValidateOutputs` then runs once.
     *
     * @throws Error when the type is not in the catalog (and is not `LLM`), is not Active, names a
     * DriverClass that is not registered, or cannot produce every output (naming each one).
     */
    protected async ResolveDriver(context: RecordProcessorContext): Promise<BaseFeaturePipelineDriver> {
        this.driverResolution ??= this.resolveDriverFromCatalog(context);
        return this.driverResolution;
    }

    /** Runs {@link ResolveDriver}, turning a resolution error into a message the caller fails the record with. */
    private async resolveDriverOrError(
        context: RecordProcessorContext
    ): Promise<{ Driver: BaseFeaturePipelineDriver } | { ErrorMessage: string }> {
        try {
            return { Driver: await this.ResolveDriver(context) };
        } catch (e) {
            return { ErrorMessage: e instanceof Error ? e.message : String(e) };
        }
    }

    /** Finds the pipeline's type in the catalog, creates its driver, and checks it can produce every output. */
    private async resolveDriverFromCatalog(context: RecordProcessorContext): Promise<BaseFeaturePipelineDriver> {
        const typeName = this.spec?.PipelineType ?? LLM_PIPELINE_TYPE;
        const pipelineType = await this.findPipelineType(typeName, context);
        const driver = pipelineType ? this.createDriver(pipelineType) : this.createDriverWithoutCatalogRow(typeName);
        if (this.spec) {
            this.assertDriverProducesOutputs(driver, typeName, this.spec, context);
        }
        return driver;
    }

    /**
     * Looks the type up by name in the catalog. If the catalog cannot be read, `LLM` is treated as not
     * found (and so still resolves); any other type fails, because only the catalog names its driver.
     */
    private async findPipelineType(typeName: string, context: RecordProcessorContext): Promise<MJFeaturePipelineTypeEntity | undefined> {
        try {
            await KnowledgeHubMetadataEngine.Instance.Config(false, context.ContextUser, context.Provider);
            const wanted = typeName.trim().toLowerCase();
            return KnowledgeHubMetadataEngine.Instance.FeaturePipelineTypes.find((t) => t.Name?.trim().toLowerCase() === wanted);
        } catch (e) {
            const reason = e instanceof Error ? e.message : String(e);
            if (!IsLLMPipelineType(typeName)) {
                throw new Error(`Feature Pipeline type '${typeName}' could not be resolved: MJ: Feature Pipeline Types could not be read: ${reason}`);
            }
            LogError(`InferProcessor: MJ: Feature Pipeline Types could not be read (${reason}); running as LLM`);
            return undefined;
        }
    }

    /** The driver for a type with no catalog row: `LLM` still runs; any other name is an error. */
    private createDriverWithoutCatalogRow(typeName: string): BaseFeaturePipelineDriver {
        if (IsLLMPipelineType(typeName)) {
            return new LLMFeaturePipelineDriver();
        }
        throw new Error(`Feature Pipeline type '${typeName}' was not found in MJ: Feature Pipeline Types.`);
    }

    /** Creates an Active type's driver from its registered `DriverClass`. */
    private createDriver(pipelineType: MJFeaturePipelineTypeEntity): BaseFeaturePipelineDriver {
        if (pipelineType.Status !== 'Active') {
            throw new Error(`Feature Pipeline type '${pipelineType.Name}' is ${pipelineType.Status}; only an Active type can run.`);
        }
        const driverClass = pipelineType.DriverClass;
        const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseFeaturePipelineDriver>(BaseFeaturePipelineDriver, driverClass);
        if (!driver || driver.constructor === BaseFeaturePipelineDriver) {
            throw new Error(
                `Feature Pipeline type '${pipelineType.Name}' names DriverClass '${driverClass}', which is not registered ` +
                `with @RegisterClass(BaseFeaturePipelineDriver, '${driverClass}').`
            );
        }
        return driver;
    }

    /**
     * The value lists of the pipeline's own entity (`context.EntityID`), for the output check and the
     * driver. Consults only that entity's fields, so a same-named field elsewhere is never read; undefined
     * when the run names no entity or the provider does not know it.
     */
    private buildFieldValuesLookup(context: RecordProcessorContext): FeaturePipelineFieldValueLookup | undefined {
        if (!context.EntityID) {
            return undefined;
        }
        const provider = context.Provider ?? Metadata.Provider; // global-provider-ok: last-resort fallback for a context built without its provider
        return typeof provider?.EntityByID === 'function' ? BuildEntityFieldValueLookup(provider.EntityByID(context.EntityID)) : undefined;
    }

    /** Fails when the driver cannot produce one or more of the spec's outputs, naming every one. */
    private assertDriverProducesOutputs(
        driver: BaseFeaturePipelineDriver,
        typeName: string,
        spec: DataFeatureSpec,
        context: RecordProcessorContext
    ): void {
        const fieldValues = this.buildFieldValuesLookup(context);
        const messages = driver.ValidateOutputs(spec, fieldValues);
        if (messages.length > 0) {
            throw new Error(`Feature Pipeline type '${typeName}' cannot produce every output: ${messages.join(' ')}`);
        }
    }

    /** Keeps what a record's prompt call cost (the model's usage, else its prompt run row), for the re-derivation budget. */
    private noteCallCost(record: RecordRef, result: AIPromptRunResult<unknown>): void {
        const cost = result.chatResult?.data?.usage?.cost ?? result.promptRun?.Cost ?? null;
        if (record.RecordID && typeof cost === 'number' && Number.isFinite(cost)) {
            this.callCosts.set(record.RecordID, cost);
        }
    }

    /** Returns the lazily-initialized PII scrubber when `redactionModeID` is configured, else `null` (zero overhead). */
    private getPiiScrubber(): FeaturePipelinePIIScrubber | null {
        if (!this.redactionModeID) {
            return null;
        }
        if (!this.piiScrubber) {
            this.piiScrubber = new FeaturePipelinePIIScrubber(
                this.redactionModeID,
                this.spec?.PIIProtection ?? this.effectivePIIProtection,
                this.PIIModeResolver
            );
        }
        return this.piiScrubber;
    }

    /**
     * Computes a record's cache key. When `redactionModeID` is active:
     * - `keyJSON` and `keyDisplay` are derived strictly from the scrubbed values (zero raw PII).
     * - `keyHash` is a server-keyed HMAC-SHA256 over the scrubbed key hash + normalized raw key basis
     *   so distinct PII keys (e.g. Alice's vs Bob's email) never collapse onto the same cache row
     *   while remaining resistant to offline brute-force against SSNs/phone numbers (F-2).
     */
    private async computeCacheKeyForRecord(
        record: RecordRef,
        keyFields: string[] | undefined,
        context: RecordProcessorContext
    ): Promise<CacheKeyResult> {
        const plain = this.recordToPlain(record);
        const scrubber = this.getPiiScrubber();
        if (!scrubber) {
            return FeatureValueCacheService.Instance.ComputeCacheKey({
                keyFields,
                recordData: plain,
            });
        }
        const canonical = this.projectCanonicalRecordDataForScrub(plain);
        const scrubbedData = await scrubber.ScrubRecordForCacheKey(
            record.RecordID,
            canonical,
            context.ContextUser,
            context.Provider
        );
        const scrubbedKey = await FeatureValueCacheService.Instance.ComputeCacheKey({
            keyFields,
            recordData: scrubbedData,
        });
        // Always derive rawBasis from the full `plain` record (never `canonical`, which drops fields
        // outside `Context.Fields` like `ID`), so Query and EntityDocument contexts keep identical
        // per-record cache key distinctness with and without RedactionModeID (F-1).
        const rawBasis = scrubber.NormalizeRawCacheKeyBasis(plain, keyFields);
        return {
            keyHash: scrubber.ComputeKeyedCacheHash(scrubbedKey.keyHash, rawBasis),
            keyJSON: scrubbedKey.keyJSON,
            keyDisplay: scrubbedKey.keyDisplay,
        };
    }

    /**
     * Returns plain record data for cache-key computation, scrubbed first in a deterministic canonical
     * field order (`Caching.KeyFields` first, then `Context.Fields`, else sorted keys) when
     * `redactionModeID` is active so placeholder numbering aligns identically across cache misses,
     * single-record cache hits, batch cache hits, and batch fan-out.
     */
    private async recordDataForCacheKey(record: RecordRef, context: RecordProcessorContext): Promise<Record<string, unknown>> {
        const plain = this.recordToPlain(record);
        const scrubber = this.getPiiScrubber();
        if (!scrubber) {
            return plain;
        }
        const canonical = this.projectCanonicalRecordDataForScrub(plain);
        return scrubber.ScrubRecordForCacheKey(record.RecordID, canonical, context.ContextUser, context.Provider);
    }

    /** Orders record fields deterministically (`KeyFields` -> `Context.Fields` -> sorted) before PII vaulting. */
    private projectCanonicalRecordDataForScrub(plain: Record<string, unknown>): Record<string, unknown> {
        const keyFields = this.spec?.Caching?.KeyFields;
        const contextFields = this.spec?.Context?.Fields;
        const byLower = new Map<string, string>();
        for (const key of Object.keys(plain)) {
            byLower.set(key.toLowerCase(), key);
        }

        const ordered: Record<string, unknown> = {};
        const addedLower = new Set<string>();
        const addIfPresent = (fieldName: string): void => {
            const lower = fieldName.toLowerCase();
            if (addedLower.has(lower)) {
                return;
            }
            const actualKey = byLower.get(lower);
            if (actualKey !== undefined) {
                ordered[actualKey] = plain[actualKey];
                addedLower.add(lower);
            }
        };

        if (keyFields && keyFields.length > 0) {
            for (const f of keyFields) {
                addIfPresent(f);
            }
        }
        if (contextFields && contextFields.length > 0) {
            for (const f of contextFields) {
                addIfPresent(f);
            }
        }
        if ((!keyFields || keyFields.length === 0) && (!contextFields || contextFields.length === 0)) {
            for (const key of Object.keys(plain).sort()) {
                addIfPresent(key);
            }
        }
        return ordered;
    }

    /**
     * Shared scrubbed prompt-data builder used by both champion compute hooks and shadow challenger
     * fallbacks on cache hits (F-4).
     */
    private async buildScrubbedPromptData(
        record: RecordRef,
        context: RecordProcessorContext,
        vaultRecordID: string = record.RecordID
    ): Promise<Record<string, unknown>> {
        const rawData = await this.buildPromptData(record, context);
        const scrubber = this.getPiiScrubber();
        return scrubber
            ? scrubber.ScrubPromptData(vaultRecordID, rawData, context.ContextUser, context.Provider)
            : rawData;
    }

    /**
     * Shared scrubbed user-message builder used by both champion compute hooks and shadow challenger
     * fallbacks on cache hits (F-4).
     */
    private async buildScrubbedUserMessage(
        record: RecordRef,
        context: RecordProcessorContext,
        vaultRecordID: string = record.RecordID
    ): Promise<string | null> {
        const rawMsg = await this.BuildUserMessage(record);
        const scrubber = this.getPiiScrubber();
        return scrubber
            ? scrubber.ScrubUserMessage(vaultRecordID, rawMsg, context.ContextUser, context.Provider)
            : rawMsg;
    }

    /**
     * Materializes a cached or fan-out scrubbed payload for `record`: when `RehydrateOutputs === true`
     * and the active redaction mode is reversible, rehydrates string values against `record`'s own vault
     * and recomputes `RecordedAnnotations` (F-5).
     */
    private async materializeScrubbedPayloadForRecord(
        record: RecordRef,
        scrubbedPayload: unknown,
        context: RecordProcessorContext
    ): Promise<{ Payload: unknown; Rehydrated: boolean; Annotations: ReturnType<InferProcessor['RecordedAnnotations']> }> {
        const scrubber = this.getPiiScrubber();
        if (!scrubber || !(await scrubber.ShouldRehydrateOutputs(context.ContextUser, context.Provider))) {
            return { Payload: scrubbedPayload, Rehydrated: false, Annotations: this.RecordedAnnotations(scrubbedPayload) };
        }
        if (!scrubber.HasVault(record.RecordID)) {
            await this.recordDataForCacheKey(record, context);
        }
        if (scrubber.HasUnresolvedPlaceholders(record.RecordID, scrubbedPayload)) {
            await this.buildScrubbedPromptData(record, context);
        }
        if (
            this.spec?.Context?.RecordAsUserMessage === true &&
            scrubber.HasUnresolvedPlaceholders(record.RecordID, scrubbedPayload)
        ) {
            await this.buildScrubbedUserMessage(record, context);
        }
        const rehydrated = await scrubber.RehydrateOutputPayload(
            record.RecordID,
            scrubbedPayload,
            context.ContextUser,
            context.Provider
        );
        return { Payload: rehydrated, Rehydrated: true, Annotations: this.RecordedAnnotations(rehydrated) };
    }

    /** The driver's callbacks into this processor's overridable steps, so extensions keep working. */
    private buildComputeHooks(): FeaturePipelineComputeHooks {
        return {
            BuildPromptData: async (record, ctx) => {
                const data = await this.buildScrubbedPromptData(record, ctx);
                if (record.RecordID && this.capturesChampionInputs) {
                    this.championPromptDataByRecord.set(record.RecordID, data);
                }
                return data;
            },
            BeforeBuildContext: (record, ctx) => this.beforeBuildContext(record, ctx),
            BeforePromptExecute: (params, record, ctx) => this.beforePromptExecute(params, record, ctx),
            AfterPromptExecute: (result, record, ctx) => {
                this.noteCallCost(record, result);
                return this.afterPromptExecute(result, record, ctx);
            },
            BuildUserMessage: async (record, ctx) => {
                const msg = await this.buildScrubbedUserMessage(record, ctx);
                if (record.RecordID && this.capturesChampionInputs) {
                    this.championUserMessageByRecord.set(record.RecordID, msg);
                }
                return msg;
            },
        };
    }

    // -------------------------------------------------------------------------------------------------
    // P1-6 Lifecycle Hooks (overridable by subclasses registered under DataFeatureSpec.ProcessorExtensionKey)
    // -------------------------------------------------------------------------------------------------

    /** Lifecycle hook called before prompt data context is constructed. */
    protected async beforeBuildContext(record: RecordRef, ctx: RecordProcessorContext): Promise<void> {}

    /** Lifecycle hook called immediately before ExecutePrompt is invoked. */
    protected async beforePromptExecute(params: AIPromptParams, record: RecordRef, ctx: RecordProcessorContext): Promise<void> {}

    /** Lifecycle hook called after prompt execution returns successfully. Defaults to returning result.result. */
    protected async afterPromptExecute(
        result: AIPromptRunResult<unknown>,
        record: RecordRef,
        ctx: RecordProcessorContext
    ): Promise<unknown> {
        return result.result ?? {};
    }

    /**
     * Layer 2 output validation hook. Evaluates outputs against declared constraints, applies OnViolation
     * policies (fail, null, coerce-to-other), and builds the processed payload. `replacedOutputs` names
     * the outputs whose value a `null` or `coerce-to-other` policy replaced.
     */
    protected async validateOutputs(
        outputs: DataFeatureOutput[],
        rawResult: unknown,
        record: RecordRef,
        ctx: RecordProcessorContext
    ): Promise<{ valid: boolean; payload?: unknown; errorMessage?: string; replacedOutputs?: string[] }> {
        if (!outputs || !Array.isArray(outputs) || outputs.length === 0) {
            return { valid: true, payload: InferProcessor.WithoutReservedKeys(rawResult) };
        }

        // The model's own answer never sets the reserved keys: only this check and the driver write them
        let payloadCopy: unknown = InferProcessor.WithoutReservedKeys(
            typeof rawResult === 'object' && rawResult !== null ? structuredClone(rawResult) : rawResult
        );
        const violations: Array<{ outputName: string; violationMessage: string; policy: ViolationPolicy }> = [];

        for (const output of outputs) {
            if (!output.Constraint) {
                continue;
            }

            const sources = { $: rawResult };
            const rawVal = ResolveMappingRef(output.Ref, sources);

            // A field target lends its column's TSType; an output with no write target takes the type its constraint
            // implies, so a quoted '0.75' or 'true' coerces as it would for a typed column
            const target = OutputTargets.HasWriteTarget(output) ? output.Target : undefined;
            const field = target?.Mode === 'field'
                ? ctx.Provider?.EntityByID(record.EntityID)?.Fields?.find(
                    (f) => f.Name.toLowerCase() === target.EntityFieldName.toLowerCase()
                )
                : undefined;
            const valueTSType = target ? field?.TSType : InferProcessor.ConstraintTSType(output.Constraint.Type);

            // The resolved constraint carries the field's value list for an enum with FromFieldMetadata and a
            // lookup's allowed rows; an array output with an ItemRef is checked item by item
            const validation = ValidateOutputItems(rawVal, output.Constraint, {
                targetFieldTSType: valueTSType,
                resolved: (await this.ResolveConstraints(ctx)).get(output.Name) || undefined,
            });

            if (!validation.valid) {
                return {
                    valid: false,
                    errorMessage: `Constraint violation for '${output.Name}': ${validation.violationMessage}`,
                };
            }

            if (validation.violationPolicyApplied === 'null' || validation.violationPolicyApplied === 'coerce-to-other') {
                violations.push({
                    outputName: output.Name,
                    violationMessage: validation.violationMessage ?? 'Constraint violation',
                    policy: validation.violationPolicyApplied,
                });
            }

            if (validation.coerced || validation.value !== rawVal) {
                if (output.Ref === '$') {
                    payloadCopy = validation.value;
                } else if (typeof payloadCopy === 'object' && payloadCopy !== null && output.Ref.startsWith('$.')) {
                    const propPath = output.Ref.substring(2);
                    SetNestedValue(payloadCopy as Record<string, unknown>, propPath, validation.value);
                }
            }
        }

        if (typeof payloadCopy === 'object' && payloadCopy !== null && violations.length > 0) {
            (payloadCopy as Record<string, unknown>)._violations = violations;
        }

        return { valid: true, payload: payloadCopy, replacedOutputs: violations.map((v) => v.outputName) };
    }

    /**
     * The driver's per-output confidences, less those of outputs whose value the constraint check replaced:
     * a confidence belongs to the value the model gave, not to a null or 'Other' written in its place.
     * Undefined when none remain.
     */
    private confidenceOfKeptValues(
        confidence: Record<string, number> | undefined,
        replacedOutputs: string[] | undefined
    ): Record<string, number> | undefined {
        if (!confidence) {
            return undefined;
        }
        const replaced = new Set(replacedOutputs ?? []);
        const kept = Object.entries(confidence).filter(([outputName]) => !replaced.has(outputName));
        return kept.length > 0 ? Object.fromEntries(kept) : undefined;
    }

    /** The reserved payload key listing the outputs withheld below their confidence floor (cached with the outputs). */
    public static readonly BELOW_CONFIDENCE_KEY = '_belowConfidence';

    /**
     * Withholds each output below its confidence floor (by the confidences its Feature Values carry): nulled in the
     * payload and named under {@link BELOW_CONFIDENCE_KEY}.
     * @param payload - the validated payload; `unknown` on purpose, a model's answer of any shape
     */
    protected ApplyConfidenceFloors(payload: unknown): unknown {
        const below = ConfidenceFloor.FindBelow(this.spec?.Outputs || [], this.RecordedAnnotations(payload).OutputConfidence);
        if (below.length === 0) {
            return payload;
        }
        let withheld: Record<string, unknown> = isPlainRecord(payload) ? structuredClone(payload) : {};
        for (const b of below) {
            const ref = FindOutputByName(this.spec?.Outputs || [], b.OutputName)?.Ref;
            if (ref === '$') {
                withheld = {}; // the whole answer is the withheld output
            } else if (ref?.startsWith('$.')) {
                SetNestedValue(withheld, ref.substring(2), null);
            }
        }
        return { ...withheld, [InferProcessor.BELOW_CONFIDENCE_KEY]: below };
    }

    /** The outputs a payload withheld below their confidence floor ({@link BELOW_CONFIDENCE_KEY}); empty when none. */
    public static WithheldOutputsOf(payload: unknown): BelowConfidenceOutput[] {
        const stored = isPlainRecord(payload) ? payload[InferProcessor.BELOW_CONFIDENCE_KEY] : undefined;
        if (!Array.isArray(stored)) {
            return [];
        }
        return stored.flatMap((v: unknown): BelowConfidenceOutput[] => {
            if (!isPlainRecord(v) || typeof v.OutputName !== 'string' || typeof v.MinConfidence !== 'number' || v.Policy !== 'null') {
                return [];
            }
            return [{ OutputName: v.OutputName, Confidence: typeof v.Confidence === 'number' ? v.Confidence : null, MinConfidence: v.MinConfidence, Policy: v.Policy }];
        });
    }

    /** The field and child-entity targets a successful result withheld; undefined when it withheld nothing. */
    public WithheldWriteBackTargets(result: RecordResult): WithheldWriteBackTargets | undefined {
        const names = result.Status === 'Succeeded' ? result.BelowConfidenceOutputs || [] : [];
        if (names.length === 0) {
            return undefined;
        }
        const outputs = names.flatMap((n) => FindOutputByName(this.spec?.Outputs || [], n) || []).filter(OutputTargets.HasWriteTarget);
        if (outputs.length === 0) {
            return undefined;
        }
        return {
            Fields: outputs.flatMap((o) => (o.Target.Mode === 'field' ? [o.Target.EntityFieldName] : [])),
            ChildEntities: outputs.flatMap((o) => (o.Target.Mode === 'child' ? [o.Target.EntityName] : [])),
        };
    }

    /** The model's reasoning ({@link ModelAnswer.Reasoning}); undefined when capture is off. */
    public static ExtractReasoning(rawResult: unknown, capture: boolean): string | undefined {
        return capture ? ModelAnswer.Reasoning(rawResult) : undefined;
    }

    /** Whether the pipeline records the model's reasoning (`CaptureReasoning`, on unless the spec turns it off). */
    private get captureReasoning(): boolean {
        return this.spec?.CaptureReasoning !== false;
    }

    /** Per-output confidences read at each output's ConfidenceRef, for values in [0, 1]. */
    private confidenceFromRefs(result: unknown): Record<string, number> | undefined {
        const out: Record<string, number> = {};
        for (const o of this.spec?.Outputs || []) {
            if (!o.ConfidenceRef) {
                continue;
            }
            const v = ResolveMappingRef(o.ConfidenceRef, { $: result });
            if (typeof v === 'number' && v >= 0 && v <= 1) {
                out[o.Name] = v;
            }
        }
        return Object.keys(out).length > 0 ? out : undefined;
    }

    /** The reserved payload key holding the driver's own per-output confidences (cached with the outputs). */
    public static readonly DRIVER_CONFIDENCE_KEY = '_confidence';

    /** The payload with the driver's confidences under {@link DRIVER_CONFIDENCE_KEY}; unchanged without any or for a non-object. */
    protected static WithDriverConfidence(payload: unknown, driverConfidence: Record<string, number> | undefined): unknown {
        if (!driverConfidence || !isPlainRecord(payload)) {
            return payload;
        }
        return { ...payload, [InferProcessor.DRIVER_CONFIDENCE_KEY]: driverConfidence };
    }

    /**
     * The reasoning and per-output confidences a record's Feature Values carry, read from the payload the Dedup Cache
     * stores (so a cache hit records what the miss recorded). The driver's confidence wins over a ConfidenceRef; an
     * output the constraint check replaced gets none.
     */
    protected RecordedAnnotations(payload: unknown): Pick<FeatureValueWriteParams, 'Reasoning' | 'OutputConfidence'> {
        const fields: Record<string, unknown> = isPlainRecord(payload) ? payload : {};
        const violations = Array.isArray(fields._violations) ? fields._violations : [];
        const replaced = violations.flatMap((v) => isPlainRecord(v) && typeof v.outputName === 'string' ? [v.outputName] : []);
        const confidence = this.confidenceOfKeptValues(
            { ...(this.confidenceFromRefs(payload) || {}), ...InferProcessor.DriverConfidenceOf(fields) },
            replaced
        );
        return {
            Reasoning: InferProcessor.ExtractReasoning(payload, this.captureReasoning) || null,
            ...(confidence ? { OutputConfidence: confidence } : {}),
        };
    }

    /** The allowed values an output resolved from outside its spec (lookup rows, field-metadata enum values). */
    protected static ResolvedAllowedValuesOf(output: DataFeatureOutput, resolved: ResolvedConstraint | null | undefined): string[] | undefined {
        const allowed = resolved?.AllowedValues;
        if (!allowed || allowed.length === 0) {
            return undefined;
        }
        const c = output.Constraint;
        const external = c?.Type === 'lookup' || (c?.Type === 'enum' && c.FromFieldMetadata === true);
        return external ? allowed : undefined;
    }

    /** The driver confidences a payload stores under {@link DRIVER_CONFIDENCE_KEY} (numbers in [0, 1] only). */
    protected static DriverConfidenceOf(fields: Record<string, unknown>): Record<string, number> {
        const stored = fields[InferProcessor.DRIVER_CONFIDENCE_KEY];
        if (!isPlainRecord(stored)) {
            return {};
        }
        return Object.fromEntries(Object.entries(stored).flatMap(([name, v]) => (typeof v === 'number' && v >= 0 && v <= 1 ? [[name, v]] : [])));
    }

    /** The payload keys this processor reserves; they ride in the cached and result payloads. */
    public static readonly RESERVED_PAYLOAD_KEYS: readonly string[] = ['_violations', InferProcessor.DRIVER_CONFIDENCE_KEY, InferProcessor.BELOW_CONFIDENCE_KEY];

    /** A model's answer without the reserved keys ({@link RESERVED_PAYLOAD_KEYS}); a non-object answer as it is. */
    protected static WithoutReservedKeys(answer: unknown): unknown {
        if (!isPlainRecord(answer)) {
            return answer;
        }
        return Object.fromEntries(Object.entries(answer).filter(([key]) => !InferProcessor.RESERVED_PAYLOAD_KEYS.includes(key)));
    }

    /** Lifecycle hook to resolve a dedup cache key for this record. Default returns null (computed by cache service). */
    protected async resolveCacheKey(record: RecordRef, spec: DataFeatureSpec | undefined, ctx: RecordProcessorContext): Promise<string | null> {
        return null;
    }

    /** Lifecycle hook called before write-back is executed on this record. */
    public async beforeWriteBack(  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it, and WriteBackProcessor also probes for it by string
        mapping: OutputMappingConfig | undefined,
        result: unknown,
        record: RecordRef,
        ctx: RecordProcessorContext
    ): Promise<void> {}

    // -------------------------------------------------------------------------------------------------
    // Context Construction & Helpers
    // -------------------------------------------------------------------------------------------------

    /**
     * Creates the parser that renders the spec's context Entity Document for a record.
     * @param provider the run's provider, which resolves the document's entities; the parser's default when omitted
     */
    protected CreateContextDocumentParser(provider?: IMetadataProvider): EntityDocumentTemplateParser {
        const parser = EntityDocumentTemplateParser.CreateInstance();
        if (provider) {
            parser.ProviderOverride = provider;
        }
        return parser;
    }

    /**
     * Builds the data object passed to the prompt.
     * Incorporates spec.Context (EntityDocumentID rendering, QueryID parameterized execution, Field filtering),
     * input mapping, and Layer-1 constraint instructions.
     */
    protected async buildPromptData(record: RecordRef, ctx?: RecordProcessorContext): Promise<Record<string, unknown>> {
        let recordData = this.recordToPlain(record);

        // Context.Fields projection: filter record fields if explicit fields are listed
        if (this.spec?.Context?.Fields && this.spec.Context.Fields.length > 0) {
            const allowed = new Set(this.spec.Context.Fields.map((f) => f.toLowerCase()));
            const filtered: Record<string, unknown> = {};
            for (const [key, val] of Object.entries(recordData)) {
                if (allowed.has(key.toLowerCase()) || key === 'ID' || key === 'RecordID' || key === 'EntityID') {
                    filtered[key] = val;
                }
            }
            recordData = filtered;
        }

        let promptData: Record<string, unknown>;
        const mappingToUse = this.inputMapping ?? this.spec?.Context?.InputMapping;

        if (!mappingToUse) {
            promptData = { record: this.contextFieldsListed ? recordData : this.withoutIndexRestrictedFields(recordData, record, ctx) };
        } else {
            const mapped = ResolveValueMapping(mappingToUse, { record: recordData });
            promptData = mapped && typeof mapped === 'object' ? (mapped as Record<string, unknown>) : { record: recordData };
        }

        // P1-8a: EntityDocument context rendering
        if (this.spec?.Context?.EntityDocumentID && ctx) {
            try {
                await EntityDocumentCache.Instance.Refresh(false, ctx.ContextUser);
                const doc = EntityDocumentCache.Instance.GetDocument(
                    this.spec.Context.EntityDocumentID
                );
                if (doc) {
                    const parser = this.CreateContextDocumentParser(ctx.Provider);
                    const templateText = await parser.resolveDocumentTemplateText(doc, ctx.ContextUser);
                    if (templateText && templateText.trim().length > 0) {
                        const documentRecord = this.contextDocumentRecord(recordData, record, ctx);
                        const rendered = await parser.Parse(templateText, record.EntityID, documentRecord, ctx.ContextUser);
                        promptData.context = rendered;
                        promptData.RenderedContext = rendered;
                        promptData.document = rendered;
                    }
                }
            } catch (e) {
                LogError(`InferProcessor: failed to render EntityDocument '${this.spec.Context.EntityDocumentID}': ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        // P1-8a / C7: Query context execution
        if (this.spec?.Context?.QueryID && ctx) {
            try {
                const rq = new RunQuery();
                const queryParams: Record<string, unknown> = {};
                if (this.spec.Context.QueryParams) {
                    for (const [pName, pRef] of Object.entries(this.spec.Context.QueryParams)) {
                        queryParams[pName] = ResolveMappingRef(pRef, { record: recordData, $: recordData });
                    }
                }
                const qResult = await rq.RunQuery(
                    { QueryID: this.spec.Context.QueryID, Parameters: queryParams },
                    ctx.ContextUser
                );
                if (qResult && qResult.Success) {
                    promptData.queryResult = qResult.Results;
                    if (!promptData.context) {
                        promptData.context = qResult.Results;
                    }
                } else {
                    LogError(`InferProcessor: RunQuery '${this.spec.Context.QueryID}' failed: ${qResult?.ErrorMessage ?? 'unknown error'}`);
                }
            } catch (e) {
                LogError(`InferProcessor: failed executing Query '${this.spec.Context.QueryID}': ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        // Layer 1: Inject constraint block if feature spec declares outputs
        if (this.spec?.Outputs && this.spec.Outputs.length > 0) {
            const constraintBlock = RenderConstraintBlock(this.spec.Outputs, ctx ? await this.ResolveConstraints(ctx) : undefined);
            if (constraintBlock && constraintBlock.trim().length > 0) {
                promptData.constraints = constraintBlock;
                promptData.ConstraintBlock = constraintBlock;
            }
        }

        return promptData;
    }

    /**
     * The prompt's user turn when the spec sets `Context.RecordAsUserMessage`: the record's `Context.Fields` values as
     * one JSON object (JSON-encoding fences each value), else null (the runner's default turn).
     */
    protected async BuildUserMessage(record: RecordRef): Promise<string | null> {
        const fields = this.spec?.Context?.Fields || [];
        if (this.spec?.Context?.RecordAsUserMessage !== true || fields.length === 0) {
            return null;
        }
        const data = this.recordToPlain(record);
        const byLowerName = new Map(Object.keys(data).map((k) => [k.toLowerCase(), k]));
        const values: Record<string, unknown> = {};
        for (const field of fields) {
            const key = byLowerName.get(field.toLowerCase());
            values[field] = key === undefined || data[key] === undefined ? null : data[key];
        }
        return JSON.stringify(values);
    }

    /**
     * The default mapping's record data without the fields field-level security restricts for any
     * role ({@link GetIndexRestrictedFieldNames}). A record process runs as a system identity and
     * writes what the model answers into fields other users read, so the model must not see by
     * default what any of those users may not. A field named in `Context.Fields` or an input
     * mapping is an explicit choice and is not filtered.
     */
    private withoutIndexRestrictedFields(recordData: Record<string, unknown>, record: RecordRef, ctx?: RecordProcessorContext): Record<string, unknown> {
        const restricted = GetIndexRestrictedFieldNames(this.recordEntityInfo(record, ctx));
        if (restricted.size === 0) {
            return recordData;
        }
        return Object.fromEntries(Object.entries(recordData).filter(([key]) => !restricted.has(key.trim().toLowerCase())));
    }

    /** Whether the spec's `Context.Fields` names the record fields the prompt sees. */
    private get contextFieldsListed(): boolean {
        return (this.spec?.Context?.Fields?.length ?? 0) > 0;
    }

    /**
     * The record values the `Context.EntityDocumentID` document renders from. The default mapping's
     * rule applies ({@link withoutIndexRestrictedFields}, unless `Context.Fields` names the fields),
     * and the fields the run user may not read are dropped as well, so the rendered context never
     * holds a value the prompt's `record` leaves out.
     */
    private contextDocumentRecord(recordData: Record<string, unknown>, record: RecordRef, ctx: RecordProcessorContext): Record<string, unknown> {
        const values = this.contextFieldsListed ? recordData : this.withoutIndexRestrictedFields(recordData, record, ctx);
        const entity = this.recordEntityInfo(record, ctx);
        if (!entity?.EffectiveReadFieldSecurityApplies || !ctx.ContextUser) {
            return values;
        }
        return OmitDeniedFieldKeys(values, entity.GetEffectiveDeniedReadFields(ctx.ContextUser));
    }

    /** The record's entity: from a loaded BaseEntity, else from the run's (or the global) metadata provider. */
    private recordEntityInfo(record: RecordRef, ctx?: RecordProcessorContext): EntityInfo | null {
        const loaded = record.Record as { EntityInfo?: EntityInfo } | undefined;
        if (loaded?.EntityInfo) {
            return loaded.EntityInfo;
        }
        const provider = ctx?.Provider ?? Metadata.Provider;
        return record.EntityID ? provider?.EntityByID(record.EntityID) ?? null : null;
    }

    /** Extracts a plain field map from the record (BaseEntity → GetAll(), plain object → as-is). */
    protected recordToPlain(record: RecordRef): Record<string, unknown> {
        const r = record.Record as { GetAll?: () => Record<string, unknown> } | Record<string, unknown> | undefined;
        if (r && typeof (r as { GetAll?: unknown }).GetAll === 'function') {
            return (r as { GetAll: () => Record<string, unknown> }).GetAll();
        }
        if (r && typeof r === 'object') {
            return r as Record<string, unknown>;
        }
        return { RecordID: record.RecordID, EntityID: record.EntityID };
    }

    /**
     * Ensures that every record in the batch has its full field data loaded on `record.Record`.
     * If records only have primary keys (as yielded by source pagination), batch-fetches the
     * full records via RunView in a single query per entity.
     */
    protected async ensureRecordsLoaded(records: RecordRef[], context: RecordProcessorContext): Promise<void> {
        const requiredFields: string[] = [];
        if (this.spec?.Context?.Fields) {
            requiredFields.push(...this.spec.Context.Fields);
        }
        if (this.spec?.Caching?.KeyFields) {
            requiredFields.push(...this.spec.Caching.KeyFields);
        }

        const needsLoading = records.filter((r) => {
            if (!r.Record || typeof r.Record !== 'object') return true;
            if (typeof (r.Record as { GetAll?: unknown }).GetAll === 'function') return false;
            const rec = r.Record as Record<string, unknown>;
            // If explicit fields are required, check if any is missing
            if (requiredFields.length > 0) {
                const recKeysLower = new Set(Object.keys(rec).map((k) => k.toLowerCase()));
                const missing = requiredFields.some((f) => !recKeysLower.has(f.toLowerCase()));
                if (missing) return true;
                return false;
            }
            // If no explicit fields, check if record only contains primary/identity keys
            const nonPkKeys = Object.keys(rec).filter((k) => {
                const lower = k.toLowerCase();
                return lower !== 'id' && lower !== 'recordid' && lower !== 'entityid';
            });
            return nonPkKeys.length === 0;
        });

        if (needsLoading.length === 0) return;

        const provider = context.Provider;

        const byEntity = new Map<string, RecordRef[]>();
        for (const r of needsLoading) {
            const list = byEntity.get(r.EntityID) ?? [];
            list.push(r);
            byEntity.set(r.EntityID, list);
        }

        for (const [entityID, entityRecords] of byEntity) {
            const entity = provider.EntityByID(entityID);
            if (!entity) continue;

            const pk = entity.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: batch lookup by PK for entity records
            const chunkSize = 500;
            for (let i = 0; i < entityRecords.length; i += chunkSize) {
                const chunk = entityRecords.slice(i, i + chunkSize);
                const ids = chunk.map((r) => `'${EscapeSQLString(r.RecordID)}'`).join(',');
                const rv = new RunView();
                const result = await rv.RunView({
                    EntityName: entity.Name,
                    ExtraFilter: `[${pk}] IN (${ids})`,
                    ResultType: 'simple',
                    MaxRows: chunk.length,
                    SkipTotalRowCount: true,
                    BypassCache: true,
                }, context.ContextUser);

                if (result.Success && result.Results) {
                    // Keyed by the normalised ID: the database returns a UUID in its own case (SQL Server: upper),
                    // which a caller-supplied RecordID (a scope's lowercase IDs) need not match
                    const rowMap = new Map<string, Record<string, unknown>>();
                    for (const row of result.Results as Record<string, unknown>[]) {
                        const key = row[pk];
                        // a row without its key value cannot be matched (String(undefined) would key it as "undefined")
                        if (key !== null && key !== undefined) {
                            rowMap.set(RecordIDs.Key(String(key)), row);
                        }
                    }
                    for (const r of chunk) {
                        const row = rowMap.get(RecordIDs.Key(r.RecordID));
                        if (row) {
                            r.Record = row;
                        }
                    }
                } else {
                    const errMsg = result.ErrorMessage || 'Failed to load records from entity view';
                    LogError(`[InferProcessor] ensureRecordsLoaded failed for entity '${entity.Name}': ${errMsg}`);
                    throw new Error(`[InferProcessor] Failed to load records for entity '${entity.Name}': ${errMsg}`);
                }
            }
        }
    }
}

/**
 * Sets a value at a dot-delimited path (e.g. 'a.b' or 'items[0].name') on an object,
 * mutating the object in-place and creating intermediate objects or arrays as needed.
 */
export function SetNestedValue(obj: Record<string, unknown>, path: string, value: unknown): void {
    if (!path) return;
    const parts = path.split('.');
    let current: Record<string, unknown> = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!part || part === '__proto__' || part === 'constructor' || part === 'prototype') {
            return;
        }
        const arrayMatch = part.match(/^([^[]+)\[(\d+)\]$/);
        if (arrayMatch) {
            const name = arrayMatch[1];
            if (name === '__proto__' || name === 'constructor' || name === 'prototype') {
                return;
            }
            const index = parseInt(arrayMatch[2], 10);
            if (!Array.isArray(current[name])) {
                current[name] = [];
            }
            const arr = current[name] as unknown[];
            if (!arr[index] || typeof arr[index] !== 'object') {
                arr[index] = Object.create(null);
            }
            current = arr[index] as Record<string, unknown>;
        } else {
            if (current[part] === undefined || current[part] === null || typeof current[part] !== 'object') {
                current[part] = Object.create(null);
            }
            current = current[part] as Record<string, unknown>;
        }
    }

    const lastPart = parts[parts.length - 1];
    if (lastPart === '__proto__' || lastPart === 'constructor' || lastPart === 'prototype') {
        return;
    }
    const arrayMatch = lastPart.match(/^([^[]+)\[(\d+)\]$/);
    if (arrayMatch) {
        const name = arrayMatch[1];
        if (name === '__proto__' || name === 'constructor' || name === 'prototype') {
            return;
        }
        const index = parseInt(arrayMatch[2], 10);
        if (!Array.isArray(current[name])) {
            current[name] = [];
        }
        (current[name] as unknown[])[index] = value;
    } else {
        current[lastPart] = value;
    }
}

/** @deprecated Use {@link SetNestedValue}. */
export function setNestedValue(obj: Record<string, unknown>, path: string, value: unknown): void {
    return SetNestedValue(obj, path, value);
}

