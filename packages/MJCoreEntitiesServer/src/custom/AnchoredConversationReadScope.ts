import { CompositeKey, IMetadataProvider, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, NormalizeUUID } from '@memberjunction/global';

/**
 * SQL scoping for reads of `MJ: Conversations` and `MJ: Conversation Details`, so that SQL paging,
 * `count_only` and paged `TotalRowCount` cover only the rows the caller may read.
 *
 * Ported from the `next` branch (`ConversationSqlPredicateBuilder` /
 * `CountReadableAnchoredMatchesKeyset`). The read rule itself stays in
 * `AnchoredConversationReadSecurityHook`: this module splits a run's conversations into
 * - the ones that rule always lets the caller read: not anchored and owned by the caller, or not
 *   anchored at all for a caller the owner rule does not apply to; counted in SQL, and
 * - the rest, which are read in bounded keyset pages and passed to the rule's own check
 *   ({@link ReadableConversationCheck}).
 * A conversation detail follows its conversation.
 *
 * Every SQL fragment here uses bracket-quoted identifiers, which the PostgreSQL provider rewrites
 * to double quotes along with the rest of the filter.
 */

/** Which of the two guarded entities a run targets. */
export type AnchoredScopeKind = 'conversations' | 'details';

/** Rows read per keyset page. */
export const CONVERSATION_SCAN_PAGE_SIZE = 500;
/** Keyset pages read per resolution, at most. Above this the resolution is incomplete. */
export const CONVERSATION_SCAN_MAX_PAGES = 20;
/** Readable checked conversation IDs inlined into the main query, at most. */
export const MAX_INLINE_READABLE_CONVERSATION_IDS = 1000;
/** UUID literals per SQL `IN (...)` list. */
const UUID_IN_CHUNK_SIZE = 200;

/**
 * Whose unanchored conversations the caller may always read: `null` when the owner rule does not
 * apply to the caller (every unanchored conversation), else the caller's own user ID.
 */
export type DirectReadOwner = string | null;

/**
 * The read rule's own check: the normalized IDs, among `conversationIds`, of the conversations
 * the caller may read. At most one page of IDs per call.
 */
export type ReadableConversationCheck = (conversationIds: readonly string[]) => Promise<Set<string>>;

const INTERNAL_QUERY = Symbol.for('__MJ_ANCHORED_CONVERSATION_INTERNAL_QUERY__');
const SCOPE_STATE = Symbol.for('__MJ_ANCHORED_CONVERSATION_SCOPE_STATE__');

/** The readable checked conversations a run can match, and its readable checked rows. */
export interface AnchoredReadableResolution {
    readonly Ids: readonly string[];
    /** Rows of the run that belong to a readable checked conversation. */
    readonly ReadableRowCount: number;
    /** False when the keyset scan stopped at its page cap or failed: both are then lower bounds. */
    readonly Complete: boolean;
}

/** What the `PreRunView` hook decided for a run, read back by the `PostRunView` hook. */
export type AnchoredScopeState =
    | { readonly Mode: 'exact' }
    | {
          readonly Mode: 'split';
          readonly Kind: AnchoredScopeKind;
          readonly Resolution: AnchoredReadableResolution;
          readonly CallerScope: RunViewParams;
          readonly Owner: DirectReadOwner;
          /** True when the main query was limited to directly readable rows (a `count_only` run). */
          readonly MainIsDirectOnly: boolean;
      };

/**
 * Marks a query this module or the read hooks run for themselves, so the hooks pass it through.
 * A symbol key survives the shallow copies `RunView` makes and cannot arrive over the wire;
 * `Symbol.for` keeps it the same symbol across copies of this package.
 */
export function MarkInternalAnchoredQuery(params: RunViewParams): RunViewParams {
    (params as Record<symbol, unknown>)[INTERNAL_QUERY] = true;
    return params;
}

export function IsInternalAnchoredQuery(params: RunViewParams | null | undefined): boolean {
    return Boolean(params && (params as Record<symbol, unknown>)[INTERNAL_QUERY] === true);
}

export function SetAnchoredScopeState(params: RunViewParams, state: AnchoredScopeState): void {
    (params as Record<symbol, unknown>)[SCOPE_STATE] = state;
}

export function GetAnchoredScopeState(params: RunViewParams | null | undefined): AnchoredScopeState | undefined {
    return params ? ((params as Record<symbol, unknown>)[SCOPE_STATE] as AnchoredScopeState | undefined) : undefined;
}

/**
 * The parts of a caller's run that decide which rows match: entity or view identity and the
 * read-only filters. Leaves out everything with a side effect (`SaveViewResults`,
 * `ForceAuditLog`, `AuditLogDescription`), paging and result shaping.
 */
export function PickCallerScope(params: RunViewParams): RunViewParams {
    return {
        EntityName: params.EntityName,
        ViewID: params.ViewID,
        ViewName: params.ViewName,
        ViewEntity: params.ViewEntity,
        DataSource: params.DataSource,
        AlternateBaseView: params.AlternateBaseView,
        ExtraFilter: params.ExtraFilter,
        UserSearchString: params.UserSearchString,
        ExcludeUserViewRunID: params.ExcludeUserViewRunID,
        ExcludeDataFromAllPriorViewRuns: params.ExcludeDataFromAllPriorViewRuns,
        OverrideExcludeFilter: params.OverrideExcludeFilter,
        Properties: params.Properties,
        ServerProperties: params.ServerProperties,
        TimeZone: params.TimeZone
    };
}

/** `filter AND predicate`, with the caller's filter kept inside its own parentheses. */
export function AndFilter(filter: RunViewParams['ExtraFilter'], predicate: string): string {
    const text = typeof filter === 'string' ? filter.trim() : '';
    return text.length > 0 ? `(${text}) AND (${predicate})` : predicate;
}

/** `column IN (...)` over the valid UUIDs in `ids`, split into lists of 200; null when there are none. */
export function BuildChunkedUuidInClause(column: string, ids: readonly string[]): string | null {
    const unique = [...new Set(ids.map((id) => id.trim()).filter((id) => IsValidUUID(id)))];
    if (unique.length === 0) {
        return null;
    }
    const chunks: string[] = [];
    for (let i = 0; i < unique.length; i += UUID_IN_CHUNK_SIZE) {
        const list = unique.slice(i, i + UUID_IN_CHUNK_SIZE).map((id) => `'${EscapeSQLString(id)}'`);
        chunks.push(`${column} IN (${list.join(',')})`);
    }
    return chunks.length === 1 ? chunks[0] : `(${chunks.join(' OR ')})`;
}

function conversationsViewSQL(provider: IMetadataProvider): string {
    const entity = provider.EntityByName?.('MJ: Conversations');
    const schema = entity?.SchemaName?.trim() || '__mj';
    const view = entity?.BaseView?.trim() || 'vwConversations';
    if (!/^\w+$/.test(schema) || !/^\w+$/.test(view)) {
        throw new Error(`Unexpected schema or view name for MJ: Conversations: ${schema}.${view}`);
    }
    return `[${schema}].[${view}]`;
}

/** Applies a predicate over `MJ: Conversations` columns to the entity `kind` names. */
function scopeToKind(provider: IMetadataProvider, kind: AnchoredScopeKind, conversationWhere: string): string {
    if (kind === 'conversations') {
        return conversationWhere;
    }
    return `[ConversationID] IN (SELECT [ID] FROM ${conversationsViewSQL(provider)} WHERE ${conversationWhere})`;
}

/** Conversations the read rule always lets the caller read. */
function directConversationSQL(owner: DirectReadOwner): string {
    if (owner === null) {
        return '[AnchorType] IS NULL';
    }
    return `([AnchorType] IS NULL AND [UserID] = '${ownerLiteral(owner)}')`;
}

/** Every other conversation: the exact complement of {@link directConversationSQL}, NULL-safe. */
function checkedConversationSQL(owner: DirectReadOwner): string {
    if (owner === null) {
        return '[AnchorType] IS NOT NULL';
    }
    return `([AnchorType] IS NOT NULL OR [UserID] IS NULL OR [UserID] <> '${ownerLiteral(owner)}')`;
}

function ownerLiteral(owner: string): string {
    if (!IsValidUUID(owner)) {
        throw new Error(`Expected a user ID, got: ${owner}`);
    }
    return EscapeSQLString(owner);
}

/** Rows of `kind` the caller may read, given every readable checked conversation ID. */
export function BuildReadablePredicate(
    provider: IMetadataProvider,
    kind: AnchoredScopeKind,
    owner: DirectReadOwner,
    readableCheckedIds: readonly string[]
): string {
    const direct = directConversationSQL(owner);
    const readableIn = BuildChunkedUuidInClause('[ID]', readableCheckedIds);
    return scopeToKind(provider, kind, readableIn ? `${direct} OR ${readableIn}` : direct);
}

/** Rows of `kind` that belong to a conversation the read rule always lets the caller read. */
export function BuildDirectlyReadablePredicate(provider: IMetadataProvider, kind: AnchoredScopeKind, owner: DirectReadOwner): string {
    return scopeToKind(provider, kind, directConversationSQL(owner));
}

/** Rows of `kind` that belong to a conversation only the read rule's own check can decide. */
export function BuildCheckedPredicate(provider: IMetadataProvider, kind: AnchoredScopeKind, owner: DirectReadOwner): string {
    return scopeToKind(provider, kind, checkedConversationSQL(owner));
}

interface ScanRow {
    ID?: string;
    ConversationID?: string | null;
}

/** The conversation each scanned row belongs to: itself, or a detail's conversation. */
function conversationIdOf(kind: AnchoredScopeKind, row: ScanRow): string {
    return String((kind === 'conversations' ? row.ID : row.ConversationID) ?? '').trim();
}

/**
 * Pages by `ID` (at most {@link CONVERSATION_SCAN_MAX_PAGES} pages of {@link CONVERSATION_SCAN_PAGE_SIZE})
 * through the caller's own run limited to rows of checked conversations, run as the caller, and
 * keeps what `check` allows: the readable checked conversation IDs and the number of readable
 * checked rows. Built from {@link PickCallerScope}, so it carries no side-effecting params. Throws
 * when a page fails.
 */
export async function CountReadableCheckedMatchesKeyset(
    provider: IMetadataProvider,
    user: UserInfo,
    kind: AnchoredScopeKind,
    callerScope: RunViewParams,
    owner: DirectReadOwner,
    check: ReadableConversationCheck
): Promise<AnchoredReadableResolution> {
    const base: RunViewParams = {
        ...callerScope,
        ExtraFilter: AndFilter(callerScope.ExtraFilter, BuildCheckedPredicate(provider, kind, owner)),
        Fields: kind === 'conversations' ? ['ID'] : ['ID', 'ConversationID']
    };
    const rv = RunView.FromMetadataProvider(provider);
    const idsByNorm = new Map<string, string>();
    let readableRowCount = 0;
    let afterKey: CompositeKey | undefined;
    for (let page = 0; page < CONVERSATION_SCAN_MAX_PAGES; page++) {
        // Keyset pages are bounded by MaxRows; IgnoreMaxRows would lift that bound.
        const pageParams = MarkInternalAnchoredQuery({
            ...base,
            OrderBy: 'ID ASC',
            AfterKey: afterKey,
            MaxRows: CONVERSATION_SCAN_PAGE_SIZE,
            SkipTotalRowCount: true,
            ResultType: 'simple'
        });
        const res = await rv.RunView<ScanRow>(pageParams, user);
        if (!res?.Success || !Array.isArray(res.Results)) {
            throw new Error(`conversation page ${page + 1} failed: ${res?.ErrorMessage ?? 'no result'}`);
        }
        const conversationIds = [...new Set(res.Results.map((row) => conversationIdOf(kind, row)).filter((id) => IsValidUUID(id)))];
        const readable = await check(conversationIds);
        for (const id of conversationIds) {
            if (readable.has(NormalizeUUID(id))) {
                idsByNorm.set(NormalizeUUID(id), id);
            }
        }
        readableRowCount += res.Results.filter((row) => readable.has(NormalizeUUID(conversationIdOf(kind, row)))).length;
        const lastId = String(res.Results[res.Results.length - 1]?.ID ?? '').trim();
        if (res.Results.length < CONVERSATION_SCAN_PAGE_SIZE || !IsValidUUID(lastId)) {
            const complete = res.Results.length < CONVERSATION_SCAN_PAGE_SIZE;
            return { Ids: [...idsByNorm.values()], ReadableRowCount: readableRowCount, Complete: complete };
        }
        afterKey = CompositeKey.FromID(lastId); // first-pk-ok: keyset cursor on MJ: Conversations / MJ: Conversation Details, whose single key is the UUID ID
    }
    return { Ids: [...idsByNorm.values()], ReadableRowCount: readableRowCount, Complete: false };
}

/**
 * Rows of the caller's run that belong to a conversation the read rule always lets the caller
 * read, counted in SQL as the caller. Built from {@link PickCallerScope}, so it carries no
 * side-effecting params.
 */
export async function CountDirectlyReadableMatches(
    provider: IMetadataProvider,
    user: UserInfo,
    kind: AnchoredScopeKind,
    callerScope: RunViewParams,
    owner: DirectReadOwner
): Promise<number> {
    const params = MarkInternalAnchoredQuery({
        ...callerScope,
        ExtraFilter: AndFilter(callerScope.ExtraFilter, BuildDirectlyReadablePredicate(provider, kind, owner)),
        ResultType: 'count_only'
    });
    const res = await RunView.FromMetadataProvider(provider).RunView(params, user);
    if (!res?.Success) {
        throw new Error(`direct count failed: ${res?.ErrorMessage ?? 'no result'}`);
    }
    return res.TotalRowCount ?? res.RowCount ?? 0;
}
