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
    ImpersonationEntityPolicy,
    Metadata,
    PreRunViewHook,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    AI_AGENTS_ENTITY_NAME,
    APPLICATIONS_ENTITY_NAME,
    ComputeDirectAIAgentPermissions,
    type MJAIAgentEntity,
    type MJAIAgentPermissionEntity,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
    type MJUserViewEntity,
    ParseBindingAllowedScopesStrict,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';

const BINDING_HOOK_REGISTERED_KEY = '__MJ_USER_CONNECTED_ACCOUNT_BINDING_READ_HOOK_REGISTERED__';
/** Maximum depth when walking derived AI Agent `BaseAgentID` inheritance chains for RBAC checks. */
const MAX_AGENT_INHERITANCE_DEPTH = 5;

const BINDABLE_TARGET_ENTITY_NAMES: ReadonlySet<string> = new Set([
    AI_AGENTS_ENTITY_NAME.toLowerCase(),
    APPLICATIONS_ENTITY_NAME.toLowerCase(),
]);

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): provider is IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isServerSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    return Boolean(
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user)
    );
}

/**
 * Returns true when `user` is operating inside an impersonation session (either via
 * `UserInfo.ImpersonationContext` or via `MJServer`'s registered `ImpersonationEntityPolicy`
 * backed by `GetImpersonationSession`). Connected account bindings are strictly off-limits
 * to all impersonation sessions (`F-13`).
 */
function isImpersonatedCaller(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    return Boolean(user.ImpersonationContext) || ImpersonationEntityPolicy.Instance.IsImpersonated(user);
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

function quoteUserIdColumn(provider: DatabaseProviderBase | IMetadataProvider | null | undefined): string {
    if (provider && 'QuoteIdentifier' in provider && typeof provider.QuoteIdentifier === 'function') {
        return provider.QuoteIdentifier('UserID');
    }
    return '"UserID"';
}

/**
 * Pure validation helper for `MJ: User Connected Account Bindings`:
 * - Enforces owner-only access (non-`System` callers can only bind their own connected accounts).
 * - Enforces `UserID === parentAccountUserId` (even when `System` writes, preventing denormalized owner drift).
 * - When creating or enabling a binding, enforces active/connected parent account and enabled account type.
 * - Restricts `TargetEntityID` to allowlisted bindable entities (`MJ: AI Agents`, `MJ: Applications`) and valid target UUIDs.
 * - Enforces immutability of `UserID`, `UserConnectedAccountID`, `TargetEntityID`, and `TargetRecordID` on update.
 * - Strictly validates `AllowedScopesJSON` (no wildcards `*`, no scope whitespace, valid JSON array).
 */
export function ValidateUserConnectedAccountBindingMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    contextUserId: string | null | undefined;
    preSaveUserId: string | null | undefined;
    currentUserId: string | null | undefined;
    parentAccountUserId: string | null | undefined;
    parentAccountStatus?: MJUserConnectedAccountEntity['Status'] | null;
    accountTypeStatus?: MJUserConnectedAccountTypeEntity['Status'] | null;
    accountTypeEnabledForOrg?: boolean | null;
    isEnabled?: boolean | null;
    targetEntityName?: string | null;
    targetRecordId?: string | null;
    accountIdDirty: boolean;
    targetEntityIdDirty: boolean;
    targetRecordIdDirty: boolean;
    allowedScopesJson: string | null | undefined;
}): string | null {
    if (!params.parentAccountUserId) {
        return 'The referenced connected account does not exist.';
    }
    const ownerId = params.currentUserId;
    if (!ownerId || !UUIDsEqual(ownerId, params.parentAccountUserId)) {
        return 'Binding UserID must match the owner UserID of the referenced connected account.';
    }

    const willBeActive = !params.isSaved || params.isEnabled !== false;
    if (willBeActive) {
        if (params.parentAccountStatus !== undefined && params.parentAccountStatus !== 'Connected') {
            return `Cannot bind a connected account in status '${String(params.parentAccountStatus ?? 'unknown')}'.`;
        }
        if (params.accountTypeStatus !== undefined && params.accountTypeStatus !== 'Active') {
            return 'Cannot bind a connected account whose account type is not Active.';
        }
        if (params.accountTypeEnabledForOrg !== undefined && !params.accountTypeEnabledForOrg) {
            return 'Cannot bind a connected account whose account type is disabled for this organization.';
        }
    }

    if (params.targetEntityName !== undefined) {
        const cleanEntity = (params.targetEntityName ?? '').trim().toLowerCase();
        if (!cleanEntity || !BINDABLE_TARGET_ENTITY_NAMES.has(cleanEntity)) {
            return 'Connected account bindings may only target MJ: AI Agents or MJ: Applications.';
        }
    }
    if (params.targetRecordId !== undefined) {
        const cleanRecord = (params.targetRecordId ?? '').trim();
        if (!cleanRecord || !IsValidUUID(cleanRecord)) {
            return 'TargetRecordID must be a valid UUID referencing the target agent or application.';
        }
    }

    const parsedScopes = ParseBindingAllowedScopesStrict(params.allowedScopesJson);
    if (!parsedScopes.Valid) {
        return 'AllowedScopesJSON must be a JSON array of non-empty scope strings without wildcards or whitespace.';
    }

    if (params.isSystemUser) {
        return null;
    }
    if (!params.contextUserId) {
        return 'Authenticated user context is required to manage connected account bindings.';
    }
    const effectiveOwner = params.isSaved ? (params.preSaveUserId ?? params.currentUserId) : params.currentUserId;
    if (!effectiveOwner || !UUIDsEqual(effectiveOwner, params.contextUserId)) {
        return 'You can only manage bindings for your own connected accounts.';
    }
    if (params.isSaved) {
        if (params.preSaveUserId && !UUIDsEqual(params.currentUserId, params.preSaveUserId)) {
            return 'UserID on a connected account binding is immutable.';
        }
        if (params.accountIdDirty) {
            return 'UserConnectedAccountID on a connected account binding is immutable.';
        }
        if (params.targetEntityIdDirty || params.targetRecordIdDirty) {
            return 'Binding target (TargetEntityID / TargetRecordID) is immutable; create a new binding instead.';
        }
    }
    return null;
}

/**
 * Registers the fail-closed `PreRunView` read-security hook and single-record checker for
 * `MJ: User Connected Account Bindings` so non-`System` callers can only ever read rows where
 * `UserID = contextUser.ID`.
 */
export function RegisterUserConnectedAccountBindingReadSecurityHook(): void {
    const store = GetGlobalObjectStore();
    if (store[BINDING_HOOK_REGISTERED_KEY]) {
        return;
    }
    store[BINDING_HOOK_REGISTERED_KEY] = true;

    const hook: PreRunViewHook = (params, contextUser) => {
        if (
            resolveRunViewEntityName(params).toLowerCase() !==
            USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME.toLowerCase()
        ) {
            return params;
        }
        if (isImpersonatedCaller(contextUser)) {
            return AttachServerSecurityPredicate(params, '1 = 0');
        }
        if (isServerSystemUser(contextUser)) {
            return params;
        }
        if (!contextUser?.ID) {
            return AttachServerSecurityPredicate(params, '1 = 0');
        }
        const provider =
            (contextUser.OwningProvider as DatabaseProviderBase | IMetadataProvider | undefined) ??
            (Metadata.Provider as DatabaseProviderBase | IMetadataProvider | undefined); // global-provider-ok: fallback when UserInfo was constructed without an OwningProvider
        const col = quoteUserIdColumn(provider);
        return AttachServerSecurityPredicate(params, `${col} = '${EscapeSQLString(contextUser.ID)}'`);
    };

    RegisterDataHook('PreRunView', hook);
    RegisterEntitySingleRecordReadChecker(
        USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
        async (_provider, contextUser, _entityName, record) => {
            if (isImpersonatedCaller(contextUser)) {
                return false;
            }
            if (isServerSystemUser(contextUser)) {
                return true;
            }
            if (!contextUser?.ID) {
                return false;
            }
            const rawUserId =
                record && typeof record === 'object' && 'UserID' in record
                    ? (record as { UserID?: string | null }).UserID
                    : null;
            return typeof rawUserId === 'string' && UUIDsEqual(rawUserId, contextUser.ID);
        }
    );
}

/**
 * Server-side entity subclass for `MJ: User Connected Account Bindings`:
 * 1. Enforces owner-only read, create, update, and delete access (no admin bypass; `System` only).
 * 2. Verifies `UserID === UserConnectedAccount.UserID` against active/enabled parent records.
 * 3. Restricts polymorphic targets to `MJ: AI Agents` / `MJ: Applications` and enforces caller RBAC authorization on `TargetRecordID` (preventing IDOR).
 * 4. Guards immutable binding keys and strictly validates `AllowedScopesJSON`.
 */
@RegisterClass(BaseEntity, USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME)
export class MJUserConnectedAccountBindingEntityServer extends MJUserConnectedAccountBindingEntity {
    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: User Connected Account Bindings' has the single key ID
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
        if (isImpersonatedCaller(actor)) {
            this.NewRecord();
            return false;
        }
        if (isServerSystemUser(actor)) {
            return true;
        }
        if (!actor || !UUIDsEqual(this.UserID, actor.ID)) {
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
        if (isImpersonatedCaller(user)) {
            this.recordDenied(
                'Impersonated sessions cannot create or modify connected account bindings.',
                this.IsSaved ? 'update' : 'create'
            );
            return false;
        }
        const isSystemUser = isServerSystemUser(user);

        if (!this.IsSaved && !this.UserID && user?.ID) {
            this.UserID = user.ID;
        }
        // Normalize TargetRecordID for cross-dialect (SQL Server CI vs PostgreSQL CS) consistency.
        if (typeof this.TargetRecordID === 'string') {
            const trimmedTarget = this.TargetRecordID.trim();
            this.TargetRecordID = IsValidUUID(trimmedTarget) ? trimmedTarget.toLowerCase() : trimmedTarget;
        }

        const systemUser = await this.resolveSystemUser(provider);
        const targetEntity = provider.EntityByID(this.TargetEntityID);
        const parentContext = systemUser ? await this.loadParentAccountContext(provider, systemUser) : null;

        const userIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserID') : undefined;
        const accountIdField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserConnectedAccountID') : undefined;
        const targetEntityField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TargetEntityID') : undefined;
        const targetRecordField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TargetRecordID') : undefined;

        const refusal = ValidateUserConnectedAccountBindingMutation({
            isSaved: this.IsSaved,
            isSystemUser,
            contextUserId: user?.ID,
            preSaveUserId: (userIdField?.OldValue as string | null | undefined) ?? this.UserID,
            currentUserId: this.UserID,
            parentAccountUserId: parentContext?.Account.UserID ?? null,
            parentAccountStatus: parentContext?.Account.Status ?? null,
            accountTypeStatus: parentContext?.AccountType?.Status ?? null,
            accountTypeEnabledForOrg: parentContext?.AccountType ? Boolean(parentContext.AccountType.IsEnabledForOrg) : null,
            isEnabled: this.IsEnabled,
            targetEntityName: targetEntity?.Name ?? null,
            targetRecordId: this.TargetRecordID,
            accountIdDirty: Boolean(accountIdField?.Dirty),
            targetEntityIdDirty: Boolean(targetEntityField?.Dirty),
            targetRecordIdDirty: Boolean(targetRecordField?.Dirty),
            allowedScopesJson: this.AllowedScopesJSON,
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }

        if ((!this.IsSaved || this.IsEnabled) && systemUser && targetEntity) {
            const targetAuthorized = await this.verifyBindableTargetAuthorized(
                provider,
                systemUser,
                user,
                isSystemUser,
                targetEntity.Name,
                this.TargetRecordID
            );
            if (!targetAuthorized) {
                this.recordDenied(
                    'The target record does not exist or you do not have permission to bind it.',
                    this.IsSaved ? 'update' : 'create'
                );
                return false;
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }

        const user = this.ContextCurrentUser;
        if (isImpersonatedCaller(user)) {
            this.recordDenied('Impersonated sessions cannot delete connected account bindings.', 'delete');
            return false;
        }
        if (!isServerSystemUser(user)) {
            if (!user || !UUIDsEqual(this.UserID, user.ID)) {
                this.recordDenied('You can only delete your own connected account bindings.', 'delete');
                return false;
            }
        }

        return super.Delete(options);
    }

    private async resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            null;
        return systemUser && isServerSystemUser(systemUser) ? systemUser : null;
    }

    private async loadParentAccountContext(
        provider: IMetadataProvider,
        systemUser: UserInfo
    ): Promise<{ Account: MJUserConnectedAccountEntity; AccountType: MJUserConnectedAccountTypeEntity | null } | null> {
        if (!this.UserConnectedAccountID || !IsValidUUID(this.UserConnectedAccountID)) {
            return null;
        }
        const acct = await provider.GetEntityObject<MJUserConnectedAccountEntity>(
            USER_CONNECTED_ACCOUNT_ENTITY_NAME,
            systemUser
        );
        const loaded = await acct.Load(this.UserConnectedAccountID);
        if (!loaded) {
            return null;
        }
        let accountType: MJUserConnectedAccountTypeEntity | null = null;
        if (acct.TypeID && IsValidUUID(acct.TypeID)) {
            const rv = RunView.FromMetadataProvider(provider);
            const typeRes = await rv.RunView<MJUserConnectedAccountTypeEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
                    ExtraFilter: `ID='${EscapeSQLString(acct.TypeID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (typeRes.Success && typeRes.Results.length > 0) {
                accountType = typeRes.Results[0];
            }
        }
        return { Account: acct, AccountType: accountType };
    }

    private async verifyBindableTargetAuthorized(
        provider: IMetadataProvider,
        systemUser: UserInfo,
        callerUser: UserInfo | undefined,
        isSystemUser: boolean,
        targetEntityName: string,
        targetRecordId: string
    ): Promise<boolean> {
        const rv = RunView.FromMetadataProvider(provider);
        const safeTargetId = EscapeSQLString(targetRecordId);

        if (targetEntityName.toLowerCase() === APPLICATIONS_ENTITY_NAME.toLowerCase()) {
            const authUser = isSystemUser ? systemUser : callerUser;
            if (!authUser) {
                return false;
            }
            const appRes = await rv.RunView(
                {
                    EntityName: APPLICATIONS_ENTITY_NAME,
                    ExtraFilter: `ID='${safeTargetId}'`,
                    MaxRows: 1,
                    ResultType: 'count_only',
                },
                authUser
            );
            return appRes.Success && appRes.TotalRowCount === 1;
        }

        if (targetEntityName.toLowerCase() === AI_AGENTS_ENTITY_NAME.toLowerCase()) {
            return this.verifyAgentTargetAuthorized(rv, systemUser, callerUser, isSystemUser, targetRecordId);
        }

        return false;
    }

    private async verifyAgentTargetAuthorized(
        rv: RunView,
        systemUser: UserInfo,
        callerUser: UserInfo | undefined,
        isSystemUser: boolean,
        targetAgentId: string
    ): Promise<boolean> {
        const agentChain: MJAIAgentEntity[] = [];
        const visited = new UUIDSet();
        let currentId: string | null = targetAgentId;

        while (currentId && agentChain.length <= MAX_AGENT_INHERITANCE_DEPTH) {
            if (visited.Has(currentId) || !IsValidUUID(currentId)) {
                return false;
            }
            visited.Add(currentId);
            const agentRes = await rv.RunView<MJAIAgentEntity>(
                {
                    EntityName: AI_AGENTS_ENTITY_NAME,
                    ExtraFilter: `ID='${EscapeSQLString(currentId)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!agentRes.Success || agentRes.Results.length === 0) {
                return false;
            }
            const agent = agentRes.Results[0];
            agentChain.push(agent);
            currentId = agent.BaseAgentID ?? null;
        }

        // Reject cycles or excessively deep inheritance chains
        if (currentId !== null) {
            return false;
        }

        const leafAgent = agentChain[0];
        if (!leafAgent || leafAgent.Status !== 'Active') {
            return false;
        }
        if (isSystemUser) {
            return true;
        }
        if (!callerUser) {
            return false;
        }

        const agentIdsFilter = agentChain.map((a) => `'${EscapeSQLString(a.ID)}'`).join(',');
        const permRes = await rv.RunView<MJAIAgentPermissionEntity>(
            {
                EntityName: 'MJ: AI Agent Permissions',
                ExtraFilter: `AgentID IN (${agentIdsFilter})`,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!permRes.Success) {
            return false;
        }

        const userRoleIds = new UUIDSet(callerUser.UserRoles?.map((ur) => ur.RoleID) ?? []);
        const direct = ComputeDirectAIAgentPermissions(leafAgent, permRes.Results, callerUser, userRoleIds);
        if (!direct.canView) {
            return false;
        }

        if (direct.canRun) {
            for (let i = 1; i < agentChain.length; i++) {
                const ancestorPerms = ComputeDirectAIAgentPermissions(agentChain[i], permRes.Results, callerUser, userRoleIds);
                if (!ancestorPerms.canRun) {
                    return false;
                }
            }
        }
        return direct.canRun || direct.isOwner || direct.canEdit;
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
