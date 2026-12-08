/**
 * @fileoverview Server-side entity guards, read-security hooks, and A60 Remote Operation for
 * Canon Metric Threshold Triggers (Wave 8 Slice 8.2 / Decisions A55, A56, A60, A61, S10, S13/S19,
 * and #7191 ADV-4 PostgreSQL case-insensitive trigger-name uniqueness).
 *
 * - `MJGraphMetricTriggerEntityServer` (`MJ: Graph Metric Triggers`):
 *   - **A61**: ALWAYS derives `GraphID` server-side from `GraphConceptID` (refuses nonexistent
 *     concepts and refuses client-supplied mismatched `GraphID`).
 *   - Enforces graph `Approve` (or Owner/System) on the derived `GraphID`.
 *   - **S10**: prevents non-Owner privilege escalation via `RunAsUserID` (non-Owners may only set
 *     `RunAsUserID` to themselves).
 *   - **#7191 ADV-4**: enforces case-insensitive `(GraphConceptID, LOWER(Name))` uniqueness so
 *     PostgreSQL matches SQL Server's CI collation.
 *   - Validates range operator bounds (`Inside Range` / `Outside Range` require
 *     `UpperThresholdValue >= ThresholdValue`; non-range operators require `UpperThresholdValue == null`)
 *     and `CooldownMinutes >= 0`.
 * - `MJGraphMetricTriggerEventEntityServer` (`MJ: Graph Metric Trigger Events`):
 *   - **A55**: system-written only (`AllowCreateAPI=0, AllowUpdateAPI=0, AllowDeleteAPI=0`).
 *     Refuses all direct client CRUD and persists authorized server writes via dialect-neutral SQL.
 *   - **A61**: derives `GraphID` exclusively from `MetricTriggerID`.
 *   - **S13 / S19**: enforces `Status === 'Resolved'` whenever `EventType !== 'Breached'` (`'Recovered'` / `'Error'`).
 * - `GraphAcknowledgeMetricTriggerEventServerOperation` (`Graph.AcknowledgeMetricTriggerEvent`, **A60**):
 *   - Verifies caller holds `Approve` (or Owner) on the event's graph, validates target status
 *     (`'Acknowledged'` | `'Resolved'`), stamps `AcknowledgedByUserID` and `AcknowledgedAt` server-side,
 *     and persists under `ServerEngine` authority.
 * - Read-security hooks (**A55 / A56**): per-graph `Read` enforcement on both tables.
 *
 * @module @memberjunction/core-entities-server
 */

import { randomUUID } from 'node:crypto';
import {
    BaseEntity,
    BaseEntityResult,
    BaseRemotableOperation,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntityPermissionType,
    EntitySaveOptions,
    LogError,
    RunView,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION,
    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
    GRAPH_METRIC_TRIGGERS_ENTITY,
    GraphAcknowledgeMetricTriggerEventOperation,
    GraphEngine,
    IsRangeComparisonOperator,
    MJGraphMetricTriggerEntity,
    MJGraphMetricTriggerEventEntity,
    type GraphAcknowledgeMetricTriggerEventInput,
    type GraphAcknowledgeMetricTriggerEventOutput,
} from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import {
    CreateProtectedEntityReadHooks,
    IsProtectedHookSystemUser,
    ReadProtectedRowStringField,
    type ProtectedRowDecision,
} from './ProtectedEntityReadHookHelper';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_CONCEPT_TYPES_ENTITY = 'MJ: Graph Concept Types';
const METRIC_CONCEPT_TYPE_NAME = 'metric';

const METRIC_TRIGGER_TX_VAR_GUARDED_FIELDS = [
    'ID',
    'GraphID',
    'GraphConceptID',
    'QueryID',
    'RunAsUserID',
    'Name',
    'Description',
    'ValueFieldName',
    'ComparisonOperator',
    'ThresholdValue',
    'UpperThresholdValue',
    'Severity',
    'CooldownMinutes',
    'IsActive',
    'ActionID',
    'NotifyUserID',
    'NotifyRoleID',
    'QueryParameters',
] as const;

export const GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE =
    'Access denied: MJ: Graph Metric Trigger Events is a system-written table; use Graph.AcknowledgeMetricTriggerEvent to acknowledge or resolve events (Decisions A55 & A60).';

export const GRAPH_TRIGGER_GRAPH_DERIVATION_ERROR =
    'GraphID on MJ: Graph Metric Triggers must match the owning GraphID of GraphConceptID (Decision A61).';

export const GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR =
    'MJ: Graph Metric Triggers may only monitor concepts whose type is Metric.';

export const GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR =
    'Cannot move an existing MJ: Graph Metric Triggers record to a different GraphID or GraphConceptID after creation (Decision A61).';

export const GRAPH_TRIGGER_S19_NON_BREACH_STATUS_ERROR =
    'Recovered and Error metric trigger events must have Status = Resolved (Decision S13/S19).';

function isMetadataProviderLike(value: unknown): value is IMetadataProvider {
    return Boolean(value && typeof value === 'object' && 'ProviderType' in value && 'EntityByName' in value);
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function buildRefusedResult(
    entity: BaseEntity,
    operation: 'create' | 'update' | 'delete',
    message: string,
    errors?: readonly ValidationErrorInfo[],
): false {
    const res = new BaseEntityResult();
    res.Success = false;
    res.Message = message;
    res.Type = operation;
    res.StartedAt = new Date();
    res.EndedAt = new Date();
    if (errors && errors.length > 0) {
        res.Errors.push(...errors);
    }
    entity.ResultHistory.push(res);
    return false;
}

function isTriggerEventWriteAuthorized(contextUser: UserInfo | undefined): boolean {
    if (ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
        return false;
    }
    if (contextUser && IsProtectedHookSystemUser(contextUser)) {
        return true;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION, GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION],
        GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    );
    return Boolean(frame && frame.source === 'ServerEngine');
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

async function resolveSystemUser(provider: IMetadataProvider, fallback?: UserInfo): Promise<UserInfo | undefined> {
    try {
        const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
        return sys ?? fallback;
    } catch {
        return fallback;
    }
}

interface ResolvedConceptTriggerScope {
    readonly GraphID: string;
    readonly IsMetric: boolean;
}

type ConceptScopeLookupResult =
    | { readonly Status: 'Found'; readonly Scope: ResolvedConceptTriggerScope }
    | { readonly Status: 'NotFound' }
    | { readonly Status: 'Error'; readonly Message: string };

interface TriggerExistingScopeRow {
    readonly ID: string;
    readonly GraphID: string;
    readonly GraphConceptID: string;
    readonly QueryID?: string | null;
    readonly RunAsUserID?: string;
    readonly Name?: string;
    readonly Description?: string | null;
    readonly ValueFieldName?: string;
    readonly ComparisonOperator?: string;
    readonly ThresholdValue?: number | string;
    readonly UpperThresholdValue?: number | string | null;
    readonly Severity?: string;
    readonly CooldownMinutes?: number | string;
    readonly IsActive?: boolean | number | null;
    readonly ActionID?: string | null;
    readonly NotifyUserID?: string | null;
    readonly NotifyRoleID?: string | null;
    readonly QueryParameters?: string | null;
}

type TriggerScopeLookupResult =
    | { readonly Status: 'Found'; readonly Row: TriggerExistingScopeRow }
    | { readonly Status: 'NotFound' }
    | { readonly Status: 'Error'; readonly Message: string };

/**
 * Returns `true` when `configuredProvider` is already pointed at a different backing database
 * than `targetProvider` (comparing `InstanceConnectionString` when available so distinct wrapper
 * instances on the same store do not trigger unnecessary singleton reloads).
 */
export function ProvidersTargetDifferentStore(
    configuredProvider: IMetadataProvider | undefined,
    targetProvider: IMetadataProvider,
): boolean {
    if (!configuredProvider || configuredProvider === targetProvider) {
        return false;
    }
    const configuredConn = configuredProvider.InstanceConnectionString?.trim();
    const targetConn = targetProvider.InstanceConnectionString?.trim();
    if (configuredConn && targetConn) {
        return configuredConn !== targetConn;
    }
    // Partial test mocks without InstanceConnectionString still fall back to reference inequality.
    return true;
}

/**
 * Configures `GraphEngine.Instance` against `provider`, forcing a reload only when the singleton
 * is bound to a different store.
 */
export async function EnsureGraphEngineConfigured(user: UserInfo, provider: IMetadataProvider): Promise<void> {
    const needsRefresh =
        GraphEngine.Instance.Loaded &&
        ProvidersTargetDifferentStore(GraphEngine.Instance.ProviderToUse, provider);
    await GraphEngine.Instance.Config(needsRefresh, user, provider);
}

function nullableUUIDsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    const trimA = typeof a === 'string' && a.trim().length > 0 ? a.trim() : null;
    const trimB = typeof b === 'string' && b.trim().length > 0 ? b.trim() : null;
    if (!trimA && !trimB) {
        return true;
    }
    if (!trimA || !trimB) {
        return false;
    }
    return UUIDsEqual(trimA, trimB);
}

function nullableNumbersEqual(
    a: number | string | null | undefined,
    b: number | string | null | undefined,
): boolean {
    if (a == null && b == null) {
        return true;
    }
    if (a == null || b == null) {
        return false;
    }
    const numA = typeof a === 'number' ? a : Number(a);
    const numB = typeof b === 'number' ? b : Number(b);
    return Number.isFinite(numA) && Number.isFinite(numB) && numA === numB;
}

function nullableExactStringsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    return (a ?? null) === (b ?? null);
}

function isPureTriggerDeactivation(
    entity: MJGraphMetricTriggerEntityServer,
    existing: TriggerExistingScopeRow | undefined,
): boolean {
    if (!entity.IsSaved || entity.IsActive !== false || !existing) {
        return false;
    }
    if (typeof existing.IsActive !== 'boolean' && existing.IsActive !== 0 && existing.IsActive !== 1) {
        return false;
    }
    return (
        nullableUUIDsEqual(entity.GraphID, existing.GraphID) &&
        nullableUUIDsEqual(entity.GraphConceptID, existing.GraphConceptID) &&
        nullableUUIDsEqual(entity.QueryID, existing.QueryID) &&
        nullableUUIDsEqual(entity.RunAsUserID, existing.RunAsUserID) &&
        nullableExactStringsEqual(entity.Name, existing.Name) &&
        nullableExactStringsEqual(entity.Description, existing.Description) &&
        nullableExactStringsEqual(entity.ValueFieldName, existing.ValueFieldName) &&
        nullableExactStringsEqual(entity.ComparisonOperator, existing.ComparisonOperator) &&
        nullableNumbersEqual(entity.ThresholdValue, existing.ThresholdValue) &&
        nullableNumbersEqual(entity.UpperThresholdValue, existing.UpperThresholdValue) &&
        nullableExactStringsEqual(entity.Severity, existing.Severity) &&
        nullableNumbersEqual(entity.CooldownMinutes, existing.CooldownMinutes) &&
        nullableUUIDsEqual(entity.ActionID, existing.ActionID) &&
        nullableUUIDsEqual(entity.NotifyUserID, existing.NotifyUserID) &&
        nullableUUIDsEqual(entity.NotifyRoleID, existing.NotifyRoleID) &&
        nullableExactStringsEqual(entity.QueryParameters, existing.QueryParameters)
    );
}

async function isConceptTypeMetric(
    conceptTypeName: string | null | undefined,
    conceptTypeId: string | null | undefined,
    provider: IMetadataProvider,
    sysUser: UserInfo,
): Promise<boolean> {
    if (typeof conceptTypeName === 'string' && conceptTypeName.trim().length > 0) {
        return conceptTypeName.trim().toLowerCase() === METRIC_CONCEPT_TYPE_NAME;
    }
    if (!conceptTypeId || !IsValidUUID(conceptTypeId)) {
        return false;
    }
    try {
        await EnsureGraphEngineConfigured(sysUser, provider);
        const engineMatch = GraphEngine.Instance.ConceptTypes.find((ct) => UUIDsEqual(ct.ID, conceptTypeId));
        if (engineMatch) {
            return engineMatch.Name.trim().toLowerCase() === METRIC_CONCEPT_TYPE_NAME;
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphMetricTriggerGuards: GraphEngine lookup failed for concept type '${conceptTypeId}'; falling back to RunView: ${msg}`);
    }
    const typeRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; Name: string }>(
        {
            EntityName: GRAPH_CONCEPT_TYPES_ENTITY,
            ExtraFilter: `[ID] = '${EscapeSQLString(conceptTypeId)}'`,
            Fields: ['ID', 'Name'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        sysUser,
    );
    if (!typeRes.Success) {
        LogError(`GraphMetricTriggerGuards: failed resolving concept type '${conceptTypeId}': ${typeRes.ErrorMessage || 'unknown error'}`);
        return false;
    }
    const typeRow = Array.isArray(typeRes.Results) ? typeRes.Results[0] : undefined;
    return typeof typeRow?.Name === 'string' && typeRow.Name.trim().toLowerCase() === METRIC_CONCEPT_TYPE_NAME;
}

async function resolveConceptGraphId(
    conceptId: string,
    provider: IMetadataProvider,
    fallbackUser?: UserInfo,
): Promise<ConceptScopeLookupResult> {
    if (!IsValidUUID(conceptId)) {
        return { Status: 'NotFound' };
    }
    const sysUser = await resolveSystemUser(provider, fallbackUser);
    if (!sysUser) {
        return { Status: 'Error', Message: 'Unable to resolve system user context for concept verification.' };
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<{
        ID: string;
        GraphID: string;
        ConceptTypeID?: string | null;
        ConceptType?: string | null;
    }>(
        {
            EntityName: GRAPH_CONCEPTS_ENTITY,
            ExtraFilter: `[ID] = '${EscapeSQLString(conceptId)}'`,
            Fields: ['ID', 'GraphID', 'ConceptTypeID', 'ConceptType'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        sysUser,
    );
    if (!res.Success) {
        const msg = res.ErrorMessage || 'unknown error';
        LogError(`GraphMetricTriggerGuards: failed resolving concept '${conceptId}': ${msg}`);
        return { Status: 'Error', Message: msg };
    }
    const row = Array.isArray(res.Results) ? res.Results[0] : undefined;
    if (!row?.GraphID) {
        return { Status: 'NotFound' };
    }
    const isMetric = await isConceptTypeMetric(row.ConceptType, row.ConceptTypeID, provider, sysUser);
    return {
        Status: 'Found',
        Scope: {
            GraphID: row.GraphID,
            IsMetric: isMetric,
        },
    };
}

async function resolveTriggerScope(
    triggerId: string,
    provider: IMetadataProvider,
    fallbackUser?: UserInfo,
): Promise<TriggerScopeLookupResult> {
    if (!IsValidUUID(triggerId)) {
        return { Status: 'Error', Message: 'Existing trigger record lacks a valid UUID ID.' };
    }
    const sysUser = await resolveSystemUser(provider, fallbackUser);
    if (!sysUser) {
        return { Status: 'Error', Message: 'Unable to resolve system user context for scope verification.' };
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<TriggerExistingScopeRow>(
        {
            EntityName: GRAPH_METRIC_TRIGGERS_ENTITY,
            ExtraFilter: `[ID] = '${EscapeSQLString(triggerId)}'`,
            Fields: [...METRIC_TRIGGER_TX_VAR_GUARDED_FIELDS],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        sysUser,
    );
    if (!res.Success) {
        const msg = res.ErrorMessage || 'unknown error';
        LogError(`GraphMetricTriggerGuards: failed resolving trigger scope '${triggerId}': ${msg}`);
        return { Status: 'Error', Message: msg };
    }
    const row = Array.isArray(res.Results) ? res.Results[0] : undefined;
    return row ? { Status: 'Found', Row: row } : { Status: 'NotFound' };
}

async function resolveTriggerGraphId(
    triggerId: string,
    provider: IMetadataProvider,
    fallbackUser?: UserInfo,
): Promise<string | null> {
    const scope = await resolveTriggerScope(triggerId, provider, fallbackUser);
    return scope.Status === 'Found' ? scope.Row.GraphID : null;
}

async function canManageTriggerOnGraph(
    graphId: string,
    user: UserInfo | undefined,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (!user) {
        return false;
    }
    if (IsProtectedHookSystemUser(user) || user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    await EnsureGraphEngineConfigured(user, provider);
    return GraphEngine.Instance.CanUserApproveGraph(user, graphId, provider);
}

/**
 * Server entity guard for `MJ: Graph Metric Triggers` (Slice 8.2 / A61 / S10 / ADV-4).
 */
@RegisterClass(BaseEntity, GRAPH_METRIC_TRIGGERS_ENTITY)
export class MJGraphMetricTriggerEntityServer extends MJGraphMetricTriggerEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    private resolveProvider(): IMetadataProvider | undefined {
        return isMetadataProviderLike(this.ProviderToUse)
            ? this.ProviderToUse
            : this.ContextCurrentUser?.OwningProvider;
    }

    private async validateDerivedConceptScope(
        provider: IMetadataProvider,
        result: ValidationResult,
        preResolvedConceptLookup?: ConceptScopeLookupResult,
    ): Promise<ResolvedConceptTriggerScope | null> {
        const conceptLookup =
            preResolvedConceptLookup ??
            (await resolveConceptGraphId(this.GraphConceptID, provider, this.ContextCurrentUser));
        if (conceptLookup.Status === 'Error') {
            result.Errors.push(
                new ValidationErrorInfo(
                    'GraphConceptID',
                    `Could not verify monitored GraphConceptID scope (fail-closed): ${conceptLookup.Message}`,
                    this.GraphConceptID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return null;
        }
        if (conceptLookup.Status !== 'Found') {
            result.Errors.push(
                new ValidationErrorInfo('GraphConceptID', GRAPH_TRIGGER_GRAPH_DERIVATION_ERROR, this.GraphConceptID, ValidationErrorType.Failure),
            );
            result.Success = false;
            return null;
        }
        const derivedGraphId = conceptLookup.Scope.GraphID;
        const suppliedGraphId = typeof this.GraphID === 'string' ? this.GraphID.trim() : '';
        if (suppliedGraphId.length > 0 && !UUIDsEqual(suppliedGraphId, derivedGraphId)) {
            result.Errors.push(
                new ValidationErrorInfo('GraphID', GRAPH_TRIGGER_GRAPH_DERIVATION_ERROR, this.GraphID, ValidationErrorType.Failure),
            );
            result.Success = false;
            return null;
        }
        this.GraphID = derivedGraphId;
        return conceptLookup.Scope;
    }

    private async validateImmutableScopeOnUpdate(
        derivedGraphId: string,
        provider: IMetadataProvider,
        result: ValidationResult,
    ): Promise<TriggerExistingScopeRow | null> {
        const scopeLookup = await resolveTriggerScope(this.ID, provider, this.ContextCurrentUser);
        if (scopeLookup.Status === 'Error') {
            result.Errors.push(
                new ValidationErrorInfo(
                    'GraphID',
                    `Could not verify existing trigger scope (fail-closed): ${scopeLookup.Message}`,
                    this.GraphID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return null;
        }
        if (scopeLookup.Status !== 'Found') {
            result.Errors.push(
                new ValidationErrorInfo(
                    'ID',
                    `Cannot verify original scope for existing MJ: Graph Metric Triggers record '${this.ID}' (fail-closed).`,
                    this.ID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return null;
        }
        const existingRow = scopeLookup.Row;
        if (!UUIDsEqual(existingRow.GraphID, derivedGraphId)) {
            result.Errors.push(
                new ValidationErrorInfo('GraphID', GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR, this.GraphID, ValidationErrorType.Failure),
            );
            result.Success = false;
            return null;
        }
        if (!UUIDsEqual(existingRow.GraphConceptID, this.GraphConceptID)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'GraphConceptID',
                    GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR,
                    this.GraphConceptID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return null;
        }
        const allowedOnOriginal = await canManageTriggerOnGraph(existingRow.GraphID, this.ContextCurrentUser, provider);
        if (!allowedOnOriginal) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'GraphID',
                    'Access denied: updating MJ: Graph Metric Triggers requires Approve permission on the owning graph or Owner.',
                    existingRow.GraphID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return null;
        }
        return existingRow;
    }

    private validateThresholdAndCooldown(result: ValidationResult): void {
        const isRange = IsRangeComparisonOperator(this.ComparisonOperator);
        if (isRange) {
            if (this.UpperThresholdValue == null || this.UpperThresholdValue < this.ThresholdValue) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'UpperThresholdValue',
                        `Operator '${this.ComparisonOperator}' requires UpperThresholdValue >= ThresholdValue.`,
                        this.UpperThresholdValue,
                        ValidationErrorType.Failure,
                    ),
                );
                result.Success = false;
            }
        } else if (this.UpperThresholdValue != null) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'UpperThresholdValue',
                    `Operator '${this.ComparisonOperator}' must leave UpperThresholdValue null.`,
                    this.UpperThresholdValue,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
        }

        if (typeof this.CooldownMinutes === 'number' && this.CooldownMinutes < 0) {
            result.Errors.push(
                new ValidationErrorInfo('CooldownMinutes', 'CooldownMinutes must be >= 0.', this.CooldownMinutes, ValidationErrorType.Failure),
            );
            result.Success = false;
        }
    }

    private async validateCaseInsensitiveNameUniqueness(
        provider: IMetadataProvider,
        result: ValidationResult,
    ): Promise<void> {
        const trimmedName = (this.Name ?? '').trim();
        if (trimmedName.length === 0) {
            return;
        }
        const sysUser = await resolveSystemUser(provider, this.ContextCurrentUser);
        if (!sysUser) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Name',
                    'Cannot verify metric trigger name uniqueness without system user context (fail-closed).',
                    this.Name,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return;
        }
        const dupRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; Name: string }>(
            {
                EntityName: GRAPH_METRIC_TRIGGERS_ENTITY,
                ExtraFilter: `[GraphConceptID] = '${EscapeSQLString(this.GraphConceptID)}'`,
                Fields: ['ID', 'Name'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
                BypassCache: true,
            },
            sysUser,
        );
        if (!dupRes.Success) {
            const msg = dupRes.ErrorMessage || 'unknown error';
            LogError(`GraphMetricTriggerGuards: duplicate name check failed for concept '${this.GraphConceptID}': ${msg}`);
            result.Errors.push(
                new ValidationErrorInfo(
                    'Name',
                    `Could not verify metric trigger name uniqueness (fail-closed): ${msg}`,
                    this.Name,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return;
        }
        const lowerName = trimmedName.toLowerCase();
        const collision = (dupRes.Results ?? []).find(
            (r) =>
                r.Name.trim().toLowerCase() === lowerName &&
                (!this.IsSaved || !UUIDsEqual(r.ID, this.ID)),
        );
        if (collision) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Name',
                    `A metric trigger named '${trimmedName}' already exists on this concept (case-insensitive match).`,
                    this.Name,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
        }
    }

    private validateTransactionVariableBindings(result: ValidationResult): boolean {
        for (const fieldName of METRIC_TRIGGER_TX_VAR_GUARDED_FIELDS) {
            if (IsSetByTransactionVariable(this, [fieldName])) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        fieldName,
                        `${fieldName} on ${GRAPH_METRIC_TRIGGERS_ENTITY} cannot be bound via transaction variables.`,
                        this.GetFieldByName(fieldName)?.Value ?? null,
                        ValidationErrorType.Failure,
                    ),
                );
                result.Success = false;
                return false;
            }
        }
        return true;
    }

    private async runServerValidationChecks(
        result: ValidationResult,
        preResolvedConceptLookup?: ConceptScopeLookupResult,
    ): Promise<void> {
        const provider = this.resolveProvider();
        if (!provider) {
            result.Errors.push(
                new ValidationErrorInfo('GraphConceptID', 'Cannot validate trigger without metadata provider.', this.GraphConceptID, ValidationErrorType.Failure),
            );
            result.Success = false;
            return;
        }

        if (!this.validateTransactionVariableBindings(result)) {
            return;
        }

        // A61: Derive GraphID exclusively from GraphConceptID; refuse mismatched client-supplied GraphID.
        const conceptScope = await this.validateDerivedConceptScope(provider, result, preResolvedConceptLookup);
        if (!conceptScope) {
            return;
        }

        // ADV-2 / A61: On update, prevent cross-graph/concept re-parenting and verify Approve on the ORIGINAL graph.
        let existingRow: TriggerExistingScopeRow | undefined;
        if (this.IsSaved) {
            const verifiedRow = await this.validateImmutableScopeOnUpdate(conceptScope.GraphID, provider, result);
            if (!verifiedRow) {
                return;
            }
            existingRow = verifiedRow;
        }

        // Require graph Approve (or Owner/System) on the derived GraphID BEFORE checking IsMetric so
        // non-approvers cannot probe whether an arbitrary GraphConceptID UUID is a Metric vs non-Metric concept.
        const allowed = await canManageTriggerOnGraph(conceptScope.GraphID, this.ContextCurrentUser, provider);
        if (!allowed) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'GraphID',
                    'Access denied: managing MJ: Graph Metric Triggers requires Approve permission on the owning graph or Owner.',
                    conceptScope.GraphID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return;
        }

        // Require the monitored concept to be of type 'Metric' on both create and update,
        // except when purely deactivating (IsActive = false) a trigger whose concept left Metric or is legacy.
        const allowDeactivationOnly = isPureTriggerDeactivation(this, existingRow);
        if (!conceptScope.IsMetric && !allowDeactivationOnly) {
            result.Errors.push(
                new ValidationErrorInfo('GraphConceptID', GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR, this.GraphConceptID, ValidationErrorType.Failure),
            );
            result.Success = false;
            return;
        }

        // S10: Non-Owner / non-System callers may not configure a trigger to run queries as another user.
        const actor = this.ContextCurrentUser;
        const isPrivileged = Boolean(
            actor && (IsProtectedHookSystemUser(actor) || actor.Type?.trim().toLowerCase() === 'owner'),
        );
        if (!isPrivileged && actor && !UUIDsEqual(this.RunAsUserID, actor.ID)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'RunAsUserID',
                    'Access denied: only Owners may set RunAsUserID to another user principal (Decision S10).',
                    this.RunAsUserID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return;
        }

        this.validateThresholdAndCooldown(result);
        await this.validateCaseInsensitiveNameUniqueness(provider, result);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        await this.runServerValidationChecks(result);
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = this.resolveProvider();
        const operation = this.IsSaved ? 'update' : 'create';
        let preResolvedConceptLookup: ConceptScopeLookupResult | undefined;
        if (provider && IsValidUUID(this.GraphConceptID)) {
            // A61: Pre-derive GraphID before BaseEntity sync Validate() runs (GraphID is NOT NULL).
            preResolvedConceptLookup = await resolveConceptGraphId(this.GraphConceptID, provider, this.ContextCurrentUser);
            if (preResolvedConceptLookup.Status === 'Found') {
                const derivedGraphId = preResolvedConceptLookup.Scope.GraphID;
                const supplied = typeof this.GraphID === 'string' ? this.GraphID.trim() : '';
                if (!supplied || UUIDsEqual(supplied, derivedGraphId)) {
                    this.GraphID = derivedGraphId;
                }
            }
        }
        if (options?.SkipAsyncValidation || options?.ReplayOnly) {
            // Close SkipAsyncValidation & ReplayOnly bypasses so every server guard (A61, Metric-only,
            // Approve, S10 RunAsUserID, threshold range/cooldown, and ADV-4 uniqueness) always runs.
            const bypassedResult = new ValidationResult();
            await this.runServerValidationChecks(bypassedResult, preResolvedConceptLookup);
            if (!bypassedResult.Success) {
                const msg = bypassedResult.Errors.map((e) => e.Message).join('; ') || 'Server validation failed.';
                return buildRefusedResult(this, operation, msg, bypassedResult.Errors);
            }
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = this.resolveProvider();
        if (!provider || !this.GraphID) {
            return buildRefusedResult(this, 'delete', 'Access denied: cannot verify trigger ownership for delete.');
        }
        const allowed = await canManageTriggerOnGraph(this.GraphID, this.ContextCurrentUser, provider);
        if (!allowed) {
            return buildRefusedResult(
                this,
                'delete',
                'Access denied: deleting MJ: Graph Metric Triggers requires Approve permission on the owning graph or Owner.',
            );
        }
        return super.Delete(options);
    }
}

async function saveTriggerEventDirectly(
    entity: MJGraphMetricTriggerEventEntity,
    dbProvider: DatabaseProviderBase,
    options?: EntitySaveOptions,
): Promise<boolean> {
    const isNew = !entity.IsSaved;
    const res = new BaseEntityResult();
    res.Type = isNew ? 'create' : 'update';
    res.StartedAt = new Date();

    try {
        // A61: Derive GraphID from MetricTriggerID BEFORE sync Validate()
        const derivedGraphId = await resolveTriggerGraphId(entity.MetricTriggerID, dbProvider, entity.ContextCurrentUser);
        if (!derivedGraphId) {
            throw new Error('MetricTriggerID must reference an existing MJ: Graph Metric Triggers row (Decision A61).');
        }
        entity.GraphID = derivedGraphId;

        // S13/S19: Non-Breached events must always carry Status = 'Resolved'
        if (entity.EventType !== 'Breached' && entity.Status !== 'Resolved') {
            throw new Error(GRAPH_TRIGGER_S19_NON_BREACH_STATUS_ERROR);
        }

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
            const asyncVal = await entity.ValidateAsync();
            if (!asyncVal.Success) {
                res.Success = false;
                res.EndedAt = new Date();
                res.Errors.push(...asyncVal.Errors);
                res.Message = asyncVal.Errors.map((e) => e.Message).join('; ') || 'Validation failed.';
                entity.ResultHistory.push(res);
                return false;
            }
        }

        const entityInfo = entity.EntityInfo;
        const schema = dbProvider.ConfigData.MJCoreSchemaName || '__mj';
        const tableRef = dbProvider.QuoteSchemaAndView(schema, entityInfo.BaseTable);
        const viewRef = dbProvider.QuoteSchemaAndView(schema, entityInfo.BaseView);
        const colId = dbProvider.QuoteIdentifier('ID');
        const systemUser = await resolveSystemUser(dbProvider, entity.ContextCurrentUser);

        const idField = entity.Fields.find((f) => f.Name === 'ID');
        let recordId = typeof idField?.Value === 'string' && IsValidUUID(idField.Value) ? idField.Value.trim() : '';
        if (isNew && !recordId) {
            recordId = randomUUID();
            if (idField) {
                idField.Value = recordId;
            }
        }
        if (!recordId) {
            throw new Error('Cannot save MJ: Graph Metric Trigger Events without a valid UUID ID.');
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
        const rows = await dbProvider.ExecuteSQL<Record<string, unknown>>(readSql, [recordId], { isMutation: false }, systemUser);
        if (Array.isArray(rows) && rows.length > 0 && isRecordObject(rows[0])) {
            await entity.LoadFromData(rows[0]);
        }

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

async function deleteTriggerEventDirectly(
    entity: MJGraphMetricTriggerEventEntity,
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
            throw new Error('Cannot delete MJ: Graph Metric Trigger Events without a valid UUID ID.');
        }
        const systemUser = await resolveSystemUser(dbProvider, entity.ContextCurrentUser);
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
 * Server entity guard for `MJ: Graph Metric Trigger Events` (Slice 8.2 / A55 / A61 / S13 / S19).
 */
@RegisterClass(BaseEntity, GRAPH_METRIC_TRIGGER_EVENTS_ENTITY)
export class MJGraphMetricTriggerEventEntityServer extends MJGraphMetricTriggerEventEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Read) {
            return super.CheckPermissions(type, throwError);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType === 'Database' && isTriggerEventWriteAuthorized(this.ContextCurrentUser)) {
            return true;
        }
        if (throwError) {
            throw new Error(GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE);
        }
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        if (!isTriggerEventWriteAuthorized(this.ContextCurrentUser)) {
            result.Errors.push(
                new ValidationErrorInfo('ID', GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE, this.ID, ValidationErrorType.Failure),
            );
            result.Success = false;
            return result;
        }
        if (this.EventType !== 'Breached' && this.Status !== 'Resolved') {
            result.Errors.push(
                new ValidationErrorInfo('Status', GRAPH_TRIGGER_S19_NON_BREACH_STATUS_ERROR, this.Status, ValidationErrorType.Failure),
            );
            result.Success = false;
            return result;
        }
        const provider = isMetadataProviderLike(this.ProviderToUse)
            ? this.ProviderToUse
            : this.ContextCurrentUser?.OwningProvider;
        if (provider) {
            const derivedGraphId = await resolveTriggerGraphId(this.MetricTriggerID, provider, this.ContextCurrentUser);
            if (!derivedGraphId) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'MetricTriggerID',
                        'MetricTriggerID must reference an existing MJ: Graph Metric Triggers row (Decision A61).',
                        this.MetricTriggerID,
                        ValidationErrorType.Failure,
                    ),
                );
                result.Success = false;
                return result;
            }
            this.GraphID = derivedGraphId;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!isTriggerEventWriteAuthorized(this.ContextCurrentUser)) {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, this.IsSaved ? 'update' : 'create', GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return saveTriggerEventDirectly(this, this.ProviderToUse, options);
        }
        return BaseEntity.prototype.Save.call(this, options);
    }

    public override async Delete(): Promise<boolean> {
        if (!isTriggerEventWriteAuthorized(this.ContextCurrentUser)) {
            return buildRefusedResult(this, 'delete', GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE);
        }
        const provider = isMetadataProviderLike(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return buildRefusedResult(this, 'delete', GRAPH_TRIGGER_EVENT_SYSTEM_ONLY_MESSAGE);
        }
        if (this.ProviderToUse instanceof DatabaseProviderBase) {
            return deleteTriggerEventDirectly(this, this.ProviderToUse);
        }
        return BaseEntity.prototype.Delete.call(this);
    }
}

/**
 * Server implementation of the `Graph.AcknowledgeMetricTriggerEvent` Remote Operation (Decision A60).
 * Verifies caller holds `Approve` (or Owner) on the event's graph, stamps `AcknowledgedByUserID`
 * and `AcknowledgedAt` server-side from the authenticated caller, and persists the status transition.
 */
@RegisterClass(BaseRemotableOperation, GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION)
export class GraphAcknowledgeMetricTriggerEventServerOperation extends GraphAcknowledgeMetricTriggerEventOperation {
    protected async InternalExecute(
        input: GraphAcknowledgeMetricTriggerEventInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<GraphAcknowledgeMetricTriggerEventOutput> {
        const eventId = input?.EventID?.trim() ?? '';
        if (!IsValidUUID(eventId)) {
            return { Success: false, EventID: eventId, ErrorMessage: 'Valid EventID UUID is required.' };
        }

        const targetStatus = input.TargetStatus ?? 'Acknowledged';
        if (targetStatus !== 'Acknowledged' && targetStatus !== 'Resolved') {
            return {
                Success: false,
                EventID: eventId,
                ErrorMessage: "TargetStatus must be 'Acknowledged' or 'Resolved'.",
            };
        }

        const sysUser = await resolveSystemUser(provider, user);
        if (!sysUser) {
            return { Success: false, EventID: eventId, ErrorMessage: 'Unable to resolve system user context.' };
        }

        const event = await provider.GetEntityObject<MJGraphMetricTriggerEventEntity>(
            GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
            sysUser,
        );
        const loaded = await event.Load(eventId);
        if (!loaded) {
            return { Success: false, EventID: eventId, ErrorMessage: 'Metric trigger event not found or access denied.' };
        }

        const allowed = await canManageTriggerOnGraph(event.GraphID, user, provider);
        if (!allowed) {
            return {
                Success: false,
                EventID: eventId,
                ErrorMessage: 'Metric trigger event not found or access denied.',
            };
        }

        const ackAt = new Date();
        event.Status = targetStatus;
        event.AcknowledgedByUserID = user.ID;
        event.AcknowledgedAt = ackAt;
        if (input.Note && input.Note.trim().length > 0) {
            let parsedDetails: Record<string, unknown> = {};
            if (event.Details) {
                try {
                    const obj: unknown = JSON.parse(event.Details);
                    if (isRecordObject(obj)) {
                        parsedDetails = obj;
                    }
                } catch {
                    parsedDetails = { priorDetails: event.Details };
                }
            }
            parsedDetails.acknowledgementNote = input.Note.trim();
            event.Details = JSON.stringify(parsedDetails);
        }

        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION,
                allowedEntities: [GRAPH_METRIC_TRIGGER_EVENTS_ENTITY],
                source: 'ServerEngine',
                userId: user.ID,
                targetRecordId: event.ID,
            },
            async () => event.Save(),
        );

        if (!saved) {
            const msg = event.LatestResult?.CompleteMessage ?? 'Failed to persist trigger event acknowledgement.';
            LogError(`GraphAcknowledgeMetricTriggerEventServerOperation: ${msg}`);
            return { Success: false, EventID: eventId, ErrorMessage: msg };
        }

        return {
            Success: true,
            EventID: event.ID,
            Status: event.Status,
            AcknowledgedByUserID: event.AcknowledgedByUserID,
            AcknowledgedAt: ackAt.toISOString(),
        };
    }
}

// ============================================================================
// Per-graph Read security hooks (Decision A55 & A56)
// ============================================================================

/**
 * Resolves the caller's readable graph IDs by delegating directly to {@link GraphEngine}
 * (ADV-7: honors Administrator role, global permissions, and explicit `None` overrides identically
 * to `GraphEngine.CheckGraphPermission`).
 */
export async function LoadReadableGraphIdsForTriggerRead(
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet | null> {
    if (IsProtectedHookSystemUser(user) || user.Type?.trim().toLowerCase() === 'owner') {
        return null;
    }
    await EnsureGraphEngineConfigured(user, provider);
    const readableGraphs = await GraphEngine.Instance.FilterReadableGraphs(
        GraphEngine.Instance.Graphs,
        user,
        undefined,
        provider,
    );
    return new UUIDSet(readableGraphs.map((g) => g.ID));
}

const triggerHooks = CreateProtectedEntityReadHooks({
    EntityName: GRAPH_METRIC_TRIGGERS_ENTITY,
    LogTag: 'GraphMetricTriggerReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => ['ID', 'GraphID'],
    EvaluateRows: async (rows, _params, user, provider): Promise<ProtectedRowDecision[]> => {
        const readable = await LoadReadableGraphIdsForTriggerRead(user, provider);
        if (readable === null) {
            return rows.map(() => ({ Action: 'Keep' }));
        }
        return rows.map((row) => {
            const gid = ReadProtectedRowStringField(row, 'GraphID');
            return gid && readable.Has(gid) ? { Action: 'Keep' } : { Action: 'Drop' };
        });
    },
});

const triggerEventHooks = CreateProtectedEntityReadHooks({
    EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    LogTag: 'GraphMetricTriggerEventReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => ['ID', 'GraphID'],
    EvaluateRows: async (rows, _params, user, provider): Promise<ProtectedRowDecision[]> => {
        const readable = await LoadReadableGraphIdsForTriggerRead(user, provider);
        if (readable === null) {
            return rows.map(() => ({ Action: 'Keep' }));
        }
        return rows.map((row) => {
            const gid = ReadProtectedRowStringField(row, 'GraphID');
            return gid && readable.Has(gid) ? { Action: 'Keep' } : { Action: 'Drop' };
        });
    },
});

let hooksRegistered = false;

/** Idempotently registers A55/A56 per-graph read hooks for Wave 8 Metric Trigger tables. */
export function EnsureGraphMetricTriggerReadHooksRegistered(): void {
    if (hooksRegistered) {
        return;
    }
    hooksRegistered = true;
    triggerHooks.EnsureRegistered();
    triggerEventHooks.EnsureRegistered();
}

EnsureGraphMetricTriggerReadHooksRegistered();

/** Tree-shaking anchor retained by ServerBootstrap manifests. */
export function LoadGraphMetricTriggerServerGuards(): void {
    EnsureGraphMetricTriggerReadHooksRegistered();
}
