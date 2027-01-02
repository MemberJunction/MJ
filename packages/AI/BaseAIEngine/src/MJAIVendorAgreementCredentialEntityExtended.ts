import { RegisterClass, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { BaseEntity, RunView, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJAIVendorAgreementCredentialEntity, MJAIVendorAgreementEntity, MJCredentialEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from './BaseAIEngine';

function toUtcMs(value: Date | string | null | undefined): number | null {
    if (value == null) return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isNaN(ms) ? null : ms;
}

/**
 * Extended entity subclass for `MJ: AI Vendor Agreement Credentials` that validates:
 * 1. `EffectiveTo > EffectiveFrom` when both are provided.
 * 2. When the linked agreement's vendor declares a `CredentialTypeID`, the linked
 *    `MJ: Credentials` record has a compatible `CredentialTypeID`.
 */
@RegisterClass(BaseEntity, 'MJ: AI Vendor Agreement Credentials')
export class MJAIVendorAgreementCredentialEntityExtended extends MJAIVendorAgreementCredentialEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();

        const fromMs = toUtcMs(this.EffectiveFrom);
        const toMs = toUtcMs(this.EffectiveTo);
        if (fromMs !== null && toMs !== null && toMs <= fromMs) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'EffectiveTo',
                    'EffectiveTo must be strictly later than EffectiveFrom.',
                    this.EffectiveTo,
                    ValidationErrorType.Failure
                )
            );
        }

        if (this.AgreementID && this.CredentialID) {
            await AIEngineBase.Instance.EnsureLoaded();
            await this.validateCredentialVendorCompatibility(result);
        }

        result.Success = result.Errors.every((e) => e.Type !== ValidationErrorType.Failure);
        return result;
    }

    private async validateCredentialVendorCompatibility(result: ValidationResult): Promise<void> {
        const agreement = await this.resolveAgreement();
        if (!agreement) {
            return;
        }
        const vendor = AIEngineBase.Instance.VendorsByID.get(NormalizeUUID(agreement.VendorID));
        if (!vendor?.CredentialTypeID) {
            return;
        }

        const credential = await this.loadCredential();
        if (!credential) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'CredentialID',
                    `Could not load credential '${this.CredentialID}' to verify compatibility with vendor '${vendor.Name}'.`,
                    this.CredentialID,
                    ValidationErrorType.Warning
                )
            );
            return;
        }

        if (!UUIDsEqual(credential.CredentialTypeID, vendor.CredentialTypeID)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'CredentialID',
                    `Credential '${credential.Name}' has type '${credential.CredentialType || credential.CredentialTypeID}', which does not match expected type '${vendor.CredentialType || vendor.CredentialTypeID}' for vendor '${vendor.Name}'.`,
                    this.CredentialID,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    private async resolveAgreement(): Promise<MJAIVendorAgreementEntity | null> {
        const cached = AIEngineBase.Instance.VendorAgreementsByID.get(NormalizeUUID(this.AgreementID));
        if (cached) return cached;

        const escapedId = String(this.AgreementID).replace(/'/g, "''");
        const rv = new RunView();
        const res = await rv.RunView<MJAIVendorAgreementEntity>(
            {
                EntityName: 'MJ: AI Vendor Agreements',
                ExtraFilter: `ID = '${escapedId}'`,
                ResultType: 'entity_object',
            },
            this.ContextCurrentUser
        );
        return res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
    }

    private async loadCredential(): Promise<MJCredentialEntity | null> {
        const escapedId = String(this.CredentialID).replace(/'/g, "''");
        const rv = new RunView();
        const res = await rv.RunView<MJCredentialEntity>(
            {
                EntityName: 'MJ: Credentials',
                ExtraFilter: `ID = '${escapedId}'`,
                ResultType: 'entity_object',
            },
            this.ContextCurrentUser
        );
        return res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
    }
}
