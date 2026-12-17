import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    type EntityFieldInfo,
    type EntityInfo,
    LogError,
    LogStatus,
    type PostMigrationTrigger,
    RunInEntityTransaction,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    DeserializeOverrideFieldValue,
    IsUuidOverrideField,
    MANAGE_METADATA_OVERRIDES_AUTHORIZATION,
    type MJMetadataOverrideEntity,
    type MJUserNotificationEntity,
} from '@memberjunction/core-entities';
import { BaseSingleton, EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    type MetadataOverrideAdvisoryLockAdapter,
    WithMetadataOverrideApplyLock,
} from './MetadataOverrideAdvisoryLock';
import { RunAsMetadataOverrideApply } from './MetadataOverrideApplyScope';
import {
    EvaluateMetadataOverrideState,
    type EvaluatedFieldOverridePlan,
    type MetadataOverrideNode,
    type PlannedOverrideRowUpdate,
} from './MetadataOverrideStateEvaluator';

/** Seeded notification type name for metadata override alerts. */
export const METADATA_OVERRIDE_ALERT_NOTIFICATION_TYPE = 'Metadata Override Alert';

/**
 * Payload handed to a pluggable notification sender (e.g. `NotificationEngine.Instance.SendNotification`
 * in MJServer, or direct `MJ: User Notifications` persistence in CLI).
 */
export interface MetadataOverrideAlertPayload {
    readonly UserID: string;
    readonly TypeName: string;
    readonly Title: string;
    readonly Message: string;
    readonly ResourceConfiguration: string;
}

/**
 * Optional notification delivery delegate. MJServer registers `NotificationEngine.Instance.SendNotification`
 * here during startup so alerts flow through multi-channel notification delivery.
 */
export type MetadataOverrideNotificationSender = (
    payload: MetadataOverrideAlertPayload,
    contextUser: UserInfo,
) => Promise<boolean>;

/**
 * Options for {@link MetadataOverrideApplierService.ApplyPendingOverrides}.
 */
export interface ApplyMetadataOverridesOptions {
    readonly Trigger?: PostMigrationTrigger;
    readonly Verbose?: boolean;
    readonly Log?: (message: string) => void;
    readonly Warn?: (message: string) => void;
    readonly LockAdapter?: MetadataOverrideAdvisoryLockAdapter;
    readonly LockTimeoutMs?: number;
    readonly NotificationSender?: MetadataOverrideNotificationSender;
}

/**
 * Structured summary returned by {@link MetadataOverrideApplierService.ApplyPendingOverrides}.
 */
export interface ApplyMetadataOverridesSummary {
    readonly Success: boolean;
    readonly AppliedCount: number;
    readonly ActiveCount: number;
    readonly CoreChangedCount: number;
    readonly ConflictCount: number;
    readonly InvalidCount: number;
    readonly OrphanedCount: number;
    readonly DisabledCount: number;
    readonly NotifiedCount: number;
    readonly MutatedEntityNames: string[];
    readonly LogSummary: string;
    readonly Errors: string[];
}

class TargetValidationRollbackError extends Error {
    public readonly WinningOverrideIDs: string[];

    constructor(message: string, winningOverrideIDs: string[]) {
        super(message);
        this.name = 'TargetValidationRollbackError';
        this.WinningOverrideIDs = winningOverrideIDs;
    }
}

interface RecordOverrideGroup {
    readonly EntityID: string | null;
    readonly EntityName: string;
    readonly RecordID: string;
    readonly Overrides: MJMetadataOverrideEntity[];
}

/**
 * Canonical service applying and reconciling `MJ: Metadata Overrides` rows against allowlisted
 * target entities.
 *
 * Guarantees:
 * - Cross-process mutual exclusion via dedicated pinned session advisory lock (`sp_getapplock` /
 *   `pg_advisory_lock`).
 * - Executes inside {@link RunAsMetadataOverrideApply} (`MetadataOverride.Apply`) so D55 pre-edit
 *   fingerprint recording remains intact and direct-edit form hooks can avoid loops.
 * - Per-record atomic unit of work via `RunInEntityTransaction(provider, ...)`: if target
 *   `Validate()` / `ValidateAsync()` / `Save()` fails, the target transaction rolls back cleanly
 *   and offending overrides transition to `Status = 'Invalid'` without affecting sibling records.
 * - Deduplicated `'Metadata Override Alert'` notifications to users holding
 *   `Manage Metadata Overrides` (fallback to active `Owner` users).
 */
export class MetadataOverrideApplierService extends BaseSingleton<MetadataOverrideApplierService> {
    /**
     * Optional process-level notification dispatcher (registered by MJServer on boot to route
     * alerts through `NotificationEngine.Instance.SendNotification`).
     */
    public static DefaultNotificationSender: MetadataOverrideNotificationSender | undefined;

    public static get Instance(): MetadataOverrideApplierService {
        return super.getInstance<MetadataOverrideApplierService>();
    }

    /**
     * Reconciles and applies all pending `MJ: Metadata Overrides` rows against the database bound
     * to `provider`.
     */
    public async ApplyPendingOverrides(
        provider: DatabaseProviderBase,
        contextUser: UserInfo,
        options?: ApplyMetadataOverridesOptions,
    ): Promise<ApplyMetadataOverridesSummary> {
        return WithMetadataOverrideApplyLock(
            provider,
            () => RunAsMetadataOverrideApply(() => this.applyWithinLock(provider, contextUser, options)),
            {
                Adapter: options?.LockAdapter,
                TimeoutMs: options?.LockTimeoutMs,
            },
        );
    }

    private async applyWithinLock(
        provider: DatabaseProviderBase,
        contextUser: UserInfo,
        options?: ApplyMetadataOverridesOptions,
    ): Promise<ApplyMetadataOverridesSummary> {
        const errors: string[] = [];
        const mutatedEntityNames = new Set<string>();
        let appliedCount = 0;

        // Ensure entity metadata is available before querying MJ: Metadata Overrides.
        const overrideEntityInfo = provider.Entities.find(
            (e) => e.Name.toLowerCase() === 'mj: metadata overrides',
        );
        if (!overrideEntityInfo) {
            const logSummary =
                '[MetadataOverrides] Skipped — MJ: Metadata Overrides entity metadata not present yet.';
            return {
                Success: true,
                AppliedCount: 0,
                ActiveCount: 0,
                CoreChangedCount: 0,
                ConflictCount: 0,
                InvalidCount: 0,
                OrphanedCount: 0,
                DisabledCount: 0,
                NotifiedCount: 0,
                MutatedEntityNames: [],
                LogSummary: logSummary,
                Errors: [],
            };
        }

        const rv = new RunView(provider);
        const loadResult = await rv.RunView<MJMetadataOverrideEntity>(
            {
                EntityName: 'MJ: Metadata Overrides',
                ResultType: 'entity_object',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        if (!loadResult.Success) {
            const errMsg = `Failed to load MJ: Metadata Overrides: ${loadResult.ErrorMessage}`;
            LogError(`[MetadataOverrides] ${errMsg}`);
            return {
                Success: false,
                AppliedCount: 0,
                ActiveCount: 0,
                CoreChangedCount: 0,
                ConflictCount: 0,
                InvalidCount: 0,
                OrphanedCount: 0,
                DisabledCount: 0,
                NotifiedCount: 0,
                MutatedEntityNames: [],
                LogSummary: `[MetadataOverrides] Failed: ${errMsg}`,
                Errors: [errMsg],
            };
        }

        const allOverrides = loadResult.Results;
        if (allOverrides.length === 0) {
            const logSummary =
                '[MetadataOverrides] Applied 0 active; 0 CoreChanged, 0 Conflict, 0 Invalid, 0 Orphaned require admin review';
            return {
                Success: true,
                AppliedCount: 0,
                ActiveCount: 0,
                CoreChangedCount: 0,
                ConflictCount: 0,
                InvalidCount: 0,
                OrphanedCount: 0,
                DisabledCount: 0,
                NotifiedCount: 0,
                MutatedEntityNames: [],
                LogSummary: logSummary,
                Errors: [],
            };
        }

        const groups = this.groupOverridesByTargetRecord(allOverrides, provider);
        const now = new Date();

        for (const group of groups) {
            try {
                const outcome = await this.reconcileRecordGroup(provider, contextUser, group, now);
                appliedCount += outcome.AppliedFields;
                if (outcome.MutatedEntityName) {
                    mutatedEntityNames.add(outcome.MutatedEntityName);
                }
                if (outcome.ErrorMessage) {
                    errors.push(outcome.ErrorMessage);
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                const errLine = `Failed reconciling overrides for ${group.EntityName}[${group.RecordID}]: ${msg}`;
                errors.push(errLine);
                LogError(`[MetadataOverrides] ${errLine}`);
                options?.Warn?.(`[MetadataOverrides] ${errLine}`);
            }
        }

        // Send deduplicated alerts for rows that need attention and have not yet been notified for
        // their latest detected change.
        const notifiedCount = await this.sendPendingAlerts(provider, contextUser, allOverrides, now, options);

        // Compute final status counts directly from the reconciled override entities.
        let activeCount = 0;
        let coreChangedCount = 0;
        let conflictCount = 0;
        let invalidCount = 0;
        let orphanedCount = 0;
        let disabledCount = 0;
        for (const row of allOverrides) {
            switch (row.Status) {
                case 'Active':
                    activeCount++;
                    break;
                case 'CoreChanged':
                    coreChangedCount++;
                    break;
                case 'Conflict':
                    conflictCount++;
                    break;
                case 'Invalid':
                    invalidCount++;
                    break;
                case 'Orphaned':
                    orphanedCount++;
                    break;
                case 'Disabled':
                    disabledCount++;
                    break;
            }
        }

        const logSummary =
            `[MetadataOverrides] Applied ${appliedCount} active; ` +
            `${coreChangedCount} CoreChanged, ${conflictCount} Conflict, ` +
            `${invalidCount} Invalid, ${orphanedCount} Orphaned require admin review`;

        if (options?.Log) {
            options.Log(logSummary);
        } else {
            LogStatus(logSummary);
        }

        return {
            Success: errors.length === 0,
            AppliedCount: appliedCount,
            ActiveCount: activeCount,
            CoreChangedCount: coreChangedCount,
            ConflictCount: conflictCount,
            InvalidCount: invalidCount,
            OrphanedCount: orphanedCount,
            DisabledCount: disabledCount,
            NotifiedCount: notifiedCount,
            MutatedEntityNames: Array.from(mutatedEntityNames),
            LogSummary: logSummary,
            Errors: errors,
        };
    }

    private groupOverridesByTargetRecord(
        overrides: readonly MJMetadataOverrideEntity[],
        provider: DatabaseProviderBase,
    ): RecordOverrideGroup[] {
        const byKey = new Map<string, RecordOverrideGroup>();
        const entityById = new UUIDMap<EntityInfo>();
        for (const entity of provider.Entities) {
            entityById.Set(entity.ID, entity);
        }
        for (const row of overrides) {
            const entityInfo = row.EntityID ? entityById.Get(row.EntityID) : undefined;
            const entityBucket = row.EntityID ? NormalizeUUID(row.EntityID) : `name:${row.EntityName.toLowerCase()}`;
            const recordBucket = this.canonicalizeRecordIdForGrouping(row.RecordID, entityInfo);
            const key = `${entityBucket}::${recordBucket}`;
            let group = byKey.get(key);
            if (!group) {
                group = {
                    EntityID: row.EntityID ?? null,
                    EntityName: row.EntityName,
                    RecordID: row.RecordID,
                    Overrides: [],
                };
                byKey.set(key, group);
            }
            group.Overrides.push(row);
        }
        return Array.from(byKey.values());
    }

    private canonicalizeRecordIdForGrouping(recordId: string, entityInfo?: EntityInfo): string {
        if (!entityInfo) {
            return recordId.trim().toLowerCase();
        }
        const parsed = this.tryParseRecordID(recordId, entityInfo);
        if (!parsed) {
            return recordId.trim().toLowerCase();
        }
        const valueByField = new Map<string, unknown>();
        for (const pair of parsed.KeyValuePairs) {
            valueByField.set(pair.FieldName.toLowerCase(), pair.Value);
        }
        return entityInfo.PrimaryKeys.map((pk) => {
            const val = valueByField.get(pk.Name.toLowerCase());
            const text = val === null || val === undefined ? '' : String(val);
            const normalized = IsUuidOverrideField(pk) ? NormalizeUUID(text.trim()) : text;
            return `${pk.Name.toLowerCase()}=${normalized}`;
        }).join('||');
    }

    private toNode(row: MJMetadataOverrideEntity): MetadataOverrideNode {
        return {
            ID: row.ID,
            ParentID: row.ParentID ?? null,
            ApplicationID: row.ApplicationID ?? null,
            EntityID: row.EntityID ?? null,
            EntityName: row.EntityName,
            RecordID: row.RecordID,
            FieldName: row.FieldName,
            OverrideValue: row.OverrideValue ?? null,
            StoredCoreValue: row.StoredCoreValue ?? null,
            Status: row.Status,
            ValidationErrorMessage: row.ValidationErrorMessage ?? null,
            Reason: row.Reason ?? null,
            UpdatedAt: row.__mj_UpdatedAt ?? null,
            CreatedAt: row.__mj_CreatedAt ?? null,
        };
    }

    private async reconcileRecordGroup(
        provider: DatabaseProviderBase,
        contextUser: UserInfo,
        group: RecordOverrideGroup,
        now: Date,
    ): Promise<{ AppliedFields: number; MutatedEntityName: string | null; ErrorMessage?: string }> {
        const entityInfo: EntityInfo | null = group.EntityID
            ? (provider.Entities.find((e) => UUIDsEqual(e.ID, group.EntityID)) ?? null)
            : null;

        let targetEntity: BaseEntity | null = null;
        let parsedKey: CompositeKey | null = null;
        let targetRecordExists = false;
        if (entityInfo) {
            parsedKey = this.tryParseRecordID(group.RecordID, entityInfo);
            if (parsedKey) {
                const candidate = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, contextUser);
                const loaded = await candidate.InnerLoad(parsedKey);
                if (loaded) {
                    targetEntity = candidate;
                    targetRecordExists = true;
                }
            }
        }

        // Partition overrides in this record by FieldName (case-insensitive).
        const byField = new Map<string, { FieldName: string; Rows: MJMetadataOverrideEntity[] }>();
        for (const row of group.Overrides) {
            const fieldKey = row.FieldName.trim().toLowerCase();
            let bucket = byField.get(fieldKey);
            if (!bucket) {
                bucket = { FieldName: row.FieldName, Rows: [] };
                byField.set(fieldKey, bucket);
            }
            bucket.Rows.push(row);
        }

        const overrideById = new UUIDMap<MJMetadataOverrideEntity>();
        for (const row of group.Overrides) {
            overrideById.Set(row.ID, row);
        }

        // Evaluate every field in the record using the canonical pure evaluator.
        const fieldPlans: Array<{
            FieldName: string;
            FieldInfo: EntityFieldInfo | null;
            Plan: EvaluatedFieldOverridePlan;
        }> = [];
        for (const bucket of byField.values()) {
            const fieldInfo = entityInfo
                ? (entityInfo.Fields.find((f) => f.Name.toLowerCase() === bucket.FieldName.trim().toLowerCase()) ?? null)
                : null;
            const currentDbValue =
                targetRecordExists && targetEntity && fieldInfo ? targetEntity.Get(fieldInfo.Name) : undefined;
            const plan = EvaluateMetadataOverrideState({
                TargetEntityInfo: entityInfo,
                TargetFieldInfo: fieldInfo,
                TargetRecordExists: targetRecordExists,
                CurrentDbValue: currentDbValue,
                FieldOverrides: bucket.Rows.map((r) => this.toNode(r)),
                FieldName: bucket.FieldName,
            });
            fieldPlans.push({ FieldName: bucket.FieldName, FieldInfo: fieldInfo, Plan: plan });
        }

        const anyTargetWrite = fieldPlans.some((fp) => fp.Plan.ShouldWriteTarget);
        const anyTargetRevalidate = fieldPlans.some((fp) => fp.Plan.ShouldRevalidateTarget);
        const anyRowUpdate = fieldPlans.some((fp) => fp.Plan.RowUpdates.length > 0);
        if (!anyTargetWrite && !anyTargetRevalidate && !anyRowUpdate) {
            return { AppliedFields: 0, MutatedEntityName: null };
        }

        try {
            let appliedFields = 0;
            let wroteTarget = false;

            await RunInEntityTransaction(provider, async () => {
                if ((anyTargetWrite || anyTargetRevalidate) && targetEntity && entityInfo) {
                    const winningIdsInvolved: string[] = [];
                    for (const fp of fieldPlans) {
                        if (!fp.FieldInfo || (!fp.Plan.ShouldWriteTarget && !fp.Plan.ShouldRevalidateTarget)) {
                            continue;
                        }
                        if (fp.Plan.WinningOverrideID) {
                            winningIdsInvolved.push(fp.Plan.WinningOverrideID);
                        }
                        if (fp.Plan.ShouldWriteTarget) {
                            const deserialized = DeserializeOverrideFieldValue(
                                fp.Plan.TargetSerializedValueToApply,
                                fp.FieldInfo,
                            );
                            if (!deserialized.Success) {
                                throw new TargetValidationRollbackError(
                                    deserialized.ErrorMessage ??
                                        `Invalid override value for '${entityInfo.Name}.${fp.FieldInfo.Name}'.`,
                                    fp.Plan.WinningOverrideID ? [fp.Plan.WinningOverrideID] : winningIdsInvolved,
                                );
                            }
                            targetEntity.Set(fp.FieldInfo.Name, deserialized.Value);
                            appliedFields++;
                        }
                    }

                    // Run BOTH synchronous Validate() and asynchronous ValidateAsync() before Save.
                    const syncValidation = targetEntity.Validate();
                    if (!syncValidation.Success) {
                        const detail = syncValidation.Errors.map((e) => e.Message).join('; ');
                        throw new TargetValidationRollbackError(
                            detail || `Target entity '${entityInfo.Name}' failed synchronous validation.`,
                            winningIdsInvolved,
                        );
                    }
                    const asyncValidation = await targetEntity.ValidateAsync();
                    if (!asyncValidation.Success) {
                        const detail = asyncValidation.Errors.map((e) => e.Message).join('; ');
                        throw new TargetValidationRollbackError(
                            detail || `Target entity '${entityInfo.Name}' failed asynchronous validation.`,
                            winningIdsInvolved,
                        );
                    }

                    if (anyTargetWrite) {
                        const saved = await targetEntity.Save();
                        if (!saved) {
                            const detail =
                                targetEntity.LatestResult?.CompleteMessage ||
                                `Target entity '${entityInfo.Name}' rejected Save().`;
                            throw new TargetValidationRollbackError(detail, winningIdsInvolved);
                        }
                        wroteTarget = true;
                    }
                }

                // Persist all planned MetadataOverride status/baseline/timestamp transitions in
                // the same atomic per-record transaction.
                for (const fp of fieldPlans) {
                    for (const update of fp.Plan.RowUpdates) {
                        const row = overrideById.Get(update.OverrideID);
                        if (!row) continue;
                        await this.applyRowUpdate(row, update, now);
                    }
                }
            });

            return {
                AppliedFields: wroteTarget ? appliedFields : 0,
                MutatedEntityName: wroteTarget && entityInfo ? entityInfo.Name : null,
            };
        } catch (err) {
            if (err instanceof TargetValidationRollbackError) {
                const participatingPlans = fieldPlans.filter(
                    (fp) => fp.FieldInfo != null && (fp.Plan.ShouldWriteTarget || fp.Plan.ShouldRevalidateTarget),
                );
                // When multiple fields on the same record participated and the combined save failed,
                // isolate per field so valid sibling field overrides still commit and ONLY offending
                // field override(s) transition to Status = 'Invalid'.
                if (participatingPlans.length > 1 && entityInfo && parsedKey) {
                    return await this.reconcileFieldsIndividually(
                        provider,
                        contextUser,
                        entityInfo,
                        parsedKey,
                        fieldPlans,
                        overrideById,
                        now,
                    );
                }

                const persistErrors = await this.markPlansInvalidAfterRollback(
                    fieldPlans,
                    overrideById,
                    err.message,
                    new UUIDSet(err.WinningOverrideIDs),
                    now,
                );
                return {
                    AppliedFields: 0,
                    MutatedEntityName: null,
                    ErrorMessage: persistErrors.length > 0 ? persistErrors.join('; ') : undefined,
                };
            }
            throw err;
        }
    }

    private async reconcileFieldsIndividually(
        provider: DatabaseProviderBase,
        contextUser: UserInfo,
        entityInfo: EntityInfo,
        parsedKey: CompositeKey,
        fieldPlans: ReadonlyArray<{
            FieldName: string;
            FieldInfo: EntityFieldInfo | null;
            Plan: EvaluatedFieldOverridePlan;
        }>,
        overrideById: UUIDMap<MJMetadataOverrideEntity>,
        now: Date,
    ): Promise<{ AppliedFields: number; MutatedEntityName: string | null; ErrorMessage?: string }> {
        let appliedFields = 0;
        let wroteTarget = false;
        const persistErrors: string[] = [];

        const orderedPlans = [...fieldPlans].sort((a, b) =>
            a.FieldName.toLowerCase().localeCompare(b.FieldName.toLowerCase()),
        );

        for (const fp of orderedPlans) {
            const participates =
                fp.FieldInfo != null && (fp.Plan.ShouldWriteTarget || fp.Plan.ShouldRevalidateTarget);
            if (!participates) {
                for (const update of fp.Plan.RowUpdates) {
                    const row = overrideById.Get(update.OverrideID);
                    if (!row) continue;
                    try {
                        await this.applyRowUpdate(row, update, now);
                    } catch (saveErr) {
                        persistErrors.push(saveErr instanceof Error ? saveErr.message : String(saveErr));
                    }
                }
                continue;
            }

            try {
                let fieldWroteTarget = false;
                await RunInEntityTransaction(provider, async () => {
                    const freshTarget = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, contextUser);
                    const loaded = await freshTarget.InnerLoad(parsedKey);
                    if (!loaded) {
                        throw new TargetValidationRollbackError(
                            `Target record '${entityInfo.Name}' could not be reloaded during per-field isolation.`,
                            fp.Plan.WinningOverrideID ? [fp.Plan.WinningOverrideID] : [],
                        );
                    }
                    if (fp.Plan.ShouldWriteTarget) {
                        const deserialized = DeserializeOverrideFieldValue(
                            fp.Plan.TargetSerializedValueToApply,
                            fp.FieldInfo!,
                        );
                        if (!deserialized.Success) {
                            throw new TargetValidationRollbackError(
                                deserialized.ErrorMessage ??
                                    `Invalid override value for '${entityInfo.Name}.${fp.FieldInfo!.Name}'.`,
                                fp.Plan.WinningOverrideID ? [fp.Plan.WinningOverrideID] : [],
                            );
                        }
                        freshTarget.Set(fp.FieldInfo!.Name, deserialized.Value);
                    }

                    const syncValidation = freshTarget.Validate();
                    if (!syncValidation.Success) {
                        const detail = syncValidation.Errors.map((e) => e.Message).join('; ');
                        throw new TargetValidationRollbackError(
                            detail || `Target entity '${entityInfo.Name}' failed synchronous validation.`,
                            fp.Plan.WinningOverrideID ? [fp.Plan.WinningOverrideID] : [],
                        );
                    }
                    const asyncValidation = await freshTarget.ValidateAsync();
                    if (!asyncValidation.Success) {
                        const detail = asyncValidation.Errors.map((e) => e.Message).join('; ');
                        throw new TargetValidationRollbackError(
                            detail || `Target entity '${entityInfo.Name}' failed asynchronous validation.`,
                            fp.Plan.WinningOverrideID ? [fp.Plan.WinningOverrideID] : [],
                        );
                    }
                    if (fp.Plan.ShouldWriteTarget) {
                        const saved = await freshTarget.Save();
                        if (!saved) {
                            const detail =
                                freshTarget.LatestResult?.CompleteMessage ||
                                `Target entity '${entityInfo.Name}' rejected Save().`;
                            throw new TargetValidationRollbackError(
                                detail,
                                fp.Plan.WinningOverrideID ? [fp.Plan.WinningOverrideID] : [],
                            );
                        }
                        fieldWroteTarget = true;
                    }
                    for (const update of fp.Plan.RowUpdates) {
                        const row = overrideById.Get(update.OverrideID);
                        if (!row) continue;
                        await this.applyRowUpdate(row, update, now);
                    }
                });
                if (fieldWroteTarget) {
                    appliedFields++;
                    wroteTarget = true;
                }
            } catch (fieldErr) {
                if (fieldErr instanceof TargetValidationRollbackError) {
                    const errs = await this.markPlansInvalidAfterRollback(
                        [fp],
                        overrideById,
                        fieldErr.message,
                        new UUIDSet(fieldErr.WinningOverrideIDs),
                        now,
                    );
                    persistErrors.push(...errs);
                } else {
                    throw fieldErr;
                }
            }
        }

        return {
            AppliedFields: wroteTarget ? appliedFields : 0,
            MutatedEntityName: wroteTarget ? entityInfo.Name : null,
            ErrorMessage: persistErrors.length > 0 ? persistErrors.join('; ') : undefined,
        };
    }

    private async markPlansInvalidAfterRollback(
        fieldPlans: ReadonlyArray<{
            FieldName: string;
            FieldInfo: EntityFieldInfo | null;
            Plan: EvaluatedFieldOverridePlan;
        }>,
        overrideById: UUIDMap<MJMetadataOverrideEntity>,
        errorMessage: string,
        offendingSet: UUIDSet,
        now: Date,
    ): Promise<string[]> {
        const persistErrors: string[] = [];
        for (const fp of fieldPlans) {
            for (const update of fp.Plan.RowUpdates) {
                const row = overrideById.Get(update.OverrideID);
                if (!row) continue;
                const isOffending = offendingSet.Size === 0 || offendingSet.Has(update.OverrideID);
                if (isOffending && fp.Plan.WinningOverrideID && UUIDsEqual(update.OverrideID, fp.Plan.WinningOverrideID)) {
                    const alreadySameInvalid =
                        row.Status === 'Invalid' &&
                        row.ValidationErrorMessage === errorMessage &&
                        !update.StoredCoreValueChanged;
                    if (!alreadySameInvalid) {
                        row.Status = 'Invalid';
                        row.ValidationErrorMessage = errorMessage;
                        if (update.StoredCoreValueChanged) {
                            row.StoredCoreValue = update.NextStoredCoreValue;
                        }
                        row.LastCoreChangeDetectedAt = now;
                        const saved = await row.Save();
                        if (!saved) {
                            const msg = `Failed persisting Invalid status on MetadataOverride '${row.ID}': ${
                                row.LatestResult?.CompleteMessage ?? 'Save() returned false'
                            }`;
                            LogError(`[MetadataOverrides] ${msg}`);
                            persistErrors.push(msg);
                        }
                    }
                } else if (update.StoredCoreValueChanged || update.NextStatus === 'Orphaned' || update.NextStatus === 'Conflict') {
                    try {
                        await this.applyRowUpdate(
                            row,
                            { ...update, ShouldStampLastAppliedAt: false },
                            now,
                        );
                    } catch (saveErr) {
                        const msg = saveErr instanceof Error ? saveErr.message : String(saveErr);
                        LogError(`[MetadataOverrides] ${msg}`);
                        persistErrors.push(msg);
                    }
                }
            }
            // Also handle the case where the winning row had no planned RowUpdate (e.g.
            // an Active override that failed validation during apply).
            if (fp.Plan.WinningOverrideID) {
                const updatedIds = new UUIDSet(fp.Plan.RowUpdates.map((u) => u.OverrideID));
                const hadUpdate = updatedIds.Has(fp.Plan.WinningOverrideID);
                if (!hadUpdate && (offendingSet.Size === 0 || offendingSet.Has(fp.Plan.WinningOverrideID))) {
                    const row = overrideById.Get(fp.Plan.WinningOverrideID);
                    if (row && (row.Status !== 'Invalid' || row.ValidationErrorMessage !== errorMessage)) {
                        row.Status = 'Invalid';
                        row.ValidationErrorMessage = errorMessage;
                        row.LastCoreChangeDetectedAt = now;
                        const saved = await row.Save();
                        if (!saved) {
                            const msg = `Failed persisting Invalid status on MetadataOverride '${row.ID}': ${
                                row.LatestResult?.CompleteMessage ?? 'Save() returned false'
                            }`;
                            LogError(`[MetadataOverrides] ${msg}`);
                            persistErrors.push(msg);
                        }
                    }
                }
            }
        }
        return persistErrors;
    }

    private async applyRowUpdate(
        row: MJMetadataOverrideEntity,
        update: PlannedOverrideRowUpdate,
        now: Date,
    ): Promise<void> {
        row.Status = update.NextStatus;
        if (update.StoredCoreValueChanged) {
            row.StoredCoreValue = update.NextStoredCoreValue;
        }
        row.ValidationErrorMessage = update.NextValidationErrorMessage;
        if (update.ShouldStampLastAppliedAt) {
            row.LastAppliedAt = now;
        }
        if (update.ShouldStampCoreChangeDetectedAt) {
            row.LastCoreChangeDetectedAt = now;
        }
        const saved = await row.Save();
        if (!saved) {
            throw new Error(
                `Failed to persist MetadataOverride '${row.ID}' status update: ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`,
            );
        }
    }

    private tryParseRecordID(recordId: string, entityInfo: EntityInfo): CompositeKey | null {
        try {
            const parsed = CompositeKey.FromRecordID(entityInfo, recordId);
            if (!parsed || parsed.KeyValuePairs.length === 0) {
                return null;
            }
            const pkFields = entityInfo.PrimaryKeys;
            if (pkFields.length !== parsed.KeyValuePairs.length) {
                return null;
            }
            return parsed;
        } catch {
            return null;
        }
    }

    private async sendPendingAlerts(
        provider: DatabaseProviderBase,
        contextUser: UserInfo,
        allOverrides: readonly MJMetadataOverrideEntity[],
        now: Date,
        options?: ApplyMetadataOverridesOptions,
    ): Promise<number> {
        const pendingAlertRows = allOverrides.filter((row) => {
            if (
                row.Status !== 'CoreChanged' &&
                row.Status !== 'Conflict' &&
                row.Status !== 'Invalid' &&
                row.Status !== 'Orphaned'
            ) {
                return false;
            }
            const detected = row.LastCoreChangeDetectedAt ? new Date(row.LastCoreChangeDetectedAt).getTime() : 0;
            if (detected <= 0) {
                return false;
            }
            const notified = row.LastCoreChangeNotifiedAt ? new Date(row.LastCoreChangeNotifiedAt).getTime() : 0;
            return notified < detected;
        });

        if (pendingAlertRows.length === 0) {
            return 0;
        }

        const recipientIds = await this.ResolveAlertRecipientUserIds(provider, contextUser);
        if (recipientIds.length === 0) {
            return 0;
        }

        const coreChanged = pendingAlertRows.filter((r) => r.Status === 'CoreChanged').length;
        const conflicts = pendingAlertRows.filter((r) => r.Status === 'Conflict').length;
        const invalid = pendingAlertRows.filter((r) => r.Status === 'Invalid').length;
        const orphaned = pendingAlertRows.filter((r) => r.Status === 'Orphaned').length;

        const parts: string[] = [];
        if (coreChanged > 0) parts.push(`${coreChanged} CoreChanged`);
        if (conflicts > 0) parts.push(`${conflicts} Conflict`);
        if (invalid > 0) parts.push(`${invalid} Invalid`);
        if (orphaned > 0) parts.push(`${orphaned} Orphaned`);

        const title = `Metadata Overrides Require Review (${pendingAlertRows.length})`;
        const sampleTargets = pendingAlertRows
            .slice(0, 5)
            .map((r) => `${r.EntityName}.${r.FieldName} (${r.Status})`)
            .join(', ');
        const message = `${parts.join(', ')} metadata override(s) need administrator triage: ${sampleTargets}${
            pendingAlertRows.length > 5 ? ` (+${pendingAlertRows.length - 5} more)` : ''
        }.`;
        const resourceConfiguration = JSON.stringify({
            type: 'metadata-overrides',
            tab: 'needs-attention',
            overrideIds: pendingAlertRows.map((r) => r.ID),
        });

        const sender = options?.NotificationSender ?? MetadataOverrideApplierService.DefaultNotificationSender;
        let deliveredToAny = false;

        for (const userId of recipientIds) {
            const payload: MetadataOverrideAlertPayload = {
                UserID: userId,
                TypeName: METADATA_OVERRIDE_ALERT_NOTIFICATION_TYPE,
                Title: title,
                Message: message,
                ResourceConfiguration: resourceConfiguration,
            };
            try {
                const sent = sender
                    ? await sender(payload, contextUser)
                    : await this.createDirectInAppNotification(provider, payload, contextUser);
                if (sent) {
                    deliveredToAny = true;
                }
            } catch (err) {
                LogError(
                    `[MetadataOverrides] Failed sending alert to user '${userId}': ${
                        err instanceof Error ? err.message : String(err)
                    }`,
                );
            }
        }

        if (!deliveredToAny) {
            return 0;
        }

        // Deduplicate: stamp LastCoreChangeNotifiedAt on notified rows.
        for (const row of pendingAlertRows) {
            try {
                row.LastCoreChangeNotifiedAt = now;
                const saved = await row.Save();
                if (!saved) {
                    LogError(
                        `[MetadataOverrides] Failed stamping LastCoreChangeNotifiedAt on '${row.ID}': ${
                            row.LatestResult?.CompleteMessage ?? 'Save() returned false'
                        }`,
                    );
                }
            } catch (err) {
                LogError(
                    `[MetadataOverrides] Failed stamping LastCoreChangeNotifiedAt on '${row.ID}': ${
                        err instanceof Error ? err.message : String(err)
                    }`,
                );
            }
        }

        return pendingAlertRows.length;
    }

    /**
     * Resolves active users holding `Manage Metadata Overrides` authorization via role assignments,
     * falling back to active `User.Type = 'Owner'` users when no role assignment matches.
     */
    public async ResolveAlertRecipientUserIds(
        provider: DatabaseProviderBase,
        contextUser: UserInfo,
    ): Promise<string[]> {
        const rv = new RunView(provider);
        const auth = provider.Authorizations.find(
            (a) => a.Name.trim().toLowerCase() === MANAGE_METADATA_OVERRIDES_AUTHORIZATION.toLowerCase(),
        );
        const allowedRoleIds = (auth?.Roles ?? [])
            .filter((r) => r.Type === 'Allow')
            .map((r) => r.RoleID)
            .filter((id): id is string => Boolean(id));

        const recipientSet = new UUIDSet();
        if (allowedRoleIds.length > 0) {
            const roleList = allowedRoleIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const userRolesRes = await rv.RunView<{ UserID: string }>(
                {
                    EntityName: 'MJ: User Roles',
                    ExtraFilter: `RoleID IN (${roleList})`,
                    Fields: ['UserID'],
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                contextUser,
            );
            if (userRolesRes.Success && userRolesRes.Results.length > 0) {
                const candidateUserIds = Array.from(new UUIDSet(userRolesRes.Results.map((r) => r.UserID)));
                const userList = candidateUserIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                const activeUsersRes = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Users',
                        ExtraFilter: `ID IN (${userList}) AND IsActive = 1`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                        IgnoreMaxRows: true,
                    },
                    contextUser,
                );
                if (activeUsersRes.Success) {
                    for (const u of activeUsersRes.Results) {
                        recipientSet.Add(u.ID);
                    }
                }
            }
        }

        if (recipientSet.Size === 0) {
            // Fallback to active Owner-type users.
            const ownersRes = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Users',
                    ExtraFilter: `Type = 'Owner' AND IsActive = 1`,
                    Fields: ['ID'],
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                contextUser,
            );
            if (ownersRes.Success) {
                for (const u of ownersRes.Results) {
                    recipientSet.Add(u.ID);
                }
            }
        }

        return Array.from(recipientSet);
    }

    private async createDirectInAppNotification(
        provider: DatabaseProviderBase,
        payload: MetadataOverrideAlertPayload,
        contextUser: UserInfo,
    ): Promise<boolean> {
        const rv = new RunView(provider);
        const typeRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: User Notification Types',
                ExtraFilter: `Name = '${EscapeSQLString(payload.TypeName)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        const notificationTypeId = typeRes.Success && typeRes.Results.length > 0 ? typeRes.Results[0].ID : null;

        const notif = await provider.GetEntityObject<MJUserNotificationEntity>(
            'MJ: User Notifications',
            contextUser,
        );
        notif.UserID = payload.UserID;
        notif.Title = payload.Title;
        notif.Message = payload.Message;
        notif.ResourceConfiguration = payload.ResourceConfiguration;
        notif.Unread = true;
        if (notificationTypeId) {
            notif.NotificationTypeID = notificationTypeId;
        }
        return await notif.Save();
    }
}
