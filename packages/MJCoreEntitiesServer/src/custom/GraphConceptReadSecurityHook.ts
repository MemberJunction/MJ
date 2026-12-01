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
    type VisibilityDecision,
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
 * Explicit allow-list of non-sensitive structural columns preserved on a redacted
 * `MJ: Graph Concepts` row (Finding 377 — allow-list, NOT deny-list). Every other column
 * (including `Description`, `Specification`, `Synonyms`, `EffectiveFrom`, `EffectiveTo`,
 * `Parent`, and any future text column) is blanked to `null`, and `Name` is replaced with
 * {@link NeutralGraphNodeLabel}.
 */
export const CONCEPT_REDACTED_ALLOWED_FIELDS = [
    'ID',
    'GraphID',
    'Graph',
    'ConceptTypeID',
    'ConceptType',
    'ParentID',
    'Status',
    'Origin',
    'ApprovalMode',
    'ApprovedByUserID',
    'ApprovedAt',
    'AuthorityTierID',
    'AuthorityTier',
    'Confidence',
    'IsActive',
    '__mj_CreatedAt',
    '__mj_UpdatedAt',
] as const;

const CONCEPT_REDACTED_ALLOWED_LOWER = new Set<string>(
    CONCEPT_REDACTED_ALLOWED_FIELDS.map((f) => f.toLowerCase()),
);

/** Plain refusal message returned when a caller attempts to save or delete a redacted concept instance (Finding 379). */
export const REDACTED_CONCEPT_WRITE_DENIED_MESSAGE =
    'Cannot save or delete a redacted graph concept; full source access is required to modify it.';

const REDACTED_CONCEPT_ENTITY_SYMBOL = Symbol.for('__MJ_REDACTED_GRAPH_CONCEPT_ENTITY__');
const GLOBAL_KEY_CONCEPT_EVAL_ALS = '__MJ_GRAPH_CONCEPT_VISIBILITY_EVAL_ALS__';
const GLOBAL_KEY_ORIGINAL_CONCEPT_FIELDS = '__MJ_ORIGINAL_GRAPH_CONCEPT_FIELDS_BY_PARAMS__';

const UUID_LITERAL_PATTERN = "'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'";

/**
 * Anchored allow-list for `ExtraFilter` on `MJ: Graph Concepts` when non-exempt readers may keep
 * `'Redacted'` rows (Finding 391): strictly `[ID] = '<uuid>'`, `ID = '<uuid>'`, `[GraphID] = '<uuid>'`,
 * `GraphID = '<uuid>'`, or the corresponding `IN ('<uuid>', ...)` forms. Everything else defaults to
 * refusing (dropping Redacted rows from both results and counts).
 */
const SAFE_CONCEPT_FILTER_RE = new RegExp(
    `^(?:\\[?(?:ID|GraphID)\\]?\\s*=\\s*${UUID_LITERAL_PATTERN}|\\[?(?:ID|GraphID)\\]?\\s+IN\\s*\\(\\s*${UUID_LITERAL_PATTERN}(?:\\s*,\\s*${UUID_LITERAL_PATTERN})*\\s*\\))$`,
    'i',
);

/** Anchored allow-list for `OrderBy`: strictly one allow-listed column with optional `ASC`/`DESC`. */
const SAFE_CONCEPT_ORDER_BY_RE = /^\[?([A-Za-z_][A-Za-z0-9_]*)\]?(?:\s+(?:ASC|DESC))?$/i;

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

/** Marks or clears the server-side redacted-instance flag on an in-memory `MJGraphConceptEntity` (Finding 379). */
export function MarkConceptEntityRedacted(entity: BaseEntity, redacted: boolean): void {
    const tagged = entity as BaseEntity & { [REDACTED_CONCEPT_ENTITY_SYMBOL]?: boolean };
    if (redacted) {
        tagged[REDACTED_CONCEPT_ENTITY_SYMBOL] = true;
    } else {
        delete tagged[REDACTED_CONCEPT_ENTITY_SYMBOL];
    }
}

/** True when `entity` was loaded in redacted form and therefore must never be saved or deleted (Finding 379). */
export function IsRedactedConceptEntity(entity: BaseEntity): boolean {
    return (entity as BaseEntity & { [REDACTED_CONCEPT_ENTITY_SYMBOL]?: boolean })[REDACTED_CONCEPT_ENTITY_SYMBOL] === true;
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

function readRowStringField(row: unknown, fieldName: string): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof BaseEntity) {
        const val = row.GetFieldByName(fieldName)?.Value;
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
    }
    const record = row as Record<string, unknown>;
    const direct = record[fieldName];
    if (typeof direct === 'string' && direct.trim().length > 0) {
        return direct.trim();
    }
    const targetLower = fieldName.toLowerCase();
    for (const [k, v] of Object.entries(record)) {
        if (k.trim().toLowerCase() === targetLower && typeof v === 'string' && v.trim().length > 0) {
            return v.trim();
        }
    }
    return null;
}

/**
 * Default-refuse probe detector for `MJ: Graph Concepts` (Finding 391): returns `true` (so
 * `'Redacted'` rows are dropped from BOTH results and counts) whenever `UserSearchString`,
 * `ViewID`, `ViewName`, `ViewEntity`, `ExtraFilter`, or `OrderBy` is set — with the sole
 * allow-listed exception of an anchored UUID-only `ID`/`GraphID` `=`/`IN` filter AND/OR a single
 * allow-listed `OrderBy` column (`CONCEPT_REDACTED_ALLOWED_FIELDS` + optional `ASC`/`DESC`).
 */
export function DoesConceptQueryProbeRedactedColumns(params: RunViewParams): boolean {
    if (typeof params.UserSearchString === 'string' && params.UserSearchString.trim().length > 0) {
        return true;
    }
    if (
        (typeof params.ViewID === 'string' && params.ViewID.trim().length > 0) ||
        (typeof params.ViewName === 'string' && params.ViewName.trim().length > 0) ||
        params.ViewEntity != null
    ) {
        return true;
    }
    if (params.ExtraFilter != null) {
        if (typeof params.ExtraFilter !== 'string') {
            return true;
        }
        const trimmedFilter = params.ExtraFilter.trim();
        if (trimmedFilter.length > 0 && !SAFE_CONCEPT_FILTER_RE.test(trimmedFilter)) {
            return true;
        }
    }
    if (params.OrderBy != null) {
        if (typeof params.OrderBy !== 'string') {
            return true;
        }
        const trimmedOrder = params.OrderBy.trim();
        if (trimmedOrder.length > 0) {
            const match = SAFE_CONCEPT_ORDER_BY_RE.exec(trimmedOrder);
            if (!match || !CONCEPT_REDACTED_ALLOWED_LOWER.has(match[1].toLowerCase())) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Redacts an in-memory `MJGraphConceptEntity` (`BaseEntity`) instance in place from the explicit
 * allow-list {@link CONCEPT_REDACTED_ALLOWED_FIELDS}, resets field dirty tracking, and marks the
 * instance redacted so `Save()` and `Delete()` are refused (Findings 377 & 379).
 */
export function RedactConceptEntityInPlace(entity: BaseEntity, conceptId: string): void {
    const neutralName = NeutralGraphNodeLabel(GRAPH_CONCEPTS_ENTITY_NAME, conceptId);
    for (const field of entity.Fields) {
        const lower = field.Name.trim().toLowerCase();
        if (lower === 'name') {
            field.Value = neutralName;
            field.ResetOldValue();
        } else if (!CONCEPT_REDACTED_ALLOWED_LOWER.has(lower)) {
            field.Value = null;
            field.ResetOldValue();
        }
    }
    MarkConceptEntityRedacted(entity, true);
}

/**
 * Blanks the virtual `Parent` name column (and `ParentID` too when `blankParentId === true`, i.e.
 * when the parent concept resolved `'Hidden'`) on an otherwise `'Allowed'` row (Finding 377 +
 * Review 3 non-blocking). Never mutates frozen cache rows.
 */
function blankParentColumnsOnRow(row: unknown, blankParentId: boolean): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    if (row instanceof BaseEntity) {
        const parentField = row.GetFieldByName('Parent');
        if (parentField && parentField.Value != null) {
            parentField.Value = null;
            parentField.ResetOldValue();
        }
        if (blankParentId) {
            const parentIdField = row.GetFieldByName('ParentID');
            if (parentIdField && parentIdField.Value != null) {
                parentIdField.Value = null;
                parentIdField.ResetOldValue();
            }
        }
        return row;
    }
    const record = row as Record<string, unknown>;
    let needsChange = false;
    for (const [k, v] of Object.entries(record)) {
        const lower = k.trim().toLowerCase();
        if ((lower === 'parent' || (blankParentId && lower === 'parentid')) && v != null) {
            needsChange = true;
            break;
        }
    }
    if (!needsChange) {
        return row;
    }
    const copy: Record<string, unknown> = { ...record };
    for (const key of Object.keys(copy)) {
        const lower = key.trim().toLowerCase();
        if (lower === 'parent' || (blankParentId && lower === 'parentid')) {
            copy[key] = null;
        }
    }
    return copy;
}

/**
 * Builds a redacted clone of a plain `RunView` row from the explicit allow-list
 * {@link CONCEPT_REDACTED_ALLOWED_FIELDS} (never mutates frozen cache rows), or redacts a
 * `BaseEntity` row in place. Any column outside the allow-list (including `Description`,
 * `Specification`, `Synonyms`, `EffectiveFrom`, `EffectiveTo`, `Parent`, and any future text
 * column) is set to `null`, and `Name` is replaced with {@link NeutralGraphNodeLabel}.
 */
export function RedactConceptRow(row: unknown, conceptId: string): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    if (row instanceof BaseEntity) {
        RedactConceptEntityInPlace(row, conceptId);
        return row;
    }
    const source = row as Record<string, unknown>;
    const neutralName = NeutralGraphNodeLabel(GRAPH_CONCEPTS_ENTITY_NAME, conceptId);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
        const lower = key.trim().toLowerCase();
        if (lower === 'name') {
            out[key] = neutralName;
        } else if (CONCEPT_REDACTED_ALLOWED_LOWER.has(lower)) {
            out[key] = source[key];
        } else {
            out[key] = null;
        }
    }
    return out;
}

function stripSyntheticFields(row: unknown, originalFields: string[] | undefined): unknown {
    if (!originalFields || !row || typeof row !== 'object') {
        return row;
    }
    return StripSyntheticFieldsFromRow(row, originalFields);
}

/**
 * Server-side `PreRunView` hook for `MJ: Graph Concepts` (D7 / 5c / MJ #6724 / Finding 377).
 * Ensures `ID` (and `ParentID` whenever `Parent` is requested) are projected on narrow `Fields`
 * queries for non-system callers so `PostRunView` can enforce `ResolveVisibility` and blank
 * `Parent` names for hidden/redacted parents before stripping synthetic columns.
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
    const lowerFields = new Set(params.Fields.map((f) => (typeof f === 'string' ? f.trim().toLowerCase() : '')));
    const additions: string[] = [];
    if (!lowerFields.has('id')) {
        additions.push('ID');
    }
    if (lowerFields.has('parent') && !lowerFields.has('parentid')) {
        additions.push('ParentID');
    }
    if (additions.length === 0) {
        return params;
    }
    getOriginalConceptFieldsMap().set(params, [...params.Fields]);
    params.Fields = [...params.Fields, ...additions];
    return params;
};

/**
 * Server-side `PostRunView` hook for `MJ: Graph Concepts` (D7 / 5c / MJ #6724 / Findings 376 & 377).
 * Enforces core {@link ResolveVisibility} on EVERY plain `RunView` query:
 * - `'Hidden'` rows are removed.
 * - `'Redacted'` rows are dropped whenever `ExtraFilter`, `UserSearchString`, or `OrderBy` probes
 *   a redacted column (Finding 376a), and otherwise rebuilt from {@link CONCEPT_REDACTED_ALLOWED_FIELDS}
 *   (Finding 377).
 * - On surviving `'Allowed'` rows, `Parent` is blanked to `null` unless the parent concept also
 *   resolves `'Allowed'` in the same visibility batch (Finding 377).
 * - `TotalRowCount` is computed accurately from the full set of visible matching IDs on paged,
 *   empty-page (`StartRow` past end), and `count_only` queries so hidden/redacted counts never leak
 *   (Finding 376b).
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
        const dropRedacted = DoesConceptQueryProbeRedactedColumns(params);

        if (params.ResultType === 'count_only') {
            const visibleCount = await computeVisibleConceptCount(params, contextUser, provider, dropRedacted);
            return { ...results, TotalRowCount: visibleCount };
        }

        const rows = Array.isArray(results.Results) ? (results.Results as unknown[]) : [];
        const conceptEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY_NAME);
        if (!conceptEntity) {
            return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
        }

        const rawTotal = results.TotalRowCount ?? results.RowCount ?? rows.length;
        const isPagedOrEmptyWithTotal =
            !params.SkipTotalRowCount &&
            (rawTotal > rows.length ||
                (typeof params.StartRow === 'number' && params.StartRow > 0) ||
                (typeof params.MaxRows === 'number' && params.MaxRows > 0 && rows.length >= params.MaxRows));

        if (rows.length === 0) {
            if (!isPagedOrEmptyWithTotal || rawTotal <= 0) {
                return results;
            }
            // Finding 376b: an empty page (e.g. StartRow past the end) must never leak raw TotalRowCount.
            const exactTotal = await computeVisibleConceptCount(params, contextUser, provider, dropRedacted);
            return exactTotal === results.TotalRowCount ? results : { ...results, TotalRowCount: exactTotal };
        }

        const rowEntries = rows.map((row) => ({
            Row: row,
            Id: readRowStringField(row, 'ID'),
            ParentId: readRowStringField(row, 'ParentID'),
        }));

        // Resolve both row IDs AND non-null ParentIDs in ONE batched ResolveVisibility call (Finding 377).
        const refs: VisibilityNodeRef[] = [];
        const seenRefIds = new Set<string>();
        const addRef = (id: string | null): void => {
            if (!id) {
                return;
            }
            const norm = id.toLowerCase();
            if (!seenRefIds.has(norm)) {
                seenRefIds.add(norm);
                refs.push({ EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: id });
            }
        };
        for (const entry of rowEntries) {
            addRef(entry.Id);
            addRef(entry.ParentId);
        }

        const decisions: ReadonlyMap<string, VisibilityDecision> =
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

        const decisionForId = (id: string): VisibilityDecision | undefined =>
            decisions.get(
                FormatVisibilityNodeKey(
                    { EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: id },
                    provider,
                ),
            );

        const nextRows: unknown[] = [];
        let changed = Boolean(originalFields);

        for (const entry of rowEntries) {
            if (!entry.Id) {
                changed = true;
                continue;
            }
            const decision = decisionForId(entry.Id);
            if (!decision || decision.Outcome === 'Hidden') {
                changed = true;
                continue;
            }
            if (decision.Outcome === 'Redacted') {
                changed = true;
                if (dropRedacted) {
                    // Finding 376a: drop Redacted rows when filter/search/sort probed a redacted column.
                    continue;
                }
                const redacted = RedactConceptRow(entry.Row, entry.Id);
                nextRows.push(stripSyntheticFields(redacted, originalFields));
                continue;
            }
            // Outcome === 'Allowed': blank Parent name if parent concept is Redacted, and blank
            // BOTH Parent and ParentID if parent concept is Hidden (Finding 377 + Review 3 non-blocking).
            let outputRow = entry.Row;
            if (entry.ParentId) {
                const parentDecision = decisionForId(entry.ParentId);
                if (!parentDecision || parentDecision.Outcome !== 'Allowed') {
                    const parentIsHidden = !parentDecision || parentDecision.Outcome === 'Hidden';
                    const blanked = blankParentColumnsOnRow(outputRow, parentIsHidden);
                    if (blanked !== outputRow) {
                        changed = true;
                    }
                    outputRow = blanked;
                }
            }
            nextRows.push(stripSyntheticFields(outputRow, originalFields));
        }

        let exactTotalRowCount: number;
        if (params.SkipTotalRowCount) {
            exactTotalRowCount = nextRows.length;
        } else if (isPagedOrEmptyWithTotal) {
            // Finding 376b: compute exact TotalRowCount from the full matching visible ID set.
            exactTotalRowCount = await computeVisibleConceptCount(params, contextUser, provider, dropRedacted);
            if (exactTotalRowCount !== results.TotalRowCount) {
                changed = true;
            }
        } else {
            exactTotalRowCount = nextRows.length;
        }

        if (!changed) {
            return results;
        }

        return {
            ...results,
            Results: nextRows,
            RowCount: nextRows.length,
            TotalRowCount: exactTotalRowCount,
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphConceptPostRunViewHook failed; failing closed: ${msg}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
};

async function computeVisibleConceptCount(
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    dropRedacted: boolean,
): Promise<number> {
    const conceptEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY_NAME);
    if (!conceptEntity) {
        return 0;
    }
    const probeRes = await runInsideConceptVisibilityEval(() =>
        RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                ViewID: params.ViewID,
                ViewName: params.ViewName,
                ViewEntity: params.ViewEntity,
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
        LogError(`GraphConceptPostRunViewHook count probe failed; failing closed: ${probeRes.ErrorMessage}`);
        return 0;
    }
    const ids = (probeRes.Results ?? [])
        .map((r) => r.ID)
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    if (ids.length === 0) {
        return 0;
    }
    const refs: VisibilityNodeRef[] = ids.map((id) => ({
        EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
        EntityID: conceptEntity.ID,
        RecordID: id,
    }));
    const decisions = await runInsideConceptVisibilityEval(() =>
        ResolveVisibility(refs, contextUser, {
            Provider: provider,
            Caller: 'GraphConceptReadSecurityHook.count',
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
        if (!dec || dec.Outcome === 'Hidden') {
            continue;
        }
        if (dropRedacted && dec.Outcome === 'Redacted') {
            continue;
        }
        visibleCount++;
    }
    return visibleCount;
}

/**
 * Direct-load enforcement invoked by `MJGraphConceptEntityServer.InnerLoad` (D7 / 5c / Findings 377 & 379).
 * - Returns `false` (and resets entity via `NewRecord()`) when `'Hidden'`.
 * - Redacts sensitive columns from the allow-list and marks the instance unsaveable when `'Redacted'`.
 * - Blanks `Parent` on `'Allowed'` rows whose parent concept is not `'Allowed'`.
 */
export async function EnforceGraphConceptDirectLoadVisibility(
    concept: MJGraphConceptEntity,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<boolean> {
    MarkConceptEntityRedacted(concept, false);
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
        const refs: VisibilityNodeRef[] = [
            { EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: concept.ID },
        ];
        const parentId = typeof concept.ParentID === 'string' && concept.ParentID.trim().length > 0
            ? concept.ParentID.trim()
            : null;
        if (parentId && !UUIDsEqual(parentId, concept.ID)) {
            refs.push({ EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: parentId });
        }

        const decisions = await runInsideConceptVisibilityEval(() =>
            ResolveVisibility(refs, contextUser, {
                Provider: resolvedProvider,
                Caller: 'MJGraphConceptEntityServer.InnerLoad',
            }),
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
        } else if (parentId) {
            const parentDecision = decisions.get(
                FormatVisibilityNodeKey(
                    { EntityName: GRAPH_CONCEPTS_ENTITY_NAME, EntityID: conceptEntity.ID, RecordID: parentId },
                    resolvedProvider,
                ),
            );
            if (!parentDecision || parentDecision.Outcome !== 'Allowed') {
                const parentIsHidden = !parentDecision || parentDecision.Outcome === 'Hidden';
                blankParentColumnsOnRow(concept, parentIsHidden);
            }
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
