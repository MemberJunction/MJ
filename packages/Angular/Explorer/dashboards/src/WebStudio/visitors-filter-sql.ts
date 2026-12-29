/**
 * @fileoverview Pure, Angular-free builders for the server-side `ExtraFilter` the Web Studio
 * "Visitors" engagement stream sends to `MJ: Engagement Events`.
 *
 * Every predicate is written to run unchanged on SQL Server AND PostgreSQL and to pass the GraphQL
 * boundary screen (`ResolverBase.assertClientClauseUsesEntityBaseViews` → `ClientClauseScreen`) plus
 * `PostgreSQLDataProvider.TransformExternalSQLClause` — pinned by an execution-backed probe in
 * `packages/MJServer/src/__tests__/WebStudioVisitorsFilter.screen.test.ts`:
 * - Stream columns (`EventType`, `Channel`, `IsMachineEvent`, `PageURL`, `UTMSource`, `UTMCampaign`,
 *   `SourceEntity`, `SourceRecordID`, `SplitTestVariantID`, `VisitorID`) are fields of
 *   `MJ: Engagement Events`, so the PostgreSQL provider quotes them automatically.
 * - The `MJ: Visitors` / `MJ: Users` subqueries target each entity's base view as `[schema].[view]`
 *   with bracketed columns — `PostgreSQLDataProvider.quoteIdentifiersInSQL` turns `[Name]` into
 *   `"Name"`. Those columns are not fields of `MJ: Engagement Events`, so they would not be
 *   auto-quoted bare.
 * - Search text is NEVER interpolated: every `LIKE` compares against the bound `@pattern`
 *   parameter (`RunViewParams.Parameters`) with `ESCAPE '!'`. The resolver refuses a backslash in
 *   a client literal, so `ESCAPE '\'` cannot cross the GraphQL boundary; `!` can, and the pattern
 *   escapes `!`, `%`, `_` and `[` with it. Other literals pass through `EscapeSQLString`.
 */
import type { RunViewParameters } from '@memberjunction/core';
import type { MJPageEntity, MJSplitTestVariantEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID } from '@memberjunction/global';
import { PagePath, VisitorStreamFilters } from './visitors-view-model';

/** Schema + base view of an entity read by a subquery (`MJ: Visitors`, `MJ: Users`). */
export interface EntityBaseViewRef {
    SchemaName: string;
    BaseView: string;
}

/** Fallback when the provider has no `MJ: Visitors` metadata (core schema + generated view). */
export const DEFAULT_VISITOR_BASE_VIEW: EntityBaseViewRef = { SchemaName: '__mj', BaseView: 'vwVisitors' };

/** Name of the bound search parameter (`@pattern` in the filter, `pattern` in `Parameters`). */
export const SEARCH_PATTERN_PARAM = 'pattern';
/** `LIKE … ESCAPE` character: not a backslash, which the GraphQL boundary refuses inside a literal. */
export const LIKE_ESCAPE_CHAR = '!';

/**
 * Identifiers the PostgreSQL provider's bracket conversion turns into `"name"` (`\w` start, then
 * word characters). Anything else (`my-crm`) would reach PostgreSQL still bracketed.
 */
const PORTABLE_IDENTIFIER = /^[A-Za-z_]\w*$/;

/** Cached lookup rows the search matches against (page paths / names, variant keys / names). */
export type SearchPageRow = Pick<MJPageEntity, 'ID' | 'Name' | 'Slug' | 'ParentPageID'>;
export type SearchVariantRow = Pick<MJSplitTestVariantEntity, 'ID' | 'VariantKey' | 'Name'>;

/** IDs resolved client-side (from the cached lookups) for a search needle; each becomes an `IN (...)`. */
export interface StreamSearchMatches {
    PageIDs: readonly string[];
    VariantIDs: readonly string[];
}

/** Where the stream's subqueries read: `MJ: Visitors`, and `MJ: Users` when the provider has it. */
export interface StreamSubqueryViews {
    Visitors: EntityBaseViewRef;
    /** `null` when `MJ: Users` is not in the provider's metadata (linked-user search is skipped). */
    Users: EntityBaseViewRef | null;
}

/** A complete `ExtraFilter` plus the bound parameters it references. */
export interface StreamFilterSQL {
    ExtraFilter: string;
    /** Present only when the filter references `@pattern`. */
    Parameters?: RunViewParameters;
}

/** No resolved matches. */
export function EmptySearchMatches(): StreamSearchMatches {
    return { PageIDs: [], VariantIDs: [] };
}

/**
 * Schema + base view from entity metadata, validated as portable identifiers. Throws a clear
 * configuration error rather than emitting a reference PostgreSQL cannot read.
 */
export function ResolveEntityBaseView(entity: Partial<EntityBaseViewRef> | null | undefined, fallback: EntityBaseViewRef): EntityBaseViewRef {
    const view: EntityBaseViewRef = {
        SchemaName: entity?.SchemaName?.trim() || fallback.SchemaName,
        BaseView: entity?.BaseView?.trim() || fallback.BaseView,
    };
    for (const name of [view.SchemaName, view.BaseView]) {
        if (!PORTABLE_IDENTIFIER.test(name)) {
            throw new Error(`Visitors: the base view name '${name}' is not a portable SQL identifier (letters, digits and underscores, not starting with a digit).`);
        }
    }
    return view;
}

/** `MJ: Visitors` base view, falling back to {@link DEFAULT_VISITOR_BASE_VIEW}. */
export function ResolveVisitorBaseView(entity: Partial<EntityBaseViewRef> | null | undefined): EntityBaseViewRef {
    return ResolveEntityBaseView(entity, DEFAULT_VISITOR_BASE_VIEW);
}

/** `[schema].[view]` (both parts already validated by {@link ResolveEntityBaseView}). */
export function VisitorViewRef(view: EntityBaseViewRef): string {
    return `[${view.SchemaName}].[${view.BaseView}]`;
}

/** Normalized search needle: null bytes removed, trimmed + lower-cased (empty = no search). */
export function SearchNeedle(text: string | null | undefined): string {
    return (text ?? '').replace(/\0/g, '').trim().toLowerCase();
}

/**
 * The bound `LIKE` value for a contains-search: the lower-cased needle with `!`, `%`, `_` and `[`
 * escaped by {@link LIKE_ESCAPE_CHAR}, wrapped in `%…%`. Quotes and backslashes are plain data.
 */
export function BuildLikeContainsPattern(text: string): string {
    const escaped = SearchNeedle(text).replace(/[!%_[]/g, (ch) => `${LIKE_ESCAPE_CHAR}${ch}`);
    return `%${escaped}%`;
}

/** `LOWER(column) LIKE @pattern ESCAPE '!'`. */
export function LikeContainsPredicate(column: string): string {
    return `LOWER(${column}) LIKE @${SEARCH_PATTERN_PARAM} ESCAPE '${LIKE_ESCAPE_CHAR}'`;
}

/** `'a', 'b'` — each value quote-escaped (empty input yields an empty string). */
export function SqlStringList(values: readonly string[]): string {
    return values.map((v) => `'${EscapeSQLString(v)}'`).join(', ');
}

/** `ID IN ('a', 'b')` for a narrow by-ID read; `1 = 0` (matches nothing) for an empty list. */
export function BuildIDInFilter(ids: readonly string[]): string {
    return ids.length > 0 ? `ID IN (${SqlStringList(ids)})` : '1 = 0';
}

/** IDs of cached pages whose full path or name contains the needle. */
export function MatchPageIDs(pages: readonly SearchPageRow[], text: string): string[] {
    const needle = SearchNeedle(text);
    if (!needle) return [];
    const byID = IndexByUUID(pages);
    return pages.filter((p) => PagePath(p, byID).toLowerCase().includes(needle) || (p.Name ?? '').toLowerCase().includes(needle)).map((p) => p.ID);
}

/** IDs of cached split-test variants whose key or name contains the needle. */
export function MatchVariantIDs(variants: readonly SearchVariantRow[], text: string): string[] {
    const needle = SearchNeedle(text);
    if (!needle) return [];
    return variants.filter((v) => (v.VariantKey ?? '').toLowerCase().includes(needle) || (v.Name ?? '').toLowerCase().includes(needle)).map((v) => v.ID);
}

/** Identity filter; `Anonymous` also covers events that carry no visitor at all. */
export function BuildIdentityClause(identity: string, view: EntityBaseViewRef): string {
    const subquery = `SELECT [ID] FROM ${VisitorViewRef(view)} WHERE [IdentityConfidence] = '${EscapeSQLString(identity)}'`;
    return identity === 'Anonymous' ? `(VisitorID IS NULL OR VisitorID IN (${subquery}))` : `VisitorID IN (${subquery})`;
}

/**
 * Visitors linked to an `MJ: Users` row whose name matches — resolved entirely server-side, so no
 * user list is fetched or truncated. Both sides are compared lower-cased text (`PrincipalRecordID`
 * is a polymorphic text reference; `ID` is a UUID cast to text).
 */
export function BuildLinkedUserSearchPredicate(users: EntityBaseViewRef): string {
    const userIDs = `SELECT LOWER(CAST([ID] AS VARCHAR(36))) FROM ${VisitorViewRef(users)} WHERE ${LikeContainsPredicate('[Name]')}`;
    return `([PrincipalEntity] = 'MJ: Users' AND LOWER([PrincipalRecordID]) IN (${userIDs}))`;
}

/** Visitor subquery for search: hashed key, identity, enrichment profile, and linked users by name. */
export function BuildVisitorSearchClause(views: StreamSubqueryViews): string {
    const predicates = ['[VisitorKeyHash]', '[IdentityConfidence]', '[EnrichmentProfile]'].map(LikeContainsPredicate);
    if (views.Users) predicates.push(BuildLinkedUserSearchPredicate(views.Users));
    return `VisitorID IN (SELECT [ID] FROM ${VisitorViewRef(views.Visitors)} WHERE ${predicates.join(' OR ')})`;
}

/** OR-group of every searchable column plus the resolved page / variant / visitor matches (`''` = no search). */
export function BuildSearchClause(text: string, views: StreamSubqueryViews, matches: StreamSearchMatches): string {
    if (!SearchNeedle(text)) return '';
    const predicates = ['EventType', 'Channel', 'PageURL', 'UTMSource', 'UTMCampaign'].map(LikeContainsPredicate);
    if (matches.PageIDs.length > 0) {
        const lowered = matches.PageIDs.map((id) => id.toLowerCase());
        predicates.push(`(SourceEntity = 'MJ: Pages' AND LOWER(SourceRecordID) IN (${SqlStringList(lowered)}))`);
    }
    if (matches.VariantIDs.length > 0) predicates.push(`SplitTestVariantID IN (${SqlStringList(matches.VariantIDs)})`);
    predicates.push(BuildVisitorSearchClause(views));
    return `(${predicates.join(' OR ')})`;
}

/** Dropdown + chip filters (event type, channel, traffic, identity) as AND-able predicates. */
export function BuildFilterClauses(filters: VisitorStreamFilters, view: EntityBaseViewRef): string[] {
    const clauses: string[] = [];
    if (filters.EventType) clauses.push(`EventType = '${EscapeSQLString(filters.EventType)}'`);
    if (filters.Channel) clauses.push(`Channel = '${EscapeSQLString(filters.Channel)}'`);
    if (filters.Traffic === 'Human') clauses.push('IsMachineEvent = 0');
    if (filters.Traffic === 'Machine') clauses.push('IsMachineEvent = 1');
    if (filters.IdentityConfidence) clauses.push(BuildIdentityClause(filters.IdentityConfidence, view));
    return clauses;
}

/** The complete stream filter (`ExtraFilter` `''` when nothing is filtered) and its bound parameters. */
export function BuildStreamFilter(filters: VisitorStreamFilters, views: StreamSubqueryViews, matches: StreamSearchMatches): StreamFilterSQL {
    const clauses = BuildFilterClauses(filters, views.Visitors);
    const search = BuildSearchClause(filters.SearchText, views, matches);
    if (!search) return { ExtraFilter: clauses.join(' AND ') };
    clauses.push(search);
    return { ExtraFilter: clauses.join(' AND '), Parameters: { [SEARCH_PATTERN_PARAM]: BuildLikeContainsPattern(filters.SearchText) } };
}
