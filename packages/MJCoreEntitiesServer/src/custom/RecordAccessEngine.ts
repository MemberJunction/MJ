/**
 * Server engine for cross-entity record access projection, reconciliation, and drift checking.
 *
 * Implements the Tier-2 {@link IRecordAccessProjector} registry and `SyncRecordGrants` /
 * `ReconcileAll` / `CheckGrants` operations backing `mj rls reconcile --rebuild-grants`,
 * `--check-grants`, `--commit-model`, and MJAPI startup drift checks.
 */
import { createHash } from 'node:crypto';
import {
    DatabaseProviderBase,
    EntityInfo,
    IMetadataProvider,
    LogError,
    Metadata,
    RLS_PROTECTED_BOOTSTRAP_ENTITIES,
    UserInfo,
    type EntityRecordAccessModel,
} from '@memberjunction/core';
import type { MJRecordAccessGrantEntity } from '@memberjunction/core-entities';
import { IsRLSHelperViewSourceEntity } from '@memberjunction/generic-database-provider';
import { BaseSingleton, IndexByUUID, IsValidUUID, MJGlobal, NormalizeUUID, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { GetDialect, type DatabasePlatform } from '@memberjunction/sql-dialect';
import {
    BuildCoreEntityIdLookupByName,
    BuildCoreGrantDriftCheckQuery,
    BuildCoreGrantReconcileStatements,
    BuildCoreHierarchyDriftCheckQuery,
    BuildCoreHierarchyReconcileStatements,
    BuildDeclarativeGrantDriftCheckQuery,
    BuildDeclarativeGrantReconcileStatements,
    BuildDeclarativeHierarchySpec,
    BuildDeclarativePoliciesExpectedGrantSelectSql,
    BuildDriftHelperCallQuery,
    BuildDriftHelperPreflightQuery,
    CORE_GRANT_SOURCE_SPECS,
    CORE_HIERARCHY_CLOSURE_SPECS,
    CORE_RECORD_GRANT_CONTAINER_ENTITY_NAMES,
    PG_RECORD_ACCESS_DRIFT_HELPER_NAME,
    RECORD_ACCESS_KEY_MAX_LENGTH,
    RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH,
    ResolveCoreGrantSourceSpecs,
    ResolveCoreHierarchyClosureSpecs,
    SQLSERVER_RECORD_ACCESS_DRIFT_HELPER_NAME,
    SqlParameterCollector,
    type CoreGrantSourceSpec,
    type DeclarativeGrantSourceSpec,
    type DeclarativeHierarchyClosureSpec,
} from './RecordAccessCoreSql';
import {
    DetectCrossEntityParentInheritCycles,
    RECORD_ACCESS_TRIGGER_POLICY_KINDS,
    ValidateEntityAccessPolicyMetadata,
    ValidateEntityFieldHierarchyConfig,
    type EntityAccessPolicyInput,
    type ValidatedEntityAccessPolicy,
} from './recordAccessPolicyValidation';

const SHA256_SURROGATE_PREFIX = 'sha256:';
const CANONICAL_UUID_PATTERN = /^(?:ID\|)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
/** Exact leading/trailing whitespace code points stripped identically across TS, SQL Server TRIM, and PostgreSQL btrim. */
function isCanonicalWhitespace(code: number): boolean {
    return (
        code === 0x20 || // space
        code === 0x09 || // \t
        code === 0x0d || // \r
        code === 0x0a || // \n
        code === 0x0c || // \f
        code === 0x0b || // \v
        code === 0x00a0 // \u00a0
    );
}

/** Linear O(n) leading/trailing canonical whitespace trim (avoids polynomial regex backtracking). */
function trimCanonicalWhitespace(value: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && isCanonicalWhitespace(value.charCodeAt(start))) {
        start++;
    }
    while (end > start && isCanonicalWhitespace(value.charCodeAt(end - 1))) {
        end--;
    }
    return start === 0 && end === value.length ? value : value.slice(start, end);
}
const BROADCAST_PRINCIPAL_TYPES: ReadonlySet<string> = new Set(['Everyone', 'Public']);
const RECORD_DELETE_IN_CHUNK_SIZE = 100; // stays comfortably under SQL Server's 2,100-parameter ceiling

/** Canonical `(RecordUUID, RecordKey)` decomposition matching DB triggers and RLS predicates. */
export interface CanonicalRecordKeyResult {
    readonly RecordUUID: string | null;
    readonly RecordKey: string;
}

/** Canonical Tier-2 grant projection payload (`plans/mj-core-record-access-framework.md §6.2`). */
export interface RecordAccessGrantSpec {
    readonly PrincipalType: MJRecordAccessGrantEntity['PrincipalType'];
    readonly PrincipalID: string | null;
    readonly CanRead: boolean;
    readonly CanUpdate?: boolean;
    readonly CanDelete?: boolean;
    readonly CanShare?: boolean;
    readonly MaxVisibilityTier: MJRecordAccessGrantEntity['MaxVisibilityTier'];
    readonly InheritUpHierarchy?: boolean;
    readonly PropagatesToLinked?: boolean;
    readonly ExpiresAt?: Date | null;
}

/** Per-entity reconciliation summary (`plans/mj-core-record-access-framework.md §6.2`). */
export interface RecordAccessReconcileResult {
    readonly EntityName: string;
    readonly RecordsScanned: number;
    readonly GrantsUpserted: number;
    readonly GrantsDeleted: number;
}

/** Tier-2 stateful projector contract implemented by domain modules (`§6.2`). */
export interface IRecordAccessProjector {
    readonly SupportedEntities: readonly string[];
    SyncRecordGrants(
        entityName: string,
        recordKey: string,
        sourceKind: MJRecordAccessGrantEntity['SourceKind'],
        sourceEntityName: string,
        sourceRecordKey: string,
        grants: readonly RecordAccessGrantSpec[],
        contextUser: UserInfo
    ): Promise<void>;
    ReconcileAll(contextUser: UserInfo, entityName?: string): Promise<RecordAccessReconcileResult>;
    /** Optional read-only drift verification hook integrated into `mj rls reconcile --check-grants`. */
    CheckDrift?(contextUser: UserInfo, entityName?: string): Promise<readonly RecordAccessSourceDriftDetail[]>;
}

/**
 * Optional `@RegisterClass`-discoverable base class for Tier-2 projectors so domain
 * packages can auto-register via ClassFactory without manual startup wiring.
 */
export abstract class BaseRecordAccessProjector implements IRecordAccessProjector {
    abstract readonly SupportedEntities: readonly string[];
    abstract SyncRecordGrants(
        entityName: string,
        recordKey: string,
        sourceKind: MJRecordAccessGrantEntity['SourceKind'],
        sourceEntityName: string,
        sourceRecordKey: string,
        grants: readonly RecordAccessGrantSpec[],
        contextUser: UserInfo
    ): Promise<void>;
    abstract ReconcileAll(contextUser: UserInfo, entityName?: string): Promise<RecordAccessReconcileResult>;
}

/** Drift comparison result for one grant source or hierarchy closure partition. */
export interface RecordAccessSourceDriftDetail {
    readonly SourceName: string;
    readonly TargetEntityName: string | null;
    readonly ExpectedCount: number;
    readonly ActualCount: number;
    readonly MissingCount: number;
    readonly OrphanedCount: number;
    readonly StaleCount: number;
    readonly ExpectedChecksum: string;
    readonly ActualChecksum: string;
    readonly HasDrift: boolean;
}

/** Indicates whether a drift probe executed cleanly or could not inspect one or more sources. */
export type RecordAccessDriftProbeStatus = 'checked' | 'not_checked';

/** Aggregate read-only drift report emitted by `RecordAccessEngine.CheckGrants`. */
export interface RecordAccessDriftReport {
    readonly Healthy: boolean;
    readonly CheckedAt: Date;
    readonly EntityFilter: string | null;
    readonly Sources: readonly RecordAccessSourceDriftDetail[];
    readonly TotalMissing: number;
    readonly TotalOrphaned: number;
    readonly TotalStale: number;
    readonly Errors: readonly string[];
    readonly ProbeStatus?: RecordAccessDriftProbeStatus;
}

export interface RecordAccessCheckGrantsOptions {
    readonly EntityName?: string;
    /** Optional explicit declarative policies (skips DB EntityAccessPolicy load in pure unit tests). */
    readonly AccessPolicies?: readonly EntityAccessPolicyInput[];
    /**
     * When `true` (used by MJAPI's non-exempt startup probe), checks table privileges first:
     * runs direct live-policy queries when the login can read `RecordAccessGrant` and
     * `RecordHierarchyClosure`, and otherwise falls back to the count-only DB drift helper
     * (`fn_mj_rls_check_record_access_drift` / `sp_mj_rls_check_record_access_drift`) so
     * non-bypass runtime logins never emit repeated permission-denied query errors.
     */
    readonly PreferPrivilegedDriftHelper?: boolean;
}

export interface RecordAccessRebuildGrantsOptions {
    readonly EntityName?: string;
    readonly CommitModel?: boolean;
    /** Optional explicit declarative policies (skips DB EntityAccessPolicy load in pure unit tests). */
    readonly AccessPolicies?: readonly EntityAccessPolicyInput[];
}

export interface RecordAccessRebuildResult {
    readonly Success: boolean;
    readonly EntityFilter: string | null;
    readonly CoreResults: readonly RecordAccessReconcileResult[];
    readonly ProjectorResults: readonly RecordAccessReconcileResult[];
    readonly ModelCommittedEntities: readonly string[];
    readonly DriftAfter: RecordAccessDriftReport | null;
    readonly Errors: readonly string[];
    readonly Warnings: readonly string[];
}

/** Minimal database execution surface required by `RecordAccessEngine` (supports real & mock providers). */
export interface RecordAccessSqlExecutor {
    readonly PlatformKey: DatabasePlatform;
    readonly Entities: EntityInfo[];
    EntityByName(name: string): EntityInfo | undefined;
    ExecuteSQL<T>(
        query: string,
        parameters?: unknown[],
        options?: { description?: string; ignoreLogging?: boolean; isMutation?: boolean },
        contextUser?: UserInfo
    ): Promise<Array<T>>;
    BeginTransaction(): Promise<void>;
    CommitTransaction(): Promise<void>;
    RollbackTransaction(): Promise<void>;
}

interface ExistingGrantRow {
    ID: string;
    RecordUUID: string | null;
    PrincipalType: MJRecordAccessGrantEntity['PrincipalType'];
    PrincipalID: string | null;
    CanRead: boolean | number;
    CanUpdate: boolean | number;
    CanDelete: boolean | number;
    CanShare: boolean | number;
    MaxVisibilityTier: number;
    InheritUpHierarchy: boolean | number;
    PropagatesToLinked: boolean | number;
    ExpiresAt: Date | string | null;
}

interface NormalizedGrantRow {
    readonly PrincipalType: MJRecordAccessGrantEntity['PrincipalType'];
    readonly PrincipalID: string | null;
    readonly CanRead: boolean;
    readonly CanUpdate: boolean;
    readonly CanDelete: boolean;
    readonly CanShare: boolean;
    readonly MaxVisibilityTier: MJRecordAccessGrantEntity['MaxVisibilityTier'];
    readonly InheritUpHierarchy: boolean;
    readonly PropagatesToLinked: boolean;
    readonly ExpiresAt: Date | null;
}

interface DriftQueryRow {
    SourceName?: string | null;
    TargetEntityName?: string | null;
    ExpectedCount?: number | string;
    ActualCount?: number | string;
    MissingCount?: number | string;
    OrphanedCount?: number | string;
    StaleCount?: number | string;
    ExpectedChecksum?: string | null;
    ActualChecksum?: string | null;
    ViolationCount?: number | string;
}

interface DriftHelperPreflightRow {
    HasHelper?: boolean | number;
    CanExecuteHelper?: boolean | number;
    CanReadGrants?: boolean | number;
    CanReadClosures?: boolean | number;
}

/**
 * Normalizes a raw target record key (`<uuid>`, `'ID|<uuid>'`, composite key, or > 350 UTF-8 bytes)
 * into `{ RecordUUID, RecordKey }` matching SQL Server and PostgreSQL projection triggers bit-for-bit.
 */
export function CanonicalizeRecordKeyAndUUID(rawKey: string): CanonicalRecordKeyResult {
    const trimmed = typeof rawKey === 'string' ? trimCanonicalWhitespace(rawKey) : '';
    if (trimmed.length === 0) {
        throw new Error('RecordAccessEngine: recordKey must be a non-empty string.');
    }
    const uuidMatch = CANONICAL_UUID_PATTERN.exec(trimmed);
    if (uuidMatch) {
        const canonicalUuid = NormalizeUUID(uuidMatch[1]);
        return {
            RecordUUID: canonicalUuid,
            RecordKey: canonicalUuid,
        };
    }
    const normalizedRaw = trimmed.toLowerCase();
    if (Buffer.byteLength(normalizedRaw, 'utf8') <= RECORD_ACCESS_KEY_MAX_LENGTH) {
        return {
            RecordUUID: null,
            RecordKey: normalizedRaw,
        };
    }
    const digest = createHash('sha256').update(normalizedRaw, 'utf8').digest('hex');
    return {
        RecordUUID: null,
        RecordKey: `${SHA256_SURROGATE_PREFIX}${digest}`,
    };
}

/**
 * Normalizes a provenance source record key bounded to `RecordAccessGrant.SourceRecordKey` (`250` UTF-8 bytes).
 */
export function CanonicalizeSourceRecordKey(rawKey: string): string {
    const trimmed = typeof rawKey === 'string' ? trimCanonicalWhitespace(rawKey) : '';
    if (trimmed.length === 0) {
        throw new Error('RecordAccessEngine: sourceRecordKey must be a non-empty string.');
    }
    const uuidMatch = CANONICAL_UUID_PATTERN.exec(trimmed);
    if (uuidMatch) {
        return NormalizeUUID(uuidMatch[1]);
    }
    const normalizedRaw = trimmed.toLowerCase();
    if (Buffer.byteLength(normalizedRaw, 'utf8') <= RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH) {
        return normalizedRaw;
    }
    const digest = createHash('sha256').update(normalizedRaw, 'utf8').digest('hex');
    return `${SHA256_SURROGATE_PREFIX}${digest}`;
}

function toCountNumber(val: number | string | null | undefined): number {
    if (val === null || val === undefined) {
        return 0;
    }
    const parsed = typeof val === 'number' ? val : Number(val);
    return Number.isFinite(parsed) ? parsed : 0;
}

function toBooleanFlag(val: boolean | number | null | undefined): boolean {
    return val === true || val === 1;
}

function normalizeExpiresAt(val: Date | string | null | undefined): Date | null {
    if (val === null || val === undefined) {
        return null;
    }
    const dt = val instanceof Date ? val : new Date(val);
    if (Number.isNaN(dt.getTime())) {
        throw new Error(`RecordAccessEngine: invalid ExpiresAt timestamp '${String(val)}'.`);
    }
    return dt;
}

function datesEqual(a: Date | null, b: Date | null): boolean {
    if (a === null && b === null) {
        return true;
    }
    if (a === null || b === null) {
        return false;
    }
    return a.getTime() === b.getTime();
}

function validateAndCoalesceGrantSpecs(grants: readonly RecordAccessGrantSpec[]): NormalizedGrantRow[] {
    const coalesced = new Map<string, NormalizedGrantRow>();
    for (const grant of grants) {
        const isBroadcast = BROADCAST_PRINCIPAL_TYPES.has(grant.PrincipalType);
        let normalizedPrincipalId: string | null = null;
        if (isBroadcast) {
            if (grant.PrincipalID !== null && grant.PrincipalID !== undefined && grant.PrincipalID.trim().length > 0) {
                throw new Error(
                    `RecordAccessEngine: PrincipalType '${grant.PrincipalType}' requires PrincipalID to be null.`
                );
            }
        } else {
            if (!grant.PrincipalID || !IsValidUUID(grant.PrincipalID)) {
                throw new Error(
                    `RecordAccessEngine: PrincipalType '${grant.PrincipalType}' requires a valid UUID PrincipalID.`
                );
            }
            normalizedPrincipalId = NormalizeUUID(grant.PrincipalID);
        }

        const nextRow: NormalizedGrantRow = {
            PrincipalType: grant.PrincipalType,
            PrincipalID: normalizedPrincipalId,
            CanRead: Boolean(grant.CanRead),
            CanUpdate: Boolean(grant.CanUpdate),
            CanDelete: Boolean(grant.CanDelete),
            CanShare: Boolean(grant.CanShare),
            MaxVisibilityTier: grant.MaxVisibilityTier,
            InheritUpHierarchy: Boolean(grant.InheritUpHierarchy),
            PropagatesToLinked: grant.PropagatesToLinked !== false,
            ExpiresAt: normalizeExpiresAt(grant.ExpiresAt),
        };

        const mapKey = `${nextRow.PrincipalType}|${nextRow.PrincipalID ?? 'NULL'}`;
        const prev = coalesced.get(mapKey);
        if (!prev) {
            coalesced.set(mapKey, nextRow);
        } else {
            const combinedTier = Math.max(prev.MaxVisibilityTier, nextRow.MaxVisibilityTier) as MJRecordAccessGrantEntity['MaxVisibilityTier'];
            const combinedExpiry =
                prev.ExpiresAt === null || nextRow.ExpiresAt === null
                    ? null
                    : prev.ExpiresAt.getTime() >= nextRow.ExpiresAt.getTime()
                      ? prev.ExpiresAt
                      : nextRow.ExpiresAt;
            coalesced.set(mapKey, {
                PrincipalType: prev.PrincipalType,
                PrincipalID: prev.PrincipalID,
                CanRead: prev.CanRead || nextRow.CanRead,
                CanUpdate: prev.CanUpdate || nextRow.CanUpdate,
                CanDelete: prev.CanDelete || nextRow.CanDelete,
                CanShare: prev.CanShare || nextRow.CanShare,
                MaxVisibilityTier: combinedTier,
                InheritUpHierarchy: prev.InheritUpHierarchy || nextRow.InheritUpHierarchy,
                PropagatesToLinked: prev.PropagatesToLinked || nextRow.PropagatesToLinked,
                ExpiresAt: combinedExpiry,
            });
        }
    }
    return [...coalesced.values()];
}

function grantRowMatchesSpec(
    existing: ExistingGrantRow,
    desired: NormalizedGrantRow,
    expectedRecordUuid: string | null
): boolean {
    const existingUuid = existing.RecordUUID ? NormalizeUUID(existing.RecordUUID) : null;
    const normalizedTargetUuid = expectedRecordUuid ? NormalizeUUID(expectedRecordUuid) : null;
    if (existingUuid !== normalizedTargetUuid) {
        return false;
    }
    return (
        toBooleanFlag(existing.CanRead) === desired.CanRead &&
        toBooleanFlag(existing.CanUpdate) === desired.CanUpdate &&
        toBooleanFlag(existing.CanDelete) === desired.CanDelete &&
        toBooleanFlag(existing.CanShare) === desired.CanShare &&
        Number(existing.MaxVisibilityTier) === desired.MaxVisibilityTier &&
        toBooleanFlag(existing.InheritUpHierarchy) === desired.InheritUpHierarchy &&
        toBooleanFlag(existing.PropagatesToLinked) === desired.PropagatesToLinked &&
        datesEqual(normalizeExpiresAt(existing.ExpiresAt), desired.ExpiresAt)
    );
}

/**
 * Coordinates Tier-1 Core backfill/drift verification (`mj rls reconcile`) and
 * Tier-2 {@link IRecordAccessProjector} projection into `__mj.RecordAccessGrant`.
 */
export class RecordAccessEngine extends BaseSingleton<RecordAccessEngine> {
    private readonly _manualProjectors: Set<IRecordAccessProjector> = new Set();
    private _lastDriftReport: RecordAccessDriftReport | null = null;

    public static get Instance(): RecordAccessEngine {
        return super.getInstance<RecordAccessEngine>();
    }

    /** Most recent drift check report produced during startup probing or explicit `CheckGrants`. */
    public get LastDriftReport(): RecordAccessDriftReport | null {
        return this._lastDriftReport;
    }

    /** Registers a Tier-2 projector instance for `ReconcileAll` and optional drift checks. */
    public RegisterProjector(projector: IRecordAccessProjector): void {
        this._manualProjectors.add(projector);
    }

    /** Removes a previously registered projector instance (primarily for test isolation). */
    public UnregisterProjector(projector: IRecordAccessProjector): void {
        this._manualProjectors.delete(projector);
    }

    /** Clears manually registered projectors and cached health state (tests only). */
    public ResetForTesting(): void {
        this._manualProjectors.clear();
        this._lastDriftReport = null;
    }

    /** Returns all manually registered and `@RegisterClass(BaseRecordAccessProjector)` projectors. */
    public GetRegisteredProjectors(): readonly IRecordAccessProjector[] {
        const result: IRecordAccessProjector[] = [...this._manualProjectors];
        const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseRecordAccessProjector) ?? [];
        for (const reg of regs) {
            const inst = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRecordAccessProjector>(
                BaseRecordAccessProjector,
                reg.Key
            );
            if (inst && !result.includes(inst)) {
                result.push(inst);
            }
        }
        return result;
    }

    /**
     * Atomically replaces all grants in `__mj.RecordAccessGrant` matching
     * `(entityName, recordKey, sourceKind, sourceEntityName, sourceRecordKey)` with `grants`.
     */
    public async SyncRecordGrants(
        entityName: string,
        recordKey: string,
        sourceKind: MJRecordAccessGrantEntity['SourceKind'],
        sourceEntityName: string,
        sourceRecordKey: string,
        grants: readonly RecordAccessGrantSpec[],
        contextUser: UserInfo,
        provider?: IMetadataProvider | RecordAccessSqlExecutor
    ): Promise<void> {
        await this.SyncRecordGrantsWithStats(
            entityName,
            recordKey,
            sourceKind,
            sourceEntityName,
            sourceRecordKey,
            grants,
            contextUser,
            provider
        );
    }

    /** Same transactional sync as {@link SyncRecordGrants}, returning `{ GrantsUpserted, GrantsDeleted }` counts. */
    public async SyncRecordGrantsWithStats(
        entityName: string,
        recordKey: string,
        sourceKind: MJRecordAccessGrantEntity['SourceKind'],
        sourceEntityName: string,
        sourceRecordKey: string,
        grants: readonly RecordAccessGrantSpec[],
        contextUser: UserInfo,
        provider?: IMetadataProvider | RecordAccessSqlExecutor
    ): Promise<{ GrantsUpserted: number; GrantsDeleted: number }> {
        const sqlExec = this.resolveSqlExecutor(provider);
        const targetEntity = sqlExec.EntityByName(entityName);
        if (!targetEntity) {
            throw new Error(`RecordAccessEngine.SyncRecordGrants: unknown target entity '${entityName}'.`);
        }
        const sourceEntity = sqlExec.EntityByName(sourceEntityName);
        if (!sourceEntity) {
            throw new Error(`RecordAccessEngine.SyncRecordGrants: unknown source entity '${sourceEntityName}'.`);
        }

        const canonicalTarget = CanonicalizeRecordKeyAndUUID(recordKey);
        const canonicalSourceKey = CanonicalizeSourceRecordKey(sourceRecordKey);
        const desired = validateAndCoalesceGrantSpecs(grants);
        const platform = this.resolveDialectPlatform(sqlExec);
        const dialect = GetDialect(platform);
        const coreSchema = this.resolveCoreSchema(sqlExec);
        const ragTbl = dialect.Writer.QuoteSchema(coreSchema, 'RecordAccessGrant');
        const qi = (c: string): string => dialect.Writer.QuoteIdentifier(c);

        const entitiesById = IndexByUUID(sqlExec.Entities ?? [], (e) => e.ID);

        await sqlExec.BeginTransaction();
        try {
            const selectCollector = new SqlParameterCollector(platform);
            const selectSql =
                `SELECT ${qi('ID')}, ${qi('RecordUUID')}, ${qi('PrincipalType')}, ${qi('PrincipalID')}, ` +
                `${qi('CanRead')}, ${qi('CanUpdate')}, ${qi('CanDelete')}, ${qi('CanShare')}, ` +
                `${qi('MaxVisibilityTier')}, ${qi('InheritUpHierarchy')}, ${qi('PropagatesToLinked')}, ${qi('ExpiresAt')} ` +
                `FROM ${ragTbl} ` +
                `WHERE ${qi('EntityID')} = ${selectCollector.Bind(targetEntity.ID)} ` +
                `AND ${qi('RecordKey')} = ${selectCollector.Bind(canonicalTarget.RecordKey)} ` +
                `AND ${qi('SourceKind')} = ${selectCollector.Bind(sourceKind)} ` +
                `AND ${qi('SourceEntityID')} = ${selectCollector.Bind(sourceEntity.ID)} ` +
                `AND ${qi('SourceRecordKey')} = ${selectCollector.Bind(canonicalSourceKey)}`;

            const existingRows = await sqlExec.ExecuteSQL<ExistingGrantRow>(
                selectSql,
                selectCollector.Parameters,
                { description: `SyncRecordGrants lookup (${entityName})`, ignoreLogging: true },
                contextUser
            );

            const desiredByPrincipal = new Map<string, NormalizedGrantRow>();
            for (const row of desired) {
                desiredByPrincipal.set(`${row.PrincipalType}|${row.PrincipalID ?? 'NULL'}`, row);
            }

            const existingByPrincipal = new Map<string, ExistingGrantRow>();
            const deleteIds: string[] = [];
            for (const row of existingRows) {
                const key = `${row.PrincipalType}|${row.PrincipalID ? NormalizeUUID(row.PrincipalID) : 'NULL'}`;
                if (!desiredByPrincipal.has(key) || existingByPrincipal.has(key)) {
                    deleteIds.push(row.ID);
                } else {
                    existingByPrincipal.set(key, row);
                }
            }

            let grantsDeleted = 0;
            for (let i = 0; i < deleteIds.length; i += RECORD_DELETE_IN_CHUNK_SIZE) {
                const chunk = deleteIds.slice(i, i + RECORD_DELETE_IN_CHUNK_SIZE);
                const delCollector = new SqlParameterCollector(platform);
                const inExpr = chunk.map((id) => delCollector.Bind(id)).join(', ');
                await sqlExec.ExecuteSQL(
                    `DELETE FROM ${ragTbl} WHERE ${qi('ID')} IN (${inExpr})`,
                    delCollector.Parameters,
                    { description: `SyncRecordGrants delete stale (${entityName})`, isMutation: true },
                    contextUser
                );
                grantsDeleted += chunk.length;
            }

            let grantsUpserted = 0;
            for (const [key, spec] of desiredByPrincipal) {
                const current = existingByPrincipal.get(key);
                if (current) {
                    if (grantRowMatchesSpec(current, spec, canonicalTarget.RecordUUID)) {
                        continue;
                    }
                    const updCollector = new SqlParameterCollector(platform);
                    const updSql =
                        `UPDATE ${ragTbl} SET ` +
                        `${qi('RecordUUID')} = ${updCollector.BindNullable(canonicalTarget.RecordUUID)}, ` +
                        `${qi('CanRead')} = ${updCollector.Bind(spec.CanRead)}, ` +
                        `${qi('CanUpdate')} = ${updCollector.Bind(spec.CanUpdate)}, ` +
                        `${qi('CanDelete')} = ${updCollector.Bind(spec.CanDelete)}, ` +
                        `${qi('CanShare')} = ${updCollector.Bind(spec.CanShare)}, ` +
                        `${qi('MaxVisibilityTier')} = ${updCollector.Bind(spec.MaxVisibilityTier)}, ` +
                        `${qi('InheritUpHierarchy')} = ${updCollector.Bind(spec.InheritUpHierarchy)}, ` +
                        `${qi('PropagatesToLinked')} = ${updCollector.Bind(spec.PropagatesToLinked)}, ` +
                        `${qi('ExpiresAt')} = ${updCollector.BindNullable(spec.ExpiresAt)} ` +
                        `WHERE ${qi('ID')} = ${updCollector.Bind(current.ID)}`;
                    await sqlExec.ExecuteSQL(
                        updSql,
                        updCollector.Parameters,
                        { description: `SyncRecordGrants update (${entityName})`, isMutation: true },
                        contextUser
                    );
                    grantsUpserted++;
                } else {
                    const insCollector = new SqlParameterCollector(platform);
                    const cols = [
                        'EntityID',
                        'RecordUUID',
                        'RecordKey',
                        'PrincipalType',
                        'PrincipalID',
                        'CanRead',
                        'CanUpdate',
                        'CanDelete',
                        'CanShare',
                        'MaxVisibilityTier',
                        'InheritUpHierarchy',
                        'PropagatesToLinked',
                        'SourceKind',
                        'SourceEntityID',
                        'SourceRecordKey',
                        'ExpiresAt',
                    ];
                    const vals = [
                        insCollector.Bind(targetEntity.ID),
                        insCollector.BindNullable(canonicalTarget.RecordUUID),
                        insCollector.Bind(canonicalTarget.RecordKey),
                        insCollector.Bind(spec.PrincipalType),
                        insCollector.BindNullable(spec.PrincipalID),
                        insCollector.Bind(spec.CanRead),
                        insCollector.Bind(spec.CanUpdate),
                        insCollector.Bind(spec.CanDelete),
                        insCollector.Bind(spec.CanShare),
                        insCollector.Bind(spec.MaxVisibilityTier),
                        insCollector.Bind(spec.InheritUpHierarchy),
                        insCollector.Bind(spec.PropagatesToLinked),
                        insCollector.Bind(sourceKind),
                        insCollector.Bind(sourceEntity.ID),
                        insCollector.Bind(canonicalSourceKey),
                        insCollector.BindNullable(spec.ExpiresAt),
                    ];
                    const insSql =
                        `INSERT INTO ${ragTbl} (${cols.map(qi).join(', ')}) VALUES (${vals.join(', ')})`;
                    await sqlExec.ExecuteSQL(
                        insSql,
                        insCollector.Parameters,
                        { description: `SyncRecordGrants insert (${entityName})`, isMutation: true },
                        contextUser
                    );
                    grantsUpserted++;
                }
            }

            await sqlExec.CommitTransaction();
            return { GrantsUpserted: grantsUpserted, GrantsDeleted: grantsDeleted };
        } catch (err) {
            await sqlExec.RollbackTransaction();
            throw err;
        }
    }

    /**
     * Read-only drift probe comparing Core sources (`AccessControlRule`, `ResourcePermission`,
     * `ArtifactPermission`, `CollectionPermission`, `Collection.OwnerID`, plus `Employee` &
     * `Collection` closures) and any Tier-2 projectors implementing `CheckDrift` against DB state.
     */
    public async CheckGrants(
        contextUser: UserInfo,
        options?: RecordAccessCheckGrantsOptions,
        provider?: IMetadataProvider | RecordAccessSqlExecutor
    ): Promise<RecordAccessDriftReport> {
        const sqlExec = this.resolveSqlExecutor(provider);
        const platform = this.resolveDialectPlatform(sqlExec);
        const coreSchema = this.resolveCoreSchema(sqlExec);
        const targetEntity = this.resolveOptionalTargetEntity(sqlExec, options?.EntityName);

        const sources: RecordAccessSourceDriftDetail[] = [];
        const errors: string[] = [];
        let queryErrorCount = 0;

        if (options?.PreferPrivilegedDriftHelper && !targetEntity && options?.AccessPolicies === undefined) {
            const helperOutcome = await this.tryCheckGrantsViaPrivilegedHelper(
                sqlExec,
                platform,
                coreSchema,
                sources,
                errors,
                contextUser
            );
            if (helperOutcome.Handled) {
                queryErrorCount += helperOutcome.QueryErrorCount;
                if (helperOutcome.RunProjectors) {
                    queryErrorCount += await this.runProjectorDriftChecks(targetEntity, sources, errors, contextUser);
                }
                return this.finalizeDriftReport(targetEntity, sources, errors, queryErrorCount);
            }
        }

        const entityIdsByName = BuildCoreEntityIdLookupByName(sqlExec.Entities);
        const resolvedGrantSpecs = ResolveCoreGrantSourceSpecs(sqlExec.Entities);
        const matchingGrantSpecs = this.selectGrantSpecsForTarget(targetEntity, resolvedGrantSpecs);
        for (const spec of matchingGrantSpecs) {
            const targetIdFilter = spec.FixedTargetEntityID ? null : (targetEntity?.ID ?? null);
            const stmt = BuildCoreGrantDriftCheckQuery(platform, coreSchema, spec, targetIdFilter, entityIdsByName);
            const ok = await this.executeGrantDriftQuery(
                sqlExec,
                spec.DisplayName,
                targetEntity?.Name ?? spec.FixedTargetEntityName,
                stmt,
                sources,
                errors,
                contextUser
            );
            if (!ok) {
                queryErrorCount++;
            }
        }

        const { Policies: declarativePolicies, Errors: policyErrors } = await this.loadValidatedActivePolicies(
            sqlExec,
            platform,
            coreSchema,
            targetEntity,
            options?.AccessPolicies,
            contextUser
        );
        if (policyErrors.length > 0) {
            errors.push(...policyErrors);
            queryErrorCount += policyErrors.length;
        }

        const declarativeGrantSpecs = this.buildDeclarativeGrantSourceSpecs(
            platform,
            coreSchema,
            declarativePolicies,
            resolvedGrantSpecs
        );
        for (const dSpec of declarativeGrantSpecs) {
            const targetIdFilter = dSpec.FixedTargetEntityID ? null : (targetEntity?.ID ?? null);
            const stmt = BuildDeclarativeGrantDriftCheckQuery(platform, coreSchema, dSpec, targetIdFilter);
            const ok = await this.executeGrantDriftQuery(
                sqlExec,
                dSpec.DisplayName,
                targetEntity?.Name ?? dSpec.FixedTargetEntityName,
                stmt,
                sources,
                errors,
                contextUser
            );
            if (!ok) {
                queryErrorCount++;
            }
        }

        const { Specs: closureSpecs, Errors: closureConfigErrors } = this.collectAllHierarchyClosureSpecs(
            sqlExec,
            platform,
            targetEntity
        );
        if (closureConfigErrors.length > 0) {
            errors.push(...closureConfigErrors);
            queryErrorCount += closureConfigErrors.length;
        }

        for (const hSpec of closureSpecs) {
            const stmt = BuildCoreHierarchyDriftCheckQuery(platform, coreSchema, hSpec);
            try {
                const rows = await sqlExec.ExecuteSQL<DriftQueryRow>(
                    stmt.Sql,
                    stmt.Parameters,
                    { description: `RecordHierarchyClosure drift check (${hSpec.EntityName})`, ignoreLogging: true },
                    contextUser
                );
                const row = rows[0] ?? {};
                const violations = toCountNumber(row.ViolationCount);
                if (violations > 0) {
                    const maxD = hSpec.MaxClosureDepth ?? 32;
                    errors.push(
                        `Hierarchy integrity violation in '${hSpec.EntityName}.${hSpec.ParentColumn}': ${violations} cycle or depth > ${maxD} edge(s) detected.`
                    );
                }
                const expectedCount = toCountNumber(row.ExpectedCount);
                const actualCount = toCountNumber(row.ActualCount);
                const missingCount = toCountNumber(row.MissingCount);
                const orphanedCount = toCountNumber(row.OrphanedCount);
                const staleCount = toCountNumber(row.StaleCount);
                const expectedChecksum = String(row.ExpectedChecksum ?? '0');
                const actualChecksum = String(row.ActualChecksum ?? '0');
                const hasDrift =
                    violations > 0 ||
                    missingCount > 0 ||
                    orphanedCount > 0 ||
                    staleCount > 0 ||
                    expectedCount !== actualCount ||
                    expectedChecksum !== actualChecksum;
                sources.push({
                    SourceName: hSpec.SourceName,
                    TargetEntityName: hSpec.EntityName,
                    ExpectedCount: expectedCount,
                    ActualCount: actualCount,
                    MissingCount: missingCount,
                    OrphanedCount: orphanedCount,
                    StaleCount: staleCount,
                    ExpectedChecksum: expectedChecksum,
                    ActualChecksum: actualChecksum,
                    HasDrift: hasDrift,
                });
            } catch (err) {
                queryErrorCount++;
                errors.push(
                    `Failed checking closure drift for '${hSpec.EntityName}': ${err instanceof Error ? err.message : String(err)}`
                );
            }
        }

        queryErrorCount += await this.runProjectorDriftChecks(targetEntity, sources, errors, contextUser);

        return this.finalizeDriftReport(targetEntity, sources, errors, queryErrorCount);
    }

    private finalizeDriftReport(
        targetEntity: EntityInfo | null,
        sources: RecordAccessSourceDriftDetail[],
        errors: string[],
        queryErrorCount: number
    ): RecordAccessDriftReport {
        let totalMissing = 0;
        let totalOrphaned = 0;
        let totalStale = 0;
        let anyDrift = false;
        for (const s of sources) {
            totalMissing += s.MissingCount;
            totalOrphaned += s.OrphanedCount;
            totalStale += s.StaleCount;
            if (s.HasDrift) {
                anyDrift = true;
            }
        }

        const report: RecordAccessDriftReport = {
            Healthy: !anyDrift && errors.length === 0,
            CheckedAt: new Date(),
            EntityFilter: targetEntity?.Name ?? null,
            Sources: sources,
            TotalMissing: totalMissing,
            TotalOrphaned: totalOrphaned,
            TotalStale: totalStale,
            Errors: errors,
            ProbeStatus: queryErrorCount === 0 ? 'checked' : 'not_checked',
        };
        if (!targetEntity) {
            this._lastDriftReport = report;
        }
        return report;
    }

    private async runProjectorDriftChecks(
        targetEntity: EntityInfo | null,
        sources: RecordAccessSourceDriftDetail[],
        errors: string[],
        contextUser: UserInfo
    ): Promise<number> {
        let queryErrorCount = 0;
        for (const projector of this.GetRegisteredProjectors()) {
            if (typeof projector.CheckDrift !== 'function') {
                continue;
            }
            if (targetEntity && !projector.SupportedEntities.some((n) => n.toLowerCase() === targetEntity.Name.toLowerCase())) {
                continue;
            }
            try {
                const projDetails = await projector.CheckDrift(contextUser, targetEntity?.Name);
                sources.push(...projDetails);
            } catch (err) {
                queryErrorCount++;
                errors.push(
                    `Tier-2 projector CheckDrift failed: ${err instanceof Error ? err.message : String(err)}`
                );
            }
        }
        return queryErrorCount;
    }

    private async tryCheckGrantsViaPrivilegedHelper(
        sqlExec: RecordAccessSqlExecutor,
        platform: 'sqlserver' | 'postgresql',
        coreSchema: string,
        sources: RecordAccessSourceDriftDetail[],
        errors: string[],
        contextUser: UserInfo
    ): Promise<{ Handled: boolean; QueryErrorCount: number; RunProjectors: boolean }> {
        const helperDisplayName =
            platform === 'postgresql'
                ? `${coreSchema}.${PG_RECORD_ACCESS_DRIFT_HELPER_NAME}()`
                : `${coreSchema}.${SQLSERVER_RECORD_ACCESS_DRIFT_HELPER_NAME}`;
        let preflightRow: DriftHelperPreflightRow | undefined;
        try {
            const preflightSql = BuildDriftHelperPreflightQuery(platform, coreSchema);
            const preflightRows = await sqlExec.ExecuteSQL<DriftHelperPreflightRow>(
                preflightSql,
                [],
                { description: 'RecordAccess drift probe privilege preflight', ignoreLogging: true },
                contextUser
            );
            preflightRow = preflightRows[0];
        } catch (err) {
            errors.push(
                `RecordAccess grant drift probe preflight failed: ${err instanceof Error ? err.message : String(err)}. ` +
                    `Run \`mj rls reconcile --check-grants\` with an exempt login to inspect grant parity.`
            );
            return { Handled: true, QueryErrorCount: 1, RunProjectors: false };
        }

        if (!preflightRow) {
            return { Handled: false, QueryErrorCount: 0, RunProjectors: false };
        }

        const hasHelper = toBooleanFlag(preflightRow.HasHelper);
        const canExecuteHelper = toBooleanFlag(preflightRow.CanExecuteHelper);
        const canReadGrants = toBooleanFlag(preflightRow.CanReadGrants);
        const canReadClosures = toBooleanFlag(preflightRow.CanReadClosures);

        // Use direct queries when the login can read both tables so live EntityAccessPolicy rows are checked.
        if (canReadGrants && canReadClosures) {
            return { Handled: false, QueryErrorCount: 0, RunProjectors: false };
        }

        if (hasHelper && canExecuteHelper) {
            try {
                const callSql = BuildDriftHelperCallQuery(platform, coreSchema);
                const rows = await sqlExec.ExecuteSQL<DriftQueryRow>(
                    callSql,
                    [],
                    { description: 'RecordAccess drift check via count-only helper', ignoreLogging: true },
                    contextUser
                );
                for (const row of rows) {
                    const sourceName = String(row.SourceName ?? 'UnknownSource');
                    const targetEntityName = row.TargetEntityName ? String(row.TargetEntityName) : null;
                    const violations = toCountNumber(row.ViolationCount);
                    if (violations > 0) {
                        errors.push(
                            `Hierarchy integrity violation in '${targetEntityName ?? sourceName}': ${violations} cycle or depth violation(s) detected.`
                        );
                    }
                    const expectedCount = toCountNumber(row.ExpectedCount);
                    const actualCount = toCountNumber(row.ActualCount);
                    const missingCount = toCountNumber(row.MissingCount);
                    const orphanedCount = toCountNumber(row.OrphanedCount);
                    const staleCount = toCountNumber(row.StaleCount);
                    const expectedChecksum = String(row.ExpectedChecksum ?? '0');
                    const actualChecksum = String(row.ActualChecksum ?? '0');
                    const hasDrift =
                        violations > 0 ||
                        missingCount > 0 ||
                        orphanedCount > 0 ||
                        staleCount > 0 ||
                        expectedCount !== actualCount ||
                        expectedChecksum !== actualChecksum;
                    sources.push({
                        SourceName: sourceName,
                        TargetEntityName: targetEntityName,
                        ExpectedCount: expectedCount,
                        ActualCount: actualCount,
                        MissingCount: missingCount,
                        OrphanedCount: orphanedCount,
                        StaleCount: staleCount,
                        ExpectedChecksum: expectedChecksum,
                        ActualChecksum: actualChecksum,
                        HasDrift: hasDrift,
                    });
                }
                return { Handled: true, QueryErrorCount: 0, RunProjectors: true };
            } catch (err) {
                errors.push(
                    `Failed executing RecordAccess drift-check helper '${helperDisplayName}': ${err instanceof Error ? err.message : String(err)}. ` +
                        `Re-run \`mj rls reconcile\` to refresh the count-only drift-check helper, or run \`mj rls reconcile --check-grants\` with an exempt login.`
                );
                return { Handled: true, QueryErrorCount: 1, RunProjectors: false };
            }
        }

        const detail = hasHelper
            ? `runtime login lacks EXECUTE on '${helperDisplayName}' and cannot read RecordAccessGrant/RecordHierarchyClosure directly`
            : `count-only drift-check helper '${helperDisplayName}' is not installed and runtime login cannot read RecordAccessGrant/RecordHierarchyClosure directly`;
        errors.push(
            `RecordAccess grant drift probe not checked: ${detail}. ` +
                `Run \`mj rls reconcile\` to install/grant the count-only drift-check helper, or run \`mj rls reconcile --check-grants\` with an exempt login.`
        );
        return { Handled: true, QueryErrorCount: 1, RunProjectors: false };
    }

    /**
     * Transactional rebuild of Tier-1 Core grants + closures and all matching Tier-2
     * {@link IRecordAccessProjector} handlers (`--rebuild-grants`). Only flips
     * `Entity.RecordAccessModel = 'RecordGrant'` when `CommitModel` is `true` AND
     * post-rebuild drift parity passes cleanly (`--commit-model`).
     */
    public async ReconcileAll(
        contextUser: UserInfo,
        options?: RecordAccessRebuildGrantsOptions | string,
        provider?: IMetadataProvider | RecordAccessSqlExecutor
    ): Promise<RecordAccessRebuildResult> {
        const opts: RecordAccessRebuildGrantsOptions =
            typeof options === 'string' ? { EntityName: options } : (options ?? {});
        const sqlExec = this.resolveSqlExecutor(provider);
        const platform = this.resolveDialectPlatform(sqlExec);
        const coreSchema = this.resolveCoreSchema(sqlExec);
        const targetEntity = this.resolveOptionalTargetEntity(sqlExec, opts.EntityName);

        const coreResults: RecordAccessReconcileResult[] = [];
        const projectorResults: RecordAccessReconcileResult[] = [];
        const modelCommittedEntities: string[] = [];
        const errors: string[] = [];
        const warnings: string[] = [];
        const projectors = this.GetRegisteredProjectors();

        const { Policies: declarativePolicies, Errors: policyLoadErrors } = await this.loadValidatedActivePolicies(
            sqlExec,
            platform,
            coreSchema,
            targetEntity,
            opts.AccessPolicies,
            contextUser
        );
        const { Specs: closureSpecs, Errors: closureConfigErrors } = this.collectAllHierarchyClosureSpecs(
            sqlExec,
            platform,
            targetEntity
        );
        const validationErrors = [...policyLoadErrors, ...closureConfigErrors];
        if (validationErrors.length > 0) {
            return {
                Success: false,
                EntityFilter: targetEntity?.Name ?? null,
                CoreResults: coreResults,
                ProjectorResults: projectorResults,
                ModelCommittedEntities: modelCommittedEntities,
                DriftAfter: null,
                Errors: validationErrors,
                Warnings: warnings,
            };
        }

        const declarativePolicyEntityIds = new UUIDSet(declarativePolicies.map((dp) => dp.TargetEntity.ID));
        const containmentClosureEntityIds = new UUIDSet(
            closureSpecs.filter((cs) => cs.InheritanceScope === 'Containment').map((cs) => cs.EntityID)
        );

        if (opts.CommitModel) {
            const commitValidationError = await this.validateCommitModelTargetsBeforeRebuild(
                sqlExec,
                platform,
                coreSchema,
                targetEntity,
                projectors,
                declarativePolicyEntityIds,
                contextUser
            );
            if (commitValidationError) {
                return {
                    Success: false,
                    EntityFilter: targetEntity?.Name ?? null,
                    CoreResults: coreResults,
                    ProjectorResults: projectorResults,
                    ModelCommittedEntities: modelCommittedEntities,
                    DriftAfter: null,
                    Errors: [commitValidationError],
                    Warnings: warnings,
                };
            }
        }

        const entityIdsByName = BuildCoreEntityIdLookupByName(sqlExec.Entities);
        const resolvedGrantSpecs = ResolveCoreGrantSourceSpecs(sqlExec.Entities);
        const declarativeGrantSpecs = this.buildDeclarativeGrantSourceSpecs(
            platform,
            coreSchema,
            declarativePolicies,
            resolvedGrantSpecs
        );
        const dialect = GetDialect(platform);
        const qi = (c: string): string => dialect.Writer.QuoteIdentifier(c);

        const entitiesById = IndexByUUID(sqlExec.Entities ?? [], (e) => e.ID);

        await sqlExec.BeginTransaction();
        try {
            // 1. Rebuild Core + declarative MaintainClosure hierarchy closures under global lock order:
            //    SourceTable lock FIRST -> MJ_RHC advisory/applock SECOND -> CheckViolations -> mutations.
            for (const hSpec of closureSpecs) {
                const stmts = BuildCoreHierarchyReconcileStatements(platform, coreSchema, hSpec);
                await sqlExec.ExecuteSQL(
                    stmts.AcquireSourceTableLock.Sql,
                    stmts.AcquireSourceTableLock.Parameters,
                    { description: `Lock hierarchy source table (${hSpec.EntityName})`, ignoreLogging: true },
                    contextUser
                );
                await sqlExec.ExecuteSQL(
                    stmts.AcquireLock.Sql,
                    stmts.AcquireLock.Parameters,
                    { description: `Acquire closure lock (${hSpec.EntityName})`, ignoreLogging: true },
                    contextUser
                );
                const violRows = await sqlExec.ExecuteSQL<{ ViolationCount?: number | string }>(
                    stmts.CheckViolations.Sql,
                    stmts.CheckViolations.Parameters,
                    { description: `Closure cycle check (${hSpec.EntityName})`, ignoreLogging: true },
                    contextUser
                );
                const violCount = toCountNumber(violRows[0]?.ViolationCount);
                if (violCount > 0) {
                    const maxD = hSpec.MaxClosureDepth ?? 32;
                    throw new Error(
                        `Cannot rebuild hierarchy closure for '${hSpec.EntityName}': detected ${violCount} cycle or depth > ${maxD} edge(s). Fix the underlying parent rows first.`
                    );
                }

                const deleted = await sqlExec.ExecuteSQL<Record<string, unknown>>(
                    stmts.DeleteOrphansAndStale.Sql,
                    stmts.DeleteOrphansAndStale.Parameters,
                    { description: `Delete stale closures (${hSpec.EntityName})`, isMutation: true },
                    contextUser
                );
                const inserted = await sqlExec.ExecuteSQL<Record<string, unknown>>(
                    stmts.InsertMissing.Sql,
                    stmts.InsertMissing.Parameters,
                    { description: `Insert missing closures (${hSpec.EntityName})`, isMutation: true },
                    contextUser
                );
                if (hSpec.InheritanceScope === 'Containment') {
                    const matchedEntity = entitiesById.Get(hSpec.EntityID);
                    if (matchedEntity && !matchedEntity.HasContainmentClosure) {
                        const cCollector = new SqlParameterCollector(platform);
                        const flagLit = platform === 'postgresql' ? 'TRUE' : '1';
                        await sqlExec.ExecuteSQL(
                            `UPDATE ${dialect.Writer.QuoteSchema(coreSchema, 'Entity')} SET ${qi('HasContainmentClosure')} = ${flagLit} WHERE ${qi('ID')} = ${cCollector.Bind(hSpec.EntityID)}`,
                            cCollector.Parameters,
                            { description: `Sync HasContainmentClosure=true (${hSpec.EntityName})`, isMutation: true },
                            contextUser
                        );
                        matchedEntity.HasContainmentClosure = true;
                    }
                }
                coreResults.push({
                    EntityName: hSpec.EntityName,
                    RecordsScanned: inserted.length,
                    GrantsUpserted: inserted.length,
                    GrantsDeleted: deleted.length,
                });
            }

            // 2. Rebuild Core RecordAccessGrant projections.
            const matchingSpecs = this.selectGrantSpecsForTarget(targetEntity, resolvedGrantSpecs);
            for (const spec of matchingSpecs) {
                const targetIdFilter = spec.FixedTargetEntityID ? null : (targetEntity?.ID ?? null);
                const stmts = BuildCoreGrantReconcileStatements(platform, coreSchema, spec, targetIdFilter, entityIdsByName);
                const deleted = await sqlExec.ExecuteSQL<Record<string, unknown>>(
                    stmts.DeleteOrphans.Sql,
                    stmts.DeleteOrphans.Parameters,
                    { description: `Delete orphaned grants (${spec.SourceId})`, isMutation: true },
                    contextUser
                );
                const updated = await sqlExec.ExecuteSQL<Record<string, unknown>>(
                    stmts.UpdateStale.Sql,
                    stmts.UpdateStale.Parameters,
                    { description: `Update stale grants (${spec.SourceId})`, isMutation: true },
                    contextUser
                );
                const inserted = await sqlExec.ExecuteSQL<Record<string, unknown>>(
                    stmts.InsertMissing.Sql,
                    stmts.InsertMissing.Parameters,
                    { description: `Insert missing grants (${spec.SourceId})`, isMutation: true },
                    contextUser
                );
                coreResults.push({
                    EntityName: targetEntity?.Name ?? spec.FixedTargetEntityName ?? spec.DisplayName,
                    RecordsScanned: updated.length + inserted.length,
                    GrantsUpserted: updated.length + inserted.length,
                    GrantsDeleted: deleted.length,
                });
            }

            // 2b. Rebuild declarative Tier-1 EntityAccessPolicy projections inside the same transaction.
            for (const dSpec of declarativeGrantSpecs) {
                const targetIdFilter = dSpec.FixedTargetEntityID ? null : (targetEntity?.ID ?? null);
                const stmts = BuildDeclarativeGrantReconcileStatements(platform, coreSchema, dSpec, targetIdFilter);
                const deleted = await sqlExec.ExecuteSQL<Record<string, unknown>>(
                    stmts.DeleteOrphans.Sql,
                    stmts.DeleteOrphans.Parameters,
                    { description: `Delete orphaned declarative grants (${dSpec.DisplayName})`, isMutation: true },
                    contextUser
                );
                const updated = await sqlExec.ExecuteSQL<Record<string, unknown>>(
                    stmts.UpdateStale.Sql,
                    stmts.UpdateStale.Parameters,
                    { description: `Update stale declarative grants (${dSpec.DisplayName})`, isMutation: true },
                    contextUser
                );
                const inserted = await sqlExec.ExecuteSQL<Record<string, unknown>>(
                    stmts.InsertMissing.Sql,
                    stmts.InsertMissing.Parameters,
                    { description: `Insert missing declarative grants (${dSpec.DisplayName})`, isMutation: true },
                    contextUser
                );
                coreResults.push({
                    EntityName: targetEntity?.Name ?? dSpec.FixedTargetEntityName ?? dSpec.DisplayName,
                    RecordsScanned: updated.length + inserted.length,
                    GrantsUpserted: updated.length + inserted.length,
                    GrantsDeleted: deleted.length,
                });
            }

            // 3. Invoke all matching Tier-2 IRecordAccessProjector handlers inside the same transaction.
            for (const projector of projectors) {
                if (
                    targetEntity &&
                    !projector.SupportedEntities.some((n) => n.toLowerCase() === targetEntity.Name.toLowerCase())
                ) {
                    continue;
                }
                const projRes = await projector.ReconcileAll(contextUser, targetEntity?.Name);
                projectorResults.push(projRes);
            }

            await sqlExec.CommitTransaction();
        } catch (err) {
            await sqlExec.RollbackTransaction();
            const message = err instanceof Error ? err.message : String(err);
            errors.push(message);
            LogError(`[RecordAccessEngine.ReconcileAll] Rolled back grant rebuild: ${message}`);
            return {
                Success: false,
                EntityFilter: targetEntity?.Name ?? null,
                CoreResults: coreResults,
                ProjectorResults: projectorResults,
                ModelCommittedEntities: modelCommittedEntities,
                DriftAfter: null,
                Errors: errors,
                Warnings: warnings,
            };
        }

        // 4. Verify post-rebuild parity before allowing any --commit-model transition.
        const driftAfter = await this.CheckGrants(
            contextUser,
            { EntityName: targetEntity?.Name, ...(opts.AccessPolicies !== undefined ? { AccessPolicies: opts.AccessPolicies } : {}) },
            sqlExec
        );
        if (!driftAfter.Healthy) {
            errors.push(
                `Post-rebuild grant parity check failed (missing=${driftAfter.TotalMissing}, orphaned=${driftAfter.TotalOrphaned}, stale=${driftAfter.TotalStale}).`
            );
            errors.push(...driftAfter.Errors);
            return {
                Success: false,
                EntityFilter: targetEntity?.Name ?? null,
                CoreResults: coreResults,
                ProjectorResults: projectorResults,
                ModelCommittedEntities: modelCommittedEntities,
                DriftAfter: driftAfter,
                Errors: errors,
                Warnings: warnings,
            };
        }

        if (opts.CommitModel) {
            const commitRes = await this.commitRecordAccessModelToRecordGrant(
                sqlExec,
                platform,
                coreSchema,
                targetEntity,
                projectors,
                declarativePolicyEntityIds,
                containmentClosureEntityIds,
                contextUser
            );
            modelCommittedEntities.push(...commitRes.CommittedEntities);
            errors.push(...commitRes.Errors);
            warnings.push(...commitRes.Warnings);
        }

        return {
            Success: errors.length === 0,
            EntityFilter: targetEntity?.Name ?? null,
            CoreResults: coreResults,
            ProjectorResults: projectorResults,
            ModelCommittedEntities: modelCommittedEntities,
            DriftAfter: driftAfter,
            Errors: errors,
            Warnings: warnings,
        };
    }

    private async executeGrantDriftQuery(
        sqlExec: RecordAccessSqlExecutor,
        sourceName: string,
        targetEntityName: string | null,
        stmt: { Sql: string; Parameters: unknown[] },
        sources: RecordAccessSourceDriftDetail[],
        errors: string[],
        contextUser: UserInfo
    ): Promise<boolean> {
        try {
            const rows = await sqlExec.ExecuteSQL<DriftQueryRow>(
                stmt.Sql,
                stmt.Parameters,
                { description: `RecordAccess drift check (${sourceName})`, ignoreLogging: true },
                contextUser
            );
            const row = rows[0] ?? {};
            const expectedCount = toCountNumber(row.ExpectedCount);
            const actualCount = toCountNumber(row.ActualCount);
            const missingCount = toCountNumber(row.MissingCount);
            const orphanedCount = toCountNumber(row.OrphanedCount);
            const staleCount = toCountNumber(row.StaleCount);
            const expectedChecksum = String(row.ExpectedChecksum ?? '0');
            const actualChecksum = String(row.ActualChecksum ?? '0');
            const hasDrift =
                missingCount > 0 ||
                orphanedCount > 0 ||
                staleCount > 0 ||
                expectedCount !== actualCount ||
                expectedChecksum !== actualChecksum;
            sources.push({
                SourceName: sourceName,
                TargetEntityName: targetEntityName,
                ExpectedCount: expectedCount,
                ActualCount: actualCount,
                MissingCount: missingCount,
                OrphanedCount: orphanedCount,
                StaleCount: staleCount,
                ExpectedChecksum: expectedChecksum,
                ActualChecksum: actualChecksum,
                HasDrift: hasDrift,
            });
            return true;
        } catch (err) {
            errors.push(
                `Failed checking grant drift for '${sourceName}': ${err instanceof Error ? err.message : String(err)}`
            );
            return false;
        }
    }

    private collectAllHierarchyClosureSpecs(
        sqlExec: RecordAccessSqlExecutor,
        platform: 'sqlserver' | 'postgresql',
        targetEntity: EntityInfo | null
    ): { Specs: DeclarativeHierarchyClosureSpec[]; Errors: string[] } {
        const specs = new Map<string, DeclarativeHierarchyClosureSpec>();
        const seenEntityScopes = new Map<string, string>();
        const errors: string[] = [];

        for (const coreSpec of ResolveCoreHierarchyClosureSpecs(sqlExec.Entities)) {
            if (targetEntity && !UUIDsEqual(targetEntity.ID, coreSpec.EntityID)) {
                continue;
            }
            const scopeKey = `${NormalizeUUID(coreSpec.EntityID)}|${coreSpec.InheritanceScope}`;
            seenEntityScopes.set(scopeKey, coreSpec.ParentColumn);
            const key = `${NormalizeUUID(coreSpec.EntityID)}|${coreSpec.ParentColumn.toLowerCase()}|${coreSpec.InheritanceScope}`;
            specs.set(key, coreSpec);
        }

        for (const entity of sqlExec.Entities ?? []) {
            if (targetEntity && !UUIDsEqual(entity.ID, targetEntity.ID)) {
                continue;
            }
            for (const field of entity.Fields ?? []) {
                if (field.ConfigurationObject?.Hierarchy?.MaintainClosure !== true) {
                    continue;
                }
                const check = ValidateEntityFieldHierarchyConfig(entity, field);
                if (!check.Valid || !check.Resolved) {
                    errors.push(...check.Errors);
                    continue;
                }
                const scopeKey = `${NormalizeUUID(entity.ID)}|${check.Resolved.Scope}`;
                const prevCol = seenEntityScopes.get(scopeKey);
                if (prevCol && prevCol.toLowerCase() !== check.Resolved.ParentField.Name.toLowerCase()) {
                    errors.push(
                        `Duplicate MaintainClosure configuration on '${entity.Name}' for InheritanceScope '${check.Resolved.Scope}' (${prevCol} and ${check.Resolved.ParentField.Name}).`
                    );
                    continue;
                }
                seenEntityScopes.set(scopeKey, check.Resolved.ParentField.Name);
                const declSpec = BuildDeclarativeHierarchySpec(check.Resolved, platform);
                const key = `${NormalizeUUID(declSpec.EntityID)}|${declSpec.ParentColumn.toLowerCase()}|${declSpec.InheritanceScope}`;
                specs.set(key, declSpec);
            }
        }

        return { Specs: [...specs.values()], Errors: errors };
    }

    private async loadValidatedActivePolicies(
        sqlExec: RecordAccessSqlExecutor,
        platform: 'sqlserver' | 'postgresql',
        coreSchema: string,
        targetEntity: EntityInfo | null,
        explicitPolicies: readonly EntityAccessPolicyInput[] | undefined,
        contextUser: UserInfo
    ): Promise<{ Policies: ValidatedEntityAccessPolicy[]; Errors: string[] }> {
        const rawPolicies: EntityAccessPolicyInput[] = [];
        const errors: string[] = [];

        if (explicitPolicies !== undefined) {
            for (const p of explicitPolicies) {
                if (p.IsActive !== false) {
                    rawPolicies.push(p);
                }
            }
        } else {
            const policyEntityMeta = sqlExec.EntityByName('MJ: Entity Access Policies');
            if (policyEntityMeta) {
                const dialect = GetDialect(platform);
                const q = (c: string): string => dialect.Writer.QuoteIdentifier(c);
                const tblSql = dialect.Writer.QuoteSchema(
                    policyEntityMeta.SchemaName || coreSchema,
                    policyEntityMeta.BaseTable || 'EntityAccessPolicy'
                );
                const activePred = platform === 'postgresql' ? 'TRUE' : '1';
                try {
                    const rows = await sqlExec.ExecuteSQL<EntityAccessPolicyInput>(
                        `SELECT ${q('ID')}, ${q('EntityID')}, ${q('Name')}, ${q('Description')}, ${q('PolicyKind')}, ` +
                            `${q('SourceEntityID')}, ${q('TargetRecordField')}, ${q('PrincipalSourceType')}, ${q('PrincipalIDField')}, ` +
                            `${q('VisibilityField')}, ${q('VisibilityTierMapJSON')}, ${q('DefaultMaxVisibilityTier')}, ` +
                            `${q('InheritUpHierarchy')}, ${q('PropagatesToLinked')}, ${q('CanRead')}, ${q('CanUpdate')}, ` +
                            `${q('CanDelete')}, ${q('CanShare')}, ${q('ParentEntityField')}, ${q('ConditionRulesJSON')}, ` +
                            `${q('IsActive')}, ${q('Sequence')} FROM ${tblSql} WHERE ${q('IsActive')} = ${activePred} ` +
                            `ORDER BY ${q('EntityID')}, ${q('Sequence')}, ${q('Name')}`,
                        [],
                        { description: 'Load active declarative EntityAccessPolicy rows', ignoreLogging: true },
                        contextUser
                    );
                    rawPolicies.push(...rows);
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    if (!/Invalid object name|does not exist|relation .* does not exist/i.test(msg)) {
                        errors.push(`Failed loading EntityAccessPolicy metadata: ${msg}`);
                    }
                }
            }
        }

        const validated: ValidatedEntityAccessPolicy[] = [];
        const allEntities = sqlExec.Entities ?? [];
        for (const raw of rawPolicies) {
            if (targetEntity && !UUIDsEqual(raw.EntityID, targetEntity.ID)) {
                continue;
            }
            const res = ValidateEntityAccessPolicyMetadata(raw, allEntities);
            if (!res.Valid || !res.Resolved) {
                errors.push(...res.Errors.map((e) => e.Message));
            } else {
                validated.push(res.Resolved);
            }
        }

        errors.push(...DetectCrossEntityParentInheritCycles(validated));

        return { Policies: validated, Errors: errors };
    }

    private buildDeclarativeGrantSourceSpecs(
        platform: 'sqlserver' | 'postgresql',
        coreSchema: string,
        validatedPolicies: readonly ValidatedEntityAccessPolicy[],
        resolvedCoreGrantSpecs: readonly CoreGrantSourceSpec[] = CORE_GRANT_SOURCE_SPECS
    ): DeclarativeGrantSourceSpec[] {
        const coreFixedGrantSourceKeys = new Set(
            resolvedCoreGrantSpecs
                .filter((cs) => cs.FixedTargetEntityID !== null)
                .map((cs) => `${NormalizeUUID(cs.FixedTargetEntityID!)}|${NormalizeUUID(cs.SourceEntityID)}|${cs.SourceKind}`)
        );
        const triggerPolicies = validatedPolicies.filter((vp) => RECORD_ACCESS_TRIGGER_POLICY_KINDS.has(vp.Policy.PolicyKind));
        const grouped = new Map<string, ValidatedEntityAccessPolicy[]>();
        for (const vp of triggerPolicies) {
            const key = `${NormalizeUUID(vp.SourceEntity.ID)}|${vp.SourceKind}|${NormalizeUUID(vp.TargetEntity.ID)}`;
            let list = grouped.get(key);
            if (!list) {
                list = [];
                grouped.set(key, list);
            }
            list.push(vp);
        }

        const specs: DeclarativeGrantSourceSpec[] = [];
        for (const policies of grouped.values()) {
            const first = policies[0];
            // Avoid double-counting if a declarative policy overlaps a Slice 2 built-in Core source on identical (Target, Source, SourceKind).
            const overlapKey = `${NormalizeUUID(first.TargetEntity.ID)}|${NormalizeUUID(first.SourceEntity.ID)}|${first.SourceKind}`;
            if (coreFixedGrantSourceKeys.has(overlapKey)) {
                continue;
            }
            const expectedSql = BuildDeclarativePoliciesExpectedGrantSelectSql(platform, coreSchema, policies);
            specs.push({
                DisplayName: `Policy[${first.SourceEntity.Name} -> ${first.TargetEntity.Name}:${first.SourceKind}]`,
                SourceEntityID: first.SourceEntity.ID,
                SourceKind: first.SourceKind,
                FixedTargetEntityID: first.TargetEntity.ID,
                FixedTargetEntityName: first.TargetEntity.Name,
                ExpectedSelectSql: expectedSql,
            });
        }
        return specs;
    }

    private resolveSqlExecutor(provider?: IMetadataProvider | RecordAccessSqlExecutor): RecordAccessSqlExecutor {
        const candidate = provider ?? Metadata.Provider; // global-provider-ok: fallback when caller omits explicit provider
        if (!candidate || typeof (candidate as RecordAccessSqlExecutor).ExecuteSQL !== 'function') {
            throw new Error(
                'RecordAccessEngine requires a server DatabaseProviderBase implementing ExecuteSQL and transactions.'
            );
        }
        return candidate as RecordAccessSqlExecutor;
    }

    private resolveDialectPlatform(exec: RecordAccessSqlExecutor): 'sqlserver' | 'postgresql' {
        return exec.PlatformKey === 'postgresql' ? 'postgresql' : 'sqlserver';
    }

    private resolveCoreSchema(exec: RecordAccessSqlExecutor): string {
        if (exec instanceof DatabaseProviderBase && exec.ConfigData?.MJCoreSchemaName) {
            return exec.ConfigData.MJCoreSchemaName;
        }
        const carrier = exec as { ConfigData?: { MJCoreSchemaName?: string } };
        return carrier.ConfigData?.MJCoreSchemaName?.trim() || '__mj';
    }

    private resolveOptionalTargetEntity(exec: RecordAccessSqlExecutor, entityName?: string): EntityInfo | null {
        if (!entityName || entityName.trim().length === 0) {
            return null;
        }
        const trimmed = entityName.trim();
        const found = exec.EntityByName(trimmed);
        if (!found) {
            throw new Error(`RecordAccessEngine: unknown entity '${trimmed}'.`);
        }
        return found;
    }

    private selectGrantSpecsForTarget(
        targetEntity: EntityInfo | null,
        resolvedGrantSpecs: readonly CoreGrantSourceSpec[] = CORE_GRANT_SOURCE_SPECS
    ): readonly CoreGrantSourceSpec[] {
        if (!targetEntity) {
            return resolvedGrantSpecs;
        }
        return resolvedGrantSpecs.filter(
            (spec) => spec.FixedTargetEntityID === null || UUIDsEqual(spec.FixedTargetEntityID, targetEntity.ID)
        );
    }

    private async checkEntityHasActivePolicy(
        sqlExec: RecordAccessSqlExecutor,
        platform: 'sqlserver' | 'postgresql',
        coreSchema: string,
        entity: EntityInfo,
        contextUser: UserInfo
    ): Promise<boolean> {
        const dialect = GetDialect(platform);
        const q = (c: string): string => dialect.Writer.QuoteIdentifier(c);
        const policyTbl = dialect.Writer.QuoteSchema(coreSchema, 'EntityAccessPolicy');
        const policyCheck = new SqlParameterCollector(platform);
        const policyRows = await sqlExec.ExecuteSQL<{ PolicyCount?: number | string }>(
            `SELECT COUNT(*) AS ${q('PolicyCount')} FROM ${policyTbl} WHERE ${q('EntityID')} = ${policyCheck.Bind(entity.ID)} AND ${q('IsActive')} = ${platform === 'postgresql' ? 'TRUE' : '1'}`,
            policyCheck.Parameters,
            { description: `Verify active EntityAccessPolicy (${entity.Name})`, ignoreLogging: true },
            contextUser
        );
        return toCountNumber(policyRows[0]?.PolicyCount) > 0;
    }

    private async checkSingleEntityCommitEligibility(
        sqlExec: RecordAccessSqlExecutor,
        platform: 'sqlserver' | 'postgresql',
        coreSchema: string,
        entity: EntityInfo,
        projectors: readonly IRecordAccessProjector[],
        declarativePolicyEntityIds: UUIDSet,
        contextUser: UserInfo
    ): Promise<string | null> {
        if (IsRLSHelperViewSourceEntity(entity.Name) || RLS_PROTECTED_BOOTSTRAP_ENTITIES.has(entity.Name)) {
            return `Refusing --commit-model for protected infrastructure/bootstrap entity '${entity.Name}'.`;
        }
        const isCoreBacked = CORE_RECORD_GRANT_CONTAINER_ENTITY_NAMES.some(
            (n) => n.toLowerCase() === entity.Name.toLowerCase()
        );
        const hasProjector = projectors.some((p) =>
            p.SupportedEntities.some((s) => s.toLowerCase() === entity.Name.toLowerCase())
        );
        const hasActivePolicy =
            declarativePolicyEntityIds.Has(entity.ID) ||
            (await this.checkEntityHasActivePolicy(sqlExec, platform, coreSchema, entity, contextUser));
        if (!isCoreBacked && !hasProjector && !hasActivePolicy) {
            return `Refusing --commit-model for '${entity.Name}': no Core grant projection, active EntityAccessPolicy, or registered IRecordAccessProjector covers this entity.`;
        }
        return null;
    }

    private async validateCommitModelTargetsBeforeRebuild(
        sqlExec: RecordAccessSqlExecutor,
        platform: 'sqlserver' | 'postgresql',
        coreSchema: string,
        targetEntity: EntityInfo | null,
        projectors: readonly IRecordAccessProjector[],
        declarativePolicyEntityIds: UUIDSet,
        contextUser: UserInfo
    ): Promise<string | null> {
        if (targetEntity) {
            return await this.checkSingleEntityCommitEligibility(
                sqlExec,
                platform,
                coreSchema,
                targetEntity,
                projectors,
                declarativePolicyEntityIds,
                contextUser
            );
        }
        const candidates = (sqlExec.Entities ?? []).filter(
            (e) =>
                CORE_RECORD_GRANT_CONTAINER_ENTITY_NAMES.some((n) => n.toLowerCase() === e.Name.toLowerCase()) ||
                projectors.some((p) => p.SupportedEntities.some((s) => s.toLowerCase() === e.Name.toLowerCase())) ||
                declarativePolicyEntityIds.Has(e.ID)
        );
        for (const entity of candidates) {
            const err = await this.checkSingleEntityCommitEligibility(
                sqlExec,
                platform,
                coreSchema,
                entity,
                projectors,
                declarativePolicyEntityIds,
                contextUser
            );
            if (err) {
                return err;
            }
        }
        return null;
    }

    private async commitRecordAccessModelToRecordGrant(
        sqlExec: RecordAccessSqlExecutor,
        platform: 'sqlserver' | 'postgresql',
        coreSchema: string,
        targetEntity: EntityInfo | null,
        projectors: readonly IRecordAccessProjector[],
        declarativePolicyEntityIds: UUIDSet,
        containmentClosureEntityIds: UUIDSet,
        contextUser: UserInfo
    ): Promise<{ CommittedEntities: string[]; Errors: string[]; Warnings: string[] }> {
        const dialect = GetDialect(platform);
        const q = (c: string): string => dialect.Writer.QuoteIdentifier(c);
        const entityTbl = dialect.Writer.QuoteSchema(coreSchema, 'Entity');
        const committedEntities: string[] = [];
        const errors: string[] = [];
        const warnings: string[] = [];

        const candidates: EntityInfo[] = targetEntity
            ? [targetEntity]
            : (sqlExec.Entities ?? []).filter((e) =>
                  CORE_RECORD_GRANT_CONTAINER_ENTITY_NAMES.some((n) => n.toLowerCase() === e.Name.toLowerCase()) ||
                  projectors.some((p) => p.SupportedEntities.some((s) => s.toLowerCase() === e.Name.toLowerCase())) ||
                  declarativePolicyEntityIds.Has(e.ID)
              );

        for (const entity of candidates) {
            const eligibilityErr = await this.checkSingleEntityCommitEligibility(
                sqlExec,
                platform,
                coreSchema,
                entity,
                projectors,
                declarativePolicyEntityIds,
                contextUser
            );
            if (eligibilityErr) {
                errors.push(eligibilityErr);
                continue;
            }
            if (entity.RecordAccessModel === 'RecordGrant') {
                continue;
            }

            const coreContainmentIds = new UUIDSet(
                ResolveCoreHierarchyClosureSpecs(sqlExec.Entities)
                    .filter((h) => h.InheritanceScope === 'Containment')
                    .map((h) => h.EntityID)
            );
            const hasContainment =
                coreContainmentIds.Has(entity.ID) || containmentClosureEntityIds.Has(entity.ID);
            const updCollector = new SqlParameterCollector(platform);
            const nextModel: EntityRecordAccessModel = 'RecordGrant';
            const containmentSetClause = hasContainment
                ? `, ${q('HasContainmentClosure')} = ${platform === 'postgresql' ? 'TRUE' : '1'}`
                : '';
            await sqlExec.ExecuteSQL(
                `UPDATE ${entityTbl} SET ${q('RecordAccessModel')} = ${updCollector.Bind(nextModel)}${containmentSetClause} WHERE ${q('ID')} = ${updCollector.Bind(entity.ID)}`,
                updCollector.Parameters,
                { description: `Commit RecordAccessModel=RecordGrant (${entity.Name})`, isMutation: true },
                contextUser
            );
            entity.RecordAccessModel = nextModel;
            if (hasContainment) {
                entity.HasContainmentClosure = true;
            }
            committedEntities.push(entity.Name);
        }

        if (candidates.length === 0) {
            warnings.push('No eligible entities matched for --commit-model.');
        }

        return { CommittedEntities: committedEntities, Errors: errors, Warnings: warnings };
    }
}
