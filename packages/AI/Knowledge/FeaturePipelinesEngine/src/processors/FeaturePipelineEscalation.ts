/**
 * @fileoverview Escalation for Decision Feature Pipelines (§3.6 rule 8, in bulk). A record the decision
 * model answers below the spec's `Escalation.BelowConfidence` floor is re-run through an LLM Feature
 * Pipeline, and that pipeline's answer replaces the decision's.
 *
 * {@link FeaturePipelineEscalator} loads and checks the escalation target once per run, and runs the
 * records that escalate through the target's normal batch path, in the target's own context. Each
 * pipeline caches only its own answers: the target's Dedup Cache holds the LLM answers, and the Decision
 * pipeline's holds only the answers its decision model gave with confidence. `InferProcessor` decides
 * which records escalate, and records their final answers in `MJ: Feature Values`.
 *
 * @module @memberjunction/record-set-processor
 */

import type { IMetadataProvider } from '@memberjunction/core';
import type { MJRecordProcessEntity } from '@memberjunction/core-entities';
import type { RecordProcessorContext, RecordRef, RecordResult } from '@memberjunction/record-set-processor-base';
import {
    type DataFeatureOutput,
    type DataFeatureSpec,
    type FeaturePipelinePinData,
    FindEscalationTargetRowProblem,
    FindEscalationTargetSpecProblem,
    ModelAnswer,
} from '@memberjunction/feature-pipelines';
import { EscalationTargetUnresolvableError, FeaturePipelineUnresolvableError } from './FeaturePipelineErrors';

/** What, besides the record and feature, keys a computed Feature Value: the pin it was computed under and its input hash. */
export interface FeatureValueKeyParts {
    Pin: FeaturePipelinePinData;
    InputHash: string | null;
}

/** A Decision pipeline's escalation settings (`DataFeatureSpec.Escalation`). */
export type FeaturePipelineEscalationSettings = NonNullable<DataFeatureSpec['Escalation']>;

/**
 * The processor an escalated record runs through. It is the escalation target's `InferProcessor`, built
 * from its `MJ: Record Processes` row exactly as `RecordProcessExecutor` builds any Infer pipeline.
 */
export interface EscalationTargetProcessor {
    /** The target pipeline's spec. */
    readonly Spec: DataFeatureSpec | undefined;
    /** The `MJ: AI Prompts` ID the target runs. */
    readonly PromptID: string;
    /** The hash that versions the target's output constraints. */
    readonly ConstraintHash: string;
    /** Whether the target writes `MJ: Feature Values` history. Off for an escalation target: the Decision pipeline records the final answer. */
    WritesHistory: boolean;
    /** The target's run-level checks, as when it runs on its own. */
    Preflight(context: RecordProcessorContext): Promise<void>;
    /** The target's pin as it stands (a Decision pipeline's version covers it); throws when it cannot be resolved. */
    ResolveRunPin(context: RecordProcessorContext): Promise<FeaturePipelinePinData>;
    /** The target's normal batch path: validation and violation policy apply exactly as when it runs on its own. */
    ProcessBatch(records: RecordRef[], context: RecordProcessorContext): Promise<Map<string, RecordResult>>;
    /** The pin and input hash the target computed a record's answer under in its last batch; undefined when it did not succeed. */
    FeatureValueKeyOf(recordID: string): FeatureValueKeyParts | undefined;
    /** Optional pre-rehydration scrubbed payload the target computed for a record in its last batch, for safe per-record fan-out (F-2). */
    ScrubbedPayloadOf?(recordID: string): unknown | undefined;
    /**
     * Optional hook materializing a pre-rehydration scrubbed payload for a sibling record in an escalated
     * key group using the target processor's own PII scrubber, spec, and canonical field order (F-3).
     */
    MaterializeScrubbedPayload?(
        record: RecordRef,
        scrubbedPayload: unknown,
        context: RecordProcessorContext
    ): Promise<{ Payload: unknown; Rehydrated: boolean }>;
}

/** Builds an Infer Feature Pipeline's processor from its `MJ: Record Processes` row. */
export type EscalationTargetBuilder = (pipeline: MJRecordProcessEntity, provider: IMetadataProvider) => EscalationTargetProcessor;

/** One output the decision model answered below the floor, or without a confidence. */
export interface BelowFloorOutput {
    /** The output's name. */
    OutputName: string;
    /** The decision model's confidence; absent when it returned none. */
    Confidence?: number;
}

/** A record to escalate, and the outputs that sent it. */
export interface EscalationRequest {
    /** The record. */
    Record: RecordRef;
    /** The outputs below the floor. Never empty. */
    BelowFloor: BelowFloorOutput[];
}

/** An escalated record's answer from the target pipeline, already validated by it. */
export interface EscalatedAnswer {
    /** The target's validated payload, shaped by the target's output Refs. */
    Payload: unknown;
    /** Optional pre-rehydration scrubbed payload returned by the target when PII redaction is active, used for per-record key-group fan-out (F-2). */
    ScrubbedPayload?: unknown;
    /**
     * Optional sibling materializer bound to the target processor and target context so escalated
     * key-group siblings rehydrate through the target's own scrubber, spec, and field order (F-3).
     */
    MaterializeSibling?: (record: RecordRef, scrubbedPayload: unknown) => Promise<{ Payload: unknown; Rehydrated: boolean }>;
    /** The target pipeline's outputs, so the payload can be read by output name. */
    TargetOutputs: DataFeatureOutput[];
    /** The `MJ: AI Prompts` ID of the target's prompt. */
    PromptID: string;
    /** The target's `MJ: AI Prompt Runs` row (from its cache, when its answer was cached). */
    AIPromptRunID?: string;
    /** The target's prompt version hash for the answer. */
    PromptVersionHash?: string;
    /** The target's constraint hash. */
    ConstraintHash: string;
    /** The target's own Dedup Cache entry for the answer, when the target caches. */
    FeatureValueCacheID?: string;
    /** The target's pin the answer was computed under (it keys the answer's Feature Values). */
    Pin: FeaturePipelinePinData;
    InputHash: string | null;
    /** For the history row's reasoning: that the record escalated, to which pipeline, and from what confidence. */
    Note: string;
    /** The escalation header line without target model reasoning, used when rebuilding per-record rehydrated notes (F-1, F-2). */
    EscalationPrefix?: string;
    /** Why the record escalated (`Decision confidence below 0.7 (IsVIP 0.4)`), for a failure message. */
    EscalationReason: string;
    /** The target pipeline's name, for a failure message. */
    PipelineName: string;
    /** The reasoning of the history row that links the superseded decision's prompt run to the process run. */
    SupersededNote: string;
}

/** Why an escalation failed. The message carries both reasons: why the record escalated, and why that failed. */
export interface EscalationFailure {
    /** Both reasons. */
    ErrorMessage: string;
    /** The target's failed `MJ: AI Prompt Runs` row, when there is one. */
    AIPromptRunID?: string;
}

/** The outcome of escalating one record. Narrow it with `'ErrorMessage' in outcome`. */
export type EscalationOutcome = EscalatedAnswer | EscalationFailure;

/** The loaded, checked escalation target. */
interface ResolvedEscalationTarget {
    Processor: EscalationTargetProcessor;
    ID: string;
    Name: string;
    Label: string;
}

/**
 * Escalates a Decision pipeline's borderline records to an LLM Feature Pipeline. One instance serves one
 * processor instance, which is one run, so the target is loaded and checked once per run.
 */
export class FeaturePipelineEscalator {
    /** The target's row loaded and checked and its processor built, started on first use; shared by the pin and the escalations. */
    private targetBuild?: Promise<ResolvedEscalationTarget>;

    /** The target resolution (built, then its run-level checks), started on first use and shared by every record that escalates. */
    private targetResolution?: Promise<ResolvedEscalationTarget>;

    /**
     * @param settings - The Decision pipeline's `Escalation` settings.
     * @param decisionOutputs - The Decision pipeline's outputs: each one's confidence is checked, and the target must produce each one.
     * @param buildTarget - Builds the target's processor from its row, as `RecordProcessExecutor` does.
     */
    constructor(
        private readonly settings: FeaturePipelineEscalationSettings,
        private readonly decisionOutputs: DataFeatureOutput[],
        private readonly buildTarget: EscalationTargetBuilder,
    ) {}

    /** The `MJ: Record Processes` ID of the LLM pipeline records escalate to. */
    public get PipelineID(): string {
        return this.settings.PipelineID;
    }

    /** The confidence floor. */
    public get BelowConfidence(): number {
        return this.settings.BelowConfidence;
    }

    /**
     * The outputs whose confidence is below the floor, or missing. Any one of them escalates the whole
     * record; an empty list means the decision stands.
     */
    public BelowFloor(confidence: Record<string, number> | undefined): BelowFloorOutput[] {
        const below: BelowFloorOutput[] = [];
        for (const output of this.decisionOutputs) {
            const value = confidence?.[output.Name];
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                below.push({ OutputName: output.Name });
            } else if (value < this.settings.BelowConfidence) {
                below.push({ OutputName: output.Name, Confidence: value });
            }
        }
        return below;
    }

    /**
     * The escalation target's pin as it stands; the Decision pipeline's version covers it.
     * @throws EscalationTargetUnresolvableError when the target cannot be used as configured
     * @throws Error when the target's row or what its pin needs cannot be loaded
     */
    public async ResolveTargetPin(context: RecordProcessorContext, entityID: string): Promise<FeaturePipelinePinData> {
        const target = await this.buildTargetOnce(context, entityID);
        try {
            return await target.Processor.ResolveRunPin(this.targetContext(context, target.ID));
        } catch (e) {
            if (e instanceof FeaturePipelineUnresolvableError) {
                throw new EscalationTargetUnresolvableError(`${target.Label} cannot run: ${e.message}`, { cause: e });
            }
            throw e;
        }
    }

    /**
     * Runs the records through the target together, through its normal batch path. Every request gets an
     * outcome. When the target cannot be loaded or used, every request fails, naming the pipeline and why.
     */
    public async Escalate(requests: EscalationRequest[], context: RecordProcessorContext): Promise<Map<string, EscalationOutcome>> {
        const outcomes = new Map<string, EscalationOutcome>();
        if (requests.length === 0) {
            return outcomes;
        }
        const resolution = await this.resolveTargetOrError(context, context.EntityID ?? requests[0].Record.EntityID);
        if ('ErrorMessage' in resolution) {
            for (const request of requests) {
                outcomes.set(request.Record.RecordID, { ErrorMessage: `${this.escalationReason(request.BelowFloor)}; ${resolution.ErrorMessage}` });
            }
            return outcomes;
        }
        const results = await this.runTarget(resolution, requests, context);
        for (const request of requests) {
            outcomes.set(request.Record.RecordID, this.toOutcome(request, results.get(request.Record.RecordID), resolution, context));
        }
        return outcomes;
    }

    /** Why a record escalated, for its failure message. */
    private escalationReason(belowFloor: BelowFloorOutput[]): string {
        return `Decision confidence below ${this.settings.BelowConfidence} (${DescribeBelowFloor(belowFloor)})`;
    }

    /** Loads and checks the target once per instance; every later call shares the result, success or failure. */
    private async resolveTarget(context: RecordProcessorContext, entityID: string): Promise<ResolvedEscalationTarget> {
        this.targetResolution ??= this.loadTarget(context, entityID);
        return this.targetResolution;
    }

    /** Runs {@link resolveTarget}, turning a failure into the message each escalating record fails with. */
    private async resolveTargetOrError(
        context: RecordProcessorContext,
        entityID: string
    ): Promise<ResolvedEscalationTarget | { ErrorMessage: string }> {
        try {
            return await this.resolveTarget(context, entityID);
        } catch (e) {
            return { ErrorMessage: e instanceof Error ? e.message : String(e) };
        }
    }

    /** Builds the target once per instance ({@link loadAndBuildTarget}); every later call shares the result, success or failure. */
    private async buildTargetOnce(context: RecordProcessorContext, entityID: string): Promise<ResolvedEscalationTarget> {
        this.targetBuild ??= this.loadAndBuildTarget(context, entityID);
        return this.targetBuild;
    }

    private async loadTarget(context: RecordProcessorContext, entityID: string): Promise<ResolvedEscalationTarget> {
        const target = await this.buildTargetOnce(context, entityID);
        await this.preflightTarget(target.Processor, this.targetContext(context, target.ID), target.Label);
        return target;
    }

    /** Loads the target row, checks it, builds its processor and checks its spec. */
    private async loadAndBuildTarget(context: RecordProcessorContext, entityID: string): Promise<ResolvedEscalationTarget> {
        const row = await this.loadTargetRow(context);
        const label = `Escalation pipeline '${row.Name}' (${row.ID})`;
        const rowProblem = FindEscalationTargetRowProblem(row, entityID);
        if (rowProblem) {
            throw new EscalationTargetUnresolvableError(`${label} ${rowProblem}.`);
        }
        const processor = this.buildTargetProcessor(row, context, label);
        const specProblem = FindEscalationTargetSpecProblem(processor.Spec, this.decisionOutputs);
        if (specProblem) {
            throw new EscalationTargetUnresolvableError(`${label} ${specProblem}.`);
        }
        // The Decision pipeline records each escalated record's final answer, so the target records none
        processor.WritesHistory = false;
        return { Processor: processor, ID: row.ID, Name: row.Name, Label: label };
    }

    /** Runs the target's run-level checks once, before any record escalates; a refusal fails every escalating record. */
    private async preflightTarget(processor: EscalationTargetProcessor, targetContext: RecordProcessorContext, label: string): Promise<void> {
        try {
            await processor.Preflight(targetContext);
        } catch (e) {
            throw new Error(`${label} cannot run: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        }
    }

    /** The run's context with `RecordProcessID` set to the target pipeline, so the target's cache uses its own entries. */
    private targetContext(context: RecordProcessorContext, targetID: string): RecordProcessorContext {
        return { ...context, RecordProcessID: targetID };
    }

    /** Loads the target's `MJ: Record Processes` row through the run's provider. */
    private async loadTargetRow(context: RecordProcessorContext): Promise<MJRecordProcessEntity> {
        const pipelineID = this.settings.PipelineID;
        const row = await context.Provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', context.ContextUser);
        const loaded = await row.Load(pipelineID);
        if (!loaded) {
            throw new EscalationTargetUnresolvableError(`Escalation pipeline '${pipelineID}' was not found in MJ: Record Processes.`);
        }
        return row;
    }

    /** Builds the target's processor, naming the pipeline when it cannot be built. */
    private buildTargetProcessor(row: MJRecordProcessEntity, context: RecordProcessorContext, label: string): EscalationTargetProcessor {
        try {
            return this.buildTarget(row, context.Provider);
        } catch (e) {
            throw new EscalationTargetUnresolvableError(`${label} could not be built: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        }
    }

    /**
     * Runs the requests' records through the target's batch path, in the target's own context: the run's
     * context with `recordProcessID` set to the target pipeline, so the target's Dedup Cache lookups and
     * writes use its own entries. A thrown error fails each of the records.
     */
    private async runTarget(
        target: ResolvedEscalationTarget,
        requests: EscalationRequest[],
        context: RecordProcessorContext
    ): Promise<Map<string, RecordResult>> {
        try {
            return await target.Processor.ProcessBatch(requests.map((r) => r.Record), this.targetContext(context, target.ID));
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return new Map(requests.map((r): [string, RecordResult] => [r.Record.RecordID, { Status: 'Failed', ErrorMessage: message }]));
        }
    }

    /** Turns the target's result for one record into its outcome. */
    private toOutcome(
        request: EscalationRequest,
        result: RecordResult | undefined,
        target: ResolvedEscalationTarget,
        context: RecordProcessorContext
    ): EscalationOutcome {
        if (!result || result.Status !== 'Succeeded') {
            return {
                ErrorMessage: DescribeEscalationFailure(
                    this.escalationReason(request.BelowFloor),
                    target.Name,
                    result?.ErrorMessage ?? 'it returned no result'
                ),
                AIPromptRunID: result?.AIPromptRunID,
            };
        }
        const key = target.Processor.FeatureValueKeyOf(request.Record.RecordID);
        if (!key) {
            // a success without a key means the target is not keying its answers, so this answer cannot be keyed either
            return {
                ErrorMessage: DescribeEscalationFailure(
                    this.escalationReason(request.BelowFloor),
                    target.Name,
                    'it returned no Feature Value key (pin and input hash) for the record'
                ),
                AIPromptRunID: result.AIPromptRunID,
            };
        }
        const scrubbedPayload = target.Processor.ScrubbedPayloadOf?.(request.Record.RecordID);
        const targetCtx = this.targetContext(context, target.ID);
        const materializeSibling = target.Processor.MaterializeScrubbedPayload
            ? (siblingRecord: RecordRef, siblingScrubbedPayload: unknown) =>
                  target.Processor.MaterializeScrubbedPayload!(siblingRecord, siblingScrubbedPayload, targetCtx)
            : undefined;
        return {
            Pin: key.Pin,
            InputHash: key.InputHash,
            Payload: result.ResultPayload,
            ...(scrubbedPayload !== undefined ? { ScrubbedPayload: scrubbedPayload } : {}),
            ...(materializeSibling ? { MaterializeSibling: materializeSibling } : {}),
            TargetOutputs: target.Processor.Spec?.Outputs ?? [],
            PromptID: target.Processor.PromptID,
            AIPromptRunID: result.AIPromptRunID,
            PromptVersionHash: result.PromptVersionHash,
            ConstraintHash: target.Processor.ConstraintHash,
            FeatureValueCacheID: result.FeatureValueCacheID,
            Note: BuildEscalationNote(target.Name, this.settings.BelowConfidence, request.BelowFloor, result.ResultPayload),
            EscalationPrefix: BuildEscalationNote(target.Name, this.settings.BelowConfidence, request.BelowFloor, null),
            EscalationReason: this.escalationReason(request.BelowFloor),
            PipelineName: target.Name,
            SupersededNote: BuildSupersededDecisionNote(target.Name, this.settings.BelowConfidence, request.BelowFloor),
        };
    }
}


/** The outputs below the floor, for a message: `Seniority 0.42, IsVIP none`. */
export function DescribeBelowFloor(belowFloor: BelowFloorOutput[]): string {
    return belowFloor
        .map((b) => `${b.OutputName} ${b.Confidence === undefined ? 'none' : Number(b.Confidence.toFixed(4))}`)
        .join(', ');
}

/**
 * The history note for an escalated record: that it escalated, to which pipeline, and from what
 * confidence. When the target's payload carries its own `reasoning`, it follows the note.
 */
export function BuildEscalationNote(pipelineName: string, floor: number, belowFloor: BelowFloorOutput[], targetPayload: unknown): string {
    const note = `Escalated to LLM pipeline '${pipelineName}': decision confidence below ${floor} (${DescribeBelowFloor(belowFloor)}).`;
    const reasoning = ModelAnswer.Reasoning(targetPayload);
    return reasoning ? `${note}\n\n${reasoning}` : note;
}

/**
 * Why an escalated record failed: why it escalated (`Decision confidence below 0.7 (IsVIP 0.4)`), and why
 * its escalation to the named LLM pipeline failed.
 */
export function DescribeEscalationFailure(escalationReason: string, pipelineName: string, reason: string): string {
    return `${escalationReason}; escalation to LLM pipeline '${pipelineName}' failed: ${reason}`;
}

/**
 * The reasoning of the history row that records a superseded decision. That row carries the decision
 * model's prompt run and its confidence, with no values, so the process run accounts for both model calls
 * an escalated record made; the escalated answer is the record's value.
 */
export function BuildSupersededDecisionNote(pipelineName: string, floor: number, belowFloor: BelowFloorOutput[]): string {
    return (
        `Superseded: decision confidence below ${floor} (${DescribeBelowFloor(belowFloor)}), so the record escalated to ` +
        `LLM pipeline '${pipelineName}', whose answer is the record's value. This row records the decision model's prompt run.`
    );
}

