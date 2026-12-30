import { BaseEntity, BaseEntityResult, CompositeKey, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, IMetadataProvider, LogError, ValidationResult, WellKnownUserSource } from "@memberjunction/core";
import { RegisterClass, UUIDsEqual } from "@memberjunction/global";
import { MJResourcePermissionEntity, MJUserEntity } from "../../generated/entity_subclasses";
import { ResourcePermissionEngine } from "./ResourcePermissionEngine";
import { ConversationEngine } from "../../engines/conversations";
import { CreateShareNotification } from "../Permissions/shareNotification";
import { CheckAuthorizedShareValues, CheckShareManagePermission, RecordAuthorizedShareValues } from "../Permissions/BaseShareEntityExtended";

/** `MJ: Resource Types.ID` for Conversations. */
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

/** Fields that decide who holds which access. A change to one of them needs grant rights. */
const GRANT_FIELDS = [
    'Status',
    'PermissionLevel',
    'UserID',
    'RoleID',
    'Type',
    'ResourceTypeID',
    'ResourceRecordID',
    'SharedByUserID',
    'StartSharingAt',
    'EndSharingAt',
] as const;

/** Fields a transaction variable may not change on a row saved by a caller who is not an Owner-type user. */
const VARIABLE_CHECKED_FIELDS: string[] = ['ID', ...GRANT_FIELDS];

/** `MJ: Resource Types.ID` for Projects (Conversation Folders). */
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';

/**
 * Subclass for the Resource Permissiosn entity that implements some workflow logic
 */
@RegisterClass(BaseEntity, 'MJ: Resource Permissions')
export class MJResourcePermissionEntityExtended extends MJResourcePermissionEntity  {
    /**
     * Set by the async `Delete`/`Save` overrides after they confirm the
     * context user is authorized via resource ownership or Owner-level grant.
     * Read by the (sync) `CheckPermissions` override to bypass the role-based
     * gate that would otherwise block non-admin users from revoking shares.
     */
    private _authorizedByOwnerOverride = false;

    /** Re-check grant fields after transaction-variable substitution (see CheckAuthorizedShareValues). */
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        CheckAuthorizedShareValues(this, result);
        return result;
    }

    /**
     * Relaxes the default role-based Update/Delete gate for three parties
     * who legitimately need to manage a share:
     *
     *  1. **Grantor** — whoever created the grant (`SharedByUserID`).
     *  2. **Resource owner** — the user who owns the underlying resource.
     *     Checked synchronously via in-memory engine caches (currently
     *     `ConversationEngine` for Conversations; add other engines as
     *     resource types adopt this pattern).
     *  3. **Owner-level grantee** — anyone else holding an `Owner` permission
     *     on the same resource, consulted via the cached
     *     `ResourcePermissionEngine.Permissions`.
     *
     * Without this, resource owners can't revoke shares other users created —
     * the UI/Developer roles don't have `CanDelete` on `MJ: Resource Permissions`.
     */
    override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Update || type === EntityPermissionType.Delete) {
            if (this._authorizedByOwnerOverride) return true;
            const user = this.ActiveUser;
            if (user && CheckShareManagePermission(user, this.SharedByUserID, (userId) =>
                this.currentUserOwnsResource(userId) || this.currentUserHasOwnerGrant(userId)
            )) {
                return true;
            }
        }
        return super.CheckPermissions(type, throwError);
    }

    /**
     * Async owner lookup that loads the target resource and returns `true`
     * if the context user owns it. Generic — uses the resource type catalog
     * to find the owner field name, so any resource type seeded in
     * `MJ: Resource Types` works without per-type code here.
     */
    private async currentUserOwnsResourceAsync(): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;
        const provider = this.ProviderToUse as unknown as IMetadataProvider;
        if (provider?.ProviderType !== 'Database') return false;

        try {
            const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
                provider,
                ResourcePermissionEngine
            ) as ResourcePermissionEngine;
            await engine.Config(false, user);

            const rt = engine.ResourceTypes.find((t) => UUIDsEqual(t.ID, this.ResourceTypeID));
            const entityName = rt?.Entity ?? (UUIDsEqual(this.ResourceTypeID, PROJECTS_RESOURCE_TYPE_ID) ? 'MJ: Projects' : null);
            const typeFields = engine.GetResourceTypeInfoFields(this.ResourceTypeID);
            if (!entityName || !typeFields?.OwnerIDFieldName || !typeFields?.PrimaryKeyFieldName) {
                return false;
            }

            const resourceRecord = await provider.GetEntityObject(entityName, user);
            const ck = new CompositeKey([
                { FieldName: typeFields.PrimaryKeyFieldName, Value: this.ResourceRecordID }
            ]);
            const loaded = await resourceRecord.InnerLoad(ck);
            if (!loaded) return false;
            const ownerId = resourceRecord.Get(typeFields.OwnerIDFieldName);
            return !!ownerId && UUIDsEqual(ownerId, user.ID);
        } catch (error) {
            LogError(
                `MJResourcePermissionEntityExtended.currentUserOwnsResourceAsync: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return false;
        }
    }

    /**
     * Compute whether the context user may Update/Delete this permission row.
     * Combines the sync checks (fast path, uses engine caches) with the async
     * resource-owner lookup (works on the server where caches aren't populated).
     */
    private async callerMayManageShare(): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;
        if (this.SharedByUserID && UUIDsEqual(this.SharedByUserID, user.ID)) return true;
        if (this.currentUserOwnsResource(user.ID)) return true;
        if (this.currentUserHasOwnerGrant(user.ID)) return true;
        return this.currentUserOwnsResourceAsync();
    }

    /**
     * Server-side delete gate. The caller must be able to manage the share
     * ({@link callerMayManageShare}), be the grantee of the row (to withdraw a
     * request or leave a share), or be an Owner-type user. Sets
     * `_authorizedByOwnerOverride` for a manager so the sync `CheckPermissions`
     * called by the base class bypasses the role-based gate.
     */
    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = this.ProviderToUse as unknown as IMetadataProvider;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }
        if (await this.callerMayManageShare()) {
            this._authorizedByOwnerOverride = true;
            try {
                return await super.Delete(options);
            } finally {
                this._authorizedByOwnerOverride = false;
            }
        }
        if (this.callerIsOwnerType() || this.callerIsStoredGrantee()) {
            return super.Delete(options);
        }
        return this.refuseWrite('delete', 'Only the owner can remove this share.');
    }

    /**
     * Checks resource-type-specific engine caches synchronously to decide
     * whether `userId` owns the record this permission row points at.
     */
    private currentUserOwnsResource(userId: string): boolean {
        if (UUIDsEqual(this.ResourceTypeID, CONVERSATIONS_RESOURCE_TYPE_ID)) {
            const conv = ConversationEngine.Instance.Conversations.find((c) =>
                UUIDsEqual(c.ID, this.ResourceRecordID)
            );
            return !!conv?.UserID && UUIDsEqual(conv.UserID, userId);
        }
        if (UUIDsEqual(this.ResourceTypeID, PROJECTS_RESOURCE_TYPE_ID)) {
            const proj = ConversationEngine.Instance.Projects.find((p) =>
                UUIDsEqual(p.ID, this.ResourceRecordID)
            );
            return !!proj?.OwnerUserID && UUIDsEqual(proj.OwnerUserID, userId);
        }
        // Additional resource-type owner lookups can be added here.
        return false;
    }

    /**
     * Owner-level grantees (direct or via role) can manage shares on the
     * resource. Reads from `ResourcePermissionEngine`'s cached permissions —
     * must already be configured; on the server this happens at startup.
     */
    private currentUserHasOwnerGrant(userId: string): boolean {
        const engine = ResourcePermissionEngine.Instance;
        if (!engine.Permissions) return false;
        return engine.Permissions.some(
            (p) =>
                UUIDsEqual(p.ResourceTypeID, this.ResourceTypeID) &&
                UUIDsEqual(p.ResourceRecordID, this.ResourceRecordID) &&
                p.Type === 'User' &&
                !!p.UserID &&
                UUIDsEqual(p.UserID, userId) &&
                p.PermissionLevel === 'Owner' &&
                p.Status === 'Approved'
        );
    }

    /**
     * This override encapsulates some busienss logic for the Resource Permissions entity as follows:
     * 1) Whenever a new permission record is created that has a status of "Requested", we generate a new Notifications record for the owner of the resource being requested
     * 2) Whenever a permisison record has a status that changes from "Requested" to something else, we notify the user who requested access to the resource
     * We only do this logic when we're on the server side to avoid redundancy of notifications
     * @param options 
     */
    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const p = <IMetadataProvider><any>this.ProviderToUse;
        if (p.ProviderType === 'Database') {
            // operating on the server side so we can do the notification logic
            // first check to see if we're a new record and the status is "Requested"
            const newRequest =  !this.IsSaved && this.Status === 'Requested';
            const statusField = this.Fields.find(f=>f.Name.trim().toLowerCase() === 'status');
            const statusChangedfromRequested = this.IsSaved && statusField.Dirty && statusField.OldValue.trim().toLowerCase() === 'requested';
            // New direct share (grantor picked this user explicitly via the share dialog).
            // Captured before `super.Save()` since `IsSaved` flips afterwards.
            const newApprovedUserShare =
                !this.IsSaved && this.Status === 'Approved' && this.Type === 'User' && !!this.UserID;

            // just in case, config the engine but it probably already has been configured in which case nothing will happen 
            const engine = <ResourcePermissionEngine> ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(p, ResourcePermissionEngine);
            await engine.Config(false, this.ContextCurrentUser);
            const rt = engine.ResourceTypes.find((rt: any) => UUIDsEqual(rt.ID, this.ResourceTypeID));
            const entityName = rt?.Entity ?? (UUIDsEqual(this.ResourceTypeID, PROJECTS_RESOURCE_TYPE_ID) ? 'MJ: Projects' : null);
            const rtEntityRecord = engine.ResourceTypes.find((rt: any) => rt.Name.trim().toLowerCase() === "records")

            // now get the field names for the given resource type based on its entity metadata with this helper method in the engine
            const resourceTypeFields = engine.GetResourceTypeInfoFields(this.ResourceTypeID);
            if (entityName && resourceTypeFields && resourceTypeFields.NameFieldName && resourceTypeFields.OwnerIDFieldName) {
                // grab the data from the resource record itself so we have it for the notification so it is easy for the user to read
                const resourceRecord = await p.GetEntityObject(entityName, this.ContextCurrentUser);
                const ck = new CompositeKey([
                    {
                        FieldName: resourceTypeFields.PrimaryKeyFieldName,
                        Value: this.ResourceRecordID
                    }
                ])
                await resourceRecord.InnerLoad(ck);

                // we have the resource record (e.g. the User View, Dashboard, Report, etc)
                // now grab the record name and owner from it 
                const recordName = resourceRecord.Get(resourceTypeFields.NameFieldName);
                const recordOwnerID = resourceRecord.Get(resourceTypeFields.OwnerIDFieldName);

                if (!this.callerMaySaveGrant(engine, recordOwnerID)) {
                    return this.refuseWrite(this.IsSaved ? 'update' : 'create', 'Only the owner can share this resource.');
                }
                RecordAuthorizedShareValues(this, this.callerMayUseVariablesOnGrantFields() ? [] : VARIABLE_CHECKED_FIELDS);

                // we now have our cached state values of newRequest and statusChanged and can proceed with the logic below
                // after we call super.Save() to actually save the record
                if (await super.Save(options)) {
                    // All three workflow branches now route through CreateShareNotification so
                    // NotificationEngine honors the recipient's per-channel preferences (in-app /
                    // email / SMS) and the "Resource Shared" email template renders uniformly.
                    // Fire-and-forget — save itself already succeeded, and the dispatcher falls
                    // back to in-app-only on handler failure.
                    if (newRequest) {
                        const requester = await p.GetEntityObject<MJUserEntity>('MJ: Users', this.ContextCurrentUser);
                        await requester.Load(this.UserID);
                        if (recordOwnerID) {
                            void CreateShareNotification({
                                Provider: p,
                                ContextUser: this.ContextCurrentUser,
                                GrantorUserID: this.UserID!, // the *requester* is the actor; the owner receives
                                GranteeUserID: recordOwnerID,
                                ResourceTypeLabel: this.ResourceType ?? rt?.Name ?? 'resource',
                                ResourceTypeName: rtEntityRecord?.Name, // route deep-link via "Records" ResourceType so the owner can approve/reject
                                ResourceName: recordName,
                                ResourceRecordID: this.ID, // target the permission row itself — the owner approves *this* request
                                Title: `New Request for Access to ${this.ResourceType}`,
                                Message: `A new request for access to ${this.ResourceType} record "${recordName}" has been made by ${requester.Name} (${requester.Email})`,
                                ExtraConfiguration: {
                                    Entity: 'MJ: Resource Permissions',
                                    ResourceRecordID: this.ResourceRecordID,
                                    ResourcePermissionID: this.ID,
                                },
                            });
                        }
                        return true;
                    }
                    else if (statusChangedfromRequested) {
                        void CreateShareNotification({
                            Provider: p,
                            ContextUser: this.ContextCurrentUser,
                            GrantorUserID: this.SharedByUserID ?? this.ContextCurrentUser?.ID ?? recordOwnerID!,
                            GranteeUserID: this.UserID!,
                            ResourceTypeLabel: this.ResourceType ?? rt?.Name ?? 'resource',
                            ResourceTypeName: rt?.Name,
                            ResourceName: recordName,
                            ResourceRecordID: this.ResourceRecordID,
                            Title: `Request for Access to ${this.ResourceType} ${this.Status}`,
                            Message: `Your request for access to ${this.ResourceType} record "${recordName}" has been ${this.Status}`,
                            ExtraConfiguration: { ResourcePermissionID: this.ID },
                        });
                        return true;
                    }
                    else if (newApprovedUserShare) {
                        const grantorId = this.SharedByUserID ?? this.ContextCurrentUser?.ID ?? recordOwnerID;
                        if (grantorId && !UUIDsEqual(grantorId, this.UserID!)) {
                            void CreateShareNotification({
                                Provider: p,
                                ContextUser: this.ContextCurrentUser,
                                GrantorUserID: grantorId,
                                GranteeUserID: this.UserID!,
                                ResourceTypeLabel: this.ResourceType ?? rt?.Name ?? 'resource',
                                ResourceTypeName: rt?.Name,
                                ResourceName: recordName,
                                ResourceRecordID: this.ResourceRecordID,
                                ActionsSummary: this.PermissionLevel
                                    ? `${this.PermissionLevel} access`
                                    : undefined,
                                ExtraConfiguration: { ResourcePermissionID: this.ID },
                            });
                        }
                        return true;
                    }
                    else {
                        return true; // nothing to notify about (update without status change, etc.)
                    }
                }
                else {
                    return false; // don't do workflow as the save failed
                }
            }
            else {
                throw new Error(`Resource Type ${rt.Name} does not have the required fields for ResourceTypeInfoFields`);
            }
        }
        else {
            // call the super class to do the actual save
            return super.Save(options);
        }
    }

    /**
     * Authorization gate for writing a grant row.
     *  - Create: an access request (`Status = 'Requested'`) is open to anyone; any other
     *    create needs grant rights ({@link callerMayGrantShare}).
     *  - Update: a change to a grant field ({@link GRANT_FIELDS}) needs grant rights.
     *    Owner-type users are exempt. Without grant rights, the grantee or the grantor may
     *    only revoke the row. The resource of a saved row can not change.
     */
    private callerMaySaveGrant(engine: ResourcePermissionEngine, recordOwnerID: string | null | undefined): boolean {
        if (!this.IsSaved) {
            return this.Status === 'Requested' || this.callerMayGrantShare(engine, recordOwnerID);
        }
        const changed = GRANT_FIELDS.filter((name) => this.GetFieldByName(name)?.Dirty === true);
        if (changed.length === 0 || this.callerIsOwnerType()) return true;
        if (changed.includes('ResourceTypeID') || changed.includes('ResourceRecordID')) return false;
        if (this.callerMayGrantShare(engine, recordOwnerID)) return true;
        const revokeOnly = changed.length === 1 && changed[0] === 'Status' && this.Status === 'Revoked';
        return revokeOnly && (this.callerIsStoredGrantee() || this.callerIsStoredGrantor());
    }

    /** `true` when the context user is an Owner-type (administrator or system) user. */
    private callerIsOwnerType(): boolean {
        return this.ContextCurrentUser?.Type?.trim().toLowerCase() === 'owner';
    }

    /** `true` when a transaction variable may set grant fields on this row: Owner-type callers and the system user. */
    private callerMayUseVariablesOnGrantFields(): boolean {
        const user = this.ContextCurrentUser;
        return this.callerIsOwnerType() || (!!user && WellKnownUserSource.Instance.IsSystemUser(user));
    }

    /** Stored (pre-save) value of a field. */
    private storedValue(fieldName: string): string | null {
        const field = this.GetFieldByName(fieldName);
        return (field ? field.OldValue : null) as string | null;
    }

    /** `true` when the stored row is a user grant to the context user. */
    private callerIsStoredGrantee(): boolean {
        const user = this.ContextCurrentUser;
        const granteeId = this.storedValue('UserID');
        return !!user && this.storedValue('Type') === 'User' && !!granteeId && UUIDsEqual(granteeId, user.ID);
    }

    /** `true` when the stored row was granted by the context user. */
    private callerIsStoredGrantor(): boolean {
        const user = this.ContextCurrentUser;
        const grantorId = this.storedValue('SharedByUserID');
        return !!user && !!grantorId && UUIDsEqual(grantorId, user.ID);
    }

    /** Logs and records a refused write. Always returns `false`. */
    private refuseWrite(action: 'create' | 'update' | 'delete', reason: string): false {
        LogError(
            `User ${this.ContextCurrentUser?.ID ?? '(none)'} was refused a ${action} of a ${this.ResourceType} ` +
            `permission on record ${this.ResourceRecordID}.`
        );
        this.RegisterResultHistoryEntry(new BaseEntityResult(false, reason, action));
        return false;
    }

    /**
     * `true` when the context user may create an Approved grant on this resource:
     * they are either the resource's owner, or they already hold an Owner-level
     * `MJ: Resource Permissions` row on it (direct or via role). Returns `false`
     * when there is no context user.
     */
    private callerMayGrantShare(engine: ResourcePermissionEngine, recordOwnerID: string | null | undefined): boolean {
        const user = this.ContextCurrentUser;
        if (!user) return false;
        if (recordOwnerID && UUIDsEqual(recordOwnerID, user.ID)) return true;

        const existing = engine.GetUserAvailableResources(user, this.ResourceTypeID);
        return existing.some(
            (p) =>
                UUIDsEqual(p.ResourceRecordID, this.ResourceRecordID) &&
                p.PermissionLevel === 'Owner' &&
                p.Status === 'Approved'
        );
    }
}