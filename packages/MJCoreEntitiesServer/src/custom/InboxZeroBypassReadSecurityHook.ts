/**
 * @fileoverview Zero-Bypass Inbox Owner-Isolation Read Security Guard.
 *
 * Registered automatically when `@memberjunction/core-entities-server` loads so EVERY MJAPI host
 * (whether or not `@memberjunction/inbox-server` is explicitly imported) enforces strict per-user
 * owner isolation across ALL four inherently user-private Unified Inbox entities:
 * - `MJ: Inbox Messages`
 * - `MJ: Inbox Threads`
 * - `MJ: Inbox Accounts`
 * - `MJ: Inbox Entity Links`
 *
 * Security guarantees:
 * 1. Zero role bypass: EVERY non-System principal — including `Owner`, `Developer`, `Integration`,
 *    and any custom role with `CanRead = 1, ReadRLSFilterID = NULL` — is strictly scoped to their
 *    own rows across `RunView`, `RunViews`, `EntitySearchProvider`, `FullTextSearchProvider`,
 *    `SearchEngine.admitOwnRows`, GraphQL single-record queries, and `BaseEntity.Load` / `InnerLoad`.
 * 2. Fail closed everywhere: missing `contextUser`, missing `SystemUser`, or any authoritative
 *    ownership / Org-Shared lookup failure returns empty results / `false` (never admits unverified rows).
 * 3. `MJ: Inbox Accounts` matches declarative `UI: Own or Shared Inbox Accounts` (`OwnerUserID = user.ID`);
 *    Org Shared accounts and their threads/messages are served strictly through grant-checked server
 *    operations executing as the verified `System` user.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    AgentExecutionContext,
    AttachServerSecurityPredicate,
    BaseEntity,
    DatabaseProviderBase,
    GetDataHooks,
    Metadata,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
    RunView,
    WellKnownUserSource,
    type IEntityDataProvider,
    type IMetadataProvider,
    type PostRunViewHook,
    type PreRunViewHook,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';

/** The four inherently user-private Unified Inbox entities protected by zero-bypass owner isolation. */
export const INBOX_ZERO_BYPASS_RLS_ENTITIES = Object.freeze([
    'MJ: Inbox Messages',
    'MJ: Inbox Threads',
    'MJ: Inbox Accounts',
    'MJ: Inbox Entity Links',
] as const);

export type InboxZeroBypassRlsEntityName = (typeof INBOX_ZERO_BYPASS_RLS_ENTITIES)[number];

const PROTECTED_ENTITY_MAP_LOWER = new Map<string, InboxZeroBypassRlsEntityName>(
    INBOX_ZERO_BYPASS_RLS_ENTITIES.map((name) => [name.toLowerCase(), name]),
);

const GUARD_REGISTERED_KEY = '__MJ_INBOX_ZERO_BYPASS_RLS_GUARD_REGISTERED__';
const PRE_RUNVIEW_STATE_MAP_KEY = '__MJ_INBOX_ZERO_BYPASS_PRE_RUNVIEW_STATE__';
const FALLBACK_PRE_RUNVIEW_STATE_MAP = new WeakMap<RunViewParams, StoredZeroBypassDecision>();

interface StoredZeroBypassDecision {
    readonly EntityName: InboxZeroBypassRlsEntityName;
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider | null;
    readonly SqlPredicateApplied: boolean;
}

interface OwnershipRowRecord {
    readonly OwnerID: string | null;
    readonly AccountID: string | null;
}

function getPreRunViewStateMap(): WeakMap<RunViewParams, StoredZeroBypassDecision> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[PRE_RUNVIEW_STATE_MAP_KEY];
        if (existing instanceof WeakMap) {
            return existing as WeakMap<RunViewParams, StoredZeroBypassDecision>;
        }
        const created = new WeakMap<RunViewParams, StoredZeroBypassDecision>();
        store[PRE_RUNVIEW_STATE_MAP_KEY] = created;
        return created;
    }
    return FALLBACK_PRE_RUNVIEW_STATE_MAP;
}

/** Returns the canonical protected entity name if `entityName` is a zero-bypass Inbox entity. */
export function MatchZeroBypassInboxEntityName(
    entityName: string | null | undefined,
): InboxZeroBypassRlsEntityName | null {
    if (typeof entityName !== 'string') {
        return null;
    }
    return PROTECTED_ENTITY_MAP_LOWER.get(entityName.trim().toLowerCase()) ?? null;
}

function isVerifiedSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const sysId = UserCache.Instance?.GetSystemUser?.()?.ID;
    return Boolean((sysId && UUIDsEqual(user.ID, sysId)) || WellKnownUserSource.Instance.IsSystemUser(user));
}

function isMetadataProvider(
    candidate: IEntityDataProvider | IMetadataProvider | null | undefined,
): candidate is IMetadataProvider {
    return Boolean(
        candidate &&
            typeof candidate === 'object' &&
            ('EntityByName' in candidate || 'Entities' in candidate || 'ProviderType' in candidate),
    );
}

function resolveMetadataProvider(
    explicitProvider: IEntityDataProvider | IMetadataProvider | null | undefined,
    user: UserInfo | null | undefined,
): IMetadataProvider | null {
    if (isMetadataProvider(explicitProvider)) {
        return explicitProvider;
    }
    if (isMetadataProvider(user?.OwningProvider)) {
        return user.OwningProvider;
    }
    const globalMd = Metadata.Provider; // global-provider-ok: fallback when hook or entity has no bound provider
    return isMetadataProvider(globalMd) ? globalMd : null;
}

function ownerColumnForEntity(entityName: InboxZeroBypassRlsEntityName): 'OwnerUserID' | 'ResolvedForUserID' {
    return entityName === 'MJ: Inbox Entity Links' ? 'ResolvedForUserID' : 'OwnerUserID';
}

function extractStringField(row: unknown, fieldName: string): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof BaseEntity) {
        const field = row.GetFieldByName(fieldName);
        return typeof field?.Value === 'string' && field.Value.trim().length > 0 ? field.Value.trim() : null;
    }
    const rec = row as Record<string, unknown>;
    const direct = rec[fieldName];
    if (typeof direct === 'string' && direct.trim().length > 0) {
        return direct.trim();
    }
    const lower = fieldName.toLowerCase();
    for (const [k, v] of Object.entries(rec)) {
        if (k.trim().toLowerCase() === lower && typeof v === 'string' && v.trim().length > 0) {
            return v.trim();
        }
    }
    return null;
}

function hasFieldKey(row: unknown, fieldName: string): boolean {
    if (!row || typeof row !== 'object') {
        return false;
    }
    if (row instanceof BaseEntity) {
        const field = row.GetFieldByName(fieldName);
        return Boolean(field && !field.NotLoaded);
    }
    const rec = row as Record<string, unknown>;
    if (fieldName in rec) {
        return true;
    }
    const lower = fieldName.toLowerCase();
    return Object.keys(rec).some((k) => k.trim().toLowerCase() === lower);
}

function clearEntityFieldsFailClosed(entity: BaseEntity): void {
    const fields = entity.Fields;
    if (!Array.isArray(fields)) {
        return;
    }
    for (const field of fields) {
        if (typeof field.ResetForInPlaceHydration === 'function') {
            field.ResetForInPlaceHydration();
        } else {
            field.Value = null;
        }
    }
}

/**
 * Builds the unbypassable SQL owner-isolation predicate attached in `PreRunView`:
 * - `MJ: Inbox Accounts`: mirrors declarative `UI: Own or Shared Inbox Accounts` (`OwnerUserID = user.ID`;
 *   Org Shared accounts are served strictly through grant-checked server operations as `SystemUser`).
 * - `MJ: Inbox Entity Links`: mirrors `UI: Own Inbox Entity Links` (`ResolvedForUserID = user.ID`).
 * - `MJ: Inbox Messages` & `MJ: Inbox Threads`: mirrors `UI: Own Non-Shared Inbox Rows` using a
 *   correlation-free `NOT IN (SELECT a.ID ... AND a.ID IS NOT NULL)` clause immune to inner-column shadowing.
 */
function buildZeroBypassSqlPredicate(
    entityName: InboxZeroBypassRlsEntityName,
    provider: DatabaseProviderBase,
    user: UserInfo,
): string {
    const safeUserId = EscapeSQLString(user.ID);
    const ownerCol = provider.QuoteIdentifier(ownerColumnForEntity(entityName));

    if (entityName === 'MJ: Inbox Accounts' || entityName === 'MJ: Inbox Entity Links') {
        return `(${ownerCol} = '${safeUserId}')`;
    }

    const accountsEntity = provider.EntityByName('MJ: Inbox Accounts');
    if (!accountsEntity?.SchemaName || !accountsEntity?.BaseTable) {
        // Cannot verify Org Shared exclusion without MJ: Inbox Accounts metadata -> fail closed.
        return '(1 = 0)';
    }
    const acctTable = `${provider.QuoteIdentifier(accountsEntity.SchemaName)}.${provider.QuoteIdentifier(accountsEntity.BaseTable)}`;
    const idCol = provider.QuoteIdentifier('ID');
    const accountIdCol = provider.QuoteIdentifier('AccountID');
    const scopeCol = provider.QuoteIdentifier('AccountScope');
    return (
        `(${ownerCol} = '${safeUserId}' AND (${accountIdCol} IS NULL OR ${accountIdCol} NOT IN ` +
        `(SELECT a.${idCol} FROM ${acctTable} a WHERE a.${scopeCol} = 'Org Shared' AND a.${idCol} IS NOT NULL)))`
    );
}

function providerSupportsRunView(provider: IMetadataProvider | null): provider is IMetadataProvider {
    if (!provider) {
        return false;
    }
    return (
        ('InternalRunView' in provider &&
            typeof (provider as { InternalRunView?: unknown }).InternalRunView === 'function') ||
        ('RunView' in provider && typeof (provider as { RunView?: unknown }).RunView === 'function')
    );
}

async function resolveVerifiedSystemUser(provider: IMetadataProvider | null): Promise<UserInfo | null> {
    const cached = UserCache.Instance?.GetSystemUser?.();
    if (cached) {
        return cached;
    }
    if (!provider) {
        return null;
    }
    return WellKnownUserSource.Instance.GetSystemUser(provider);
}

/**
 * Authoritatively resolves owner/account columns for projected rows that omitted `OwnerUserID` or
 * `ResolvedForUserID` (for example `Fields: ['ID']` queries from `SearchEngine.admitOwnRows`).
 * Returns `{ Ok: false }` on ANY error or missing SystemUser so callers fail closed.
 */
async function lookupRowOwnershipBatch(
    provider: IMetadataProvider | null,
    entityName: InboxZeroBypassRlsEntityName,
    rowIds: readonly string[],
): Promise<{ Ok: boolean; Rows: Map<string, OwnershipRowRecord> }> {
    const rows = new Map<string, OwnershipRowRecord>();
    if (rowIds.length === 0) {
        return { Ok: true, Rows: rows };
    }
    const sysUser = await resolveVerifiedSystemUser(provider);
    if (!sysUser || !provider || !providerSupportsRunView(provider) || !provider.EntityByName(entityName)) {
        return { Ok: false, Rows: rows };
    }
    const ownerCol = ownerColumnForEntity(entityName);
    const needsAccount = entityName === 'MJ: Inbox Messages' || entityName === 'MJ: Inbox Threads';
    const fields = needsAccount ? ['ID', ownerCol, 'AccountID'] : ['ID', ownerCol];
    const inList = rowIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');

    try {
        return await AgentExecutionContext.Instance.RunWithoutAgent(async () => {
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<Record<string, unknown>>(
                {
                    EntityName: entityName,
                    ExtraFilter: `ID IN (${inList})`, // pk-filter-ok: entityName is restricted to InboxZeroBypassRlsEntityName (MJ core Inbox tables whose PK is ID)
                    Fields: fields,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                sysUser,
            );
            if (!res.Success || !Array.isArray(res.Results)) {
                return { Ok: false, Rows: rows };
            }
            for (const r of res.Results) {
                const id = extractStringField(r, 'ID');
                if (!id) continue;
                rows.set(id.toLowerCase(), {
                    OwnerID: extractStringField(r, ownerCol),
                    AccountID: needsAccount ? extractStringField(r, 'AccountID') : null,
                });
            }
            return { Ok: true, Rows: rows };
        });
    } catch {
        return { Ok: false, Rows: rows };
    }
}

/**
 * Authoritatively checks which of `accountIds` are forbidden (`AccountScope = 'Org Shared'` or
 * unverifiable). Uses `SystemUser` when available; if `SystemUser` is unavailable (e.g., isolated
 * in-memory test providers without a hydrated `UserCache`), requires affirmative proof from `MJ: Inbox Accounts`
 * as `caller` that every referenced account exists, is owned by `caller`, and is not `'Org Shared'`.
 * Returns `{ Ok: false }` on ANY lookup failure so callers fail closed.
 */
async function resolveOrgSharedAccountIds(
    provider: IMetadataProvider | null,
    accountIds: readonly string[],
    caller?: UserInfo | null,
): Promise<{ Ok: boolean; OrgSharedIDs: Set<string> }> {
    const orgShared = new Set<string>();
    const unique = Array.from(new Set(accountIds.map((id) => id.trim()).filter(Boolean)));
    if (unique.length === 0) {
        return { Ok: true, OrgSharedIDs: orgShared };
    }
    if (!provider || !providerSupportsRunView(provider) || !provider.EntityByName('MJ: Inbox Accounts')) {
        return { Ok: false, OrgSharedIDs: orgShared };
    }
    const sysUser = await resolveVerifiedSystemUser(provider);
    const inList = unique.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    if (sysUser) {
        try {
            return await AgentExecutionContext.Instance.RunWithoutAgent(async () => {
                const rv = RunView.FromMetadataProvider(provider);
                const res = await rv.RunView<{ ID?: string; AccountScope?: string }>(
                    {
                        EntityName: 'MJ: Inbox Accounts',
                        ExtraFilter: `ID IN (${inList}) AND AccountScope = 'Org Shared'`,
                        Fields: ['ID', 'AccountScope'],
                        BypassCache: true,
                        ResultType: 'simple',
                    },
                    sysUser,
                );
                if (!res.Success || !Array.isArray(res.Results)) {
                    return { Ok: false, OrgSharedIDs: orgShared };
                }
                for (const r of res.Results) {
                    if (r.ID && r.AccountScope === 'Org Shared') {
                        orgShared.add(r.ID.trim().toLowerCase());
                    }
                }
                return { Ok: true, OrgSharedIDs: orgShared };
            });
        } catch {
            return { Ok: false, OrgSharedIDs: orgShared };
        }
    }

    if (!caller?.ID) {
        return { Ok: false, OrgSharedIDs: orgShared };
    }
    try {
        return await AgentExecutionContext.Instance.RunWithoutAgent(async () => {
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<{ ID?: string; OwnerUserID?: string; AccountScope?: string }>(
                {
                    EntityName: 'MJ: Inbox Accounts',
                    ExtraFilter: `ID IN (${inList})`,
                    Fields: ['ID', 'OwnerUserID', 'AccountScope'],
                    BypassCache: true,
                    ResultType: 'simple',
                },
                caller,
            );
            if (!res.Success || !Array.isArray(res.Results)) {
                return { Ok: false, OrgSharedIDs: orgShared };
            }
            const verifiedPersonal = new Set<string>();
            for (const r of res.Results) {
                if (
                    r.ID &&
                    r.OwnerUserID &&
                    UUIDsEqual(r.OwnerUserID, caller.ID) &&
                    r.AccountScope !== 'Org Shared'
                ) {
                    verifiedPersonal.add(r.ID.trim().toLowerCase());
                }
            }
            for (const id of unique) {
                if (!verifiedPersonal.has(id.toLowerCase())) {
                    orgShared.add(id.toLowerCase());
                }
            }
            return { Ok: true, OrgSharedIDs: orgShared };
        });
    } catch {
        return { Ok: false, OrgSharedIDs: orgShared };
    }
}

/**
 * Evaluates whether a single loaded Inbox record is readable by `user` under Zero-Bypass RLS.
 * Only the verified internal `System` user is exempt; every other principal (including `Owner`,
 * `Developer`, `Integration`, and custom roles) must own the row and pass Org-Shared verification.
 * Fails closed when `user` is absent or Org-Shared verification fails.
 */
export async function CanPrincipalReadPrivateInboxRecord(
    entityName: InboxZeroBypassRlsEntityName,
    record: unknown,
    user: UserInfo | null | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<boolean> {
    if (isVerifiedSystemUser(user)) {
        return true;
    }
    if (!user?.ID || user.IsActive === false) {
        return false;
    }
    const ownerCol = ownerColumnForEntity(entityName);
    const ownerId = extractStringField(record, ownerCol);
    if (!ownerId || !UUIDsEqual(ownerId, user.ID)) {
        return false;
    }
    if (entityName === 'MJ: Inbox Messages' || entityName === 'MJ: Inbox Threads') {
        const scope = extractStringField(record, 'AccountScope');
        if (scope === 'Org Shared') {
            return false;
        }
        const accountId = extractStringField(record, 'AccountID');
        if (accountId) {
            const resolvedProvider = resolveMetadataProvider(provider, user);
            const orgCheck = await resolveOrgSharedAccountIds(resolvedProvider, [accountId], user);
            if (!orgCheck.Ok || orgCheck.OrgSharedIDs.has(accountId.toLowerCase())) {
                return false;
            }
        }
    }
    return true;
}

/**
 * Direct-load Zero-Bypass owner-isolation guard wired into `InnerLoad` on the 4 private Inbox
 * server entity subclasses. Fails closed (clears entity fields and returns `false`) whenever
 * `ContextCurrentUser` is missing or a non-System principal attempts to load another user's row.
 */
export async function EnforceInboxZeroBypassDirectLoad(
    entity: BaseEntity,
    entityName: InboxZeroBypassRlsEntityName,
    loadFn: () => Promise<boolean>,
): Promise<boolean> {
    const actor = entity.ContextCurrentUser;
    if (isVerifiedSystemUser(actor)) {
        return loadFn();
    }
    if (!actor) {
        clearEntityFieldsFailClosed(entity);
        return false;
    }
    const loaded = await loadFn();
    if (!loaded) {
        return false;
    }
    const allowed = await CanPrincipalReadPrivateInboxRecord(
        entityName,
        entity,
        actor,
        resolveMetadataProvider(entity.ProviderToUse, actor),
    );
    if (!allowed) {
        clearEntityFieldsFailClosed(entity);
        return false;
    }
    return true;
}

/**
 * `PreRunView` hook enforcing Zero-Bypass owner-isolation predicates on every non-System query
 * targeting `MJ: Inbox Messages`, `MJ: Inbox Threads`, `MJ: Inbox Accounts`, or
 * `MJ: Inbox Entity Links` (covering `RunView`, `RunViews`, `EntitySearchProvider`,
 * `FullTextSearchProvider`, and `SearchEngine.admitOwnRows`).
 */
export const InboxZeroBypassPreRunViewHook: PreRunViewHook = async (params, contextUser, provider) => {
    const entityName = MatchZeroBypassInboxEntityName(params.EntityName);
    if (!entityName || isVerifiedSystemUser(contextUser)) {
        return params;
    }
    const resolvedProvider = resolveMetadataProvider(provider, contextUser);
    if (!contextUser || !contextUser.ID || contextUser.IsActive === false) {
        if (resolvedProvider instanceof DatabaseProviderBase) {
            return AttachServerSecurityPredicate(params, '(1 = 0)');
        }
        return params;
    }

    let nextParams = params;
    let sqlPredicateApplied = false;
    if (resolvedProvider instanceof DatabaseProviderBase) {
        const predicate = buildZeroBypassSqlPredicate(entityName, resolvedProvider, contextUser);
        nextParams = AttachServerSecurityPredicate(params, predicate);
        sqlPredicateApplied = true;
    }
    const decision: StoredZeroBypassDecision = {
        EntityName: entityName,
        User: contextUser,
        Provider: resolvedProvider,
        SqlPredicateApplied: sqlPredicateApplied,
    };
    const map = getPreRunViewStateMap();
    map.set(params, decision);
    if (nextParams !== params) {
        map.set(nextParams, decision);
    }
    return nextParams;
};

/**
 * Defense-in-depth `PostRunView` hook verifying every returned row belongs strictly to the live
 * `contextUser` — failing closed on missing `contextUser`, stale WeakMap state, unverified
 * ownership lookups, or Org-Shared verification failures.
 */
export const InboxZeroBypassPostRunViewHook: PostRunViewHook = async (params, results, contextUser, provider) => {
    const entityName = MatchZeroBypassInboxEntityName(params.EntityName);
    if (!entityName || !results?.Success || !Array.isArray(results.Results) || results.Results.length === 0) {
        return results;
    }
    const stateMap = getPreRunViewStateMap();
    const decision = stateMap.get(params);
    stateMap.delete(params);

    if (isVerifiedSystemUser(contextUser)) {
        return results;
    }
    // Always bind to live contextUser; fail closed when absent or inactive (never fall back to stale state).
    if (!contextUser || !contextUser.ID || contextUser.IsActive === false) {
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }

    const decisionMatchesCaller = Boolean(decision && UUIDsEqual(decision.User.ID, contextUser.ID));
    const resolvedProvider =
        (decisionMatchesCaller ? decision?.Provider : null) ?? resolveMetadataProvider(provider, contextUser);
    const ownerCol = ownerColumnForEntity(entityName);
    const sqlPredicateApplied = decisionMatchesCaller && decision?.SqlPredicateApplied === true;

    const missingOwnerRowIds = collectRowIdsMissingOwner(results.Results, ownerCol);
    const needsOwnershipLookup = !sqlPredicateApplied && missingOwnerRowIds.length > 0;
    const ownershipLookup = needsOwnershipLookup
        ? await lookupRowOwnershipBatch(resolvedProvider, entityName, missingOwnerRowIds)
        : { Ok: true, Rows: new Map<string, OwnershipRowRecord>() };
    if (!ownershipLookup.Ok) {
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }

    const needsOrgSharedCheck =
        !sqlPredicateApplied && (entityName === 'MJ: Inbox Messages' || entityName === 'MJ: Inbox Threads');
    const orgSharedLookup = needsOrgSharedCheck
        ? await resolveOrgSharedAccountIds(
              resolvedProvider,
              collectRowAccountIds(results.Results, ownershipLookup.Rows),
              contextUser,
          )
        : { Ok: true, OrgSharedIDs: new Set<string>() };
    if (!orgSharedLookup.Ok) {
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }

    const filtered = results.Results.filter((row) =>
        isRowOwnedByCaller(
            row,
            entityName,
            ownerCol,
            contextUser.ID,
            sqlPredicateApplied,
            ownershipLookup.Rows,
            orgSharedLookup.OrgSharedIDs,
        ),
    );

    if (filtered.length === results.Results.length) {
        return results;
    }
    return {
        ...results,
        Results: filtered,
        RowCount: filtered.length,
        TotalRowCount: Math.min(results.TotalRowCount ?? filtered.length, filtered.length),
    };
};

function collectRowIdsMissingOwner(rows: readonly unknown[], ownerCol: string): string[] {
    const ids: string[] = [];
    for (const row of rows) {
        if (!hasFieldKey(row, ownerCol)) {
            const id = extractStringField(row, 'ID');
            if (id) {
                ids.push(id);
            }
        }
    }
    return ids;
}

function collectRowAccountIds(
    rows: readonly unknown[],
    resolvedOwnership: ReadonlyMap<string, OwnershipRowRecord>,
): string[] {
    const acctIds: string[] = [];
    for (const row of rows) {
        const direct = extractStringField(row, 'AccountID');
        if (direct) {
            acctIds.push(direct);
            continue;
        }
        const id = extractStringField(row, 'ID');
        const resolved = id ? resolvedOwnership.get(id.toLowerCase()) : undefined;
        if (resolved?.AccountID) {
            acctIds.push(resolved.AccountID);
        }
    }
    return acctIds;
}

function isRowOwnedByCaller(
    row: unknown,
    entityName: InboxZeroBypassRlsEntityName,
    ownerCol: string,
    callerUserId: string,
    sqlPredicateApplied: boolean,
    resolvedOwnership: ReadonlyMap<string, OwnershipRowRecord>,
    orgSharedAccounts: ReadonlySet<string>,
): boolean {
    const directOwner = extractStringField(row, ownerCol);
    if (directOwner) {
        if (!UUIDsEqual(directOwner, callerUserId)) {
            return false;
        }
    } else if (hasFieldKey(row, ownerCol)) {
        // Owner column was explicitly projected and is null/blank -> fail closed.
        return false;
    } else if (!sqlPredicateApplied) {
        const rowId = extractStringField(row, 'ID');
        const lookedUp = rowId ? resolvedOwnership.get(rowId.toLowerCase()) : undefined;
        if (!lookedUp || !lookedUp.OwnerID || !UUIDsEqual(lookedUp.OwnerID, callerUserId)) {
            // Row lacked owner column and could not be verified via authoritative lookup -> fail closed.
            return false;
        }
    }

    if (entityName === 'MJ: Inbox Messages' || entityName === 'MJ: Inbox Threads') {
        const directScope = extractStringField(row, 'AccountScope');
        if (directScope === 'Org Shared') {
            return false;
        }
        const rowId = extractStringField(row, 'ID');
        const acctId =
            extractStringField(row, 'AccountID') ??
            (rowId ? resolvedOwnership.get(rowId.toLowerCase())?.AccountID ?? null : null);
        if (acctId && orgSharedAccounts.has(acctId.toLowerCase())) {
            return false;
        }
    }
    return true;
}

/**
 * Idempotently registers Zero-Bypass Inbox owner-isolation hooks (`PreRunView`, `PostRunView`,
 * `RegisterPostRunViewProtectedEntity`, and `RegisterEntitySingleRecordReadChecker`) across all
 * four private Inbox entities.
 */
export function RegisterInboxZeroBypassRlsGuard(): void {
    const store = GetGlobalObjectStore();
    if (store?.[GUARD_REGISTERED_KEY]) {
        return;
    }
    if (store) {
        store[GUARD_REGISTERED_KEY] = true;
    }

    const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!preHooks.includes(InboxZeroBypassPreRunViewHook)) {
        RegisterDataHook('PreRunView', InboxZeroBypassPreRunViewHook);
    }
    const postHooks = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!postHooks.includes(InboxZeroBypassPostRunViewHook)) {
        RegisterDataHook('PostRunView', InboxZeroBypassPostRunViewHook);
    }

    for (const entityName of INBOX_ZERO_BYPASS_RLS_ENTITIES) {
        RegisterPostRunViewProtectedEntity(entityName);
        RegisterEntitySingleRecordReadChecker(entityName, async (provider, contextUser, _target, record) =>
            CanPrincipalReadPrivateInboxRecord(entityName, record, contextUser, provider),
        );
    }
}

// Auto-register when @memberjunction/core-entities-server loads so every MJAPI host is protected.
RegisterInboxZeroBypassRlsGuard();
