import {
    AttachServerSecurityPredicate,
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    Metadata,
    PreRunViewHook,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJWorkActivityEntity,
    type MJUserViewEntity,
    WORK_ACTIVITY_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, RegisterClass, UUIDsEqual } from '@memberjunction/global';

const ACTIVITY_HOOK_REGISTERED_KEY = '__MJ_WORK_ACTIVITY_READ_HOOK_REGISTERED__';

/**
 * All fields on `MJ: Work Activities` that non-`System` callers may never mutate directly.
 * Owners may only dismiss their own items (`AttentionStatus = 'Dismissed'`) or delete them.
 */
export const SERVER_ONLY_WORK_ACTIVITY_FIELDS: readonly string[] = Object.freeze([
    'OwnerUserID',
    'WorkSurfaceTypeID',
    'UserConnectedAccountID',
    'ActivityKind',
    'ExternalItemKey',
    'ExternalThreadKey',
    'ChannelOrFolderKey',
    'SubjectOrTitle',
    'Summary',
    'ParticipantsJSON',
    'OccurredAt',
    'DeepLinkURL',
    'SourceEntityID',
    'SourceRecordID',
    'SensitivityLabel',
    'IsObservedContent',
    'SurfacedAt',
    'ConversationDetailID',
]);

export interface WorkActivityFieldState {
    readonly Name: string;
    readonly Dirty: boolean;
}

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): provider is IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isStrictSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    return Boolean(
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user)
    );
}

function resolveRunViewEntityName(params: RunViewParams): string {
    if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
        return params.EntityName.trim();
    }
    const viewEntity = params.ViewEntity as MJUserViewEntity | undefined;
    if (typeof viewEntity?.Entity === 'string' && viewEntity.Entity.trim().length > 0) {
        return viewEntity.Entity.trim();
    }
    return '';
}

function quoteOwnerColumn(provider: DatabaseProviderBase | IMetadataProvider | null | undefined): string {
    if (provider && 'QuoteIdentifier' in provider && typeof provider.QuoteIdentifier === 'function') {
        return provider.QuoteIdentifier('OwnerUserID');
    }
    return '"OwnerUserID"';
}

/**
 * Pure validation helper enforcing Master Plan §8A rules on `MJ: Work Activities`:
 * - `IsObservedContent` MUST ALWAYS be `true` (observed content is never an owner instruction).
 * - Non-`System` callers cannot create `WorkActivity` rows (only server-side work surface workers
 *   may record observed activity).
 * - Non-`System` callers updating their own row may ONLY transition `AttentionStatus` to
 *   `'Dismissed'`; all other fields are immutable to client callers.
 * - Zero administrator/Owner bypass for reading or mutating another user's activity rows.
 */
export function ValidateWorkActivityClientMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    contextUserId: string | null | undefined;
    preSaveOwnerUserId: string | null | undefined;
    currentOwnerUserId: string | null | undefined;
    isObservedContent: boolean;
    attentionStatus: MJWorkActivityEntity['AttentionStatus'];
    attentionStatusDirty: boolean;
    serverOnlyFieldStates: ReadonlyArray<WorkActivityFieldState>;
}): string | null {
    if (!params.isObservedContent) {
        return 'WorkActivity.IsObservedContent must always be true; observed work activity is never treated as owner instruction.';
    }
    if (params.isSystemUser) {
        return null;
    }
    if (!params.contextUserId?.trim()) {
        return 'Authenticated user context is required to modify work activity.';
    }
    if (!params.isSaved) {
        return 'MJ: Work Activities rows are created exclusively by server-side work surface ingestion.';
    }
    const ownerId = params.preSaveOwnerUserId ?? params.currentOwnerUserId;
    if (!ownerId || !UUIDsEqual(ownerId, params.contextUserId)) {
        return 'You can only manage your own work activity records.';
    }
    for (const field of params.serverOnlyFieldStates) {
        if (field.Dirty) {
            return `Field '${field.Name}' on MJ: Work Activities is server-managed and cannot be modified directly.`;
        }
    }
    if (params.attentionStatusDirty && params.attentionStatus !== 'Dismissed') {
        return `AttentionStatus transition to '${params.attentionStatus}' is server-managed; owners may only dismiss items.`;
    }
    return null;
}

/**
 * Registers the fail-closed `PreRunView` + single-record read guard on `MJ: Work Activities`
 * enforcing `OwnerUserID = contextUser.ID` for EVERY non-`System` caller — including human
 * `Owner`/administrator accounts (zero admin read path per §8A).
 */
export function RegisterWorkActivityReadSecurityHook(): void {
    const store = GetGlobalObjectStore();
    if (store[ACTIVITY_HOOK_REGISTERED_KEY]) {
        return;
    }
    store[ACTIVITY_HOOK_REGISTERED_KEY] = true;

    const hook: PreRunViewHook = (params, contextUser) => {
        if (resolveRunViewEntityName(params).toLowerCase() !== WORK_ACTIVITY_ENTITY_NAME.toLowerCase()) {
            return params;
        }
        if (isStrictSystemUser(contextUser)) {
            return params;
        }
        if (!contextUser?.ID) {
            return AttachServerSecurityPredicate(params, '1 = 0');
        }
        const provider =
            (contextUser.OwningProvider as DatabaseProviderBase | IMetadataProvider | undefined) ??
            (Metadata.Provider as DatabaseProviderBase | IMetadataProvider | undefined); // global-provider-ok: fallback when UserInfo was constructed without an OwningProvider
        const col = quoteOwnerColumn(provider);
        return AttachServerSecurityPredicate(params, `${col} = '${EscapeSQLString(contextUser.ID)}'`);
    };

    RegisterDataHook('PreRunView', hook);
    RegisterEntitySingleRecordReadChecker(
        WORK_ACTIVITY_ENTITY_NAME,
        async (_provider, contextUser, _entityName, record) => {
            if (isStrictSystemUser(contextUser)) {
                return true;
            }
            if (!contextUser?.ID) {
                return false;
            }
            const rawOwnerId =
                record && typeof record === 'object' && 'OwnerUserID' in record
                    ? (record as { OwnerUserID?: string | null }).OwnerUserID
                    : null;
            return typeof rawOwnerId === 'string' && UUIDsEqual(rawOwnerId, contextUser.ID);
        }
    );
}

/**
 * Server-side entity subclass for `MJ: Work Activities`:
 * 1. Strictly owner-only read and delete (zero administrator/Owner read path).
 * 2. Prevents client forgery of observed activity rows; owners may only dismiss or delete their own.
 * 3. Always enforces `IsObservedContent === true`.
 */
@RegisterClass(BaseEntity, WORK_ACTIVITY_ENTITY_NAME)
export class MJWorkActivityEntityServer extends MJWorkActivityEntity {
    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Work Activities' has the single key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        CompositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const actor = this.ContextCurrentUser;
        if (isStrictSystemUser(actor)) {
            return true;
        }
        if (!actor || !UUIDsEqual(this.OwnerUserID, actor.ID)) {
            this.NewRecord();
            return false;
        }
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Save(options);
        }

        const user = this.ContextCurrentUser;
        const isSystemUser = isStrictSystemUser(user);
        const ownerField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('OwnerUserID') : undefined;
        const statusField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('AttentionStatus') : undefined;
        const serverOnlyStates: WorkActivityFieldState[] = SERVER_ONLY_WORK_ACTIVITY_FIELDS.map(
            (name) => ({
                Name: name,
                Dirty: Boolean(
                    typeof this.GetFieldByName === 'function' ? this.GetFieldByName(name)?.Dirty : false
                ),
            })
        );

        const refusal = ValidateWorkActivityClientMutation({
            isSaved: this.IsSaved,
            isSystemUser,
            contextUserId: user?.ID,
            preSaveOwnerUserId: (ownerField?.OldValue as string | null | undefined) ?? this.OwnerUserID,
            currentOwnerUserId: this.OwnerUserID,
            isObservedContent: Boolean(this.IsObservedContent),
            attentionStatus: this.AttentionStatus,
            attentionStatusDirty: Boolean(statusField?.Dirty),
            serverOnlyFieldStates: serverOnlyStates,
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }

        const user = this.ContextCurrentUser;
        if (!isStrictSystemUser(user)) {
            if (!user || !UUIDsEqual(this.OwnerUserID, user.ID)) {
                this.recordDenied('You can only delete your own work activity records.', 'delete');
                return false;
            }
        }

        return super.Delete(options);
    }

    private recordDenied(message: string, type: 'create' | 'update' | 'delete'): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}
