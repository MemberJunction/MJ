import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity,
    FormatVisibilityNodeKey,
    GetDataHooks,
    IMetadataProvider,
    LogError,
    Metadata,
    PostRunViewHook,
    PreRunViewHook,
    RegisterDataHook,
    RegisterPostRunViewProtectedEntity,
    ResolveVisibility,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';
import {
    LoadCoreVisibilityRules,
    MJGraphConceptEntity,
    NeutralGraphNodeLabel,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EntityNamesMatch, ResolveTargetEntityNameAsync, StripSyntheticFieldsFromRow } from './ArtifactSecurityHookHelpers';

const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';

/**
 * Columns redacted to `null` (with `Name` replaced by {@link NeutralGraphNodeLabel}) whenever
 * `ResolveVisibility` returns `'Redacted'` for a `MJ: Graph Concepts` row (D7 / 5c / MJ #6724).
 */
export const CONCEPT_REDACTED_NULL_FIELDS = [
    'Synonyms',
    'Description',
    'Specification',
    'EffectiveFrom',
    'EffectiveTo',
] as const;

const GLOBAL_KEY_CONCEPT_EVAL_ALS = '__MJ_GRAPH_CONCEPT_VISIBILITY_EVAL_ALS__';
const GLOBAL_KEY_ORIGINAL_CONCEPT_FIELDS = '__MJ_ORIGINAL_GRAPH_CONCEPT_FIELDS_BY_PARAMS__';

function getConceptEvalALS(): AsyncLocalStorage<boolean> {
    const store = GetGlobalObjectStore();
    if (!(store[GLOBAL_KEY_CONCEPT_EVAL_ALS] instanceof AsyncLocalStorage)) {
        store[GLOBAL_KEY_CONCEPT_EVAL_ALS] = new AsyncLocalStorage<boolean>();
    }
    return store[GLOBAL_KEY_CONCEPT_EVAL_ALS] as AsyncLocalStorage<boolean>;
}

function getOriginalConceptFieldsMap(): WeakMap<RunViewParams, string[]> {
    const store = GetGlobalObjectStore();
    if (!(store[GLOBAL_KEY_ORIGINAL_CONCEPT_FIELDS] instanceof WeakMap)) {
        store[GLOBAL_KEY_ORIGINAL_CONCEPT_FIELDS] = new WeakMap<RunViewParams, string[]>();
    }
    return store[GLOBAL_KEY_ORIGINAL_CONCEPT_FIELDS] as WeakMap<RunViewParams, string[]>;
}

/** True while executing inside `GraphConceptReadSecurityHook`'s own `ResolveVisibility` call. */
export function IsInsideGraphConceptVisibilityEval(): boolean {
    return getConceptEvalALS().getStore() === true;
}

function runInsideConceptVisibilityEval<T>(work: () => Promise<T>): Promise<T> {
    return getConceptEvalALS().run(true, work);
}

function isServerSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance?.GetSystemUser?.()?.ID;
    return Boolean(
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user),
    );
}

function resolveProvider(
    hookProvider: IMetadataProvider | null | undefined,
    contextUser: UserInfo | null | undefined,
): IMetadataProvider | null {
    return (
        hookProvider ??
        contextUser?.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when provider is not attached to user
        null
    );
}

function readConceptRowId(row: unknown): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof BaseEntity) {
        const val = row.GetFieldByName('ID')?.Value;
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
    }
    const candidate = (row as Record<string, unknown>)['ID'];
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

/**
 * Redacts an in-memory `MJGraphConceptEntity` (`BaseEntity`) instance in place and resets field
 * dirty tracking so direct `Load()` / `InnerLoad()` / `ResultType: 'entity_object'` callers
 * receive a clean, neutralized entity with zero source text leakage (D7 / 5c).
 */
export function RedactConceptEntityInPlace(entity: BaseEntity, conceptId: string): void {
    const neutralName = NeutralGraphNodeLabel(GRAPH_CONCEPTS_ENTITY_NAME, conceptId);
    const setAndClean = (fieldName: string, value: string | null): void => {
        const field = entity.GetFieldByName(fieldName);
        if (field) {
            field.Value = value;
            field.ResetOldValue();
        }
    };
    setAndClean('Name', neutralName);
    for (const fieldName of CONCEPT_REDACTED_NULL_FIELDS) {
        setAndClean(fieldName, null);
    }
}

/**
 * Returns a redacted clone of a plain `RunView` row (never mutates frozen cache rows), or redacts
 * a `BaseEntity` row in place. Only overwrites fields present on a plain projection so narrow
 * `Fields` queries preserve their exact key shape.
 */
export function RedactConceptRow(row: unknown, conceptId: string): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    if (row instanceof BaseEntity) {
        RedactConceptEntityInPlace(row, conceptId);
        return row;
    }
    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    const neutralName = NeutralGraphNodeLabel(GRAPH_CONCEPTS_ENTITY_NAME, conceptId);
    for (const key of Object.keys(copy)) {
        const lower = key.trim().toLowerCase();
        if (lower === 'name') {
            copy[key] = neutralName;
        } else if (CONCEPT_REDACTED_NULL_FIELDS.some((f) => f.toLowerCase() === lower)) {
            copy[key] = null;
        }
    }
    return copy;
}

function stripSyntheticFields(row: unknown, originalFields: string[] | undefined): unknown {
    if (!originalFields || !row || typeof row !== 'object') {
        return row;
    }
    return StripSyntheticFieldsFromRow(row, originalFields);
}

/**
 * Server-side `PreRunView` hook for `MJ: Graph Concepts` (D7 / 5c / MJ #6724).
 * Ensures `ID` is projected on narrow `Fields` queries for non-system callers so `PostRunView`
 * can invoke core `ResolveVisibility` and strip synthetic `ID` afterward.
 */
export const GraphConceptPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewParams> => {
    if (!params || !contextUser || IsInsideGraphConceptVisibilityEval() || isServerSystemUser(contextUser)) {
        return params;
    }
    const provider = resolveProvider(hookProvider, contextUser);
    if (!provider || provider.ProviderType !== 'Database') {
        return params;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, GRAPH_CONCEPTS_ENTITY_NAME, provider)) {
        return params;
    }
    if (!Array.isArray(params.Fields) || params.Fields.length === 0 || params.ResultType === 'count_only') {
        return params;
    }
    const hasId = params.Fields.some((f) => typeof f === 'string' && f.trim().toLowerCase() === 'id');
    if (hasId) {
        return params;
    }
    getOriginalConceptFieldsMap().set(params, [...params.Fields]);
    params.Fields = [...params.Fields, 'ID'];
    return params;
};

/**
 * Server-side `PostRunView` hook for `MJ: Graph Concepts` (D7 / 5c / MJ #6724).
 * Enforces core {@link ResolveVisibility} (including provenance origin walk, MJ 6970 delegated
 * document permissions, and D31 `PublishNonHumanApprovals`) on EVERY plain `RunView` query:
 * - `'Hidden'` rows are removed and counts adjusted (including `count_only`).
 * - `'Redacted'` rows have `Name` neutralized and `Synonyms`, `Description`, `Specification`,
 *   `EffectiveFrom`, and `EffectiveTo` set to `null` (without mutating frozen cache rows).
 * - `'Allowed'` rows are returned intact.
 */
export const GraphConceptPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewResult> => {
    const originalFieldsMap = getOriginalConceptFieldsMap();
    const originalFields = originalFieldsMap.get(params);
    originalFieldsMap.delete(params);

    if (!results?.Success || IsInsideGraphConceptVisibilityEval()) {
        return results;
    }

    const provider = resolveProvider(hookProvider, contextUser);
    if (!provider || provider.ProviderType !== 'Database') {
        return results;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, GRAPH_CONCEPTS_ENTITY_NAME, provider)) {
        return results;
    }
    if (!contextUser) {
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    if (isServerSystemUser(contextUser)) {
        return originalFields && Array.isArray(results.Results)
            ? { ...results, Results: (results.Results as unknown[]).map((r) => stripSyntheticFields(r, originalFields)) }
            : results;
    }

    LoadCoreVisibilityRules();

    try {
        if (params.ResultType === 'count_only') {
            return await adjustConceptCountOnly(params, results, contextUser, provider);
        }

        const rows = Array.isArray(results.Results) ? (results.Results as unknown[]) : [];
        if (rows.length === 0) {
            return results;
        }

        const conceptEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY_NAME);
        if (!conceptEntity) {
            return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
        }

        const rowEntries = rows.map((row) => ({ Row: row, Id: readConceptRowId(row) }));
        const refs: VisibilityNodeRef[] = [];
        for (const entry of rowEntries) {
            if (entry.Id) {
                refs.push({ EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: entry.Id });
            }
        }

        const decisions =
            refs.length > 0
                ? await runInsideConceptVisibilityEval(() =>
                      ResolveVisibility(refs, contextUser, {
                          Provider: provider,
                          Caller: 'GraphConceptReadSecurityHook',
                          // Base entity CanRead + DB RLS already ran on this RunView result; skipping
                          // Step 1 avoids a redundant query and prevents single-flight RunViews self-deadlock.
                          SkipBaseRowCheck: true,
                      }),
                  )
                : new Map();

        const nextRows: unknown[] = [];
        let changed = Boolean(originalFields);

        for (const entry of rowEntries) {
            if (!entry.Id) {
                // Fail closed when ID cannot be established on a non-system query
                changed = true;
                continue;
            }
            const key = FormatVisibilityNodeKey(
                { EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: entry.Id },
                provider,
            );
            const decision = decisions.get(key);
            if (!decision || decision.Outcome === 'Hidden') {
                changed = true;
                continue;
            }
            if (decision.Outcome === 'Redacted') {
                changed = true;
                const redacted = RedactConceptRow(entry.Row, entry.Id);
                nextRows.push(stripSyntheticFields(redacted, originalFields));
            } else {
                nextRows.push(stripSyntheticFields(entry.Row, originalFields));
            }
        }

        if (!changed) {
            return results;
        }

        const removedCount = rows.length - nextRows.length;
        return {
            ...results,
            Results: nextRows,
            RowCount: nextRows.length,
            TotalRowCount: Math.max(
                nextRows.length,
                (results.TotalRowCount ?? results.RowCount ?? rows.length) - removedCount,
            ),
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphConceptPostRunViewHook failed; failing closed: ${msg}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
};

async function adjustConceptCountOnly(
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RunViewResult> {
    const rawCount = results.TotalRowCount ?? 0;
    if (rawCount <= 0) {
        return results;
    }
    const conceptEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY_NAME);
    if (!conceptEntity) {
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    const probeRes = await runInsideConceptVisibilityEval(() =>
        RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                ExtraFilter: params.ExtraFilter,
                UserSearchString: params.UserSearchString,
                Fields: ['ID'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        ),
    );
    if (!probeRes.Success) {
        LogError(`GraphConceptPostRunViewHook count_only probe failed; failing closed: ${probeRes.ErrorMessage}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    const ids = (probeRes.Results ?? []).map((r) => r.ID).filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    if (ids.length === 0) {
        return { ...results, TotalRowCount: 0 };
    }
    const refs: VisibilityNodeRef[] = ids.map((id) => ({
        EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
        EntityID: conceptEntity.ID,
        RecordID: id,
    }));
    const decisions = await runInsideConceptVisibilityEval(() =>
        ResolveVisibility(refs, contextUser, {
            Provider: provider,
            Caller: 'GraphConceptReadSecurityHook.count_only',
            SkipBaseRowCheck: true,
        }),
    );
    let visibleCount = 0;
    for (const id of ids) {
        const dec = decisions.get(
            FormatVisibilityNodeKey(
                { EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: id },
                provider,
            ),
        );
        if (dec && dec.Outcome !== 'Hidden') {
            visibleCount++;
        }
    }
    return {
        ...results,
        TotalRowCount: visibleCount,
    };
}

/**
 * Direct-load enforcement invoked by `MJGraphConceptEntityServer.InnerLoad` (D7 / 5c).
 * Returns `false` (and resets entity via `NewRecord()`) when `'Hidden'`, redacts sensitive
 * columns in place when `'Redacted'`, and leaves intact when `'Allowed'`.
 */
export async function EnforceGraphConceptDirectLoadVisibility(
    concept: MJGraphConceptEntity,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<boolean> {
    if (IsInsideGraphConceptVisibilityEval() || isServerSystemUser(contextUser)) {
        return true;
    }
    const resolvedProvider = resolveProvider(provider, contextUser);
    if (resolvedProvider && resolvedProvider.ProviderType !== 'Database') {
        return true;
    }
    if (!contextUser || !resolvedProvider || !concept.ID) {
        concept.NewRecord();
        return false;
    }
    const conceptEntity = resolvedProvider.EntityByName(GRAPH_CONCEPTS_ENTITY_NAME);
    if (!conceptEntity) {
        concept.NewRecord();
        return false;
    }

    LoadCoreVisibilityRules();
    try {
        const decisions = await runInsideConceptVisibilityEval(() =>
            ResolveVisibility(
                [{ EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: concept.ID }],
                contextUser,
                { Provider: resolvedProvider, Caller: 'MJGraphConceptEntityServer.InnerLoad' },
            ),
        );
        const decision = decisions.get(
            FormatVisibilityNodeKey(
                { EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: concept.ID },
                resolvedProvider,
            ),
        );
        if (!decision || decision.Outcome === 'Hidden') {
            concept.NewRecord();
            return false;
        }
        if (decision.Outcome === 'Redacted') {
            RedactConceptEntityInPlace(concept, concept.ID);
        }
        return true;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`MJGraphConceptEntityServer.InnerLoad visibility check failed; failing closed: ${msg}`);
        concept.NewRecord();
        return false;
    }
}

/**
 * Registers {@link GraphConceptPreRunViewHook} and {@link GraphConceptPostRunViewHook} and marks
 * `MJ: Graph Concepts` as a PostRunView-protected entity so differential cache / raw SQL bypasses
 * are blocked. Idempotent.
 */
export function EnsureGraphConceptReadHookRegistered(): void {
    LoadCoreVisibilityRules();
    const existingPre = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!existingPre.includes(GraphConceptPreRunViewHook)) {
        RegisterDataHook('PreRunView', GraphConceptPreRunViewHook);
    }
    const existingPost = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existingPost.includes(GraphConceptPostRunViewHook)) {
        RegisterDataHook('PostRunView', GraphConceptPostRunViewHook);
    }
    RegisterPostRunViewProtectedEntity(GRAPH_CONCEPTS_ENTITY_NAME);
}

// Auto-register when @memberjunction/core-entities-server is loaded
EnsureGraphConceptReadHookRegistered();
