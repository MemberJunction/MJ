import { BaseEntity, type ValidationResult } from '@memberjunction/core';
import { MJRubricCriterionExampleEntity } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { DraftChildError, PushFailure } from './rubrics/statusRules.js';

type RunView = (params: { EntityName: string; ExtraFilter: string }, user?: unknown) => Promise<{ Success: boolean; Results?: unknown[] }>;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Graded examples of a published or retired version cannot be added or changed.
 * Also enforces scale-type compatibility (ScaleLevelID on Levels scales, NumericValue on Numeric scales)
 * and scale membership before saving.
 */
@RegisterClass(BaseEntity, 'MJ: Rubric Criterion Examples')
export class MJRubricCriterionExampleEntityServer extends MJRubricCriterionExampleEntity {
    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const hasLevel = Boolean(this.ScaleLevelID);
        const hasNumeric = this.NumericValue !== null && this.NumericValue !== undefined;
        if (hasLevel === hasNumeric) {
            PushFailure(result, 'ScaleLevelID', 'A graded example must specify exactly one of ScaleLevelID or NumericValue.', this.ScaleLevelID);
            return result;
        }
        const provider = this.ProviderToUse as { RunView?: RunView } | null;
        const runView = provider?.RunView?.bind(provider);
        if (!runView || !this.RubricCriterionID) return result;
        if (!UUID_REGEX.test(this.RubricCriterionID)) {
            PushFailure(result, 'RubricCriterionID', 'RubricCriterionID must be a valid UUID.', this.RubricCriterionID);
            return result;
        }

        const criteria = await runView(
            { EntityName: 'MJ: Rubric Criteria', ExtraFilter: `ID='${this.RubricCriterionID}'` },
            this.ContextCurrentUser,
        );
        const criterion = criteria.Results?.[0] as { RubricVersionID?: string; ScaleID?: string | null } | undefined;
        if (!criteria.Success || !criterion?.RubricVersionID || !UUID_REGEX.test(criterion.RubricVersionID)) {
            PushFailure(result, 'RubricCriterionID', 'Could not confirm this graded example belongs to a draft version.', this.RubricCriterionID);
            return result;
        }
        const versions = await runView(
            { EntityName: 'MJ: Rubric Versions', ExtraFilter: `ID='${criterion.RubricVersionID}'` },
            this.ContextCurrentUser,
        );
        const status = (versions.Results?.[0] as { Status?: string } | undefined)?.Status;
        if (!versions.Success || !status) {
            PushFailure(result, 'RubricCriterionID', 'Could not confirm this graded example belongs to a draft version.', this.RubricCriterionID);
            return result;
        }
        const draftError = DraftChildError('example', status);
        if (draftError) {
            PushFailure(result, 'RubricCriterionID', draftError, this.RubricCriterionID);
            return result;
        }
        if (criterion.ScaleID && UUID_REGEX.test(criterion.ScaleID)) {
            await this.validateScaleMembership(runView, criterion.ScaleID, hasLevel, hasNumeric, result);
        }
        return result;
    }

    private async validateScaleMembership(
        runView: RunView,
        scaleId: string,
        hasLevel: boolean,
        hasNumeric: boolean,
        result: ValidationResult,
    ): Promise<void> {
        const scales = await runView(
            { EntityName: 'MJ: Rubric Scales', ExtraFilter: `ID='${scaleId}'` },
            this.ContextCurrentUser,
        );
        const scale = scales.Results?.[0] as { ScaleType?: string; MinValue?: number | null; MaxValue?: number | null } | undefined;
        if (!scales.Success || !scale) return;

        if (hasLevel && scale.ScaleType !== 'Levels') {
            PushFailure(result, 'ScaleLevelID', 'ScaleLevelID can only be set when the criterion uses a Levels scale.', this.ScaleLevelID);
            return;
        }
        if (hasNumeric && scale.ScaleType !== 'Numeric') {
            PushFailure(result, 'NumericValue', 'NumericValue can only be set when the criterion uses a Numeric scale.', this.NumericValue);
            return;
        }
        if (hasLevel && this.ScaleLevelID) {
            const levels = await runView(
                { EntityName: 'MJ: Rubric Scale Levels', ExtraFilter: `ScaleID='${scaleId}'` },
                this.ContextCurrentUser,
            );
            const matched = (levels.Results ?? []).some((row) =>
                UUIDsEqual(String((row as { ID?: string }).ID ?? ''), this.ScaleLevelID),
            );
            if (!levels.Success || !matched) {
                PushFailure(result, 'ScaleLevelID', 'ScaleLevelID does not belong to the criterion scale.', this.ScaleLevelID);
            }
        }
        if (hasNumeric && this.NumericValue !== null && this.NumericValue !== undefined) {
            const value = Number(this.NumericValue);
            if ((scale.MinValue != null && value < Number(scale.MinValue)) || (scale.MaxValue != null && value > Number(scale.MaxValue))) {
                PushFailure(result, 'NumericValue', 'NumericValue falls outside the criterion scale bounds.', this.NumericValue);
            }
        }
    }
}
