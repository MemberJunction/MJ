/**
 * @fileoverview Server-side entity guards for Canon Wave 7 evidence tables
 * (Decisions A55 & A62, Slice 7.1):
 *
 * - `MJ: Graph Scorecard Runs` (`MJGraphScorecardRunEntityServer`):
 *   - **A55**: system-written only — refuses all direct client CRUD (`IsInDirectClientCrud()`)
 *     and all non-system writes outside an active `ServerEngine` scope for
 *     {@link GRAPH_SCORECARD_WRITE_OPERATION}.
 *   - **A62**: when `ExtractionEvaluationRunID` is set, verifies the referenced
 *     `MJ: Graph Extraction Evaluation Runs` row exists AND its `GraphID` is either `null`
 *     (corpus-wide evaluation) or equals `this.GraphID`. Fails closed on lookup failure or
 *     missing metadata.
 * - `MJ: Graph Scorecard Measures` (`MJGraphScorecardMeasureEntityServer`): A55 system-written guard.
 * - `MJ: Graph Extraction Evaluation Runs` (`MJGraphExtractionEvaluationRunEntityServer`): A55 guard.
 * - `MJ: Graph Extraction Evaluation Items` (`MJGraphExtractionEvaluationItemEntityServer`): A55 guard.
 *
 * @module @memberjunction/core-entities-server
 */

import { randomUUID } from 'node:crypto';
import {
    BaseEntity,
    BaseEntityResult,
    DatabaseProviderBase,
    EntityPermissionType,
    EntitySaveOptions,
    LogError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    GRAPH_EXTRACTION_EVAL_WRITE_OPERATION,
    GRAPH_SCORECARD_WRITE_OPERATION,
    MJGraphExtractionEvaluationItemEntity,
    MJGraphExtractionEvaluationRunEntity,
    MJGraphScorecardMeasureEntity,
    MJGraphScorecardRunEntity,
} from '@memberjunction/core-entities';
import { IsProtectedHookSystemUser } from './ProtectedEntityReadHookHelper';

export const GRAPH_SCORECARD_RUNS_ENTITY = 'MJ: Graph Scorecard Runs';
export const GRAPH_SCORECARD_MEASURES_ENTITY = 'MJ: Graph Scorecard Measures';
export const GRAPH_EXTRACTION_EVAL_RUNS_ENTITY = 'MJ: Graph Extraction Evaluation Runs';
export const GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY = 'MJ: Graph Extraction Evaluation Items';

export const GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE =
    'Access denied: Canon scorecard and extraction evaluation tables are system-written evidence tables and cannot be created, updated, or deleted by client callers (Decision A55).';

export const GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE =
    'ExtractionEvaluationRunID must reference an existing MJ: Graph Extraction Evaluation Runs row whose GraphID is null or matches this scorecard run GraphID (Decision A62).';

function isSystemWriteAuthorized(
    contextUser: UserInfo | undefined,
    operationKey: string,
    entityName: string,
): boolean {
    if (ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
        return false;
    }
    if (contextUser && IsProtectedHookSystemUser(contextUser)) {
        return true;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [operationKey],
        entityName,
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

function isMetadataProviderLike(value: unknown): value is IMetadataProvider {
    return Boolean(value && typeof value === 'object' && 'ProviderType' in value && 'EntityByName' in value);
}

function checkEvidenceWritePermission(
    entity: BaseEntity,
    operationKey: string,
    entityName: string,
    throwError: boolean,
): boolean {
    const provider = isMetadataProviderLike(entity.ProviderToUse) ? entity.ProviderToUse : undefined;
    if (
        provider?.ProviderType === 'Database' &&
        isSystemWriteAuthorized(entity.ContextCurrentUser, operationKey, entityName)
    ) {
        return true;
    }
    if (throwError) {
        throw new Error(GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
    }
    return false;
}

type SqlParamValue = string | number | boolean | Date | null;

function isRecordObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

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

/**
 * Persists a server-only Wave 7 evidence entity directly through `DatabaseProviderBase.ExecuteSQL`
 * using dialect-neutral identifier quoting and parameter placeholders.
 *
 * Why: Decision A55 sets `AllowCreateAPI = 0`, `AllowUpdateAPI = 0`, `AllowDeleteAPI = 0` on all four
 * Wave 7 evidence tables so direct client GraphQL mutations are disabled at both the API layer and
 * `DatabaseProviderBase.Save()`. Authorized server-engine writes validate via `ValidateAsync()` (enforcing
 * A55 + A62) and execute parameterized DML inside the caller's active entity transaction.
 */
async function saveEvidenceEntityDirectly(
    entity: BaseEntity,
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

async function deleteEvidenceEntityDirectly(
    entity: BaseEntity,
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
        await RunInEntityTransaction(dbProvider, async () => {
            if (entityInfo.Name === GRAPH_EXTRACTION_EVAL_RUNS_ENTITY) {
                // Decision S20 / A59: GraphScorecardRun.ExtractionEvaluationRunID is a NO ACTION FK
                // to avoid multiple cascade paths from Graph; clear referencing scorecards before delete.
                const scorecardTableRef = dbProvider.QuoteSchemaAndView(schema, 'GraphScorecardRun');
                const colEvalRunId = dbProvider.QuoteIdentifier('ExtractionEvaluationRunID');
                const clearSql = `UPDATE ${scorecardTableRef} SET ${colEvalRunId} = NULL WHERE ${colEvalRunId} = ${dbProvider.BuildParameterPlaceholder(0)}`;
                await dbProvider.ExecuteSQL(clearSql, [recordId], { isMutation: true }, systemUser);
            }
            const sql = `DELETE FROM ${tableRef} WHERE ${colId} = ${dbProvider.BuildParameterPlaceholder(0)}`;
            await dbProvider.ExecuteSQL(sql, [recordId], { isMutation: true }, systemUser);
        });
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
 * Validates Decision A62: if `ExtractionEvaluationRunID` is populated on a scorecard run,
 * the referenced evaluation run must exist and have `GraphID === null || UUIDsEqual(evalRun.GraphID, scorecardGraphId)`.
 */
async function validateScorecardEvalRunGraphMatch(
    entity: MJGraphScorecardRunEntity,
): Promise<ValidationErrorInfo | null> {
    const evalRunId = typeof entity.ExtractionEvaluationRunID === 'string'
        ? entity.ExtractionEvaluationRunID.trim()
        : '';
    if (!evalRunId) {
        return null;
    }
    const scorecardGraphId = typeof entity.GraphID === 'string' ? entity.GraphID.trim() : '';
    if (!scorecardGraphId) {
        return new ValidationErrorInfo(
            'GraphID',
            'GraphID is required on MJ: Graph Scorecard Runs (Decision A56).',
            entity.GraphID,
            ValidationErrorType.Failure,
        );
    }

    const provider = isMetadataProviderLike(entity.ProviderToUse)
        ? entity.ProviderToUse
        : entity.ContextCurrentUser?.OwningProvider;
    if (!provider) {
        LogError(`MJGraphScorecardRunEntityServer: cannot verify A62 ExtractionEvaluationRunID '${evalRunId}' without metadata provider; failing closed.`);
        return new ValidationErrorInfo(
            'ExtractionEvaluationRunID',
            GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE,
            evalRunId,
            ValidationErrorType.Failure,
        );
    }

    let readUser = entity.ContextCurrentUser;
    try {
        const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (sysUser) {
            readUser = sysUser;
        }
    } catch (err: unknown) {
        LogError(`MJGraphScorecardRunEntityServer: failed resolving system user for A62 check; failing closed: ${err instanceof Error ? err.message : String(err)}`);
        return new ValidationErrorInfo(
            'ExtractionEvaluationRunID',
            GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE,
            evalRunId,
            ValidationErrorType.Failure,
        );
    }

    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; GraphID: string | null }>(
            {
                EntityName: GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
                ExtraFilter: `[ID] = '${EscapeSQLString(evalRunId)}'`,
                Fields: ['ID', 'GraphID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return new ValidationErrorInfo(
                'ExtractionEvaluationRunID',
                GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE,
                evalRunId,
                ValidationErrorType.Failure,
            );
        }
        const evalGraphId = res.Results[0].GraphID;
        if (evalGraphId != null && evalGraphId.trim().length > 0 && !UUIDsEqual(evalGraphId, scorecardGraphId)) {
            return new ValidationErrorInfo(
                'ExtractionEvaluationRunID',
                GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE,
                evalRunId,
                ValidationErrorType.Failure,
            );
        }
        return null;
    } catch (err: unknown) {
        LogError(`MJGraphScorecardRunEntityServer: exception validating A62 ExtractionEvaluationRunID '${evalRunId}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
        return new ValidationErrorInfo(
            'ExtractionEvaluationRunID',
            GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE,
            evalRunId,
            ValidationErrorType.Failure,
        );
    }
}

@RegisterClass(BaseEntity, GRAPH_SCORECARD_RUNS_ENTITY)
export class MJGraphScorecardRunEntityServer extends MJGraphScorecardRunEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Read) {
            return super.CheckPermissions(type, throwError);
        }
        return checkEvidenceWritePermission(this, GRAPH_SCORECARD_WRITE_OPERATION, GRAPH_SCORECARD_RUNS_ENTITY, throwError);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_SCORECARD_WRITE_OPERATION, GRAPH_SCORECARD_RUNS_ENTITY)) {
            result.Errors.push(new ValidationErrorInfo('ID', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE, this.ID, ValidationErrorType.Failure));
            result.Success = false;
            return result;
        }
        const a62Error = await validateScorecardEvalRunGraphMatch(this);
        if (a62Error) {
            result.Errors.push(a62Error);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_SCORECARD_WRITE_OPERATION, GRAPH_SCORECARD_RUNS_ENTITY)) {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const a62Error = await validateScorecardEvalRunGraphMatch(this);
            if (a62Error) {
                return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', a62Error.Message);
            }
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return saveEvidenceEntityDirectly(this, this.ProviderToUse, options);
        }
        return BaseEntity.prototype.Save.call(this, options);
    }

    public override async Delete(): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_SCORECARD_WRITE_OPERATION, GRAPH_SCORECARD_RUNS_ENTITY)) {
            return buildRefusedResult(this, 'delete', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, 'delete', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return deleteEvidenceEntityDirectly(this, this.ProviderToUse);
        }
        return BaseEntity.prototype.Delete.call(this);
    }
}

@RegisterClass(BaseEntity, GRAPH_SCORECARD_MEASURES_ENTITY)
export class MJGraphScorecardMeasureEntityServer extends MJGraphScorecardMeasureEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Read) {
            return super.CheckPermissions(type, throwError);
        }
        return checkEvidenceWritePermission(this, GRAPH_SCORECARD_WRITE_OPERATION, GRAPH_SCORECARD_MEASURES_ENTITY, throwError);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_SCORECARD_WRITE_OPERATION, GRAPH_SCORECARD_MEASURES_ENTITY)) {
            result.Errors.push(new ValidationErrorInfo('ID', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE, this.ID, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_SCORECARD_WRITE_OPERATION, GRAPH_SCORECARD_MEASURES_ENTITY)) {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return saveEvidenceEntityDirectly(this, this.ProviderToUse, options);
        }
        return BaseEntity.prototype.Save.call(this, options);
    }

    public override async Delete(): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_SCORECARD_WRITE_OPERATION, GRAPH_SCORECARD_MEASURES_ENTITY)) {
            return buildRefusedResult(this, 'delete', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, 'delete', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return deleteEvidenceEntityDirectly(this, this.ProviderToUse);
        }
        return BaseEntity.prototype.Delete.call(this);
    }
}

@RegisterClass(BaseEntity, GRAPH_EXTRACTION_EVAL_RUNS_ENTITY)
export class MJGraphExtractionEvaluationRunEntityServer extends MJGraphExtractionEvaluationRunEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Read) {
            return super.CheckPermissions(type, throwError);
        }
        return checkEvidenceWritePermission(this, GRAPH_EXTRACTION_EVAL_WRITE_OPERATION, GRAPH_EXTRACTION_EVAL_RUNS_ENTITY, throwError);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_EXTRACTION_EVAL_WRITE_OPERATION, GRAPH_EXTRACTION_EVAL_RUNS_ENTITY)) {
            result.Errors.push(new ValidationErrorInfo('ID', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE, this.ID, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_EXTRACTION_EVAL_WRITE_OPERATION, GRAPH_EXTRACTION_EVAL_RUNS_ENTITY)) {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return saveEvidenceEntityDirectly(this, this.ProviderToUse, options);
        }
        return BaseEntity.prototype.Save.call(this, options);
    }

    public override async Delete(): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_EXTRACTION_EVAL_WRITE_OPERATION, GRAPH_EXTRACTION_EVAL_RUNS_ENTITY)) {
            return buildRefusedResult(this, 'delete', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, 'delete', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return deleteEvidenceEntityDirectly(this, this.ProviderToUse);
        }
        return BaseEntity.prototype.Delete.call(this);
    }
}

@RegisterClass(BaseEntity, GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY)
export class MJGraphExtractionEvaluationItemEntityServer extends MJGraphExtractionEvaluationItemEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Read) {
            return super.CheckPermissions(type, throwError);
        }
        return checkEvidenceWritePermission(this, GRAPH_EXTRACTION_EVAL_WRITE_OPERATION, GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY, throwError);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_EXTRACTION_EVAL_WRITE_OPERATION, GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY)) {
            result.Errors.push(new ValidationErrorInfo('ID', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE, this.ID, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_EXTRACTION_EVAL_WRITE_OPERATION, GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY)) {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return saveEvidenceEntityDirectly(this, this.ProviderToUse, options);
        }
        return BaseEntity.prototype.Save.call(this, options);
    }

    public override async Delete(): Promise<boolean> {
        if (!isSystemWriteAuthorized(this.ContextCurrentUser, GRAPH_EXTRACTION_EVAL_WRITE_OPERATION, GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY)) {
            return buildRefusedResult(this, 'delete', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, 'delete', GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return deleteEvidenceEntityDirectly(this, this.ProviderToUse);
        }
        return BaseEntity.prototype.Delete.call(this);
    }
}
