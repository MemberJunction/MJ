import { type ActionResultSimple, type RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import { PIIInvalidScoreThresholdError, ValidatePIIScoreThreshold } from '@memberjunction/pii-protection-mj';
import { BasePIIAction } from './base-pii.action.js';

/**
 * Core Action: "Detect PII"
 *
 * Scans text for structured PII, credentials, or semantic PHI/NER spans and returns
 * sanitized finding metadata (offsets, entity types, scores, recognizer names — ZERO raw PII strings).
 */
@RegisterClass(BaseAction, 'Detect PII')
export class DetectPIIAction extends BasePIIAction {
    /** Returns only offsets, types, scores, and counts (never raw PII text). */
    public override get SupportsAudience(): boolean {
        return true;
    }

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const text = this.GetStringParam(params, 'Text');
            if (text === undefined) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_TEXT',
                    Message: "Parameter 'Text' is required.",
                };
            }

            const { Profile, Error: profileError } = this.ParseProfileParam(params);
            if (profileError) {
                return profileError;
            }

            const { EntityTypes, Error: entityTypesError } = this.ParseEntityTypesParam(params);
            if (entityTypesError) {
                return entityTypesError;
            }

            const { EnableStage2, Error: stage2Error } = this.ParseStage2ModeParam(params, Profile, EntityTypes);
            if (stage2Error) {
                return stage2Error;
            }

            const result = await this.GetEngine().Detect(text, {
                Profile: Profile,
                EntityTypes: EntityTypes,
                ScoreThreshold: this.parseScoreThreshold(params),
                EnableStage2: EnableStage2,
                AllowList: this.GetStringArrayParam(params, 'AllowList'),
                ContextWords: this.GetStringArrayParam(params, 'ContextWords'),
                IncludeRawValue: false,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
            });

            const safeFindings = result.Spans.map((span) => ({
                Start: span.Start,
                End: span.End,
                EntityType: span.EntityType,
                Score: span.Score,
                RecognizerName: span.Trace?.RecognizerName ?? 'Unknown',
            }));

            this.AddOutputParam(params, 'HasPII', result.HasPII);
            this.AddOutputParam(params, 'Findings', safeFindings);
            this.AddOutputParam(params, 'EntityCounts', result.EntityCounts);
            this.AddOutputParam(params, 'HighestRiskScore', result.HighestRiskScore);
            this.AddOutputParam(params, 'Stage2Used', result.Stage2Used);
            this.AddOutputParam(params, 'Stage2Degraded', result.Stage2Degraded);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: JSON.stringify({
                    HasPII: result.HasPII,
                    FindingsCount: safeFindings.length,
                    EntityCounts: result.EntityCounts,
                    HighestRiskScore: result.HighestRiskScore,
                    Stage2Used: result.Stage2Used,
                    Stage2Degraded: result.Stage2Degraded,
                }),
            };
        } catch (error) {
            if (error instanceof PIIInvalidScoreThresholdError) {
                return { Success: false, ResultCode: 'INVALID_SCORE_THRESHOLD', Message: error.message };
            }
            return this.HandlePIIActionError(error);
        }
    }

    /** GetNumberParam discards malformed input, which would silently select the profile default. */
    private parseScoreThreshold(params: RunActionParams): number | undefined {
        const raw = this.GetRawParam(params, 'ScoreThreshold');
        if (raw === undefined || raw === null || raw === '') {
            return undefined;
        }
        if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) {
            throw new PIIInvalidScoreThresholdError();
        }
        const threshold = Number(raw);
        ValidatePIIScoreThreshold(threshold);
        return threshold;
    }
}
