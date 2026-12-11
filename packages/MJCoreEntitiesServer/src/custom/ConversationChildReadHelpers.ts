import {
    BaseEntity,
    IMetadataProvider,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import { CanBypassLegacyAppReadHooksForEntity } from './RecordAccessNativeRlsGate';

const INTERNAL_CONVERSATION_SECURITY_SYMBOL = Symbol.for('__MJ_INTERNAL_CONVERSATION_SECURITY_PARAMS__');
const CONVERSATION_SQL_SCOPED_EXACT_SYMBOL = Symbol.for('__MJ_CONVERSATION_SQL_SCOPED_EXACT__');
const CONVERSATION_NATIVE_RLS_BYPASSED_SYMBOL = Symbol.for('__MJ_CONVERSATION_NATIVE_RLS_BYPASSED__');
const ORIGINAL_CONVERSATION_FIELDS_SYMBOL = Symbol.for('__MJ_ORIGINAL_CONVERSATION_FIELDS_BY_PARAMS__');
const PENDING_SPLIT_ANCHORED_COUNT_SYMBOL = Symbol.for('__MJ_CONVERSATION_PENDING_SPLIT_ANCHORED_COUNT__');
const IN_CLAUSE_CHUNK = 100;

/**
 * Exact set of built-in `MJ: Row Level Security Filters.ID` UUIDs semantically subsumed by
 * conversation Native DB RLS policies and read hooks. Any custom role with its own `ReadRLSFilterID`
 * is NOT in this list and fails closed onto app-layer role-filter enforcement.
 */
export const CONVERSATION_SUBSUMED_READ_RLS_FILTER_IDS: readonly string[] = [
    '3B30EC22-0E54-45F1-9F3A-A6B7100662A4', // UI: Accessible Conversations
    '1C886D5B-8C31-4B31-B428-5DCC1DE9463A', // UI: Accessible Conversation Children
    '4F736A20-451F-4A2C-B8CE-56EDC63DDBA3', // UI: Accessible Conversation Detail Children
    '40F10EAB-11C2-4BEB-9D38-C5C8E1F7C816', // UI: Accessible Conversation Detail Ratings
    '660E87E4-3ABE-4EE9-98D1-59BF630D3149', // Feedback Reviewer: Rated Conversations
    '2CA99705-B7DE-411F-BEE7-B8DD7D68C085', // Feedback Reviewer: Rated Conversation Details
    'BD7674B5-B7F7-4AB6-B171-E1C824C66C48', // Support Compliance: Scoped Conversations
    '69C8C429-4714-4028-8819-124F903D2393', // Support Compliance: Scoped Conversation Children
    'E24A5EA9-74B7-41C0-8222-6617EAA6658D', // Support Compliance: Scoped Conversation Detail Children
    '6D3FE98D-CF5C-4800-9192-877E3C4C5EEE', // Support Compliance: Scoped Conversation Detail Ratings
];

/**
 * Metadata attached by `ConversationPreRunViewHook` when anchored conversation pre-resolution
 * overflows `GetAnchoredPrecomputeLimit()` on a `count_only` (or extreme-cardinality paged) read.
 * `ConversationPostRunViewHook` uses this to add the exact keyset-paged anchored readable count
 * to the exact SQL non-anchored count without ever switching the read to capped counts.
 */
export interface PendingSplitAnchoredCount {
    readonly TargetEntityName: string;
    readonly Kind: ConversationEntityKind;
    /** Dialect-quoted SQL predicate selecting only anchored candidate rows for `TargetEntityName`. */
    readonly AnchoredCandidateSql: string;
    /** Dialect-quoted SQL predicate selecting only non-anchored readable rows for `TargetEntityName`. */
    readonly NonAnchoredSql: string;
    /** Shallow snapshot of the original caller `RunViewParams` (ExtraFilter, Parameters, ViewID/ViewEntity). */
    readonly OriginalParams: RunViewParams;
    /** True when the main SQL query executed `NonAnchoredSql` for `count_only`. */
    readonly MainQueryIsNonAnchoredOnly: boolean;
}

/** Conversation-family root and IS-A descendant entities. */
export const CONVERSATION_FAMILY_ENTITIES: readonly string[] = [
    'MJ: Conversations',
    'MJ: Comments',
    'MJ: Field Suggestions',
    'MJ: Agent Channels',
];

/** Child entities directly keyed by `ConversationID`. */
export const CONVERSATION_DIRECT_CHILD_ENTITIES: readonly string[] = [
    'MJ: Conversation Details',
    'MJ: Conversation Artifacts',
    'MJ: Conversation Branches',
    'MJ: Conversation Skills',
];

/** Grandchild entities keyed by `ConversationDetailID` -> `MJ: Conversation Details.ConversationID`. */
export const CONVERSATION_DETAIL_CHILD_ENTITIES: readonly string[] = [
    'MJ: Conversation Detail Attachments',
    'MJ: Conversation Detail Artifacts',
    'MJ: Conversation Detail Ratings',
];

/** Complete set of conversation-family and child entities enforced by `ConversationPostRunViewHook`. */
export const CONVERSATION_READ_PROTECTED_ENTITIES: readonly string[] = [
    ...CONVERSATION_FAMILY_ENTITIES,
    ...CONVERSATION_DIRECT_CHILD_ENTITIES,
    ...CONVERSATION_DETAIL_CHILD_ENTITIES,
];

export type ConversationEntityKind = 'family' | 'direct-child' | 'detail-child' | 'none';

/** Returns true if `params` was tagged as an internal conversation security query. */
export function IsInternalConversationSecurityQuery(params: object | null | undefined): boolean {
    if (!params || typeof params !== 'object') {
        return false;
    }
    return Boolean((params as Record<symbol, unknown>)[INTERNAL_CONVERSATION_SECURITY_SYMBOL]);
}

/** Marks an internal lookup `RunViewParams` so security hooks do not recurse into themselves. */
export function MarkInternalConversationSecurityQuery(params: object): void {
    (params as Record<symbol, boolean>)[INTERNAL_CONVERSATION_SECURITY_SYMBOL] = true;
}

/**
 * Marks `params` as having an exact server-authored SQL readable-set predicate attached via
 * `AttachServerSecurityPredicate`, so `PostRunView` hooks preserve exact DB `count_only` and
 * paged `TotalRowCount` whenever zero rows are removed by the post-filter second check.
 */
export function MarkConversationSqlScopedExact(params: object): void {
    (params as Record<symbol, boolean>)[CONVERSATION_SQL_SCOPED_EXACT_SYMBOL] = true;
}

/** Returns true when `ConversationPreRunViewHook` attached an exact SQL readable-set predicate. */
export function IsConversationSqlScopedExact(params: object | null | undefined): boolean {
    if (!params || typeof params !== 'object') {
        return false;
    }
    return Boolean((params as Record<symbol, boolean | undefined>)[CONVERSATION_SQL_SCOPED_EXACT_SYMBOL]);
}

/**
 * Marks `params` as handled directly by verified Native DB RLS (`RecordAccessGrant` policies),
 * allowing `ConversationPostRunViewHook` and `AnchoredConversationPostRunViewHook` to skip legacy
 * batch pre-resolution while keeping O(1) in-memory `AnchorType = 'Field'` FLS redaction active.
 */
export function MarkConversationNativeRlsBypassed(params: object): void {
    (params as Record<symbol, boolean>)[CONVERSATION_NATIVE_RLS_BYPASSED_SYMBOL] = true;
}

/** Returns true when `ConversationPreRunViewHook` verified Native DB RLS enforcement for `params`. */
export function IsConversationNativeRlsBypassed(params: object | null | undefined): boolean {
    if (!params || typeof params !== 'object') {
        return false;
    }
    return Boolean((params as Record<symbol, boolean | undefined>)[CONVERSATION_NATIVE_RLS_BYPASSED_SYMBOL]);
}

export function GetConversationOriginalFields(params: RunViewParams | null | undefined): string[] | undefined {
    if (!params || typeof params !== 'object') {
        return undefined;
    }
    return (params as unknown as Record<symbol, string[] | undefined>)[ORIGINAL_CONVERSATION_FIELDS_SYMBOL];
}

export function SetConversationOriginalFields(params: RunViewParams, fields: string[]): void {
    (params as unknown as Record<symbol, string[]>)[ORIGINAL_CONVERSATION_FIELDS_SYMBOL] = fields;
}

export function ClearConversationOriginalFields(params: RunViewParams | null | undefined): void {
    if (!params || typeof params !== 'object') {
        return;
    }
    delete (params as unknown as Record<symbol, string[] | undefined>)[ORIGINAL_CONVERSATION_FIELDS_SYMBOL];
}

/**
 * Single fail-closed gate deciding whether conversation-family and conversation child/grandchild
 * read hooks can delegate row filtering directly to verified Native DB RLS (`RecordAccessGrant`).
 */
export function CanBypassConversationReadHooks(
    provider: IMetadataProvider | null | undefined,
    entityName: string,
    user: UserInfo | null | undefined,
    kind: ConversationEntityKind
): boolean {
    if (!provider || !user || kind === 'none') {
        return false;
    }
    const entityLower = entityName.trim().toLowerCase();
    if (entityLower === 'mj: agent channels') {
        return false;
    }
    const entityInfo =
        (typeof provider.EntityByName === 'function' ? provider.EntityByName(entityName.trim()) : undefined) ??
        provider.Entities?.find((e) => e.Name.trim().toLowerCase() === entityLower) ??
        null;
    const isDirectConversationRootOrSubtype =
        entityLower === 'mj: conversations' ||
        entityLower === 'mj: comments' ||
        entityLower === 'mj: field suggestions';

    return CanBypassLegacyAppReadHooksForEntity({
        Provider: provider,
        EntityInfo: entityInfo,
        User: user,
        AllowedReadFilterIDs: CONVERSATION_SUBSUMED_READ_RLS_FILTER_IDS,
        RequireRecordGrantModel: isDirectConversationRootOrSubtype,
        RequiredRecordGrantEntityNames: isDirectConversationRootOrSubtype ? undefined : ['MJ: Conversations'],
    });
}

/** Attaches split anchored-count metadata on `params` via a non-serializable Symbol (never settable by clients). */
export function SetPendingSplitAnchoredCount(params: object, info: PendingSplitAnchoredCount): void {
    (params as Record<symbol, PendingSplitAnchoredCount>)[PENDING_SPLIT_ANCHORED_COUNT_SYMBOL] = info;
}

/** Reads any pending split anchored-count metadata attached by `ConversationPreRunViewHook`. */
export function GetPendingSplitAnchoredCount(params: object | null | undefined): PendingSplitAnchoredCount | null {
    if (!params || typeof params !== 'object') {
        return null;
    }
    return (params as Record<symbol, PendingSplitAnchoredCount | undefined>)[PENDING_SPLIT_ANCHORED_COUNT_SYMBOL] ?? null;
}

export function ClassifyConversationEntity(
    provider: IMetadataProvider | null,
    entityName: string
): ConversationEntityKind {
    const normalized = entityName.trim().toLowerCase();
    if (CONVERSATION_DIRECT_CHILD_ENTITIES.some((n) => n.toLowerCase() === normalized)) {
        return 'direct-child';
    }
    if (CONVERSATION_DETAIL_CHILD_ENTITIES.some((n) => n.toLowerCase() === normalized)) {
        return 'detail-child';
    }
    if (CONVERSATION_FAMILY_ENTITIES.some((n) => n.toLowerCase() === normalized)) {
        return 'family';
    }
    if (!provider) {
        return 'none';
    }
    const entityInfo =
        (typeof provider.EntityByName === 'function' ? provider.EntityByName(entityName.trim()) : undefined) ??
        provider.Entities?.find((e) => e.Name.trim().toLowerCase() === normalized);
    let cursor = entityInfo?.ParentEntityInfo ?? null;
    while (cursor) {
        if (cursor.Name.trim().toLowerCase() === 'mj: conversations') {
            return 'family';
        }
        cursor = cursor.ParentEntityInfo;
    }
    return 'none';
}

/** Returns true if `entityName` belongs to the conversation family or its child/grandchild entities. */
export function IsConversationProtectedEntity(
    provider: IMetadataProvider | null,
    entityName: string
): boolean {
    return ClassifyConversationEntity(provider, entityName) !== 'none';
}

export function ReadGenericRowField(row: unknown, fieldName: string): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    const raw =
        row instanceof BaseEntity
            ? row.GetFieldByName(fieldName)?.Value
            : (row as Record<string, unknown>)[fieldName];
    if (typeof raw === 'string' && raw.trim().length > 0) {
        return raw.trim();
    }
    return null;
}

export function StripSyntheticGenericFields<T>(row: T, originalFields: string[] | undefined): T {
    if (!originalFields || !row || typeof row !== 'object' || row instanceof BaseEntity) {
        return row;
    }
    const allowed = new Set(originalFields.map((f) => f.trim().toLowerCase()));
    const copy: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(row as Record<string, unknown>)) {
        if (allowed.has(key.toLowerCase()) && val !== undefined) {
            copy[key] = val;
        }
    }
    return copy as T;
}

export async function HydrateDetailConversationIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    detailIds: readonly string[]
): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(detailIds.filter((id) => IsValidUUID(id)).map((id) => id.trim()))];
    if (unique.length === 0) {
        return out;
    }
    const systemUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    for (let i = 0; i < unique.length; i += IN_CLAUSE_CHUNK) {
        const chunk = unique.slice(i, i + IN_CLAUSE_CHUNK);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const queryParams: RunViewParams = {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ID IN (${inList})`,
            Fields: ['ID', 'ConversationID'],
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(queryParams);
        const res = await rv.RunView<{ ID?: string; ConversationID?: string | null }>(queryParams, systemUser);
        if (!res.Success) {
            throw new Error(`Failed to hydrate conversation detail parents: ${res.ErrorMessage ?? 'unknown'}`);
        }
        for (const item of res.Results ?? []) {
            if (item.ID && item.ConversationID) {
                out.set(NormalizeUUID(item.ID), item.ConversationID.trim());
            }
        }
    }
    return out;
}

export async function HydrateChildForeignKeyByRowIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityName: string,
    fkColumn: 'ConversationID' | 'ConversationDetailID',
    rowIds: readonly string[]
): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(rowIds.filter((id) => IsValidUUID(id)).map((id) => id.trim()))];
    if (unique.length === 0) {
        return out;
    }
    const systemUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    for (let i = 0; i < unique.length; i += IN_CLAUSE_CHUNK) {
        const chunk = unique.slice(i, i + IN_CLAUSE_CHUNK);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const queryParams: RunViewParams = {
            EntityName: entityName,
            ExtraFilter: `ID IN (${inList})`, // pk-filter-ok: entityName is restricted to core MJ conversation child entities whose primary key is ID
            Fields: ['ID', fkColumn],
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(queryParams);
        const res = await rv.RunView<Record<string, unknown>>(queryParams, systemUser);
        if (!res.Success) {
            throw new Error(`Failed to hydrate ${entityName}.${fkColumn}: ${res.ErrorMessage ?? 'unknown'}`);
        }
        for (const item of res.Results ?? []) {
            const id = typeof item['ID'] === 'string' ? item['ID'].trim() : '';
            const fk = typeof item[fkColumn] === 'string' ? item[fkColumn].trim() : '';
            if (id && fk) {
                out.set(NormalizeUUID(id), fk);
            }
        }
    }
    return out;
}

export async function FilterReadableConversationChildren<TRow>(
    results: RunViewResult,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityName: string,
    kind: 'direct-child' | 'detail-child',
    originalFields: string[] | undefined,
    resolveReadableConversationIds: (conversationIds: readonly string[]) => Promise<Set<string>>,
    isSqlScopedExact = false,
    extraAllowedRowIds?: ReadonlySet<string>
): Promise<RunViewResult> {
    const rawRows: TRow[] = Array.isArray(results.Results) ? (results.Results as TRow[]) : [];
    const rowConvIds: Array<string | null> = new Array<string | null>(rawRows.length).fill(null);

    if (kind === 'direct-child') {
        const missingRowIds: string[] = [];
        for (let i = 0; i < rawRows.length; i++) {
            const cid = ReadGenericRowField(rawRows[i], 'ConversationID');
            if (cid) {
                rowConvIds[i] = cid;
            } else {
                const rowId = ReadGenericRowField(rawRows[i], 'ID');
                if (rowId) missingRowIds.push(rowId);
            }
        }
        if (missingRowIds.length > 0) {
            const hydratedFk = await HydrateChildForeignKeyByRowIds(
                provider,
                contextUser,
                entityName,
                'ConversationID',
                missingRowIds
            );
            for (let i = 0; i < rawRows.length; i++) {
                if (!rowConvIds[i]) {
                    const rowId = ReadGenericRowField(rawRows[i], 'ID');
                    if (rowId) rowConvIds[i] = hydratedFk.get(NormalizeUUID(rowId)) ?? null;
                }
            }
        }
    } else {
        const rowDetailIds: Array<string | null> = new Array<string | null>(rawRows.length).fill(null);
        const missingRowIds: string[] = [];
        for (let i = 0; i < rawRows.length; i++) {
            const did = ReadGenericRowField(rawRows[i], 'ConversationDetailID');
            if (did) {
                rowDetailIds[i] = did;
            } else {
                const rowId = ReadGenericRowField(rawRows[i], 'ID');
                if (rowId) missingRowIds.push(rowId);
            }
        }
        if (missingRowIds.length > 0) {
            const hydratedFk = await HydrateChildForeignKeyByRowIds(
                provider,
                contextUser,
                entityName,
                'ConversationDetailID',
                missingRowIds
            );
            for (let i = 0; i < rawRows.length; i++) {
                if (!rowDetailIds[i]) {
                    const rowId = ReadGenericRowField(rawRows[i], 'ID');
                    if (rowId) rowDetailIds[i] = hydratedFk.get(NormalizeUUID(rowId)) ?? null;
                }
            }
        }
        const uniqueDetailIds = [...new Set(rowDetailIds.filter((d): d is string => Boolean(d)))];
        const detailToConv = await HydrateDetailConversationIds(provider, contextUser, uniqueDetailIds);
        for (let i = 0; i < rawRows.length; i++) {
            const did = rowDetailIds[i];
            if (did) {
                rowConvIds[i] = detailToConv.get(NormalizeUUID(did)) ?? null;
            }
        }
    }

    const uniqueConvIds = [...new Set(rowConvIds.filter((c): c is string => Boolean(c)))];
    const readableConvNormIds =
        uniqueConvIds.length > 0 ? await resolveReadableConversationIds(uniqueConvIds) : new Set<string>();

    const keptRows: TRow[] = [];
    for (let i = 0; i < rawRows.length; i++) {
        const cid = rowConvIds[i];
        const rowId = extraAllowedRowIds && extraAllowedRowIds.size > 0 ? ReadGenericRowField(rawRows[i], 'ID') : null;
        if (
            (cid && readableConvNormIds.has(NormalizeUUID(cid))) ||
            (rowId && extraAllowedRowIds?.has(NormalizeUUID(rowId)))
        ) {
            keptRows.push(StripSyntheticGenericFields(rawRows[i], originalFields));
        }
    }

    const isPaged = (results.TotalRowCount ?? rawRows.length) > rawRows.length;
    const removedCount = rawRows.length - keptRows.length;
    const preserveExactTotal = isSqlScopedExact && removedCount === 0;
    if (removedCount === 0 && !originalFields && (!isPaged || preserveExactTotal)) {
        return results;
    }
    const nextTotalRowCount = preserveExactTotal
        ? (results.TotalRowCount ?? keptRows.length)
        : isPaged
            ? keptRows.length
            : Math.max(0, (results.TotalRowCount ?? rawRows.length) - removedCount);
    return {
        ...results,
        Results: keptRows,
        RowCount: keptRows.length,
        TotalRowCount: nextTotalRowCount,
    };
}
