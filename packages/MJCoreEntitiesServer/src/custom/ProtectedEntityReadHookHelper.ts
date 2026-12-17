/**
 * @fileoverview Shared server-side `PreRunView`/`PostRunView` and `InnerLoad` security helper
 * for `PostRunView`-protected entities (Findings 376, 377, 404, 417, 429, 431).
 *
 * Centralizes every invariant a protected-entity read hook must enforce so no hook can miss a case:
 * 1. Unified exempt-user detection (`WellKnownUserSource` + `UserCache` + Owner).
 * 2. Narrow-`Fields` synthetic projection in `PreRunView` + lossless stripping in `PostRunView`.
 * 3. Row-level filtering and non-mutating allow-list redaction / transformation in `PostRunView`.
 * 4. Exact visible `TotalRowCount` on `count_only`, partial pages (`MaxRows`/`StartRow`), and
 *    empty pages (`StartRow` past end) — never leaking raw or page-only counts (Finding 431).
 * 5. Direct `InnerLoad` enforcement using the exact same row evaluator.
 * 6. Fail-closed behavior on missing user, missing metadata, probe failure, or thrown exception.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    AttachServerSecurityPredicate,
    BaseEntity,
    CompositeFilter,
    type CompositeFilterDescriptor,
    DatabaseProviderBase,
    type FilterDescriptor,
    type FilterNode,
    GetDataHooks,
    GetServerSecurityPredicates,
    IMetadataProvider,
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
    RegisterPostRunViewProtectedEntity,
    RunView,
    type RunViewParameters,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    EntityNamesMatch,
    ResolveTargetEntityNameAsync,
    StripSyntheticFieldsFromRow,
} from './ArtifactSecurityHookHelpers';
import { IsGraphOwnerUser } from './graphPermissionGuard';

/** Per-row decision returned by a protected entity's batched evaluator. */
export type ProtectedRowDecision =
    | { readonly Action: 'Keep' }
    | { readonly Action: 'Drop' }
    | { readonly Action: 'Transform'; readonly Row: unknown };

/** Configuration for {@link CreateProtectedEntityReadHooks}. */
export interface ProtectedEntityReadHookConfig {
    /** Exact entity name (e.g. `'MJ: Search Scope Graphs'`). */
    readonly EntityName: string;
    /** Short label for error logs (e.g. `'SearchScopeGraphReadSecurityHook'`). */
    readonly LogTag: string;
    /**
     * When `true` (default), both system user AND Owner (`User.Type === 'Owner'`) bypass the hook.
     * Set `false` when only the system user is exempt (e.g. `MJ: Graph Concepts` provenance).
     */
    readonly ExemptOwners?: boolean;
    /**
     * Optional additional exemption predicate (e.g., administrative/service roles) evaluated
     * alongside `IsProtectedHookExemptUser` in `PreRunView`, `PostRunView`, and `EnforceDirectLoad`
     * so exempt roles skip field widening, row evaluation, and count probes entirely.
     */
    readonly IsExemptUser?: (user: UserInfo) => boolean;
    /** Fields required on rows for evaluation when caller specifies a narrow `Fields` list. */
    readonly RequiredFields: (params: RunViewParams) => readonly string[];
    /** Fields fetched by the internal caller-scoped probe when computing visible `TotalRowCount`. */
    readonly ProbeFields?: (params: RunViewParams) => readonly string[];
    /** Optional re-entrancy / trusted-internal-query predicate (e.g. `IsInsideGraphConceptVisibilityEval`). */
    readonly IsInternalCall?: (params?: RunViewParams) => boolean;
    /**
     * Batched row evaluator invoked for both `PostRunView` rows and `count_only`/paged probes.
     * Must return an array of the exact same length as `rows`, failing closed on any error.
     */
    readonly EvaluateRows: (
        rows: readonly unknown[],
        params: RunViewParams,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ) => Promise<ProtectedRowDecision[]>;
    /**
     * Optional in-place transform applied to a `BaseEntity` during direct `InnerLoad` when
     * `EvaluateRows` returns `Action: 'Transform'`. If omitted and `Transform` is returned on a
     * `BaseEntity`, the evaluator is assumed to have mutated the entity in place (or returned it).
     */
    readonly ApplyDirectLoadTransform?: (entity: BaseEntity, decision: Extract<ProtectedRowDecision, { Action: 'Transform' }>) => void;
    /**
     * Optional custom count probe override (used when an entity needs specialized `count_only`
     * semantics such as `MJ: Graph Concepts` view/filter handling or targeted `Retrieved`-only probes).
     */
    readonly ComputeVisibleCount?: (
        params: RunViewParams,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        rawTotalCount?: number,
    ) => Promise<number>;
    /**
     * Finding 458: when `true`, declares that `EvaluateRows` never returns `Action: 'Drop'` (only
     * `Keep` or field-blanking `Transform`), allowing `PostRunView` to skip the `IgnoreMaxRows`
     * visible-count probe on `count_only`, empty, and paged queries.
     */
    readonly NeverDropsRows?: boolean;
    /**
     * Finding 458: optional server-authored SQL security predicate pushed in `PreRunView` through
     * the unforgeable Finding 427 `AttachServerSecurityPredicate` Symbol channel so ineligible rows
     * are filtered in SQL before `PostRunView` executes.
     */
    readonly BuildSqlSecurityPredicate?: (
        params: RunViewParams,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ) => Promise<string | null>;
    /**
     * Finding 505: optional lifecycle callback invoked whenever `PreRunView` clones `params`
     * (e.g., via `AttachServerSecurityPredicate`), allowing per-request caches keyed by
     * `RunViewParams` to transfer to the cloned params object.
     */
    readonly OnParamsCloned?: (previousParams: RunViewParams, nextParams: RunViewParams) => void;
    /**
     * Finding 505: optional cleanup callback invoked at the end of `PostRunView` so per-request
     * caches keyed by `RunViewParams` never leak across reused params objects.
     */
    readonly OnRequestComplete?: (params: RunViewParams) => void;
    /**
     * Finding 527: optional per-entity ceiling on rows scanned by `defaultComputeVisibleCount`.
     * Defaults to {@link ResolveProtectedEntityProbeMaxRows} (`5000` or `MJ_PROTECTED_ENTITY_PROBE_MAX_ROWS`).
     */
    readonly ProbeMaxRows?: number;
}

/**
 * Default maximum number of rows scanned by `defaultComputeVisibleCount` on `count_only` or
 * paged queries (Finding 527). Overridable via `MJ_PROTECTED_ENTITY_PROBE_MAX_ROWS`.
 */
export const PROTECTED_ENTITY_PROBE_MAX_ROWS = 5000;
export const PROTECTED_ENTITY_PROBE_MAX_ROWS_ENV = 'MJ_PROTECTED_ENTITY_PROBE_MAX_ROWS';

export function ResolveProtectedEntityProbeMaxRows(): number {
    const raw = process.env[PROTECTED_ENTITY_PROBE_MAX_ROWS_ENV];
    if (typeof raw === 'string' && raw.trim().length > 0) {
        const parsed = Number.parseInt(raw.trim(), 10);
        if (Number.isFinite(parsed) && parsed > 0) {
            return parsed;
        }
        LogError(
            `ProtectedEntityReadHookHelper: invalid ${PROTECTED_ENTITY_PROBE_MAX_ROWS_ENV} value '${raw}'; falling back to default ${PROTECTED_ENTITY_PROBE_MAX_ROWS}.`,
        );
    }
    return PROTECTED_ENTITY_PROBE_MAX_ROWS;
}

/**
 * Findings 507 & 528: quotes a SQL column identifier using the provider's typed
 * `DatabaseProviderBase.QuoteIdentifier`. Never falls back to SQL Server brackets `[col]` and uses
 * no structural cast; throws to fail closed if the provider does not inherit `DatabaseProviderBase`.
 */
export function QuoteSqlColumnForProvider(provider: IMetadataProvider, columnName: string): string {
    if (provider instanceof DatabaseProviderBase) {
        return provider.QuoteIdentifier(columnName);
    }
    throw new Error(
        `ProtectedEntityReadHookHelper: provider lacks typed DatabaseProviderBase.QuoteIdentifier; cannot safely quote column '${columnName}'.`,
    );
}

/** Returned hooks and helpers created by {@link CreateProtectedEntityReadHooks}. */
export interface ProtectedEntityReadHookBundle {
    readonly PreRunViewHook: PreRunViewHook;
    readonly PostRunViewHook: PostRunViewHook;
    readonly EnsureRegistered: () => void;
    readonly EnforceDirectLoad: (
        entity: BaseEntity,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | null | undefined,
    ) => Promise<boolean>;
    readonly MarkInternalParams: (params: RunViewParams) => void;
    readonly ComputeVisibleCount: (
        params: RunViewParams,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ) => Promise<number>;
}

const GLOBAL_KEY_INTERNAL_PARAMS = '__MJ_PROTECTED_READ_HOOK_INTERNAL_PARAMS__';
const GLOBAL_KEY_ORIGINAL_FIELDS_PREFIX = '__MJ_PROTECTED_READ_HOOK_ORIG_FIELDS__';

function getSharedInternalParamsSet(): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_INTERNAL_PARAMS];
        if (existing instanceof WeakSet) {
            return existing;
        }
        const created = new WeakSet<object>();
        store[GLOBAL_KEY_INTERNAL_PARAMS] = created;
        return created;
    }
    return new WeakSet<object>();
}

function getOriginalFieldsMap(entityName: string): WeakMap<RunViewParams, string[]> {
    const key = `${GLOBAL_KEY_ORIGINAL_FIELDS_PREFIX}${entityName.trim().toLowerCase()}`;
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[key];
        if (existing instanceof WeakMap) {
            return existing;
        }
        const created = new WeakMap<RunViewParams, string[]>();
        store[key] = created;
        return created;
    }
    return new WeakMap<RunViewParams, string[]>();
}

/**
 * Unified server system-user check used across all protected-entity hooks and `GenericDatabaseProvider`
 * (Finding 437: single source of truth combining `WellKnownUserSource` and `UserCache`).
 */
export function IsProtectedHookSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(user)) {
        return true;
    }
    const sysUser = UserCache.Instance?.GetSystemUser?.();
    return Boolean(sysUser?.ID && user.ID && UUIDsEqual(user.ID, sysUser.ID));
}

/** Unified exempt-user check: system user or (when `exemptOwners !== false`) Owner. */
export function IsProtectedHookExemptUser(user: UserInfo | null | undefined, exemptOwners: boolean = true): boolean {
    if (!user) {
        return false;
    }
    if (IsProtectedHookSystemUser(user)) {
        return true;
    }
    return exemptOwners && IsGraphOwnerUser(user);
}

/** Resolves a database metadata provider from hook arg, context user, or global Metadata fallback. */
export function ResolveProtectedHookProvider(
    hookProvider: IMetadataProvider | null | undefined,
    contextUser: UserInfo | null | undefined,
): IMetadataProvider | null {
    return (
        hookProvider ??
        contextUser?.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when provider is not attached to hook or user
        null
    );
}

/** Type-safe string reader for plain RunView rows or `BaseEntity` instances (case-insensitive fallback). */
export function ReadProtectedRowStringField(row: unknown, fieldName: string): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof BaseEntity) {
        const val = row.GetFieldByName(fieldName)?.Value;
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

/**
 * Non-mutating helper that blanks a set of field names to `null` on a plain row clone or resets
 * them on a `BaseEntity` instance. Never mutates frozen cache rows.
 */
export function BlankFieldsOnProtectedRow(row: unknown, fieldNames: readonly string[]): unknown {
    if (!row || typeof row !== 'object' || fieldNames.length === 0) {
        return row;
    }
    const targetsLower = new Set(fieldNames.map((f) => f.trim().toLowerCase()));
    if (row instanceof BaseEntity) {
        for (const field of row.Fields) {
            if (targetsLower.has(field.Name.trim().toLowerCase()) && field.Value != null) {
                if (typeof field.ResetNeverSetFlag === 'function') {
                    field.ResetNeverSetFlag();
                }
                field.Value = null;
                field.ResetOldValue();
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

function stripSyntheticIfNeeded(row: unknown, originalFields: string[] | undefined): unknown {
    if (!originalFields || !row || typeof row !== 'object') {
        return row;
    }
    return StripSyntheticFieldsFromRow(row, originalFields);
}

/**
 * Builds a complete, fail-closed `PreRunView` + `PostRunView` + `InnerLoad` security bundle for a
 * `PostRunView`-protected entity (Finding 431).
 */
export function CreateProtectedEntityReadHooks(config: ProtectedEntityReadHookConfig): ProtectedEntityReadHookBundle {
    const exemptOwners = config.ExemptOwners !== false;
    const isUserExempt = (user: UserInfo): boolean =>
        IsProtectedHookExemptUser(user, exemptOwners) || Boolean(config.IsExemptUser?.(user));
    const internalParams = getSharedInternalParamsSet();

    const markInternalParams = (params: RunViewParams): void => {
        internalParams.add(params);
    };

    const defaultComputeVisibleCount = async (
        params: RunViewParams,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<number> => {
        const probeFields = config.ProbeFields ? config.ProbeFields(params) : config.RequiredFields(params);
        const maxProbeRows =
            typeof config.ProbeMaxRows === 'number' && Number.isFinite(config.ProbeMaxRows) && config.ProbeMaxRows > 0
                ? config.ProbeMaxRows
                : ResolveProtectedEntityProbeMaxRows();
        // Findings 444 & 527: run the count probe as contextUser (NOT systemUser) so SQL RLS and caller
        // role/API-key row filters remain enforced, bounded to `maxProbeRows + 1` so oversized probes
        // fail closed instead of scanning unbounded result sets.
        // Adding probeParams to internalParams prevents our own PreRunView/PostRunView hooks from re-entering.
        let probeParams: RunViewParams = {
            EntityName: config.EntityName,
            ExtraFilter: params.ExtraFilter,
            ...(params.Filter !== undefined ? { Filter: params.Filter } : {}),
            ...(params.Parameters !== undefined ? { Parameters: params.Parameters } : {}),
            ...(params.OverrideExcludeFilter !== undefined ? { OverrideExcludeFilter: params.OverrideExcludeFilter } : {}),
            UserSearchString: params.UserSearchString,
            ViewID: params.ViewID,
            ViewName: params.ViewName,
            ViewEntity: params.ViewEntity,
            Fields: [...probeFields],
            ResultType: 'simple',
            MaxRows: maxProbeRows + 1,
            BypassCache: true,
        };
        for (const pred of GetServerSecurityPredicates(params)) {
            probeParams = AttachServerSecurityPredicate(probeParams, pred);
        }
        internalParams.add(probeParams);
        const probeRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(probeParams, contextUser);
        if (!probeRes.Success) {
            throw new Error(`${config.LogTag}: visible-count probe failed: ${probeRes.ErrorMessage ?? 'unknown error'}`);
        }
        const probeRows = Array.isArray(probeRes.Results) ? probeRes.Results : [];
        const probeTotalRowCount = typeof probeRes.TotalRowCount === 'number' ? probeRes.TotalRowCount : probeRows.length;
        if (probeRows.length > maxProbeRows || probeTotalRowCount > probeRows.length) {
            throw new Error(
                `${config.LogTag}: visible-count probe exceeded maximum of ${maxProbeRows} rows or was truncated (${probeRows.length} returned of ${probeTotalRowCount} total); narrow query filters to compute TotalRowCount.`,
            );
        }
        if (probeRows.length === 0) {
            return 0;
        }
        const decisions = await config.EvaluateRows(probeRows, params, contextUser, provider);
        if (decisions.length !== probeRows.length) {
            throw new Error(
                `${config.LogTag}: evaluator length mismatch during visible-count probe (${decisions.length} vs ${probeRows.length}).`,
            );
        }
        let visible = 0;
        for (const d of decisions) {
            if (d.Action !== 'Drop') {
                visible++;
            }
        }
        return visible;
    };

    const computeVisibleCount = config.ComputeVisibleCount ?? defaultComputeVisibleCount;

    const preRunViewHook: PreRunViewHook = async (
        params: RunViewParams,
        contextUser: UserInfo | undefined,
        hookProvider?: IMetadataProvider,
    ): Promise<RunViewParams> => {
        if (
            !params ||
            !contextUser ||
            internalParams.has(params) ||
            config.IsInternalCall?.(params) ||
            isUserExempt(contextUser)
        ) {
            return params;
        }
        const provider = ResolveProtectedHookProvider(hookProvider, contextUser);
        if (!provider || provider.ProviderType !== 'Database') {
            return params;
        }
        const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
        if (!entityName || !EntityNamesMatch(entityName, config.EntityName, provider)) {
            return params;
        }
        let updatedParams = params;
        if (config.BuildSqlSecurityPredicate) {
            try {
                const sqlPredicate = await config.BuildSqlSecurityPredicate(updatedParams, contextUser, provider);
                if (sqlPredicate && sqlPredicate.trim().length > 0) {
                    const nextParams = AttachServerSecurityPredicate(updatedParams, sqlPredicate);
                    if (nextParams !== updatedParams) {
                        config.OnParamsCloned?.(updatedParams, nextParams);
                        updatedParams = nextParams;
                    }
                }
            } catch (err: unknown) {
                LogError(
                    `${config.LogTag}: BuildSqlSecurityPredicate failed; failing closed with 1 = 0: ${err instanceof Error ? err.message : String(err)}`,
                );
                const nextParams = AttachServerSecurityPredicate(updatedParams, '1 = 0');
                if (nextParams !== updatedParams) {
                    config.OnParamsCloned?.(updatedParams, nextParams);
                    updatedParams = nextParams;
                }
            }
        }
        if (!Array.isArray(updatedParams.Fields) || updatedParams.Fields.length === 0 || updatedParams.ResultType === 'count_only') {
            return updatedParams;
        }
        const existingLower = new Set(updatedParams.Fields.map((f) => (typeof f === 'string' ? f.trim().toLowerCase() : '')));
        const required = config.RequiredFields(updatedParams);
        const additions = required.filter((f) => !existingLower.has(f.trim().toLowerCase()));
        if (additions.length === 0) {
            return updatedParams;
        }
        getOriginalFieldsMap(config.EntityName).set(updatedParams, [...updatedParams.Fields]);
        updatedParams.Fields = [...updatedParams.Fields, ...additions];
        return updatedParams;
    };

    const postRunViewHook: PostRunViewHook = async (
        params: RunViewParams,
        results: RunViewResult,
        contextUser: UserInfo | undefined,
        hookProvider?: IMetadataProvider,
    ): Promise<RunViewResult> => {
        const origMap = getOriginalFieldsMap(config.EntityName);
        const originalFields = origMap.get(params);
        origMap.delete(params);

        if (!results?.Success || !params || internalParams.has(params) || config.IsInternalCall?.(params)) {
            return results;
        }
        const provider = ResolveProtectedHookProvider(hookProvider, contextUser);
        if (!provider || provider.ProviderType !== 'Database') {
            return results;
        }
        const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
        if (!entityName || !EntityNamesMatch(entityName, config.EntityName, provider)) {
            return results;
        }
        if (!contextUser) {
            return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
        }
        if (isUserExempt(contextUser)) {
            if (originalFields && Array.isArray(results.Results)) {
                return {
                    ...results,
                    Results: (results.Results as unknown[]).map((r) => stripSyntheticIfNeeded(r, originalFields)),
                };
            }
            return results;
        }

        try {
            if (params.ResultType === 'count_only') {
                const rawCount = results.TotalRowCount ?? 0;
                if (rawCount <= 0) {
                    return { ...results, TotalRowCount: 0 };
                }
                if (config.NeverDropsRows) {
                    return results;
                }
                const visibleCount = await computeVisibleCount(params, contextUser, provider, rawCount);
                return { ...results, TotalRowCount: visibleCount };
            }

            const rows = Array.isArray(results.Results) ? (results.Results as unknown[]) : [];
            const rawTotal = results.TotalRowCount ?? results.RowCount ?? rows.length;
            const isPagedOrEmptyWithTotal =
                !config.NeverDropsRows &&
                !params.SkipTotalRowCount &&
                (rawTotal > rows.length ||
                    (typeof params.StartRow === 'number' && params.StartRow > 0) ||
                    (typeof params.MaxRows === 'number' && params.MaxRows > 0 && rows.length >= params.MaxRows));

            if (rows.length === 0) {
                if (!isPagedOrEmptyWithTotal || rawTotal <= 0) {
                    return results;
                }
                // Finding 376b & 431: an empty page (e.g. StartRow past end) must NEVER leak raw TotalRowCount.
                const exactTotal = await computeVisibleCount(params, contextUser, provider, rawTotal);
                return exactTotal === results.TotalRowCount ? results : { ...results, TotalRowCount: exactTotal };
            }

            const decisions = await config.EvaluateRows(rows, params, contextUser, provider);
            if (decisions.length !== rows.length) {
                LogError(`${config.LogTag}: evaluator length mismatch (${decisions.length} vs ${rows.length}); failing closed.`);
                return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
            }

            const kept: unknown[] = [];
            let anyChanged = Boolean(originalFields);
            for (let i = 0; i < rows.length; i++) {
                const decision = decisions[i];
                if (decision.Action === 'Drop') {
                    anyChanged = true;
                    continue;
                }
                const nextRow = decision.Action === 'Transform' ? decision.Row : rows[i];
                if (decision.Action === 'Transform') {
                    anyChanged = true;
                }
                kept.push(stripSyntheticIfNeeded(nextRow, originalFields));
            }

            // Finding 431: for any paged read, compute TotalRowCount from the full visible set
            // (never subtract only this page's denied rows from the raw DB TotalRowCount).
            // Finding 458: when NeverDropsRows is declared, preserve SQL TotalRowCount without probing.
            const visibleTotal = config.NeverDropsRows
                ? rawTotal
                : isPagedOrEmptyWithTotal
                  ? await computeVisibleCount(params, contextUser, provider, rawTotal)
                  : kept.length;

            if (!anyChanged && visibleTotal === (results.TotalRowCount ?? results.RowCount ?? rows.length)) {
                return results;
            }
            return {
                ...results,
                Results: kept,
                RowCount: kept.length,
                TotalRowCount: Math.max(kept.length, visibleTotal),
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`${config.LogTag} failed; failing closed: ${msg}`);
            return { ...results, Success: false, ErrorMessage: msg, Results: [], RowCount: 0, TotalRowCount: 0 };
        } finally {
            config.OnRequestComplete?.(params);
        }
    };

    const enforceDirectLoad = async (
        entity: BaseEntity,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | null | undefined,
    ): Promise<boolean> => {
        // Finding 445: resolve provider and fail closed (blank record + return false) when no
        // provider resolves. Return true only for a resolved non-Database provider (e.g. client Network).
        const resolvedProvider = ResolveProtectedHookProvider(provider, contextUser);
        if (!resolvedProvider) {
            LogError(`${config.LogTag} direct InnerLoad could not resolve a metadata provider; failing closed.`);
            entity.NewRecord();
            return false;
        }
        if (resolvedProvider.ProviderType !== 'Database') {
            return true;
        }
        if (!contextUser) {
            entity.NewRecord();
            return false;
        }
        if (isUserExempt(contextUser) || config.IsInternalCall?.()) {
            return true;
        }
        try {
            const decisions = await config.EvaluateRows([entity], { EntityName: config.EntityName }, contextUser, resolvedProvider);
            const decision = decisions[0];
            if (!decision || decision.Action === 'Drop') {
                entity.NewRecord();
                return false;
            }
            if (decision.Action === 'Transform' && config.ApplyDirectLoadTransform) {
                config.ApplyDirectLoadTransform(entity, decision);
            }
            return true;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`${config.LogTag} direct InnerLoad failed; failing closed: ${msg}`);
            entity.NewRecord();
            return false;
        }
    };

    const ensureRegistered = (): void => {
        const existingPre = GetDataHooks<PreRunViewHook>('PreRunView');
        if (!existingPre.includes(preRunViewHook)) {
            RegisterDataHook('PreRunView', preRunViewHook);
        }
        const existingPost = GetDataHooks<PostRunViewHook>('PostRunView');
        if (!existingPost.includes(postRunViewHook)) {
            RegisterDataHook('PostRunView', postRunViewHook);
        }
        RegisterPostRunViewProtectedEntity(config.EntityName);
    };

    return {
        PreRunViewHook: preRunViewHook,
        PostRunViewHook: postRunViewHook,
        EnsureRegistered: ensureRegistered,
        EnforceDirectLoad: enforceDirectLoad,
        MarkInternalParams: markInternalParams,
        ComputeVisibleCount: computeVisibleCount,
    };
}

const SAFE_EXTRA_FILTER_SQL_KEYWORDS = new Set<string>([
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

const SAFE_ORDER_BY_CLAUSE_RE =
    /^(?:\[([A-Za-z_][A-Za-z0-9_]*)\]|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))(?:\s+(?:ASC|DESC))?$/i;

export function IsAsciiSqlIdentStart(ch: string): boolean {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isAsciiIdentChar(ch: string): boolean {
    return IsAsciiSqlIdentStart(ch) || (ch >= '0' && ch <= '9');
}

export function IsAsciiSqlWhitespace(ch: string): boolean {
    return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

export function SkipSqlWhitespace(sql: string, pos: number): number {
    let i = pos;
    while (i < sql.length && IsAsciiSqlWhitespace(sql[i])) {
        i++;
    }
    return i;
}

export interface ParsedSqlIdentifier {
    readonly RawLower: string;
    readonly Quoted: boolean;
    readonly Start: number;
    readonly End: number;
}

/**
 * Reads a single SQL identifier (`[...]`, `"..."`, or bare `[A-Za-z_][A-Za-z0-9_]*`) starting at
 * `pos` in O(token length) linear time with zero regex backtracking. Returns `null` when `pos` does
 * not start a valid identifier or starts an unclosed `[...]` / `"..."` delimiter.
 */
export function ReadSqlIdentifierAt(sql: string, pos: number): ParsedSqlIdentifier | null {
    if (pos >= sql.length) {
        return null;
    }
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
                return rawLower.length > 0 ? { RawLower: rawLower, Quoted: true, Start: pos, End: j + 1 } : null;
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
                return rawLower.length > 0 ? { RawLower: rawLower, Quoted: true, Start: pos, End: j + 1 } : null;
            }
            j++;
        }
        return null;
    }
    if (IsAsciiSqlIdentStart(ch)) {
        let j = pos + 1;
        while (j < sql.length && isAsciiIdentChar(sql[j])) {
            j++;
        }
        return { RawLower: sql.slice(pos, j).toLowerCase(), Quoted: false, Start: pos, End: j };
    }
    return null;
}

function matchDollarQuoteTag(sql: string, pos: number): string | null {
    if (sql[pos] !== '$') {
        return null;
    }
    let j = pos + 1;
    if (j < sql.length && IsAsciiSqlIdentStart(sql[j])) {
        j++;
        while (j < sql.length && isAsciiIdentChar(sql[j])) {
            j++;
        }
    }
    return j < sql.length && sql[j] === '$' ? sql.slice(pos, j + 1) : null;
}

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StripSqlCommentsAndLiteralsOptions {
    /**
     * When `true` (default, matching PostgreSQL), nested block comments track nesting depth.
     * When `false` (matching SQL Server T-SQL), the first closing delimiter closes the comment.
     */
    readonly nestedBlockComments?: boolean;
}

/**
 * Strips SQL block comments, line comments (`-- ...`), PostgreSQL dollar-quoted strings
 * (`$$...$$`, `$tag$...$tag$`), PostgreSQL escaped strings (`E'...'`), and standard / national
 * `'...'` / `N'...'` string literals in a single left-to-right pass while preserving `"..."` and
 * `[...]` quoted identifiers verbatim.
 */
export function StripSqlCommentsAndLiterals(
    fragment: string,
    options?: StripSqlCommentsAndLiteralsOptions,
): string {
    const nestedBlockComments = options?.nestedBlockComments !== false;
    const out: string[] = [];
    let noClosingBracket = false;
    let noClosingFlatComment = false;
    const failedNestedCommentStarts = new Set<number>();
    const failedDoubleQuoteStarts = new Set<number>();
    const failedSingleQuoteStarts = new Set<number>();
    const missingDollarTags = new Set<string>();
    let i = 0;
    while (i < fragment.length) {
        const ch = fragment[i];
        // 1. Line comment: -- ... \r|\n
        if (ch === '-' && fragment[i + 1] === '-') {
            out.push(' ');
            i += 2;
            while (i < fragment.length && fragment[i] !== '\r' && fragment[i] !== '\n') {
                i++;
            }
            continue;
        }
        // 2. Block comment (PostgreSQL nested depth when enabled, or T-SQL non-nested first-close)
        if (
            ch === '/' &&
            fragment[i + 1] === '*' &&
            !(nestedBlockComments ? failedNestedCommentStarts.has(i) : noClosingFlatComment)
        ) {
            let depth = 1;
            let j = i + 2;
            const nestedStarts: number[] = [];
            while (j < fragment.length && depth > 0) {
                if (nestedBlockComments && fragment[j] === '/' && fragment[j + 1] === '*') {
                    nestedStarts.push(j);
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
            if (nestedBlockComments) {
                for (const pos of nestedStarts) {
                    failedNestedCommentStarts.add(pos);
                }
            } else {
                noClosingFlatComment = true;
            }
        }
        // 3. Double-quoted SQL identifier ("..." with "" escape) — preserve verbatim
        if (ch === '"' && !failedDoubleQuoteStarts.has(i)) {
            let j = i + 1;
            let closed = false;
            const parityStarts: number[] = [];
            while (j < fragment.length) {
                if (fragment[j] === '"') {
                    if (fragment[j + 1] === '"') {
                        parityStarts.push(j + 1);
                        j += 2;
                    } else {
                        j++;
                        closed = true;
                        break;
                    }
                } else {
                    j++;
                }
            }
            if (closed) {
                out.push(fragment.slice(i, j));
                i = j;
                continue;
            }
            for (const pos of parityStarts) {
                failedDoubleQuoteStarts.add(pos);
            }
        }
        // 4. Bracketed SQL identifier ([...] with ]] escape) — preserve verbatim
        if (ch === '[' && !noClosingBracket) {
            let j = i + 1;
            let closed = false;
            while (j < fragment.length) {
                if (fragment[j] === ']') {
                    if (fragment[j + 1] === ']') {
                        j += 2;
                    } else {
                        j++;
                        closed = true;
                        break;
                    }
                } else {
                    j++;
                }
            }
            if (closed) {
                out.push(fragment.slice(i, j));
                i = j;
                continue;
            }
            noClosingBracket = true;
        }
        // 5. PostgreSQL dollar-quoted string literal ($tag$...$tag$)
        if (ch === '$') {
            const tag = matchDollarQuoteTag(fragment, i);
            if (tag && !missingDollarTags.has(tag)) {
                const closeIdx = fragment.indexOf(tag, i + tag.length);
                if (closeIdx !== -1) {
                    out.push(' ');
                    i = closeIdx + tag.length;
                    continue;
                }
                missingDollarTags.add(tag);
            }
        }
        // 6. Single-quoted string literal (E'...', N'...', '...')
        const isPrefixedQuote =
            (ch === 'E' || ch === 'e' || ch === 'N' || ch === 'n') &&
            fragment[i + 1] === "'" &&
            (i === 0 || !isAsciiIdentChar(fragment[i - 1]));
        const quoteStart = isPrefixedQuote ? i + 1 : i;
        if ((ch === "'" || isPrefixedQuote) && !failedSingleQuoteStarts.has(quoteStart)) {
            const isPgEscaped = (ch === 'E' || ch === 'e') && isPrefixedQuote;
            let j = quoteStart + 1;
            let closed = false;
            const parityStarts: number[] = [];
            while (j < fragment.length) {
                if (isPgEscaped && fragment[j] === '\\' && j + 1 < fragment.length) {
                    j += 2;
                    continue;
                }
                if (fragment[j] === "'") {
                    if (fragment[j + 1] === "'") {
                        if (!isPgEscaped) {
                            parityStarts.push(j + 1);
                        }
                        j += 2;
                    } else {
                        j++;
                        closed = true;
                        break;
                    }
                } else {
                    j++;
                }
            }
            if (closed) {
                out.push(' ');
                i = j;
                continue;
            }
            if (!isPgEscaped) {
                for (const pos of parityStarts) {
                    failedSingleQuoteStarts.add(pos);
                }
            }
        }
        out.push(ch);
        i++;
    }
    return out.join('');
}

/**
 * Produces stripped SQL variants under both PostgreSQL nested block-comment rules and T-SQL
 * non-nested block-comment rules so security probes cannot be bypassed by dialect nesting
 * differences.
 */
export function StripSqlCommentsAndLiteralsVariants(fragment: string): string[] {
    const pgNested = StripSqlCommentsAndLiterals(fragment, { nestedBlockComments: true });
    if (!fragment.includes('/*')) {
        return [pgNested];
    }
    const tsqlFlat = StripSqlCommentsAndLiterals(fragment, { nestedBlockComments: false });
    return tsqlFlat === pgNested ? [pgNested] : [pgNested, tsqlFlat];
}

function sqlFragmentReferencesRestrictedColumn(
    sqlText: string,
    allowedFieldsLower: ReadonlySet<string>,
    parameters?: RunViewParameters,
): boolean {
    const normalizedParamKeys = new Set(
        Object.keys(parameters ?? {}).map((k) => k.trim().replace(/^@/, '').toLowerCase()),
    );
    for (const stripped of StripSqlCommentsAndLiteralsVariants(sqlText)) {
        let i = 0;
        while (i < stripped.length) {
            const ch = stripped[i];
            if (IsAsciiSqlWhitespace(ch)) {
                i++;
                continue;
            }
            if (ch === '@' && i + 1 < stripped.length && IsAsciiSqlIdentStart(stripped[i + 1])) {
                let j = i + 2;
                while (j < stripped.length && isAsciiIdentChar(stripped[j])) {
                    j++;
                }
                const paramName = stripped.slice(i + 1, j).toLowerCase();
                if (!normalizedParamKeys.has(paramName)) {
                    return true;
                }
                i = j;
                continue;
            }
            if (ch === '[' || ch === '"' || IsAsciiSqlIdentStart(ch)) {
                const ident = ReadSqlIdentifierAt(stripped, i);
                if (!ident) {
                    return true; // Unclosed bracket or quote fails closed in O(N) without regex backtracking
                }
                if (!SAFE_EXTRA_FILTER_SQL_KEYWORDS.has(ident.RawLower) && !allowedFieldsLower.has(ident.RawLower)) {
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

function orderByTextReferencesRestrictedColumn(orderByText: string, allowedFieldsLower: ReadonlySet<string>): boolean {
    const clauses = orderByText.split(',').map((s) => s.trim()).filter(Boolean);
    for (const clause of clauses) {
        const match = SAFE_ORDER_BY_CLAUSE_RE.exec(clause);
        const col = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim().toLowerCase();
        if (!col || !allowedFieldsLower.has(col)) {
            return true;
        }
    }
    return false;
}

function platformSqlOrStringReferencesRestricted(
    value: string | PlatformSQL | undefined,
    allowedFieldsLower: ReadonlySet<string>,
    parameters: RunViewParameters | undefined,
    orderByMode: boolean,
): boolean {
    if (value == null) {
        return false;
    }
    const variants: string[] = [];
    if (typeof value === 'string') {
        variants.push(value);
    } else if (IsPlatformSQL(value)) {
        variants.push(value.default, ...(value.sqlserver ? [value.sqlserver] : []), ...(value.postgresql ? [value.postgresql] : []));
    } else {
        return true;
    }
    for (const variant of variants) {
        const trimmed = variant.trim();
        if (trimmed.length === 0) {
            continue;
        }
        if (orderByMode) {
            if (orderByTextReferencesRestrictedColumn(trimmed, allowedFieldsLower)) {
                return true;
            }
        } else if (sqlFragmentReferencesRestrictedColumn(trimmed, allowedFieldsLower, parameters)) {
            return true;
        }
    }
    return false;
}

function compositeFilterReferencesRestrictedColumn(
    filter: FilterNode | CompositeFilter,
    allowedFieldsLower: ReadonlySet<string>,
): boolean {
    const node = filter instanceof CompositeFilter ? filter.ToDescriptor() : filter;
    if (IsSimpleFilter(node)) {
        const parsed = ParseFilterField(node.field);
        if (parsed.Source !== null) {
            return true;
        }
        return !allowedFieldsLower.has(parsed.Name.trim().toLowerCase());
    }
    if (IsRelatedFilter(node) || IsListFilter(node)) {
        // Related-entity hops and list memberships probe cross-entity state outside the
        // allowlisted root columns — fail closed so protected entities never leak via filters.
        return true;
    }
    if (IsCompositeFilter(node)) {
        return node.filters.some((child) => compositeFilterReferencesRestrictedColumn(child, allowedFieldsLower));
    }
    return true;
}

/**
 * Returns `true` when `params` searches, loads a stored view, aggregates, filters, or sorts on
 * any column outside `allowedFieldsLower`, so keeping redacted rows would create an existence
 * oracle. Fails closed on subqueries, expressions, unknown identifiers, and structured filters
 * referencing non-allowlisted fields.
 */
export function DoesRunViewQueryProbeRestrictedColumns(
    params: RunViewParams,
    allowedFieldsLower: ReadonlySet<string>,
): boolean {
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
    if (platformSqlOrStringReferencesRestricted(params.OverrideExcludeFilter, allowedFieldsLower, params.Parameters, false)) {
        return true;
    }
    if (params.Filter != null && compositeFilterReferencesRestrictedColumn(params.Filter, allowedFieldsLower)) {
        return true;
    }
    if (platformSqlOrStringReferencesRestricted(params.ExtraFilter, allowedFieldsLower, params.Parameters, false)) {
        return true;
    }
    if (platformSqlOrStringReferencesRestricted(params.OrderBy, allowedFieldsLower, params.Parameters, true)) {
        return true;
    }
    return false;
}
