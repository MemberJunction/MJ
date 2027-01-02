/**
 * @fileoverview Universal target-entity permission and target-record RLS read security for
 * `MJ: Record Changes`.
 *
 * `MJ: Record Changes` stores full JSON snapshots (`FullRecordJSON`), field diffs (`ChangesJSON`),
 * and human-readable summaries (`ChangesDescription`) of records across every entity with
 * `TrackRecordChanges = 1`. Without target-entity and target-record enforcement, any non-admin
 * caller with read access to `MJ: Record Changes` could inspect records belonging to entities
 * they cannot read or rows hidden by declarative RLS / server-side read hooks.
 *
 * This module provides:
 * 1. `PreRunView` SQL `EntityID` pushdown (`BuildRecordChangeEntityPermissionSqlPredicate`)
 *    restricting queries to entities the caller holds `CanRead` on.
 * 2. Batched target-entity `CanRead` and target-record visibility verification
 *    (`EvaluateRecordChangeTargetAccess`) that re-verifies rows of row-restricted entities by
 *    querying the target entity as `contextUser` via `RunViews` (inheriting declarative RLS,
 *    native DB RLS, `PostRunView` security hooks, and IS-A ancestor rules).
 * 3. Direct-load enforcement (`EnforceRecordChangeDirectLoadVisibility`) for
 *    `MJRecordChangeEntityServer.InnerLoad` and single-record GraphQL enforcement
 *    (`CheckSingleRecordChangeReadAccess`) registered via `RegisterEntitySingleRecordReadChecker`.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    EntityPermissionType,
    GetEntitySingleRecordReadChecker,
    HasAnyRegisteredServerOnlyFields,
    IMetadataProvider,
    IsHardcodedRowRestrictedEntity,
    IsPostRunViewProtectedEntity,
    LogError,
    RecordChangeFieldSecurityProjector,
    RecordChangeJSONPayloadFields,
    RecordChangeProsePayloadField,
    RegisterEntitySingleRecordReadChecker,
    RunView,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    IsValidUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import { PROPOSAL_BLIND_REVIEW_ENTITY } from '@memberjunction/core-entities';
import { ExtractSingleUuidFieldFromFilter } from './ArtifactSecurityHookHelpers';
import { FilterBlindReviewRecordChangeRows } from './CanonProposalBlindSampleRedactor';
import {
    ReadRecordChangeRowField,
    RedactRecordChangeRowByAllowList,
    StripParentNameFromRecordChangePayload,
} from './GraphRecordChangePayloadHelpers';
import { StripAppliedGraphConceptFromRecordChangePayload } from './GraphProposalRecordChangesHelper';
import {
    IsProtectedHookExemptUser,
    IsProtectedHookSystemUser,
    QuoteSqlColumnForProvider,
    ResolveProtectedHookProvider,
} from './ProtectedEntityReadHookHelper';

export const RECORD_CHANGES_ENTITY_NAME = 'MJ: Record Changes';

/** Fields required on `MJ: Record Changes` rows to verify target-entity and target-record access. */
export const RECORD_CHANGE_UNIVERSAL_REQUIRED_FIELDS = ['ID', 'EntityID', 'RecordID'] as const;

/** Maximum target-entity primary keys verified per batched `RunView` chunk (keeps SQL `IN`/disjunction predicates well below engine parameter/plan limits). */
export const RECORD_CHANGE_TARGET_VERIFY_CHUNK_SIZE = 200;

/** Optional single-row graph visibility evaluator callback injected by `GraphRecordChangesReadSecurityHook`. */
export type GraphRecordChangeSingleRowEvaluator = (
    row: unknown,
    contextUser: UserInfo,
    provider: IMetadataProvider,
) => Promise<'Allow' | 'Deny' | 'Redact' | 'StripParent' | 'StripAppliedConcept'>;

interface ParsedTargetKey {
    readonly Key: CompositeKey;
    readonly NormalizedKey: string;
}

interface PendingTargetRow {
    readonly RowIndex: number;
    readonly NormalizedKey: string;
}

interface PendingEntityBatch {
    readonly Entity: EntityInfo;
    readonly UniqueKeys: Map<string, CompositeKey>;
    readonly Rows: PendingTargetRow[];
}

interface VerificationChunkMeta {
    readonly Entity: EntityInfo;
    readonly EntityId: string;
}

let registeredGraphEntityIdProvider: ((provider: IMetadataProvider) => UUIDSet) | null = null;
let registeredGraphSingleRowEvaluator: GraphRecordChangeSingleRowEvaluator | null = null;

/**
 * Registers the graph-scoped entity-ID lookup and single-row evaluator from
 * `GraphRecordChangesReadSecurityHook` without creating a circular import between the two modules.
 */
export function RegisterGraphRecordChangeDelegate(
    getGraphEntityIds: (provider: IMetadataProvider) => UUIDSet,
    evaluateSingleRow: GraphRecordChangeSingleRowEvaluator,
): void {
    registeredGraphEntityIdProvider = getGraphEntityIds;
    registeredGraphSingleRowEvaluator = evaluateSingleRow;
}

/** Safely reads `provider.Entities`, returning `[]` if an uninitialized provider stub throws on its getter. */
export function SafeGetProviderEntities(provider: IMetadataProvider): EntityInfo[] {
    try {
        const entities = provider.Entities;
        return Array.isArray(entities) ? entities : [];
    } catch {
        return [];
    }
}

/**
 * True when at least one entity on `provider` carries configured `EntityPermission` rows.
 * Distinguishes real / permission-configured providers (where zero permissions on a target entity
 * means `CanRead === false`) from lightweight permission-less unit-test metadata stubs.
 */
export function ProviderHasConfiguredPermissions(provider: IMetadataProvider): boolean {
    return SafeGetProviderEntities(provider).some(
        (e) => Array.isArray(e.Permissions) && e.Permissions.length > 0,
    );
}

/** True when `contextUser` holds read permission on `targetEntity`. */
export function CanUserReadRecordChangeTargetEntity(
    targetEntity: EntityInfo,
    contextUser: UserInfo,
    hasConfiguredPermissions: boolean,
): boolean {
    const lowerName = targetEntity.Name.trim().toLowerCase();
    if (
        lowerName === RECORD_CHANGES_ENTITY_NAME.toLowerCase() ||
        lowerName === PROPOSAL_BLIND_REVIEW_ENTITY.toLowerCase()
    ) {
        return false;
    }
    if (!hasConfiguredPermissions) {
        return true;
    }
    const perms = targetEntity.GetUserPermisions(contextUser);
    return Boolean(perms?.CanRead);
}

/**
 * True when `user` carries session-level row restrictions (`APIKeyRowFilters` or
 * `targetWithinActor` impersonation) that apply even to role-exempt or `Owner` users (`F-28`).
 */
export function UserCarriesSessionRowRestrictions(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    if (user.ImpersonationContext?.ScopeMode === 'targetWithinActor') {
        return true;
    }
    return Array.isArray(user.APIKeyRowFilters) && user.APIKeyRowFilters.length > 0;
}

/**
 * True when `user` is completely exempt from `MJ: Record Changes` target-entity and target-record
 * verification: System users always qualify; `Owner` users qualify ONLY when they carry neither
 * `APIKeyRowFilters` nor `targetWithinActor` impersonation restrictions (`F-28`).
 */
export function IsRecordChangeReadSecurityExemptUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    if (IsProtectedHookSystemUser(user)) {
        return true;
    }
    if (UserCarriesSessionRowRestrictions(user)) {
        return false;
    }
    return IsProtectedHookExemptUser(user, true);
}

function hasMatchingApiKeyReadRowFilter(entity: EntityInfo, user: UserInfo): boolean {
    const bindings = user.APIKeyRowFilters;
    if (!Array.isArray(bindings) || bindings.length === 0) {
        return false;
    }
    return bindings.some(
        (binding) =>
            binding.PermissionType === EntityPermissionType.Read &&
            Boolean(binding.EntityID && entity.ID && UUIDsEqual(binding.EntityID, entity.ID)),
    );
}

/**
 * True when `targetEntity` (or any IS-A ancestor) has row-level visibility restrictions for
 * `contextUser` — declarative RLS, effective session row filters (`APIKeyRowFilters`,
 * `targetWithinActor` impersonation), a `PostRunView` security hook, a single-record read checker,
 * or a hardcoded ACL gate (`F-28`).
 */
export function TargetEntityRequiresRowVerification(
    targetEntity: EntityInfo,
    contextUser: UserInfo,
    hasConfiguredPermissions: boolean,
): boolean {
    if (contextUser.ImpersonationContext?.ScopeMode === 'targetWithinActor') {
        return true;
    }
    let cursor: EntityInfo | null = targetEntity;
    while (cursor) {
        if (IsPostRunViewProtectedEntity(cursor.Name)) {
            return true;
        }
        if (GetEntitySingleRecordReadChecker(cursor.Name) !== null) {
            return true;
        }
        if (IsHardcodedRowRestrictedEntity(cursor.Name)) {
            return true;
        }
        if (hasMatchingApiKeyReadRowFilter(cursor, contextUser)) {
            return true;
        }
        if (
            hasConfiguredPermissions &&
            !cursor.UserExemptFromRowLevelSecurity(contextUser, EntityPermissionType.Read)
        ) {
            return true;
        }
        if (
            typeof cursor.GetEffectiveRowFilterWhereClause === 'function' &&
            Boolean(cursor.GetEffectiveRowFilterWhereClause(contextUser, EntityPermissionType.Read, '')?.trim())
        ) {
            return true;
        }
        cursor = cursor.ParentEntityInfo ?? null;
    }
    return false;
}

/**
 * Builds an unforgeable SQL predicate for `PreRunView` restricting `MJ: Record Changes` queries
 * from non-exempt callers to `EntityID`s on which the caller holds `CanRead`. Returns `null` when
 * no pushdown is needed, or `'1 = 0'` when the caller cannot read any target entity (or explicitly
 * filtered to an unreadable `EntityID`).
 */
export function BuildRecordChangeEntityPermissionSqlPredicate(
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): string | null {
    if (IsRecordChangeReadSecurityExemptUser(contextUser) || !ProviderHasConfiguredPermissions(provider)) {
        return null;
    }

    const filteredEntityId = ExtractSingleUuidFieldFromFilter(params.ExtraFilter, 'EntityID');
    if (filteredEntityId) {
        const target = provider.EntityByID(filteredEntityId);
        if (!target || !CanUserReadRecordChangeTargetEntity(target, contextUser, true)) {
            return '1 = 0';
        }
        return null;
    }

    const readableIds: string[] = [];
    const unreadableIds: string[] = [];
    for (const ent of SafeGetProviderEntities(provider)) {
        if (CanUserReadRecordChangeTargetEntity(ent, contextUser, true)) {
            readableIds.push(ent.ID);
        } else {
            unreadableIds.push(ent.ID);
        }
    }

    if (unreadableIds.length === 0) {
        return null;
    }
    if (readableIds.length === 0) {
        return '1 = 0';
    }

    const entityIdCol = QuoteSqlColumnForProvider(provider, 'EntityID');
    if (readableIds.length <= unreadableIds.length) {
        const list = readableIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        return `${entityIdCol} IN (${list})`;
    }
    const list = unreadableIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    return `(${entityIdCol} IS NOT NULL AND ${entityIdCol} NOT IN (${list}))`;
}

/**
 * True when a `MJ: Record Changes` query explicitly targets a single entity whose rows require
 * zero row-level verification for `contextUser` (readable, unfiltered, non-graph, non-hooked).
 */
export function IsFastPathSingleUnrestrictedEntityQuery(
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    graphScopedEntityIds: UUIDSet,
): boolean {
    const filteredEntityId = ExtractSingleUuidFieldFromFilter(params.ExtraFilter, 'EntityID');
    if (!filteredEntityId) {
        return false;
    }
    const target = provider.EntityByID(filteredEntityId);
    if (!target) {
        return false;
    }
    if (graphScopedEntityIds.Has(target.ID)) {
        return false;
    }
    const hasPerms = ProviderHasConfiguredPermissions(provider);
    if (!CanUserReadRecordChangeTargetEntity(target, contextUser, hasPerms)) {
        return false;
    }
    return !TargetEntityRequiresRowVerification(target, contextUser, hasPerms);
}

/**
 * Evaluates target-entity `CanRead` and target-record visibility for a batch of `MJ: Record Changes`
 * rows and returns the set of row indices that MUST be dropped for `contextUser`.
 *
 * Rows belonging to `graphScopedEntityIds` still enforce target-entity `CanRead` here, while their
 * graph-level visibility/redaction is left to `GraphRecordChangesReadSecurityHook`.
 */
export async function EvaluateRecordChangeTargetAccess(
    rows: readonly unknown[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    graphScopedEntityIds?: UUIDSet,
): Promise<Set<number>> {
    const denied = new Set<number>();
    if (rows.length === 0 || IsRecordChangeReadSecurityExemptUser(contextUser)) {
        return denied;
    }

    const hasPerms = ProviderHasConfiguredPermissions(provider);
    const pendingByEntityId = new UUIDMap<PendingEntityBatch>();

    for (let idx = 0; idx < rows.length; idx++) {
        classifyRecordChangeRow(
            rows[idx],
            idx,
            contextUser,
            provider,
            hasPerms,
            graphScopedEntityIds,
            denied,
            pendingByEntityId,
        );
    }

    if (pendingByEntityId.Size === 0) {
        return denied;
    }

    await verifyPendingTargetRecords(pendingByEntityId, contextUser, provider, denied);
    return denied;
}

function classifyRecordChangeRow(
    row: unknown,
    idx: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    hasPerms: boolean,
    graphScopedEntityIds: UUIDSet | undefined,
    denied: Set<number>,
    pendingByEntityId: UUIDMap<PendingEntityBatch>,
): void {
    const rawEntityId = ReadRecordChangeRowField(row, 'EntityID');
    const entityId = typeof rawEntityId === 'string' ? rawEntityId.trim() : '';
    if (!entityId) {
        denied.add(idx);
        return;
    }

    const targetEntity = provider.EntityByID(entityId);
    if (!targetEntity) {
        denied.add(idx);
        return;
    }

    if (!CanUserReadRecordChangeTargetEntity(targetEntity, contextUser, hasPerms)) {
        denied.add(idx);
        return;
    }

    // Graph-scoped entities carry specialized redaction & deleted-record graph-ACL rules
    // evaluated by GraphRecordChangesReadSecurityHook.
    if (graphScopedEntityIds?.Has(targetEntity.ID)) {
        return;
    }

    if (!TargetEntityRequiresRowVerification(targetEntity, contextUser, hasPerms)) {
        return;
    }

    const rawRecordId = ReadRecordChangeRowField(row, 'RecordID');
    const parsed = parseAndValidateTargetKey(
        targetEntity,
        typeof rawRecordId === 'string' ? rawRecordId : null,
    );
    if (!parsed) {
        denied.add(idx);
        return;
    }

    let batch = pendingByEntityId.Get(targetEntity.ID);
    if (!batch) {
        batch = { Entity: targetEntity, UniqueKeys: new Map<string, CompositeKey>(), Rows: [] };
        pendingByEntityId.Set(targetEntity.ID, batch);
    }
    if (!batch.UniqueKeys.has(parsed.NormalizedKey)) {
        batch.UniqueKeys.set(parsed.NormalizedKey, parsed.Key);
    }
    batch.Rows.push({ RowIndex: idx, NormalizedKey: parsed.NormalizedKey });
}

async function verifyPendingTargetRecords(
    pendingByEntityId: UUIDMap<PendingEntityBatch>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    denied: Set<number>,
): Promise<void> {
    const batchParams: RunViewParams[] = [];
    const chunkMeta: VerificationChunkMeta[] = [];

    for (const [, batch] of pendingByEntityId) {
        const pkFields = batch.Entity.PrimaryKeys.map((pk) => pk.Name);
        const allKeys = Array.from(batch.UniqueKeys.values());
        for (let offset = 0; offset < allKeys.length; offset += RECORD_CHANGE_TARGET_VERIFY_CHUNK_SIZE) {
            const keyChunk = allKeys.slice(offset, offset + RECORD_CHANGE_TARGET_VERIFY_CHUNK_SIZE);
            const filter = buildTargetKeyFilter(batch.Entity, keyChunk, provider);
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
        failClosedAllPending(pendingByEntityId, denied);
        return;
    }

    const visibleKeysByEntityId = new UUIDMap<Set<string>>();
    try {
        const results = await RunView.FromMetadataProvider(provider).RunViews<Record<string, unknown>>(
            batchParams,
            contextUser,
        );
        if (!Array.isArray(results) || results.length !== batchParams.length) {
            LogError(
                `RecordChangesReadSecurityHook: target verification RunViews length mismatch ` +
                `(expected ${batchParams.length}, got ${Array.isArray(results) ? results.length : 0}); failing closed.`,
            );
            failClosedAllPending(pendingByEntityId, denied);
            return;
        }
        collectVisibleKeysFromResults(results, chunkMeta, visibleKeysByEntityId);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`RecordChangesReadSecurityHook: target verification RunViews failed; failing closed: ${msg}`);
        failClosedAllPending(pendingByEntityId, denied);
        return;
    }

    for (const [, batch] of pendingByEntityId) {
        const visibleKeys = visibleKeysByEntityId.Get(batch.Entity.ID);
        for (const pendingRow of batch.Rows) {
            if (!visibleKeys || !visibleKeys.has(pendingRow.NormalizedKey)) {
                denied.add(pendingRow.RowIndex);
            }
        }
    }
}

function collectVisibleKeysFromResults(
    results: ReadonlyArray<{ Success?: boolean; ErrorMessage?: string; Results?: Record<string, unknown>[] }>,
    chunkMeta: readonly VerificationChunkMeta[],
    visibleKeysByEntityId: UUIDMap<Set<string>>,
): void {
    for (let i = 0; i < results.length; i++) {
        const res = results[i];
        const meta = chunkMeta[i];
        if (!res?.Success || !Array.isArray(res.Results)) {
            LogError(
                `RecordChangesReadSecurityHook: target verification failed for '${meta.Entity.Name}'; ` +
                `failing closed for chunk: ${res?.ErrorMessage ?? 'unknown error'}`,
            );
            continue;
        }
        let visibleSet = visibleKeysByEntityId.Get(meta.EntityId);
        if (!visibleSet) {
            visibleSet = new Set<string>();
            visibleKeysByEntityId.Set(meta.EntityId, visibleSet);
        }
        for (const row of res.Results) {
            const normalized = normalizeKeyFromRow(meta.Entity, row);
            if (normalized) {
                visibleSet.add(normalized);
            }
        }
    }
}

function failClosedAllPending(
    pendingByEntityId: UUIDMap<PendingEntityBatch>,
    denied: Set<number>,
): void {
    for (const [, batch] of pendingByEntityId) {
        for (const pendingRow of batch.Rows) {
            denied.add(pendingRow.RowIndex);
        }
    }
}

function parseAndValidateTargetKey(
    targetEntity: EntityInfo,
    rawRecordId: string | null | undefined,
): ParsedTargetKey | null {
    const trimmed = typeof rawRecordId === 'string' ? rawRecordId.trim() : '';
    const pks = targetEntity.PrimaryKeys;
    if (trimmed.length === 0 || !Array.isArray(pks) || pks.length === 0) {
        return null;
    }

    let key: CompositeKey;
    try {
        key = CompositeKey.FromURLSegment(targetEntity, trimmed);
    } catch {
        return null;
    }

    if (!key.KeyValuePairs || key.KeyValuePairs.length !== pks.length) {
        return null;
    }

    const parts: string[] = [];
    for (const pk of pks) {
        const kv = key.KeyValuePairs.find(
            (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase(),
        );
        if (!kv || kv.Value === null || kv.Value === undefined) {
            return null;
        }
        const strVal = String(kv.Value).trim();
        if (strVal.length === 0 || !isValidPrimaryKeyValue(pk, strVal)) {
            return null;
        }
        parts.push(strVal.toLowerCase());
    }

    return { Key: key, NormalizedKey: parts.join('\u0000') };
}

function isValidPrimaryKeyValue(pk: EntityFieldInfo, value: string): boolean {
    const sqlType = (pk.Type ?? '').trim().toLowerCase();
    if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') {
        return IsValidUUID(value);
    }
    if (pk.TSType === EntityFieldTSType.Number) {
        return /^-?\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value));
    }
    return true;
}

function normalizeKeyFromRow(targetEntity: EntityInfo, row: Record<string, unknown>): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    let key: CompositeKey;
    try {
        key = CompositeKey.FromEntityRecord(targetEntity, row);
    } catch {
        return null;
    }
    const parts: string[] = [];
    for (const pk of targetEntity.PrimaryKeys) {
        const kv = key.KeyValuePairs.find(
            (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase(),
        );
        if (!kv || kv.Value === null || kv.Value === undefined) {
            return null;
        }
        const strVal = String(kv.Value).trim();
        if (strVal.length === 0) {
            return null;
        }
        parts.push(strVal.toLowerCase());
    }
    return parts.join('\u0000');
}

function formatPrimaryKeySqlLiteral(pk: EntityFieldInfo, value: unknown): string | null {
    const strVal = value != null ? String(value).trim() : '';
    if (strVal.length === 0 || !isValidPrimaryKeyValue(pk, strVal)) {
        return null;
    }
    if (pk.TSType === EntityFieldTSType.Number) {
        return strVal;
    }
    return `'${EscapeSQLString(strVal)}'`;
}

function buildTargetKeyFilter(
    targetEntity: EntityInfo,
    keys: readonly CompositeKey[],
    provider: IMetadataProvider,
): string | null {
    if (keys.length === 0 || targetEntity.PrimaryKeys.length === 0) {
        return null;
    }

    if (targetEntity.PrimaryKeys.length === 1) {
        const pk = targetEntity.FirstPrimaryKey; // first-pk-ok: single-column PK branch (PrimaryKeys.length === 1)
        const col = QuoteSqlColumnForProvider(provider, pk.Name);
        const literals: string[] = [];
        for (const key of keys) {
            const lit = formatPrimaryKeySqlLiteral(pk, key.KeyValuePairs[0]?.Value);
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
        for (const pk of targetEntity.PrimaryKeys) {
            const kv = key.KeyValuePairs.find(
                (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase(),
            );
            const lit = formatPrimaryKeySqlLiteral(pk, kv?.Value);
            if (!lit) {
                valid = false;
                break;
            }
            conjuncts.push(`${QuoteSqlColumnForProvider(provider, pk.Name)} = ${lit}`);
        }
        if (valid && conjuncts.length > 0) {
            clauses.push(`(${conjuncts.join(' AND ')})`);
        }
    }
    return clauses.length > 0 ? `(${clauses.join(' OR ')})` : null;
}

const ORIGINAL_UNREDACTED_FIELDS_MAP = new WeakMap<BaseEntity, Map<string, unknown>>();

/**
 * Returns the original unredacted database field values captured before direct `InnerLoad`
 * redaction/FLS projection so `MJRecordChangeEntityServer.Save` can preserve stored audit payloads
 * under full-row updates (`DeltaUpdates = false` / `IgnoreDirtyState = true`) without leaking them.
 */
export function GetPreservedOriginalRecordChangeFields(
    entity: BaseEntity,
): ReadonlyMap<string, unknown> | undefined {
    return ORIGINAL_UNREDACTED_FIELDS_MAP.get(entity);
}

/** Clears any preserved original unredacted field snapshot associated with `entity`. */
export function ClearPreservedOriginalRecordChangeFields(entity: BaseEntity): void {
    ORIGINAL_UNREDACTED_FIELDS_MAP.delete(entity);
}

function snapshotMutableEntityFields(entity: BaseEntity): Map<string, unknown> {
    const snapshot = new Map<string, unknown>();
    if (Array.isArray(entity.Fields)) {
        for (const field of entity.Fields) {
            snapshot.set(field.Name, field.Value);
        }
    }
    return snapshot;
}

function recordModifiedOriginalFields(
    entity: BaseEntity,
    beforeSnapshot: ReadonlyMap<string, unknown>,
): void {
    if (!Array.isArray(entity.Fields) || beforeSnapshot.size === 0) {
        return;
    }
    const preserved = new Map<string, unknown>();
    for (const field of entity.Fields) {
        if (beforeSnapshot.has(field.Name)) {
            const orig = beforeSnapshot.get(field.Name);
            if (orig !== field.Value) {
                preserved.set(field.Name, orig);
            }
        }
    }
    if (preserved.size > 0) {
        ORIGINAL_UNREDACTED_FIELDS_MAP.set(entity, preserved);
    } else {
        ORIGINAL_UNREDACTED_FIELDS_MAP.delete(entity);
    }
}

/**
 * Direct-load (`InnerLoad`) read security enforcement for `MJRecordChangeEntityServer`.
 * Enforces blind-review exclusion, universal target-entity `CanRead` + target-record RLS
 * verification, graph-scoped visibility/redaction, and target-entity FLS payload projection.
 */
export async function EnforceRecordChangeDirectLoadVisibility(
    entity: BaseEntity,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<boolean> {
    ClearPreservedOriginalRecordChangeFields(entity);
    const resolvedProvider = ResolveProtectedHookProvider(provider, contextUser);
    if (!resolvedProvider) {
        LogError('RecordChangesReadSecurityHook: direct InnerLoad could not resolve a metadata provider; failing closed.');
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

    // Blind-review exclusion applies to ALL non-system callers (including Owner).
    const blindFiltered = FilterBlindReviewRecordChangeRows([entity], contextUser, resolvedProvider);
    if (blindFiltered.RemovedCount > 0) {
        entity.NewRecord();
        return false;
    }

    // Server-only hidden fields (e.g. MJ: Pages.PasswordHash) are ALWAYS scrubbed from
    // Record Change entities on direct load — even for Owner/System callers.
    if (HasAnyRegisteredServerOnlyFields()) {
        applyRecordChangeFieldSecurityToEntity(entity, contextUser, resolvedProvider, true);
    }

    if (IsRecordChangeReadSecurityExemptUser(contextUser)) {
        return true;
    }

    try {
        const graphIds = registeredGraphEntityIdProvider?.(resolvedProvider) ?? new UUIDSet();
        const denied = await EvaluateRecordChangeTargetAccess([entity], contextUser, resolvedProvider, graphIds);
        if (denied.has(0)) {
            entity.NewRecord();
            return false;
        }

        const beforeRedaction = snapshotMutableEntityFields(entity);

        const rawEntityId = ReadRecordChangeRowField(entity, 'EntityID');
        const entityId = typeof rawEntityId === 'string' ? rawEntityId.trim() : '';
        if (entityId && graphIds.Has(entityId) && registeredGraphSingleRowEvaluator) {
            const outcome = await registeredGraphSingleRowEvaluator(entity, contextUser, resolvedProvider);
            if (outcome === 'Deny') {
                entity.NewRecord();
                return false;
            }
            if (outcome === 'Redact') {
                RedactRecordChangeRowByAllowList(entity);
            } else if (outcome === 'StripParent') {
                StripParentNameFromRecordChangePayload(entity);
            } else if (outcome === 'StripAppliedConcept') {
                StripAppliedGraphConceptFromRecordChangePayload(entity);
            }
        }

        applyRecordChangeFieldSecurityToEntity(entity, contextUser, resolvedProvider);
        recordModifiedOriginalFields(entity, beforeRedaction);
        return true;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`RecordChangesReadSecurityHook: direct InnerLoad visibility check failed; failing closed: ${msg}`);
        entity.NewRecord();
        return false;
    }
}

/**
 * Applies `RecordChangeFieldSecurityProjector` to a loaded `MJ: Record Changes` entity instance
 * so direct `InnerLoad` respects target-entity field-level security denials identically to `RunView`.
 */
function applyRecordChangeFieldSecurityToEntity(
    entity: BaseEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    forceForServerOnlyFields: boolean = false,
): void {
    const projector = new RecordChangeFieldSecurityProjector(provider, contextUser);
    if (!forceForServerOnlyFields && !projector.CallerCarriesAnyDenial() && !HasAnyRegisteredServerOnlyFields()) {
        return;
    }
    const snapshot: Record<string, unknown> = {
        EntityID: ReadRecordChangeRowField(entity, 'EntityID'),
        ChangesJSON: ReadRecordChangeRowField(entity, 'ChangesJSON'),
        FullRecordJSON: ReadRecordChangeRowField(entity, 'FullRecordJSON'),
        ChangesDescription: entity.GetFieldByName(RecordChangeProsePayloadField)?.Value,
    };
    const projected = projector.ProjectRow(snapshot);
    if (projected === snapshot) {
        return;
    }
    const payloadColumns: readonly string[] = [...RecordChangeJSONPayloadFields, RecordChangeProsePayloadField];
    for (const colName of payloadColumns) {
        const field = entity.GetFieldByName(colName);
        if (!field) {
            continue;
        }
        const nextVal = Object.prototype.hasOwnProperty.call(projected, colName) ? projected[colName] : null;
        if (field.Value !== nextVal) {
            field.Value = nextVal;
            field.ResetOldValue();
        }
    }
}

/**
 * Scrubs always-hidden server-only fields (such as `MJ: Pages.PasswordHash`) from a single
 * `MJ: Record Changes` row in place so single-record GraphQL resolvers (`ResolverBase`) never
 * emit unredacted secrets even for exempt callers.
 */
function scrubAlwaysHiddenFieldsFromRecordChangeRowInPlace(
    record: Record<string, unknown>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): void {
    if (!HasAnyRegisteredServerOnlyFields()) {
        return;
    }
    const projector = new RecordChangeFieldSecurityProjector(provider, contextUser);
    const projected = projector.ProjectRow(record);
    if (projected === record) {
        return;
    }
    const payloadColumns: readonly string[] = [...RecordChangeJSONPayloadFields, RecordChangeProsePayloadField];
    for (const colName of payloadColumns) {
        if (!Object.prototype.hasOwnProperty.call(record, colName)) {
            continue;
        }
        record[colName] = Object.prototype.hasOwnProperty.call(projected, colName) ? projected[colName] : null;
    }
}

/**
 * Single-record read checker for GraphQL `MJRecordChange(ID)` (`ResolverBase.canMapEntityRecordForUser`).
 * Fails closed whenever the target entity is unreadable, the target record is hidden by RLS/hooks,
 * the row belongs to a blind-review entity, or a graph-scoped row requires denial/redaction.
 */
export async function CheckSingleRecordChangeReadAccess(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    _entityName: string,
    record: Record<string, unknown>,
): Promise<boolean> {
    const blindFiltered = FilterBlindReviewRecordChangeRows([record], contextUser, provider);
    if (blindFiltered.RemovedCount > 0) {
        return false;
    }
    scrubAlwaysHiddenFieldsFromRecordChangeRowInPlace(record, contextUser, provider);
    if (IsRecordChangeReadSecurityExemptUser(contextUser)) {
        return true;
    }
    const graphIds = registeredGraphEntityIdProvider?.(provider) ?? new UUIDSet();
    const denied = await EvaluateRecordChangeTargetAccess([record], contextUser, provider, graphIds);
    if (denied.has(0)) {
        return false;
    }
    const rawEntityId = ReadRecordChangeRowField(record, 'EntityID');
    const entityId = typeof rawEntityId === 'string' ? rawEntityId.trim() : '';
    if (entityId && graphIds.Has(entityId) && registeredGraphSingleRowEvaluator) {
        const outcome = await registeredGraphSingleRowEvaluator(record, contextUser, provider);
        // Single-record boolean checker cannot transform/redact a row in place, so fail closed unless Allow.
        return outcome === 'Allow';
    }
    return true;
}

/** Registers the single-record read checker for `MJ: Record Changes`. Idempotent. */
export function EnsureRecordChangeSingleRecordReadCheckerRegistered(): void {
    RegisterEntitySingleRecordReadChecker(RECORD_CHANGES_ENTITY_NAME, CheckSingleRecordChangeReadAccess);
}

EnsureRecordChangeSingleRecordReadCheckerRegistered();
