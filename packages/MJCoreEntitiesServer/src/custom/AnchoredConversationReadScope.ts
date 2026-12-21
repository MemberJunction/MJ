import { CompositeKey, IMetadataProvider, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, NormalizeUUID } from '@memberjunction/global';

/**
 * SQL scoping for reads of `MJ: Conversations` and `MJ: Conversation Details`, so SQL paging,
 * `count_only` and paged `TotalRowCount` cover the rows the caller may read.
 *
 * Ported from the `next` branch (`ConversationSqlPredicateBuilder` /
 * `CountReadableAnchoredMatchesKeyset`), limited to this line's read rule, which stays in
 * `AnchoredConversationReadSecurityHook`. A {@link ConversationReadScope} splits conversations into
 * - direct ones, which the rule always lets the caller read and SQL decides exactly: unanchored and
 *   the caller's own or shared with them (every unanchored one for a caller the owner rule does not
 *   apply to);
 * - checked ones, which only the rule's own check decides: anchored threads on records of entities
 *   the caller may read, and unanchored conversations in folders the caller may read;
 * - and every other conversation, which the rule never lets the caller read.
 * A conversation detail follows its conversation.
 *
 * Every SQL fragment here uses bracket-quoted identifiers, which the PostgreSQL provider rewrites
 * to double quotes along with the rest of the filter.
 */

/** Which of the two guarded entities a run targets. */
export type AnchoredScopeKind = 'conversations' | 'details';

/** Rows read per keyset page of the checked-conversation scan. */
export const CONVERSATION_SCAN_PAGE_SIZE = 2000;
/** Keyset pages read per scan, at most. Above this the scan is incomplete. */
export const CONVERSATION_SCAN_MAX_PAGES = 25;
/** Conversation IDs inlined into one predicate, at most, per ID list. */
export const MAX_INLINE_CONVERSATION_IDS = 10000;
/** UUID literals per SQL `IN (...)` list. */
const UUID_IN_CHUNK_SIZE = 200;

/** Two disjoint predicates over `MJ: Conversations` columns; see the module comment. */
export interface ConversationReadScope {
    readonly DirectSQL: string;
    readonly CheckedSQL: string;
}

/** What the caller's scope is built from. */
export interface ConversationReadScopeInputs {
    /** The caller's user ID when the owner rule applies to them; null when every unanchored conversation is direct. */
    readonly OwnerUserID: string | null;
    /** Conversations shared with the caller. */
    readonly SharedConversationIds: readonly string[];
    /** Folders shared with the caller. */
    readonly SharedFolderIds: readonly string[];
    /** Entities whose records the caller may read, and the rest. */
    readonly ReadableEntityIds: readonly string[];
    readonly UnreadableEntityIds: readonly string[];
}

/** The caller's entity read access, by entity ID. */
export type EntityAccess = Pick<ConversationReadScopeInputs, 'ReadableEntityIds' | 'UnreadableEntityIds'>;

/**
 * The read rule's own check: the normalized IDs, among `conversationIds`, of the conversations
 * the caller may read.
 */
export type ReadableConversationCheck = (conversationIds: readonly string[]) => Promise<Set<string>>;

interface ScanRow {
    ID?: string;
    ConversationID?: string | null;
}

/** The checked conversations a run can match, split by the read rule's check. */
export interface CheckedConversationScan {
    readonly Readable: readonly string[];
    readonly Unreadable: readonly string[];
    /** False when the scan stopped at its page cap. */
    readonly Complete: boolean;
}

const INTERNAL_QUERY = Symbol.for('__MJ_ANCHORED_CONVERSATION_INTERNAL_QUERY__');
const SCOPE_STATE = Symbol.for('__MJ_ANCHORED_CONVERSATION_SCOPE_STATE__');

/**
 * How the `PreRunView` hook scoped a run, read back by the `PostRunView` hook:
 * - `exact`: the run matches only rows the caller may read;
 * - `candidates`: the run matches the direct and checked rows, a superset of those; its SQL total
 *   counts the same rows its pages are cut from.
 */
export type AnchoredScopeState = { readonly Mode: 'exact' | 'candidates' };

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

function entityViewSQL(provider: IMetadataProvider, entityName: string, defaultView: string): string {
    const entity = provider.EntityByName?.(entityName);
    const schema = entity?.SchemaName?.trim() || '__mj';
    const view = entity?.BaseView?.trim() || defaultView;
    if (!/^\w+$/.test(schema) || !/^\w+$/.test(view)) {
        throw new Error(`Unexpected schema or view name for ${entityName}: ${schema}.${view}`);
    }
    return `[${schema}].[${view}]`;
}

/** Applies a predicate over `MJ: Conversations` columns to the entity `kind` names. */
function scopeToKind(provider: IMetadataProvider, kind: AnchoredScopeKind, conversationWhere: string): string {
    if (kind === 'conversations') {
        return conversationWhere;
    }
    return `[ConversationID] IN (SELECT [ID] FROM ${entityViewSQL(provider, 'MJ: Conversations', 'vwConversations')} WHERE ${conversationWhere})`;
}

function userLiteral(userId: string): string {
    if (!IsValidUUID(userId)) {
        throw new Error(`Expected a user ID, got: ${userId}`);
    }
    return `'${EscapeSQLString(userId)}'`;
}

/** An ID list that fits inline, else null. */
function inlineIdList(column: string, ids: readonly string[]): string | null {
    return ids.length <= MAX_INLINE_CONVERSATION_IDS ? BuildChunkedUuidInClause(column, ids) : null;
}

/**
 * Anchored threads the rule's check may let the caller read: those on records of entities they may
 * read (naming the smaller of the readable and unreadable entity sets), plus threads with no linked
 * record, which the check lets through.
 */
function anchoredCandidateSQL(access: EntityAccess): string {
    if (access.UnreadableEntityIds.length === 0) {
        return '[AnchorType] IS NOT NULL';
    }
    const byReadable = access.ReadableEntityIds.length <= access.UnreadableEntityIds.length;
    const named = BuildChunkedUuidInClause('[LinkedEntityID]', byReadable ? access.ReadableEntityIds : access.UnreadableEntityIds);
    const linkedOk = named ? (byReadable ? named : `NOT ${named}`) : null;
    const unlinked = `[LinkedEntityID] IS NULL OR [LinkedRecordID] IS NULL OR [LinkedRecordID] = ''`;
    return `([AnchorType] IS NOT NULL AND (${linkedOk ? `${unlinked} OR ${linkedOk}` : unlinked}))`;
}

/**
 * Unanchored conversations that may inherit access from a folder the caller may read: their own,
 * a Public one (no owner), or one shared with them. Whether a conversation inherits is left to the
 * rule's check. Any folder when the shared folders do not fit inline.
 */
function folderCandidateSQL(provider: IMetadataProvider, ownerUserId: string, sharedFolderIds: readonly string[]): string {
    if (sharedFolderIds.length > MAX_INLINE_CONVERSATION_IDS) {
        return '[ProjectID] IS NOT NULL';
    }
    const projects = entityViewSQL(provider, 'MJ: Projects', 'vwProjects');
    const ownOrPublic = `[ProjectID] IN (SELECT [ID] FROM ${projects} WHERE [OwnerUserID] IS NULL OR [OwnerUserID] = ${userLiteral(ownerUserId)})`;
    const sharedIn = BuildChunkedUuidInClause('[ProjectID]', sharedFolderIds);
    return `(${sharedIn ? `${ownOrPublic} OR ${sharedIn}` : ownOrPublic})`;
}

/** The caller's {@link ConversationReadScope}. */
export function BuildConversationReadScope(provider: IMetadataProvider, inputs: ConversationReadScopeInputs): ConversationReadScope {
    const anchored = anchoredCandidateSQL(inputs);
    if (inputs.OwnerUserID === null) {
        return { DirectSQL: '[AnchorType] IS NULL', CheckedSQL: anchored };
    }
    const sharedIn = inlineIdList('[ID]', inputs.SharedConversationIds);
    const own = `[UserID] = ${userLiteral(inputs.OwnerUserID)}`;
    const ownOrShared = sharedIn ? `(${own} OR ${sharedIn})` : own;
    // When the shares do not fit inline, every other unanchored conversation goes to the check.
    const unshared = inputs.SharedConversationIds.length > MAX_INLINE_CONVERSATION_IDS
        ? ''
        : ` AND ${folderCandidateSQL(provider, inputs.OwnerUserID, inputs.SharedFolderIds)}`;
    return {
        DirectSQL: `([AnchorType] IS NULL AND ${ownOrShared})`,
        CheckedSQL: `(${anchored} OR ([AnchorType] IS NULL AND NOT ${ownOrShared}${unshared}))`
    };
}

/** Rows of `kind` in the direct or checked conversations: every row the caller may read, and the checked rest. */
export function BuildCandidatePredicate(provider: IMetadataProvider, kind: AnchoredScopeKind, scope: ConversationReadScope): string {
    return scopeToKind(provider, kind, `${scope.DirectSQL} OR ${scope.CheckedSQL}`);
}

/** Rows of `kind` in the checked conversations. */
export function BuildCheckedPredicate(provider: IMetadataProvider, kind: AnchoredScopeKind, scope: ConversationReadScope): string {
    return scopeToKind(provider, kind, scope.CheckedSQL);
}

/**
 * Rows of `kind` the caller may read, given a complete scan of the run's checked conversations:
 * the direct ones plus the readable checked ones, naming whichever of the readable and unreadable
 * sets is smaller. Null when the scan is incomplete or the smaller set does not fit inline.
 */
export function BuildExactPredicate(
    provider: IMetadataProvider,
    kind: AnchoredScopeKind,
    scope: ConversationReadScope,
    scan: CheckedConversationScan
): string | null {
    if (!scan.Complete) {
        return null;
    }
    const byReadable = scan.Readable.length <= scan.Unreadable.length;
    const named = byReadable ? scan.Readable : scan.Unreadable;
    if (named.length > MAX_INLINE_CONVERSATION_IDS) {
        return null;
    }
    const namedIn = BuildChunkedUuidInClause('[ID]', named);
    if (!namedIn) {
        return scopeToKind(provider, kind, byReadable ? scope.DirectSQL : `${scope.DirectSQL} OR ${scope.CheckedSQL}`);
    }
    const checked = byReadable ? `${scope.CheckedSQL} AND ${namedIn}` : `${scope.CheckedSQL} AND NOT ${namedIn}`;
    return scopeToKind(provider, kind, `${scope.DirectSQL} OR (${checked})`);
}

/** The conversation each scanned row belongs to: itself, or a detail's conversation. */
function conversationIdOf(kind: AnchoredScopeKind, row: ScanRow): string {
    return String((kind === 'conversations' ? row.ID : row.ConversationID) ?? '').trim();
}

/**
 * Counts the caller's own run limited to rows of checked conversations, then, when they fit, pages
 * by `ID` (at most {@link CONVERSATION_SCAN_MAX_PAGES} pages of {@link CONVERSATION_SCAN_PAGE_SIZE})
 * through them, run as the caller, and
 * splits the conversations those rows belong to with `check`. Built
 * from {@link PickCallerScope}, so it carries no side-effecting params. Throws when a page fails.
 */
export async function ScanCheckedConversations(
    provider: IMetadataProvider,
    user: UserInfo,
    kind: AnchoredScopeKind,
    callerScope: RunViewParams,
    scope: ConversationReadScope,
    check: ReadableConversationCheck
): Promise<CheckedConversationScan> {
    const base: RunViewParams = {
        ...callerScope,
        ExtraFilter: AndFilter(callerScope.ExtraFilter, BuildCheckedPredicate(provider, kind, scope)),
        Fields: kind === 'conversations' ? ['ID'] : ['ID', 'ConversationID']
    };
    const rv = RunView.FromMetadataProvider(provider);
    // A scan that cannot finish within its pages is not started.
    const counted = await rv.RunView(MarkInternalAnchoredQuery({ ...base, Fields: undefined, ResultType: 'count_only' }), user);
    if (!counted?.Success) {
        throw new Error(`checked conversation count failed: ${counted?.ErrorMessage ?? 'no result'}`);
    }
    if ((counted.TotalRowCount ?? counted.RowCount ?? 0) > CONVERSATION_SCAN_PAGE_SIZE * CONVERSATION_SCAN_MAX_PAGES) {
        return { Readable: [], Unreadable: [], Complete: false };
    }
    const readable = new Map<string, string>();
    const unreadable = new Map<string, string>();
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
        const allowed = await check(conversationIds);
        for (const id of conversationIds) {
            const norm = NormalizeUUID(id);
            (allowed.has(norm) ? readable : unreadable).set(norm, id);
        }
        const lastId = String(res.Results[res.Results.length - 1]?.ID ?? '').trim();
        if (res.Results.length < CONVERSATION_SCAN_PAGE_SIZE || !IsValidUUID(lastId)) {
            return { Readable: [...readable.values()], Unreadable: [...unreadable.values()], Complete: res.Results.length < CONVERSATION_SCAN_PAGE_SIZE };
        }
        afterKey = CompositeKey.FromID(lastId); // first-pk-ok: keyset cursor on MJ: Conversations / MJ: Conversation Details, whose single key is the UUID ID
    }
    return { Readable: [...readable.values()], Unreadable: [...unreadable.values()], Complete: false };
}
