import {
    AsyncLocalStorage,
} from 'node:async_hooks';
import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    RunView,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, IsEmailShaped } from '@memberjunction/global';
import { MJAIBridgeAgentIdentityEntity } from '@memberjunction/core-entities';

const agentAddressIdentitySyncStorage = new AsyncLocalStorage<boolean>();

/**
 * Runs `fn` inside the trusted server scope used by `MJAIAgentEntityServer` when synchronizing
 * `AIAgent.EmailAddress` and `AIAgent.PhoneNumber` to `MJ: AI Bridge Agent Identities`.
 */
export function RunWithAgentAddressIdentitySyncScope<T>(fn: () => Promise<T>): Promise<T> {
    return agentAddressIdentitySyncStorage.run(true, fn);
}

/** Returns true when executing inside `RunWithAgentAddressIdentitySyncScope`. */
export function IsAgentAddressIdentitySyncScopeActive(): boolean {
    return agentAddressIdentitySyncStorage.getStore() === true;
}

/** Canonicalizes an Email (lowercase + trim) or PhoneNumber (E.164 trim) identity value. */
export function NormalizeBridgeIdentityValue(
    identityType: string | null | undefined,
    value: string | null | undefined
): string {
    const trimmed = (value ?? '').trim();
    if (!trimmed) return '';
    if (identityType === 'Email') {
        return trimmed.toLowerCase();
    }
    if (identityType === 'PhoneNumber') {
        const cleaned = trimmed.replace(/[\s().-]+/g, '');
        if (cleaned.startsWith('+')) {
            return '+' + cleaned.slice(1).replace(/\D/g, '');
        }
        const digits = cleaned.replace(/\D/g, '');
        return digits.length === 10 ? `+1${digits}` : digits.length > 0 ? `+${digits}` : '';
    }
    return trimmed;
}

/**
 * Pure format validation for `MJ: AI Bridge Agent Identities.IdentityValue`.
 */
export function ValidateIdentityValueFormat(
    identityType: string | null | undefined,
    value: string | null | undefined
): ValidationErrorInfo | null {
    const trimmed = (value ?? '').trim();
    if (!trimmed) return null; // required-field validation handles empty

    if (identityType === 'Email') {
        if (/\s/.test(trimmed) || !IsEmailShaped(trimmed)) {
            return new ValidationErrorInfo(
                'IdentityValue',
                `IdentityValue '${trimmed}' must be a valid email address without whitespace when IdentityType is 'Email'.`,
                value,
                ValidationErrorType.Failure
            );
        }
        return null;
    }

    if (identityType === 'PhoneNumber') {
        if (!/^\+?[0-9(][0-9\s().-]{6,30}$/.test(trimmed)) {
            return new ValidationErrorInfo(
                'IdentityValue',
                `IdentityValue '${trimmed}' contains unsupported characters for an E.164 phone number when IdentityType is 'PhoneNumber'.`,
                value,
                ValidationErrorType.Failure
            );
        }
        const normalizedPhone = NormalizeBridgeIdentityValue('PhoneNumber', trimmed);
        if (!/^\+[0-9]{7,15}$/.test(normalizedPhone)) {
            return new ValidationErrorInfo(
                'IdentityValue',
                `IdentityValue '${trimmed}' must normalize to a valid E.164 phone number (+ followed by 7 to 15 digits) when IdentityType is 'PhoneNumber'.`,
                value,
                ValidationErrorType.Failure
            );
        }
        return null;
    }

    return null;
}

/**
 * Pure duplicate-identity error builder (exported for unit tests).
 * A negative `conflictCount` indicates a failed uniqueness lookup (fail closed!).
 */
export function BuildDuplicateIdentityError(
    providerId: string | null | undefined,
    identityValue: string | null | undefined,
    conflictCount: number
): ValidationErrorInfo | null {
    if (conflictCount < 0) {
        return new ValidationErrorInfo(
            'IdentityValue',
            `Unable to verify uniqueness of IdentityValue '${identityValue ?? ''}' (provider '${providerId ?? ''}') because the database lookup failed. Refusing save fail-closed.`,
            identityValue,
            ValidationErrorType.Failure
        );
    }
    if (conflictCount > 0) {
        return new ValidationErrorInfo(
            'IdentityValue',
            `IdentityValue '${identityValue ?? ''}' is already assigned to another agent identity.`,
            identityValue,
            ValidationErrorType.Failure
        );
    }
    return null;
}

/**
 * Server-side `MJ: AI Bridge Agent Identities` entity subclass.
 *
 * Enforces:
 * 1. Canonical normalization for `Email` (lowercase) and `PhoneNumber` (E.164).
 * 2. Single source of truth: direct non-System mutations to `Email` / `PhoneNumber` rows are
 *    refused outside `RunWithAgentAddressIdentitySyncScope` (edit `AIAgent.EmailAddress` /
 *    `AIAgent.PhoneNumber` instead).
 * 3. Fail-closed cross-provider uniqueness check for `Email` and `PhoneNumber` (backed by DB
 *    filtered unique index `UQ_AIBridgeAgentIdentity_ContactAddress`), and per-provider uniqueness
 *    for `AccountID`.
 */
@RegisterClass(BaseEntity, 'MJ: AI Bridge Agent Identities')
export class MJAIBridgeAgentIdentityEntityServer extends MJAIBridgeAgentIdentityEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const directEditRefusal = this.evaluateDirectContactIdentityMutationRefusal('save');
            if (directEditRefusal) {
                this.recordDenied(this.IsSaved ? 'update' : 'create', directEditRefusal);
                return false;
            }
            if (this.IdentityType === 'Email' || this.IdentityType === 'PhoneNumber') {
                const normalized = NormalizeBridgeIdentityValue(this.IdentityType, this.IdentityValue);
                if (normalized && normalized !== this.IdentityValue) {
                    this.IdentityValue = normalized;
                }
            }
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const directEditRefusal = this.evaluateDirectContactIdentityMutationRefusal('delete');
            if (directEditRefusal) {
                this.recordDenied('delete', directEditRefusal);
                return false;
            }
        }
        return super.Delete(options);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) return result;

        const valueDirty = this.GetFieldByName('IdentityValue')?.Dirty ?? false;
        const typeDirty = this.GetFieldByName('IdentityType')?.Dirty ?? false;
        if (!this.IsSaved || valueDirty || typeDirty) {
            const formatError = ValidateIdentityValueFormat(this.IdentityType, this.IdentityValue);
            if (formatError) {
                result.Errors.push(formatError);
                result.Success = false;
                return result;
            }
        }

        const providerDirty = this.GetFieldByName('ProviderID')?.Dirty ?? false;
        if (!this.IsSaved || providerDirty || valueDirty || typeDirty) {
            const conflict = await this.countOtherIdentitiesWithSameValue();
            const dupError = BuildDuplicateIdentityError(this.ProviderID, this.IdentityValue, conflict);
            if (dupError) {
                result.Errors.push(dupError);
                result.Success = false;
            }
        }

        return result;
    }

    private evaluateDirectContactIdentityMutationRefusal(op: 'save' | 'delete'): string | null {
        const priorType = this.IsSaved
            ? (this.GetFieldByName('IdentityType')?.OldValue as string | null | undefined)
            : null;
        const touchesContactIdentity =
            this.IdentityType === 'Email' ||
            this.IdentityType === 'PhoneNumber' ||
            priorType === 'Email' ||
            priorType === 'PhoneNumber';
        if (!touchesContactIdentity) {
            return null;
        }
        if (IsAgentAddressIdentitySyncScopeActive()) {
            return null;
        }
        if (WellKnownUserSource.Instance.IsSystemUser(this.ContextCurrentUser)) {
            return null;
        }
        return `Direct ${op} of Email/PhoneNumber rows in MJ: AI Bridge Agent Identities is not permitted. Update AIAgent.EmailAddress or AIAgent.PhoneNumber instead so addresses remain synchronized with a single source of truth.`;
    }

    /**
     * Counts OTHER identity rows with the same normalized `IdentityValue` (cross-provider for
     * `Email`/`PhoneNumber`, per-provider for `AccountID`). Fails CLOSED (`-1`) on query error.
     */
    private async countOtherIdentitiesWithSameValue(): Promise<number> {
        if (!this.ProviderID || !this.IdentityValue) {
            return 0;
        }
        try {
            const md = this.ProviderToUse as unknown as IMetadataProvider;
            const normalizedVal = NormalizeBridgeIdentityValue(this.IdentityType, this.IdentityValue);
            const selfExclusion = this.IsSaved ? ` AND ID <> '${EscapeSQLString(this.ID)}'` : '';
            const isContactType = this.IdentityType === 'Email' || this.IdentityType === 'PhoneNumber';
            const filter = isContactType
                ? `IdentityType='${EscapeSQLString(this.IdentityType)}' AND LOWER(IdentityValue)='${EscapeSQLString(normalizedVal.toLowerCase())}'${selfExclusion}`
                : `ProviderID='${EscapeSQLString(this.ProviderID)}' AND IdentityValue='${EscapeSQLString(this.IdentityValue)}'${selfExclusion}`;
            const rv = RunView.FromMetadataProvider(md);
            const result = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: AI Bridge Agent Identities',
                    ExtraFilter: filter,
                    Fields: ['ID'],
                    ResultType: 'simple',
                },
                this.ContextCurrentUser
            );
            if (!result.Success) {
                return -1; // Fail closed on query failure
            }
            return result.Results?.length ?? 0;
        } catch {
            return -1; // Fail closed on exception
        }
    }

    private recordDenied(type: 'create' | 'update' | 'delete', message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = type;
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}
