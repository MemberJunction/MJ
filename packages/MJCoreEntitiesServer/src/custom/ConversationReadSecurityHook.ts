import {
    BaseEntity,
    GetDataHooks,
    GetSystemUserLookup,
    IMetadataProvider,
    LogError,
    Metadata,
    PostRunViewHook,
    PreRunViewHook,
    RegisterDataHook,
    RegisterEntityScopedPostRunViewHook,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { ResourcePermissionEngine, UserHoldsConversationDeleteRole, ViewInfo } from '@memberjunction/core-entities';
import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import { IsBalancedSQLFragment } from '@memberjunction/sql-parser';

/** `MJ: Resource Types.ID` for conversations. */
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

/**
 * Marks the params of this module's own reads, which the hooks leave alone. A `Symbol.for` property, so it
 * survives the `{ ...params }` copies a provider makes before running the hooks.
 */
const INTERNAL_QUERY = Symbol.for('__MJ_CONVERSATION_READ_INTERNAL_QUERY__');
/** Marks params {@link ConversationReadScopePreRunViewHook} scoped; survives `{ ...params }` copies the same way. */
const SCOPED_QUERY = Symbol.for('__MJ_CONVERSATION_READ_SCOPED_QUERY__');

type MarkedParams = RunViewParams & { [INTERNAL_QUERY]?: true; [SCOPED_QUERY]?: true };

function isInternalQuery(params: RunViewParams): boolean {
    return (params as MarkedParams)[INTERNAL_QUERY] === true;
}

function isScopedQuery(params: RunViewParams): boolean {
    return (params as MarkedParams)[SCOPED_QUERY] === true;
}

/** The entities the read check filters, by their metadata names. */
export const CONVERSATION_READ_PROTECTED_ENTITIES: readonly string[] = ['MJ: Conversations', 'MJ: Conversation Details'];

/** The column each entity's rows must carry for the read check to place them. */
const READ_CHECK_KEY_FIELD: Readonly<Record<string, string>> = {
    'MJ: Conversations': 'ID',
    'MJ: Conversation Details': 'ConversationID'
};

interface ConversationRow {
    ID?: string;
    UserID?: string | null;
}

interface ConversationDetailRow {
    ID?: string;
    ConversationID?: string | null;
}

/**
 * The entity name `params` names: `EntityName`, else the `ViewEntity`'s entity, else the entity of the stored view
 * named by `ViewID` / `ViewName`. Empty when there is none.
 */
async function resolveRawTargetEntityName(params: RunViewParams, contextUser: UserInfo): Promise<string> {
    if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
        return params.EntityName.trim();
    }
    let view = params.ViewEntity;
    if (!view && params.ViewID) {
        view = await ViewInfo.GetViewEntity(params.ViewID, contextUser);
    } else if (!view && params.ViewName) {
        view = await ViewInfo.GetViewEntityByName(params.ViewName, contextUser);
    }
    const viewEntityName = view?.Get('Entity');
    return typeof viewEntityName === 'string' ? viewEntityName.trim() : '';
}

/**
 * The metadata name of the entity `params` targets, so a differently cased name, or a run that names only a stored
 * view, is matched like the canonical name. Throws when a named view cannot be resolved.
 */
async function resolveTargetEntityName(params: RunViewParams, provider: IMetadataProvider, contextUser: UserInfo): Promise<string> {
    const raw = await resolveRawTargetEntityName(params, contextUser);
    if (!raw) {
        return '';
    }
    return provider.EntityByName?.(raw)?.Name ?? raw;
}

/** The server's metadata provider; data hooks are not handed one. */
function serverProvider(): IMetadataProvider | null {
    return Metadata.Provider ?? null; // global-provider-ok: data hooks receive no provider on this line
}

function readRowField(row: unknown, fieldName: string): unknown {
    if (!row || typeof row !== 'object') {
        return undefined;
    }
    if (row instanceof BaseEntity) {
        return row.Get(fieldName);
    }
    return (row as Record<string, unknown>)[fieldName];
}

function hasOwnOrEntityField(row: unknown, fieldName: string): boolean {
    if (!row || typeof row !== 'object') {
        return false;
    }
    return row instanceof BaseEntity || Object.prototype.hasOwnProperty.call(row, fieldName);
}

function readRowId(row: unknown, fieldName: string): string {
    return String(readRowField(row, fieldName) ?? '').trim();
}

/** The MJ system user from the lookup the server registers, or null when none is registered. */
async function systemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    return (await GetSystemUserLookup()?.(provider)) ?? null;
}

/** Whether the read check applies to `user`: named users other than the system user, outside the Developer and Integration roles. */
async function readCheckAppliesTo(user: UserInfo, provider: IMetadataProvider): Promise<boolean> {
    if (user.IsMagicLinkAnonymous || UserHoldsConversationDeleteRole(user)) {
        return false;
    }
    const system = await systemUser(provider);
    return !(system && UUIDsEqual(system.ID, user.ID));
}

/**
 * Server-side `PostRunView` data hook: a run of `MJ: Conversations` returns only the conversations `contextUser` may
 * read, and a run of `MJ: Conversation Details` only the messages of those conversations. A user may read the
 * conversations they own and the ones shared with them, directly or through a role: the conversations the
 * conversation list shows them. Applies to named users other than the system user, outside the Developer and
 * Integration roles ({@link UserHoldsConversationDeleteRole}); not to anonymous visitors.
 *
 * A check that cannot finish returns no rows and a zero count; so does a `count_only` run
 * {@link ConversationReadScopePreRunViewHook} did not scope. Never mutates `results.Results` in place (safe with frozen cache
 * entries); returns a replacement `RunViewResult` whenever rows are filtered out.
 */
export const ConversationReadPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined
): Promise<RunViewResult> => {
    if (!results?.Success || !contextUser || isInternalQuery(params)) {
        return results;
    }
    const provider = serverProvider();
    if (!provider || provider.ProviderType !== 'Database' || !(await readCheckAppliesTo(contextUser, provider))) {
        return results;
    }
    let entityName = '';
    try {
        entityName = await resolveTargetEntityName(params, provider, contextUser);
        if (!CONVERSATION_READ_PROTECTED_ENTITIES.includes(entityName)) {
            return results;
        }
        // A run the scope hook did not limit to readable rows in SQL (such as a single-record read) keeps only the
        // rows that pass the check below, and its count is never more than those rows.
        const scoped = isScopedQuery(params);
        if (!Array.isArray(results.Results) || results.Results.length === 0) {
            return scoped ? results : { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
        }
        const filtered = entityName === 'MJ: Conversations'
            ? await filterConversations(provider, contextUser, results)
            : await filterConversationDetails(provider, contextUser, results);
        if (scoped) {
            return filtered;
        }
        const kept = filtered.Results as unknown[];
        return { ...filtered, Results: kept, RowCount: kept.length, TotalRowCount: kept.length };
    } catch (error) {
        // A check that cannot finish returns no rows rather than unchecked ones.
        LogError(`ConversationReadPostRunViewHook failed on ${entityName || 'a view'}: ${error instanceof Error ? error.message : String(error)}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
};

/**
 * Server-side `PreRunView` data hook: when a run of `MJ: Conversations` or `MJ: Conversation Details` that the read
 * check applies to asks for a narrow `Fields` list, adds the column the check needs to place each row (`ID`, or
 * `ConversationID` for messages).
 */
export const ConversationReadFieldsPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined
): Promise<RunViewParams> => {
    if (!contextUser || isInternalQuery(params) || !Array.isArray(params.Fields) || params.Fields.length === 0) {
        return params;
    }
    const provider = serverProvider();
    if (!provider || provider.ProviderType !== 'Database' || !(await readCheckAppliesTo(contextUser, provider))) {
        return params;
    }
    let entityName: string;
    try {
        entityName = await resolveTargetEntityName(params, provider, contextUser);
    } catch {
        return params; // the PostRunView hook returns no rows for a view it cannot place
    }
    const keyField = READ_CHECK_KEY_FIELD[entityName];
    if (!keyField || params.Fields.some((f) => f.trim().toLowerCase() === keyField.toLowerCase())) {
        return params;
    }
    return { ...params, Fields: [...params.Fields, keyField] };
};

/** UUID literals per SQL `IN (...)` list. */
const UUID_IN_CHUNK_SIZE = 200;

/** `column IN (...)` over `ids`, split into lists of {@link UUID_IN_CHUNK_SIZE}; null when there are none. */
function chunkedUuidInClause(column: string, ids: readonly string[]): string | null {
    const unique = [...new Set(ids.map((id) => id.trim()).filter((id) => IsValidUUID(id)))];
    if (unique.length === 0) {
        return null;
    }
    const chunks: string[] = [];
    for (let i = 0; i < unique.length; i += UUID_IN_CHUNK_SIZE) {
        chunks.push(`${column} IN (${unique.slice(i, i + UUID_IN_CHUNK_SIZE).map((id) => `'${EscapeSQLString(id)}'`).join(',')})`);
    }
    return chunks.length === 1 ? chunks[0] : `(${chunks.join(' OR ')})`;
}

/** The `MJ: Conversations` base view, bracket-quoted; the PostgreSQL provider rewrites the quoting. */
function conversationsViewSQL(provider: IMetadataProvider): string {
    const entity = provider.EntityByName?.('MJ: Conversations');
    const schema = entity?.SchemaName?.trim() || '__mj';
    const view = entity?.BaseView?.trim() || 'vwConversations';
    if (!/^\w+$/.test(schema) || !/^\w+$/.test(view)) {
        throw new Error(`Unexpected schema or view name for MJ: Conversations: ${schema}.${view}`);
    }
    return `[${schema}].[${view}]`;
}

/**
 * The rows of `entityName` that `user` may read, in SQL: those of the conversations they own or that are shared
 * with them, the same rule {@link readableConversationIds} applies. Every shared ID is named.
 */
export async function BuildReadableConversationPredicate(provider: IMetadataProvider, user: UserInfo, entityName: string): Promise<string> {
    if (!IsValidUUID(user.ID)) {
        throw new Error(`Expected a user ID, got: ${user.ID}`);
    }
    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(provider, ResourcePermissionEngine) as ResourcePermissionEngine;
    await engine.Config(false, user);
    const sharedIn = chunkedUuidInClause('[ID]', engine.GetUserAvailableResources(user, CONVERSATIONS_RESOURCE_TYPE_ID).map((p) => p.ResourceRecordID));
    const own = `[UserID] = '${EscapeSQLString(user.ID)}'`;
    const readable = sharedIn ? `${own} OR ${sharedIn}` : own;
    if (entityName === 'MJ: Conversations') {
        return readable;
    }
    return `[ConversationID] IN (SELECT [ID] FROM ${conversationsViewSQL(provider)} WHERE ${readable})`;
}

/**
 * True when the provider would write a view-run audit row for this stored-view run. It does that only for a run
 * with no ExtraFilter, so a run the hook adds a predicate to keeps it with `ForceAuditLog`.
 */
function wouldAuditStoredViewRun(params: RunViewParams, provider: IMetadataProvider, entityName: string): boolean {
    const hasFilter = typeof params.ExtraFilter === 'string' && params.ExtraFilter.trim().length > 0;
    const namesView = Boolean(params.ViewID || params.ViewName || params.ViewEntity);
    return !hasFilter && namesView && Boolean(provider.EntityByName?.(entityName)?.AuditViewRuns);
}

/**
 * Server-side `PreRunView` data hook: scopes a run of `MJ: Conversations` or `MJ: Conversation Details` that the
 * read check applies to in SQL, ANDing {@link BuildReadableConversationPredicate} onto its ExtraFilter. SQL paging,
 * `count_only` and a page's `TotalRowCount` then cover exactly the rows {@link ConversationReadPostRunViewHook}
 * lets through, so every readable row is on a page the total reaches. The caller's filter stays inside its own
 * parentheses, and one that would not is refused.
 */
export const ConversationReadScopePreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined
): Promise<RunViewParams> => {
    if (!contextUser || isInternalQuery(params)) {
        return params;
    }
    const provider = serverProvider();
    if (!provider || provider.ProviderType !== 'Database' || !(await readCheckAppliesTo(contextUser, provider))) {
        return params;
    }
    let entityName: string;
    try {
        entityName = await resolveTargetEntityName(params, provider, contextUser);
    } catch {
        return params; // the PostRunView hook returns no rows for a view it cannot place
    }
    if (!CONVERSATION_READ_PROTECTED_ENTITIES.includes(entityName)) {
        return params;
    }
    const callerFilter = params.ExtraFilter ?? '';
    if (typeof callerFilter !== 'string') {
        throw new Error('Invalid ExtraFilter: expected a string');
    }
    if (callerFilter.trim().length > 0) {
        const check = IsBalancedSQLFragment(callerFilter, ClientClauseScreen.DialectFor(provider));
        if (!check.IsBalanced) {
            throw new Error(`Invalid ExtraFilter: ${check.Reason}`);
        }
    }
    const predicate = await BuildReadableConversationPredicate(provider, contextUser, entityName);
    const scoped: MarkedParams = { ...params, ExtraFilter: callerFilter.trim().length > 0 ? `(${callerFilter.trim()}) AND (${predicate})` : predicate };
    scoped[SCOPED_QUERY] = true;
    if (wouldAuditStoredViewRun(params, provider, entityName)) {
        scoped.ForceAuditLog = true;
    }
    return scoped;
};

async function filterConversations(provider: IMetadataProvider, user: UserInfo, results: RunViewResult): Promise<RunViewResult> {
    const rows = results.Results as unknown[];
    // Rows a narrow `Fields` list returned without `UserID` are checked against the stored row; one that cannot be
    // found is dropped.
    const unplacedIds = rows.filter((row) => !hasOwnOrEntityField(row, 'UserID')).map((row) => readRowId(row, 'ID')).filter(Boolean);
    const storedOwners = new Map<string, string | null>();
    for (const stored of await readByIdsAsSystemUser<ConversationRow>(provider, user, 'MJ: Conversations', ['ID', 'UserID'], unplacedIds)) {
        if (stored.ID) {
            storedOwners.set(NormalizeUUID(stored.ID), stored.UserID ?? null);
        }
    }
    const candidates: ConversationRow[] = rows.map((row) => {
        const id = readRowId(row, 'ID');
        if (!id) {
            return {};
        }
        if (hasOwnOrEntityField(row, 'UserID')) {
            return { ID: id, UserID: readRowField(row, 'UserID') as string | null };
        }
        const key = NormalizeUUID(id);
        return storedOwners.has(key) ? { ID: id, UserID: storedOwners.get(key) } : {};
    });
    const readable = await readableConversationIds(provider, user, candidates);
    const kept = rows.filter((_row, index) => {
        const id = candidates[index].ID;
        return Boolean(id && readable.has(NormalizeUUID(id)));
    });
    return withRows(results, rows.length, kept);
}

async function filterConversationDetails(provider: IMetadataProvider, user: UserInfo, results: RunViewResult): Promise<RunViewResult> {
    const rows = results.Results as unknown[];
    const unplacedDetailIds = rows.filter((row) => !hasOwnOrEntityField(row, 'ConversationID')).map((row) => readRowId(row, 'ID')).filter(Boolean);
    const conversationByDetail = new Map<string, string>();
    for (const d of await readByIdsAsSystemUser<ConversationDetailRow>(provider, user, 'MJ: Conversation Details', ['ID', 'ConversationID'], unplacedDetailIds)) {
        if (d.ID && d.ConversationID) {
            conversationByDetail.set(NormalizeUUID(d.ID), d.ConversationID);
        }
    }
    const conversationIds = rows.map((row) => {
        const direct = readRowId(row, 'ConversationID');
        return direct || conversationByDetail.get(NormalizeUUID(readRowId(row, 'ID'))) || '';
    });
    // A message is readable when its conversation is; a message whose conversation cannot be found is not.
    const parents = await readByIdsAsSystemUser<ConversationRow>(provider, user, 'MJ: Conversations', ['ID', 'UserID'], conversationIds);
    const readable = await readableConversationIds(provider, user, parents);
    const kept = rows.filter((_row, index) => Boolean(conversationIds[index] && readable.has(NormalizeUUID(conversationIds[index]))));
    return withRows(results, rows.length, kept);
}

/** `results` with only `kept`, or `results` itself when nothing was removed. */
function withRows(results: RunViewResult, originalCount: number, kept: unknown[]): RunViewResult {
    const removed = originalCount - kept.length;
    if (removed === 0) {
        return results;
    }
    return {
        ...results,
        Results: kept,
        RowCount: kept.length,
        TotalRowCount: Math.max(kept.length, (results.TotalRowCount ?? results.RowCount ?? originalCount) - removed)
    };
}

/** Normalized IDs of the conversations in `rows` that `user` owns or that are shared with them, directly or through a role. */
async function readableConversationIds(provider: IMetadataProvider, user: UserInfo, rows: readonly ConversationRow[]): Promise<Set<string>> {
    const readable = new Set<string>();
    const pending: string[] = [];
    for (const row of rows) {
        if (!row.ID) {
            continue;
        }
        if (row.UserID && UUIDsEqual(row.UserID, user.ID)) {
            readable.add(NormalizeUUID(row.ID));
        } else {
            pending.push(NormalizeUUID(row.ID));
        }
    }
    if (pending.length === 0) {
        return readable;
    }
    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(provider, ResourcePermissionEngine) as ResourcePermissionEngine;
    await engine.Config(false, user);
    const shared = new Set(engine.GetUserAvailableResources(user, CONVERSATIONS_RESOURCE_TYPE_ID).map((p) => NormalizeUUID(p.ResourceRecordID)));
    for (const id of pending) {
        if (shared.has(id)) {
            readable.add(id);
        }
    }
    return readable;
}

/** Largest number of IDs put into one internal read. */
const IDS_PER_READ = 200;

/**
 * Reads `fields` of the `entityName` rows with these IDs as the system user (falling back to `contextUser`), in
 * chunks of {@link IDS_PER_READ}, with no row cap. Throws when a read fails.
 */
async function readByIdsAsSystemUser<T>(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityName: 'MJ: Conversations' | 'MJ: Conversation Details',
    fields: string[],
    ids: readonly string[]
): Promise<T[]> {
    const unique = [...new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))];
    if (unique.length === 0) {
        return [];
    }
    const readAs = (await systemUser(provider)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const rows: T[] = [];
    for (let i = 0; i < unique.length; i += IDS_PER_READ) {
        const chunk = unique.slice(i, i + IDS_PER_READ);
        const params: MarkedParams = {
            EntityName: entityName,
            ExtraFilter: `ID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`, // pk-filter-ok: MJ core entities keyed on ID only
            Fields: fields,
            ResultType: 'simple',
            IgnoreMaxRows: true
        };
        params[INTERNAL_QUERY] = true;
        const res = await rv.RunView<T>(params, readAs);
        if (!res?.Success || !Array.isArray(res.Results)) {
            throw new Error(`could not read ${entityName}: ${res?.ErrorMessage ?? 'no result'}`);
        }
        rows.push(...res.Results);
    }
    return rows;
}

/**
 * Registers {@link ConversationReadPostRunViewHook}, scoped to {@link CONVERSATION_READ_PROTECTED_ENTITIES},
 * {@link ConversationReadFieldsPreRunViewHook} and {@link ConversationReadScopePreRunViewHook}. Safe to call more
 * than once.
 */
export function EnsureConversationReadHookRegistered(): void {
    RegisterEntityScopedPostRunViewHook(ConversationReadPostRunViewHook, CONVERSATION_READ_PROTECTED_ENTITIES);
    const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!preHooks.includes(ConversationReadFieldsPreRunViewHook)) {
        RegisterDataHook('PreRunView', ConversationReadFieldsPreRunViewHook);
    }
    if (!preHooks.includes(ConversationReadScopePreRunViewHook)) {
        RegisterDataHook('PreRunView', ConversationReadScopePreRunViewHook);
    }
}

// Registers when @memberjunction/core-entities-server is loaded.
EnsureConversationReadHookRegistered();
