/**
 * @fileoverview `MJ: Feature Pipeline Versions` with the activation save check: a gated version can be Active only with
 * a stored golden-set result at or above its threshold, on every save path.
 * @module @memberjunction/feature-pipelines
 */
import { BaseEntity } from '@memberjunction/core';
import { MJFeaturePipelineVersionEntity } from '@memberjunction/core-entities';
import { IsPlainObject, RegisterClass, SafeJSONParse, ValidationErrorInfo, ValidationErrorType, type ValidationResult } from '@memberjunction/global';

/** The fields the activation check reads. */
export type VersionActivationFields = Pick<MJFeaturePipelineVersionEntity, 'Version' | 'Status' | 'Gated' | 'Threshold' | 'ResultValue' | 'GoldenSetTestRunID' | 'ResultDetails'>;

/** A required golden case the version answered wrong, and the outputs it got wrong. */
export interface RequiredCaseFailure {
    /** The golden case's ID. */
    CaseID: string;
    /** The outputs the case scored wrong. */
    Outputs: string[];
}

/** The part of a version's `ResultDetails` JSON this package reads (the golden-set driver writes it typed by this). */
export interface GoldenSetResultDetails {
    Score: {
        /** The required cases answered wrong, in case order; empty when every required case is right. */
        RequiredFailures: RequiredCaseFailure[];
    };
}

@RegisterClass(BaseEntity, 'MJ: Feature Pipeline Versions')
export class MJFeaturePipelineVersionEntityExtended extends MJFeaturePipelineVersionEntity {
    /** Whether a version has a stored golden-set result at or above its threshold (the save check and the run gate). */
    public static HasPassingResult(v: VersionActivationFields): boolean {
        return !!v.GoldenSetTestRunID && typeof v.ResultValue === 'number' && typeof v.Threshold === 'number' && v.ResultValue >= v.Threshold;
    }

    /**
     * Whether a version may be read by a model: an ungated version (no golden set) always may; a gated one only with a
     * stored golden-set result at or above its threshold. The one rule training, scoring's pin check and publishing
     * read (PR 5 D5-31); {@link HasPassingResult} alone is false for every ungated version, which has no golden-set run.
     */
    public static IsActivated(v: VersionActivationFields): boolean {
        return !v.Gated || MJFeaturePipelineVersionEntityExtended.HasPassingResult(v);
    }

    /** Why a version may not be saved as Active; empty when it may. Only gated, Active rows are constrained. */
    public static GetActivationProblems(v: VersionActivationFields): string[] {
        if (v.Status !== 'Active' || !v.Gated || MJFeaturePipelineVersionEntityExtended.HasPassingResult(v)) {
            return [];
        }
        if (!v.GoldenSetTestRunID || typeof v.ResultValue !== 'number' || typeof v.Threshold !== 'number') {
            return [`Version ${v.Version} cannot be activated without a stored golden-set result.`];
        }
        return [`Version ${v.Version} cannot be activated: ${MJFeaturePipelineVersionEntityExtended.DescribeShortfall(v, v.ResultValue.toFixed(4))}.`];
    }

    /**
     * Why a stored golden-set result does not pass: the required cases answered wrong when there are any, else the
     * result against the threshold.
     * @param resultText the result value as the message shows it
     */
    public static DescribeShortfall(v: Pick<MJFeaturePipelineVersionEntity, 'Threshold' | 'ResultDetails'>, resultText: string): string {
        const failures = MJFeaturePipelineVersionEntityExtended.RequiredFailuresOf(v);
        if (failures.length > 0) {
            return `its golden set has ${MJFeaturePipelineVersionEntityExtended.FormatRequiredFailures(failures)}`;
        }
        return `its golden-set result ${resultText} is below the threshold ${v.Threshold}`;
    }

    /** The wrong required cases as one phrase, e.g. `1 required case(s) wrong: h1 (SeniorityLevel)`. */
    public static FormatRequiredFailures(failures: RequiredCaseFailure[]): string {
        return `${failures.length} required case(s) wrong: ${failures.map((f) => `${f.CaseID} (${f.Outputs.join(', ')})`).join('; ')}`;
    }

    /** The required cases a version's stored golden-set result answered wrong; empty when the details carry none. */
    public static RequiredFailuresOf(v: Pick<MJFeaturePipelineVersionEntity, 'ResultDetails'>): RequiredCaseFailure[] {
        const score = MJFeaturePipelineVersionEntityExtended.ParseDetails(v.ResultDetails)?.Score;
        const failures = IsPlainObject(score) ? score.RequiredFailures : undefined;
        return Array.isArray(failures) ? failures.filter(MJFeaturePipelineVersionEntityExtended.IsRequiredCaseFailure) : [];
    }

    /**
     * The stored details JSON as an object; null when absent or not a JSON object. Its values are `unknown`: stored JSON
     * (any writer, any era) is narrowed where it is read, not trusted to be a {@link GoldenSetResultDetails}.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected static ParseDetails(details: string | null): Record<string, unknown> | null {
        if (!details) {
            return null;
        }
        const parsed: unknown = SafeJSONParse<Record<string, unknown>>(details);
        return IsPlainObject(parsed) ? parsed : null;
    }

    /** Whether a stored list entry is a well-formed {@link RequiredCaseFailure}. */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected static IsRequiredCaseFailure(f: unknown): f is RequiredCaseFailure {
        return IsPlainObject(f) && typeof f.CaseID === 'string' && Array.isArray(f.Outputs)
            && f.Outputs.every((o) => typeof o === 'string');
    }

    /** The generated checks, plus the activation check reported on `Status`. */
    public override Validate(): ValidationResult {
        const result = super.Validate();
        for (const problem of MJFeaturePipelineVersionEntityExtended.GetActivationProblems(this)) {
            result.Success = false;
            result.Errors.push(new ValidationErrorInfo('Status', problem, this.Status, ValidationErrorType.Failure));
        }
        return result;
    }
}
