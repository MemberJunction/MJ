import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseEntity, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJAIVendorAgreementEntity } from '@memberjunction/core-entities';

/**
 * Extended entity subclass for `MJ: AI Vendor Agreements` that prevents mutating `AgreementType`
 * or `VendorID` once an agreement has left `Draft` status (i.e., once `Active` or `Ended`).
 *
 * Locking `AgreementType` after activation guarantees that a `Standard` agreement cannot be flipped
 * in place to `Custom` to bypass `Model Developer` `AppliesOnAllPlatforms` mandates via model-specific
 * exemption rules.
 */
@RegisterClass(BaseEntity, 'MJ: AI Vendor Agreements')
export class MJAIVendorAgreementEntityExtended extends MJAIVendorAgreementEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();

        if (this.IsSaved) {
            const statusField = this.GetFieldByName('Status');
            const originalStatus = String((statusField?.OldValue ?? this.Status) ?? '').trim().toLowerCase();
            const newStatus = String(this.Status ?? '').trim().toLowerCase();
            if (originalStatus !== 'draft') {
                if (statusField?.Dirty && newStatus === 'draft') {
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'Status',
                            `Cannot revert an AI Vendor Agreement from '${String(statusField.OldValue)}' back to 'Draft'. Create a new agreement instead.`,
                            statusField.Value,
                            ValidationErrorType.Failure
                        )
                    );
                }

                const typeField = this.GetFieldByName('AgreementType');
                if (typeField?.Dirty && String(typeField.OldValue ?? '').toLowerCase() !== String(typeField.Value ?? '').toLowerCase()) {
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'AgreementType',
                            `Cannot change 'AgreementType' once an AI Vendor Agreement has left Draft status (current original status: '${String(statusField?.OldValue ?? this.Status)}'). Create a new agreement instead.`,
                            typeField.Value,
                            ValidationErrorType.Failure
                        )
                    );
                }

                const vendorField = this.GetFieldByName('VendorID');
                if (
                    vendorField?.Dirty &&
                    !UUIDsEqual(vendorField.OldValue as string | null | undefined, vendorField.Value as string | null | undefined)
                ) {
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'VendorID',
                            `Cannot change 'VendorID' once an AI Vendor Agreement has left Draft status. Create a new agreement instead.`,
                            vendorField.Value,
                            ValidationErrorType.Failure
                        )
                    );
                }
            }
        }

        if (this.EffectiveFrom && this.EffectiveTo) {
            const fromMs = this.EffectiveFrom instanceof Date ? this.EffectiveFrom.getTime() : Date.parse(String(this.EffectiveFrom));
            const toMs = this.EffectiveTo instanceof Date ? this.EffectiveTo.getTime() : Date.parse(String(this.EffectiveTo));
            if (!Number.isNaN(fromMs) && !Number.isNaN(toMs) && toMs <= fromMs) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'EffectiveTo',
                        'EffectiveTo must be strictly later than EffectiveFrom.',
                        this.EffectiveTo,
                        ValidationErrorType.Failure
                    )
                );
            }
        }

        result.Success = result.Errors.every((e) => e.Type !== ValidationErrorType.Failure);
        return result;
    }
}
