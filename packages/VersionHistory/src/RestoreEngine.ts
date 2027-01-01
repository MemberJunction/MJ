import {
    BaseEntity,
    CompositeKey,
    EncryptedFieldsIncludingInherited,
    EntityInfo,
    IMetadataProvider,
    Metadata,
    RunView,
    UserInfo,
    LogError,
    LogStatus,
} from '@memberjunction/core';
import { IsEncryptedSentinel, UUIDsEqual } from '@memberjunction/global';
import { EncryptionEngine } from '@memberjunction/encryption';
import {
    MJVersionLabelEntity,
    MJVersionLabelItemEntityType,
    MJVersionLabelRestoreEntity,
} from '@memberjunction/core-entities';
import {
    RestoreItemResult,
    RestoreOptions,
    RestoreResult,
    RestoreStatus,
    VersionLabelScope,
} from './types';
import { SortByEntityDependencyOrder } from '@memberjunction/record-graph';
import { LabelManager } from './LabelManager';
import { SnapshotBuilder } from './SnapshotBuilder';
import {
    ENTITY_VERSION_LABEL_ITEMS,
    ENTITY_VERSION_LABEL_RESTORES,
    ENTITY_VERSION_LABELS,
    SqlEquals,
    SqlNotIn,
    LoadRecordChangeSnapshotForRestore,
    LoadEntityById,
    BuildPrimaryKeyForLoad,
} from './constants';

/** Batch size for progress update writes — only persist every N items. */
const PROGRESS_UPDATE_INTERVAL = 10;

/**
 * Restores records to the state captured by a version label.
 *
 * Key behaviors:
 * - Automatically creates a "Pre-Restore" safety label before making changes
 * - Restores in topological order (parents before children) based on entity
 *   relationships to maintain referential integrity
 * - Tracks progress and errors in a VersionLabelRestore audit record
 * - Supports dry-run mode for previewing changes without applying them
 */
export class RestoreEngine {
    private labelMgr = new LabelManager();
    private snapshotBldr = new SnapshotBuilder();

    /** Optional provider override; falls back to Metadata.Provider when not set. */
    private _provider?: IMetadataProvider;

    /** Returns the active provider — explicit override if set, otherwise the global default. */
    protected get ProviderToUse(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }

    /**
     * Restore records to the state captured by a version label.
     */
    public async RestoreToLabel(
        labelId: string,
        options: RestoreOptions,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<RestoreResult> {
        if (provider) this._provider = provider;
        const resolvedOptions = this.resolveDefaults(options);

        // Load the target label
        const label = await LoadEntityById<MJVersionLabelEntity>(ENTITY_VERSION_LABELS, labelId, contextUser);
        if (!label) throw new Error(`Version label '${labelId}' not found`);

        const labelName = label.Name;
        const labelScope = label.Scope;
        LogStatus(`VersionHistory: Starting restore to label '${labelName}' (${labelId})`);

        // Load all label items to restore
        const items = await this.loadLabelItems(labelId, resolvedOptions, contextUser);
        if (items.length === 0) {
            LogStatus('VersionHistory: No items to restore');
            return this.emptyResult(resolvedOptions.DryRun);
        }

        // Create pre-restore safety label
        let preRestoreLabelId: string | null = null;
        if (resolvedOptions.CreatePreRestoreLabel && !resolvedOptions.DryRun) {
            preRestoreLabelId = await this.createPreRestoreLabel(labelName, labelScope, items, contextUser);
        }

        // Create the restore audit record
        let restoreAuditId: string | null = null;
        if (!resolvedOptions.DryRun) {
            restoreAuditId = await this.createRestoreAuditRecord(
                labelId,
                items.length,
                preRestoreLabelId,
                contextUser
            );
        }

        // Sort items by entity dependency order and process them
        const sortedItems = this.sortByDependencyOrder(items);
        const { details, restoredCount, failedCount, skippedCount } =
            await this.processRestoreItems(sortedItems, resolvedOptions.DryRun, restoreAuditId, contextUser);

        // Finalize the audit record
        const finalStatus = this.determineFinalStatus(restoredCount, failedCount, items.length);
        if (restoreAuditId && !resolvedOptions.DryRun) {
            await this.finalizeRestoreAudit(restoreAuditId, finalStatus, failedCount, details, contextUser);
        }

        // Mark the label as restored
        if (!resolvedOptions.DryRun && finalStatus !== 'Error') {
            await this.labelMgr.MarkLabelRestored(labelId, contextUser);
        }

        LogStatus(`VersionHistory: Restore complete. ${restoredCount} restored, ${failedCount} failed, ${skippedCount} skipped.`);

        return {
            RestoreID: restoreAuditId ?? 'dry-run',
            PreRestoreLabelID: preRestoreLabelId,
            Status: finalStatus,
            RestoredCount: restoredCount,
            FailedCount: failedCount,
            SkippedCount: skippedCount,
            Details: details,
        };
    }

    // -----------------------------------------------------------------------
    // Private helpers
    // -----------------------------------------------------------------------

    /**
     * Process all restore items in order, tracking progress and updating the
     * audit record in batches.
     */
    private async processRestoreItems(
        sortedItems: MJVersionLabelItemEntityType[],
        dryRun: boolean,
        restoreAuditId: string | null,
        contextUser: UserInfo
    ): Promise<RestoreProgressTotals> {
        const details: RestoreItemResult[] = [];
        let restoredCount = 0;
        let failedCount = 0;
        let skippedCount = 0;

        for (let i = 0; i < sortedItems.length; i++) {
            const result = await this.restoreSingleItem(sortedItems[i], dryRun, contextUser);
            details.push(result);

            switch (result.Status) {
                case 'Restored':
                    restoredCount++;
                    break;
                case 'Failed':
                    failedCount++;
                    break;
                case 'Skipped':
                    skippedCount++;
                    break;
            }

            // Batch progress updates — only write every N items or on the last item
            const isLastItem = i === sortedItems.length - 1;
            const isBatchBoundary = (i + 1) % PROGRESS_UPDATE_INTERVAL === 0;
            if (restoreAuditId && !dryRun && (isBatchBoundary || isLastItem)) {
                await this.updateRestoreProgress(restoreAuditId, restoredCount, failedCount, contextUser);
            }
        }

        return { details, restoredCount, failedCount, skippedCount };
    }

    /**
     * Load all VersionLabelItems for a label, optionally filtered.
     */
    private async loadLabelItems(
        labelId: string,
        options: Required<RestoreOptions>,
        contextUser: UserInfo
    ): Promise<MJVersionLabelItemEntityType[]> {
        const rv = new RunView();

        let extraFilter = SqlEquals('VersionLabelID', labelId);

        // Apply entity exclusion
        if (options.SkipEntities && options.SkipEntities.length > 0) {
            const md = this.ProviderToUse;
            const excludeIds = options.SkipEntities
                .map(name => md.EntityByName(name)?.ID)
                .filter((id): id is string => id != null);
            if (excludeIds.length > 0) {
                extraFilter += ` AND ${SqlNotIn('EntityID', excludeIds)}`;
            }
        }

        const result = await rv.RunView<MJVersionLabelItemEntityType>({
            EntityName: ENTITY_VERSION_LABEL_ITEMS,
            ExtraFilter: extraFilter,
            ResultType: 'simple',
        }, contextUser);

        if (!result.Success) {
            LogError(`RestoreEngine: Failed to load label items: ${result.ErrorMessage}`);
            return [];
        }

        let items = result.Results;

        // Apply selected records filter
        if (options.Scope === 'Selected' && options.SelectedRecords && options.SelectedRecords.length > 0) {
            items = this.filterBySelectedRecords(items, options.SelectedRecords);
        }

        return items;
    }

    /**
     * Filter label items to only include those matching a set of selected records.
     */
    private filterBySelectedRecords(
        items: MJVersionLabelItemEntityType[],
        selectedRecords: Array<{ EntityName: string; RecordID: string }>
    ): MJVersionLabelItemEntityType[] {
        const selectedSet = new Set(
            selectedRecords.map(s => `${s.EntityName}::${s.RecordID}`)
        );
        const md = this.ProviderToUse;
        return items.filter(item => {
            const entityInfo = md.EntityByID(item.EntityID);
            const entityName = entityInfo?.Name ?? '';
            return selectedSet.has(`${entityName}::${item.RecordID}`);
        });
    }

    /**
     * Sort label items by entity dependency order so parents are restored
     * before their children.
     * Delegates to SortByEntityDependencyOrder in @memberjunction/record-graph.
     */
    private sortByDependencyOrder(items: MJVersionLabelItemEntityType[]): MJVersionLabelItemEntityType[] {
        return SortByEntityDependencyOrder(items, i => i.EntityID, this.ProviderToUse);
    }

    /**
     * Restore a single record to its labeled state.
     */
    private async restoreSingleItem(
        item: MJVersionLabelItemEntityType,
        dryRun: boolean,
        contextUser: UserInfo
    ): Promise<RestoreItemResult> {
        const entityInfo = this.resolveEntityInfo(item.EntityID);
        if (!entityInfo) {
            return this.failedItemResult(`Unknown(${item.EntityID})`, item.RecordID,
                `Entity with ID '${item.EntityID}' not found in metadata`);
        }

        try {
            const rawSnapshot = await LoadRecordChangeSnapshotForRestore(item.RecordChangeID, entityInfo, contextUser);
            if (!rawSnapshot) {
                return this.failedItemResult(entityInfo.Name, item.RecordID,
                    'Could not load snapshot from RecordChange');
            }
            const snapshot = await this.resolveSnapshotValues(rawSnapshot, entityInfo, contextUser);

            if (dryRun) {
                const fieldsNotRestored = snapshot.FieldsNotRestored;
                return {
                    EntityName: entityInfo.Name,
                    RecordID: item.RecordID,
                    Status: 'Restored',
                    ...(fieldsNotRestored.length > 0
                        ? {
                              FieldsNotRestored: fieldsNotRestored,
                              Warning: `Encrypted fields cannot be restored from this snapshot and will be left unchanged: ${fieldsNotRestored.join(', ')}`,
                          }
                        : {}),
                };
            }

            return await this.applyRestore(entityInfo, item.RecordID, snapshot, contextUser);
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            LogError(`RestoreEngine: Error restoring ${entityInfo.Name}/${item.RecordID}: ${msg}`);
            return this.failedItemResult(entityInfo.Name, item.RecordID, msg);
        }
    }

    /**
     * Resolve entity metadata by ID.
     */
    private resolveEntityInfo(entityId: string): EntityInfo | null {
        const md = this.ProviderToUse;
        return md.EntityByID(entityId) ?? null;
    }

    /**
     * Apply the snapshot data to an existing or new entity and save it.
     */
    private async applyRestore(
        entityInfo: EntityInfo,
        recordId: string,
        snapshot: ResolvedSnapshot,
        contextUser: UserInfo
    ): Promise<RestoreItemResult> {
        const entity = await this.loadOrCreateEntity(entityInfo, recordId, contextUser);
        if (!entity) {
            return this.failedItemResult(entityInfo.Name, recordId, 'Could not load entity for restore');
        }

        const wasExisting = entity.IsSaved;
        const anyChanged = this.applySnapshotToEntity(entity, snapshot.Values, entityInfo);
        const fieldsNotRestored = snapshot.FieldsNotRestored;
        const warning = fieldsNotRestored.length > 0
            ? (wasExisting
                ? `Encrypted fields could not be restored from this snapshot and were left unchanged: ${fieldsNotRestored.join(', ')}`
                : `Encrypted fields could not be restored from this snapshot on re-create; please re-enter: ${fieldsNotRestored.join(', ')}`)
            : undefined;
        if (!anyChanged) {
            return {
                EntityName: entityInfo.Name,
                RecordID: recordId,
                Status: 'Skipped',
                ...(fieldsNotRestored.length > 0 ? { FieldsNotRestored: fieldsNotRestored, Warning: warning } : {}),
            };
        }

        const saved = await entity.Save();
        if (!saved) {
            return {
                ...this.failedItemResult(entityInfo.Name, recordId, entity.LatestResult?.CompleteMessage || 'Save failed'),
                ...(fieldsNotRestored.length > 0 ? { FieldsNotRestored: fieldsNotRestored, Warning: warning } : {}),
            };
        }

        return {
            EntityName: entityInfo.Name,
            RecordID: recordId,
            Status: 'Restored',
            ...(fieldsNotRestored.length > 0 ? { FieldsNotRestored: fieldsNotRestored, Warning: warning } : {}),
        };
    }

    /**
     * Build a failed RestoreItemResult.
     */
    private failedItemResult(entityName: string, recordId: string, errorMessage: string): RestoreItemResult {
        return { EntityName: entityName, RecordID: recordId, Status: 'Failed', ErrorMessage: errorMessage };
    }

    /**
     * Load an existing entity record, or create a new one if it doesn't exist.
     */
    private async loadOrCreateEntity(
        entityInfo: EntityInfo,
        recordId: string,
        contextUser: UserInfo
    ): Promise<BaseEntity | null> {
        const md = this.ProviderToUse;
        const entity = await md.GetEntityObject<BaseEntity>(entityInfo.Name, contextUser);

        // Try to load existing record using the entity's actual primary key
        try {
            const key = BuildPrimaryKeyForLoad(entityInfo, recordId);
            const loaded = await entity.InnerLoad(key);
            if (loaded) return entity;
        } catch {
            // Record doesn't exist — fall through to create
        }

        // Record doesn't exist; return fresh entity for insert
        return await md.GetEntityObject<BaseEntity>(entityInfo.Name, contextUser);
    }

    /**
     * Prepare a snapshot for writing: every writable field's value, with values of fields marked
     * Encrypt (own or IS-A inherited) decrypted from their stored encrypted form. A field that is not
     * marked Encrypt is never decrypted: its value is written as it is, unless it is in a stored
     * encrypted form, in which case the field keeps its current value. A field whose value is the
     * encrypted-field placeholder, cannot be decrypted, or is left unchanged for the reason above is
     * left out of the values and listed in FieldsNotRestored.
     */
    private async resolveSnapshotValues(
        snapshotData: Record<string, unknown>,
        entityInfo: EntityInfo,
        contextUser: UserInfo
    ): Promise<ResolvedSnapshot> {
        const engine = await this.loadEncryptionEngine(contextUser);
        const encryptedNames = new Set(
            EncryptedFieldsIncludingInherited(entityInfo).map(f => f.Name.trim().toLowerCase())
        );
        const values: Record<string, unknown> = {};
        const fieldsNotRestored: string[] = [];

        for (const field of entityInfo.Fields) {
            if (field.ReadOnly || field.IsPrimaryKey || field.Name.startsWith('__mj_')) continue;
            const snapshotValue = snapshotData[field.Name];
            if (snapshotValue === undefined) continue;

            const isEncrypted = encryptedNames.has(field.Name.trim().toLowerCase());
            const decoded = await this.decodeSnapshotValue(snapshotValue, isEncrypted, engine, contextUser);
            if ('Reason' in decoded) {
                LogStatus(`RestoreEngine: leaving ${entityInfo.Name}.${field.Name} unchanged: ${decoded.Reason}`);
                fieldsNotRestored.push(field.Name);
            } else {
                values[field.Name] = decoded.Value;
            }
        }
        return { Values: values, FieldsNotRestored: fieldsNotRestored };
    }

    /**
     * Load the encryption engine's key metadata so values written with a key's custom marker are
     * recognized. A failure is logged and not fatal: an encrypted value then fails to decrypt and
     * its field is reported as not restored.
     */
    private async loadEncryptionEngine(contextUser: UserInfo): Promise<EncryptionEngine> {
        const engine = EncryptionEngine.Instance;
        try {
            await engine.Config(false, contextUser, this.ProviderToUse);
        } catch (e: unknown) {
            LogError(`RestoreEngine: could not load encryption keys: ${e instanceof Error ? e.message : String(e)}`);
        }
        return engine;
    }

    /**
     * One snapshot value as it should be written. Only a field marked Encrypt is decrypted (Decrypt
     * returns a value that is not in a stored encrypted form unchanged). For any other field, a value
     * in a stored encrypted form is not written, because the field does not hold encrypted values.
     */
    private async decodeSnapshotValue(
        value: unknown,
        isEncryptedField: boolean,
        engine: EncryptionEngine,
        contextUser: UserInfo
    ): Promise<DecodedSnapshotValue> {
        if (IsPlaceholderValue(value)) {
            return { Reason: 'the snapshot holds the encrypted-field placeholder' };
        }
        if (typeof value !== 'string' || value === '') return { Value: value };
        if (!isEncryptedField) {
            return IsStoredEncryptedForm(value, engine)
                ? { Reason: 'the value is in a stored encrypted form and the field is not marked Encrypt' }
                : { Value: value };
        }
        try {
            return { Value: await engine.Decrypt(value, contextUser) };
        } catch (e: unknown) {
            return { Reason: `the value could not be decrypted (${e instanceof Error ? e.message : String(e)})` };
        }
    }

    /**
     * Apply prepared snapshot values to an entity. Returns true when at least one field changed.
     */
    private applySnapshotToEntity(
        entity: BaseEntity,
        values: Record<string, unknown>,
        entityInfo: EntityInfo
    ): boolean {
        let anyChanged = false;
        for (const field of entityInfo.Fields) {
            if (!(field.Name in values)) continue;
            const snapshotValue = values[field.Name];
            if (!this.valuesDiffer(entity.Get(field.Name), snapshotValue)) continue;
            entity.Set(field.Name, snapshotValue);
            anyChanged = true;
        }
        return anyChanged;
    }

    /**
     * Check if two values are meaningfully different.
     */
    private valuesDiffer(a: unknown, b: unknown): boolean {
        if (a === b) return false;
        if (a == null && b == null) return false;
        return String(a) !== String(b);
    }

    /**
     * Create a "Pre-Restore" safety label capturing current state of all
     * records that will be affected by the restore.
     */
    private async createPreRestoreLabel(
        targetLabelName: string,
        targetLabelScope: VersionLabelScope,
        items: MJVersionLabelItemEntityType[],
        contextUser: UserInfo
    ): Promise<string> {
        const label = await this.labelMgr.CreateLabel({
            Name: `Pre-Restore: ${targetLabelName} (${new Date().toISOString()})`,
            Description: `Automatic safety snapshot created before restoring to label '${targetLabelName}'`,
            Scope: targetLabelScope,
        }, contextUser);

        const preRestoreLabelId = label.ID;
        const md = this.ProviderToUse;

        // Capture current state of each record that will be restored
        for (const item of items) {
            const entityInfo = md.EntityByID(item.EntityID);
            if (!entityInfo) continue;

            // VersionLabelItem.RecordID is a CompositeKey segment (SnapshotBuilder writes
            // ToConcatenatedString). Parse it — wrapping it as the first PK's value would have made
            // the key `ID='ID|abc'`, and a composite key can't be a single value at all.
            const key = CompositeKey.FromURLSegment(entityInfo, item.RecordID);

            await this.snapshotBldr.CaptureRecord(
                preRestoreLabelId,
                entityInfo.Name,
                key,
                false, // Don't walk dependencies — we already have the full item list
                {},
                contextUser
            );
        }

        LogStatus(`VersionHistory: Created pre-restore safety label (${preRestoreLabelId})`);
        return preRestoreLabelId;
    }

    /**
     * Create a VersionLabelRestore audit record.
     */
    private async createRestoreAuditRecord(
        labelId: string,
        totalItems: number,
        preRestoreLabelId: string | null,
        contextUser: UserInfo
    ): Promise<string> {
        const md = this.ProviderToUse;
        const restore = await md.GetEntityObject<MJVersionLabelRestoreEntity>(ENTITY_VERSION_LABEL_RESTORES, contextUser);

        restore.VersionLabelID = labelId;
        restore.Status = 'In Progress';
        restore.UserID = contextUser.ID;
        restore.TotalItems = totalItems;
        restore.CompletedItems = 0;
        restore.FailedItems = 0;
        if (preRestoreLabelId) {
            restore.PreRestoreLabelID = preRestoreLabelId;
        }

        const saved = await restore.Save();
        if (!saved) {
            throw new Error('Failed to create restore audit record');
        }

        return restore.ID;
    }

    /**
     * Update restore progress counters.
     */
    private async updateRestoreProgress(
        restoreId: string,
        completedItems: number,
        failedItems: number,
        contextUser: UserInfo
    ): Promise<void> {
        try {
            const restore = await LoadEntityById<MJVersionLabelRestoreEntity>(ENTITY_VERSION_LABEL_RESTORES, restoreId, contextUser);
            if (!restore) return;

            restore.CompletedItems = completedItems;
            restore.FailedItems = failedItems;
            await restore.Save();
        } catch (e: unknown) {
            // Non-critical — progress update failure shouldn't stop the restore
            const msg = e instanceof Error ? e.message : String(e);
            LogError(`RestoreEngine: Failed to update restore progress for ${restoreId}: ${msg}`);
        }
    }

    /**
     * Finalize the restore audit record.
     */
    private async finalizeRestoreAudit(
        restoreId: string,
        status: RestoreStatus,
        failedCount: number,
        details: RestoreItemResult[],
        contextUser: UserInfo
    ): Promise<void> {
        try {
            const restore = await LoadEntityById<MJVersionLabelRestoreEntity>(ENTITY_VERSION_LABEL_RESTORES, restoreId, contextUser);
            if (!restore) return;

            restore.Status = status;
            restore.EndedAt = new Date();

            const errorLog = BuildRestoreErrorLog(failedCount, details);
            if (errorLog) {
                restore.ErrorLog = errorLog;
            }

            await restore.Save();
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            LogError(`RestoreEngine: Error finalizing audit record: ${msg}`);
        }
    }

    /**
     * Determine the overall status based on counts.
     */
    private determineFinalStatus(
        restored: number,
        failed: number,
        _total: number
    ): RestoreStatus {
        if (failed === 0) return 'Complete';
        if (restored === 0) return 'Error';
        return 'Partial';
    }

    /**
     * Apply defaults to restore options.
     */
    private resolveDefaults(options: RestoreOptions): Required<RestoreOptions> {
        return {
            DryRun: options.DryRun ?? false,
            Scope: options.Scope ?? 'Full',
            SelectedRecords: options.SelectedRecords ?? [],
            SkipEntities: options.SkipEntities ?? [],
            CreatePreRestoreLabel: options.CreatePreRestoreLabel ?? true,
        };
    }

    /**
     * Create an empty result (used when there's nothing to restore).
     */
    private emptyResult(dryRun: boolean): RestoreResult {
        return {
            RestoreID: dryRun ? 'dry-run' : '',
            PreRestoreLabelID: null,
            Status: 'Complete',
            RestoredCount: 0,
            FailedCount: 0,
            SkippedCount: 0,
            Details: [],
        };
    }
}

/** A snapshot prepared for writing: the values to set and the fields left unchanged. */
interface ResolvedSnapshot {
    Values: Record<string, unknown>;
    FieldsNotRestored: string[];
}

/** One snapshot value as it should be written, or why it cannot be. */
type DecodedSnapshotValue = { Value: unknown } | { Reason: string };

/**
 * True when a value starts with the default encryption marker or the marker of any known
 * encryption key, i.e. it is in the form encrypted fields are stored in.
 */
function IsStoredEncryptedForm(value: string, engine: EncryptionEngine): boolean {
    if (engine.IsEncrypted(value)) return true;
    return engine.EncryptionKeys.some(key => !!key.Marker && value.startsWith(key.Marker));
}

/** True when a snapshot value is the encrypted-field placeholder rather than real data. */
function IsPlaceholderValue(value: unknown): boolean {
    return typeof value === 'string' && IsEncryptedSentinel(value);
}

/**
 * Build the audit record's ErrorLog text: one line per failed item, followed by one line per item
 * that carries a warning (for example encrypted fields left unchanged). Returns null when there is
 * nothing to record.
 */
function BuildRestoreErrorLog(failedCount: number, details: RestoreItemResult[]): string | null {
    const failedLines = failedCount > 0
        ? details
            .filter(d => d.Status === 'Failed')
            .map(d => `${d.EntityName}/${d.RecordID}: ${d.ErrorMessage ?? 'Save failed with no message'}`)
        : [];
    const warningLines = details
        .filter(d => d.Warning)
        .map(d => `Warning: ${d.EntityName}/${d.RecordID}: ${d.Warning}`);
    const lines = [...failedLines, ...warningLines];
    return lines.length > 0 ? lines.join('\n') : null;
}

/**
 * Progress totals returned from the item-processing loop.
 */
interface RestoreProgressTotals {
    details: RestoreItemResult[];
    restoredCount: number;
    failedCount: number;
    skippedCount: number;
}
