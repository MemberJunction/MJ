/**
 * @fileoverview Server-side entity guard, delete cleanup helper, and `PreRunView`/`PostRunView`/
 * `InnerLoad`/single-record read-security hooks for `MJ: Graph Contradiction Sweep Verdicts`
 * (Decision Q5 / A55 / A69 / Finding 1215).
 *
 * Security & data-integrity guarantees:
 * 1. System-only writes: `AllowCreateAPI = 0`, `AllowUpdateAPI = 0`, `AllowDeleteAPI = 0`.
 *    `MJGraphContradictionSweepVerdictEntityServer` refuses client CRUD (`IsInDirectClientCrud()`)
 *    and non-system writes outside an active `ServerEngine` scope for
 *    {@link GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION}.
 * 2. Canonical UUID pair invariant: `NormalizeUUID(ConceptAID) < NormalizeUUID(ConceptBID)`,
 *    non-empty SHA-256 fingerprints (`<= 64` chars), valid `Verdict`, and finite `Confidence` in `[0, 1]`.
 * 3. Concept delete cleanup: `DeleteContradictionSweepVerdictsForConcept` deletes verdict rows
 *    referencing a deleted concept inside the concept's delete transaction before `super.Delete()`
 *    so `NO ACTION` foreign keys never block concept deletion.
 * 4. Read security (`verdictsHooks` + single-record checker): enforces per-graph `Read`
 *    (honoring direct user `None` deny; Owners exempt), drops rows where either endpoint concept
 *    resolves absent/`Hidden`, and redacts `ConceptA`/`ConceptB` display names (with
 *    `NeutralGraphNodeLabel`) + clears `PromptRunID`/`PromptRun` when an endpoint is `Redacted`
 *    or when the caller cannot read `PromptRunID` in `MJ: AI Prompt Runs` (also dropping `Redacted`
 *    rows on unsafe filters/sorts/search probes to prevent existence oracles).
 *
 * @module @memberjunction/core-entities-server
 */

import { randomUUID } from 'node:crypto';
import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    DatabaseProviderBase,
    EntityPermissionType,
    EntitySaveOptions,
    FormatVisibilityNodeKey,
    LogError,
    RegisterEntitySingleRecordReadChecker,
    ResolveVisibility,
    RunView,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    CONTRADICTION_SWEEP_VERDICTS_ENTITY,
    GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION,
    GraphEngine,
    GraphPermissionProvider,
    LoadCoreVisibilityRules,
    MJGraphContradictionSweepVerdictEntity,
    NeutralGraphNodeLabel,
} from '@memberjunction/core-entities';
import {
    BlankFieldsOnProtectedRow,
    CreateProtectedEntityReadHooks,
    IsProtectedHookExemptUser,
    IsProtectedHookSystemUser,
    QuoteSqlColumnForProvider,
    type ProtectedRowDecision,
    ReadProtectedRowStringField,
} from './ProtectedEntityReadHookHelper';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';
const AI_PROMPT_RUNS_ENTITY = 'MJ: AI Prompt Runs';
const MAX_CONCEPT_FINGERPRINT_LENGTH = 64; // Matches NVARCHAR(64) / VARCHAR(64) SHA-256 hex digest column width

const VALID_VERDICT_VALUES: ReadonlySet<MJGraphContradictionSweepVerdictEntity['Verdict']> = new Set([
    'Consistent',
    'Contradicts',
    'Unrelated',
]);

const VERDICT_SAFE_ALLOWED_FIELDS = new Set<string>([
    'id',
    'graphid',
    'conceptaid',
    'conceptbid',
    'verdict',
    'confidence',
    'lastevaluatedat',
    '__mj_createdat',
    '__mj_updatedat',
]);

const UUID_LITERAL_PATTERN = "'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'";
const SAFE_VERDICT_FILTER_RE = new RegExp(
    `^(?:\\[?(?:ID|GraphID|ConceptAID|ConceptBID)\\]?\\s*=\\s*${UUID_LITERAL_PATTERN}|\\[?(?:ID|GraphID|ConceptAID|ConceptBID)\\]?\\s+IN\\s*\\(\\s*${UUID_LITERAL_PATTERN}(?:\\s*,\\s*${UUID_LITERAL_PATTERN})*\\s*\\))$`,
    'i',
);
const SAFE_VERDICT_ORDER_BY_RE = /^\[?([A-Za-z_][A-Za-z0-9_]*)\]?(?:\s+(?:ASC|DESC))?$/i;

export const GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE =
    'Access denied: MJ: Graph Contradiction Sweep Verdicts is system-written only and cannot be created, updated, or deleted by client callers (Decision Q5 / A55).';

export const GRAPH_CONTRADICTION_SWEEP_VERDICT_PAIR_ORDER_MESSAGE =
    'ConceptAID and ConceptBID must be distinct valid UUIDs ordered canonically (NormalizeUUID(ConceptAID) < NormalizeUUID(ConceptBID)).';

function isMetadataProviderLike(value: unknown): value is IMetadataProvider {
    return Boolean(value && typeof value === 'object' && 'ProviderType' in value && 'EntityByName' in value);
}

function isSystemWriteAuthorized(contextUser: UserInfo | undefined): boolean {
    if (ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
        return false;
    }
    if (contextUser && IsProtectedHookSystemUser(contextUser)) {
        return true;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION],
        CONTRADICTION_SWEEP_VERDICTS_ENTITY,
    );
    return Boolean(frame && frame.source === 'ServerEngine');
}

function buildRefusedResult(
    entity: BaseEntity,
    operation: 'create' | 'update' | 'delete',
    message: string,
): false {
    const res = new BaseEntityResult();
    res.Success = false;
    res.Message = message;
    res.Type = operation;
    res.StartedAt = new Date();
    res.EndedAt = new Date();
    entity.ResultHistory.push(res);
    return false;
}

type SqlParamValue = string | number | boolean | Date | null;

function normalizeSqlValue(value: unknown): SqlParamValue {
    if (value === null || value === undefined) {
        return null;
    }
    if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        value instanceof Date
    ) {
        return value;
    }
    return JSON.stringify(value);
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

async function saveVerdictEntityDirectly(
    entity: MJGraphContradictionSweepVerdictEntity,
    dbProvider: DatabaseProviderBase,
    options?: EntitySaveOptions,
): Promise<boolean> {
    const isNew = !entity.IsSaved;
    const res = new BaseEntityResult();
    res.Type = isNew ? 'create' : 'update';
    res.StartedAt = new Date();

    try {
        const syncValidation = entity.Validate();
        if (!syncValidation.Success) {
            res.Success = false;
            res.EndedAt = new Date();
            res.Errors.push(...syncValidation.Errors);
            res.Message = syncValidation.Errors.map((e) => e.Message).join('; ') || 'Synchronous validation failed.';
            entity.ResultHistory.push(res);
            return false;
        }
        if (!options?.SkipAsyncValidation) {
            const validation = await entity.ValidateAsync();
            if (!validation.Success) {
                res.Success = false;
                res.EndedAt = new Date();
                res.Errors.push(...validation.Errors);
                res.Message = validation.Errors.map((e) => e.Message).join('; ') || 'Validation failed.';
                entity.ResultHistory.push(res);
                return false;
            }
        }

        const entityInfo = entity.EntityInfo;
        const schema = dbProvider.ConfigData.MJCoreSchemaName || '__mj';
        const tableRef = dbProvider.QuoteSchemaAndView(schema, entityInfo.BaseTable);
        const viewRef = dbProvider.QuoteSchemaAndView(schema, entityInfo.BaseView);
        const colId = dbProvider.QuoteIdentifier('ID');
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(dbProvider)) ?? entity.ContextCurrentUser;

        const idField = entity.Fields.find((f) => f.Name === 'ID');
        let recordId = typeof idField?.Value === 'string' && IsValidUUID(idField.Value)
            ? idField.Value.trim()
            : '';
        if (isNew && !recordId) {
            recordId = randomUUID();
            if (idField) {
                idField.Value = recordId;
            }
        }
        if (!recordId) {
            throw new Error(`Cannot save ${entityInfo.Name} without a valid UUID ID.`);
        }

        if (isNew) {
            const cols: string[] = [];
            const placeholders: string[] = [];
            const params: SqlParamValue[] = [];
            for (const field of entity.Fields) {
                const info = field.EntityFieldInfo;
                if (info.IsVirtual || info.AutoIncrement || info.Name.startsWith('__mj_')) {
                    continue;
                }
                if (info.Name === 'ID') {
                    cols.push(colId);
                    placeholders.push(dbProvider.BuildParameterPlaceholder(params.length));
                    params.push(recordId);
                    continue;
                }
                const val = field.Value;
                if (val === undefined) {
                    continue;
                }
                if (val === null && !info.AllowsNull && info.DefaultValue) {
                    continue;
                }
                cols.push(dbProvider.QuoteIdentifier(info.Name));
                placeholders.push(dbProvider.BuildParameterPlaceholder(params.length));
                params.push(normalizeSqlValue(val));
            }
            const sql = `INSERT INTO ${tableRef} (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`;
            await dbProvider.ExecuteSQL(sql, params, { isMutation: true }, systemUser);
        } else {
            const setClauses: string[] = [];
            const params: SqlParamValue[] = [];
            for (const field of entity.Fields) {
                const info = field.EntityFieldInfo;
                if (info.IsVirtual || info.IsPrimaryKey || info.ReadOnly || info.Name.startsWith('__mj_')) {
                    continue;
                }
                if (!field.Dirty) {
                    continue;
                }
                setClauses.push(`${dbProvider.QuoteIdentifier(info.Name)} = ${dbProvider.BuildParameterPlaceholder(params.length)}`);
                params.push(normalizeSqlValue(field.Value));
            }
            if (setClauses.length > 0) {
                const wherePlaceholder = dbProvider.BuildParameterPlaceholder(params.length);
                params.push(recordId);
                const sql = `UPDATE ${tableRef} SET ${setClauses.join(', ')} WHERE ${colId} = ${wherePlaceholder}`;
                await dbProvider.ExecuteSQL(sql, params, { isMutation: true }, systemUser);
            }
        }

        const readSql = `SELECT * FROM ${viewRef} WHERE ${colId} = ${dbProvider.BuildParameterPlaceholder(0)}`;
        const rows = await dbProvider.ExecuteSQL<Record<string, unknown>>(
            readSql,
            [recordId],
            { isMutation: false },
            systemUser,
        );
        if (Array.isArray(rows) && rows.length > 0 && isRecordObject(rows[0])) {
            await entity.LoadFromData(rows[0]);
        }

        res.Success = true;
        res.EndedAt = new Date();
        entity.ResultHistory.push(res);
        return true;
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        res.Success = false;
        res.EndedAt = new Date();
        res.Message = message;
        entity.ResultHistory.push(res);
        return false;
    }
}

async function deleteVerdictEntityDirectly(
    entity: MJGraphContradictionSweepVerdictEntity,
    dbProvider: DatabaseProviderBase,
): Promise<boolean> {
    const res = new BaseEntityResult();
    res.Type = 'delete';
    res.StartedAt = new Date();

    try {
        const entityInfo = entity.EntityInfo;
        const schema = dbProvider.ConfigData.MJCoreSchemaName || '__mj';
        const tableRef = dbProvider.QuoteSchemaAndView(schema, entityInfo.BaseTable);
        const colId = dbProvider.QuoteIdentifier('ID');
        const idField = entity.Fields.find((f) => f.Name === 'ID');
        const recordId = typeof idField?.Value === 'string' ? idField.Value.trim() : '';
        if (!IsValidUUID(recordId)) {
            throw new Error(`Cannot delete ${entityInfo.Name} without a valid UUID ID.`);
        }
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(dbProvider)) ?? entity.ContextCurrentUser;
        const sql = `DELETE FROM ${tableRef} WHERE ${colId} = ${dbProvider.BuildParameterPlaceholder(0)}`;
        await dbProvider.ExecuteSQL(sql, [recordId], { isMutation: true }, systemUser);
        res.Success = true;
        res.EndedAt = new Date();
        entity.ResultHistory.push(res);
        return true;
    } catch (err: unknown) {
        res.Success = false;
        res.EndedAt = new Date();
        res.Message = err instanceof Error ? err.message : String(err);
        entity.ResultHistory.push(res);
        return false;
    }
}

/**
 * Deletes all `MJ: Graph Contradiction Sweep Verdicts` rows referencing `conceptId` as either
 * `ConceptAID` or `ConceptBID`. Called inside `MJGraphConceptEntityServer.Delete()`'s entity
 * transaction because `ConceptAID`/`ConceptBID` use `NO ACTION` foreign keys alongside
 * `GraphID ON DELETE CASCADE` to prevent SQL Server multiple-cascade-path errors.
 */
export async function DeleteContradictionSweepVerdictsForConcept(
    conceptId: string,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider,
): Promise<void> {
    const trimmed = conceptId?.trim() ?? '';
    if (!IsValidUUID(trimmed)) {
        return;
    }
    const entityInfo = provider.EntityByName?.(CONTRADICTION_SWEEP_VERDICTS_ENTITY);
    if (!entityInfo) {
        return;
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    if (!systemUser) {
        throw new Error(`Cannot delete contradiction sweep verdicts for concept '${trimmed}': no system user available.`);
    }

    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [CONTRADICTION_SWEEP_VERDICTS_ENTITY],
            userId: systemUser.ID,
        },
        async () => {
            if (provider instanceof DatabaseProviderBase) {
                const schema = entityInfo.SchemaName?.trim() || provider.ConfigData.MJCoreSchemaName || '__mj';
                const tableRef = provider.QuoteSchemaAndView(schema, entityInfo.BaseTable);
                const colA = provider.QuoteIdentifier('ConceptAID');
                const colB = provider.QuoteIdentifier('ConceptBID');
                const p0 = provider.BuildParameterPlaceholder(0);
                const p1 = provider.BuildParameterPlaceholder(1);
                const sql = `DELETE FROM ${tableRef} WHERE ${colA} = ${p0} OR ${colB} = ${p1}`;
                await provider.ExecuteSQL(sql, [trimmed, trimmed], { isMutation: true }, systemUser);
                return;
            }
            if ('RunView' in provider && typeof (provider as { RunView?: unknown }).RunView === 'function') {
                const escaped = EscapeSQLString(trimmed);
                const filter = `${QuoteSqlColumnForProvider(provider, 'ConceptAID')} = '${escaped}' OR ${QuoteSqlColumnForProvider(provider, 'ConceptBID')} = '${escaped}'`;
                const listParams: RunViewParams = {
                    EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
                    ExtraFilter: filter,
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                };
                verdictHooks.MarkInternalParams(listParams);
                const res = await RunView.FromMetadataProvider(provider).RunView<MJGraphContradictionSweepVerdictEntity>(
                    listParams,
                    systemUser,
                );
                if (!res.Success) {
                    throw new Error(`Failed loading verdicts referencing concept '${trimmed}': ${res.ErrorMessage ?? 'unknown error'}`);
                }
                for (const row of res.Results ?? []) {
                    if (!(await row.Delete())) {
                        throw new Error(`Failed deleting verdict '${row.ID}' for concept '${trimmed}': ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                }
            }
        },
    );
}

/**
 * Returns `true` when `params` filters, searches, views, or orders on non-structural fields
 * (such as virtual `ConceptA`, `ConceptB`, `PromptRun`, `PromptRunID`, or fingerprints) where
 * keeping `'Redacted'` rows would act as a SQL-side existence oracle.
 */
export function DoesVerdictQueryProbeRestrictedColumns(params: RunViewParams): boolean {
    if (!params) {
        return false;
    }
    if (typeof params.UserSearchString === 'string' && params.UserSearchString.trim().length > 0) {
        return true;
    }
    if (params.ViewID || params.ViewName || params.ViewEntity) {
        return true;
    }
    if (typeof params.ExtraFilter === 'string' && params.ExtraFilter.trim().length > 0) {
        if (!SAFE_VERDICT_FILTER_RE.test(params.ExtraFilter.trim())) {
            return true;
        }
    }
    if (typeof params.OrderBy === 'string' && params.OrderBy.trim().length > 0) {
        const clauses = params.OrderBy.split(',').map((s) => s.trim()).filter(Boolean);
        for (const clause of clauses) {
            const m = SAFE_VERDICT_ORDER_BY_RE.exec(clause);
            if (!m || !VERDICT_SAFE_ALLOWED_FIELDS.has(m[1].toLowerCase())) {
                return true;
            }
        }
    }
    return false;
}

/** Batch resolves per-graph `Read` for `candidateGraphIds` honoring direct `'None'` denies. */
async function resolveUserReadableGraphCheck(
    candidateGraphIds: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<(graphId: string) => Promise<boolean>> {
    const isInactive = !user?.ID || user.IsActive === false;
    if (isInactive) {
        return async () => false;
    }
    if (IsProtectedHookExemptUser(user, true)) {
        return async () => true;
    }
    const isAdminRole = GraphEngine.Instance.IsGraphAdminUser(user);
    if (!provider.EntityByName?.(GRAPH_PERMISSIONS_ENTITY)) {
        const cache = new UUIDMap<boolean>();
        return async (gid: string) => {
            const cached = cache.Get(gid);
            if (cached !== undefined) return cached;
            try {
                const allowed = await GraphEngine.Instance.CanUserReadGraph(user, gid, provider);
                cache.Set(gid, allowed);
                return allowed;
            } catch (err: unknown) {
                LogError(`GraphContradictionSweepVerdictGuards: CanUserReadGraph failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
                cache.Set(gid, false);
                return false;
            }
        };
    }

    const permProvider = new GraphPermissionProvider();
    if (isAdminRole) {
        const distinct = Array.from(new UUIDSet(candidateGraphIds.filter((id) => id.trim().length > 0)));
        if (distinct.length === 0) {
            return async () => true;
        }
        try {
            const denied = await permProvider.GetDirectUserDeniedGraphIds(user, distinct, provider);
            return async (gid: string) => !denied.Has(gid);
        } catch (err: unknown) {
            LogError(`GraphContradictionSweepVerdictGuards: admin deny check failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
            return async () => false;
        }
    }

    try {
        const resources = await permProvider.GetUserResources(user, 'Graphs', provider);
        const readable = new UUIDSet(resources.filter((r) => r.Actions.includes('Read')).map((r) => r.ResourceID));
        return async (gid: string) => readable.Has(gid);
    } catch (err: unknown) {
        LogError(`GraphContradictionSweepVerdictGuards: permission lookup failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
        return async () => false;
    }
}

/**
 * Resolves which `PromptRunID` values in `candidatePromptRunIds` are readable by `user`
 * (checking `EntityPermissionType.Read` + caller `RunView` honoring `MJ: AI Prompt Runs` RLS).
 */
export async function ResolveCallerReadablePromptRunIds(
    candidatePromptRunIds: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<{ readonly Exempt: boolean; readonly ReadableIds: UUIDSet }> {
    const unique = Array.from(new UUIDSet(candidatePromptRunIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return { Exempt: false, ReadableIds: new UUIDSet() };
    }
    const promptRunsEntity = provider.EntityByName?.(AI_PROMPT_RUNS_ENTITY);
    if (!promptRunsEntity) {
        return { Exempt: false, ReadableIds: new UUIDSet() };
    }
    const perms = promptRunsEntity.GetUserPermisions(user);
    if (!perms?.CanRead) {
        return { Exempt: false, ReadableIds: new UUIDSet() };
    }
    if (promptRunsEntity.UserExemptFromRowLevelSecurity(user, EntityPermissionType.Read)) {
        return { Exempt: true, ReadableIds: new UUIDSet(unique) };
    }
    const out = new UUIDSet();
    try {
        const params: RunViewParams = {
            EntityName: AI_PROMPT_RUNS_ENTITY,
            ExtraFilter: `${QuoteSqlColumnForProvider(provider, 'ID')} IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        };
        markInternal(params);
        const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(params, user);
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                if (row?.ID) {
                    out.Add(row.ID);
                }
            }
        }
    } catch (err: unknown) {
        LogError(`GraphContradictionSweepVerdictGuards: prompt run readability probe failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { Exempt: false, ReadableIds: out };
}

function replaceVirtualConceptNameOnRow(row: unknown, fieldName: 'ConceptA' | 'ConceptB', conceptId: string): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    const neutralLabel = NeutralGraphNodeLabel(GRAPH_CONCEPTS_ENTITY, conceptId);
    if (row instanceof BaseEntity) {
        const field = row.GetFieldByName(fieldName);
        if (field) {
            if (typeof field.ResetNeverSetFlag === 'function') {
                field.ResetNeverSetFlag();
            }
            field.Value = neutralLabel;
            field.ResetOldValue();
        }
        return row;
    }
    const rec = row as Record<string, unknown>;
    const key = Object.keys(rec).find((k) => k.trim().toLowerCase() === fieldName.toLowerCase());
    if (!key) {
        return row;
    }
    return { ...rec, [key]: neutralLabel };
}

function redactVerdictRow(
    row: unknown,
    conceptAId: string,
    conceptARedacted: boolean,
    conceptBId: string,
    conceptBRedacted: boolean,
    redactPromptRun: boolean,
): unknown {
    let working = row;
    if (conceptARedacted) {
        working = replaceVirtualConceptNameOnRow(working, 'ConceptA', conceptAId);
    }
    if (conceptBRedacted) {
        working = replaceVirtualConceptNameOnRow(working, 'ConceptB', conceptBId);
    }
    if (conceptARedacted || conceptBRedacted || redactPromptRun) {
        working = BlankFieldsOnProtectedRow(working, ['PromptRunID', 'PromptRun']);
    }
    return working;
}

async function evaluateVerdictRows(
    rows: readonly unknown[],
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<ProtectedRowDecision[]> {
    const entries = rows.map((row) => ({
        Row: row,
        GraphId: ReadProtectedRowStringField(row, 'GraphID'),
        ConceptAId: ReadProtectedRowStringField(row, 'ConceptAID'),
        ConceptBId: ReadProtectedRowStringField(row, 'ConceptBID'),
        PromptRunId: ReadProtectedRowStringField(row, 'PromptRunID'),
    }));

    const graphIds = entries.map((e) => e.GraphId).filter((id): id is string => Boolean(id));
    const canReadGraph = await resolveUserReadableGraphCheck(graphIds, contextUser, provider);

    const conceptIds = new UUIDSet();
    const promptRunIds = new UUIDSet();
    for (const entry of entries) {
        if (entry.ConceptAId) conceptIds.Add(entry.ConceptAId);
        if (entry.ConceptBId) conceptIds.Add(entry.ConceptBId);
        if (entry.PromptRunId) promptRunIds.Add(entry.PromptRunId);
    }

    const conceptEntity = provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY);
    if (!conceptEntity && conceptIds.Size > 0) {
        LogError('ContradictionSweepVerdictReadSecurityHook: MJ: Graph Concepts metadata missing; failing closed.');
        return rows.map(() => ({ Action: 'Drop' }));
    }

    LoadCoreVisibilityRules();
    const refs: VisibilityNodeRef[] = conceptEntity
        ? Array.from(conceptIds).map((id) => ({
              EntityName: GRAPH_CONCEPTS_ENTITY,
              EntityID: conceptEntity.ID,
              RecordID: id,
          }))
        : [];
    const [decisions, promptRunAccess] = await Promise.all([
        refs.length > 0
            ? ResolveVisibility(refs, contextUser, {
                  Provider: provider,
                  Caller: 'ContradictionSweepVerdictReadSecurityHook',
              })
            : Promise.resolve(new Map()),
        ResolveCallerReadablePromptRunIds(
            Array.from(promptRunIds),
            contextUser,
            provider,
            markInternal,
        ),
    ]);

    const outcomeOf = (id: string) =>
        conceptEntity
            ? decisions.get(
                  FormatVisibilityNodeKey(
                      { EntityName: GRAPH_CONCEPTS_ENTITY, EntityID: conceptEntity.ID, RecordID: id },
                      provider,
                  ),
              )?.Outcome
            : undefined;

    const probesRestricted = DoesVerdictQueryProbeRestrictedColumns(params);
    const results: ProtectedRowDecision[] = [];
    for (const entry of entries) {
        if (!entry.GraphId || !(await canReadGraph(entry.GraphId))) {
            results.push({ Action: 'Drop' });
            continue;
        }
        if (!entry.ConceptAId || !entry.ConceptBId) {
            results.push({ Action: 'Drop' });
            continue;
        }
        const outA = outcomeOf(entry.ConceptAId);
        const outB = outcomeOf(entry.ConceptBId);
        if (!outA || outA === 'Hidden' || !outB || outB === 'Hidden') {
            results.push({ Action: 'Drop' });
            continue;
        }
        const aRedacted = outA === 'Redacted';
        const bRedacted = outB === 'Redacted';
        const promptRunUnreadable = Boolean(
            entry.PromptRunId &&
                !promptRunAccess.Exempt &&
                !promptRunAccess.ReadableIds.Has(entry.PromptRunId),
        );
        if (probesRestricted && (aRedacted || bRedacted || promptRunUnreadable)) {
            results.push({ Action: 'Drop' });
            continue;
        }
        const transformed = redactVerdictRow(
            entry.Row,
            entry.ConceptAId,
            aRedacted,
            entry.ConceptBId,
            bRedacted,
            promptRunUnreadable,
        );
        results.push(transformed === entry.Row ? { Action: 'Keep' } : { Action: 'Transform', Row: transformed });
    }
    return results;
}

const verdictHooks = CreateProtectedEntityReadHooks({
    EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
    LogTag: 'ContradictionSweepVerdictReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => ['ID', 'GraphID', 'ConceptAID', 'ConceptBID', 'PromptRunID'],
    EvaluateRows: (rows, params, contextUser, provider) =>
        evaluateVerdictRows(rows, params, contextUser, provider, (p) => verdictHooks.MarkInternalParams(p)),
});

export const ContradictionSweepVerdictPreRunViewHook = verdictHooks.PreRunViewHook;
export const ContradictionSweepVerdictPostRunViewHook = verdictHooks.PostRunViewHook;
export const EnforceContradictionSweepVerdictDirectLoadVisibility = verdictHooks.EnforceDirectLoad;

/** Single-record GraphQL read visibility checker for `MJ: Graph Contradiction Sweep Verdicts`. */
export async function CheckSingleContradictionSweepVerdictRecordForUser(
    provider: IMetadataProvider,
    user: UserInfo,
    _entityName: string,
    record: Record<string, unknown>,
): Promise<boolean> {
    if (IsProtectedHookExemptUser(user, true)) {
        return true;
    }
    const decisions = await evaluateVerdictRows(
        [record],
        { EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY },
        user,
        provider,
        (p) => verdictHooks.MarkInternalParams(p),
    );
    const decision = decisions[0];
    if (!decision || decision.Action === 'Drop') {
        return false;
    }
    if (decision.Action === 'Transform' && decision.Row && typeof decision.Row === 'object') {
        const transformed = decision.Row as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (key in transformed) {
                record[key] = transformed[key];
            }
        }
    }
    return true;
}

@RegisterClass(BaseEntity, CONTRADICTION_SWEEP_VERDICTS_ENTITY)
export class MJGraphContradictionSweepVerdictEntityServer extends MJGraphContradictionSweepVerdictEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Read) {
            return super.CheckPermissions(type, throwError);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType === 'Database' && isSystemWriteAuthorized(this.ContextCurrentUser)) {
            return true;
        }
        if (throwError) {
            throw new Error(GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        return false;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Graph Contradiction Sweep Verdicts' has single GUID PK 'ID'
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : null;
        return EnforceContradictionSweepVerdictDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        if (!isSystemWriteAuthorized(this.ContextCurrentUser)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'ID',
                    GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE,
                    this.ID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return result;
        }
        const invariantErr = this.validateVerdictInvariants();
        if (invariantErr) {
            result.Errors.push(invariantErr);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser)) {
            return buildRefusedResult(
                this,
                this.IsSaved ? 'update' : 'create',
                GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE,
            );
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(
                this,
                this.IsSaved ? 'update' : 'create',
                GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE,
            );
        }
        if (!this.LastEvaluatedAt) {
            this.LastEvaluatedAt = new Date();
        }
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const invariantErr = this.validateVerdictInvariants();
            if (invariantErr) {
                return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', invariantErr.Message);
            }
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return saveVerdictEntityDirectly(this, this.ProviderToUse, options);
        }
        return BaseEntity.prototype.Save.call(this, options);
    }

    public override async Delete(): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser)) {
            return buildRefusedResult(
                this,
                'delete',
                GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE,
            );
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(
                this,
                'delete',
                GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE,
            );
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return deleteVerdictEntityDirectly(this, this.ProviderToUse);
        }
        return BaseEntity.prototype.Delete.call(this);
    }

    private validateVerdictInvariants(): ValidationErrorInfo | null {
        const graphId = typeof this.GraphID === 'string' ? this.GraphID.trim() : '';
        if (!IsValidUUID(graphId)) {
            return new ValidationErrorInfo(
                'GraphID',
                'GraphID must be a valid UUID on MJ: Graph Contradiction Sweep Verdicts.',
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        const conceptAId = typeof this.ConceptAID === 'string' ? this.ConceptAID.trim() : '';
        const conceptBId = typeof this.ConceptBID === 'string' ? this.ConceptBID.trim() : '';
        if (!IsValidUUID(conceptAId) || !IsValidUUID(conceptBId) || NormalizeUUID(conceptAId) >= NormalizeUUID(conceptBId)) {
            return new ValidationErrorInfo(
                'ConceptAID',
                GRAPH_CONTRADICTION_SWEEP_VERDICT_PAIR_ORDER_MESSAGE,
                this.ConceptAID,
                ValidationErrorType.Failure,
            );
        }
        const fpA = typeof this.ConceptAFingerprint === 'string' ? this.ConceptAFingerprint.trim() : '';
        const fpB = typeof this.ConceptBFingerprint === 'string' ? this.ConceptBFingerprint.trim() : '';
        if (!fpA || fpA.length > MAX_CONCEPT_FINGERPRINT_LENGTH || !fpB || fpB.length > MAX_CONCEPT_FINGERPRINT_LENGTH) {
            return new ValidationErrorInfo(
                'ConceptAFingerprint',
                `ConceptAFingerprint and ConceptBFingerprint must be non-empty strings of at most ${MAX_CONCEPT_FINGERPRINT_LENGTH} characters.`,
                this.ConceptAFingerprint,
                ValidationErrorType.Failure,
            );
        }
        if (!VALID_VERDICT_VALUES.has(this.Verdict)) {
            return new ValidationErrorInfo(
                'Verdict',
                `Verdict must be one of Consistent, Contradicts, or Unrelated; received '${String(this.Verdict)}'.`,
                this.Verdict,
                ValidationErrorType.Failure,
            );
        }
        const confidence = typeof this.Confidence === 'number' ? this.Confidence : Number(this.Confidence);
        if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
            return new ValidationErrorInfo(
                'Confidence',
                `Confidence must be a finite number in [0, 1]; received '${String(this.Confidence)}'.`,
                this.Confidence,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }
}

/** Registers `MJ: Graph Contradiction Sweep Verdicts` read hooks and single-record checker idempotently. */
export function EnsureGraphContradictionSweepVerdictGuardsRegistered(): void {
    verdictHooks.EnsureRegistered();
    RegisterEntitySingleRecordReadChecker(
        CONTRADICTION_SWEEP_VERDICTS_ENTITY,
        CheckSingleContradictionSweepVerdictRecordForUser,
    );
}

EnsureGraphContradictionSweepVerdictGuardsRegistered();
