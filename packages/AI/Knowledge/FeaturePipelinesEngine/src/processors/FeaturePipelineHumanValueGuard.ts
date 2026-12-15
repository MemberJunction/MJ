/**
 * @fileoverview The human-value guard of a Feature Pipeline's write-back: decides whether a target field's current value
 * was entered by a person, records it as a `Source='Human'` Feature Value, and retires it on an overwriting run.
 * @module @memberjunction/feature-pipelines-engine
 */
import type { IMetadataProvider } from '@memberjunction/core';
import type { RecordProcessorContext, RecordRef } from '@memberjunction/record-set-processor-base';
import type { HumanValueGuard, HumanValueQuestion } from '@memberjunction/record-set-processor';
import {
    FeatureValueCacheService, OutputTargets, type DataFeatureOutput, type DataFeatureSpec, type FeatureValueRecordRef, type FeatureValueSource, type TypedFeatureValue,
} from '@memberjunction/feature-pipelines';

/** What the guard needs to know about the run. */
export interface FeaturePipelineHumanValueGuardOptions {
    /** The pipeline (`MJ: Record Processes` ID) whose Feature Values are read and written. */
    RecordProcessID: string;
    EntityID: string;
    Record: RecordRef;
    /** The run's context: its user and process run. Reads and writes use the write-back unit's provider instead. */
    Context: RecordProcessorContext;
    Spec: DataFeatureSpec;
    /** Each feature's latest Pipeline value from before this run's write (`InferProcessor.PreviousFeatureValues`), read when asked. */
    PreviousValues: () => Readonly<Record<string, TypedFeatureValue | null>> | undefined;
}

/**
 * A target field's current value is human-owned when a Human Feature Value exists for it, when it differs from what
 * this pipeline last wrote (the value this run's own write replaced, else the table without this run's rows), or when
 * the pipeline never wrote it. A preserved value is recorded as a Human Feature Value; an overwriting run retires it.
 */
export class FeaturePipelineHumanValueGuard implements HumanValueGuard {
    constructor(protected readonly Options: FeaturePipelineHumanValueGuardOptions) {}

    /** True when a person entered the field's current value (see the class comment); false for a field no output writes. */
    public async IsHumanOwned(question: HumanValueQuestion): Promise<boolean> {
        const output = this.OutputFor(question.FieldName);
        if (!output) {
            return false;
        }
        if (await this.LatestValue(output, 'Human', question.Provider)) {
            return true;
        }
        const last = await this.LastPipelineValue(output, question.Provider);
        if (!last) {
            return true;
        }
        const lastWritten = await question.Resolve(FeatureValueCacheService.NativeValueOf(last));
        return !question.Equals(question.CurrentValue, lastWritten);
    }

    /** Records the preserved value as the record's Human Feature Value for the output that writes the field. */
    public async RecordPreserved(fieldName: string, currentValue: unknown, provider: IMetadataProvider): Promise<void> {
        const output = this.OutputFor(fieldName);
        // A dry run persists nothing
        if (!output || this.Options.Context.DryRun === true) {
            return;
        }
        await FeatureValueCacheService.Instance.RecordHumanValue({
            ...this.RefOf(output, provider), Value: currentValue, ProcessRunID: this.Options.Context.ProcessRunID || null,
        });
    }

    /** Retires the record's Human Feature Value for the output that writes the field; false when there was none or on a dry run. */
    public async RetireHumanValue(fieldName: string, provider: IMetadataProvider): Promise<boolean> {
        const output = this.OutputFor(fieldName);
        // A dry run persists nothing
        if (!output || this.Options.Context.DryRun === true) {
            return false;
        }
        return (await FeatureValueCacheService.Instance.RetireHumanValue(this.RefOf(output, provider))) > 0;
    }

    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected OutputFor(fieldName: string): DataFeatureOutput | undefined {
        return FeaturePipelineHumanValueGuard.OutputWritingField(this.Options.Spec.Outputs, fieldName);
    }

    /** The output that writes a field of the processed record (field targets, names compared case-insensitively); outputs without a write target never match. */
    public static OutputWritingField(outputs: DataFeatureOutput[], fieldName: string): DataFeatureOutput | undefined {
        const wanted = fieldName.toLowerCase();
        return outputs.find((o) => OutputTargets.HasWriteTarget(o) && o.Target.Mode === 'field' && o.Target.EntityFieldName.toLowerCase() === wanted);
    }

    /** The record and feature an output's Feature Values are kept under, read and written on `provider`. */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected RefOf(output: DataFeatureOutput, provider: IMetadataProvider): FeatureValueRecordRef {
        return {
            RecordProcessID: this.Options.RecordProcessID, EntityID: this.Options.EntityID, RecordID: this.Options.Record.RecordID,
            FeatureName: output.Name, ContextUser: this.Options.Context.ContextUser, Provider: provider,
        };
    }

    /** What the pipeline wrote for an output before the current run (see the class comment); null when it never did. */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async LastPipelineValue(output: DataFeatureOutput, provider: IMetadataProvider): Promise<TypedFeatureValue | null> {
        const previous = this.Options.PreviousValues();
        if (previous && output.Name in previous) {
            return previous[output.Name];
        }
        return this.LatestValue(output, 'Pipeline', provider);
    }

    /** The record's latest value of an output from one source; the pipeline's own value excludes the current run. */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async LatestValue(output: DataFeatureOutput, source: FeatureValueSource, provider: IMetadataProvider): Promise<TypedFeatureValue | null> {
        return FeatureValueCacheService.Instance.GetLatestValue({
            ...this.RefOf(output, provider), Source: source,
            ExcludeProcessRunID: source === 'Pipeline' ? this.Options.Context.ProcessRunID || null : null,
        });
    }
}
