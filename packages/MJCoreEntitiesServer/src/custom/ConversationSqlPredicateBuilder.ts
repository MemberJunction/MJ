import {
    AttachServerSecurityPredicate,
    CompositeKey,
    IMetadataProvider,
    LimitsConfigResolver,
    LogError,
    LogStatus,
    RunView,
    RunViewParams,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    FilterAnchoredConversationsForUser,
    INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS,
    MJResourcePermissionEntity,
    ResourcePermissionEngine,
    type MJConversationEntity,
} from '@memberjunction/core-entities';
import {
    ClientClauseScreen,
    GetServerRequestCache,
    RunWithServerRequestCache,
    UserCache,
} from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, MJGlobal, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { SplitTopLevelAndTerms } from '@memberjunction/sql-parser';
import {
    HydrateDetailConversationIds,
    MarkInternalConversationSecurityQuery,
    type ConversationEntityKind,
} from './ConversationChildReadHelpers';
import {
    ResolveSupportComplianceReadScope,
    UserHasSupportComplianceRole,
    type SupportComplianceReadScope,
} from './ConversationSupportAuditHelper';

/** `MJ: Resource Types.ID` for `MJ: Projects` (conversation folders). */
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';

/** `MJ: Roles.ID` for the built-in `Feedback Reviewer` role (Master Plan D4). */
export const FEEDBACK_REVIEWER_ROLE_ID = '7F1C4E92-5A8B-4D31-9C24-E6A8F1D203B1';

/** Returns true when `user` holds the built-in `Feedback Reviewer` role. */
export function UserHasFeedbackReviewerRole(user: UserInfo | undefined): boolean {
    if (!user?.UserRoles || user.UserRoles.length === 0) {
        return false;
    }
    return user.UserRoles.some(
        (ur) =>
            (ur.RoleID && UUIDsEqual(ur.RoleID, FEEDBACK_REVIEWER_ROLE_ID)) ||
            (ur.Role ?? '').trim().toLowerCase() === 'feedback reviewer'
    );
}

/**
 * Maximum UUID literals per SQL `IN (...)` chunk. Kept at 200 so generated predicates stay well
 * below SQL Server's 2,100-parameter / expression-tree stack ceiling and avoid deep PostgreSQL
 * parser recursion while keeping the number of OR chunks small.
 */
const UUID_IN_CHUNK_SIZE = 200;

/**
 * Default single-shot cap for anchored conversation pre-resolution before switching to bounded
 * keyset pagination + split exact counting. 2,000 rows keeps typical workspaces on a single fast
 * round-trip while bounding per-page memory on large installs with thousands of record comments
 * or field suggestions. Configurable via `SetAnchoredPrecomputeLimit()` for testing/tuning.
 */
export const DEFAULT_ANCHORED_PRECOMPUTE_LIMIT = 2000;

/**
 * Maximum readable anchored conversation IDs inlined into a paged SQL `IN (...)` predicate after
 * keyset overflow resolution (50 chunks of 200 UUIDs). Above this extreme single-user cardinality,
 * paged reads fall back to SQL superset + PostRunView filtering while still computing exact
 * `TotalRowCount` via the split exact counter.
 */
const MAX_INLINE_ANCHORED_IDS = 10000;

const ANCHORED_RESOLUTION_CACHE_NAMESPACE = 'conversation-anchored-resolution';
const ANCHORED_OVERFLOW_LOGGED_KEY = '___MJ_CONVERSATION_ANCHORED_OVERFLOW_LOGGED___';
const ANCHORED_COUNT_CEILING_LOGGED_KEY = '___MJ_CONVERSATION_ANCHORED_COUNT_CEILING_LOGGED___';
const AGENT_CHANNEL_PRERESOLVE_ERR_LOGGED_KEY = '___MJ_CONVERSATION_AGENT_CHANNEL_PRERESOLVE_ERR_LOGGED___';
const PROJECT_PRERESOLVE_ERR_LOGGED_KEY = '___MJ_CONVERSATION_PROJECT_PRERESOLVE_ERR_LOGGED___';
const ANCHORED_PRECOMPUTE_LIMIT_KEY = '___MJ_CONVERSATION_ANCHORED_PRECOMPUTE_LIMIT___';
const ANCHORED_MAX_KEYSET_PAGES_KEY = '___MJ_CONVERSATION_ANCHORED_MAX_KEYSET_PAGES___';
const ANCHORED_STATS_KEY = '___MJ_CONVERSATION_ANCHORED_STATS___';
const PARAMS_ANCHORED_RESOLUTION_SYMBOL = Symbol.for('__MJ_CONVERSATION_ANCHORED_RESOLUTION__');

/** Result returned by {@link CountReadableAnchoredMatchesKeyset}. */
export interface AnchoredKeysetCountResult {
    /** Readable anchored rows counted across scanned keyset pages (never above the true count). */
    readonly Count: number;
    /** True when the keyset scan hit the configured page ceiling or encountered a failed page. */
    readonly IsLowerBound: boolean;
    /** Reason `IsLowerBound` was set, when applicable. */
    readonly Reason?: 'ceiling' | 'page-error';
}

interface DirectChildKeysetRow {
    ID?: string;
    ConversationID?: string | null;
}

interface DetailChildKeysetRow {
    ID?: string;
    ConversationDetailID?: string | null;
}

export interface ConversationAnchoredResolutionStats {
    CandidateQueryCount: number;
    CacheHitCount: number;
    SkippedByFilterCount: number;
    OverflowCount: number;
    KeysetPagesScanned: number;
}

export interface AnchoredResolutionResult {
    readonly Ids: readonly string[];
    readonly Overflowed: boolean;
    readonly InlineCapExceeded: boolean;
    readonly Failed: boolean;
    /** Dialect-agnostic candidate filter on `MJ: Conversations` (null when skipped or 0 readable entities). */
    readonly AnchoredCandidateFilter: string | null;
}

export interface ConversationSqlPredicateResult {
    /** Dialect-quoted SQL predicate to attach via `AttachServerSecurityPredicate`. */
    readonly SQL: string;
    /** Dialect-quoted SQL predicate covering ONLY the non-anchored readable branches (exact). */
    readonly NonAnchoredSQL: string;
    /** Dialect-quoted SQL predicate selecting anchored candidate rows for the target entity, or null when none can match. */
    readonly AnchoredCandidateSQL: string | null;
    /**
     * True when `SQL` matches the exact readable set (so DB `count_only` and paged `TotalRowCount`
     * are exact when `PostRunView` removes zero rows).
     */
    readonly IsExact: boolean;
    /** True when anchored candidate pre-resolution exceeded `GetAnchoredPrecomputeLimit()`. */
    readonly AnchoredOverflowed: boolean;
    /** Resolved explicit Support & Compliance scope when applicable, else `null`. */
    readonly SupportScope: SupportComplianceReadScope | null;
}

interface AnchoredRowStub {
    ID?: string;
    LinkedEntityID?: string | null;
    LinkedRecordID?: string | null;
    AnchorType?: MJConversationEntity['AnchorType'] | null;
    AnchorKey?: string | null;
    AnchorMetadata?: string | null;
}

interface RequestAnchoredCacheState {
    ByScopeKey: Map<string, Promise<AnchoredResolutionResult>>;
    BaseScopeKeyByUser: Map<string, string>;
}

interface CallerAnchoredNarrowing {
    SkipAnchored: boolean;
    PinnedLinkedEntityId: string | null;
    PinnedLinkedRecordId: string | null;
    PinnedUserId: string | null;
    PinnedProjectId: string | null;
    PinnedConversationIds: string[] | null;
}

function getGlobalStore(): Record<string, unknown> {
    return MJGlobal.Instance.GetGlobalObjectStore() as Record<string, unknown>;
}

function getRequestAnchoredCache(): RequestAnchoredCacheState | null {
    return GetServerRequestCache<RequestAnchoredCacheState>(ANCHORED_RESOLUTION_CACHE_NAMESPACE, () => ({
        ByScopeKey: new Map<string, Promise<AnchoredResolutionResult>>(),
        BaseScopeKeyByUser: new Map<string, string>(),
    }));
}

function getStatsObject(): ConversationAnchoredResolutionStats {
    const store = getGlobalStore();
    let stats = store[ANCHORED_STATS_KEY] as ConversationAnchoredResolutionStats | undefined;
    if (!stats) {
        stats = {
            CandidateQueryCount: 0,
            CacheHitCount: 0,
            SkippedByFilterCount: 0,
            OverflowCount: 0,
            KeysetPagesScanned: 0,
        };
        store[ANCHORED_STATS_KEY] = stats;
    }
    return stats;
}

/** Returns diagnostic counters for anchored pre-resolution queries, cache hits, skips, and overflows. */
export function GetConversationAnchoredPreResolutionStats(): Readonly<ConversationAnchoredResolutionStats> {
    return { ...getStatsObject() };
}

/** Resets diagnostic counters for anchored pre-resolution (intended for unit/integration tests). */
export function ResetConversationAnchoredPreResolutionStats(): void {
    const stats = getStatsObject();
    stats.CandidateQueryCount = 0;
    stats.CacheHitCount = 0;
    stats.SkippedByFilterCount = 0;
    stats.OverflowCount = 0;
    stats.KeysetPagesScanned = 0;
}

/** Returns the active anchored conversation pre-resolution limit (defaults to `DEFAULT_ANCHORED_PRECOMPUTE_LIMIT`). */
export function GetAnchoredPrecomputeLimit(): number {
    const configured = getGlobalStore()[ANCHORED_PRECOMPUTE_LIMIT_KEY];
    if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 1) {
        return Math.floor(configured);
    }
    return DEFAULT_ANCHORED_PRECOMPUTE_LIMIT;
}

/**
 * Overrides the anchored conversation pre-resolution limit (pass `null` to restore default 2,000).
 * Intended for tests and operator tuning.
 */
export function SetAnchoredPrecomputeLimit(limit: number | null): void {
    const store = getGlobalStore();
    if (limit === null || !Number.isFinite(limit) || limit < 1) {
        delete store[ANCHORED_PRECOMPUTE_LIMIT_KEY];
        return;
    }
    store[ANCHORED_PRECOMPUTE_LIMIT_KEY] = Math.floor(limit);
}

/** Resets the process-wide "overflow already logged" latches (intended for unit/integration tests). */
export function ResetAnchoredOverflowLogForTest(): void {
    const store = getGlobalStore();
    delete store[ANCHORED_OVERFLOW_LOGGED_KEY];
    delete store[ANCHORED_COUNT_CEILING_LOGGED_KEY];
    delete store[AGENT_CHANNEL_PRERESOLVE_ERR_LOGGED_KEY];
    delete store[PROJECT_PRERESOLVE_ERR_LOGGED_KEY];
}

/**
 * Returns the maximum number of keyset pages scanned during anchored overflow counting / resolution,
 * sourced from `LimitsConfigResolver` (`Tuning.MaxAnchoredCountKeysetPages`, default 25) unless
 * explicitly overridden via {@link SetAnchoredCountMaxKeysetPages}.
 */
export function GetAnchoredCountMaxKeysetPages(): number {
    const override = getGlobalStore()[ANCHORED_MAX_KEYSET_PAGES_KEY];
    if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
        return Math.floor(override);
    }
    const resolved = LimitsConfigResolver.Instance.Resolve().Limits.Tuning.MaxAnchoredCountKeysetPages;
    return typeof resolved === 'number' && Number.isFinite(resolved) && resolved >= 1
        ? Math.floor(resolved)
        : 25;
}

/** Overrides the anchored keyset page ceiling (pass `null` to restore `LimitsConfigResolver` value). */
export function SetAnchoredCountMaxKeysetPages(maxPages: number | null): void {
    const store = getGlobalStore();
    if (maxPages === null || !Number.isFinite(maxPages) || maxPages < 1) {
        delete store[ANCHORED_MAX_KEYSET_PAGES_KEY];
        return;
    }
    store[ANCHORED_MAX_KEYSET_PAGES_KEY] = Math.floor(maxPages);
}

function logAnchoredCountCeilingOnce(maxPages: number, pageSize: number, countedSoFar: number): void {
    const store = getGlobalStore();
    if (store[ANCHORED_COUNT_CEILING_LOGGED_KEY]) {
        return;
    }
    store[ANCHORED_COUNT_CEILING_LOGGED_KEY] = true;
    LogStatus(
        `[ConversationReadSecurity] Anchored keyset count reached page ceiling (${maxPages} pages x ${pageSize} rows/page; ${countedSoFar} readable anchored matches counted so far). Returning lower-bound TotalRowCount (TotalRowCountIsLowerBound=true).`
    );
}

/**
 * Runs `fn` inside a request-scoped cache for anchored conversation pre-resolution so multiple
 * `RunView` calls within the same HTTP/GraphQL/WebSocket request resolve anchored visibility at
 * most once per user and scope.
 */
export function RunWithConversationReadSecurityCache<T>(fn: () => T): T {
    return RunWithServerRequestCache(fn);
}

/** Attaches a pre-computed anchored resolution onto `params` via a non-serializable Symbol. */
export function AttachConversationAnchoredResolution(params: object, resolution: AnchoredResolutionResult): void {
    (params as Record<symbol, AnchoredResolutionResult>)[PARAMS_ANCHORED_RESOLUTION_SYMBOL] = resolution;
}

/** Reads any Symbol-attached anchored resolution on `params` (ignores client-supplied string keys). */
export function GetConversationAnchoredResolution(params: object | null | undefined): AnchoredResolutionResult | null {
    if (!params || typeof params !== 'object') {
        return null;
    }
    return (params as Record<symbol, AnchoredResolutionResult | undefined>)[PARAMS_ANCHORED_RESOLUTION_SYMBOL] ?? null;
}

function isPermissionWindowActive(perm: MJResourcePermissionEntity, now: Date): boolean {
    if (perm.Status !== 'Approved') {
        return false;
    }
    if (perm.StartSharingAt && new Date(perm.StartSharingAt) > now) {
        return false;
    }
    if (perm.EndSharingAt && new Date(perm.EndSharingAt) <= now) {
        return false;
    }
    return true;
}

function userMatchesGrantTarget(perm: MJResourcePermissionEntity, user: UserInfo): boolean {
    if (perm.Type === 'User') {
        return Boolean(perm.UserID && UUIDsEqual(perm.UserID, user.ID));
    }
    if (perm.Type === 'Role') {
        return Boolean(
            perm.RoleID &&
            (user.UserRoles ?? []).some((ur) => UUIDsEqual(ur.RoleID, perm.RoleID!))
        );
    }
    return false;
}

function hasNonWidgetGuestRole(provider: IMetadataProvider, user: UserInfo): boolean {
    const roles = user.UserRoles ?? [];
    const roleNamesById = new Map<string, string>();
    for (const r of provider.Roles ?? []) {
        if (r.ID && r.Name) {
            roleNamesById.set(NormalizeUUID(r.ID), r.Name);
        }
    }
    return roles.some((ur) => {
        const withOptionalRoleName = ur as UserRoleInfo & { RoleName?: string };
        const lookupName = ur.RoleID ? roleNamesById.get(NormalizeUUID(ur.RoleID)) : undefined;
        const resolvedName = (ur.Role || withOptionalRoleName.RoleName || lookupName || '')
            .trim()
            .toLowerCase();
        return resolvedName.length > 0 && resolvedName !== 'widget guest';
    });
}

function quoteColumn(dialect: SQLParserDialect, alias: string, colName: string): string {
    const qCol = dialect.QuoteIdentifier(colName);
    return alias ? `${alias}.${qCol}` : qCol;
}

function quoteEntityView(
    provider: IMetadataProvider,
    dialect: SQLParserDialect,
    entityName: string,
    fallbackView: string
): string {
    const entity =
        (typeof provider.EntityByName === 'function' ? provider.EntityByName(entityName) : undefined) ??
        provider.Entities?.find((e) => e.Name.trim().toLowerCase() === entityName.toLowerCase());
    const schema = entity?.SchemaName?.trim() || '__mj';
    const view = entity?.BaseView?.trim() || fallbackView;
    return `${dialect.QuoteIdentifier(schema)}.${dialect.QuoteIdentifier(view)}`;
}

function buildChunkedUuidInClause(colExpr: string, rawIds: readonly string[]): string | null {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawIds) {
        const trimmed = raw.trim();
        if (!IsValidUUID(trimmed)) continue;
        const norm = NormalizeUUID(trimmed);
        if (seen.has(norm)) continue;
        seen.add(norm);
        unique.push(trimmed);
    }
    if (unique.length === 0) {
        return null;
    }
    if (unique.length <= UUID_IN_CHUNK_SIZE) {
        const list = unique.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        return `${colExpr} IN (${list})`;
    }
    const chunks: string[] = [];
    for (let i = 0; i < unique.length; i += UUID_IN_CHUNK_SIZE) {
        const slice = unique.slice(i, i + UUID_IN_CHUNK_SIZE);
        const list = slice.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        chunks.push(`${colExpr} IN (${list})`);
    }
    return `(${chunks.join(' OR ')})`;
}

function stripOuterParens(expr: string): string {
    let s = expr.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
        let depth = 0;
        let wrapsAll = true;
        for (let i = 0; i < s.length - 1; i++) {
            const ch = s[i];
            if (ch === '(') depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0) {
                    wrapsAll = false;
                    break;
                }
            }
        }
        if (!wrapsAll) break;
        s = s.slice(1, -1).trim();
    }
    return s;
}

function normalizeIdentifierName(raw: string): string {
    const trimmed = raw.trim();
    const dotIdx = trimmed.lastIndexOf('.');
    const tail = dotIdx >= 0 ? trimmed.slice(dotIdx + 1).trim() : trimmed;
    return tail.replace(/^\[|\]$|^"|"$/g, '').trim().toLowerCase();
}

function matchIsNullColumn(term: string): string | null {
    const m = /^([A-Za-z0-9_.\[\]"]+)\s+IS\s+NULL$/i.exec(term);
    return m ? normalizeIdentifierName(m[1]) : null;
}

function matchEqLiteral(term: string): { Column: string; Value: string } | null {
    const m = /^([A-Za-z0-9_.\[\]"]+)\s*=\s*N?'((?:''|[^'])*)'$/i.exec(term);
    if (!m) {
        return null;
    }
    return {
        Column: normalizeIdentifierName(m[1]),
        Value: m[2].replace(/''/g, "'"),
    };
}

function matchUuidInClause(term: string): { Column: string; Values: string[] } | null {
    const m = /^([A-Za-z0-9_.\[\]"]+)\s+IN\s*\(([^)]+)\)$/i.exec(term);
    if (!m) {
        return null;
    }
    const rawParts = m[2].split(',').map((p) => p.trim());
    const values: string[] = [];
    for (const part of rawParts) {
        const lm = /^N?'([^']+)'$/i.exec(part);
        if (!lm || !IsValidUUID(lm[1].trim())) {
            return null;
        }
        values.push(lm[1].trim());
    }
    if (values.length === 0) {
        return null;
    }
    return { Column: normalizeIdentifierName(m[1]), Values: values };
}

/**
 * Inspects caller `params.ExtraFilter` (strictly top-level `AND` terms only) to narrow or skip
 * anchored conversation candidate queries before executing SQL. Never widens access.
 */
function extractAnchoredCallerNarrowing(
    params: RunViewParams,
    dialect: SQLParserDialect,
    kind: ConversationEntityKind
): CallerAnchoredNarrowing {
    const out: CallerAnchoredNarrowing = {
        SkipAnchored: false,
        PinnedLinkedEntityId: null,
        PinnedLinkedRecordId: null,
        PinnedUserId: null,
        PinnedProjectId: null,
        PinnedConversationIds: null,
    };
    const rawFilter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter.trim() : '';
    if (!rawFilter) {
        return out;
    }
    const terms = SplitTopLevelAndTerms(rawFilter, dialect);
    if (!terms || terms.length === 0) {
        // Top-level OR present or unparseable: do not assume narrowing.
        return out;
    }
    for (const rawTerm of terms) {
        const term = stripOuterParens(rawTerm);
        const nullCol = matchIsNullColumn(term);
        if (
            kind === 'family' &&
            (nullCol === 'anchortype' || nullCol === 'linkedentityid' || nullCol === 'linkedrecordid')
        ) {
            out.SkipAnchored = true;
            return out;
        }
        const eq = matchEqLiteral(term);
        if (eq) {
            if (kind === 'family') {
                if (eq.Column === 'linkedentityid' && IsValidUUID(eq.Value)) {
                    out.PinnedLinkedEntityId = eq.Value.trim();
                } else if (eq.Column === 'linkedrecordid' && eq.Value.trim().length > 0) {
                    out.PinnedLinkedRecordId = eq.Value.trim();
                } else if (eq.Column === 'userid' && IsValidUUID(eq.Value)) {
                    out.PinnedUserId = eq.Value.trim();
                } else if (eq.Column === 'projectid' && IsValidUUID(eq.Value)) {
                    out.PinnedProjectId = eq.Value.trim();
                } else if (eq.Column === 'id' && IsValidUUID(eq.Value)) {
                    out.PinnedConversationIds = [eq.Value.trim()];
                }
            } else if (kind === 'direct-child' && eq.Column === 'conversationid' && IsValidUUID(eq.Value)) {
                out.PinnedConversationIds = [eq.Value.trim()];
            }
            continue;
        }
        const inClause = matchUuidInClause(term);
        if (inClause) {
            if (kind === 'family' && inClause.Column === 'id') {
                out.PinnedConversationIds = inClause.Values;
            } else if (kind === 'direct-child' && inClause.Column === 'conversationid') {
                out.PinnedConversationIds = inClause.Values;
            }
        }
    }
    return out;
}

function buildSinglePkKey(provider: IMetadataProvider, entityName: string, idValue: string): CompositeKey {
    const entity =
        (typeof provider.EntityByName === 'function' ? provider.EntityByName(entityName) : undefined) ??
        provider.Entities?.find((e) => e.Name.trim().toLowerCase() === entityName.trim().toLowerCase());
    const pkFieldName = entity?.FirstPrimaryKey?.Name; // first-pk-ok: keyset AfterKey cursor on single-UUID-PK conversation-family/child entities
    if (pkFieldName) {
        return new CompositeKey([{ FieldName: pkFieldName, Value: idValue }]);
    }
    return CompositeKey.FromID(idValue); // first-pk-ok: fallback single-UUID PK cursor for conversation-family/child entities
}

async function logAnchoredOverflowOnce(
    provider: IMetadataProvider,
    systemUser: UserInfo,
    limit: number,
    candidateExtraFilter: string
): Promise<void> {
    const store = getGlobalStore();
    if (store[ANCHORED_OVERFLOW_LOGGED_KEY]) {
        return;
    }
    store[ANCHORED_OVERFLOW_LOGGED_KEY] = true;
    let totalCountLabel = `>${limit}`;
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const countParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            ExtraFilter: candidateExtraFilter,
            ResultType: 'count_only',
        };
        MarkInternalConversationSecurityQuery(countParams);
        const countRes = await rv.RunView(countParams, systemUser);
        if (countRes.Success && typeof countRes.TotalRowCount === 'number') {
            totalCountLabel = String(countRes.TotalRowCount);
        }
    } catch {
        // Fall back to `>limit` if the diagnostic count query fails.
    }
    LogStatus(
        `[ConversationReadSecurity] Anchored conversation pre-resolution exceeded limit (${limit}) with ${totalCountLabel} candidate anchored conversations; using split exact counting and keyset-paged anchored resolution.`
    );
}

async function runAnchoredCandidateResolution(
    provider: IMetadataProvider,
    user: UserInfo,
    candidateExtraFilter: string
): Promise<AnchoredResolutionResult> {
    const stats = getStatsObject();
    const limit = GetAnchoredPrecomputeLimit();
    try {
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            user;
        const rv = RunView.FromMetadataProvider(provider);
        const convEntity =
            (typeof provider.EntityByName === 'function' ? provider.EntityByName('MJ: Conversations') : undefined) ??
            provider.Entities?.find((e) => e.Name.trim().toLowerCase() === 'mj: conversations');
        const pkName = convEntity?.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: keyset ORDER BY / AfterKey on MJ: Conversations single-UUID PK

        const queryParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            ExtraFilter: candidateExtraFilter,
            OrderBy: `${pkName} ASC`,
            Fields: ['ID', 'LinkedEntityID', 'LinkedRecordID', 'AnchorType', 'AnchorKey', 'AnchorMetadata'],
            MaxRows: limit + 1,
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(queryParams);
        stats.CandidateQueryCount++;
        const res = await rv.RunView<AnchoredRowStub>(queryParams, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            return {
                Ids: [],
                Overflowed: false,
                InlineCapExceeded: false,
                Failed: true,
                AnchoredCandidateFilter: candidateExtraFilter,
            };
        }
        if (res.Results.length === 0) {
            return {
                Ids: [],
                Overflowed: false,
                InlineCapExceeded: false,
                Failed: false,
                AnchoredCandidateFilter: candidateExtraFilter,
            };
        }

        // Fast path: candidate count fits within single-shot limit
        if (res.Results.length <= limit) {
            const allowed = await FilterAnchoredConversationsForUser(provider, user, res.Results);
            const ids = allowed.map((r) => r.ID?.trim() ?? '').filter((id) => IsValidUUID(id));
            return {
                Ids: ids,
                Overflowed: false,
                InlineCapExceeded: false,
                Failed: false,
                AnchoredCandidateFilter: candidateExtraFilter,
            };
        }

        // Overflow path: log once per process with exact count, then walk all candidate pages via
        // bounded keyset pagination (AfterKey) so readable anchored IDs stay exact without loading
        // all candidates into memory at once.
        stats.OverflowCount++;
        await logAnchoredOverflowOnce(provider, systemUser, limit, candidateExtraFilter);

        const maxKeysetPages = GetAnchoredCountMaxKeysetPages();
        const readableIds: string[] = [];
        let inlineCapExceeded = false;
        let currentPage: AnchoredRowStub[] = res.Results.slice(0, limit);
        for (let pageIdx = 0; pageIdx < maxKeysetPages && currentPage.length > 0; pageIdx++) {
            stats.KeysetPagesScanned++;
            const allowed = await FilterAnchoredConversationsForUser(provider, user, currentPage);
            for (const row of allowed) {
                const id = row.ID?.trim() ?? '';
                if (!IsValidUUID(id)) continue;
                if (readableIds.length < MAX_INLINE_ANCHORED_IDS) {
                    readableIds.push(id);
                } else {
                    inlineCapExceeded = true;
                }
            }
            if (currentPage.length < limit) {
                break;
            }
            if (pageIdx + 1 >= maxKeysetPages) {
                inlineCapExceeded = true;
                logAnchoredCountCeilingOnce(maxKeysetPages, limit, readableIds.length);
                break;
            }
            const lastRow = currentPage[currentPage.length - 1];
            const lastId = lastRow?.ID?.trim();
            if (!lastId || !IsValidUUID(lastId)) {
                break;
            }
            const nextParams: RunViewParams = {
                EntityName: 'MJ: Conversations',
                ExtraFilter: candidateExtraFilter,
                OrderBy: `${pkName} ASC`,
                AfterKey: buildSinglePkKey(provider, 'MJ: Conversations', lastId),
                Fields: ['ID', 'LinkedEntityID', 'LinkedRecordID', 'AnchorType', 'AnchorKey', 'AnchorMetadata'],
                MaxRows: limit,
                ResultType: 'simple',
            };
            MarkInternalConversationSecurityQuery(nextParams);
            const nextRes = await rv.RunView<AnchoredRowStub>(nextParams, systemUser);
            if (!nextRes.Success || !Array.isArray(nextRes.Results)) {
                return {
                    Ids: [],
                    Overflowed: true,
                    InlineCapExceeded: true,
                    Failed: true,
                    AnchoredCandidateFilter: candidateExtraFilter,
                };
            }
            currentPage = nextRes.Results;
        }

        return {
            Ids: readableIds,
            Overflowed: true,
            InlineCapExceeded: inlineCapExceeded,
            Failed: false,
            AnchoredCandidateFilter: candidateExtraFilter,
        };
    } catch (err) {
        LogError(
            `ConversationSqlPredicateBuilder: anchored conversation pre-resolution failed: ${
                err instanceof Error ? err.message : String(err)
            }`
        );
        return {
            Ids: [],
            Overflowed: false,
            InlineCapExceeded: false,
            Failed: true,
            AnchoredCandidateFilter: candidateExtraFilter,
        };
    }
}

async function resolveReadableAnchoredConversationIds(
    provider: IMetadataProvider,
    dialect: SQLParserDialect,
    user: UserInfo,
    kind: ConversationEntityKind,
    params: RunViewParams
): Promise<AnchoredResolutionResult> {
    const stats = getStatsObject();

    // 0. Reuse Symbol-attached resolution on params if already computed for this RunViewParams.
    const onParams = GetConversationAnchoredResolution(params);
    if (onParams) {
        stats.CacheHitCount++;
        return onParams;
    }

    // 1. Inspect caller ExtraFilter to skip or narrow anchored candidate resolution.
    const narrowing = extractAnchoredCallerNarrowing(params, dialect, kind);
    if (narrowing.SkipAnchored) {
        stats.SkippedByFilterCount++;
        return {
            Ids: [],
            Overflowed: false,
            InlineCapExceeded: false,
            Failed: false,
            AnchoredCandidateFilter: null,
        };
    }

    // 2. Restrict candidates in SQL to entities this user actually holds CanRead on.
    const entities = provider.Entities ?? [];
    const readableEntityIds: string[] = [];
    const readableEntityNorms = new Set<string>();
    for (const entity of entities) {
        if (entity.ID && entity.GetUserPermisions(user).CanRead) {
            readableEntityIds.push(entity.ID);
            readableEntityNorms.add(NormalizeUUID(entity.ID));
        }
    }

    let targetEntityIds: string[] = readableEntityIds;
    if (narrowing.PinnedLinkedEntityId) {
        if (entities.length > 0 && !readableEntityNorms.has(NormalizeUUID(narrowing.PinnedLinkedEntityId))) {
            stats.SkippedByFilterCount++;
            return {
                Ids: [],
                Overflowed: false,
                InlineCapExceeded: false,
                Failed: false,
                AnchoredCandidateFilter: null,
            };
        }
        targetEntityIds = [narrowing.PinnedLinkedEntityId];
    } else if (entities.length > 0 && targetEntityIds.length === 0) {
        stats.SkippedByFilterCount++;
        return {
            Ids: [],
            Overflowed: false,
            InlineCapExceeded: false,
            Failed: false,
            AnchoredCandidateFilter: null,
        };
    }

    const baseParts: string[] = [
        'AnchorType IS NOT NULL',
        'LinkedEntityID IS NOT NULL',
        'LinkedRecordID IS NOT NULL',
    ];
    if (targetEntityIds.length > 0) {
        const entityIn = buildChunkedUuidInClause('LinkedEntityID', targetEntityIds);
        if (entityIn) {
            baseParts.push(`(${entityIn})`);
        }
    }
    const baseFilter = baseParts.join(' AND ');

    const narrowedParts: string[] = [...baseParts];
    if (narrowing.PinnedLinkedRecordId) {
        narrowedParts.push(`LinkedRecordID = '${EscapeSQLString(narrowing.PinnedLinkedRecordId)}'`);
    }
    if (narrowing.PinnedUserId) {
        narrowedParts.push(`UserID = '${EscapeSQLString(narrowing.PinnedUserId)}'`);
    }
    if (narrowing.PinnedProjectId) {
        narrowedParts.push(`ProjectID = '${EscapeSQLString(narrowing.PinnedProjectId)}'`);
    }
    if (narrowing.PinnedConversationIds && narrowing.PinnedConversationIds.length > 0) {
        const idIn = buildChunkedUuidInClause('ID', narrowing.PinnedConversationIds);
        if (idIn) {
            narrowedParts.push(`(${idIn})`);
        }
    }
    const candidateExtraFilter = narrowedParts.join(' AND ');
    const isUnnarrowedBase = narrowedParts.length === baseParts.length && !narrowing.PinnedLinkedEntityId;

    // 3. Request-scoped cache: at most one candidate resolution per request + user + scope.
    const userNorm = NormalizeUUID(user.ID || '');
    const scopeKey = `${userNorm}::${candidateExtraFilter}`;
    const reqCache = getRequestAnchoredCache();
    if (reqCache) {
        const exactHit = reqCache.ByScopeKey.get(scopeKey);
        if (exactHit) {
            stats.CacheHitCount++;
            return exactHit;
        }
        // If we already resolved the full unfiltered anchored set for this user in this request,
        // reuse it without issuing another DB query when the caller only narrowed by Conversation IDs.
        const baseKey = reqCache.BaseScopeKeyByUser.get(userNorm);
        if (baseKey && narrowing.PinnedConversationIds && !narrowing.PinnedLinkedRecordId) {
            const basePromise = reqCache.ByScopeKey.get(baseKey);
            if (basePromise) {
                const baseRes = await basePromise;
                if (!baseRes.Failed && !baseRes.InlineCapExceeded) {
                    stats.CacheHitCount++;
                    const allowedPinned = new Set(narrowing.PinnedConversationIds.map((id) => NormalizeUUID(id)));
                    return {
                        ...baseRes,
                        Ids: baseRes.Ids.filter((id) => allowedPinned.has(NormalizeUUID(id))),
                        AnchoredCandidateFilter: candidateExtraFilter,
                    };
                }
            }
        }
        const promise = runAnchoredCandidateResolution(provider, user, candidateExtraFilter);
        reqCache.ByScopeKey.set(scopeKey, promise);
        if (isUnnarrowedBase) {
            reqCache.BaseScopeKeyByUser.set(userNorm, scopeKey);
        }
        return promise;
    }

    return runAnchoredCandidateResolution(provider, user, candidateExtraFilter);
}

/**
 * Counts anchored rows matching the caller's `originalParams` (`ExtraFilter`, `Parameters`, `ViewID`,
 * `ViewEntity`) via bounded keyset pagination (`AfterKey`) and `FilterAnchoredConversationsForUser`.
 * Used on `count_only` overflow so non-anchored rows stay 100% SQL `COUNT(*)` and only anchored
 * rows are counted via fetch-and-filter in bounded keyset pages.
 */
export async function CountReadableAnchoredMatchesKeyset(
    provider: IMetadataProvider,
    user: UserInfo,
    targetEntityName: string,
    kind: ConversationEntityKind,
    originalParams: RunViewParams,
    anchoredCandidateSql: string,
    hydrateConversations: (conversationIds: readonly string[]) => Promise<Map<string, AnchoredRowStub>>
): Promise<AnchoredKeysetCountResult> {
    const limit = GetAnchoredPrecomputeLimit();
    const maxPages = GetAnchoredCountMaxKeysetPages();
    const stats = getStatsObject();
    const rv = RunView.FromMetadataProvider(provider);
    const targetEntity =
        (typeof provider.EntityByName === 'function' ? provider.EntityByName(targetEntityName) : undefined) ??
        provider.Entities?.find((e) => e.Name.trim().toLowerCase() === targetEntityName.trim().toLowerCase());
    const pkName = targetEntity?.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: keyset ORDER BY / AfterKey on single-UUID-PK conversation-family/child entities

    const pageFields =
        kind === 'family'
            ? ['ID', 'LinkedEntityID', 'LinkedRecordID', 'AnchorType', 'AnchorKey', 'AnchorMetadata']
            : kind === 'direct-child'
                ? ['ID', 'ConversationID']
                : ['ID', 'ConversationDetailID'];

    let totalReadable = 0;
    let afterKey: CompositeKey | undefined;

    for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
        const pageParams: RunViewParams = {
            EntityName: originalParams.EntityName ?? targetEntityName,
            ViewID: originalParams.ViewID,
            ViewName: originalParams.ViewName,
            ViewEntity: originalParams.ViewEntity,
            ExtraFilter: originalParams.ExtraFilter,
            Parameters: originalParams.Parameters,
            UserSearchString: originalParams.UserSearchString,
            OrderBy: `${pkName} ASC`,
            AfterKey: afterKey,
            Fields: pageFields,
            MaxRows: limit,
            ResultType: 'simple',
        };
        const scopedPage = AttachServerSecurityPredicate(pageParams, anchoredCandidateSql);
        MarkInternalConversationSecurityQuery(scopedPage);
        stats.KeysetPagesScanned++;

        let pageRowCount = 0;
        let lastPk: string | undefined;

        if (kind === 'family') {
            const pageRes = await rv.RunView<AnchoredRowStub>(scopedPage, user);
            if (!pageRes.Success || !Array.isArray(pageRes.Results)) {
                LogError(
                    `CountReadableAnchoredMatchesKeyset: page ${pageIdx + 1} failed on ${targetEntityName}: ${
                        pageRes.ErrorMessage || 'invalid RunView result'
                    }`
                );
                return { Count: totalReadable, IsLowerBound: true, Reason: 'page-error' };
            }
            const rows = pageRes.Results;
            if (rows.length === 0) {
                return { Count: totalReadable, IsLowerBound: false };
            }
            const allowed = await FilterAnchoredConversationsForUser(provider, user, rows);
            totalReadable += allowed.length;
            pageRowCount = rows.length;
            lastPk = rows[rows.length - 1]?.ID;
        } else if (kind === 'direct-child') {
            const pageRes = await rv.RunView<DirectChildKeysetRow>(scopedPage, user);
            if (!pageRes.Success || !Array.isArray(pageRes.Results)) {
                LogError(
                    `CountReadableAnchoredMatchesKeyset: page ${pageIdx + 1} failed on ${targetEntityName}: ${
                        pageRes.ErrorMessage || 'invalid RunView result'
                    }`
                );
                return { Count: totalReadable, IsLowerBound: true, Reason: 'page-error' };
            }
            const rows = pageRes.Results;
            if (rows.length === 0) {
                return { Count: totalReadable, IsLowerBound: false };
            }
            const convIds = rows
                .map((r) => (typeof r.ConversationID === 'string' ? r.ConversationID.trim() : ''))
                .filter((id) => IsValidUUID(id));
            const hydrated = await hydrateConversations(convIds);
            const allowed = await FilterAnchoredConversationsForUser(provider, user, [...hydrated.values()]);
            const allowedNorms = new Set(allowed.map((a) => (a.ID ? NormalizeUUID(a.ID) : '')).filter(Boolean));
            for (const row of rows) {
                const cid = typeof row.ConversationID === 'string' ? row.ConversationID.trim() : '';
                if (cid && IsValidUUID(cid) && allowedNorms.has(NormalizeUUID(cid))) {
                    totalReadable++;
                }
            }
            pageRowCount = rows.length;
            lastPk = rows[rows.length - 1]?.ID;
        } else if (kind === 'detail-child') {
            const pageRes = await rv.RunView<DetailChildKeysetRow>(scopedPage, user);
            if (!pageRes.Success || !Array.isArray(pageRes.Results)) {
                LogError(
                    `CountReadableAnchoredMatchesKeyset: page ${pageIdx + 1} failed on ${targetEntityName}: ${
                        pageRes.ErrorMessage || 'invalid RunView result'
                    }`
                );
                return { Count: totalReadable, IsLowerBound: true, Reason: 'page-error' };
            }
            const rows = pageRes.Results;
            if (rows.length === 0) {
                return { Count: totalReadable, IsLowerBound: false };
            }
            const detailIds = rows
                .map((r) => (typeof r.ConversationDetailID === 'string' ? r.ConversationDetailID.trim() : ''))
                .filter((id) => IsValidUUID(id));
            const detailToConv = await HydrateDetailConversationIds(provider, user, detailIds);
            const convIds = [...new Set(detailToConv.values())];
            const hydrated = await hydrateConversations(convIds);
            const allowed = await FilterAnchoredConversationsForUser(provider, user, [...hydrated.values()]);
            const allowedNorms = new Set(allowed.map((a) => (a.ID ? NormalizeUUID(a.ID) : '')).filter(Boolean));
            for (const row of rows) {
                const did = typeof row.ConversationDetailID === 'string' ? row.ConversationDetailID.trim() : '';
                const cid = did ? detailToConv.get(NormalizeUUID(did)) : undefined;
                if (cid && allowedNorms.has(NormalizeUUID(cid))) {
                    totalReadable++;
                }
            }
            pageRowCount = rows.length;
            lastPk = rows[rows.length - 1]?.ID;
        } else {
            return { Count: totalReadable, IsLowerBound: false };
        }

        if (pageRowCount < limit) {
            return { Count: totalReadable, IsLowerBound: false };
        }
        if (pageIdx + 1 >= maxPages) {
            logAnchoredCountCeilingOnce(maxPages, limit, totalReadable);
            return { Count: totalReadable, IsLowerBound: true, Reason: 'ceiling' };
        }
        if (typeof lastPk !== 'string' || !IsValidUUID(lastPk)) {
            LogError(`CountReadableAnchoredMatchesKeyset: missing valid keyset cursor on ${targetEntityName} at page ${pageIdx + 1}`);
            return { Count: totalReadable, IsLowerBound: true, Reason: 'page-error' };
        }
        afterKey = buildSinglePkKey(provider, targetEntityName, lastPk);
    }

    logAnchoredCountCeilingOnce(maxPages, limit, totalReadable);
    return { Count: totalReadable, IsLowerBound: true, Reason: 'ceiling' };
}

/**
 * Upper bound on pre-resolved AgentChannelParticipant / Project IDs inlined into
 * `ServerSecurityPredicate` before falling back to an inline SQL `IN (SELECT ...)` subquery.
 * 200 matches `UUID_IN_CHUNK_SIZE` so typical users emit a single flat `IN (...)` list (or omit
 * empty branches completely), keeping PostgreSQL BitmapOr index scans intact.
 */
const MAX_PRERESOLVE_MEMBERSHIP_IDS = 200;

async function resolveUserAgentChannelIds(
    provider: IMetadataProvider,
    user: UserInfo
): Promise<string[] | null> {
    if (!IsValidUUID(user.ID)) {
        return [];
    }
    const cache = GetServerRequestCache<Map<string, Promise<string[] | null>>>(
        'conversation-agent-channel-ids',
        () => new Map()
    );
    const cacheKey = NormalizeUUID(user.ID);
    const cached = cache?.get(cacheKey);
    if (cached) {
        return cached;
    }
    const promise = (async (): Promise<string[] | null> => {
        try {
            const sysUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? UserCache.Instance.GetSystemUser() ?? user;
            const rv = RunView.FromMetadataProvider(provider);
            const params: RunViewParams = {
                EntityName: 'MJ: Agent Channel Participants',
                ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}'`,
                Fields: ['AgentChannelID'],
                MaxRows: MAX_PRERESOLVE_MEMBERSHIP_IDS + 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            };
            MarkInternalConversationSecurityQuery(params);
            const res = await rv.RunView<{ AgentChannelID?: string | null }>(params, sysUser);
            if (!res.Success) {
                const store = getGlobalStore();
                if (!store[AGENT_CHANNEL_PRERESOLVE_ERR_LOGGED_KEY]) {
                    store[AGENT_CHANNEL_PRERESOLVE_ERR_LOGGED_KEY] = true;
                    LogError(
                        `[ConversationSqlPredicateBuilder] Failed to pre-resolve Agent Channel Participants; ` +
                        `falling back to inline SQL subquery: ${res.ErrorMessage || 'unknown error'}`
                    );
                }
                return null;
            }
            const rows = res.Results ?? [];
            if (rows.length > MAX_PRERESOLVE_MEMBERSHIP_IDS) {
                return null;
            }
            const ids: string[] = [];
            for (const row of rows) {
                if (typeof row.AgentChannelID === 'string' && IsValidUUID(row.AgentChannelID)) {
                    ids.push(row.AgentChannelID);
                }
            }
            return ids;
        } catch (err) {
            const store = getGlobalStore();
            if (!store[AGENT_CHANNEL_PRERESOLVE_ERR_LOGGED_KEY]) {
                store[AGENT_CHANNEL_PRERESOLVE_ERR_LOGGED_KEY] = true;
                LogError(
                    `[ConversationSqlPredicateBuilder] Error pre-resolving Agent Channel Participants; ` +
                    `falling back to inline SQL subquery: ${err instanceof Error ? err.message : String(err)}`
                );
            }
            return null;
        }
    })();
    cache?.set(cacheKey, promise);
    return promise;
}

async function resolveAccessibleProjectIds(
    provider: IMetadataProvider,
    user: UserInfo
): Promise<string[] | null> {
    const cache = GetServerRequestCache<Map<string, Promise<string[] | null>>>(
        'conversation-accessible-project-ids',
        () => new Map()
    );
    const cacheKey = IsValidUUID(user.ID) ? NormalizeUUID(user.ID) : '__public__';
    const cached = cache?.get(cacheKey);
    if (cached) {
        return cached;
    }
    const promise = (async (): Promise<string[] | null> => {
        try {
            const sysUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? UserCache.Instance.GetSystemUser() ?? user;
            const rv = RunView.FromMetadataProvider(provider);
            const filter = IsValidUUID(user.ID)
                ? `OwnerUserID IS NULL OR OwnerUserID = '${EscapeSQLString(user.ID)}'`
                : `OwnerUserID IS NULL`;
            const params: RunViewParams = {
                EntityName: 'MJ: Projects',
                ExtraFilter: filter,
                Fields: ['ID'],
                MaxRows: MAX_PRERESOLVE_MEMBERSHIP_IDS + 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            };
            MarkInternalConversationSecurityQuery(params);
            const res = await rv.RunView<{ ID?: string | null }>(params, sysUser);
            if (!res.Success) {
                const store = getGlobalStore();
                if (!store[PROJECT_PRERESOLVE_ERR_LOGGED_KEY]) {
                    store[PROJECT_PRERESOLVE_ERR_LOGGED_KEY] = true;
                    LogError(
                        `[ConversationSqlPredicateBuilder] Failed to pre-resolve accessible Projects; ` +
                        `falling back to inline SQL subquery: ${res.ErrorMessage || 'unknown error'}`
                    );
                }
                return null;
            }
            const rows = res.Results ?? [];
            if (rows.length > MAX_PRERESOLVE_MEMBERSHIP_IDS) {
                return null;
            }
            const ids: string[] = [];
            for (const row of rows) {
                if (typeof row.ID === 'string' && IsValidUUID(row.ID)) {
                    ids.push(row.ID);
                }
            }
            return ids;
        } catch (err) {
            const store = getGlobalStore();
            if (!store[PROJECT_PRERESOLVE_ERR_LOGGED_KEY]) {
                store[PROJECT_PRERESOLVE_ERR_LOGGED_KEY] = true;
                LogError(
                    `[ConversationSqlPredicateBuilder] Error pre-resolving accessible Projects; ` +
                    `falling back to inline SQL subquery: ${err instanceof Error ? err.message : String(err)}`
                );
            }
            return null;
        }
    })();
    cache?.set(cacheKey, promise);
    return promise;
}

/**
 * Builds the SQL readable-set predicate for `MJ: Conversations` (and its IS-A descendants, direct
 * children, and detail grandchildren) to attach via `AttachServerSecurityPredicate` BEFORE SQL
 * paging and `COUNT(*)`.
 */
export async function BuildConversationReadableSqlPredicate(
    provider: IMetadataProvider,
    user: UserInfo,
    targetEntityName: string,
    kind: ConversationEntityKind,
    params: RunViewParams
): Promise<ConversationSqlPredicateResult> {
    const dialect = ClientClauseScreen.DialectFor(provider);
    const isDirectConversationsEntity =
        kind === 'family' && targetEntityName.trim().toLowerCase() === 'mj: conversations';
    const alias = isDirectConversationsEntity ? '' : '_mj_c';
    const c = (colName: string): string => quoteColumn(dialect, alias, colName);

    // 1. Anonymous / Magic-Link / Widget-Guest principal
    if (user.IsMagicLinkAnonymous) {
        const expectedScope = user.MagicLinkScope?.ResourceID || user.AnonymousVisitorID;
        if (!expectedScope) {
            return {
                SQL: '1 = 0',
                NonAnchoredSQL: '1 = 0',
                AnchoredCandidateSQL: null,
                IsExact: true,
                AnchoredOverflowed: false,
                SupportScope: null,
            };
        }
        const anonBranches: string[] = [
            `(${c('ParentID')} IS NULL AND ${c('ExternalID')} = '${EscapeSQLString(expectedScope)}')`,
        ];
        if (!user.WidgetGuestContext?.WidgetID && hasNonWidgetGuestRole(provider, user) && IsValidUUID(user.ID)) {
            anonBranches.push(
                `(${c('ParentID')} IS NULL AND ${c('ExternalID')} IS NULL AND ${c('UserID')} = '${EscapeSQLString(user.ID)}')`
            );
        }
        const wrapped = wrapForEntityKind(provider, dialect, kind, isDirectConversationsEntity, anonBranches.join(' OR '));
        return {
            SQL: wrapped,
            NonAnchoredSQL: wrapped,
            AnchoredCandidateSQL: null,
            IsExact: true,
            AnchoredOverflowed: false,
            SupportScope: null,
        };
    }

    // 2. Authenticated user branches
    const entityLower = targetEntityName.trim().toLowerCase();
    const isFeedbackReviewer = UserHasFeedbackReviewerRole(user);

    // Feedback Reviewer (D4): granted read access to all ConversationDetailRating rows
    // (mirrors `Feedback Reviewer: All Ratings` DB RLS filter).
    if (isFeedbackReviewer && entityLower === 'mj: conversation detail ratings') {
        return {
            SQL: '1 = 1',
            NonAnchoredSQL: '1 = 1',
            AnchoredCandidateSQL: null,
            IsExact: true,
            AnchoredOverflowed: false,
            SupportScope: null,
        };
    }

    const nonAnchoredBranches: string[] = [];
    let isExact = true;

    const nonAnchoredGuard = `(${c('AnchorType')} IS NULL OR ${c('LinkedEntityID')} IS NULL OR ${c('LinkedRecordID')} IS NULL)`;
    const nonChannelGuard = `(${c('TypeID')} IS NULL OR ${c('TypeID')} <> '${BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL}')`;

    // 2a. Owner (non-anchored conversations only; anchored conversations are always gated through
    //     branch 2e / FilterAnchoredConversationsForUser so linked-record RLS/FLS applies even to the starter)
    if (IsValidUUID(user.ID)) {
        nonAnchoredBranches.push(`(${nonAnchoredGuard} AND ${c('UserID')} = '${EscapeSQLString(user.ID)}')`);
    }

    // 2b. Direct conversation shares & shared folders from ResourcePermissionEngine
    const now = new Date();
    const sharedConvIds: string[] = [];
    const sharedFolderIds: string[] = [];
    try {
        const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
            provider,
            ResourcePermissionEngine
        ) as ResourcePermissionEngine;
        await engine.Config(false, user);

        for (const p of engine.Permissions ?? []) {
            if (!p.ResourceRecordID || !isPermissionWindowActive(p, now) || !userMatchesGrantTarget(p, user)) {
                continue;
            }
            if (UUIDsEqual(p.ResourceTypeID, CONVERSATIONS_RESOURCE_TYPE_ID)) {
                sharedConvIds.push(p.ResourceRecordID);
            } else if (UUIDsEqual(p.ResourceTypeID, PROJECTS_RESOURCE_TYPE_ID)) {
                sharedFolderIds.push(p.ResourceRecordID);
            }
        }
    } catch (err) {
        LogError(
            `ConversationSqlPredicateBuilder: ResourcePermissionEngine lookup failed: ${
                err instanceof Error ? err.message : String(err)
            }`
        );
        isExact = false;
    }

    const sharedConvIn = buildChunkedUuidInClause(c('ID'), sharedConvIds);
    if (sharedConvIn) {
        nonAnchoredBranches.push(`(${nonAnchoredGuard} AND ${nonChannelGuard} AND ${sharedConvIn})`);
    }

    // 2c. Agent channel participant: pre-resolve the caller's AgentChannelIDs into an indexable
    //     UUID IN (...) clause (omitted completely when the user belongs to 0 channels) so PostgreSQL
    //     and SQL Server can use BitmapOr / Index Seek on Conversation instead of a full-table scan
    //     forced by inline subquery OR-branches. Falls back to inline IN subquery only above cap or error.
    if (IsValidUUID(user.ID)) {
        const preResolvedChannelIds = await resolveUserAgentChannelIds(provider, user);
        if (preResolvedChannelIds !== null) {
            const channelIn = buildChunkedUuidInClause(c('ID'), preResolvedChannelIds);
            if (channelIn) {
                nonAnchoredBranches.push(
                    `(${nonAnchoredGuard} AND ${c('TypeID')} = '${BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL}' AND ${channelIn})`
                );
            }
        } else {
            const acpView = quoteEntityView(provider, dialect, 'MJ: Agent Channel Participants', 'vwAgentChannelParticipants');
            nonAnchoredBranches.push(
                `(${nonAnchoredGuard} AND ${c('TypeID')} = '${BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL}' AND ${c('ID')} IN (` +
                    `SELECT _mj_acp.${dialect.QuoteIdentifier('AgentChannelID')} FROM ${acpView} _mj_acp ` +
                    `WHERE _mj_acp.${dialect.QuoteIdentifier('UserID')} = '${EscapeSQLString(user.ID)}'))`
            );
        }
    }

    // 2d. Inherited folder access (top-level non-channel non-anchored conversations only):
    //     pre-resolve public + own + shared ProjectIDs into a pure indexable IN (...) clause
    //     (omitted completely when the user has 0 accessible projects) so PostgreSQL retains BitmapOr.
    const inheritPatterns = INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS.map(
        (spelling) => `LOWER(${c('AdditionalData')}) LIKE '%${EscapeSQLString(spelling.toLowerCase())}%'`
    ).join(' OR ');
    const preResolvedProjectIds = await resolveAccessibleProjectIds(provider, user);
    if (preResolvedProjectIds !== null) {
        const allAccessibleFolderIds = [...preResolvedProjectIds, ...sharedFolderIds];
        const allFolderIn = buildChunkedUuidInClause(c('ProjectID'), allAccessibleFolderIds);
        if (allFolderIn) {
            nonAnchoredBranches.push(
                `(${nonAnchoredGuard} AND ${nonChannelGuard} AND ${c('ParentID')} IS NULL AND ${c('ProjectID')} IS NOT NULL ` +
                    `AND (${inheritPatterns}) AND ${allFolderIn})`
            );
        }
    } else {
        const projView = quoteEntityView(provider, dialect, 'MJ: Projects', 'vwProjects');
        const folderAccessParts: string[] = [];
        if (IsValidUUID(user.ID)) {
            folderAccessParts.push(
                `${c('ProjectID')} IN (SELECT _mj_p.${dialect.QuoteIdentifier('ID')} FROM ${projView} _mj_p ` +
                    `WHERE _mj_p.${dialect.QuoteIdentifier('OwnerUserID')} IS NULL ` +
                    `OR _mj_p.${dialect.QuoteIdentifier('OwnerUserID')} = '${EscapeSQLString(user.ID)}')`
            );
        } else {
            folderAccessParts.push(
                `${c('ProjectID')} IN (SELECT _mj_p.${dialect.QuoteIdentifier('ID')} FROM ${projView} _mj_p ` +
                    `WHERE _mj_p.${dialect.QuoteIdentifier('OwnerUserID')} IS NULL)`
            );
        }
        const sharedFolderIn = buildChunkedUuidInClause(c('ProjectID'), sharedFolderIds);
        if (sharedFolderIn) {
            folderAccessParts.push(sharedFolderIn);
        }
        nonAnchoredBranches.push(
            `(${nonAnchoredGuard} AND ${nonChannelGuard} AND ${c('ParentID')} IS NULL AND ${c('ProjectID')} IS NOT NULL ` +
                `AND (${inheritPatterns}) AND (${folderAccessParts.join(' OR ')}))`
        );
    }

    // 2f. Explicitly scoped Support & Compliance cross-user read (never ambient, never on count_only)
    const supportScope = UserHasSupportComplianceRole(user)
        ? ResolveSupportComplianceReadScope(params, dialect, kind)
        : null;
    if (supportScope) {
        if (supportScope.ScopeType === 'conversation-id' && supportScope.ConversationIDs) {
            const scopedIn = buildChunkedUuidInClause(c('ID'), supportScope.ConversationIDs);
            if (scopedIn) {
                nonAnchoredBranches.push(`(${nonAnchoredGuard} AND ${scopedIn})`);
            }
        } else if (supportScope.ScopeType === 'owner-user' && supportScope.OwnerUserID) {
            nonAnchoredBranches.push(`(${nonAnchoredGuard} AND ${c('UserID')} = '${EscapeSQLString(supportScope.OwnerUserID)}')`);
        }
    }

    // 2g. Feedback Reviewer (D4): non-anchored, non-channel rated conversations only (never Comments/Field Suggestions/Agent Channels)
    if (isFeedbackReviewer && isDirectConversationsEntity) {
        const detailView = quoteEntityView(provider, dialect, 'MJ: Conversation Details', 'vwConversationDetails');
        const ratingView = quoteEntityView(provider, dialect, 'MJ: Conversation Detail Ratings', 'vwConversationDetailRatings');
        const qId = dialect.QuoteIdentifier('ID');
        const qConvId = dialect.QuoteIdentifier('ConversationID');
        const qUserRating = dialect.QuoteIdentifier('UserRating');
        const qConvDetailId = dialect.QuoteIdentifier('ConversationDetailID');
        nonAnchoredBranches.push(
            `(${nonAnchoredGuard} AND ${nonChannelGuard} AND ${c('ID')} IN (SELECT _mj_cd.${qConvId} FROM ${detailView} _mj_cd ` +
                `WHERE _mj_cd.${qUserRating} IS NOT NULL OR _mj_cd.${qId} IN ` +
                `(SELECT _mj_cdr.${qConvDetailId} FROM ${ratingView} _mj_cdr)))`
        );
    }

    const nonAnchoredWhere = nonAnchoredBranches.length > 0 ? nonAnchoredBranches.join(' OR ') : '1 = 0';
    let nonAnchoredSql = wrapForEntityKind(provider, dialect, kind, isDirectConversationsEntity, nonAnchoredWhere);

    // 2e. Anchored conversations readable via linked entity/record/field security
    const anchored = await resolveReadableAnchoredConversationIds(provider, dialect, user, kind, params);
    const allBranches: string[] = [...nonAnchoredBranches];
    let anchoredCandidateSql: string | null = null;

    if (anchored.AnchoredCandidateFilter) {
        // Build dialect-quoted anchored candidate predicate for split counting on overflow.
        const entities = provider.Entities ?? [];
        const readableEntityIds = entities
            .filter((e) => e.ID && e.GetUserPermisions(user).CanRead)
            .map((e) => e.ID);
        const anchoredConds: string[] = [
            `${c('AnchorType')} IS NOT NULL`,
            `${c('LinkedEntityID')} IS NOT NULL`,
            `${c('LinkedRecordID')} IS NOT NULL`,
        ];
        if (readableEntityIds.length > 0) {
            const entIn = buildChunkedUuidInClause(c('LinkedEntityID'), readableEntityIds);
            if (entIn) {
                anchoredConds.push(`(${entIn})`);
            }
        }
        anchoredCandidateSql = wrapForEntityKind(
            provider,
            dialect,
            kind,
            isDirectConversationsEntity,
            anchoredConds.join(' AND ')
        );
    }

    if (anchored.Failed) {
        isExact = false;
    } else if (anchored.InlineCapExceeded) {
        // Extreme single-user cardinality (>10,000 readable anchored threads): include anchored
        // candidates in SQL and let PostRunView filter rows while split counting keeps totals exact.
        allBranches.push(`(${c('AnchorType')} IS NOT NULL AND ${c('LinkedEntityID')} IS NOT NULL AND ${c('LinkedRecordID')} IS NOT NULL)`);
        isExact = false;
    } else {
        const anchoredIn = buildChunkedUuidInClause(c('ID'), anchored.Ids);
        if (anchoredIn) {
            allBranches.push(`(${c('AnchorType')} IS NOT NULL AND ${anchoredIn})`);
        }
    }

    const combinedConvWhere = allBranches.length > 0 ? allBranches.join(' OR ') : '1 = 0';
    let combinedSql = wrapForEntityKind(provider, dialect, kind, isDirectConversationsEntity, combinedConvWhere);

    // 2h. Feedback Reviewer (D4) on MJ: Conversation Details: rated detail rows on non-anchored, non-channel conversations
    if (isFeedbackReviewer && entityLower === 'mj: conversation details') {
        const convView = quoteEntityView(provider, dialect, 'MJ: Conversations', 'vwConversations');
        const ratingView = quoteEntityView(provider, dialect, 'MJ: Conversation Detail Ratings', 'vwConversationDetailRatings');
        const qId = dialect.QuoteIdentifier('ID');
        const qConvId = dialect.QuoteIdentifier('ConversationID');
        const qUserRating = dialect.QuoteIdentifier('UserRating');
        const qConvDetailId = dialect.QuoteIdentifier('ConversationDetailID');
        const ratedDetailBranch =
            `((${qUserRating} IS NOT NULL OR ${qId} IN (SELECT _mj_cdr.${qConvDetailId} FROM ${ratingView} _mj_cdr)) ` +
            `AND ${qConvId} IN (SELECT _mj_c.${qId} FROM ${convView} _mj_c WHERE ${nonAnchoredGuard} AND ${nonChannelGuard}))`;
        combinedSql = combinedSql === '1 = 0' ? ratedDetailBranch : `((${combinedSql}) OR ${ratedDetailBranch})`;
        nonAnchoredSql = nonAnchoredSql === '1 = 0' ? ratedDetailBranch : `((${nonAnchoredSql}) OR ${ratedDetailBranch})`;
    }

    return {
        SQL: combinedSql,
        NonAnchoredSQL: nonAnchoredSql,
        AnchoredCandidateSQL: anchoredCandidateSql,
        IsExact: isExact,
        AnchoredOverflowed: anchored.Overflowed,
        SupportScope: supportScope,
    };
}

function wrapForEntityKind(
    provider: IMetadataProvider,
    dialect: SQLParserDialect,
    kind: ConversationEntityKind,
    isDirectConversationsEntity: boolean,
    convWhere: string
): string {
    if (convWhere === '1 = 0') {
        return '1 = 0';
    }
    if (isDirectConversationsEntity) {
        return convWhere;
    }
    const convView = quoteEntityView(provider, dialect, 'MJ: Conversations', 'vwConversations');
    const qId = dialect.QuoteIdentifier('ID');
    if (kind === 'family') {
        // IS-A descendants (`MJ: Comments`, `MJ: Field Suggestions`, `MJ: Agent Channels`, etc.)
        return `${qId} IN (SELECT _mj_c.${qId} FROM ${convView} _mj_c WHERE ${convWhere})`;
    }
    if (kind === 'direct-child') {
        const qConvId = dialect.QuoteIdentifier('ConversationID');
        return `${qConvId} IN (SELECT _mj_c.${qId} FROM ${convView} _mj_c WHERE ${convWhere})`;
    }
    if (kind === 'detail-child') {
        const detailView = quoteEntityView(provider, dialect, 'MJ: Conversation Details', 'vwConversationDetails');
        const qDetailId = dialect.QuoteIdentifier('ConversationDetailID');
        const qConvId = dialect.QuoteIdentifier('ConversationID');
        return (
            `${qDetailId} IN (SELECT _mj_cd.${qId} FROM ${detailView} _mj_cd ` +
            `INNER JOIN ${convView} _mj_c ON _mj_c.${qId} = _mj_cd.${qConvId} ` +
            `WHERE ${convWhere})`
        );
    }
    return '1 = 0';
}
