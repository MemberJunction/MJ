import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntityPermissionType,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    LogError,
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import {
    CONVERSATIONS_RESOURCE_TYPE_ID,
    ConversationEngine,
    MJResourcePermissionEntityExtended,
    ResourcePermissionEngine
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MarkInternalConversationSecurityQuery } from './ConversationReadSecurityHook';

/** Seeded `ResourceType.ID` for `Transcripts` (`metadata/resource-types/.resource-types.json`). */
export const TRANSCRIPTS_RESOURCE_TYPE_ID = '75118906-967B-49E3-9C6F-AC41DC675986';

/** Seeded `ResourceType.ID` for `Notetaker Sessions` (`metadata/resource-types/.resource-types.json`). */
export const NOTETAKER_SESSIONS_RESOURCE_TYPE_ID = '349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A';

interface OwnerGuardedResourceTarget {
    readonly EntityName: string;
    readonly PrimaryKeyColumn: string;
    readonly OwnerColumn: string;
    readonly Label: string;
    readonly IsConversation: boolean;
}

interface DynamicOwnershipRow {
    [key: string]: string | null | undefined;
}

function isMetadataProvider(provider: IEntityDataProvider | undefined): provider is IEntityDataProvider & IMetadataProvider {
    return Boolean(provider && 'Entities' in provider && 'EntityByName' in provider);
}

/**
 * Resolves whether a `ResourceTypeID` belongs to an owner-scoped entity whose `ResourcePermission`
 * rows may ONLY be created, modified, or revoked by the record's owner (or `System`).
 *
 * Covers:
 * - Built-in owner-scoped types: `Conversations` (`UserID`), `Transcripts` (`OwnerUserID`),
 *   and `Notetaker Sessions` (`OwnerUserID`).
 * - Generic default for any `ResourceType` whose underlying `Entity` declares an `OwnerUserID`
 *   or `UserID` foreign key referencing `MJ: Users`.
 */
export function ResolveOwnerGuardedResourceTarget(
    provider: IMetadataProvider | undefined,
    resourceTypeId: string | null | undefined
): OwnerGuardedResourceTarget | null {
    if (!resourceTypeId || resourceTypeId.trim().length === 0) {
        return null;
    }
    if (UUIDsEqual(resourceTypeId, CONVERSATIONS_RESOURCE_TYPE_ID)) {
        return {
            EntityName: 'MJ: Conversations',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'UserID',
            Label: 'conversation',
            IsConversation: true,
        };
    }
    if (UUIDsEqual(resourceTypeId, TRANSCRIPTS_RESOURCE_TYPE_ID)) {
        return {
            EntityName: 'MJ: Transcripts',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'OwnerUserID',
            Label: 'transcript',
            IsConversation: false,
        };
    }
    if (UUIDsEqual(resourceTypeId, NOTETAKER_SESSIONS_RESOURCE_TYPE_ID)) {
        return {
            EntityName: 'MJ: Notetaker Sessions',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'OwnerUserID',
            Label: 'notetaker session',
            IsConversation: false,
        };
    }

    if (!provider) {
        return null;
    }
    const resourceTypes = ResourcePermissionEngine.Instance?.ResourceTypes ?? [];
    const rt = resourceTypes.find((t) => UUIDsEqual(t.ID, resourceTypeId));
    if (!rt?.EntityID) {
        return null;
    }
    const targetEntity = (provider.Entities ?? []).find((e) => UUIDsEqual(e.ID, rt.EntityID));
    if (!targetEntity) {
        return null;
    }
    const usersEntity = provider.EntityByName('MJ: Users');
    const ownerField =
        targetEntity.Fields.find(
            (f) =>
                !f.IsVirtual &&
                f.Name.toLowerCase() === 'owneruserid' &&
                (!usersEntity || (f.RelatedEntityID != null && UUIDsEqual(f.RelatedEntityID, usersEntity.ID)))
        ) ??
        targetEntity.Fields.find(
            (f) =>
                !f.IsVirtual &&
                f.Name.toLowerCase() === 'userid' &&
                (!usersEntity || (f.RelatedEntityID != null && UUIDsEqual(f.RelatedEntityID, usersEntity.ID)))
        );
    if (!ownerField) {
        return null;
    }
    const pkColumn = targetEntity.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: ResourcePermission.ResourceRecordID references a single-PK entity record
    return {
        EntityName: targetEntity.Name,
        PrimaryKeyColumn: pkColumn,
        OwnerColumn: ownerField.Name,
        Label: (rt.DisplayName || rt.Name || targetEntity.Name).toLowerCase(),
        IsConversation: false,
    };
}

/**
 * Server-side subclass for `MJ: Resource Permissions`.
 *
 * Enforces strict owner-only sharing rules for `Conversations`, `Transcripts`,
 * `Notetaker Sessions`, and any other `ResourceType` whose underlying entity has an
 * `OwnerUserID` / `UserID` owner column:
 * 1. Only the target record's owner (`OwnerUserID`/`UserID === contextUser.ID`) or `System`
 *    may share the record, modify `PermissionLevel`, or revoke/delete access.
 * 2. Recipients (even with `Edit` permission or an `Owner`-level grant row)
 *    CANNOT reshare, escalate permissions, self-grant, or revoke grants.
 * 3. Non-owner-scoped resource types delegate unchanged to {@link MJResourcePermissionEntityExtended}.
 */
@RegisterClass(BaseEntity, 'MJ: Resource Permissions')
export class MJResourcePermissionEntityServer extends MJResourcePermissionEntityExtended {
    private _ownerAuthorized = false;

    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        const provider = this.ProviderToUse;
        if (!isMetadataProvider(provider) || provider.ProviderType !== 'Database') {
            return super.CheckPermissions(type, throwError);
        }
        const guardedTarget = this.resolveGuardedResourceTarget(provider);
        if (guardedTarget) {
            if (this._ownerAuthorized) {
                return true;
            }
            const user = this.ActiveUser;
            if (user && WellKnownUserSource.Instance.IsSystemUser(user)) {
                return true;
            }
            if (type === EntityPermissionType.Read) {
                return BaseEntity.prototype.CheckPermissions.call(this, type, throwError);
            }
            if (
                guardedTarget.IsConversation &&
                (type === EntityPermissionType.Update || type === EntityPermissionType.Delete) &&
                user &&
                this.currentUserOwnsCachedConversation(user.ID)
            ) {
                return true;
            }
            const msg = `Only the ${guardedTarget.Label} owner can share, modify permissions, or revoke access for this ${guardedTarget.Label}.`;
            if (throwError) {
                throw new Error(msg);
            }
            return false;
        }
        return super.CheckPermissions(type, throwError);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = this.ProviderToUse;
        if (!isMetadataProvider(provider) || provider.ProviderType !== 'Database') {
            return super.Save(options);
        }
        const guardedTarget = this.resolveGuardedResourceTarget(provider);
        if (!guardedTarget) {
            return super.Save(options);
        }
        const user = this.ContextCurrentUser;
        if (user && WellKnownUserSource.Instance.IsSystemUser(user)) {
            return super.Save(options);
        }
        const opType: 'create' | 'update' = this.IsSaved ? 'update' : 'create';
        if (!user) {
            return this.recordRefusal(opType, `Authenticated user context is required to manage ${guardedTarget.Label} shares.`);
        }
        if (this.IsSaved && this.hasImmutableTargetChanged()) {
            return this.recordRefusal('update', `ResourceTypeID and ResourceRecordID cannot be changed on an existing ${guardedTarget.Label} share.`);
        }

        const refusal = await this.verifyCallerOwnsTargetResource(provider, user, guardedTarget);
        if (refusal) {
            return this.recordRefusal(opType, refusal);
        }

        this._ownerAuthorized = true;
        try {
            return await super.Save(options);
        } finally {
            this._ownerAuthorized = false;
        }
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = this.ProviderToUse;
        if (!isMetadataProvider(provider) || provider.ProviderType !== 'Database') {
            return super.Delete(options);
        }
        const guardedTarget = this.resolveGuardedResourceTarget(provider);
        if (!guardedTarget) {
            return super.Delete(options);
        }
        const user = this.ContextCurrentUser;
        if (user && WellKnownUserSource.Instance.IsSystemUser(user)) {
            return super.Delete(options);
        }
        if (!user) {
            return this.recordRefusal('delete', `Authenticated user context is required to revoke ${guardedTarget.Label} shares.`);
        }

        const refusal = await this.verifyCallerOwnsTargetResource(provider, user, guardedTarget);
        if (refusal) {
            return this.recordRefusal('delete', refusal);
        }

        this._ownerAuthorized = true;
        try {
            return await super.Delete(options);
        } finally {
            this._ownerAuthorized = false;
        }
    }

    private resolveGuardedResourceTarget(provider: IMetadataProvider): OwnerGuardedResourceTarget | null {
        const currentTarget = ResolveOwnerGuardedResourceTarget(provider, this.ResourceTypeID);
        if (currentTarget) {
            return currentTarget;
        }
        const field = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ResourceTypeID') : undefined;
        const oldTypeId = typeof field?.OldValue === 'string' ? field.OldValue : null;
        return ResolveOwnerGuardedResourceTarget(provider, oldTypeId);
    }

    private hasImmutableTargetChanged(): boolean {
        const typeField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ResourceTypeID') : undefined;
        const recordField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ResourceRecordID') : undefined;
        return Boolean(typeField?.Dirty || recordField?.Dirty);
    }

    private currentUserOwnsCachedConversation(userId: string): boolean {
        if (!this.ResourceRecordID) {
            return false;
        }
        const conv = ConversationEngine.Instance.Conversations.find((c) => UUIDsEqual(c.ID, this.ResourceRecordID));
        return Boolean(conv?.UserID && UUIDsEqual(conv.UserID, userId));
    }

    private async verifyCallerOwnsTargetResource(
        provider: IMetadataProvider,
        user: UserInfo,
        target: OwnerGuardedResourceTarget
    ): Promise<string | null> {
        const targetId = this.resolveTargetRecordId();
        if (!targetId) {
            return `Target ${target.Label} ID is required.`;
        }
        try {
            const ownerUserId = await this.loadTargetOwnerUserId(provider, user, target, targetId);
            if (ownerUserId === undefined) {
                return `Target ${target.Label} was not found.`;
            }
            if (!ownerUserId || !UUIDsEqual(ownerUserId, user.ID)) {
                LogError(
                    `MJResourcePermissionEntityServer: user ${user.ID} attempted unauthorized share mutation ` +
                    `on ${target.EntityName} ${targetId} owned by ${ownerUserId ?? '(none)'}.`
                );
                return `Only the ${target.Label} owner can share, modify permissions, or revoke access for this ${target.Label}.`;
            }
            return null;
        } catch (error) {
            LogError(
                `MJResourcePermissionEntityServer: failed verifying ownership for ${target.EntityName} ${targetId}: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return `Unable to verify ${target.Label} ownership.`;
        }
    }

    private resolveTargetRecordId(): string | null {
        if (this.IsSaved && typeof this.GetFieldByName === 'function') {
            const recordField = this.GetFieldByName('ResourceRecordID');
            if (typeof recordField?.OldValue === 'string' && recordField.OldValue.trim().length > 0) {
                return recordField.OldValue.trim();
            }
        }
        return this.ResourceRecordID && this.ResourceRecordID.trim().length > 0
            ? this.ResourceRecordID.trim()
            : null;
    }

    private async loadTargetOwnerUserId(
        provider: IMetadataProvider,
        actor: UserInfo,
        target: OwnerGuardedResourceTarget,
        recordId: string
    ): Promise<string | null | undefined> {
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            actor;
        const rv = RunView.FromMetadataProvider(provider);
        const queryParams: RunViewParams = {
            EntityName: target.EntityName,
            ExtraFilter: `${target.PrimaryKeyColumn}='${EscapeSQLString(recordId)}'`,
            Fields: [target.PrimaryKeyColumn, target.OwnerColumn],
            MaxRows: 1,
            ResultType: 'simple',
        };
        if (target.IsConversation) {
            MarkInternalConversationSecurityQuery(queryParams);
        }
        const res = await rv.RunView<DynamicOwnershipRow>(queryParams, systemUser);
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return undefined;
        }
        const rawOwner = res.Results[0][target.OwnerColumn];
        return typeof rawOwner === 'string' && rawOwner.trim().length > 0 ? rawOwner.trim() : null;
    }

    private recordRefusal(type: 'create' | 'update' | 'delete', message: string): false {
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
