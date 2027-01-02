import {
    AttachServerSecurityPredicate,
    BaseEntity,
    BaseEntityResult,
    CompositeFilter,
    CompositeKey,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    EntitySaveOptions,
    type FilterNode,
    IMetadataProvider,
    IsAnonymousPrincipal,
    IsCompositeFilter,
    IsListFilter,
    IsPlatformSQL,
    IsRelatedFilter,
    IsSimpleFilter,
    LogError,
    Metadata,
    ParseFilterField,
    type PlatformSQL,
    PostRunViewHook,
    PreRunViewHook,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
    RunView,
    type RunViewParameters,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJProjectEntity,
    MJProjectRecordLinkEntity,
    ProjectHubEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';

export const PROJECT_RECORD_LINKS_ENTITY_NAME = 'MJ: Project Record Links';

/** Fields masked on `MJ: Project Record Links` rows whose target `(EntityID, RecordID)` is unreadable (`F-41`). */
export const PROJECT_RECORD_LINK_MASKED_FIELDS = ['DisplayLabel', 'Notes'] as const;

/** Structural non-masked columns on `MJ: Project Record Links` permitted in caller filter/sort predicates (`P1-8`). */
const PROJECT_RECORD_LINK_SAFE_ALLOWED_FIELDS: ReadonlySet<string> = new Set<string>([
    'id',
    'projectid',
    'entityid',
    'recordid',
    'projectlinktypeid',
    'ispinned',
    'sortorder',
    'addedbyuserid',
    '__mj_createdat',
    '__mj_updatedat',
    'project',
    'entity',
    'projectlinktype',
    'addedbyuser',
]);

const PROJECT_LINK_SQL_KEYWORDS: ReadonlySet<string> = new Set<string>([
    'and',
    'or',
    'not',
    'in',
    'is',
    'null',
    'like',
    'between',
    'lower',
    'upper',
    'trim',
    'ltrim',
    'rtrim',
    'cast',
    'convert',
    'nvarchar',
    'varchar',
    'char',
    'nchar',
    'text',
    'uuid',
    'uniqueidentifier',
    'true',
    'false',
]);

const PROJECT_LINK_SAFE_ORDER_BY_RE =
    /^(?:\[([A-Za-z_][A-Za-z0-9_]*)\]|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))(?:\s+(?:ASC|DESC))?$/i;

function isSqlIdentStart(ch: string): boolean {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isSqlIdentChar(ch: string): boolean {
    return isSqlIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function stripSqlCommentsAndLiteralsForLinkProbe(fragment: string, nestedBlockComments: boolean): string {
    const out: string[] = [];
    let i = 0;
    while (i < fragment.length) {
        const ch = fragment[i];
        if (ch === '-' && fragment[i + 1] === '-') {
            out.push(' ');
            i += 2;
            while (i < fragment.length && fragment[i] !== '\r' && fragment[i] !== '\n') i++;
            continue;
        }
        if (ch === '/' && fragment[i + 1] === '*') {
            let depth = 1;
            let j = i + 2;
            while (j < fragment.length && depth > 0) {
                if (nestedBlockComments && fragment[j] === '/' && fragment[j + 1] === '*') {
                    depth++;
                    j += 2;
                } else if (fragment[j] === '*' && fragment[j + 1] === '/') {
                    depth--;
                    j += 2;
                } else {
                    j++;
                }
            }
            if (depth === 0) {
                out.push(' ');
                i = j;
                continue;
            }
        }
        if (ch === '"') {
            let j = i + 1;
            while (j < fragment.length) {
                if (fragment[j] === '"') {
                    if (fragment[j + 1] === '"') {
                        j += 2;
                    } else {
                        out.push(fragment.slice(i, j + 1));
                        i = j + 1;
                        j = -1;
                        break;
                    }
                } else {
                    j++;
                }
            }
            if (j === -1) continue;
        }
        if (ch === '[') {
            let j = i + 1;
            while (j < fragment.length) {
                if (fragment[j] === ']') {
                    if (fragment[j + 1] === ']') {
                        j += 2;
                    } else {
                        out.push(fragment.slice(i, j + 1));
                        i = j + 1;
                        j = -1;
                        break;
                    }
                } else {
                    j++;
                }
            }
            if (j === -1) continue;
        }
        const isPrefixedQuote =
            (ch === 'E' || ch === 'e' || ch === 'N' || ch === 'n') &&
            fragment[i + 1] === "'" &&
            (i === 0 || !isSqlIdentChar(fragment[i - 1]));
        if (ch === "'" || isPrefixedQuote) {
            const isPgEscaped = (ch === 'E' || ch === 'e') && isPrefixedQuote;
            let j = (isPrefixedQuote ? i + 1 : i) + 1;
            while (j < fragment.length) {
                if (isPgEscaped && fragment[j] === '\\' && j + 1 < fragment.length) {
                    j += 2;
                    continue;
                }
                if (fragment[j] === "'") {
                    if (fragment[j + 1] === "'") {
                        j += 2;
                    } else {
                        out.push(' ');
                        i = j + 1;
                        j = -1;
                        break;
                    }
                } else {
                    j++;
                }
            }
            if (j === -1) continue;
        }
        out.push(ch);
        i++;
    }
    return out.join('');
}

function readLinkSqlIdentifierAt(sql: string, pos: number): { RawLower: string; End: number } | null {
    const ch = sql[pos];
    if (ch === '[') {
        let j = pos + 1;
        while (j < sql.length) {
            if (sql[j] === ']') {
                if (sql[j + 1] === ']') {
                    j += 2;
                    continue;
                }
                const rawLower = sql.slice(pos + 1, j).replace(/\]\]/g, ']').trim().toLowerCase();
                return rawLower.length > 0 ? { RawLower: rawLower, End: j + 1 } : null;
            }
            j++;
        }
        return null;
    }
    if (ch === '"') {
        let j = pos + 1;
        while (j < sql.length) {
            if (sql[j] === '"') {
                if (sql[j + 1] === '"') {
                    j += 2;
                    continue;
                }
                const rawLower = sql.slice(pos + 1, j).replace(/""/g, '"').trim().toLowerCase();
                return rawLower.length > 0 ? { RawLower: rawLower, End: j + 1 } : null;
            }
            j++;
        }
        return null;
    }
    if (isSqlIdentStart(ch)) {
        let j = pos + 1;
        while (j < sql.length && isSqlIdentChar(sql[j])) j++;
        return { RawLower: sql.slice(pos, j).toLowerCase(), End: j };
    }
    return null;
}

function linkSqlFragmentReferencesRestrictedColumn(
    sqlText: string,
    parameters?: RunViewParameters
): boolean {
    const normalizedParamKeys = new Set(
        Object.keys(parameters ?? {}).map((k) => k.trim().replace(/^@/, '').toLowerCase())
    );
    const variants = sqlText.includes('/*')
        ? [
              stripSqlCommentsAndLiteralsForLinkProbe(sqlText, true),
              stripSqlCommentsAndLiteralsForLinkProbe(sqlText, false),
          ]
        : [stripSqlCommentsAndLiteralsForLinkProbe(sqlText, true)];
    for (const stripped of variants) {
        let i = 0;
        while (i < stripped.length) {
            const ch = stripped[i];
            if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
                i++;
                continue;
            }
            if (ch === '@' && i + 1 < stripped.length && isSqlIdentStart(stripped[i + 1])) {
                let j = i + 2;
                while (j < stripped.length && isSqlIdentChar(stripped[j])) j++;
                if (!normalizedParamKeys.has(stripped.slice(i + 1, j).toLowerCase())) {
                    return true;
                }
                i = j;
                continue;
            }
            if (ch === '[' || ch === '"' || isSqlIdentStart(ch)) {
                const ident = readLinkSqlIdentifierAt(stripped, i);
                if (!ident) {
                    return true;
                }
                if (
                    !PROJECT_LINK_SQL_KEYWORDS.has(ident.RawLower) &&
                    !PROJECT_RECORD_LINK_SAFE_ALLOWED_FIELDS.has(ident.RawLower)
                ) {
                    return true;
                }
                i = ident.End;
                continue;
            }
            i++;
        }
    }
    return false;
}

function linkOrderByReferencesRestrictedColumn(orderByText: string): boolean {
    const clauses = orderByText.split(',').map((s) => s.trim()).filter(Boolean);
    for (const clause of clauses) {
        const match = PROJECT_LINK_SAFE_ORDER_BY_RE.exec(clause);
        const col = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim().toLowerCase();
        if (!col || !PROJECT_RECORD_LINK_SAFE_ALLOWED_FIELDS.has(col)) {
            return true;
        }
    }
    return false;
}

function linkPlatformSqlReferencesRestricted(
    value: string | PlatformSQL | undefined,
    parameters: RunViewParameters | undefined,
    orderByMode: boolean
): boolean {
    if (value == null) {
        return false;
    }
    const variants: string[] = [];
    if (typeof value === 'string') {
        variants.push(value);
    } else if (IsPlatformSQL(value)) {
        variants.push(
            value.default,
            ...(value.sqlserver ? [value.sqlserver] : []),
            ...(value.postgresql ? [value.postgresql] : [])
        );
    } else {
        return true;
    }
    for (const variant of variants) {
        const trimmed = variant.trim();
        if (trimmed.length === 0) continue;
        if (orderByMode) {
            if (linkOrderByReferencesRestrictedColumn(trimmed)) return true;
        } else if (linkSqlFragmentReferencesRestrictedColumn(trimmed, parameters)) {
            return true;
        }
    }
    return false;
}

function linkCompositeFilterReferencesRestricted(filter: FilterNode | CompositeFilter): boolean {
    const node = filter instanceof CompositeFilter ? filter.ToDescriptor() : filter;
    if (IsSimpleFilter(node)) {
        const parsed = ParseFilterField(node.field);
        if (parsed.Source !== null) {
            return true;
        }
        return !PROJECT_RECORD_LINK_SAFE_ALLOWED_FIELDS.has(parsed.Name.trim().toLowerCase());
    }
    if (IsRelatedFilter(node) || IsListFilter(node)) {
        return true;
    }
    if (IsCompositeFilter(node)) {
        return node.filters.some((child) => linkCompositeFilterReferencesRestricted(child));
    }
    return true;
}

/**
 * Returns `true` when `user` carries session-level row restrictions (`APIKeyRowFilters` or
 * `targetWithinActor` impersonation) that apply even to `Owner`-type users (`F-28` / `P1-8`).
 */
function userCarriesSessionRowRestrictions(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    if (user.ImpersonationContext?.ScopeMode === 'targetWithinActor') {
        return true;
    }
    return Array.isArray(user.APIKeyRowFilters) && user.APIKeyRowFilters.length > 0;
}

/**
 * Returns `true` when a `RunView` over `MJ: Project Record Links` filters, sorts, searches,
 * loads a stored view, or aggregates over masked metadata columns (`DisplayLabel`, `Notes`),
 * preventing blind filter/sort/`count_only` exfiltration oracles (`P1-8`).
 */
export function DoesProjectRecordLinkQueryProbeMaskedColumns(params: RunViewParams): boolean {
    if (!params) {
        return false;
    }
    if (typeof params.UserSearchString === 'string' && params.UserSearchString.trim().length > 0) {
        return true;
    }
    if (params.ViewID || params.ViewName || params.ViewEntity || params.Properties || params.ServerProperties) {
        return true;
    }
    if (Array.isArray(params.Aggregates) && params.Aggregates.length > 0) {
        return true;
    }
    if (linkPlatformSqlReferencesRestricted(params.OverrideExcludeFilter, params.Parameters, false)) {
        return true;
    }
    if (params.Filter != null && linkCompositeFilterReferencesRestricted(params.Filter)) {
        return true;
    }
    if (linkPlatformSqlReferencesRestricted(params.ExtraFilter, params.Parameters, false)) {
        return true;
    }
    if (linkPlatformSqlReferencesRestricted(params.OrderBy, params.Parameters, true)) {
        return true;
    }
    return false;
}

/** Maximum target primary keys verified per batched `RunViews` chunk during `ProjectRecordLink` read masking. */
const PROJECT_LINK_TARGET_VERIFY_CHUNK_SIZE = 200;

const PROJECT_LINK_HOOK_REGISTERED_KEY = '__MJ_PROJECT_RECORD_LINK_READ_HOOK_REGISTERED__';
const PROJECT_LINK_ORIG_FIELDS_KEY = '__MJ_PROJECT_RECORD_LINK_ORIG_FIELDS__';
const PROJECT_LINK_INTERNAL_LOOKUP_PARAMS_KEY = '__MJ_PROJECT_RECORD_LINK_INTERNAL_LOOKUP_PARAMS__';

/** Row decision returned by {@link EvaluateProjectRecordLinkRows}. */
export type ProjectRecordLinkRowDecision =
    | { readonly Action: 'Keep' }
    | { readonly Action: 'Transform'; readonly Row: unknown };

export function IsProjectRecordLinkReadExemptUser(user: UserInfo | null | undefined): boolean {
    if (!user || IsAnonymousPrincipal(user)) {
        return false;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(user)) {
        return true;
    }
    if (userCarriesSessionRowRestrictions(user)) {
        return false;
    }
    return user.Type?.trim().toLowerCase() === 'owner';
}

function isProjectLinkReadExemptUser(user: UserInfo | null | undefined): boolean {
    return IsProjectRecordLinkReadExemptUser(user);
}

function readRowStringField(row: unknown, fieldName: string): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof BaseEntity || typeof (row as { GetFieldByName?: unknown }).GetFieldByName === 'function') {
        const val = (row as BaseEntity).GetFieldByName(fieldName)?.Value;
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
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

function blankMaskedFieldsOnRow(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    const targetsLower = new Set<string>(PROJECT_RECORD_LINK_MASKED_FIELDS.map((f) => f.toLowerCase()));
    const maybeEntity = row as { Fields?: Array<{ Name: string; Value: unknown; ResetOldValue?: () => void; ResetNeverSetFlag?: () => void }> };
    if (row instanceof BaseEntity || (Array.isArray(maybeEntity.Fields) && typeof (row as { GetFieldByName?: unknown }).GetFieldByName === 'function')) {
        for (const field of maybeEntity.Fields ?? []) {
            if (targetsLower.has(field.Name.trim().toLowerCase()) && field.Value != null) {
                if (typeof field.ResetNeverSetFlag === 'function') {
                    field.ResetNeverSetFlag();
                }
                field.Value = null;
                if (typeof field.ResetOldValue === 'function') {
                    field.ResetOldValue();
                }
            }
        }
        return row;
    }
    const rec = row as Record<string, unknown>;
    let needsClone = false;
    for (const [k, v] of Object.entries(rec)) {
        if (targetsLower.has(k.trim().toLowerCase()) && v != null) {
            needsClone = true;
            break;
        }
    }
    if (!needsClone) {
        return row;
    }
    const copy: Record<string, unknown> = { ...rec };
    for (const k of Object.keys(copy)) {
        if (targetsLower.has(k.trim().toLowerCase())) {
            copy[k] = null;
        }
    }
    return copy;
}

function getOriginalFieldsWeakMap(): WeakMap<RunViewParams, string[]> {
    const store = GetGlobalObjectStore();
    if (store) {
        if (!(store[PROJECT_LINK_ORIG_FIELDS_KEY] instanceof WeakMap)) {
            store[PROJECT_LINK_ORIG_FIELDS_KEY] = new WeakMap<RunViewParams, string[]>();
        }
        return store[PROJECT_LINK_ORIG_FIELDS_KEY] as WeakMap<RunViewParams, string[]>;
    }
    return new WeakMap<RunViewParams, string[]>();
}

function getInternalViewLookupParamsSet(): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (store) {
        if (!(store[PROJECT_LINK_INTERNAL_LOOKUP_PARAMS_KEY] instanceof WeakSet)) {
            store[PROJECT_LINK_INTERNAL_LOOKUP_PARAMS_KEY] = new WeakSet<object>();
        }
        return store[PROJECT_LINK_INTERNAL_LOOKUP_PARAMS_KEY] as WeakSet<object>;
    }
    return new WeakSet<object>();
}

function canonicalizeProjectLinkEntityName(name: string, provider: IMetadataProvider | null): string {
    const trimmed = name.trim();
    if (!trimmed) {
        return '';
    }
    const byName = typeof provider?.EntityByName === 'function' ? provider.EntityByName(trimmed) : undefined;
    if (byName?.Name) {
        return byName.Name;
    }
    if (Array.isArray(provider?.Entities)) {
        const match = provider.Entities.find((e) => e.Name.trim().toLowerCase() === trimmed.toLowerCase());
        if (match?.Name) {
            return match.Name;
        }
    }
    return trimmed;
}

function projectLinkEntityNamesMatch(
    actualName: string | null | undefined,
    expectedName: string,
    provider: IMetadataProvider | null
): boolean {
    if (!actualName) {
        return false;
    }
    return (
        canonicalizeProjectLinkEntityName(actualName, provider).trim().toLowerCase() ===
        canonicalizeProjectLinkEntityName(expectedName, provider).trim().toLowerCase()
    );
}

function resolveViewEntityTargetName(
    viewEntity: { Entity?: string; EntityID?: string } | undefined,
    provider: IMetadataProvider | null
): string | null {
    const fromName =
        typeof viewEntity?.Entity === 'string' && viewEntity.Entity.trim().length > 0
            ? viewEntity.Entity.trim()
            : null;
    const fromId =
        provider && typeof viewEntity?.EntityID === 'string' && viewEntity.EntityID.trim().length > 0
            ? resolveLinkTargetEntity(provider, viewEntity.EntityID.trim())?.Name ?? null
            : null;
    if (fromName && fromId && !projectLinkEntityNamesMatch(fromName, fromId, provider)) {
        throw new Error(`RunView ViewEntity Entity ('${fromName}') does not match EntityID ('${fromId}').`);
    }
    return fromName ?? fromId;
}

async function lookupSavedViewEntityName(
    params: RunViewParams,
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined
): Promise<string | null> {
    const trimmedViewId = typeof params.ViewID === 'string' ? params.ViewID.trim() : '';
    const trimmedViewName = typeof params.ViewName === 'string' ? params.ViewName.trim() : '';
    const filter =
        trimmedViewId && IsValidUUID(trimmedViewId)
            ? `ID='${EscapeSQLString(trimmedViewId)}'`
            : trimmedViewName
              ? `Name='${EscapeSQLString(trimmedViewName)}'`
              : '';
    if (!filter) {
        throw new Error('Permission denied: RunView view reference could not be resolved.');
    }
    const queryActor = contextUser ?? (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? undefined;
    const lookupParams: RunViewParams = {
        EntityName: 'MJ: User Views',
        ExtraFilter: filter,
        Fields: ['ID', 'Entity', 'EntityID'],
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'simple',
    };
    getInternalViewLookupParamsSet().add(lookupParams);
    const res = await RunView.FromMetadataProvider(provider).RunView<{
        ID?: string;
        Entity?: string;
        EntityID?: string;
    }>(lookupParams, queryActor);
    if (!res?.Success) {
        throw new Error(
            `Permission denied: unable to resolve target entity for RunView view reference (${res?.ErrorMessage || 'view lookup failed'}).`
        );
    }
    const row = res.Results?.[0];
    if (typeof row?.Entity === 'string' && row.Entity.trim().length > 0) {
        return row.Entity.trim();
    }
    if (typeof row?.EntityID === 'string' && row.EntityID.trim().length > 0) {
        return resolveLinkTargetEntity(provider, row.EntityID.trim())?.Name ?? null;
    }
    return null;
}

/**
 * Resolves the target entity name of a `RunView` invocation across `EntityName`,
 * `ViewEntity.Entity`, `ViewEntity.EntityID`, `ViewID`, and `ViewName` (`P1-6`),
 * failing closed on unresolved saved-view references or entity/view mismatches.
 */
async function resolveProjectLinkRunViewEntityNameAsync(
    params: RunViewParams,
    provider: IMetadataProvider | null,
    contextUser: UserInfo | undefined
): Promise<string> {
    const rawEntityName =
        typeof params.EntityName === 'string' && params.EntityName.trim().length > 0
            ? params.EntityName.trim()
            : null;
    const viewEntity = params.ViewEntity as { Entity?: string; EntityID?: string } | undefined;
    let viewEntityName = resolveViewEntityTargetName(viewEntity, provider);

    if (rawEntityName && viewEntityName && !projectLinkEntityNamesMatch(rawEntityName, viewEntityName, provider)) {
        throw new Error(
            `RunView EntityName ('${rawEntityName}') does not match view entity ('${viewEntityName}').`
        );
    }

    const syncResolved = rawEntityName
        ? canonicalizeProjectLinkEntityName(rawEntityName, provider)
        : viewEntityName
          ? canonicalizeProjectLinkEntityName(viewEntityName, provider)
          : null;

    const hasViewRef = Boolean(params.ViewID || params.ViewName);
    if (!hasViewRef || !provider || provider.ProviderType !== 'Database') {
        if (!syncResolved && typeof params.ViewName === 'string' && params.ViewName.trim().length > 0 && provider) {
            const byEntityName =
                typeof provider.EntityByName === 'function' ? provider.EntityByName(params.ViewName.trim()) : undefined;
            if (byEntityName?.Name) {
                return byEntityName.Name;
            }
        }
        return syncResolved ?? '';
    }

    if (!viewEntityName) {
        viewEntityName = await lookupSavedViewEntityName(params, provider, contextUser);
    }
    if (syncResolved && viewEntityName && !projectLinkEntityNamesMatch(syncResolved, viewEntityName, provider)) {
        throw new Error(
            `RunView EntityName ('${syncResolved}') does not match view entity ('${viewEntityName}').`
        );
    }

    const resolved = syncResolved ?? (viewEntityName ? canonicalizeProjectLinkEntityName(viewEntityName, provider) : null);
    if (!resolved && (params.EntityName || params.ViewID || params.ViewName || params.ViewEntity)) {
        throw new Error('Permission denied: target entity for RunView could not be resolved.');
    }
    return resolved ?? '';
}

function resolveProjectLinkHookProvider(
    hookProvider: IMetadataProvider | null | undefined,
    contextUser: UserInfo | null | undefined
): IMetadataProvider | null {
    return (
        hookProvider ??
        contextUser?.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when provider is not attached to hook or user
        null
    );
}

interface ParsedProjectLinkTargetKey {
    readonly Key: CompositeKey;
    readonly NormalizedKey: string;
}

interface PendingProjectLinkEntityBatch {
    readonly Entity: EntityInfo;
    readonly UniqueKeys: Map<string, CompositeKey>;
    readonly Rows: Array<{ readonly RowIndex: number; readonly NormalizedKey: string }>;
}

function isValidLinkPkValue(pk: EntityFieldInfo, value: string): boolean {
    const sqlType = (pk.Type ?? '').trim().toLowerCase();
    if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') {
        return IsValidUUID(value);
    }
    if (pk.TSType === EntityFieldTSType.Number) {
        return /^-?\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value));
    }
    return true;
}

function parseProjectLinkTargetKey(
    entityInfo: EntityInfo,
    rawRecordId: string | null | undefined
): ParsedProjectLinkTargetKey | null {
    const trimmed = typeof rawRecordId === 'string' ? rawRecordId.trim() : '';
    const pks = entityInfo.PrimaryKeys;
    if (!trimmed || !Array.isArray(pks) || pks.length === 0) {
        return null;
    }
    let key: CompositeKey;
    try {
        key = CompositeKey.FromURLSegment(entityInfo, trimmed);
    } catch {
        return null;
    }
    if (!key.HasValue || key.KeyValuePairs.length !== pks.length) {
        return null;
    }
    const parts: string[] = [];
    for (const pk of pks) {
        const kv = key.KeyValuePairs.find(
            (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase()
        );
        if (!kv || kv.Value === null || kv.Value === undefined) {
            return null;
        }
        const strVal = String(kv.Value).trim();
        if (!strVal || !isValidLinkPkValue(pk, strVal)) {
            return null;
        }
        parts.push(strVal.toLowerCase());
    }
    return { Key: key, NormalizedKey: parts.join('\u0000') };
}

function formatLinkPkLiteral(pk: EntityFieldInfo, value: unknown): string | null {
    const strVal = value != null ? String(value).trim() : '';
    if (!strVal || !isValidLinkPkValue(pk, strVal)) {
        return null;
    }
    if (pk.TSType === EntityFieldTSType.Number) {
        return strVal;
    }
    return `'${EscapeSQLString(strVal)}'`;
}

function quoteLinkColumn(provider: IMetadataProvider, columnName: string): string {
    if (provider instanceof DatabaseProviderBase) {
        return provider.QuoteIdentifier(columnName);
    }
    return columnName;
}

function buildLinkTargetBatchFilter(
    entityInfo: EntityInfo,
    keys: readonly CompositeKey[],
    provider: IMetadataProvider
): string | null {
    if (keys.length === 0 || entityInfo.PrimaryKeys.length === 0) {
        return null;
    }
    if (entityInfo.PrimaryKeys.length === 1) {
        const pk = entityInfo.FirstPrimaryKey; // first-pk-ok: single-column PK branch (PrimaryKeys.length === 1)
        const col = quoteLinkColumn(provider, pk.Name);
        const literals: string[] = [];
        for (const key of keys) {
            const lit = formatLinkPkLiteral(pk, key.KeyValuePairs[0]?.Value);
            if (lit) {
                literals.push(lit);
            }
        }
        return literals.length > 0 ? `${col} IN (${literals.join(',')})` : null;
    }
    const clauses: string[] = [];
    for (const key of keys) {
        const conjuncts: string[] = [];
        let valid = true;
        for (const pk of entityInfo.PrimaryKeys) {
            const kv = key.KeyValuePairs.find(
                (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase()
            );
            const lit = formatLinkPkLiteral(pk, kv?.Value);
            if (!lit) {
                valid = false;
                break;
            }
            conjuncts.push(`${quoteLinkColumn(provider, pk.Name)} = ${lit}`);
        }
        if (valid && conjuncts.length > 0) {
            clauses.push(`(${conjuncts.join(' AND ')})`);
        }
    }
    return clauses.length > 0 ? `(${clauses.join(' OR ')})` : null;
}

function normalizeLinkResultRowKey(entityInfo: EntityInfo, row: Record<string, unknown>): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    let key: CompositeKey;
    try {
        key = CompositeKey.FromEntityRecord(entityInfo, row);
    } catch {
        return null;
    }
    const parts: string[] = [];
    for (const pk of entityInfo.PrimaryKeys) {
        const kv = key.KeyValuePairs.find(
            (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase()
        );
        if (!kv || kv.Value === null || kv.Value === undefined) {
            return null;
        }
        const strVal = String(kv.Value).trim();
        if (!strVal) {
            return null;
        }
        parts.push(strVal.toLowerCase());
    }
    return parts.join('\u0000');
}

function resolveLinkTargetEntity(provider: IMetadataProvider, entityId: string): EntityInfo | null {
    if (typeof provider.EntityByID === 'function') {
        const found = provider.EntityByID(entityId);
        if (found) {
            return found;
        }
    }
    if (Array.isArray(provider.Entities)) {
        return provider.Entities.find((e) => UUIDsEqual(e.ID, entityId)) ?? null;
    }
    return null;
}

function linkProviderHasConfiguredPermissions(provider: IMetadataProvider): boolean {
    return Array.isArray(provider.Entities) && provider.Entities.some(
        (e) => Array.isArray(e.Permissions) && e.Permissions.length > 0
    );
}

/**
 * Evaluates target-record readability for `MJ: Project Record Links` rows (`F-41`).
 * Never drops rows (Project readability is enforced by RLS), but masks `DisplayLabel` and `Notes`
 * to `null` whenever `contextUser` cannot read the linked `(EntityID, RecordID)` target record.
 */
export async function EvaluateProjectRecordLinkRows(
    rows: readonly unknown[],
    _params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<ProjectRecordLinkRowDecision[]> {
    if (rows.length === 0) {
        return [];
    }
    if (isProjectLinkReadExemptUser(contextUser)) {
        return rows.map(() => ({ Action: 'Keep' }));
    }

    const hasPerms = linkProviderHasConfiguredPermissions(provider);
    const maskRow = (row: unknown): ProjectRecordLinkRowDecision => ({
        Action: 'Transform',
        Row: blankMaskedFieldsOnRow(row),
    });

    const decisions: Array<ProjectRecordLinkRowDecision | null> = new Array(rows.length).fill(null);
    const pendingByEntity = new UUIDMap<PendingProjectLinkEntityBatch>();

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const entityId = readRowStringField(row, 'EntityID');
        const recordId = readRowStringField(row, 'RecordID');
        if (!entityId || !recordId) {
            decisions[i] = maskRow(row);
            continue;
        }
        const entityInfo = resolveLinkTargetEntity(provider, entityId);
        if (!entityInfo) {
            decisions[i] = maskRow(row);
            continue;
        }
        if (hasPerms && !entityInfo.GetUserPermisions(contextUser)?.CanRead) {
            decisions[i] = maskRow(row);
            continue;
        }
        const parsed = parseProjectLinkTargetKey(entityInfo, recordId);
        if (!parsed) {
            decisions[i] = maskRow(row);
            continue;
        }
        let batch = pendingByEntity.Get(entityInfo.ID);
        if (!batch) {
            batch = { Entity: entityInfo, UniqueKeys: new Map<string, CompositeKey>(), Rows: [] };
            pendingByEntity.Set(entityInfo.ID, batch);
        }
        if (!batch.UniqueKeys.has(parsed.NormalizedKey)) {
            batch.UniqueKeys.set(parsed.NormalizedKey, parsed.Key);
        }
        batch.Rows.push({ RowIndex: i, NormalizedKey: parsed.NormalizedKey });
    }

    if (pendingByEntity.Size > 0) {
        const visibleByEntity = await verifyReadableProjectLinkTargets(pendingByEntity, contextUser, provider);
        for (const [, batch] of pendingByEntity) {
            const visibleSet = visibleByEntity?.Get(batch.Entity.ID);
            for (const entry of batch.Rows) {
                decisions[entry.RowIndex] =
                    visibleSet && visibleSet.has(entry.NormalizedKey)
                        ? { Action: 'Keep' }
                        : maskRow(rows[entry.RowIndex]);
            }
        }
    }

    return decisions.map((d, idx) => d ?? maskRow(rows[idx]));
}

async function verifyReadableProjectLinkTargets(
    pendingByEntity: UUIDMap<PendingProjectLinkEntityBatch>,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<UUIDMap<Set<string>> | null> {
    const batchParams: RunViewParams[] = [];
    const chunkMeta: Array<{ Entity: EntityInfo; EntityId: string }> = [];
    for (const [, batch] of pendingByEntity) {
        const pkFields = batch.Entity.PrimaryKeys.map((pk) => pk.Name);
        const allKeys = Array.from(batch.UniqueKeys.values());
        for (let offset = 0; offset < allKeys.length; offset += PROJECT_LINK_TARGET_VERIFY_CHUNK_SIZE) {
            const keyChunk = allKeys.slice(offset, offset + PROJECT_LINK_TARGET_VERIFY_CHUNK_SIZE);
            const filter = buildLinkTargetBatchFilter(batch.Entity, keyChunk, provider);
            if (!filter) {
                continue;
            }
            batchParams.push({
                EntityName: batch.Entity.Name,
                ExtraFilter: filter,
                Fields: pkFields,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
            });
            chunkMeta.push({ Entity: batch.Entity, EntityId: batch.Entity.ID });
        }
    }
    if (batchParams.length === 0) {
        return null;
    }

    const visibleByEntity = new UUIDMap<Set<string>>();
    try {
        const results = await RunView.FromMetadataProvider(provider).RunViews<Record<string, unknown>>(
            batchParams,
            contextUser
        );
        if (!Array.isArray(results) || results.length !== batchParams.length) {
            LogError('MJProjectRecordLinkEntityServer: target verification RunViews length mismatch; failing closed.');
            return null;
        }
        for (let i = 0; i < results.length; i++) {
            const res = results[i];
            const meta = chunkMeta[i];
            if (!res?.Success || !Array.isArray(res.Results)) {
                LogError(
                    `MJProjectRecordLinkEntityServer: target verification failed for '${meta.Entity.Name}'; masking links: ${
                        res?.ErrorMessage ?? 'unknown error'
                    }`
                );
                continue;
            }
            let visibleSet = visibleByEntity.Get(meta.EntityId);
            if (!visibleSet) {
                visibleSet = new Set<string>();
                visibleByEntity.Set(meta.EntityId, visibleSet);
            }
            for (const row of res.Results) {
                const normalized = normalizeLinkResultRowKey(meta.Entity, row);
                if (normalized) {
                    visibleSet.add(normalized);
                }
            }
        }
        return visibleByEntity;
    } catch (error) {
        LogError(
            `MJProjectRecordLinkEntityServer: target verification threw; masking links: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return null;
    }
}

export const ProjectRecordLinkPreRunViewHook: PreRunViewHook = async (
    params,
    contextUser,
    hookProvider
): Promise<RunViewParams> => {
    if (!params || getInternalViewLookupParamsSet().has(params) || isProjectLinkReadExemptUser(contextUser)) {
        return params;
    }
    const provider = resolveProjectLinkHookProvider(hookProvider, contextUser);
    const entityName = await resolveProjectLinkRunViewEntityNameAsync(params, provider, contextUser);
    if (!projectLinkEntityNamesMatch(entityName, PROJECT_RECORD_LINKS_ENTITY_NAME, provider)) {
        return params;
    }
    if (!contextUser) {
        return AttachServerSecurityPredicate(params, '1 = 0');
    }
    // P1-8: Block blind filter/sort/search/count oracles probing masked DisplayLabel / Notes columns.
    if (DoesProjectRecordLinkQueryProbeMaskedColumns(params)) {
        return AttachServerSecurityPredicate(params, '1 = 0');
    }
    if (!Array.isArray(params.Fields) || params.Fields.length === 0) {
        return params;
    }
    const existingLower = new Set(params.Fields.map((f) => f.trim().toLowerCase()));
    const added: string[] = [];
    for (const reqField of ['ID', 'EntityID', 'RecordID']) {
        if (!existingLower.has(reqField.toLowerCase())) {
            added.push(reqField);
        }
    }
    if (added.length === 0) {
        return params;
    }
    const origCopy = [...params.Fields];
    const updated: RunViewParams = { ...params, Fields: [...params.Fields, ...added] };
    getOriginalFieldsWeakMap().set(updated, origCopy);
    return updated;
};

export const ProjectRecordLinkPostRunViewHook: PostRunViewHook = async (
    params,
    result,
    contextUser,
    hookProvider
): Promise<RunViewResult> => {
    const originalFields = params ? getOriginalFieldsWeakMap().get(params) : undefined;
    if (originalFields && params) {
        getOriginalFieldsWeakMap().delete(params);
    }
    if (!params || !result?.Success || getInternalViewLookupParamsSet().has(params)) {
        return result;
    }
    if (isProjectLinkReadExemptUser(contextUser)) {
        return result;
    }
    const provider = resolveProjectLinkHookProvider(hookProvider, contextUser);
    const entityName = await resolveProjectLinkRunViewEntityNameAsync(params, provider, contextUser);
    if (!projectLinkEntityNamesMatch(entityName, PROJECT_RECORD_LINKS_ENTITY_NAME, provider)) {
        return result;
    }
    if (!contextUser || DoesProjectRecordLinkQueryProbeMaskedColumns(params)) {
        return { ...result, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    if (!Array.isArray(result.Results) || result.Results.length === 0) {
        return result;
    }
    const decisions =
        provider && contextUser
            ? await EvaluateProjectRecordLinkRows(result.Results, params, contextUser, provider)
            : result.Results.map((row): ProjectRecordLinkRowDecision => ({
                  Action: 'Transform',
                  Row: blankMaskedFieldsOnRow(row),
              }));

    const allowedOriginalLower = originalFields
        ? new Set(originalFields.map((f) => f.trim().toLowerCase()))
        : null;

    const transformedResults = result.Results.map((row, idx) => {
        const decision = decisions[idx];
        const nextRow = decision?.Action === 'Transform' ? decision.Row : row;
        if (!allowedOriginalLower || !nextRow || typeof nextRow !== 'object' || nextRow instanceof BaseEntity) {
            return nextRow;
        }
        const stripped: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(nextRow as Record<string, unknown>)) {
            if (allowedOriginalLower.has(k.trim().toLowerCase())) {
                stripped[k] = v;
            }
        }
        return stripped;
    });

    return { ...result, Results: transformedResults };
};

/** Direct-load (`InnerLoad`) masking check for `MJProjectRecordLinkEntityServer`. */
export async function EnforceProjectRecordLinkDirectLoadMasking(
    entity: BaseEntity,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined
): Promise<boolean> {
    if (isProjectLinkReadExemptUser(contextUser)) {
        return true;
    }
    const resolvedProvider = resolveProjectLinkHookProvider(provider, contextUser);
    if (!resolvedProvider || !contextUser) {
        blankMaskedFieldsOnRow(entity);
        return true;
    }
    await EvaluateProjectRecordLinkRows(
        [entity],
        { EntityName: PROJECT_RECORD_LINKS_ENTITY_NAME },
        contextUser,
        resolvedProvider
    );
    return true;
}

/**
 * Single-record GraphQL checker for `MJProjectRecordLink(ID)` (`F-41`): masks `DisplayLabel` and
 * `Notes` in place whenever the caller cannot read the linked `(EntityID, RecordID)` target record.
 */
export async function CheckSingleProjectRecordLinkReadAccess(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    _entityName: string,
    record: Record<string, unknown>
): Promise<boolean> {
    if (isProjectLinkReadExemptUser(contextUser)) {
        return true;
    }
    const resolvedProvider = resolveProjectLinkHookProvider(provider, contextUser);
    if (!resolvedProvider) {
        for (const fieldName of PROJECT_RECORD_LINK_MASKED_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(record, fieldName)) {
                record[fieldName] = null;
            }
        }
        return true;
    }
    const decisions = await EvaluateProjectRecordLinkRows(
        [record],
        { EntityName: PROJECT_RECORD_LINKS_ENTITY_NAME },
        contextUser,
        resolvedProvider
    );
    if (decisions[0]?.Action === 'Transform') {
        for (const fieldName of PROJECT_RECORD_LINK_MASKED_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(record, fieldName)) {
                record[fieldName] = null;
            }
        }
    }
    return true;
}

/** Registers `PreRunView`, `PostRunView`, `PostRunViewProtectedEntity`, and single-record checker for `MJ: Project Record Links`. Idempotent. */
export function EnsureProjectRecordLinkReadHookRegistered(): void {
    const store = GetGlobalObjectStore();
    if (store?.[PROJECT_LINK_HOOK_REGISTERED_KEY]) {
        return;
    }
    if (store) {
        store[PROJECT_LINK_HOOK_REGISTERED_KEY] = true;
    }
    RegisterPostRunViewProtectedEntity(PROJECT_RECORD_LINKS_ENTITY_NAME);
    RegisterDataHook('PreRunView', ProjectRecordLinkPreRunViewHook);
    RegisterDataHook('PostRunView', ProjectRecordLinkPostRunViewHook);
    RegisterEntitySingleRecordReadChecker(
        PROJECT_RECORD_LINKS_ENTITY_NAME,
        CheckSingleProjectRecordLinkReadAccess
    );
}

EnsureProjectRecordLinkReadHookRegistered();

function isMetadataProvider(candidate: unknown): candidate is IMetadataProvider {
    return Boolean(
        candidate &&
            typeof candidate === 'object' &&
            'Entities' in candidate &&
            'GetEntityObject' in candidate,
    );
}

/**
 * Server-side security guard for `MJ: Project Record Links`.
 *
 * Security invariants (zero privilege escalation):
 * 1. Always fails closed if `contextUser` or `provider` is unavailable (never skips authorization).
 * 2. Creating, updating, or deleting a Project Record Link requires `Edit` or `Owner`
 *    access on the parent `MJ: Projects` record (or Owner/System privilege).
 * 3. Creating or updating a link requires `CanRead` permission AND row-level read visibility
 *    on the target `(EntityID, RecordID)` with exact primary-key validation so a caller can
 *    never probe or attach records they are not authorized to read.
 * 4. For non-system callers, `AddedByUserID` is forced to `contextUser.ID` on create and
 *    cannot be tampered with on update.
 */
@RegisterClass(BaseEntity, 'MJ: Project Record Links')
export class MJProjectRecordLinkEntityServer extends MJProjectRecordLinkEntity {
    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Project Record Links' has the single key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = this.resolveMetadataProvider();
        return EnforceProjectRecordLinkDirectLoadMasking(this, this.ContextCurrentUser, provider);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider = this.resolveMetadataProvider();
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType =
                !IsAnonymousPrincipal(contextUser) &&
                !userCarriesSessionRowRestrictions(contextUser) &&
                contextUser?.Type?.trim().toLowerCase() === 'owner';

            if (!isSystem) {
                if (!contextUser || !provider) {
                    this.recordDenied(
                        this.IsSaved ? 'update' : 'create',
                        'Authenticated user context and metadata provider are required to save a Project Record Link.',
                    );
                    return false;
                }

                if (!this.IsSaved) {
                    this.AddedByUserID = contextUser.ID;
                } else {
                    const addedByField = this.GetFieldByName('AddedByUserID');
                    if (addedByField?.Dirty && !UUIDsEqual(String(addedByField.OldValue ?? ''), String(this.AddedByUserID ?? ''))) {
                        this.recordDenied('update', 'AddedByUserID cannot be modified after a link is created.');
                        return false;
                    }
                }

                if (!isOwnerType) {
                    const projectIds = this.collectProjectIdsToVerify();
                    if (projectIds.length === 0) {
                        this.recordDenied(
                            this.IsSaved ? 'update' : 'create',
                            'A valid ProjectID is required to link a record.',
                        );
                        return false;
                    }
                    for (const projectId of projectIds) {
                        const canEdit = await this.verifyProjectEditAccess(provider, projectId, contextUser);
                        if (!canEdit) {
                            this.recordDenied(
                                this.IsSaved ? 'update' : 'create',
                                'Linking or modifying records in a Project requires Edit or Owner permission on that Project.',
                            );
                            return false;
                        }
                    }

                    const canReadTarget = await this.verifyTargetRecordReadable(provider, contextUser);
                    if (!canReadTarget) {
                        this.recordDenied(
                            this.IsSaved ? 'update' : 'create',
                            'Cannot link a record you do not have permission to read.',
                        );
                        return false;
                    }
                }
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider = this.resolveMetadataProvider();
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType =
                !IsAnonymousPrincipal(contextUser) &&
                !userCarriesSessionRowRestrictions(contextUser) &&
                contextUser?.Type?.trim().toLowerCase() === 'owner';

            if (!isSystem) {
                if (!contextUser || !provider) {
                    this.recordDenied(
                        'delete',
                        'Authenticated user context and metadata provider are required to delete a Project Record Link.',
                    );
                    return false;
                }
                if (!isOwnerType) {
                    const projectIds = this.collectProjectIdsToVerify();
                    if (projectIds.length === 0) {
                        this.recordDenied('delete', 'Cannot delete a Project Record Link without a valid ProjectID.');
                        return false;
                    }
                    for (const projectId of projectIds) {
                        const canEdit = await this.verifyProjectEditAccess(provider, projectId, contextUser);
                        if (!canEdit) {
                            this.recordDenied(
                                'delete',
                                'Removing a linked record requires Edit or Owner permission on the Project.',
                            );
                            return false;
                        }
                    }
                }
            }
        }

        return super.Delete(options);
    }

    private resolveMetadataProvider(): IMetadataProvider | null {
        const candidate: unknown = this.ProviderToUse;
        return isMetadataProvider(candidate) ? candidate : null;
    }

    private collectProjectIdsToVerify(): string[] {
        const ids: string[] = [];
        const add = (val: unknown) => {
            if (typeof val === 'string' && val.trim().length > 0 && !ids.some((existing) => UUIDsEqual(existing, val))) {
                ids.push(val.trim());
            }
        };
        if (this.IsSaved && typeof this.GetFieldByName === 'function') {
            add(this.GetFieldByName('ProjectID')?.OldValue);
        }
        add(this.ProjectID);
        return ids;
    }

    private async verifyProjectEditAccess(
        provider: IMetadataProvider,
        projectId: string,
        contextUser: UserInfo,
    ): Promise<boolean> {
        const project = await provider.GetEntityObject<MJProjectEntity>('MJ: Projects', contextUser);
        const loaded = await project.Load(projectId);
        if (!loaded) {
            return false;
        }
        const level = await ProjectHubEngine.Instance.GetEffectiveProjectPermission(project, contextUser, provider);
        return level === 'Owner' || level === 'Edit';
    }

    private async verifyTargetRecordReadable(
        provider: IMetadataProvider,
        contextUser: UserInfo,
    ): Promise<boolean> {
        if (!this.EntityID || !this.RecordID?.trim()) {
            return false;
        }
        const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, this.EntityID));
        if (!entityInfo || !entityInfo.GetUserPermisions(contextUser).CanRead) {
            return false;
        }
        if (entityInfo.PrimaryKeys.length === 0) {
            return false;
        }

        let whereClause: string;
        try {
            const key = CompositeKey.FromURLSegment(entityInfo, this.RecordID.trim());
            if (!key.HasValue || key.KeyValuePairs.length !== entityInfo.PrimaryKeys.length) {
                return false;
            }
            const expectedPkNames = new Set(entityInfo.PrimaryKeys.map((pk) => pk.Name.toLowerCase()));
            const seenPkNames = new Set<string>();
            for (const kv of key.KeyValuePairs) {
                const lower = (kv.FieldName ?? '').trim().toLowerCase();
                if (!expectedPkNames.has(lower) || seenPkNames.has(lower)) {
                    return false;
                }
                if (kv.Value === null || kv.Value === undefined || String(kv.Value).trim().length === 0) {
                    return false;
                }
                seenPkNames.add(lower);
            }
            if (seenPkNames.size !== expectedPkNames.size) {
                return false;
            }
            whereClause =
                entityInfo.PrimaryKeys.length === 1
                    ? `${entityInfo.FirstPrimaryKey.Name}='${EscapeSQLString(String(key.KeyValuePairs[0]?.Value ?? ''))}'` // first-pk-ok: guarded by PrimaryKeys.length === 1
                    : key.ToWhereClause();
        } catch {
            return false;
        }

        const rv = RunView.FromMetadataProvider(provider);
        const check = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                Fields: entityInfo.PrimaryKeys.map((pk) => pk.Name),
                ExtraFilter: whereClause,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        return check.Success && check.Results.length > 0;
    }

    private recordDenied(type: 'create' | 'update' | 'delete', message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = type;
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}
