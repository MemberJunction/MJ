import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseEntity, RunView, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJAIVendorAgreementTermEntity } from '@memberjunction/core-entities';

/**
 * Privacy and scope fields on `MJ: AI Vendor Agreement Terms` that are immutable once a term row
 * has taken effect. When vendor terms change, operators must close the existing row by setting
 * `EffectiveTo` and insert a new successor row so historical `AIPromptRun` audit references remain
 * accurate.
 */
const IMMUTABLE_PRIVACY_FIELDS: ReadonlyArray<string> = [
    'AgreementID',
    'ModelID',
    'AppliesOnAllPlatforms',
    'MaxRetentionDays',
    'CacheStorage',
    'TrainsOnData',
    'HumanReview',
    'ClaimsContentRights',
    'EffectiveFrom',
];

/**
 * Maximum tolerated clock skew (5 minutes = 300,000 ms) when validating that `LastVerifiedAt`
 * is not set in the future (which would otherwise defeat `MaxTermAgeDays` staleness checks).
 */
const MAX_FUTURE_VERIFICATION_SKEW_MS = 300_000;

const STRICT_UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function toUtcMs(value: Date | string | null | undefined): number | null {
    if (value == null) return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isNaN(ms) ? null : ms;
}

/**
 * Returns true when two half-open UTC intervals `[aStart, aEnd)` and `[bStart, bEnd)` overlap.
 * Adjacent intervals where `aEnd === bStart` or `bEnd === aStart` do NOT overlap.
 */
export function EffectiveDateWindowsOverlap(
    aStart: Date | string,
    aEnd: Date | string | null | undefined,
    bStart: Date | string,
    bEnd: Date | string | null | undefined
): boolean {
    const aStartMs = toUtcMs(aStart);
    const bStartMs = toUtcMs(bStart);
    if (aStartMs === null || bStartMs === null) return false;
    const aEndMs = toUtcMs(aEnd);
    const bEndMs = toUtcMs(bEnd);
    const aStartsBeforeBEnds = bEndMs === null || aStartMs < bEndMs;
    const bStartsBeforeAEnds = aEndMs === null || bStartMs < aEndMs;
    return aStartsBeforeBEnds && bStartsBeforeAEnds;
}

/**
 * Extended entity subclass for `MJ: AI Vendor Agreement Terms` that enforces:
 * 1. Append-only immutability of privacy/scope columns on saved terms that are already effective or historical.
 *    (Closing `EffectiveTo`, updating `LastVerifiedAt`/`VerifiedByUserID`/`SourceURL`/`Notes`/`Configuration` remains allowed.)
 * 2. Half-open effective-date ordering (`EffectiveTo > EffectiveFrom`).
 * 3. `AppliesOnAllPlatforms = true` requires a non-null `ModelID`.
 * 4. Non-overlapping `[EffectiveFrom, EffectiveTo)` windows for the same `(AgreementID, ModelID)`.
 */
@RegisterClass(BaseEntity, 'MJ: AI Vendor Agreement Terms')
export class MJAIVendorAgreementTermEntityExtended extends MJAIVendorAgreementTermEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();

        this.validateFieldInvariants(result);
        this.validateAppendOnlyImmutability(result);
        await this.validateNonOverlappingEffectiveWindows(result);

        result.Success = result.Errors.every((e) => e.Type !== ValidationErrorType.Failure);
        return result;
    }

    private validateFieldInvariants(result: ValidationResult): void {
        if (this.AppliesOnAllPlatforms && !this.ModelID) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'AppliesOnAllPlatforms',
                    'AppliesOnAllPlatforms can only be enabled on a model-specific term row (ModelID is required).',
                    this.AppliesOnAllPlatforms,
                    ValidationErrorType.Failure
                )
            );
        }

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

        if (this.MaxRetentionDays != null && this.MaxRetentionDays < 0) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'MaxRetentionDays',
                    'MaxRetentionDays must be 0 or greater.',
                    this.MaxRetentionDays,
                    ValidationErrorType.Failure
                )
            );
        }

        const verifiedMs = toUtcMs(this.LastVerifiedAt);
        if (verifiedMs !== null && verifiedMs > Date.now() + MAX_FUTURE_VERIFICATION_SKEW_MS) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'LastVerifiedAt',
                    'LastVerifiedAt cannot be set in the future.',
                    this.LastVerifiedAt,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    private validateAppendOnlyImmutability(result: ValidationResult): void {
        if (!this.IsSaved) {
            return;
        }

        const effectiveFromField = this.GetFieldByName('EffectiveFrom');
        const effectiveToField = this.GetFieldByName('EffectiveTo');
        const originalFromMs = toUtcMs((effectiveFromField?.OldValue as Date | string | null | undefined) ?? this.EffectiveFrom);
        const originalToMs = toUtcMs((effectiveToField?.OldValue as Date | string | null | undefined) ?? null);
        const nowMs = Date.now();

        // Once a term row has taken effect (or was already closed), its privacy terms are append-only.
        const isLockedHistoricalOrActive = (originalFromMs !== null && originalFromMs <= nowMs) || originalToMs !== null;
        if (!isLockedHistoricalOrActive) {
            return;
        }

        for (const fieldName of IMMUTABLE_PRIVACY_FIELDS) {
            const field = this.GetFieldByName(fieldName);
            if (!field || !field.Dirty) {
                continue;
            }
            // Double-check semantic equality for dates and UUIDs to avoid false positives from formatting
            if (fieldName === 'EffectiveFrom') {
                const oldMs = toUtcMs(field.OldValue as Date | string | null | undefined);
                const newMs = toUtcMs(field.Value as Date | string | null | undefined);
                if (oldMs === newMs) continue;
            } else if (fieldName === 'AgreementID' || fieldName === 'ModelID') {
                if (UUIDsEqual(field.OldValue as string | null | undefined, field.Value as string | null | undefined)) {
                    continue;
                }
            } else if (field.OldValue === field.Value) {
                continue;
            }

            result.Errors.push(
                new ValidationErrorInfo(
                    fieldName,
                    `Cannot modify '${fieldName}' on an active or historical AI Vendor Agreement Term row. Close this row by setting EffectiveTo and create a new term row instead.`,
                    field.Value,
                    ValidationErrorType.Failure
                )
            );
        }

        // Prevent rewriting history via EffectiveTo: once closed, EffectiveTo cannot be cleared/reopened
        // or moved earlier; when closing an open-ended active row, EffectiveTo cannot be backdated into
        // the past (beyond minor clock skew).
        if (effectiveToField?.Dirty) {
            const newToMs = toUtcMs(effectiveToField.Value as Date | string | null | undefined);
            if (originalToMs !== null) {
                if (newToMs === null || newToMs !== originalToMs) {
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'EffectiveTo',
                            'Cannot reopen or modify EffectiveTo on an already-closed AI Vendor Agreement Term row. Insert a new effective-dated term row instead.',
                            effectiveToField.Value,
                            ValidationErrorType.Failure
                        )
                    );
                }
            } else if (newToMs !== null && newToMs < nowMs - MAX_FUTURE_VERIFICATION_SKEW_MS) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'EffectiveTo',
                        'Cannot backdate EffectiveTo into the past on an active AI Vendor Agreement Term row.',
                        effectiveToField.Value,
                        ValidationErrorType.Failure
                    )
                );
            }
        }
    }

    private async validateNonOverlappingEffectiveWindows(result: ValidationResult): Promise<void> {
        if (!this.AgreementID || !this.EffectiveFrom) {
            return;
        }
        const fromMs = toUtcMs(this.EffectiveFrom);
        const toMs = toUtcMs(this.EffectiveTo);
        if (fromMs === null || (toMs !== null && toMs <= fromMs)) {
            return;
        }

        const agreementIdStr = String(this.AgreementID).trim();
        if (!STRICT_UUID_PATTERN.test(agreementIdStr)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'AgreementID',
                    'AgreementID must be a valid UUID.',
                    this.AgreementID,
                    ValidationErrorType.Failure
                )
            );
            return;
        }

        const rv = new RunView();
        const viewResult = await rv.RunView<MJAIVendorAgreementTermEntity>(
            {
                EntityName: 'MJ: AI Vendor Agreement Terms',
                ExtraFilter: `AgreementID = '${agreementIdStr}'`,
                ResultType: 'entity_object',
            },
            this.ContextCurrentUser
        );

        // Fail closed if sibling lookup fails so overlapping windows cannot slip past validation
        if (!viewResult.Success || !viewResult.Results) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'EffectiveFrom',
                    `Unable to verify non-overlapping effective date windows for AgreementID '${agreementIdStr}': ${viewResult.ErrorMessage || 'RunView failed'}.`,
                    this.EffectiveFrom,
                    ValidationErrorType.Failure
                )
            );
            return;
        }

        for (const sibling of viewResult.Results) {
            if (this.ID && UUIDsEqual(sibling.ID, this.ID)) {
                continue;
            }

            const sameScope =
                (this.ModelID == null && sibling.ModelID == null) ||
                (this.ModelID != null && sibling.ModelID != null && UUIDsEqual(this.ModelID, sibling.ModelID));
            if (!sameScope) {
                continue;
            }

            if (EffectiveDateWindowsOverlap(this.EffectiveFrom, this.EffectiveTo, sibling.EffectiveFrom, sibling.EffectiveTo)) {
                const siblingFromIso = sibling.EffectiveFrom instanceof Date ? sibling.EffectiveFrom.toISOString() : String(sibling.EffectiveFrom);
                const siblingToIso = sibling.EffectiveTo
                    ? sibling.EffectiveTo instanceof Date
                        ? sibling.EffectiveTo.toISOString()
                        : String(sibling.EffectiveTo)
                    : 'open-ended';
                result.Errors.push(
                    new ValidationErrorInfo(
                        'EffectiveFrom',
                        `Effective date window overlaps existing term row '${sibling.ID}' ([${siblingFromIso}, ${siblingToIso})) for the same agreement and model scope.`,
                        this.EffectiveFrom,
                        ValidationErrorType.Failure
                    )
                );
                break;
            }
        }
    }
}
