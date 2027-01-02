import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    IsOwnerOrSystemUser,
    LogError,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJUserRoutineRecipientEntity } from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';

/** Fields on `MJ: User Routine Recipients` that non-owner callers may not target with `'Use'` transaction variables. */
const RECIPIENT_TX_VAR_GUARDED_FIELDS = ['ID', 'RoutineID', 'UserID', 'Email'] as const;

function isMetadataProvider(
    provider: IEntityDataProvider | null | undefined
): provider is IEntityDataProvider & IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isSystemOrOwnerUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    return WellKnownUserSource.Instance.IsSystemUser(user) || IsOwnerOrSystemUser(user);
}

/**
 * Server-side UserRoutineRecipient entity enforcing:
 * 1. **Recipient-exclusivity invariant** (`Validate`): **exactly one** of `UserID` / `Email`
 *    must be set — never both, never neither.
 * 2. **Parent-routine ownership defense** (`Save` & `Delete`, `F-10`): non-System, non-Owner
 *    callers may only add, update, or remove recipients on an `MJ: User Routines` row that they
 *    own (`routine.UserID === contextUser.ID`), preventing `Developer`, `Integration`, or other
 *    users from silently adding themselves to another user's routine to exfiltrate briefings.
 */
@RegisterClass(BaseEntity, 'MJ: User Routine Recipients')
export class MJUserRoutineRecipientEntityServer extends MJUserRoutineRecipientEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const hasUser = this.UserID != null;
        const hasEmail = this.Email != null && this.Email.trim().length > 0;
        if ((hasUser && hasEmail) || (!hasUser && !hasEmail)) {
            result.Errors.push(new ValidationErrorInfo(
                'UserID/Email',
                'You must specify either a User or an Email address, but not both and not neither.',
                `UserID: ${this.UserID}, Email: ${this.Email}`,
                ValidationErrorType.Failure
            ));
        }
        this.validateOwnership(result);
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    /**
     * Synchronous ownership & transaction-variable guard (`P1-7`): blocks `'Use'` transaction
     * variables targeting guarded identity/recipient fields, enforces `RoutineID` immutability on
     * saved rows, and fails closed when `ContextCurrentUser` is missing on a database provider.
     */
    private validateOwnership(result: ValidationResult): void {
        const actor = this.ContextCurrentUser;
        if (isSystemOrOwnerUser(actor)) {
            return;
        }
        if (IsSetByTransactionVariable(this, RECIPIENT_TX_VAR_GUARDED_FIELDS)) {
            result.Errors.push(new ValidationErrorInfo(
                'RoutineID',
                'Transaction variables cannot target ID, RoutineID, UserID, or Email on MJ: User Routine Recipients.',
                this.RoutineID ?? null,
                ValidationErrorType.Failure
            ));
            return;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType === 'Database' && !actor?.ID) {
            result.Errors.push(new ValidationErrorInfo(
                'RoutineID',
                'Authenticated user context is required to manage routine recipients.',
                this.RoutineID ?? null,
                ValidationErrorType.Failure
            ));
            return;
        }
        if (this.IsSaved) {
            const routineField =
                typeof this.GetFieldByName === 'function' ? this.GetFieldByName('RoutineID') : null;
            const oldRoutineId =
                typeof routineField?.OldValue === 'string' && routineField.OldValue.trim().length > 0
                    ? routineField.OldValue.trim()
                    : null;
            const curRoutineId =
                typeof this.RoutineID === 'string' && this.RoutineID.trim().length > 0
                    ? this.RoutineID.trim()
                    : null;
            if (routineField?.Dirty && oldRoutineId && (!curRoutineId || !UUIDsEqual(oldRoutineId, curRoutineId))) {
                result.Errors.push(new ValidationErrorInfo(
                    'RoutineID',
                    'RoutineID is immutable on an existing routine recipient.',
                    this.RoutineID ?? null,
                    ValidationErrorType.Failure
                ));
            }
        }
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType === 'Database') {
            const actor = this.ContextCurrentUser;
            const opType: 'create' | 'update' = this.IsSaved ? 'update' : 'create';
            if (!isSystemOrOwnerUser(actor)) {
                if (!actor?.ID) {
                    return this.recordDenied(
                        opType,
                        'Authenticated user context is required to manage routine recipients.'
                    );
                }
                if (IsSetByTransactionVariable(this, RECIPIENT_TX_VAR_GUARDED_FIELDS)) {
                    return this.recordDenied(
                        opType,
                        'Transaction variables cannot target ID or RoutineID on MJ: User Routine Recipients.'
                    );
                }
                const routineField =
                    typeof this.GetFieldByName === 'function' ? this.GetFieldByName('RoutineID') : null;
                const oldRoutineId =
                    typeof routineField?.OldValue === 'string' && routineField.OldValue.trim().length > 0
                        ? routineField.OldValue.trim()
                        : null;
                const curRoutineId =
                    typeof this.RoutineID === 'string' && this.RoutineID.trim().length > 0
                        ? this.RoutineID.trim()
                        : null;
                if (
                    this.IsSaved &&
                    routineField?.Dirty &&
                    oldRoutineId &&
                    (!curRoutineId || !UUIDsEqual(oldRoutineId, curRoutineId))
                ) {
                    return this.recordDenied(
                        'update',
                        'RoutineID is immutable on an existing routine recipient.'
                    );
                }
                const targetRoutineId = (this.IsSaved ? oldRoutineId : null) ?? curRoutineId;
                if (!targetRoutineId || !(await this.callerOwnsParentRoutine(provider, actor, targetRoutineId))) {
                    return this.recordDenied(
                        opType,
                        'You can only manage recipients for routines that you own.'
                    );
                }
            }
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType === 'Database') {
            const actor = this.ContextCurrentUser;
            if (!isSystemOrOwnerUser(actor)) {
                if (!actor?.ID) {
                    return this.recordDenied(
                        'delete',
                        'Authenticated user context is required to remove routine recipients.'
                    );
                }
                const targetRoutineId = await this.resolvePersistedRoutineId(provider, actor);
                if (!targetRoutineId || !(await this.callerOwnsParentRoutine(provider, actor, targetRoutineId))) {
                    return this.recordDenied(
                        'delete',
                        'You can only remove recipients from routines that you own.'
                    );
                }
            }
        }
        return super.Delete(options);
    }

    private async resolvePersistedRoutineId(
        provider: IMetadataProvider,
        actor: UserInfo
    ): Promise<string | null> {
        const routineField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('RoutineID') : null;
        if (typeof routineField?.OldValue === 'string' && routineField.OldValue.trim().length > 0) {
            return routineField.OldValue.trim();
        }
        if (this.ID && IsValidUUID(this.ID)) {
            const lookupUser = await this.resolveLookupUser(provider, actor);
            const res = await RunView.FromMetadataProvider(provider).RunView<{ RoutineID?: string | null }>(
                {
                    EntityName: 'MJ: User Routine Recipients',
                    ExtraFilter: `ID='${EscapeSQLString(this.ID.trim())}'`,
                    Fields: ['RoutineID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                lookupUser
            );
            if (res.Success && res.Results.length > 0 && res.Results[0].RoutineID?.trim()) {
                return res.Results[0].RoutineID.trim();
            }
        }
        return typeof this.RoutineID === 'string' && this.RoutineID.trim().length > 0
            ? this.RoutineID.trim()
            : null;
    }

    private async callerOwnsParentRoutine(
        provider: IMetadataProvider,
        actor: UserInfo,
        routineId: string
    ): Promise<boolean> {
        if (!IsValidUUID(routineId)) {
            return false;
        }
        try {
            const lookupUser = await this.resolveLookupUser(provider, actor);
            const res = await RunView.FromMetadataProvider(provider).RunView<{ ID?: string; UserID?: string | null }>(
                {
                    EntityName: 'MJ: User Routines',
                    ExtraFilter: `ID='${EscapeSQLString(routineId)}'`,
                    Fields: ['ID', 'UserID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                lookupUser
            );
            if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
                return false;
            }
            const routine = res.Results[0];
            return Boolean(routine?.UserID && UUIDsEqual(routine.UserID, actor.ID));
        } catch (error) {
            LogError(
                `MJUserRoutineRecipientEntityServer: failed verifying parent routine ${routineId}: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return false;
        }
    }

    private async resolveLookupUser(provider: IMetadataProvider, fallbackActor: UserInfo): Promise<UserInfo> {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? fallbackActor;
    }

    private recordDenied(type: 'create' | 'update' | 'delete', message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
