import { type ActionResultSimple, type RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import { BasePIIAction } from './base-pii.action.js';

const MS_PER_MINUTE = 60_000; // Converts caller VaultTTLMinutes into milliseconds for PIIVault

/**
 * Core Action: "Scrub Structured Data"
 *
 * Recursively scrubs arbitrary JSON objects or arrays in a single batched detection pass,
 * supporting both operator `Mode` and platform `RedactionModeID` plus `AllowPaths`/`ForceRedactPaths`.
 */
@RegisterClass(BaseAction, 'Scrub Structured Data')
export class ScrubStructuredDataAction extends BasePIIAction {
    /** Emits scrubbed structured data and opaque VaultID only (never raw PII). */
    public override get SupportsAudience(): boolean {
        return true;
    }

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const data = this.GetObjectParam<unknown>(params, 'Data');
            if (data === undefined || data === null) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_DATA',
                    Message: "Parameter 'Data' is required and must be a valid JSON object or array.",
                };
            }

            const { Profile, Error: profileError } = this.ParseProfileParam(params);
            if (profileError) {
                return profileError;
            }

            const ttlMinutes = this.GetNumberParam(params, 'VaultTTLMinutes');
            const result = await this.GetEngine().ScrubStructured(data, {
                Mode: this.GetTrimmedStringParam(params, 'Mode'),
                RedactionModeID: this.GetTrimmedStringParam(params, 'RedactionModeID'),
                Profile: Profile,
                EntityTypes: this.ParseEntityTypesParam(params),
                AllowPaths: this.GetStringArrayParam(params, 'AllowPaths'),
                ForceRedactPaths: this.GetStringArrayParam(params, 'ForceRedactPaths'),
                SkipUUIDValues: this.GetBooleanParam(params, 'SkipUUIDValues', true),
                VaultID: this.GetTrimmedStringParam(params, 'VaultID'),
                PersistVault: this.GetBooleanParam(params, 'PersistVault', false),
                VaultTTLMs: ttlMinutes !== undefined ? Math.max(0, ttlMinutes) * MS_PER_MINUTE : undefined,
                EnableStage2: this.ParseStage2ModeParam(params),
                AllowList: this.GetStringArrayParam(params, 'AllowList'),
                ContextUser: params.ContextUser,
            });

            this.AddOutputParam(params, 'ScrubbedData', result.ScrubbedData);
            this.AddOutputParam(params, 'VaultID', result.Vault?.VaultID ?? null);
            this.AddOutputParam(params, 'RedactionCount', result.RedactionCount);
            this.AddOutputParam(params, 'TouchedPaths', result.TouchedPaths);
            this.AddOutputParam(params, 'EntityCounts', result.EntityCounts);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: JSON.stringify({
                    RedactionCount: result.RedactionCount,
                    TouchedPaths: result.TouchedPaths,
                    VaultID: result.Vault?.VaultID ?? null,
                    EntityCounts: result.EntityCounts,
                }),
            };
        } catch (error) {
            return this.HandlePIIActionError(error);
        }
    }
}
