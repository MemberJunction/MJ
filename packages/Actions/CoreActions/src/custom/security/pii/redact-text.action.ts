import { type ActionResultSimple, type RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import { BasePIIAction } from './base-pii.action.js';

const MS_PER_MINUTE = 60_000; // Converts caller VaultTTLMinutes into milliseconds for PIIVault

/**
 * Core Action: "Redact Text"
 *
 * Transforms PII in text using either a built-in/custom operator `Mode` or a platform-wide
 * `MJ: Redaction Modes` `RedactionModeID`. Supports reversible `pseudonymize` with encrypted vaults.
 */
@RegisterClass(BaseAction, 'Redact Text')
export class RedactTextAction extends BasePIIAction {
    /** Emits redacted text and opaque VaultID only (never raw PII). */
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

            const { EntityOperators, Error: entityOperatorsError } = this.ParseEntityOperatorsParam(params);
            if (entityOperatorsError) {
                return entityOperatorsError;
            }

            const { EnableStage2, Error: stage2Error } = this.ParseStage2ModeParam(params, Profile, EntityTypes);
            if (stage2Error) {
                return stage2Error;
            }

            const ttlMinutes = this.GetNumberParam(params, 'VaultTTLMinutes');
            const result = await this.GetEngine().Redact(text, {
                Mode: this.GetTrimmedStringParam(params, 'Mode'),
                RedactionModeID: this.GetTrimmedStringParam(params, 'RedactionModeID'),
                Profile: Profile,
                EntityTypes: EntityTypes,
                EntityOperators: EntityOperators,
                VaultID: this.GetTrimmedStringParam(params, 'VaultID'),
                PersistVault: this.GetBooleanParam(params, 'PersistVault', false),
                VaultTTLMs: ttlMinutes !== undefined ? Math.max(0, ttlMinutes) * MS_PER_MINUTE : undefined,
                EnableStage2: EnableStage2,
                AllowList: this.GetStringArrayParam(params, 'AllowList'),
                ContextUser: params.ContextUser,
                Provider: params.Provider,
            });

            this.AddOutputParam(params, 'RedactedText', result.RedactedText);
            this.AddOutputParam(params, 'VaultID', result.Vault?.VaultID ?? null);
            this.AddOutputParam(params, 'RedactionCount', result.RedactionCount);
            this.AddOutputParam(params, 'EntityCounts', result.EntityCounts);
            this.AddOutputParam(params, 'Stage2Degraded', result.Stage2Degraded);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: JSON.stringify({
                    RedactionCount: result.RedactionCount,
                    VaultID: result.Vault?.VaultID ?? null,
                    EntityCounts: result.EntityCounts,
                    Stage2Degraded: result.Stage2Degraded,
                }),
            };
        } catch (error) {
            return this.HandlePIIActionError(error);
        }
    }
}
