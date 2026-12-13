import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity,
    FormatVisibilityNodeKey,
    IMetadataProvider,
    IsPlatformSQL,
    IsResolveVisibilityBaseRowCheckParams,
    LogError,
    type PlatformSQL,
    PostRunViewHook,
    PreRunViewHook,
    ResolveVisibility,
    RunView,
    RunViewParams,
    UserInfo,
    type VisibilityDecision,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';
import {
    LoadCoreVisibilityRules,
    MJGraphConceptEntity,
    NeutralGraphNodeLabel,
} from '@memberjunction/core-entities';
import {
    CreateProtectedEntityReadHooks,
    DoesRunViewQueryProbeRestrictedColumns,
    IsProtectedHookSystemUser,
    type ProtectedRowDecision,
    ReadProtectedRowStringField,
    ResolveProtectedHookProvider,
} from './ProtectedEntityReadHookHelper';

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

const UUID_LITERAL_PATTERN = "'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'";

const CONCEPT_IDENT_PATTERN = '(?:\\[(?:ID|GraphID)\\]|"(?:ID|GraphID)"|(?:ID|GraphID))';

/**
 * Anchored allow-list for `ExtraFilter` on `MJ: Graph Concepts` when non-exempt readers may keep
 * `'Redacted'` rows (Finding 391): strictly `[ID] = '<uuid>'`, `"ID" = '<uuid>'`, `ID = '<uuid>'`,
 * `[GraphID] = '<uuid>'`, `"GraphID" = '<uuid>'`, `GraphID = '<uuid>'`, or the corresponding
 * `IN ('<uuid>', ...)` forms. Everything else defaults to refusing (dropping Redacted rows from
 * both results and counts).
 */
const SAFE_CONCEPT_FILTER_RE = new RegExp(
    `^(?:${CONCEPT_IDENT_PATTERN}\\s*=\\s*${UUID_LITERAL_PATTERN}|${CONCEPT_IDENT_PATTERN}\\s+IN\\s*\\(\\s*${UUID_LITERAL_PATTERN}(?:\\s*,\\s*${UUID_LITERAL_PATTERN})*\\s*\\))$`,
    'i',
);

/** Anchored allow-list for `OrderBy`: strictly one allow-listed column with optional `ASC`/`DESC`. */
const SAFE_CONCEPT_ORDER_BY_RE = /^(?:\[([A-Za-z_][A-Za-z0-9_]*)\]|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))(?:\s+(?:ASC|DESC))?$/i;

function extractSqlVariants(value: string | PlatformSQL | undefined): string[] | null {
    if (value == null) {
        return null;
    }
    if (typeof value === 'string') {
        return [value];
    }
    if (IsPlatformSQL(value)) {
        return [value.default, ...(value.sqlserver ? [value.sqlserver] : []), ...(value.postgresql ? [value.postgresql] : [])];
    }
    return [];
}

function getConceptEvalALS(): AsyncLocalStorage<boolean> {
    const store = GetGlobalObjectStore();
    if (!(store[GLOBAL_KEY_CONCEPT_EVAL_ALS] instanceof AsyncLocalStorage)) {
        store[GLOBAL_KEY_CONCEPT_EVAL_ALS] = new AsyncLocalStorage<boolean>();
    }
    return store[GLOBAL_KEY_CONCEPT_EVAL_ALS] as AsyncLocalStorage<boolean>;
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
    return IsProtectedHookSystemUser(user);
}

function resolveProvider(
    hookProvider: IMetadataProvider | null | undefined,
    contextUser: UserInfo | null | undefined,
): IMetadataProvider | null {
    return ResolveProtectedHookProvider(hookProvider, contextUser);
}

function readRowStringField(row: unknown, fieldName: string): string | null {
    return ReadProtectedRowStringField(row, fieldName);
}

/**
 * Default-refuse probe detector for `MJ: Graph Concepts` (Findings 391 & 1337): returns `true` (so
 * `'Redacted'` rows are dropped from BOTH results and counts) whenever `DoesRunViewQueryProbeRestrictedColumns`
 * detects restricted `Filter` (`CompositeFilter`), `Aggregates`, `OverrideExcludeFilter`, `Properties`,
 * `ServerProperties`, `UserSearchString`, `View*`, `ExtraFilter` (string or `PlatformSQL`), or `OrderBy`,
 * AND additionally enforces the stricter single-predicate UUID-only `ID`/`GraphID` `=`/`IN` allow-list on
 * `ExtraFilter` plus single allow-listed column check on `OrderBy`.
 */
export function DoesConceptQueryProbeRedactedColumns(params: RunViewParams): boolean {
    if (DoesRunViewQueryProbeRestrictedColumns(params, CONCEPT_REDACTED_ALLOWED_LOWER)) {
        return true;
    }
    const extraFilterVariants = extractSqlVariants(params.ExtraFilter);
    if (extraFilterVariants != null) {
        if (extraFilterVariants.length === 0) {
            return true;
        }
        for (const variant of extraFilterVariants) {
            const trimmedFilter = variant.trim();
            if (trimmedFilter.length > 0 && !SAFE_CONCEPT_FILTER_RE.test(trimmedFilter)) {
                return true;
            }
        }
    }
    const orderByVariants = extractSqlVariants(params.OrderBy);
    if (orderByVariants != null) {
        if (orderByVariants.length === 0) {
            return true;
        }
        for (const variant of orderByVariants) {
            const trimmedOrder = variant.trim();
            if (trimmedOrder.length > 0) {
                const match = SAFE_CONCEPT_ORDER_BY_RE.exec(trimmedOrder);
                const col = match?.[1] ?? match?.[2] ?? match?.[3];
                if (!col || !CONCEPT_REDACTED_ALLOWED_LOWER.has(col.toLowerCase())) {
                    return true;
                }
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

/**
 * Shared protected-entity read-hook bundle for `MJ: Graph Concepts` (Findings 376, 377 & 431).
 */
const graphConceptHooks = CreateProtectedEntityReadHooks({
    EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
    LogTag: 'GraphConceptReadSecurityHook',
    ExemptOwners: false, // Concept provenance visibility applies to every non-system caller (D7 / 5c)
    IsInternalCall: (params) =>
        IsInsideGraphConceptVisibilityEval() || IsResolveVisibilityBaseRowCheckParams(params),
    RequiredFields: (params) => {
        const fields = Array.isArray(params.Fields) ? params.Fields : [];
        const lower = new Set(fields.map((f) => (typeof f === 'string' ? f.trim().toLowerCase() : '')));
        return lower.has('parent') ? ['ID', 'ParentID'] : ['ID'];
    },
    ComputeVisibleCount: async (params, contextUser, provider) => {
        LoadCoreVisibilityRules();
        const dropRedacted = DoesConceptQueryProbeRedactedColumns(params);
        return computeVisibleConceptCount(params, contextUser, provider, dropRedacted);
    },
    EvaluateRows: async (rows, params, contextUser, provider): Promise<ProtectedRowDecision[]> => {
        LoadCoreVisibilityRules();
        const conceptEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY_NAME);
        if (!conceptEntity) {
            return rows.map(() => ({ Action: 'Drop' }));
        }
        const dropRedacted = DoesConceptQueryProbeRedactedColumns(params);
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

        return rowEntries.map((entry): ProtectedRowDecision => {
            if (!entry.Id) {
                return { Action: 'Drop' };
            }
            const decision = decisionForId(entry.Id);
            if (!decision || decision.Outcome === 'Hidden') {
                return { Action: 'Drop' };
            }
            if (decision.Outcome === 'Redacted') {
                if (dropRedacted) {
                    return { Action: 'Drop' };
                }
                return { Action: 'Transform', Row: RedactConceptRow(entry.Row, entry.Id) };
            }
            if (entry.ParentId) {
                const parentDecision = decisionForId(entry.ParentId);
                if (!parentDecision || parentDecision.Outcome !== 'Allowed') {
                    const parentIsHidden = !parentDecision || parentDecision.Outcome === 'Hidden';
                    const blanked = blankParentColumnsOnRow(entry.Row, parentIsHidden);
                    if (blanked !== entry.Row) {
                        return { Action: 'Transform', Row: blanked };
                    }
                }
            }
            return { Action: 'Keep' };
        });
    },
});

export const GraphConceptPreRunViewHook: PreRunViewHook = graphConceptHooks.PreRunViewHook;
export const GraphConceptPostRunViewHook: PostRunViewHook = graphConceptHooks.PostRunViewHook;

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
                ...(params.Filter !== undefined ? { Filter: params.Filter } : {}),
                ...(params.Parameters !== undefined ? { Parameters: params.Parameters } : {}),
                ...(params.OverrideExcludeFilter !== undefined ? { OverrideExcludeFilter: params.OverrideExcludeFilter } : {}),
                UserSearchString: params.UserSearchString,
                Fields: ['ID'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
                BypassCache: true,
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
    graphConceptHooks.EnsureRegistered();
}

// Auto-register when @memberjunction/core-entities-server is loaded
EnsureGraphConceptReadHookRegistered();
