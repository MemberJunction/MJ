import { type ActionResultSimple, type RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import type { PIIUnknownTokenBehavior } from '@memberjunction/pii-protection';
import { PIIVaultAccessDeniedError, PIIVaultExpiredError } from '@memberjunction/pii-protection-mj';
import { BasePIIAction } from './base-pii.action.js';

/**
 * Core Action: "Rehydrate Redacted Text"
 *
 * Security-gated restoration of `[[PII:TYPE_N]]` placeholders from an authorized `PIIVault`.
 *
 * CRITICAL SECURITY GATES:
 * - `SupportsAudience` intentionally remains `false` (inherited from `BaseAction`), so
 *   `ActionEngineServer` refuses execution in multi-user rooms with `AUDIENCE_UNSUPPORTED`.
 * - Refuses when `params.ContextUser` is missing (`UNAUTHORIZED_USER`).
 * - Enforces owner match (`UUIDsEqual(vault.OwnerUserID, ContextUser.ID)`) or authorized admin role.
 * - Never includes restored PII text in `ActionResultSimple.Message` or console logs.
 */
@RegisterClass(BaseAction, 'Rehydrate Redacted Text')
export class RehydrateRedactedTextAction extends BasePIIAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const text = this.GetStringParam(params, 'Text');
        const vaultID = this.GetTrimmedStringParam(params, 'VaultID');
        if (text === undefined || !vaultID) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMS',
                Message: "Parameters 'Text' and 'VaultID' are required.",
            };
        }

        if (!params.ContextUser || !params.ContextUser.ID) {
            return {
                Success: false,
                ResultCode: 'UNAUTHORIZED_USER',
                Message: 'An authenticated ContextUser is required to rehydrate redacted text.',
            };
        }

        const { EntityTypes: allowedEntityTypes, Error: allowedError } = this.ParseEntityTypesParam(
            params,
            'AllowedEntityTypes',
            { PreserveEmptyArray: true }
        );
        if (allowedError) {
            return allowedError;
        }

        const unknownRaw = this.GetTrimmedStringParam(params, 'UnknownTokenBehavior');
        const unknownBehavior: PIIUnknownTokenBehavior = unknownRaw === 'Redact' ? 'Redact' : 'KeepLiteral';

        try {
            const restored = await this.GetEngine().RehydrateWithVaultID(text, vaultID, params.ContextUser, {
                AllowedEntityTypes: allowedEntityTypes,
                UnknownTokenBehavior: unknownBehavior,
                Provider: params.Provider,
            });

            if (!restored) {
                return {
                    Success: false,
                    ResultCode: 'VAULT_NOT_FOUND',
                    Message: `PII vault '${vaultID}' was not found.`,
                };
            }

            this.AddOutputParam(params, 'RehydratedText', restored.Text);
            this.AddOutputParam(params, 'TokensRestoredCount', restored.TokensRestoredCount);
            this.AddOutputParam(params, 'UnresolvedTokens', restored.UnresolvedTokens);

            // SECURITY: Never emit restored plaintext in ActionResultSimple.Message (which is logged to ActionExecutionLog)
            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: JSON.stringify({
                    VaultID: restored.VaultID,
                    TokensRestoredCount: restored.TokensRestoredCount,
                    UnresolvedCount: restored.UnresolvedTokens.length,
                }),
            };
        } catch (error) {
            if (error instanceof PIIVaultAccessDeniedError) {
                return {
                    Success: false,
                    ResultCode: 'UNAUTHORIZED_USER',
                    Message: error.message,
                };
            }
            if (error instanceof PIIVaultExpiredError) {
                return {
                    Success: false,
                    ResultCode: 'VAULT_EXPIRED',
                    Message: error.message,
                };
            }
            return this.HandlePIIActionError(error);
        }
    }
}
