import { BaseEngine, BaseEnginePropertyConfig, IMetadataProvider, IStartupSink, RegisterForStartup, UserInfo } from "@memberjunction/core";
import { NormalizeUUID, UUIDsEqual } from "@memberjunction/global";
import type { Observable } from "rxjs";
import { MJResourcePermissionEntity, MJResourceTypeEntity } from "../../generated/entity_subclasses";

/**
 * Returns true when a permission is Approved and its optional StartSharingAt / EndSharingAt window includes nowMs.
 */
function isPermissionActiveAt(permission: MJResourcePermissionEntity, nowMs: number): boolean {
    if (permission.Status !== 'Approved') {
        return false;
    }
    if (permission.StartSharingAt != null) {
        const startMs = permission.StartSharingAt instanceof Date
            ? permission.StartSharingAt.getTime()
            : Date.parse(String(permission.StartSharingAt));
        if (!Number.isFinite(startMs) || startMs > nowMs) {
            return false;
        }
    }
    if (permission.EndSharingAt != null) {
        const endMs = permission.EndSharingAt instanceof Date
            ? permission.EndSharingAt.getTime()
            : Date.parse(String(permission.EndSharingAt));
        if (!Number.isFinite(endMs) || endMs <= nowMs) {
            return false;
        }
    }
    return true;
}

/**
 * Resource Permission Engine is used for accessing metadata about permissions for resources and also determining if a user has access to a resource and at what level.
 */
@RegisterForStartup()
export class ResourcePermissionEngine extends BaseEngine<ResourcePermissionEngine> {
    /**
     * Returns the global instance of the class. This is a singleton class, so there is only one instance of it in the application. Do not directly create new instances of it, always use this method to get the instance.
     */
    public static get Instance(): ResourcePermissionEngine {
       return super.getInstance<ResourcePermissionEngine>();
    }

    private _permissions: MJResourcePermissionEntity[];
    private _resourceTypes: {
        ResourceTypes: MJResourceTypeEntity[];
    };

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider) {
        const c: Partial<BaseEnginePropertyConfig>[] = [
            {
                Type: 'entity',
                EntityName: 'MJ: Resource Permissions',
                PropertyName: "_permissions",
                CacheLocal: true
            },
            {
                Type: 'dataset',
                DatasetName: 'ResourceTypes',
                PropertyName: "_resourceTypes",
                DatasetResultHandling: "single_property",
                Entities: ['MJ: Resource Types']
            }
        ]
        await super.Load(c, provider, forceRefresh, contextUser);
    }

    public get ResourceTypes(): MJResourceTypeEntity[] {
        return this._resourceTypes?.ResourceTypes ?? [];
    }

    /** Current permissions followed by cache updates, including grants changed in place. */
    public get Permissions$(): Observable<MJResourcePermissionEntity[]> {
        return this.ObserveProperty<MJResourcePermissionEntity>('_permissions');
    }

    public get Permissions(): MJResourcePermissionEntity[] {
        return this._permissions ?? [];
    }

    /**
     * Case-insensitive name → ID lookup against the cached `MJ: Resource Types`
     * catalog. Returns null when the catalog isn't loaded yet or no matching
     * type exists. Used by `shareNotification.ts` and `shareNotificationHandler.ts`
     * to resolve the `ResourceTypeID` for notification deep-links.
     */
    public ResourceTypeIdByName(name: string | null | undefined): string | null {
        if (!name) return null;
        const lower = name.trim().toLowerCase();
        const match = this._resourceTypes?.ResourceTypes?.find((rt) => rt.Name?.trim().toLowerCase() === lower);
        return match?.ID ?? null;
    }


    /**
     * Convenience method to find all of the permissions for a given Resource Type and Resource Record ID, no additional filtering takes place in this method regarding
     * the status or level of the permission.
     * @param ResourceTypeID
     * @param ResourceRecordID
     * @returns
     */
    public GetResourcePermissions(ResourceTypeID: string, ResourceRecordID: string): MJResourcePermissionEntity[] {
        return this.Permissions.filter((r) => UUIDsEqual(r.ResourceTypeID, ResourceTypeID) && UUIDsEqual(r.ResourceRecordID, ResourceRecordID));
    }

    /**
     * Determines the highest level of resource permission a user has for a specific resource.
     * This function checks both user-specific permissions and permissions assigned through roles
     * and returns the highest level of permission ('View', 'Edit', 'Owner', or `null` if no permission is found).
     * Note: This only returns MJResourcePermissionEntity objects that have Status === Approved.
     *
     * @param {string} ResourceTypeID - The ID of the resource type (e.g., document, project).
     * @param {string} ResourceRecordID - The ID of the specific resource record.
     * @param {UserInfo} user - The user object containing user details, including roles and ID.
     *
     * @returns {'View' | 'Edit' | 'Owner' | null} - The highest permission level the user has for the resource,
     * or `null` if no permission exists.
     *
     * Permission Levels:
     * - 'Owner': Full control over the resource.
     * - 'Edit': Can modify the resource.
     * - 'View': Can only view the resource.
     * - `null`: No permissions found for the user on this resource.
     */
    public GetUserResourcePermissionLevel(
        ResourceTypeID: string,
        ResourceRecordID: string,
        user: UserInfo
    ): 'View' | 'Edit' | 'Owner' | null {
        // Get all permissions for the specified resource
        const allPermissions = this.GetResourcePermissions(ResourceTypeID, ResourceRecordID);

        // Filter permissions specifically granted to the user
        const userPermissions = allPermissions.filter((p) => p.Type === 'User' && UUIDsEqual(p.UserID, user.ID));

        // Filter permissions granted through roles the user belongs to
        const rolePermissions = allPermissions.filter((p) => p.Type === 'Role' &&
            user.UserRoles.find(ur => UUIDsEqual(ur.RoleID, p.RoleID)) !== undefined);

        // Combine user-specific permissions and role-based permissions
        const allPermissionsForUser = userPermissions.concat(rolePermissions);

        const nowMs = Date.now();
        const approvedPermissionsForUser = allPermissionsForUser.filter((p) => isPermissionActiveAt(p, nowMs));

        // If no permissions are found, return null
        if (approvedPermissionsForUser.length === 0) {
            return null;
        } else {
            // Reduce permissions to find the highest permission level ('Owner' > 'Edit' > 'View')
            return approvedPermissionsForUser.reduce((prev, current) => {
                if (current.PermissionLevel === 'Owner') {
                    return 'Owner'; // 'Owner' has the highest priority
                } else if (current.PermissionLevel === 'Edit' && (prev === 'View' || prev === null)) {
                    return 'Edit'; // 'Edit' has a higher priority than 'View'
                } else {
                    return prev; // Keep the previous lower priority permission ('View' or null)
                }
            }, 'View');
        }
    }

    /**
     * Returns all the permissions a user has for a specific resource type based on both their user-specific permissions and permissions assigned through roles.
     * This only returns active MJResourcePermissionEntity objects that have Status === Approved and are within their effective date window.
     * @param user
     * @param ResourceTypeID
     * @returns
     */
    public GetUserAvailableResources(user: UserInfo, ResourceTypeID?: string): MJResourcePermissionEntity[] {
        let rolePermissions = this.Permissions.filter((r) => r.Type === 'Role' && user.UserRoles.find(ur => UUIDsEqual(ur.RoleID, r.RoleID)) !== undefined);
        let permissions = this.Permissions.filter((r) => r.Type === 'User' && UUIDsEqual(r.UserID, user.ID));
        if (ResourceTypeID) {
            permissions = permissions.filter((r) => UUIDsEqual(r.ResourceTypeID, ResourceTypeID));
            rolePermissions = rolePermissions.filter((r) => UUIDsEqual(r.ResourceTypeID, ResourceTypeID));
        }
        permissions = permissions.concat(rolePermissions);

        // Filter to approved permissions whose effective window includes the current time
        const nowMs = Date.now();
        permissions = permissions.filter((r) => isPermissionActiveAt(r, nowMs));

        // now, we reduce the array so that we only have the highest permission level for each resourcetypeid/resourcerecordid combination.
        // Keyed by the normalized pair so this stays linear; a swap deletes and re-adds the key, which moves the
        // winner to the end exactly as removing it from an array and pushing the new one did.
        const reducedPermissions = new Map<string, MJResourcePermissionEntity>();
        for (const p of permissions) {
            const key = `${NormalizeUUID(p.ResourceTypeID)}|${NormalizeUUID(p.ResourceRecordID)}`;
            const existing = reducedPermissions.get(key);
            if (!existing) {
                reducedPermissions.set(key, p);
            } else {
                // existing permission and see if this one is higher, if so, replace it with the new one
                let bSwap = false;
                if (p.PermissionLevel === 'Owner' && existing.PermissionLevel !== 'Owner') {
                    bSwap = true;
                }
                else if (p.PermissionLevel === 'Edit' && existing.PermissionLevel === 'View') {
                    bSwap = true;
                }
                if (bSwap) {
                    reducedPermissions.delete(key);
                    reducedPermissions.set(key, p);
                }
            }
        }

        return [...reducedPermissions.values()];
    }

    /**
     * This method will use the MJ metadata to find the fields names for the fields that represent the OwnerID and the Name of the resource in the given resource type.
     * Often, these fields are simply named OwnerID and Name in the underlying entity that represents the resource, but this method uses metadata lookups to find the first
     * foreign key to the Users entity from the resource type's entity and looks for the field that is consider the "Name Field" for the entity and returns those values.
     */
    public GetResourceTypeInfoFields(ResourceTypeID: string): {OwnerIDFieldName: string, NameFieldName: string, PrimaryKeyFieldName: string} {
        const md = this.ProviderToUse;
        const rt = this.ResourceTypes.find((rt) => UUIDsEqual(rt.ID, ResourceTypeID));
        if (!rt) {
            if (UUIDsEqual(ResourceTypeID, '88D0DF27-AF8F-43AC-9EC4-2AC314F49355')) {
                return {
                    OwnerIDFieldName: 'OwnerUserID',
                    NameFieldName: 'Name',
                    PrimaryKeyFieldName: 'ID' // pk-literal-ok: MJ: Projects core entity primary key
                };
            }
            throw new Error(`Resource Type ${ResourceTypeID} not found`);
        }
        const entity = md.EntityByID(rt.EntityID);
        if (!entity)
            throw new Error(`Entity ${rt.EntityID} not found`);
        const usersEntity = md.EntityByName('MJ: Users');
        if (!usersEntity)
            throw new Error(`Entity MJ: Users not found`);

        const ownerIDField = entity.Fields.find((f) => UUIDsEqual(f.RelatedEntityID, usersEntity.ID));
        const nameField = entity.NameField;
        return {
            OwnerIDFieldName: ownerIDField?.Name,
            NameFieldName: nameField?.Name,
            PrimaryKeyFieldName: entity.FirstPrimaryKey.Name // first-pk-ok: ResourcePermission.ResourceRecordID stores one key value, so resource entities are single-column by contract
        }
    }
}
