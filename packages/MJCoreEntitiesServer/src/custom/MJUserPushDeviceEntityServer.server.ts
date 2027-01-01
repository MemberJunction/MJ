import { createHash } from 'node:crypto';
import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    LogError,
    LogStatus,
    RunView,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJUserPushDeviceEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';

/** Maximum character length of `UserPushDevice.DeviceToken` (`NVARCHAR(1000)` / `VARCHAR(1000)`). */
export const MAX_PUSH_DEVICE_TOKEN_LENGTH = 1000;

/**
 * Computes the deterministic SHA-256 hex digest persisted in `UserPushDevice.TokenHash`
 * to enforce `(UserID, Provider, TokenHash)` uniqueness across long Web Push endpoints.
 */
export function ComputePushDeviceTokenHash(deviceToken: string | null | undefined): string | null {
    if (typeof deviceToken !== 'string') {
        return null;
    }
    const trimmed = deviceToken.trim();
    if (trimmed.length === 0) {
        return null;
    }
    return createHash('sha256').update(trimmed, 'utf8').digest('hex');
}

/**
 * Server-side entity subclass for `MJ: User Push Devices`:
 * 1. Computes `TokenHash` (SHA-256 hex of trimmed `DeviceToken`) on every validation and save so
 *    the filtered unique index `UQ_UserPushDevice_User_Provider_TokenHash` prevents duplicate
 *    device registrations even for long Web Push URLs (>400 chars).
 * 2. Enforces `DeviceToken` length <= 1000 chars.
 * 3. Enforces strict own-user ownership for non-Owner callers on create, update, and delete so
 *    one user cannot register, hijack, or revoke another user's push devices.
 */
@RegisterClass(BaseEntity, 'MJ: User Push Devices')
export class MJUserPushDeviceEntityServer extends MJUserPushDeviceEntity {
    public override Validate(): ValidationResult {
        this.syncTokenHash();
        const result = super.Validate();

        const trimmedToken = typeof this.DeviceToken === 'string' ? this.DeviceToken.trim() : '';
        if (trimmedToken.length > MAX_PUSH_DEVICE_TOKEN_LENGTH) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'DeviceToken',
                    `DeviceToken cannot exceed ${MAX_PUSH_DEVICE_TOKEN_LENGTH} characters.`,
                    this.DeviceToken,
                    ValidationErrorType.Failure,
                ),
            );
        }

        if (!this.callerIsOwner()) {
            this.validateCallerOwnsDevice(result);
        }

        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        this.syncTokenHash();
        if (options?.ReplayOnly && !this.callerIsOwner()) {
            return this.refuseOperation(
                this.IsSaved ? 'update' : 'create',
                'Only an Owner may perform a ReplayOnly save on a push device record.',
            );
        }
        const saved = await super.Save(options);
        if (saved && this.IsActive && this.TokenHash && this.Provider === 'WebPush') {
            await this.deactivateOtherUsersSharingWebPushEndpoint();
        }
        return saved;
    }

    /**
     * Prevents cross-user notification leakage on shared browsers (Opus PR 2 P1-4):
     * when a user registers or reactivates a `WebPush` endpoint (`TokenHash`), deactivate any
     * other user's active `MJ: User Push Devices` rows sharing that exact `TokenHash` as the
     * system user via `BaseEntity.Save()`.
     */
    private async deactivateOtherUsersSharingWebPushEndpoint(): Promise<void> {
        const provider = this.RunViewProviderToUse;
        const tokenHash = this.TokenHash?.trim();
        const currentUserId = this.UserID?.trim();
        if (!provider || !tokenHash || !currentUserId) {
            return;
        }
        const systemUser =
            typeof UserCache.Instance?.GetSystemUser === 'function'
                ? UserCache.Instance.GetSystemUser()
                : undefined;
        const queryUser = systemUser ?? this.ActiveUser ?? this.ContextCurrentUser;
        if (!queryUser) {
            return;
        }
        try {
            const rv = new RunView(provider);
            const result = await rv.RunView<MJUserPushDeviceEntity>(
                {
                    EntityName: 'MJ: User Push Devices',
                    ExtraFilter: `Provider='WebPush' AND TokenHash='${EscapeSQLString(tokenHash)}' AND IsActive=1 AND UserID<>'${EscapeSQLString(currentUserId)}'`,
                    ResultType: 'entity_object',
                },
                queryUser,
            );
            if (!result.Success || !result.Results || result.Results.length === 0) {
                return;
            }
            const now = new Date();
            let deactivatedCount = 0;
            for (const staleDevice of result.Results) {
                if (UUIDsEqual(staleDevice.UserID, currentUserId)) {
                    continue;
                }
                staleDevice.IsActive = false;
                staleDevice.LastError = 'Endpoint reassigned to another user session';
                staleDevice.LastErrorAt = now;
                const ok = await staleDevice.Save();
                if (ok) {
                    deactivatedCount += 1;
                } else {
                    LogError(
                        `[MJUserPushDeviceEntityServer] Failed to deactivate shared WebPush endpoint ${staleDevice.ID}: ` +
                        `${staleDevice.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            if (deactivatedCount > 0) {
                LogStatus(
                    `[MJUserPushDeviceEntityServer] Deactivated ${deactivatedCount} prior user WebPush registration(s) sharing TokenHash ${tokenHash.slice(0, 12)}…`,
                );
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`[MJUserPushDeviceEntityServer] Error deactivating shared WebPush endpoints: ${message}`);
        }
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.callerIsOwner()) {
            const ownerId = this.resolveStoredUserId();
            if (!ownerId || !this.ActiveUser?.ID || !UUIDsEqual(ownerId, this.ActiveUser.ID)) {
                return this.refuseOperation(
                    'delete',
                    'You may only delete your own push device registrations.',
                );
            }
        }
        return super.Delete(options);
    }

    private syncTokenHash(): void {
        const computed = ComputePushDeviceTokenHash(this.DeviceToken);
        if (computed !== this.TokenHash) {
            this.TokenHash = computed;
        }
    }

    private validateCallerOwnsDevice(result: ValidationResult): void {
        const callerId = this.ActiveUser?.ID;
        if (!callerId) {
            return;
        }

        if (this.IsSaved) {
            const preSaveUserId = this.resolveStoredUserId();
            if (!preSaveUserId || !UUIDsEqual(preSaveUserId, callerId)) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'UserID',
                        'You may only modify your own push device registrations.',
                        preSaveUserId ?? null,
                        ValidationErrorType.Failure,
                    ),
                );
                return;
            }
        }

        if (this.UserID && !UUIDsEqual(this.UserID, callerId)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'UserID',
                    'You may only register push devices for your own user account.',
                    this.UserID,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    private resolveStoredUserId(): string | null {
        const field = this.GetFieldByName('UserID');
        const oldVal = field?.OldValue;
        if (typeof oldVal === 'string' && oldVal.trim().length > 0) {
            return oldVal.trim();
        }
        return typeof this.UserID === 'string' && this.UserID.trim().length > 0
            ? this.UserID.trim()
            : null;
    }

    private callerIsOwner(): boolean {
        const caller = this.ActiveUser;
        if (!caller) {
            return true;
        }
        return caller.Type?.trim().toLowerCase() === 'owner';
    }

    private refuseOperation(type: 'create' | 'update' | 'delete', message: string): boolean {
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
