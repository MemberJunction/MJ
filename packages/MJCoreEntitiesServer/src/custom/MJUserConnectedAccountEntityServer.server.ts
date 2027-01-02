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
    LogError,
    Metadata,
    PreRunViewHook,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RunInEntityTransaction,
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJUserConnectedAccountBindingEntity,
    MJInboxAccountEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    type MJUserViewEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { PurgeWorkSurfacesForConnectedAccount } from './MJUserWorkSurfacePreferenceEntityServer.server';

/**
 * OAuth lifecycle and identity metadata fields on `MJ: User Connected Accounts` managed strictly
 * by server-side OAuth callbacks and token refresh workers (`System` context).
 */
export const SERVER_MANAGED_CONNECTED_ACCOUNT_FIELDS: readonly string[] = Object.freeze([
    'ExternalAccountID',
    'ExternalEmail',
    'DisplayName',
    'TenantID',
    'GrantedScopes',
    'ConnectedAt',
    'LastRefreshedAt',
    'ExpiresAt',
    'LastError',
    'DisconnectedAt',
]);

export interface ConnectedAccountFieldState {
    readonly Name: string;
    readonly Value: string | number | boolean | Date | null | undefined;
    readonly Dirty: boolean;
}

const HOOK_REGISTERED_KEY = '__MJ_USER_CONNECTED_ACCOUNT_READ_HOOK_REGISTERED__';
const CONNECTED_ACCOUNT_REVOKER_KEY = '__MJ_CONNECTED_ACCOUNT_PROVIDER_REVOKER__';
const PRE_PURGED_ON_DISCONNECT_ACCOUNTS = new WeakSet<MJUserConnectedAccountEntity>();

/** Plaintext access/refresh token pair passed strictly to registered upstream OAuth revocation handlers. */
export interface ConnectedAccountRevocationToken {
    readonly AccessToken?: string | null;
    readonly RefreshToken?: string | null;
}

/** Account identity subset needed to look up and revoke tokens upstream. */
export interface ConnectedAccountRevocationSubject {
    readonly ID: string;
    readonly TypeID?: string | null;
    readonly Type?: string | null;
    readonly Provider?: string | null;
}

/**
 * Callback invoked best-effort BEFORE deleting `MJ: User Connected Account Tokens` so supported
 * external providers (and metadata-driven `revokeUrl` endpoints) invalidate delegated grants alongside local purge.
 */
export type ConnectedAccountProviderRevoker = (params: {
    Provider?: string | null;
    Type?: string | null;
    TypeID?: string | null;
    Tokens: ReadonlyArray<ConnectedAccountRevocationToken>;
    MetadataProvider?: IMetadataProvider;
}) => Promise<void>;

/** Registers or clears the canonical server-side OAuth provider revocation handler used on disconnect. */
export function RegisterConnectedAccountProviderRevoker(
    revoker: ConnectedAccountProviderRevoker | null
): void {
    const store = GetGlobalObjectStore();
    if (revoker) {
        store[CONNECTED_ACCOUNT_REVOKER_KEY] = revoker;
    } else {
        delete store[CONNECTED_ACCOUNT_REVOKER_KEY];
    }
}

/** Returns the currently registered server-side OAuth provider revocation handler, if configured. */
export function GetRegisteredConnectedAccountProviderRevoker(): ConnectedAccountProviderRevoker | null {
    const store = GetGlobalObjectStore();
    const candidate = store[CONNECTED_ACCOUNT_REVOKER_KEY];
    return typeof candidate === 'function' ? (candidate as ConnectedAccountProviderRevoker) : null;
}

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
 * Returns true when `user` is operating inside an impersonation session (either stamped on
 * `UserInfo.ImpersonationContext` or active in ALS via `ImpersonationEntityPolicy`).
 * Connected accounts and their OAuth tokens are strictly off-limits to impersonation sessions.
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
 * Pure validation helper enforcing client mutation rules on `MJ: User Connected Accounts`:
 * - `System` callers may perform any lifecycle mutation.
 * - Non-`System` callers cannot forge OAuth connections on create (OAuth callback runs as `System`).
 * - Non-`System` callers updating their own row may only update `Label` or transition `Status`
 *   to `'Disconnected'`, and may never reassign `UserID`, change `TypeID`, or forge any OAuth metadata field.
 */
export function ValidateUserConnectedAccountClientMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    contextUserId: string | null | undefined;
    preSaveUserId: string | null | undefined;
    currentUserId: string | null | undefined;
    typeIdDirty: boolean;
    status: MJUserConnectedAccountEntity['Status'];
    statusDirty: boolean;
    serverManagedFieldStates: ReadonlyArray<ConnectedAccountFieldState>;
}): string | null {
    if (params.isSystemUser) {
        return null;
    }
    if (!params.contextUserId) {
        return 'Authenticated user context is required to modify a connected account.';
    }
    if (!params.isSaved) {
        return 'Connected accounts can only be created through the server-side OAuth connection flow.';
    }
    const ownerId = params.preSaveUserId ?? params.currentUserId;
    if (!ownerId || !UUIDsEqual(ownerId, params.contextUserId)) {
        return 'You can only manage your own connected accounts.';
    }
    if (params.currentUserId && !UUIDsEqual(params.currentUserId, ownerId)) {
        return 'UserID on a connected account is immutable.';
    }
    if (params.typeIdDirty) {
        return 'TypeID on a connected account is immutable.';
    }
    for (const field of params.serverManagedFieldStates) {
        if (field.Dirty) {
            return `Field '${field.Name}' on MJ: User Connected Accounts is server-managed and cannot be modified directly.`;
        }
    }
    if (params.statusDirty && params.status !== 'Disconnected') {
        return `Status transition to '${params.status}' is server-managed; users may only disconnect an account.`;
    }
    return null;
}

async function resolveStrictSystemUser(provider: IMetadataProvider, contextLabel: string): Promise<UserInfo> {
    const systemUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        null;
    if (!systemUser || !isServerSystemUser(systemUser)) {
        throw new Error(`Unable to resolve System user context to ${contextLabel}.`);
    }
    return systemUser;
}

/**
 * Unconditionally deletes all `MJ: User Connected Account Tokens` rows for a connected account
 * using strict `System` authority (never falling back to the calling user), and verifies
 * post-delete that zero token rows remain for the account.
 */
export async function PurgeConnectedAccountTokens(
    provider: IMetadataProvider,
    connectedAccountId: string
): Promise<number> {
    const systemUser = await resolveStrictSystemUser(
        provider,
        `purge connected account tokens for account ${connectedAccountId}`
    );

    const rv = RunView.FromMetadataProvider(provider);
    const filter = `UserConnectedAccountID='${EscapeSQLString(connectedAccountId)}'`;
    const lookup = await rv.RunView<MJUserConnectedAccountTokenEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
            ExtraFilter: filter,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!lookup.Success) {
        throw new Error(
            `Failed to load connected account tokens for purge on account ${connectedAccountId}: ${lookup.ErrorMessage}`
        );
    }

    let deletedCount = 0;
    for (const tokenRow of lookup.Results) {
        const deleted = await tokenRow.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete token row ${tokenRow.ID} for connected account ${connectedAccountId}: ${
                    tokenRow.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        deletedCount++;
    }

    const verify = await rv.RunView(
        {
            EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
            ExtraFilter: filter,
            ResultType: 'count_only',
        },
        systemUser
    );
    if (!verify.Success || verify.TotalRowCount !== 0) {
        throw new Error(
            `Post-purge token verification failed for connected account ${connectedAccountId} (success=${verify.Success}, remaining=${verify.TotalRowCount}).`
        );
    }
    return deletedCount;
}

/**
 * Registers the fail-closed `PreRunView` read-security hook for `MJ: User Connected Accounts`
 * so non-`System` callers can only ever read rows where `UserID = contextUser.ID`, even when
 * Native DB RLS is off or before `Metadata_Sync` runs.
 */
export function RegisterUserConnectedAccountReadSecurityHook(): void {
    const store = GetGlobalObjectStore();
    if (store[HOOK_REGISTERED_KEY]) {
        return;
    }
    store[HOOK_REGISTERED_KEY] = true;

    const hook: PreRunViewHook = (params, contextUser) => {
        if (resolveRunViewEntityName(params).toLowerCase() !== USER_CONNECTED_ACCOUNT_ENTITY_NAME.toLowerCase()) {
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
        USER_CONNECTED_ACCOUNT_ENTITY_NAME,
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
 * Purges all `MJ: User Connected Account Bindings` rows for a disconnected or identity-changed
 * account under `System` authority so revoking/reconnecting never silently revives old grants.
 */
export async function PurgeBindingsForConnectedAccount(
    provider: IMetadataProvider,
    connectedAccountId: string
): Promise<number> {
    if (!connectedAccountId) {
        return 0;
    }
    const systemUser = await resolveStrictSystemUser(
        provider,
        `purge bindings for connected account ${connectedAccountId}`
    );
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJUserConnectedAccountBindingEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
            ExtraFilter: `UserConnectedAccountID = '${EscapeSQLString(connectedAccountId)}'`,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!res.Success) {
        throw new Error(`Failed to load bindings for connected account ${connectedAccountId}: ${res.ErrorMessage}`);
    }
    let purged = 0;
    for (const binding of res.Results) {
        const deleted = await binding.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to purge binding ${binding.ID} for connected account ${connectedAccountId}: ${binding.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
        purged++;
    }
    return purged;
}

/**
 * Server-side entity subclass for `MJ: User Connected Accounts`:
 * 1. Enforces owner-only read and write access (no admin read/write bypass; `System` only).
 * 2. Prevents client forgery of server-managed OAuth fields and status transitions.
 * 3. Unconditionally deletes the child `MJ: User Connected Account Tokens` row whenever `Status`
 *    transitions to `'Disconnected'` or when the account is deleted.
 */
const connectedAccountSaveLocks = new WeakMap<IMetadataProvider, Map<string, Promise<unknown>>>();

async function withProviderConnectedAccountLock<T>(
    provider: IMetadataProvider,
    accountId: string,
    work: () => Promise<T>
): Promise<T> {
    let byId = connectedAccountSaveLocks.get(provider);
    if (!byId) {
        byId = new Map<string, Promise<unknown>>();
        connectedAccountSaveLocks.set(provider, byId);
    }
    const key = accountId.trim().toLowerCase();
    const prior = byId.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const nextTail = prior.catch(() => undefined).then(() => gate);
    byId.set(key, nextTail);
    await prior.catch(() => undefined);
    try {
        return await work();
    } finally {
        release();
        if (byId.get(key) === nextTail) {
            byId.delete(key);
        }
    }
}

@RegisterClass(BaseEntity, USER_CONNECTED_ACCOUNT_ENTITY_NAME)
export class MJUserConnectedAccountEntityServer extends MJUserConnectedAccountEntity {
    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: User Connected Accounts' has the single key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        CompositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const actor = this.ContextCurrentUser;
        if (isImpersonatedCaller(actor)) {
            this.NewRecord();
            return false;
        }
        const loaded = await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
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
        const user = this.ContextCurrentUser;
        if (isImpersonatedCaller(user)) {
            this.recordDenied(
                'Impersonated sessions cannot create or modify connected accounts.',
                this.IsSaved ? 'update' : 'create'
            );
            return false;
        }

        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Save(options);
        }

        const isSystemUser = isServerSystemUser(user);
        const userIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserID') : undefined;
        const typeIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TypeID') : undefined;
        const statusField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('Status') : undefined;
        const previousStatus = statusField?.OldValue as MJUserConnectedAccountEntity['Status'] | undefined;
        const managedStates: ConnectedAccountFieldState[] = SERVER_MANAGED_CONNECTED_ACCOUNT_FIELDS.map(name => {
            const field = typeof this.GetFieldByName === 'function' ? this.GetFieldByName(name) : undefined;
            return {
                Name: name,
                Value: field?.Value as ConnectedAccountFieldState['Value'],
                Dirty: Boolean(field?.Dirty),
            };
        });

        const refusal = ValidateUserConnectedAccountClientMutation({
            isSaved: this.IsSaved,
            isSystemUser,
            contextUserId: user?.ID,
            preSaveUserId: (userIdField?.OldValue as string | null | undefined) ?? this.UserID,
            currentUserId: this.UserID,
            typeIdDirty: Boolean(typeIdField?.Dirty),
            status: this.Status,
            statusDirty: Boolean(statusField?.Dirty),
            serverManagedFieldStates: managedStates,
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }

        const transitioningToPurgeState =
            this.IsSaved &&
            (this.Status === 'Disconnected' || this.Status === 'Revoked') &&
            Boolean(statusField?.Dirty) &&
            previousStatus !== this.Status;

        const extIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ExternalAccountID') : undefined;
        const previousExtId = typeof extIdField?.OldValue === 'string' ? extIdField.OldValue.trim() : '';
        const currentExtIdRaw = extIdField !== undefined ? extIdField.Value : this.ExternalAccountID;
        const currentExtId = typeof currentExtIdRaw === 'string' ? currentExtIdRaw.trim() : '';
        const externalIdentityChanged =
            this.IsSaved && Boolean(extIdField?.Dirty) && previousExtId.length > 0 && previousExtId !== currentExtId;

        if (transitioningToPurgeState && !PRE_PURGED_ON_DISCONNECT_ACCOUNTS.has(this)) {
            const isOwnerDisconnect = !isSystemUser && Boolean(user && UUIDsEqual(this.UserID, user.ID));
            try {
                const actingUser =
                    user ?? (await resolveStrictSystemUser(provider, `disconnecting account ${this.ID}`));
                const disconnectResult = await DisconnectUserConnectedAccounts(provider, actingUser, {
                    ConnectedAccountID: this.ID,
                    TargetAccount: this,
                    MarkUserOptedOut: isOwnerDisconnect,
                    FinalizeAccountInTransaction: async () => {
                        if (!this.DisconnectedAt) {
                            this.DisconnectedAt = new Date();
                        }
                        const saved = await super.Save(options);
                        if (!saved) {
                            throw new Error(
                                this.LatestResult?.CompleteMessage ||
                                    `Failed to persist connected account ${this.ID} transition to '${this.Status}'.`
                            );
                        }
                    },
                });
                if (!disconnectResult.Success) {
                    this.recordDenied(
                        disconnectResult.ErrorMessage ??
                            'Unable to purge connected account tokens, bindings, and followed surface data during disconnect.',
                        'update'
                    );
                    return false;
                }
                return true;
            } catch (error) {
                const msg = redactSensitiveRevocationError(error instanceof Error ? error.message : String(error));
                LogError(
                    `MJUserConnectedAccountEntityServer failed closed purging tokens/work surfaces/bindings on ${this.Status.toLowerCase()} for account ${this.ID}: ${msg}`
                );
                this.recordDenied('Unable to purge connected account tokens, bindings, and followed surface data during disconnect.', 'update');
                return false;
            }
        } else if (externalIdentityChanged) {
            const connectedAtFieldOnIdChange =
                typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ConnectedAt') : undefined;
            const shouldResetReauthOnIdChange = this.Status === 'Connected';
            try {
                const runIdChangeTx = () => RunInEntityTransaction(
                    provider as Parameters<typeof RunInEntityTransaction>[0],
                    async () => {
                        await PurgeBindingsForConnectedAccount(provider, this.ID);
                        // R4-H06: Compute monotonic ConnectedAt under row-level DB serialization inside the active transaction.
                        if (shouldResetReauthOnIdChange) {
                            await this.ensureMonotonicConnectedAtInTransaction(provider, connectedAtFieldOnIdChange);
                        }
                        const saved = await super.Save(options);
                        if (!saved) {
                            throw new Error(
                                this.LatestResult?.CompleteMessage ||
                                    `Failed to persist connected account ${this.ID} during identity change.`
                            );
                        }
                    }
                );
                if (this.ID) {
                    await withProviderConnectedAccountLock(provider, this.ID, runIdChangeTx);
                } else {
                    await runIdChangeTx();
                }
                if (shouldResetReauthOnIdChange && this.ID) {
                    await this.resetLinkedInboxAccountsAfterReauth(provider);
                }
                return true;
            } catch (error) {
                const msg = redactSensitiveRevocationError(error instanceof Error ? error.message : String(error));
                LogError(
                    `MJUserConnectedAccountEntityServer failed closed purging stale bindings on identity change for account ${this.ID}: ${msg}`
                );
                this.recordDenied('Unable to purge stale account bindings during account identity change.', 'update');
                return false;
            }
        }
        const connectedAtField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ConnectedAt') : undefined;
        const transitionedToConnected = Boolean(statusField?.Dirty && previousStatus !== 'Connected');
        const shouldResetInboxReauth =
            this.Status === 'Connected' &&
            (transitionedToConnected || Boolean(connectedAtField?.Dirty));

        if (transitioningToPurgeState && !this.DisconnectedAt) {
            this.DisconnectedAt = new Date();
        }

        // R4-H06: On every live-DB reconnect save, serialize ConnectedAt advancement under a DB row lock
        // inside RunInEntityTransaction so two concurrent saves from independently stale snapshots always
        // commit strictly monotonically increasing ConnectedAt generations!
        let saved: boolean;
        if (shouldResetInboxReauth && this.ID && provider instanceof DatabaseProviderBase) {
            saved = await withProviderConnectedAccountLock(provider, this.ID, () =>
                RunInEntityTransaction(
                    provider as Parameters<typeof RunInEntityTransaction>[0],
                    async () => {
                        await this.ensureMonotonicConnectedAtInTransaction(provider, connectedAtField);
                        return super.Save(options);
                    }
                )
            );
        } else {
            if (shouldResetInboxReauth) {
                this.ensureMonotonicConnectedAt(connectedAtField, Number.NaN);
            }
            saved = await super.Save(options);
        }
        if (saved && shouldResetInboxReauth && this.ID) {
            await this.resetLinkedInboxAccountsAfterReauth(provider);
        }
        return saved;
    }

    /**
     * Reads and row-locks the live `UserConnectedAccount.ConnectedAt` inside the caller's active
     * transaction (`UPDLOCK, ROWLOCK` / `FOR UPDATE`) before advancing `this.ConnectedAt` strictly
     * past BOTH the live committed generation and the entity's snapshot `OldValue` (`R4-H06`).
     */
    private async ensureMonotonicConnectedAtInTransaction(
        provider: IMetadataProvider,
        connectedAtField: { OldValue?: unknown; Value?: unknown; Dirty?: boolean } | undefined
    ): Promise<void> {
        let liveDbMs = Number.NaN;
        if (this.ID && provider instanceof DatabaseProviderBase) {
            const systemUser = await resolveStrictSystemUser(provider, `locking ConnectedAt generation for ${this.ID}`);
            const schema = provider.ConfigData?.MJCoreSchemaName?.trim() || '__mj';
            const isPg = provider.PlatformKey === 'postgresql';
            const sql = isPg
                ? `SELECT "ConnectedAt" FROM "${schema.replace(/"/g, '""')}"."UserConnectedAccount" WHERE "ID" = $1 FOR UPDATE`
                : `SELECT [ConnectedAt] FROM [${schema.replace(/\]/g, ']]')}].[UserConnectedAccount] WITH (UPDLOCK, ROWLOCK) WHERE [ID] = @p0`;
            const rows = await provider.ExecuteSQL<{ ConnectedAt?: Date | string | null }>(
                sql,
                [this.ID],
                { isMutation: true, description: 'Lock UserConnectedAccount ConnectedAt generation' },
                systemUser
            );
            const raw = Array.isArray(rows) ? rows[0]?.ConnectedAt : undefined;
            if (raw instanceof Date) {
                liveDbMs = raw.getTime();
            } else if (raw) {
                liveDbMs = Date.parse(String(raw));
            }
        }
        this.ensureMonotonicConnectedAt(connectedAtField, liveDbMs);
    }

    private ensureMonotonicConnectedAt(
        connectedAtField: { OldValue?: unknown; Value?: unknown; Dirty?: boolean } | undefined,
        liveDbMs: number
    ): void {
        const parseMs = (raw: unknown): number =>
            raw instanceof Date ? raw.getTime() : raw ? Date.parse(String(raw)) : Number.NaN;
        const prevMs = parseMs(connectedAtField?.OldValue);
        const curMs = parseMs(this.ConnectedAt);
        const nowMs = Date.now();
        const candidateMs = Number.isFinite(curMs) && connectedAtField?.Dirty ? curMs : nowMs;
        // Guarantee at least +2ms forward progress over both live DB and snapshot prior ConnectedAt
        // so 1ms DB truncation-safe checks always observe a strictly newer generation.
        const baselinePrevMs = Number.isFinite(liveDbMs)
            ? (Number.isFinite(prevMs) ? Math.max(liveDbMs, prevMs) : liveDbMs)
            : prevMs;
        const minNextMs = Number.isFinite(baselinePrevMs) ? baselinePrevMs + 2 : nowMs;
        const nextMs = Math.max(candidateMs, minNextMs);
        if (!Number.isFinite(curMs) || nextMs > curMs) {
            this.ConnectedAt = new Date(nextMs);
        }
    }

    private async resetLinkedInboxAccountsAfterReauth(provider: IMetadataProvider): Promise<void> {
        try {
            const systemUser = await resolveStrictSystemUser(provider, `clearing inbox reauth state for connected account ${this.ID}`);
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<MJInboxAccountEntity>(
                {
                    EntityName: 'MJ: Inbox Accounts',
                    ExtraFilter: `UserConnectedAccountID = '${EscapeSQLString(this.ID)}' AND (HealthStatus = 'Reauth Required' OR ReauthNotifiedAt IS NOT NULL OR ReauthNotificationPending = 1)`,
                    BypassCache: true,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!res.Success) {
                const safeErr = redactSensitiveRevocationError(res.ErrorMessage ?? 'unknown error');
                LogError(
                    `MJUserConnectedAccountEntityServer could not query linked Inbox accounts for connected account ${this.ID} (${safeErr}); background ReconcileReauthAccounts will reconcile via ConnectedAt generation.`
                );
                return;
            }
            if (res.Results.length === 0) {
                return;
            }
            const isLiveDb = provider instanceof DatabaseProviderBase;
            for (const inboxAccount of res.Results) {
                try {
                    if (isLiveDb) {
                        // R2-H02/H07/M16: Use guarded atomic sproc because operational columns have AllowUpdateAPI = 0
                        // and any active ProviderRetryAfterUntil cooldown must be preserved across reconnect.
                        const schema = provider.ConfigData?.MJCoreSchemaName?.trim() || '__mj';
                        const isPg = provider.PlatformKey === 'postgresql';
                        const sql = isPg
                            ? `SELECT * FROM "${schema.replace(/"/g, '""')}"."spInboxResetAccountAfterReconnect"($1, $2, $3)`
                            : `EXEC [${schema.replace(/\]/g, '\]\]')}].[spInboxResetAccountAfterReconnect] @AccountID = @p0, @ConnectedAccountID = @p1, @ExpectedEpisodeID = @p2`;
                        const rows = await provider.ExecuteSQL<{ Reset?: number | string }>(
                            sql,
                            [inboxAccount.ID, this.ID, inboxAccount.ReauthEpisodeID ?? null],
                            { isMutation: true, description: 'Inbox spInboxResetAccountAfterReconnect' },
                            systemUser
                        );
                        if (!Array.isArray(rows) || Number(rows[0]?.Reset ?? 0) !== 1) {
                            LogError(
                                `MJUserConnectedAccountEntityServer spInboxResetAccountAfterReconnect did not reset InboxAccount ${inboxAccount.ID}; background ReconcileReauthAccounts will retry.`
                            );
                        }
                    } else {
                        inboxAccount.HealthStatus = 'Healthy';
                        const readOnlyTestReset: Partial<{
                            -readonly [K in
                                | 'LastSyncError'
                                | 'ReauthNotifiedAt'
                                | 'ReauthNotificationPending'
                                | 'LastReauthEpisodeConnectedAt'
                                | 'ReauthEpisodeID'
                                | 'ReauthNotificationClaimExpiresAt'
                                | 'ConsecutiveSyncErrors'
                                | 'NextBackgroundSyncAt']: MJInboxAccountEntity[K];
                        }> = {
                            LastSyncError: null,
                            ReauthNotifiedAt: null,
                            ReauthNotificationPending: false,
                            LastReauthEpisodeConnectedAt: null,
                            ReauthEpisodeID: null,
                            ReauthNotificationClaimExpiresAt: null,
                            ConsecutiveSyncErrors: 0,
                            NextBackgroundSyncAt: null,
                        };
                        for (const [fieldKey, fieldValue] of Object.entries(readOnlyTestReset)) {
                            Object.defineProperty(inboxAccount, fieldKey, {
                                value: fieldValue,
                                writable: true,
                                configurable: true,
                                enumerable: true,
                            });
                        }
                        const updated = await inboxAccount.Save();
                        if (!updated) {
                            const safeMsg = redactSensitiveRevocationError(
                                inboxAccount.LatestResult?.CompleteMessage ?? 'unknown error'
                            );
                            LogError(
                                `MJUserConnectedAccountEntityServer failed to reset reauth state on InboxAccount ${inboxAccount.ID}: ${safeMsg}; background ReconcileReauthAccounts will retry.`
                            );
                        }
                    }
                } catch (acctErr) {
                    const safeMsg = redactSensitiveRevocationError(
                        acctErr instanceof Error ? acctErr.message : String(acctErr)
                    );
                    LogError(
                        `MJUserConnectedAccountEntityServer threw resetting reauth state on InboxAccount ${inboxAccount.ID}: ${safeMsg}; background ReconcileReauthAccounts will retry.`
                    );
                }
            }
        } catch (err) {
            const safeMsg = redactSensitiveRevocationError(
                err instanceof Error ? err.message : String(err)
            );
            LogError(
                `MJUserConnectedAccountEntityServer failed softly resetting InboxAccount reauth state for connected account ${this.ID}: ${safeMsg}; background ReconcileReauthAccounts will reconcile via ConnectedAt generation.`
            );
        }
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (isImpersonatedCaller(user)) {
            this.recordDenied('Impersonated sessions cannot delete connected accounts.', 'delete');
            return false;
        }

        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }

        const isSystemUser = isServerSystemUser(user);
        if (!isSystemUser) {
            if (!user || !UUIDsEqual(this.UserID, user.ID)) {
                this.recordDenied('You can only delete your own connected accounts.', 'delete');
                return false;
            }
        }

        if (this.IsSaved && this.ID && !PRE_PURGED_ON_DISCONNECT_ACCOUNTS.has(this)) {
            const isOwnerDelete = !isSystemUser && Boolean(user && UUIDsEqual(this.UserID, user.ID));
            try {
                const actingUser =
                    user ?? (await resolveStrictSystemUser(provider, `deleting connected account ${this.ID}`));
                const disconnectResult = await DisconnectUserConnectedAccounts(provider, actingUser, {
                    ConnectedAccountID: this.ID,
                    TargetAccount: this,
                    MarkUserOptedOut: isOwnerDelete,
                    FinalizeAccountInTransaction: async () => {
                        const deleted = await super.Delete(options);
                        if (!deleted) {
                            throw new Error(
                                this.LatestResult?.CompleteMessage ||
                                    `Failed to delete connected account ${this.ID}.`
                            );
                        }
                    },
                });
                if (!disconnectResult.Success) {
                    this.recordDenied(
                        disconnectResult.ErrorMessage ??
                            'Unable to purge connected account tokens and followed surface data before deletion.',
                        'delete'
                    );
                    return false;
                }
                return true;
            } catch (error) {
                const msg = redactSensitiveRevocationError(error instanceof Error ? error.message : String(error));
                LogError(
                    `MJUserConnectedAccountEntityServer failed closed purging tokens/work surfaces on delete for account ${this.ID}: ${msg}`
                );
                this.recordDenied('Unable to purge connected account tokens and followed surface data before deletion.', 'delete');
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

/** Input selecting connected account(s) to disconnect through {@link DisconnectUserConnectedAccounts}. */
export interface DisconnectUserConnectedAccountParams {
    readonly ConnectedAccountID?: string;
    readonly UserID?: string;
    readonly TypeID?: string;
    readonly Type?: string;
    readonly Provider?: string;
    readonly RevokeAtProvider?: ConnectedAccountProviderRevoker | null;
    /** Optional flag forwarded to downstream work-surface cleanup hooks (`#7264` integration). */
    readonly DeleteHomeThreadNotes?: boolean;
    /** Optional flag forwarded to downstream work-surface cleanup hooks (`#7264` integration). */
    readonly MarkUserOptedOut?: boolean;
    /** Optional preloaded connected-account entity instance (used by direct entity Save/Delete routing). */
    readonly TargetAccount?: MJUserConnectedAccountEntity;
    /** Optional in-transaction finalizer replacing the default Status='Disconnected' Save (used by direct entity Save/Delete). */
    readonly FinalizeAccountInTransaction?: (account: MJUserConnectedAccountEntity) => Promise<void>;
    /** Optional in-transaction hook executed right after core token/surface purge for each disconnected account. */
    readonly AfterPurgeInTransaction?: (ctx: {
        Provider: IMetadataProvider;
        SystemUser: UserInfo;
        Account: MJUserConnectedAccountEntity;
        ActingUser: UserInfo;
        IsSystemCaller: boolean;
    }) => Promise<void>;
}

/** Result returned by {@link DisconnectUserConnectedAccounts}. */
export interface DisconnectUserConnectedAccountResult {
    readonly Success: boolean;
    readonly DisconnectedCount: number;
    readonly PurgedTokenCount: number;
    readonly RevocationAttempted: boolean;
    readonly DisabledPreferences: number;
    readonly DeletedActivities: number;
    readonly RemainingActivities: number;
    readonly SubscriptionsRemoved: number;
    readonly DeletedHomeThreadNotes: number;
    readonly ErrorMessage?: string;
}

/** Reads stored access/refresh tokens for `connectedAccountId` strictly under `System` authority for best-effort revocation. */
export async function LoadConnectedAccountTokensForRevocation(
    provider: IMetadataProvider,
    connectedAccountId: string
): Promise<ConnectedAccountRevocationToken[]> {
    const systemUser = await resolveStrictSystemUser(provider, `reading tokens for revocation (${connectedAccountId})`);
    const rv = RunView.FromMetadataProvider(provider);
    const tokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
            ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(connectedAccountId)}'`,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!tokenRes.Success) {
        LogError(
            `Failed to load connected account tokens for revocation on account ${connectedAccountId}: ${redactSensitiveRevocationError(
                tokenRes.ErrorMessage ?? 'unknown error'
            )}`
        );
        return [];
    }
    const tokens: ConnectedAccountRevocationToken[] = [];
    for (const row of tokenRes.Results) {
        const parsed = SafeJSONParse<{ access_token?: string; refresh_token?: string }>(row.EncryptedTokenJSON);
        if (parsed && (parsed.access_token || parsed.refresh_token)) {
            tokens.push({
                AccessToken: parsed.access_token ?? null,
                RefreshToken: parsed.refresh_token ?? null,
            });
        }
    }
    return tokens;
}

function redactSensitiveRevocationError(raw: string): string {
    return raw
        .replace(
            /((?:access_token|refresh_token|client_secret|client_id|code_verifier|id_token|password|secret|token|code|key|api_key|apikey|client_assertion|assertion)(?:=|%3d))[^\s&"'#%]+/gi,
            '$1[REDACTED]'
        )
        .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
        .replace(
            /("(?:access_token|refresh_token|client_secret|client_id|code_verifier|id_token|password|secret|token|code|key|api_key|apikey|client_assertion|assertion)"\s*:\s*")[^"]*(")/gi,
            '$1[REDACTED]$2'
        )
        .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?\b/g, '[REDACTED_JWT]');
}

/**
 * Best-effort upstream provider token revocation shared by {@link DisconnectUserConnectedAccounts} and
 * direct {@link MJUserConnectedAccountEntityServer} disconnect `Save()` / `Delete()` transitions.
 * Never throws or blocks local vault/surface purging if the provider endpoint fails.
 */
export async function RevokeConnectedAccountTokensBestEffort(
    provider: IMetadataProvider,
    accounts: ReadonlyArray<ConnectedAccountRevocationSubject>,
    revokerOverride?: ConnectedAccountProviderRevoker | null
): Promise<boolean> {
    const revoker = revokerOverride ?? GetRegisteredConnectedAccountProviderRevoker();
    if (!revoker || accounts.length === 0) {
        return false;
    }
    let revocationAttempted = false;
    for (const account of accounts) {
        const providerOrType = account.Type?.trim() || account.Provider?.trim() || null;
        try {
            const tokens = await LoadConnectedAccountTokensForRevocation(provider, account.ID);
            if (tokens.length > 0) {
                revocationAttempted = true;
                await revoker({
                    Provider: providerOrType,
                    Type: account.Type ?? providerOrType,
                    TypeID: account.TypeID ?? null,
                    Tokens: tokens,
                    MetadataProvider: provider,
                });
            }
        } catch (error) {
            const msg = redactSensitiveRevocationError(error instanceof Error ? error.message : String(error));
            LogError(`Best-effort connected account revocation failed for ${providerOrType ?? account.TypeID ?? account.ID} (${account.ID}): ${msg}`);
        }
    }
    return revocationAttempted;
}

function buildDeniedDisconnectResult(): DisconnectUserConnectedAccountResult {
    return {
        Success: false,
        DisconnectedCount: 0,
        PurgedTokenCount: 0,
        RevocationAttempted: false,
        DisabledPreferences: 0,
        DeletedActivities: 0,
        RemainingActivities: -1,
        SubscriptionsRemoved: 0,
        DeletedHomeThreadNotes: 0,
        ErrorMessage: 'Connected account not found or access denied.',
    };
}

/**
 * Canonical single server-side connected-account disconnect operation shared across OAuth REST
 * routes and Explorer UI callers (N2):
 * 1. Verifies strict owner/System authorization (always enforcing `params.UserID` ownership and
 *    `params.TypeID` matching when supplied, even for System callers — H1).
 * 2. Reads encrypted vault tokens before opening the DB transaction and runs best-effort provider
 *    revocation through the registered {@link ConnectedAccountProviderRevoker}.
 * 3. Atomically purges all token rows and linked work-surface state via {@link PurgeConnectedAccountTokens}
 *    and {@link PurgeWorkSurfacesForConnectedAccount}, then transitions `Status = 'Disconnected'`.
 */
export async function DisconnectUserConnectedAccounts(
    provider: IMetadataProvider,
    actingUser: UserInfo | null | undefined,
    params: DisconnectUserConnectedAccountParams
): Promise<DisconnectUserConnectedAccountResult> {
    if (!actingUser?.ID?.trim()) {
        throw new Error('Authenticated user context is required to disconnect an account.');
    }
    if (isImpersonatedCaller(actingUser)) {
        throw new Error('Impersonated sessions cannot disconnect connected accounts.');
    }
    const isSystemCaller = isServerSystemUser(actingUser);
    const targetAccountId = params.ConnectedAccountID?.trim() || '';
    const targetTypeId = params.TypeID?.trim() || '';
    const targetTypeOrProvider = params.Type?.trim() || params.Provider?.trim() || '';
    const requestedUserId = params.UserID?.trim() || '';

    if (!params.TargetAccount && !targetAccountId && !targetTypeId && !targetTypeOrProvider) {
        throw new Error('Either ConnectedAccountID, TypeID, Type, or Provider must be supplied to disconnect an account.');
    }
    if (requestedUserId && !isSystemCaller && !UUIDsEqual(requestedUserId, actingUser.ID)) {
        throw new Error('You can only disconnect your own connected accounts.');
    }

    const effectiveUserId = requestedUserId || actingUser.ID.trim();
    const systemUser = await resolveStrictSystemUser(provider, 'disconnecting connected account');
    const rv = RunView.FromMetadataProvider(provider);

    let accounts: MJUserConnectedAccountEntity[] = [];
    if (params.TargetAccount) {
        const ownerMismatch =
            (!isSystemCaller && !UUIDsEqual(params.TargetAccount.UserID, actingUser.ID)) ||
            (Boolean(requestedUserId) && !UUIDsEqual(params.TargetAccount.UserID, requestedUserId));
        const typeMismatch =
            Boolean(targetTypeId) &&
            (!params.TargetAccount.TypeID || !UUIDsEqual(params.TargetAccount.TypeID, targetTypeId));
        if (ownerMismatch || typeMismatch) {
            return buildDeniedDisconnectResult();
        }
        accounts = [params.TargetAccount];
    } else if (targetAccountId) {
        const filterParts: string[] = [`ID='${EscapeSQLString(targetAccountId)}'`];
        if (requestedUserId || !isSystemCaller) {
            filterParts.push(`UserID='${EscapeSQLString(effectiveUserId)}'`);
        }
        if (targetTypeId) {
            filterParts.push(`TypeID='${EscapeSQLString(targetTypeId)}'`);
        }
        const lookup = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: filterParts.join(' AND '),
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!lookup.Success) {
            throw new Error(`Failed to load connected account '${targetAccountId}': ${lookup.ErrorMessage}`);
        }
        const match = lookup.Results[0];
        const ownerMismatch =
            !match ||
            (!isSystemCaller && !UUIDsEqual(match.UserID, actingUser.ID)) ||
            (Boolean(requestedUserId) && !UUIDsEqual(match.UserID, requestedUserId));
        const typeMismatch =
            Boolean(targetTypeId) && (!match?.TypeID || !UUIDsEqual(match.TypeID, targetTypeId));
        if (ownerMismatch || typeMismatch) {
            return buildDeniedDisconnectResult();
        }
        accounts = [match];
    } else if (targetTypeId) {
        const lookup = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(effectiveUserId)}' AND TypeID='${EscapeSQLString(targetTypeId)}'`,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!lookup.Success) {
            throw new Error(`Failed to load connected accounts for disconnect: ${lookup.ErrorMessage}`);
        }
        accounts = lookup.Results.filter(
            (acct) =>
                UUIDsEqual(acct.UserID, effectiveUserId) &&
                Boolean(acct.TypeID && UUIDsEqual(acct.TypeID, targetTypeId))
        );
    } else if (targetTypeOrProvider) {
        const lookup = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(effectiveUserId)}' AND Type='${EscapeSQLString(targetTypeOrProvider)}'`,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!lookup.Success) {
            throw new Error(`Failed to load connected accounts for disconnect: ${lookup.ErrorMessage}`);
        }
        accounts = lookup.Results.filter((acct) => UUIDsEqual(acct.UserID, effectiveUserId));
    }

    if (accounts.length === 0) {
        return {
            Success: true,
            DisconnectedCount: 0,
            PurgedTokenCount: 0,
            RevocationAttempted: false,
            DisabledPreferences: 0,
            DeletedActivities: 0,
            RemainingActivities: 0,
            SubscriptionsRemoved: 0,
            DeletedHomeThreadNotes: 0,
        };
    }

    // Best-effort upstream revocation runs BEFORE opening the database transaction so outbound
    // HTTP timeouts cannot hold database locks, and BEFORE tokens are deleted from the vault.
    const revocationAttempted = await RevokeConnectedAccountTokensBestEffort(
        provider,
        accounts,
        params.RevokeAtProvider
    );

    return await RunInEntityTransaction(
        provider as Parameters<typeof RunInEntityTransaction>[0],
        async (): Promise<DisconnectUserConnectedAccountResult> => {
            let disconnectedCount = 0;
            let purgedTokenCount = 0;
            let disabledPreferences = 0;
            let deletedActivities = 0;
            let remainingActivities = 0;
            let subscriptionsRemoved = 0;
            let deletedHomeThreadNotes = 0;

            for (const account of accounts) {
                purgedTokenCount += await PurgeConnectedAccountTokens(provider, account.ID);
                await PurgeBindingsForConnectedAccount(provider, account.ID);
                const effectiveMarkUserOptedOut =
                    params.MarkUserOptedOut !== undefined
                        ? params.MarkUserOptedOut
                        : !isSystemCaller && UUIDsEqual(account.UserID, actingUser.ID);
                const surfacePurge = await PurgeWorkSurfacesForConnectedAccount(provider, account.ID, account.UserID, {
                    DeleteHomeThreadNotes: Boolean(params.DeleteHomeThreadNotes),
                    MarkUserOptedOut: effectiveMarkUserOptedOut,
                });
                disabledPreferences += surfacePurge.DisabledPreferences;
                deletedActivities += surfacePurge.DeletedActivities;
                remainingActivities += surfacePurge.RemainingActivities;
                subscriptionsRemoved += surfacePurge.SubscriptionsRemoved;
                deletedHomeThreadNotes += surfacePurge.DeletedHomeThreadNotes;
                if (params.AfterPurgeInTransaction) {
                    await params.AfterPurgeInTransaction({
                        Provider: provider,
                        SystemUser: systemUser,
                        Account: account,
                        ActingUser: actingUser,
                        IsSystemCaller: isSystemCaller,
                    });
                }

                if (params.FinalizeAccountInTransaction) {
                    PRE_PURGED_ON_DISCONNECT_ACCOUNTS.add(account);
                    try {
                        await params.FinalizeAccountInTransaction(account);
                    } finally {
                        PRE_PURGED_ON_DISCONNECT_ACCOUNTS.delete(account);
                    }
                } else if (account.Status !== 'Disconnected') {
                    account.Status = 'Disconnected';
                    account.DisconnectedAt = account.DisconnectedAt ?? new Date();
                    account.LastError = null;
                    PRE_PURGED_ON_DISCONNECT_ACCOUNTS.add(account);
                    try {
                        const saved = await account.Save();
                        if (!saved) {
                            throw new Error(
                                `Failed to mark connected account ${account.ID} disconnected: ${
                                    account.LatestResult?.CompleteMessage ?? 'unknown error'
                                }`
                            );
                        }
                    } finally {
                        PRE_PURGED_ON_DISCONNECT_ACCOUNTS.delete(account);
                    }
                }
                disconnectedCount++;
            }

            return {
                Success: true,
                DisconnectedCount: disconnectedCount,
                PurgedTokenCount: purgedTokenCount,
                RevocationAttempted: revocationAttempted,
                DisabledPreferences: disabledPreferences,
                DeletedActivities: deletedActivities,
                RemainingActivities: remainingActivities,
                SubscriptionsRemoved: subscriptionsRemoved,
                DeletedHomeThreadNotes: deletedHomeThreadNotes,
            };
        }
    );
}
