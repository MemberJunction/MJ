/**
 * Data hook types and helper functions for the MJServer middleware pipeline.
 *
 * Hook type definitions (PreRunViewHook, PostRunViewHook, PreSaveHook) define
 * the function signatures consumed by ProviderBase and BaseEntity.
 *
 * RegisterDataHook / GetDataHooks are thin helpers backed by GetGlobalObjectStore().
 * All intelligent work (discovery, deduplication) happens once in serve().
 * Execution order follows ClassFactory registration order (dependency-graph order).
 */

import { GetGlobalObjectStore, GlobalObjectStore } from '@memberjunction/global';
import type { IMetadataProvider, RunViewResult } from './interfaces';
import type { RunViewParams } from '../views/runView';
import type { UserInfo } from './securityInfo';
import type { BaseEntity } from './baseEntity';

/**
 * Hook that runs before a RunView operation. Can modify the RunViewParams
 * (e.g., injecting tenant filters) before execution.
 * Return the (possibly modified) params to continue, or throw to abort.
 */
export type PreRunViewHook = (
  params: RunViewParams,
  contextUser: UserInfo | undefined,
  provider?: IMetadataProvider
) => RunViewParams | Promise<RunViewParams>;

/**
 * Hook that runs after a RunView operation completes. Can modify the result
 * (e.g., filtering or augmenting data) before it is returned to the caller.
 *
 * ⚠️ On the server, `results.Results` and its rows may be FROZEN shared cache state
 * (LocalCacheManager freeze-on-write) — writing into a row throws `TypeError`. To modify,
 * build copies and either reassign `results.Results = results.Results.map(r => ({ ...r, ... }))`
 * or return a new result; never mutate rows in place.
 */
export type PostRunViewHook = (
  params: RunViewParams,
  results: RunViewResult,
  contextUser: UserInfo | undefined,
  provider?: IMetadataProvider
) => RunViewResult | Promise<RunViewResult>;

/**
 * Hook that runs before a Save operation on a BaseEntity.
 * Return `true` to allow the save, `false` to reject silently,
 * or a string to reject with that error message.
 */
export type PreSaveHook = (
  entity: BaseEntity,
  contextUser: UserInfo | undefined
) => boolean | string | Promise<boolean | string>;

/**
 * Hook that runs after a Save operation on a BaseEntity has committed.
 * Receives the saved entity, active user, the names of fields modified by the save,
 * and whether the save created or updated the record. Errors thrown by PostSave hooks
 * are logged and do not roll back the already-committed database write.
 */
export type PostSaveHook = (
  entity: BaseEntity,
  contextUser: UserInfo | undefined,
  changedFieldNames: ReadonlyArray<string>,
  saveSubType: 'create' | 'update'
) => void | Promise<void>;

/**
 * Hook that runs before a Delete operation on a BaseEntity.
 * Return `true` to allow the delete, `false` to reject with a default message,
 * or a string to reject with that custom error message.
 */
export type PreDeleteHook = (
  entity: BaseEntity,
  contextUser: UserInfo | undefined
) => boolean | string | Promise<boolean | string>;

/** Well-known hook names used by the data hooks system */
export type HookName = 'PreRunView' | 'PostRunView' | 'PreSave' | 'PostSave' | 'PreDelete';

const DATA_HOOKS_KEY = '__mj_dataHooks';
const POST_RUNVIEW_PROTECTED_ENTITIES_KEY = '__mj_postRunViewProtectedEntities';
const SINGLE_RECORD_READ_CHECKERS_KEY = '__mj_entitySingleRecordReadCheckers';

/**
 * Callback registered by server packages (e.g. `@memberjunction/core-entities-server`) to
 * authorize single-record reads (GraphQL single-record resolvers, `findBy`, etc.) for entities
 * whose row-level authorization is enforced in TypeScript rather than SQL RLS.
 */
export type SingleRecordReadAuthorizationChecker = (
    provider: IMetadataProvider,
    user: UserInfo,
    entityName: string,
    record: Record<string, unknown>
) => Promise<boolean>;

/**
 * Memoized result of {@link GetGlobalObjectStore}. `undefined` means "not resolved yet";
 * `null` is a legitimate resolved value (neither `window` nor `global` available).
 */
let _globalStore: GlobalObjectStore | null | undefined = undefined;

/**
 * Resolves the global object store once and reuses it.
 *
 * `GetGlobalObjectStore()` probes a bare `window` identifier, which in Node throws a
 * ReferenceError that is then caught — measured at ~1.4µs per call, ~45x the cost of the
 * property reads it guards. `GetDataHooks` sits on the RunView hot path (every cache hit
 * consults the PostRunView slot), so paying that per call is not viable.
 *
 * Memoizing is safe because the global object is fixed for the life of the process. This
 * caches the STORE, not the hooks, so the cross-duplicate contract is unchanged: every
 * copy of this module still reads and writes the same global slot, and hooks registered
 * through one copy remain visible to all of them.
 */
function globalStore(): GlobalObjectStore | null {
    if (_globalStore === undefined) {
        _globalStore = GetGlobalObjectStore();
    }
    return _globalStore;
}

/**
 * Registers a hook function into a named slot. Called by serve() after
 * middleware discovery and deduplication. Hooks are stored in insertion order
 * (serve() inserts them in ClassFactory registration order -- MJ first,
 * then middle-layer, then app).
 *
 * This is intentionally simple -- no priority logic, no namespace logic.
 * All that intelligence lives in serve() where middleware is discovered
 * via ClassFactory.
 */
export function RegisterDataHook(hookName: HookName | string, hook: unknown): void {
    const gos = globalStore();
    if (!gos) return;
    if (!gos[DATA_HOOKS_KEY]) gos[DATA_HOOKS_KEY] = {};
    const store = gos[DATA_HOOKS_KEY] as Record<string, unknown[]>;
    if (!store[hookName]) store[hookName] = [];
    store[hookName].push(hook);
}

/**
 * Retrieves all hooks registered under the given name, in insertion order.
 * Returns an empty array if none are registered (safe for iteration).
 *
 * Used by ProviderBase.RunPreRunViewHooks() and BaseEntity.RunPreSaveHooks().
 */
export function GetDataHooks<T>(hookName: HookName | string): T[] {
    const gos = globalStore();
    if (!gos) return [];
    const store = gos[DATA_HOOKS_KEY] as Record<string, unknown[]> | undefined;
    return (store?.[hookName] ?? []) as T[];
}

/**
 * Removes all hooks from all slots. For testing only.
 */
export function ClearAllDataHooks(): void {
    const gos = globalStore();
    if (gos) {
        gos[DATA_HOOKS_KEY] = {};
    }
}

const RECORD_READ_CHECK_GENERATION_KEY = '___MJ_RECORD_READ_CHECK_GENERATION___';

/**
 * Moves each time a server-side check on reading an entity's records, or a set of server-only fields,
 * is registered or cleared.
 * Whoever remembers an answer that depends on such checks compares this number.
 */
export function RecordReadCheckGeneration(): number {
    return (globalStore()?.[RECORD_READ_CHECK_GENERATION_KEY] as number | undefined) ?? 0;
}

function advanceRecordReadCheckGeneration(): void {
    const gos = globalStore();
    if (gos) {
        gos[RECORD_READ_CHECK_GENERATION_KEY] = RecordReadCheckGeneration() + 1;
    }
}

function getOrCreateProtectedEntitySet(): Set<string> | null {
    const gos = globalStore();
    if (!gos) {
        return null;
    }
    let set = gos[POST_RUNVIEW_PROTECTED_ENTITIES_KEY] as Set<string> | undefined;
    if (!set) {
        set = new Set<string>();
        gos[POST_RUNVIEW_PROTECTED_ENTITIES_KEY] = set;
    }
    return set;
}

/**
 * Registers an entity whose read access control is enforced by server-side
 * `PostRunView` hooks rather than SQL `RowLevelSecurityFilter` or field-level security.
 *
 * `ClientClauseScreen.AssertUnscopedRead` rejects direct SQL reads against any
 * registered entity's base view (in ExtraFilter subqueries or ExecuteAdhocQuery)
 * because raw SQL bypasses `PostRunView` hooks.
 */
export function RegisterPostRunViewProtectedEntity(entityName: string): void {
    const trimmed = entityName.trim();
    if (!trimmed) {
        return;
    }
    const set = getOrCreateProtectedEntitySet();
    if (!set) {
        return;
    }
    const lower = trimmed.toLowerCase();
    for (const existing of set) {
        if (existing.toLowerCase() === lower) {
            return;
        }
    }
    set.add(trimmed);
    advanceRecordReadCheckGeneration();
}

/**
 * Returns true if the given entity has been registered as enforcing row-level
 * access via server-side `PostRunView` hooks (case-insensitive, trimmed).
 */
export function IsPostRunViewProtectedEntity(entityName: string): boolean {
    const trimmed = entityName?.trim();
    if (!trimmed) {
        return false;
    }
    const gos = globalStore();
    const set = gos?.[POST_RUNVIEW_PROTECTED_ENTITIES_KEY] as Set<string> | undefined;
    if (!set || set.size === 0) {
        return false;
    }
    if (set.has(trimmed)) {
        return true;
    }
    const lower = trimmed.toLowerCase();
    for (const existing of set) {
        if (existing.toLowerCase() === lower) {
            return true;
        }
    }
    return false;
}

/**
 * Returns a read-only view of all currently registered `PostRunView`-protected entity names.
 */
export function GetPostRunViewProtectedEntities(): ReadonlySet<string> {
    const gos = globalStore();
    const set = gos?.[POST_RUNVIEW_PROTECTED_ENTITIES_KEY] as Set<string> | undefined;
    return set ? new Set(set) : new Set();
}

/**
 * Clears all registered `PostRunView`-protected entities from the global store.
 * Kept separate from `ClearAllDataHooks()` so data-hook test resets do not wipe
 * module-level protected entity declarations unless explicitly requested.
 */
export function ClearPostRunViewProtectedEntities(): void {
    const gos = globalStore();
    if (gos) {
        gos[POST_RUNVIEW_PROTECTED_ENTITIES_KEY] = new Set<string>();
        advanceRecordReadCheckGeneration();
    }
}

const DECLARED_QUERY_RELATIONS_KEY = '__mj_declaredQueryRelations';

/**
 * A database view or table function that is not an entity, declared by the package that owns it
 * so saved queries may read it.
 *
 * The saved-query relation gate refuses, for a non-Owner caller, any relation it cannot map to an
 * entity: an unknown view could wrap a `PostRunView`-protected entity and hand its rows out with no
 * server read filter. A declaration closes that gap by saying what the object reads, so the gate
 * checks those entities instead of the object's name. A declaration that lists a protected entity
 * is refused at run time, so no declaration can open a path around a protected entity's filter.
 */
export interface DeclaredQueryRelation {
    /** The object's schema. Queries must name the object with this schema to match. */
    SchemaName: string;
    /** The view or table-function name, without schema or quotes. */
    ObjectName: string;
    /**
     * Every entity, by name, whose rows the object reads. Empty for an object that reads no entity
     * data, such as Flyway's history table or a system catalog.
     */
    ReadsEntities: readonly string[];
}

function declaredQueryRelationKey(schemaName: string, objectName: string): string {
    return `${schemaName.trim().toLowerCase()}.${objectName.trim().toLowerCase()}`;
}

function sameEntityList(a: readonly string[], b: readonly string[]): boolean {
    const normalize = (list: readonly string[]): string => list.map(n => n.trim().toLowerCase()).sort().join('\u0000');
    return normalize(a) === normalize(b);
}

/**
 * Declares a non-entity view or table function that saved queries may read; see
 * {@link DeclaredQueryRelation}. Call it at module load from the package that ships the object.
 *
 * Declaring the same object again with the same entity list does nothing (a module loaded twice).
 * A second declaration with a different list throws: a later one silently replacing the first
 * could drop an entity from the list and hide what the object reads.
 *
 * @throws Error when a name is blank, an entity name is blank, or the object is already declared
 * with a different entity list.
 */
export function RegisterDeclaredQueryRelation(relation: DeclaredQueryRelation): void {
    const schemaName = relation.SchemaName?.trim();
    const objectName = relation.ObjectName?.trim();
    if (!schemaName || !objectName) {
        throw new Error('RegisterDeclaredQueryRelation: SchemaName and ObjectName are required');
    }
    if (!Array.isArray(relation.ReadsEntities) || relation.ReadsEntities.some(n => typeof n !== 'string' || !n.trim())) {
        throw new Error(`RegisterDeclaredQueryRelation: '${schemaName}.${objectName}' needs ReadsEntities as a list of entity names (empty if it reads none)`);
    }
    const gos = globalStore();
    if (!gos) {
        return;
    }
    let map = gos[DECLARED_QUERY_RELATIONS_KEY] as Map<string, DeclaredQueryRelation> | undefined;
    if (!map) {
        map = new Map<string, DeclaredQueryRelation>();
        gos[DECLARED_QUERY_RELATIONS_KEY] = map;
    }
    const key = declaredQueryRelationKey(schemaName, objectName);
    const declared: DeclaredQueryRelation = {
        SchemaName: schemaName,
        ObjectName: objectName,
        ReadsEntities: relation.ReadsEntities.map(n => n.trim()),
    };
    const existing = map.get(key);
    if (existing) {
        if (!sameEntityList(existing.ReadsEntities, declared.ReadsEntities)) {
            throw new Error(
                `RegisterDeclaredQueryRelation: '${schemaName}.${objectName}' is already declared as reading ` +
                `[${existing.ReadsEntities.join(', ')}]; refusing a second declaration reading [${declared.ReadsEntities.join(', ')}]`,
            );
        }
        return;
    }
    map.set(key, declared);
}

/**
 * The declaration for `schemaName.objectName` (case-insensitive, quotes already stripped), or
 * `undefined` when the object is not declared.
 */
export function GetDeclaredQueryRelation(schemaName: string, objectName: string): DeclaredQueryRelation | undefined {
    if (!schemaName?.trim() || !objectName?.trim()) {
        return undefined;
    }
    const map = globalStore()?.[DECLARED_QUERY_RELATIONS_KEY] as Map<string, DeclaredQueryRelation> | undefined;
    return map?.get(declaredQueryRelationKey(schemaName, objectName));
}

/** Every declared query relation, in declaration order. */
export function GetDeclaredQueryRelations(): DeclaredQueryRelation[] {
    const map = globalStore()?.[DECLARED_QUERY_RELATIONS_KEY] as Map<string, DeclaredQueryRelation> | undefined;
    return map ? Array.from(map.values()) : [];
}

/** Removes every declared query relation. For testing only. */
export function ClearDeclaredQueryRelations(): void {
    const gos = globalStore();
    if (gos) {
        gos[DECLARED_QUERY_RELATIONS_KEY] = new Map<string, DeclaredQueryRelation>();
    }
}

function getOrCreateSingleRecordReadCheckerMap(): Map<string, SingleRecordReadAuthorizationChecker> | null {
    const gos = globalStore();
    if (!gos) {
        return null;
    }
    let map = gos[SINGLE_RECORD_READ_CHECKERS_KEY] as Map<string, SingleRecordReadAuthorizationChecker> | undefined;
    if (!map) {
        map = new Map<string, SingleRecordReadAuthorizationChecker>();
        gos[SINGLE_RECORD_READ_CHECKERS_KEY] = map;
    }
    return map;
}

/**
 * Registers a single-record read authorization checker for `entityName` (case-insensitive).
 * Consumed by `ResolverBase` without coupling `@memberjunction/server` to server entity barrels.
 */
export function RegisterEntitySingleRecordReadChecker(
    entityName: string,
    checker: SingleRecordReadAuthorizationChecker
): void {
    const normalized = entityName.trim().toLowerCase();
    if (!normalized) {
        return;
    }
    const map = getOrCreateSingleRecordReadCheckerMap();
    if (map) {
        map.set(normalized, checker);
        advanceRecordReadCheckGeneration();
    }
}

/**
 * Returns the registered single-record read authorization checker for `entityName` (case-insensitive),
 * or `null` when none is registered.
 */
export function GetEntitySingleRecordReadChecker(
    entityName: string
): SingleRecordReadAuthorizationChecker | null {
    const normalized = entityName?.trim().toLowerCase();
    if (!normalized) {
        return null;
    }
    const gos = globalStore();
    const map = gos?.[SINGLE_RECORD_READ_CHECKERS_KEY] as Map<string, SingleRecordReadAuthorizationChecker> | undefined;
    return map?.get(normalized) ?? null;
}

/**
 * Clears all registered single-record read authorization checkers. For testing only.
 */
export function ClearEntitySingleRecordReadCheckers(): void {
    const gos = globalStore();
    if (gos) {
        gos[SINGLE_RECORD_READ_CHECKERS_KEY] = new Map<string, SingleRecordReadAuthorizationChecker>();
        advanceRecordReadCheckGeneration();
    }
}

const RECORD_CHANGE_QUERY_ROW_FILTER_KEY = '___MJ_RECORD_CHANGE_QUERY_ROW_FILTER___';

/** Outcome of evaluating saved-query rows read from `MJ: Record Changes` (Finding 428). */
export interface RecordChangeQueryRowFilterResult {
    readonly Allowed: boolean;
    readonly Rows: Record<string, unknown>[];
    readonly RefusalReason?: string;
}

/**
 * Callback registered by `@memberjunction/core-entities-server` (`GraphRecordChangesReadSecurityHook`)
 * so `GenericDatabaseProvider.ExecuteQuery` can filter and redact `MJ: Record Changes` rows from
 * saved queries using the exact same `evaluateGraphRecordChangeRows` rules as `RunView` without
 * introducing a circular package dependency (Finding 428).
 */
export type RecordChangeQueryRowFilter = (
    rows: readonly Record<string, unknown>[],
    sql: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
) => Promise<RecordChangeQueryRowFilterResult>;

/** Registers (or clears with `null`) the `MJ: Record Changes` saved-query row filter (Finding 428). */
export function RegisterRecordChangeQueryRowFilter(filter: RecordChangeQueryRowFilter | null): void {
    const gos = globalStore();
    if (!gos) {
        return;
    }
    if (filter === null) {
        delete gos[RECORD_CHANGE_QUERY_ROW_FILTER_KEY];
    } else {
        gos[RECORD_CHANGE_QUERY_ROW_FILTER_KEY] = filter;
    }
}

/** Returns the currently registered `MJ: Record Changes` saved-query row filter, if any. */
export function GetRecordChangeQueryRowFilter(): RecordChangeQueryRowFilter | null {
    const gos = globalStore();
    const candidate = gos?.[RECORD_CHANGE_QUERY_ROW_FILTER_KEY];
    return typeof candidate === 'function' ? (candidate as RecordChangeQueryRowFilter) : null;
}

const SERVER_ONLY_ENTITY_FIELDS_KEY = '__mj_serverOnlyEntityFields';

/** Registration entry for server-only columns that clients may never query, aggregate, sort, or read in snapshots. */
export interface ServerOnlyEntityFieldRegistration {
    readonly EntityName: string;
    readonly Fields: ReadonlySet<string>;
    readonly AllowRead?: () => boolean;
}

function getOrCreateServerOnlyFieldsMap(): Map<string, ServerOnlyEntityFieldRegistration[]> | null {
    const gos = globalStore();
    if (!gos) {
        return null;
    }
    let map = gos[SERVER_ONLY_ENTITY_FIELDS_KEY] as Map<string, ServerOnlyEntityFieldRegistration[]> | undefined;
    if (!map) {
        map = new Map<string, ServerOnlyEntityFieldRegistration[]>();
        gos[SERVER_ONLY_ENTITY_FIELDS_KEY] = map;
    }
    return map;
}

/**
 * Registers server-only entity fields (such as cryptographic password hashes) that MUST NEVER be
 * referenced in client-supplied SQL clauses (`ExtraFilter`, `OrderBy`, `Aggregates`, `Filter`,
 * `UserSearchString`, saved views/queries), serialized into `MJ: Record Changes` snapshots, or
 * exposed to non-privileged reads.
 *
 * When `allowRead` returns `true` (e.g., inside a narrow server `AsyncLocalStorage` verification
 * scope), SQL clause screening and `SELECT` projection allow the column for that scope; snapshot
 * redaction (`GetAlwaysHiddenSnapshotFields`) ALWAYS hides the column regardless of `allowRead`.
 */
export function RegisterServerOnlyEntityFields(
    entityName: string,
    fieldNames: readonly string[],
    allowRead?: () => boolean,
): void {
    const normalizedEntity = entityName?.trim().toLowerCase();
    if (!normalizedEntity) {
        return;
    }
    const normalizedFields = new Set<string>();
    for (const f of fieldNames) {
        const clean = f?.trim().toLowerCase();
        if (clean) {
            normalizedFields.add(clean);
        }
    }
    if (normalizedFields.size === 0) {
        return;
    }
    const map = getOrCreateServerOnlyFieldsMap();
    if (!map) {
        return;
    }
    const existing = map.get(normalizedEntity) ?? [];
    // Deduplicate identical field-set registrations (e.g., repeated module init) while updating allowRead.
    const key = [...normalizedFields].sort().join('\u0000');
    const idx = existing.findIndex((entry) => [...entry.Fields].sort().join('\u0000') === key);
    const registration: ServerOnlyEntityFieldRegistration = {
        EntityName: entityName.trim(),
        Fields: normalizedFields,
        AllowRead: allowRead,
    };
    if (idx >= 0) {
        existing[idx] = registration;
    } else {
        existing.push(registration);
    }
    map.set(normalizedEntity, existing);
    if (idx < 0) {
        advanceRecordReadCheckGeneration();
    }
}

/** True when at least one entity has registered server-only fields in this process. */
export function HasAnyRegisteredServerOnlyFields(): boolean {
    const gos = globalStore();
    const map = gos?.[SERVER_ONLY_ENTITY_FIELDS_KEY] as Map<string, ServerOnlyEntityFieldRegistration[]> | undefined;
    return Boolean(map && map.size > 0);
}

/**
 * Returns the lowercased server-only field names currently denied for `entityName` (respecting each
 * registration's optional `AllowRead()` scope predicate).
 */
export function GetDeniedServerOnlyFields(entityName: string): ReadonlySet<string> {
    const normalizedEntity = entityName?.trim().toLowerCase();
    if (!normalizedEntity) {
        return new Set();
    }
    const gos = globalStore();
    const map = gos?.[SERVER_ONLY_ENTITY_FIELDS_KEY] as Map<string, ServerOnlyEntityFieldRegistration[]> | undefined;
    const entries = map?.get(normalizedEntity);
    if (!entries || entries.length === 0) {
        return new Set();
    }
    const denied = new Set<string>();
    for (const entry of entries) {
        if (entry.AllowRead && entry.AllowRead()) {
            continue;
        }
        for (const f of entry.Fields) {
            denied.add(f);
        }
    }
    return denied;
}

/**
 * Returns ALL lowercased server-only field names registered for `entityName` regardless of any
 * active read scope — used for `MJ: Record Changes` snapshot omission and read-time scrubbing so
 * server-only secrets are never recorded in or returned from audit history.
 */
export function GetAlwaysHiddenSnapshotFields(entityName: string): ReadonlySet<string> {
    const normalizedEntity = entityName?.trim().toLowerCase();
    if (!normalizedEntity) {
        return new Set();
    }
    const gos = globalStore();
    const map = gos?.[SERVER_ONLY_ENTITY_FIELDS_KEY] as Map<string, ServerOnlyEntityFieldRegistration[]> | undefined;
    const entries = map?.get(normalizedEntity);
    if (!entries || entries.length === 0) {
        return new Set();
    }
    const hidden = new Set<string>();
    for (const entry of entries) {
        for (const f of entry.Fields) {
            hidden.add(f);
        }
    }
    return hidden;
}

/** Clears all registered server-only entity field declarations. For testing only. */
export function ClearServerOnlyEntityFields(): void {
    const gos = globalStore();
    if (gos && HasAnyRegisteredServerOnlyFields()) {
        gos[SERVER_ONLY_ENTITY_FIELDS_KEY] = new Map<string, ServerOnlyEntityFieldRegistration[]>();
        advanceRecordReadCheckGeneration();
    }
}
