import {
    BaseEntity,
    GetDataHooks,
    IMetadataProvider,
    LogError,
    Metadata,
    PostRunViewHook,
    PreRunViewHook,
    RegisterDataHook,
    RegisterPostRunViewProtectedEntity,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    AnchoredConversationCandidate,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    FilterAnchoredConversationsForUser,
    IsInheritingFolderAccess,
    ResourcePermissionEngine,
    UserHoldsConversationDeleteRole,
    ViewInfo,
    type MJConversationEntity,
    type MJProjectEntity
} from '@memberjunction/core-entities';
import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import { IsBalancedSQLFragment } from '@memberjunction/sql-parser';
import {
    AndFilter,
    BuildCandidatePredicate,
    BuildConversationReadScope,
    BuildDirectPredicate,
    BuildExactPredicate,
    NO_ROWS_PREDICATE,
    GetAnchoredScopeState,
    IsInternalAnchoredQuery,
    MarkInternalAnchoredQuery,
    PickCallerScope,
    ScanCheckedConversations,
    SetAnchoredScopeState,
    type AnchoredScopeKind,
    type AnchoredScopeState,
    type CheckedConversationScan,
    type ConversationReadScope,
    type EntityAccess,
    type ReadableConversationCheck
} from './AnchoredConversationReadScope';

/** `MJ: Resource Types.ID` for `MJ: Projects` (conversation folders). */
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';

interface ConversationRowProjection {
    ID?: string;
    UserID?: string | null;
    ProjectID?: string | null;
    AdditionalData?: string | null;
    LinkedEntityID?: string | null;
    LinkedRecordID?: string | null;
    AnchorType?: MJConversationEntity['AnchorType'];
    AnchorKey?: string | null;
    AnchorMetadata?: string | null;
    AnchorMetadataObject?: MJConversationEntity['AnchorMetadataObject'];
}

/** The `MJ: Conversations` columns the read check needs, besides `ID`. */
const CONVERSATION_SECURITY_FIELDS: readonly (keyof ConversationRowProjection)[] = [
    'UserID',
    'ProjectID',
    'AdditionalData',
    'LinkedEntityID',
    'LinkedRecordID',
    'AnchorType',
    'AnchorKey',
    'AnchorMetadata'
];

/** The column each entity's rows must carry for the read check to place them. */
const READ_CHECK_KEY_FIELD: Readonly<Record<string, string>> = {
    'MJ: Conversations': 'ID',
    'MJ: Conversation Details': 'ConversationID'
};

interface ConversationDetailRowProjection {
    ID?: string;
    ConversationID?: string | null;
}

/** The entities this hook filters, by their metadata names. */
export const ANCHORED_CONVERSATION_POST_RUN_VIEW_PROTECTED_ENTITIES: readonly string[] = [
    'MJ: Conversations',
    'MJ: Conversation Details'
];

/**
 * The entity name `params` names: `EntityName`, else the `ViewEntity`'s entity, else the entity of
 * the stored view named by `ViewID` / `ViewName`. Empty when there is none.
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
 * The metadata name of the entity `params` targets, so a differently cased name, or a run that
 * names only a stored view, is matched like the canonical name. Throws when a named view cannot
 * be resolved.
 */
async function resolveTargetEntityName(
    params: RunViewParams,
    provider: IMetadataProvider,
    contextUser: UserInfo
): Promise<string> {
    const raw = await resolveRawTargetEntityName(params, contextUser);
    if (!raw) {
        return '';
    }
    return provider.EntityByName?.(raw)?.Name ?? raw;
}

function resolveProviderForUser(contextUser: UserInfo): IMetadataProvider | null {
    return (
        contextUser.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when UserInfo was constructed without an OwningProvider
        null
    );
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
    if (row instanceof BaseEntity) {
        return true;
    }
    return Object.prototype.hasOwnProperty.call(row, fieldName);
}

/**
 * The provider to check `params` with, or null when the read hooks pass the run through: no user,
 * a query the hooks run for themselves, a non-database provider, or the system user. Both hooks
 * use this, so they pass through the same runs.
 */
function providerForGuardedRun(params: RunViewParams, contextUser: UserInfo | undefined): IMetadataProvider | null {
    if (!contextUser || IsInternalAnchoredQuery(params)) {
        return null;
    }
    const provider = resolveProviderForUser(contextUser);
    if (!provider || provider.ProviderType !== 'Database') {
        return null;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return null;
    }
    return provider;
}

function scopeKindFor(entityName: string): AnchoredScopeKind | null {
    if (entityName === 'MJ: Conversations') {
        return 'conversations';
    }
    return entityName === 'MJ: Conversation Details' ? 'details' : null;
}

function describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Throws unless the caller's ExtraFilter stays inside the parentheses the read predicate is ANDed
 * after, read with the provider's SQL dialect.
 */
function assertCallerFilterBalanced(filter: string, provider: IMetadataProvider): void {
    if (filter.trim().length === 0) {
        return;
    }
    const check = IsBalancedSQLFragment(filter, ClientClauseScreen.DialectFor(provider));
    if (!check.IsBalanced) {
        throw new Error(`Invalid ExtraFilter: ${check.Reason}`);
    }
}

/**
 * True when the provider would write a view-run audit row for this stored-view run. It does that
 * only for a run with no ExtraFilter, so a run the hook adds a predicate to keeps it with
 * `ForceAuditLog`.
 */
function wouldAuditStoredViewRun(params: RunViewParams, provider: IMetadataProvider, entityName: string): boolean {
    const hasFilter = typeof params.ExtraFilter === 'string' && params.ExtraFilter.trim().length > 0;
    const namesView = Boolean(params.ViewID || params.ViewName || params.ViewEntity);
    return !hasFilter && namesView && Boolean(provider.EntityByName?.(entityName)?.AuditViewRuns);
}

/** A copy of `params` with `predicate` ANDed onto its ExtraFilter and `state` (if any) attached. */
function scopedParams(
    params: RunViewParams,
    provider: IMetadataProvider,
    entityName: string,
    predicate: string,
    state: AnchoredScopeState | null
): RunViewParams {
    const scoped: RunViewParams = { ...params, ExtraFilter: AndFilter(params.ExtraFilter, predicate) };
    if (wouldAuditStoredViewRun(params, provider, entityName)) {
        scoped.ForceAuditLog = true;
    }
    if (state) {
        SetAnchoredScopeState(scoped, state);
    }
    return scoped;
}

/** IDs of `typeId` resources shared with `user`, from the same engine the read rule asks. */
async function sharedResourceIds(provider: IMetadataProvider, user: UserInfo, typeId: string): Promise<string[]> {
    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(provider, ResourcePermissionEngine) as ResourcePermissionEngine;
    await engine.Config(false, user);
    return engine.GetUserAvailableResources(user, typeId).map((p) => p.ResourceRecordID);
}

/** The entities `user` may read and may not read, by ID. */
function entityAccess(provider: IMetadataProvider, user: UserInfo): EntityAccess {
    const readable: string[] = [];
    const unreadable: string[] = [];
    for (const entity of provider.Entities ?? []) {
        if (entity.ID) {
            (entity.GetUserPermisions(user)?.CanRead ? readable : unreadable).push(entity.ID);
        }
    }
    return { ReadableEntityIds: readable, UnreadableEntityIds: unreadable };
}

/** The caller's {@link ConversationReadScope}, built from the same inputs {@link readableConversationIds} uses. */
async function readScopeFor(provider: IMetadataProvider, user: UserInfo, kind: AnchoredScopeKind): Promise<ConversationReadScope> {
    const owned = ownerRuleAppliesTo(user);
    return BuildConversationReadScope(provider, kind, {
        OwnerUserID: owned ? user.ID : null,
        SharedConversationIds: owned ? await sharedResourceIds(provider, user, CONVERSATIONS_RESOURCE_TYPE_ID) : [],
        SharedFolderIds: owned ? await sharedResourceIds(provider, user, PROJECTS_RESOURCE_TYPE_ID) : [],
        ...entityAccess(provider, user)
    });
}

/**
 * The read rule's check over conversation IDs: their stored rows, read as the system user (so the
 * caller's field access never changes the decision), through {@link readableConversationIds}.
 */
function readableConversationCheck(provider: IMetadataProvider, user: UserInfo): ReadableConversationCheck {
    return async (conversationIds) =>
        readableConversationIds(provider, user, await fetchConversationsSecurityMetadataByIds(provider, user, conversationIds));
}

/**
 * The predicate and state for a run the provider counts in SQL, from a scan of its checked
 * conversations:
 * - the scan finishes and fits inline: exactly the readable rows;
 * - otherwise: the direct rows, which the caller may always read; a `count_only` run adds the
 *   readable checked rows the scan confirmed before its cap, so its total is a lower bound;
 * - the scan fails: no rows, and the run is reported as failed.
 */
async function countedRunScope(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    params: RunViewParams,
    scope: ConversationReadScope
): Promise<{ predicate: string; state: AnchoredScopeState }> {
    const countOnly = params.ResultType === 'count_only';
    let scan: CheckedConversationScan;
    try {
        const check = readableConversationCheck(provider, contextUser);
        scan = await ScanCheckedConversations(provider, contextUser, PickCallerScope(params), scope, check, !countOnly);
    } catch (error) {
        LogError(`AnchoredConversationPreRunViewHook could not scan checked conversations: ${describeError(error)}`);
        return { predicate: NO_ROWS_PREDICATE, state: { Mode: 'failed' } };
    }
    const exact = BuildExactPredicate(provider, scope, scan);
    if (exact !== null) {
        return { predicate: exact, state: { Mode: 'exact' } };
    }
    return { predicate: BuildDirectPredicate(provider, scope), state: { Mode: 'lowerBound', CheckedRows: countOnly ? scan.ReadableRowCount : 0 } };
}

/**
 * True when the provider computes a SQL row count for this run: a `count_only` run, or an
 * OFFSET page (`StartRow` + `MaxRows`) that has not opted out of its total.
 */
function runCountsInSql(params: RunViewParams): boolean {
    if (params.ResultType === 'count_only') {
        return true;
    }
    const offsetPage = (params.MaxRows ?? 0) > 0 && typeof params.StartRow === 'number' && params.StartRow >= 0 && !params.AfterKey;
    return offsetPage && params.SkipTotalRowCount !== true;
}

/**
 * Server-side `PreRunView` data hook that scopes reads of `MJ: Conversations` and
 * `MJ: Conversation Details` in SQL, so SQL paging, `count_only` and paged `TotalRowCount` cover
 * the rows the caller may read. Ported from the `next` branch's `ConversationPreRunViewHook` and
 * `ConversationSqlPredicateBuilder`.
 *
 * - Every run is limited to the caller's direct and checked conversations
 *   ({@link BuildConversationReadScope}), so other users' private conversations never take a row
 *   or a page. A run that is not counted, by a caller who reads every unanchored conversation, is
 *   left as it is.
 * - A run the provider counts in SQL (`count_only`, or an OFFSET page that wants its total) also
 *   has its checked conversations scanned and checked by the read rule; see `countedRunScope`.
 *   Its total never counts a row the caller may not read.
 *
 * The PostRunView hook filters every page's rows either way. Runs the hook passes through (see
 * `providerForGuardedRun`) are returned unchanged.
 */
export const AnchoredConversationPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined
): Promise<RunViewParams> => {
    const provider = providerForGuardedRun(params, contextUser);
    if (!provider || !contextUser) {
        return params;
    }
    let entityName: string;
    try {
        entityName = await resolveTargetEntityName(params, provider, contextUser);
    } catch (error) {
        // The PostRunView hook returns no rows for a run it cannot place.
        LogError(`AnchoredConversationPreRunViewHook could not resolve the target entity: ${describeError(error)}`);
        return params;
    }
    const kind = scopeKindFor(entityName);
    if (!kind) {
        return params;
    }
    const callerFilter = params.ExtraFilter ?? '';
    if (typeof callerFilter !== 'string') {
        throw new Error('Invalid ExtraFilter: expected a string');
    }
    assertCallerFilterBalanced(callerFilter, provider);

    const counted = runCountsInSql(params);
    if (!counted && !ownerRuleAppliesTo(contextUser)) {
        return params; // reads every unanchored conversation; the PostRunView hook filters threads
    }
    const scope = await readScopeFor(provider, contextUser, kind);
    if (!counted) {
        return scopedParams(params, provider, entityName, BuildCandidatePredicate(provider, scope), null);
    }
    const { predicate, state } = await countedRunScope(provider, contextUser, params, scope);
    return scopedParams(params, provider, entityName, predicate, state);
};

/**
 * Server-side `PostRunView` data hook enforcing Row-Level Security (RLS) and Field-Level Security (FLS)
 * on anchored conversations (`MJ: Conversations` where `AnchorType IS NOT NULL`) and their comment
 * messages (`MJ: Conversation Details`).
 *
 * Guarantees that even a raw `RunView` call over GraphQL, REST, or server code cannot return:
 * - Anchored conversation threads (`MJ: Conversations`) attached to a linked record that `contextUser`
 *   cannot read (entity permissions + RLS), or anchored/stamped with restricted fields (`AnchorKey` /
 *   `AnchorMetadata.restrictedFields`) that `contextUser` is denied Read access to (FLS).
 * - Comment messages (`MJ: Conversation Details`) belonging to any such anchored conversation thread.
 * - Other conversations, and their messages, that `contextUser` may not read: see
 *   {@link readableUnanchoredConversationIds}.
 *
 * `TotalRowCount` (and `RowCount` of a `count_only` run) is the SQL count of the rows
 * {@link AnchoredConversationPreRunViewHook} scoped the run to; see {@link readableTotalRowCount}.
 *
 * A check that cannot finish returns no rows, a zero count and `Success: false`.
 *
 * Never mutates `results.Results` in place (safe with frozen cache entries); returns a replacement
 * `RunViewResult` whenever rows are filtered out or the total changes.
 */
export const AnchoredConversationPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined
): Promise<RunViewResult> => {
    if (!results?.Success) {
        return results;
    }
    const provider = providerForGuardedRun(params, contextUser);
    if (!provider || !contextUser) {
        return results;
    }

    let entityName: string;
    try {
        entityName = await resolveTargetEntityName(params, provider, contextUser);
    } catch (error) {
        // Rows came back for a view this hook cannot place: return none rather than unfiltered rows.
        LogError(`AnchoredConversationPostRunViewHook could not resolve the target entity: ${describeError(error)}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    const kind = scopeKindFor(entityName);
    if (!kind) {
        return results;
    }

    try {
        const rows = Array.isArray(results.Results) ? (results.Results as unknown[]) : [];
        const kept =
            rows.length === 0
                ? rows
                : kind === 'conversations'
                    ? await readableConversationRows(provider, contextUser, rows)
                    : await readableConversationDetailRows(provider, contextUser, rows);
        const state = GetAnchoredScopeState(params);
        if (state?.Mode === 'failed') {
            return { ...results, Success: false, ErrorMessage: 'The conversation read check could not finish', Results: [], RowCount: 0, TotalRowCount: 0 };
        }
        const total = readableTotalRowCount(state, results, rows.length, kept.length);
        if (kept === rows && total === results.TotalRowCount) {
            return results;
        }
        return {
            ...results,
            Results: kept,
            RowCount: params.ResultType === 'count_only' ? total : kept.length,
            TotalRowCount: total
        };
    } catch (error) {
        LogError(`AnchoredConversationPostRunViewHook failed on ${entityName}: ${describeError(error)}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
};

/**
 * A run's total, from how {@link AnchoredConversationPreRunViewHook} scoped it (`state`):
 * - `exact`: the SQL total, less any row the check still removed from this page;
 * - `lowerBound`: the same, plus the readable checked rows the scan confirmed;
 * - otherwise (a run the provider does not count in SQL): never above the readable rows seen
 *   (zero for an empty run).
 */
function readableTotalRowCount(state: AnchoredScopeState | undefined, results: RunViewResult, rowCount: number, keptCount: number): number {
    const reported = results.TotalRowCount ?? results.RowCount ?? rowCount;
    const removed = rowCount - keptCount;
    if (state?.Mode === 'exact') {
        return Math.max(keptCount, reported - removed);
    }
    if (state?.Mode === 'lowerBound') {
        return Math.max(keptCount, reported - removed + state.CheckedRows);
    }
    if (rowCount === 0) {
        return 0;
    }
    return reported > rowCount ? keptCount : Math.max(keptCount, reported - removed);
}

/**
 * Server-side `PreRunView` data hook: when a non-system run of `MJ: Conversations` or
 * `MJ: Conversation Details` asks for a narrow `Fields` list, adds the column the read check needs
 * to place each row (`ID`, or `ConversationID` for details), so {@link AnchoredConversationPostRunViewHook}
 * never has to pass a row it cannot check.
 */
export const ConversationReadFieldsPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined
): Promise<RunViewParams> => {
    if (!contextUser || IsInternalAnchoredQuery(params) || !Array.isArray(params.Fields) || params.Fields.length === 0) {
        return params;
    }
    const provider = resolveProviderForUser(contextUser);
    if (!provider || provider.ProviderType !== 'Database' || WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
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

/** The rows of `rows` (`MJ: Conversations`) the user may read; `rows` itself when all pass. */
async function readableConversationRows(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    rows: unknown[]
): Promise<unknown[]> {

    // Rows a narrow `Fields` projection left without the security columns are read again by ID
    const missingMetadataIds: string[] = [];
    for (const row of rows) {
        if (!CONVERSATION_SECURITY_FIELDS.every((field) => hasOwnOrEntityField(row, field))) {
            const id = String(readRowField(row, 'ID') ?? '').trim();
            if (id) {
                missingMetadataIds.push(id);
            }
        }
    }
    const hydratedById = new Map<string, ConversationRowProjection>();
    const needsHydration = new Set(missingMetadataIds.map((id) => NormalizeUUID(id)));
    for (const item of await fetchConversationsSecurityMetadataByIds(provider, contextUser, missingMetadataIds)) {
        if (item.ID) {
            hydratedById.set(NormalizeUUID(item.ID), item);
        }
    }

    const projections: ConversationRowProjection[] = rows.map((row) => {
        const rowId = String(readRowField(row, 'ID') ?? '').trim();
        const hydrated = rowId ? hydratedById.get(NormalizeUUID(rowId)) : undefined;
        if (hydrated) {
            return hydrated;
        }
        if (rowId && needsHydration.has(NormalizeUUID(rowId))) {
            return {}; // no stored row to check against: dropped below
        }
        const projection: ConversationRowProjection = { ID: rowId || undefined };
        for (const field of [...CONVERSATION_SECURITY_FIELDS, 'AnchorMetadataObject'] as const) {
            Object.assign(projection, { [field]: readRowField(row, field) });
        }
        return projection;
    });

    const readableIds = await readableConversationIds(provider, contextUser, projections);
    const filteredRows = rows.filter((_row, index) => {
        const id = projections[index].ID;
        return Boolean(id && readableIds.has(NormalizeUUID(id)));
    });
    return filteredRows.length === rows.length ? rows : filteredRows;
}

/** The rows of `rows` (`MJ: Conversation Details`) the user may read; `rows` itself when all pass. */
async function readableConversationDetailRows(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    rows: unknown[]
): Promise<unknown[]> {

    const missingConvIdDetailIds: string[] = [];
    for (const row of rows) {
        if (!hasOwnOrEntityField(row, 'ConversationID')) {
            const detailId = String(readRowField(row, 'ID') ?? '').trim();
            if (detailId) {
                missingConvIdDetailIds.push(detailId);
            }
        }
    }

    const convIdByDetailId = new Map<string, string>();
    if (missingConvIdDetailIds.length > 0) {
        const fetchedDetails = await fetchDetailConversationIdsByIds(
            provider,
            contextUser,
            missingConvIdDetailIds
        );
        for (const d of fetchedDetails) {
            if (d.ID && d.ConversationID) {
                convIdByDetailId.set(NormalizeUUID(d.ID), d.ConversationID);
            }
        }
    }

    const conversationIdsByNorm = new Map<string, string>();
    const rowConvNormByIndex = new Map<number, string>();

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        let convId = String(readRowField(row, 'ConversationID') ?? '').trim();
        if (!convId) {
            const detailId = String(readRowField(row, 'ID') ?? '').trim();
            if (detailId) {
                convId = convIdByDetailId.get(NormalizeUUID(detailId)) ?? '';
            }
        }
        if (convId) {
            const norm = NormalizeUUID(convId);
            conversationIdsByNorm.set(norm, convId);
            rowConvNormByIndex.set(i, norm);
        }
    }

    // A message is readable when its conversation is; a message whose conversation cannot be found is not.
    const parents = await fetchConversationsSecurityMetadataByIds(provider, contextUser, [...conversationIdsByNorm.values()]);
    const readableParentIds = await readableConversationIds(provider, contextUser, parents);
    const filteredRows = rows.filter((_row, index) => {
        const convNorm = rowConvNormByIndex.get(index);
        return Boolean(convNorm && readableParentIds.has(convNorm));
    });
    return filteredRows.length === rows.length ? rows : filteredRows;
}

/**
 * Normalized IDs of the conversations in `rows` that `user` may read. Anchored comment threads follow
 * {@link FilterAnchoredConversationsForUser}; other conversations follow {@link readableUnanchoredConversationIds}.
 */
async function readableConversationIds(
    provider: IMetadataProvider,
    user: UserInfo,
    rows: readonly ConversationRowProjection[]
): Promise<Set<string>> {
    const anchored: AnchoredConversationCandidate[] = [];
    const unanchored: ConversationRowProjection[] = [];
    for (const row of rows) {
        if (!row.ID) {
            continue;
        }
        if (row.AnchorType) {
            anchored.push({
                ID: row.ID,
                LinkedEntityID: row.LinkedEntityID ?? null,
                LinkedRecordID: row.LinkedRecordID ?? null,
                AnchorType: row.AnchorType,
                AnchorKey: row.AnchorKey ?? null,
                AnchorMetadata: row.AnchorMetadata ?? null,
                AnchorMetadataObject: row.AnchorMetadataObject ?? null
            });
        } else {
            unanchored.push(row);
        }
    }
    const readable = await readableUnanchoredConversationIds(provider, user, unanchored);
    if (anchored.length > 0) {
        for (const allowed of await FilterAnchoredConversationsForUser(provider, user, anchored)) {
            if (allowed.ID) {
                readable.add(NormalizeUUID(allowed.ID));
            }
        }
    }
    return readable;
}

/**
 * Normalized IDs of the conversations in `rows` that `user` may read: their own, ones shared with them
 * (directly or through a role), and ones that inherit their folder's access when the folder is Public,
 * the user's own, or shared with them. The same conversations the conversation list and
 * `GetConversationComplete` show the user. Applies to named users outside the Developer and Integration roles
 * ({@link UserHoldsConversationDeleteRole}); not to anonymous visitors.
 */
async function readableUnanchoredConversationIds(
    provider: IMetadataProvider,
    user: UserInfo,
    rows: readonly ConversationRowProjection[]
): Promise<Set<string>> {
    const readable = new Set<string>();
    const pending: ConversationRowProjection[] = [];
    const appliesToUser = ownerRuleAppliesTo(user);
    for (const row of rows) {
        if (!row.ID) {
            continue;
        }
        if (!appliesToUser || (row.UserID && UUIDsEqual(row.UserID, user.ID))) {
            readable.add(NormalizeUUID(row.ID));
        } else {
            pending.push(row);
        }
    }
    if (pending.length === 0) {
        return readable;
    }

    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(provider, ResourcePermissionEngine) as ResourcePermissionEngine;
    await engine.Config(false, user);
    const sharedIds = new Set(engine.GetUserAvailableResources(user, CONVERSATIONS_RESOURCE_TYPE_ID).map((p) => NormalizeUUID(p.ResourceRecordID)));
    const inheriting: ConversationRowProjection[] = [];
    for (const row of pending) {
        if (sharedIds.has(NormalizeUUID(row.ID!))) {
            readable.add(NormalizeUUID(row.ID!));
        } else if (row.ProjectID && IsInheritingFolderAccess(row)) {
            inheriting.push(row);
        }
    }
    if (inheriting.length === 0) {
        return readable;
    }

    const readableFolders = await readableFolderIds(provider, user, engine, inheriting.map((row) => row.ProjectID!));
    for (const row of inheriting) {
        if (readableFolders.has(NormalizeUUID(row.ProjectID!))) {
            readable.add(NormalizeUUID(row.ID!));
        }
    }
    return readable;
}

/** True when {@link readableUnanchoredConversationIds} limits `user` to their own, shared and folder conversations. */
function ownerRuleAppliesTo(user: UserInfo): boolean {
    return !user.IsMagicLinkAnonymous && !UserHoldsConversationDeleteRole(user);
}

/** Normalized IDs of the folders in `folderIds` that are shared with `user`, owned by `user`, or Public (no owner). */
async function readableFolderIds(
    provider: IMetadataProvider,
    user: UserInfo,
    engine: ResourcePermissionEngine,
    folderIds: readonly string[]
): Promise<Set<string>> {
    const readable = new Set(engine.GetUserAvailableResources(user, PROJECTS_RESOURCE_TYPE_ID).map((p) => NormalizeUUID(p.ResourceRecordID)));
    const unresolved = [...new Set(folderIds.map((id) => NormalizeUUID(id)))].filter((id) => !readable.has(id));
    if (unresolved.length === 0) {
        return readable;
    }
    const folders = await readByIdsAsSystemUser<Pick<MJProjectEntity, 'ID' | 'OwnerUserID'>>(
        provider, user, 'MJ: Projects', ['ID', 'OwnerUserID'], unresolved
    );
    for (const folder of folders) {
        if (folder.ID && (!folder.OwnerUserID || UUIDsEqual(folder.OwnerUserID, user.ID))) {
            readable.add(NormalizeUUID(folder.ID));
        }
    }
    return readable;
}

async function fetchConversationsSecurityMetadataByIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    conversationIds: readonly string[]
): Promise<ConversationRowProjection[]> {
    return readByIdsAsSystemUser<ConversationRowProjection>(
        provider, contextUser, 'MJ: Conversations', ['ID', ...CONVERSATION_SECURITY_FIELDS], conversationIds
    );
}

async function fetchDetailConversationIdsByIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    detailIds: readonly string[]
): Promise<ConversationDetailRowProjection[]> {
    return readByIdsAsSystemUser<ConversationDetailRowProjection>(
        provider, contextUser, 'MJ: Conversation Details', ['ID', 'ConversationID'], detailIds
    );
}

/** Largest number of IDs put into one internal read. */
const IDS_PER_READ = 200;

/**
 * Reads `fields` of the `entityName` rows with these IDs as the system user (falling back to `contextUser`),
 * in chunks of {@link IDS_PER_READ}, with no row cap. Throws when a read fails.
 */
async function readByIdsAsSystemUser<T>(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityName: 'MJ: Conversations' | 'MJ: Conversation Details' | 'MJ: Projects',
    fields: string[],
    ids: readonly string[]
): Promise<T[]> {
    const unique = [...new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))];
    if (unique.length === 0) {
        return [];
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const rows: T[] = [];
    for (let i = 0; i < unique.length; i += IDS_PER_READ) {
        const chunk = unique.slice(i, i + IDS_PER_READ);
        const params: RunViewParams = {
            EntityName: entityName,
            ExtraFilter: `ID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`, // pk-filter-ok: MJ core entities keyed on ID only
            Fields: fields,
            ResultType: 'simple',
            IgnoreMaxRows: true
        };
        MarkInternalAnchoredQuery(params);
        const res = await rv.RunView<T>(params, systemUser);
        if (!res?.Success || !Array.isArray(res.Results)) {
            throw new Error(`could not read ${entityName}: ${res?.ErrorMessage ?? 'no result'}`);
        }
        rows.push(...res.Results);
    }
    return rows;
}

/**
 * Ensures {@link AnchoredConversationPostRunViewHook}, {@link ConversationReadFieldsPreRunViewHook} and
 * {@link AnchoredConversationPreRunViewHook} are registered in the global data hooks store. Safe to call multiple times (idempotent).
 */
export function EnsureAnchoredConversationReadHookRegistered(): void {
    const existing = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existing.includes(AnchoredConversationPostRunViewHook)) {
        RegisterDataHook('PostRunView', AnchoredConversationPostRunViewHook);
    }
    const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!preHooks.includes(ConversationReadFieldsPreRunViewHook)) {
        RegisterDataHook('PreRunView', ConversationReadFieldsPreRunViewHook);
    }
    if (!preHooks.includes(AnchoredConversationPreRunViewHook)) {
        RegisterDataHook('PreRunView', AnchoredConversationPreRunViewHook);
    }
    for (const entityName of ANCHORED_CONVERSATION_POST_RUN_VIEW_PROTECTED_ENTITIES) {
        RegisterPostRunViewProtectedEntity(entityName);
    }
}

// Auto-register when @memberjunction/core-entities-server is loaded
EnsureAnchoredConversationReadHookRegistered();
