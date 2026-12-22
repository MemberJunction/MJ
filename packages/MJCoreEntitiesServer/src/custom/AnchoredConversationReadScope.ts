import { CompositeKey, IMetadataProvider, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import { INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS } from '@memberjunction/core-entities';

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
 * Identifiers are quoted the way the provider's platform reads them ({@link quoterFor}), so the
 * field-security check reads a subquery alias's columns as that alias's, on either platform.
 */

/** Which of the two guarded entities a run targets. */
export type AnchoredScopeKind = 'conversations' | 'details';

/**
 * Bounds on the checked-conversation scan and on the ID lists the predicates inline. Tests lower
 * these to reach the bounds with small tables; nothing else changes them.
 */
export const ConversationScanLimits = {
    /** Rows read per keyset page of the scan. */
    PageSize: 2000,
    /** Keyset pages read per scan, at most (500,000 rows). Past this the scan is incomplete. */
    MaxPages: 250,
    /** Shared conversation and folder IDs inlined into one predicate, at most, per list (in `IN` lists of 200). */
    MaxInlineIds: 25000,
    /** Readable checked conversations a counted run names, at most (as one JSON array literal). */
    MaxReadableIds: 100000
};
/** UUID literals per SQL `IN (...)` list. */
const UUID_IN_CHUNK_SIZE = 200;

/**
 * Two predicates over `MJ: Conversations` columns; see the module comment. They are only ever used
 * ORed together, or the checked one alone for the scan, so a conversation may match both.
 */
export interface ConversationReadScope {
    /** The entity the predicates are written for. */
    readonly Kind: AnchoredScopeKind;
    readonly DirectSQL: string;
    readonly CheckedSQL: string;
    /** {@link DirectSQL} over a `MJ: Conversations` subquery's alias, for {@link BuildReadablePredicate}. */
    readonly DirectSubquerySQL: string;
    /** What {@link DirectSQL} is built from, for {@link BuildReadablePredicate}'s SQL Server joins. */
    readonly Direct: Pick<ConversationReadScopeInputs, 'OwnerUserID' | 'SharedConversationIds'>;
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
 * How the `PreRunView` hook scoped a counted run, read back by the `PostRunView` hook:
 * - `exact`: the run matches only rows the caller may read ({@link BuildReadablePredicate}), so its
 *   pages and its total describe the same rows;
 * - `failed`: the check could not finish; the run matches no rows and is reported as failed.
 */
export type AnchoredScopeState = { readonly Mode: 'exact' | 'failed' };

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

/** Quotes one identifier. */
type Quote = (name: string) => string;

/** From the provider's `PlatformKey`, else its class name, as `ClientClauseScreen.DialectFor` reads it. */
function isPostgres(provider: IMetadataProvider): boolean {
    const platform = (provider as { PlatformKey?: unknown }).PlatformKey;
    return /postgres/i.test(typeof platform === 'string' ? platform : provider.constructor?.name ?? '');
}

/** Double quotes on PostgreSQL, brackets elsewhere. */
function quoterFor(provider: IMetadataProvider): Quote {
    return isPostgres(provider) ? (name) => `"${name}"` : (name) => `[${name}]`;
}

function entityViewSQL(provider: IMetadataProvider, entityName: string, defaultView: string): string {
    const entity = provider.EntityByName?.(entityName);
    const schema = entity?.SchemaName?.trim() || '__mj';
    const view = entity?.BaseView?.trim() || defaultView;
    if (!/^\w+$/.test(schema) || !/^\w+$/.test(view)) {
        throw new Error(`Unexpected schema or view name for ${entityName}: ${schema}.${view}`);
    }
    const q = quoterFor(provider);
    return `${q(schema)}.${q(view)}`;
}

/** Alias of the `MJ: Conversations` view inside a details subquery. */
const CONVERSATION_ALIAS = '_mj_c';
/** Alias of the `MJ: Projects` view inside a folder subquery. */
const PROJECT_ALIAS = '_mj_p';

/**
 * A `MJ: Conversations` column as `kind`'s predicate names it: bare for conversations, qualified by
 * the subquery alias for details, so the field-security check binds it to `MJ: Conversations` only.
 */
function columnFor(kind: AnchoredScopeKind, q: Quote): (name: string) => string {
    return kind === 'conversations' ? q : (name) => `${CONVERSATION_ALIAS}.${q(name)}`;
}

/** Applies a predicate over `scope`'s conversation columns to the entity it was built for. */
function scopeToKind(provider: IMetadataProvider, scope: ConversationReadScope, conversationWhere: string): string {
    if (scope.Kind === 'conversations') {
        return conversationWhere;
    }
    const view = entityViewSQL(provider, 'MJ: Conversations', 'vwConversations');
    const q = quoterFor(provider);
    return `${q('ConversationID')} IN (SELECT ${CONVERSATION_ALIAS}.${q('ID')} FROM ${view} ${CONVERSATION_ALIAS} WHERE ${conversationWhere})`;
}

function userLiteral(userId: string): string {
    if (!IsValidUUID(userId)) {
        throw new Error(`Expected a user ID, got: ${userId}`);
    }
    return `'${EscapeSQLString(userId)}'`;
}

/** An ID list that fits inline, else null. */
function inlineIdList(column: string, ids: readonly string[]): string | null {
    return ids.length <= ConversationScanLimits.MaxInlineIds ? BuildChunkedUuidInClause(column, ids) : null;
}

/**
 * Anchored threads the rule's check may let the caller read: those on records of entities they may
 * read (naming the smaller of the readable and unreadable entity sets), plus threads with no linked
 * record, which the check lets through.
 */
function anchoredCandidateSQL(c: (name: string) => string, access: EntityAccess): string {
    if (access.UnreadableEntityIds.length === 0) {
        return `${c('AnchorType')} IS NOT NULL`;
    }
    const byReadable = access.ReadableEntityIds.length <= access.UnreadableEntityIds.length;
    const named = BuildChunkedUuidInClause(c('LinkedEntityID'), byReadable ? access.ReadableEntityIds : access.UnreadableEntityIds);
    const linkedOk = named ? (byReadable ? named : `NOT ${named}`) : null;
    const unlinked = `${c('LinkedEntityID')} IS NULL OR ${c('LinkedRecordID')} IS NULL OR ${c('LinkedRecordID')} = ''`;
    return `(${c('AnchorType')} IS NOT NULL AND (${linkedOk ? `${unlinked} OR ${linkedOk}` : unlinked}))`;
}

/**
 * Conversations whose `AdditionalData` turns on folder inheritance, matched with the same spellings as
 * `INHERIT_FOLDER_ACCESS_SQL_CLAUSE`; the server refuses to save a value the SQL and the rule read differently.
 */
function inheritsSQL(c: (name: string) => string): string {
    return `(${INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS.map((s) => `${c('AdditionalData')} LIKE '%${EscapeSQLString(s)}%'`).join(' OR ')})`;
}

/**
 * Unanchored conversations that turn on folder inheritance, in a folder the caller may read: their
 * own, a Public one (no owner), or one shared with them; any folder when the shared folders do not
 * fit inline. The rule's check decides each one.
 */
function folderCandidateSQL(provider: IMetadataProvider, c: (name: string) => string, ownerUserId: string, sharedFolderIds: readonly string[]): string {
    const inherits = `${c('ProjectID')} IS NOT NULL AND ${inheritsSQL(c)}`;
    if (sharedFolderIds.length > ConversationScanLimits.MaxInlineIds) {
        return `(${inherits})`;
    }
    const projects = entityViewSQL(provider, 'MJ: Projects', 'vwProjects');
    const q = quoterFor(provider);
    const p = (name: string): string => `${PROJECT_ALIAS}.${q(name)}`;
    const ownOrPublic =
        `${c('ProjectID')} IN (SELECT ${p('ID')} FROM ${projects} ${PROJECT_ALIAS} ` +
        `WHERE ${p('OwnerUserID')} IS NULL OR ${p('OwnerUserID')} = ${userLiteral(ownerUserId)})`;
    const sharedIn = BuildChunkedUuidInClause(c('ProjectID'), sharedFolderIds);
    return `(${inherits} AND (${sharedIn ? `${ownOrPublic} OR ${sharedIn}` : ownOrPublic}))`;
}

/** Unanchored conversations the caller may always read: their own or shared with them, or every one when the owner rule does not apply. */
function directSQL(c: (name: string) => string, inputs: ConversationReadScopeInputs): string {
    if (inputs.OwnerUserID === null) {
        return `${c('AnchorType')} IS NULL`;
    }
    const sharedIn = inlineIdList(c('ID'), inputs.SharedConversationIds);
    const user = userLiteral(inputs.OwnerUserID);
    const ownOrShared = sharedIn ? `(${c('UserID')} = ${user} OR ${sharedIn})` : `${c('UserID')} = ${user}`;
    return `(${c('AnchorType')} IS NULL AND ${ownOrShared})`;
}

/** The caller's {@link ConversationReadScope} for runs of `kind`. */
export function BuildConversationReadScope(provider: IMetadataProvider, kind: AnchoredScopeKind, inputs: ConversationReadScopeInputs): ConversationReadScope {
    const q = quoterFor(provider);
    const c = columnFor(kind, q);
    const anchored = anchoredCandidateSQL(c, inputs);
    const direct = {
        Kind: kind,
        DirectSQL: directSQL(c, inputs),
        DirectSubquerySQL: directSQL(columnFor('details', q), inputs),
        Direct: { OwnerUserID: inputs.OwnerUserID, SharedConversationIds: inputs.SharedConversationIds }
    };
    if (inputs.OwnerUserID === null) {
        return { ...direct, CheckedSQL: anchored };
    }
    const user = userLiteral(inputs.OwnerUserID);
    // NULL-safe "not the caller's own". Shared conversations are not left out here: the checked part
    // is always ORed with the direct one, so a shared conversation in a folder may sit in both, and
    // the scan's SQL stays the same size however many conversations are shared with the caller.
    const notOwn = `(${c('UserID')} IS NULL OR ${c('UserID')} <> ${user})`;
    // When the shares do not fit inline, every other unanchored conversation goes to the check.
    const unshared = inputs.SharedConversationIds.length > ConversationScanLimits.MaxInlineIds
        ? ''
        : ` AND ${folderCandidateSQL(provider, c, inputs.OwnerUserID, inputs.SharedFolderIds)}`;
    return {
        ...direct,
        CheckedSQL: `(${anchored} OR (${c('AnchorType')} IS NULL AND ${notOwn}${unshared}))`
    };
}

/** Rows in the direct or checked conversations: every row the caller may read, and the checked rest. */
export function BuildCandidatePredicate(provider: IMetadataProvider, scope: ConversationReadScope): string {
    return scopeToKind(provider, scope, `${scope.DirectSQL} OR ${scope.CheckedSQL}`);
}

/** Rows in the direct conversations, which the caller may always read. */
export function BuildDirectPredicate(provider: IMetadataProvider, scope: ConversationReadScope): string {
    return scopeToKind(provider, scope, scope.DirectSQL);
}

/** Rows in the checked conversations. */
export function BuildCheckedPredicate(provider: IMetadataProvider, scope: ConversationReadScope): string {
    return scopeToKind(provider, scope, scope.CheckedSQL);
}

/** A predicate no row matches: what a run whose check cannot finish is limited to. */
export const NO_ROWS_PREDICATE = '1 = 0';

/** Alias of the JSON array of readable conversation IDs inside {@link BuildReadablePredicate}'s subquery on PostgreSQL. */
const READABLE_ALIAS = '_mj_r';
/** Aliases of the readable and shared conversation IDs joined in on SQL Server. */
const NAMED_ALIAS = '_mj_n';
const SHARED_ALIAS = '_mj_s';
/** SQL Server's largest `TOP`, which returns every row. */
const TOP_ALL = 2147483647;

function jsonArrayLiteral(ids: readonly string[]): string {
    if (!ids.every((id) => IsValidUUID(id))) {
        throw new Error('Expected conversation IDs');
    }
    return EscapeSQLString(JSON.stringify(ids));
}

/** `ids` as a SQL Server table source named `alias`, typed as the ID column: an untyped `OPENJSON` plans badly on large tables. */
function openJsonSQL(ids: readonly string[], alias: string): string {
    return `OPENJSON(N'${jsonArrayLiteral(ids)}') WITH ([ID] UNIQUEIDENTIFIER '$') ${alias}`;
}

/**
 * The conversations shared with the caller that SQL Server joins in: the valid ones, once each, or
 * none when they do not fit inline ({@link directSQL} leaves them to the check then).
 */
function joinedShares(shared: readonly string[]): string[] {
    if (shared.length > ConversationScanLimits.MaxInlineIds) {
        return [];
    }
    return [...new Set(shared.map((id) => id.trim()).filter((id) => IsValidUUID(id)))];
}

/**
 * SQL Server: the direct conversations and the `named` ones, as hash joins against JSON arrays.
 * SQL Server guesses a small fixed row count for `OPENJSON`, so an `IN` over it, ORed with the
 * direct part, can compare every conversation with every named ID; the hash joins and the `TOP`
 * keep the plan to one pass over conversations.
 */
function readableSqlServerSQL(provider: IMetadataProvider, scope: ConversationReadScope, named: readonly string[]): string {
    const view = entityViewSQL(provider, 'MJ: Conversations', 'vwConversations');
    const c = (name: string): string => `${CONVERSATION_ALIAS}.[${name}]`;
    const joins = [`LEFT HASH JOIN ${openJsonSQL(named, NAMED_ALIAS)} ON ${NAMED_ALIAS}.[ID] = ${c('ID')}`];
    let direct = `${c('AnchorType')} IS NULL`;
    const owner = scope.Direct.OwnerUserID;
    if (owner !== null) {
        const own = `${c('UserID')} = ${userLiteral(owner)}`;
        const shared = joinedShares(scope.Direct.SharedConversationIds);
        if (shared.length > 0) {
            joins.push(`LEFT HASH JOIN ${openJsonSQL(shared, SHARED_ALIAS)} ON ${SHARED_ALIAS}.[ID] = ${c('ID')}`);
        }
        direct = `(${direct} AND ${shared.length > 0 ? `(${own} OR ${SHARED_ALIAS}.[ID] IS NOT NULL)` : own})`;
    }
    const column = scope.Kind === 'conversations' ? '[ID]' : '[ConversationID]';
    return (
        `${column} IN (SELECT TOP (${TOP_ALL}) ${c('ID')} FROM ${view} ${CONVERSATION_ALIAS} ${joins.join(' ')} ` +
        `WHERE ${direct} OR ${NAMED_ALIAS}.[ID] IS NOT NULL)`
    );
}

/** PostgreSQL: the direct conversations and the `named` ones, from one typed JSON array, in one subquery. */
function readablePostgresSQL(provider: IMetadataProvider, scope: ConversationReadScope, named: readonly string[]): string {
    const view = entityViewSQL(provider, 'MJ: Conversations', 'vwConversations');
    const q = quoterFor(provider);
    const id = `${CONVERSATION_ALIAS}.${q('ID')}`;
    const ids = `SELECT CAST(${READABLE_ALIAS}."value" AS UUID) FROM jsonb_array_elements_text(CAST('${jsonArrayLiteral(named)}' AS JSONB)) ${READABLE_ALIAS}`;
    const column = q(scope.Kind === 'conversations' ? 'ID' : 'ConversationID');
    return `${column} IN (SELECT ${id} FROM ${view} ${CONVERSATION_ALIAS} WHERE ${scope.DirectSubquerySQL} OR ${id} IN (${ids}))`;
}

/**
 * Rows the caller may read, given a scan of the run's checked conversations: rows of the direct
 * conversations and of the readable checked conversations the scan found, named by ID. Counts
 * name only readable conversations, never the unreadable ones, so a run's pages and its SQL total
 * match only rows the rule's check passed, and describe the same rows. Both parts sit in one
 * subquery over conversations, with the readable IDs as one typed JSON array:
 * - PostgreSQL: `ID IN (SELECT ID FROM conversations WHERE <direct> OR ID IN (<readable IDs from JSON>))`;
 * - SQL Server: `ID IN (SELECT TOP (...) ID FROM conversations LEFT HASH JOIN <readable IDs> LEFT HASH
 *   JOIN <shared IDs> WHERE <direct, shares by join> OR <readable ID joined>)`, which SQL Server
 *   plans far faster than the PostgreSQL shape.
 * Plain `IN` lists of that many IDs, or the JSON array ORed outside the subquery, are much slower
 * on SQL Server; filters may not use `UNION`.
 *
 * The named IDs need no checked-conversation condition: each one passed the rule's check. At most
 * {@link ConversationScanLimits.MaxReadableIds} are named, the first by ID; past that, and past an
 * incomplete scan, the rest are left out ({@link ScanLimitReached}).
 */
export function BuildReadablePredicate(provider: IMetadataProvider, scope: ConversationReadScope, scan: CheckedConversationScan): string {
    const named = [...new Set(scan.Readable.map((r) => NormalizeUUID(r)))].sort().slice(0, ConversationScanLimits.MaxReadableIds);
    if (named.length === 0) {
        return scopeToKind(provider, scope, scope.DirectSQL);
    }
    return isPostgres(provider) ? readablePostgresSQL(provider, scope, named) : readableSqlServerSQL(provider, scope, named);
}

/**
 * Why a run scoped from `scan` leaves readable rows out, or null when it does not: the scan
 * stopped at its page cap, or more readable checked conversations were found than are named.
 */
export function ScanLimitReached(scan: CheckedConversationScan): string | null {
    const { PageSize, MaxPages, MaxReadableIds } = ConversationScanLimits;
    if (!scan.Complete) {
        return `the scan stopped after ${PageSize * MaxPages} checked rows`;
    }
    if (scan.Readable.length > MaxReadableIds) {
        return `${scan.Readable.length} readable checked conversations were found and ${MaxReadableIds} are named`;
    }
    return null;
}

/** The conversation each scanned row belongs to: itself, or a detail's conversation. */
function conversationIdOf(kind: AnchoredScopeKind, row: ScanRow): string {
    return String((kind === 'conversations' ? row.ID : row.ConversationID) ?? '').trim();
}

/**
 * Pages by `ID` (at most {@link ConversationScanLimits.MaxPages} pages of
 * {@link ConversationScanLimits.PageSize}) through the caller's own run limited to rows of checked
 * conversations, run as the caller, and splits the conversations those rows belong to with
 * `check`. Built from {@link PickCallerScope}, so it carries no side-effecting params. Throws when a
 * read fails.
 */
export async function ScanCheckedConversations(
    provider: IMetadataProvider,
    user: UserInfo,
    callerScope: RunViewParams,
    scope: ConversationReadScope,
    check: ReadableConversationCheck
): Promise<CheckedConversationScan> {
    const kind = scope.Kind;
    const { PageSize: pageSize, MaxPages: maxPages } = ConversationScanLimits;
    const base: RunViewParams = {
        ...callerScope,
        ExtraFilter: AndFilter(callerScope.ExtraFilter, BuildCheckedPredicate(provider, scope)),
        Fields: kind === 'conversations' ? ['ID'] : ['ID', 'ConversationID']
    };
    const rv = RunView.FromMetadataProvider(provider);
    const readable = new Map<string, string>();
    const unreadable = new Map<string, string>();
    let afterKey: CompositeKey | undefined;
    for (let page = 0; page < maxPages; page++) {
        // Keyset pages are bounded by MaxRows; IgnoreMaxRows would lift that bound.
        const pageParams = MarkInternalAnchoredQuery({
            ...base,
            OrderBy: 'ID ASC',
            AfterKey: afterKey,
            MaxRows: pageSize,
            SkipTotalRowCount: true,
            ResultType: 'simple'
        });
        const res = await rv.RunView<ScanRow>(pageParams, user);
        if (!res?.Success || !Array.isArray(res.Results)) {
            throw new Error(`conversation page ${page + 1} failed: ${res?.ErrorMessage ?? 'no result'}`);
        }
        // Rows of one conversation spread over many pages; each conversation is checked once.
        const conversationIds = [...new Set(res.Results.map((row) => conversationIdOf(kind, row)).filter((id) => IsValidUUID(id)))]
            .filter((id) => !readable.has(NormalizeUUID(id)) && !unreadable.has(NormalizeUUID(id)));
        const allowed = conversationIds.length > 0 ? await check(conversationIds) : new Set<string>();
        for (const id of conversationIds) {
            const norm = NormalizeUUID(id);
            (allowed.has(norm) ? readable : unreadable).set(norm, id);
        }
        const lastId = String(res.Results[res.Results.length - 1]?.ID ?? '').trim();
        const finished = res.Results.length < pageSize;
        if (finished || !IsValidUUID(lastId)) {
            return { Readable: [...readable.values()], Unreadable: [...unreadable.values()], Complete: finished };
        }
        afterKey = CompositeKey.FromID(lastId); // first-pk-ok: keyset cursor on MJ: Conversations / MJ: Conversation Details, whose single key is the UUID ID
    }
    return { Readable: [...readable.values()], Unreadable: [...unreadable.values()], Complete: false };
}
