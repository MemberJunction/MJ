import {
    BuildEncryptedFieldMarkerMap,
    BuildMaskedRecordChangeDescription,
    EncryptedFieldsIncludingInherited,
    EntityInfo,
    HasEncryptedFieldChangesEntry,
    IMetadataProvider,
    LogError,
    MaskEncryptedFieldsInChangesWithCount,
    MaskEncryptedFieldsInRecordSnapshotWithCount,
    RecordChangeDescriptionMatches,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
    type RecordChangeJSONObject,
    type RecordChangeMaskOptions,
} from '@memberjunction/core';
import { MJRecordChangeEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { EncryptionEngine } from './EncryptionEngine';

/** Default keyset page size for the `MJ: Record Changes` encryption scrub. */
export const DEFAULT_SCRUB_BATCH_SIZE = 200;
/** Largest keyset page size accepted, to bound per-page memory. */
const MAX_SCRUB_BATCH_SIZE = 10_000;

export interface RecordChangeScrubOptions {
    /** Preview only when true (default: true). */
    DryRun?: boolean;
    /** Keyset page size (1..10000, default: 200). */
    BatchSize?: number;
    /** Optional entity name filter; automatically includes all IS-A descendants. */
    EntityName?: string;
    /** Optional entity ID filter; automatically includes all IS-A descendants. */
    EntityID?: string;
    /**
     * Optional field being enabled for encryption (used by `EnableFieldEncryptionAction`). The field
     * is treated as encrypted even when cached metadata does not yet show `Encrypt = true` for it.
     */
    FieldName?: string;
    /** Optional key marker override for `FieldName` (defaults to key's configured marker or `$ENC$`). */
    KeyMarker?: string;
}

export interface EntityScrubSummary {
    EntityName: string;
    EntityID: string;
    RowsScanned: number;
    RowsNeedingScrub: number;
    RowsScrubbed: number;
    /** Rows that could not be handled: unreadable JSON or a save that failed. */
    RowsFailed: number;
    /** IDs of the `MJ: Record Changes` rows counted in `RowsFailed`. */
    FailedRecordChangeIDs: string[];
    ErrorMessage?: string;
}

export interface RecordChangeScrubResult {
    Success: boolean;
    DryRun: boolean;
    RowsScanned: number;
    RowsNeedingScrub: number;
    RowsScrubbed: number;
    RowsFailed: number;
    /** IDs of every `MJ: Record Changes` row counted in `RowsFailed`, across all entities. */
    FailedRecordChangeIDs: string[];
    Entities: EntityScrubSummary[];
    ErrorMessage?: string;
}

/** What the scrubber decided for one `MJ: Record Changes` row. */
type RowScrubPlan =
    | { Outcome: 'Unchanged' }
    | { Outcome: 'Scrub' }
    | { Outcome: 'Unreadable'; Reason: string };

/** A parsed JSON column: `Value` is `null` for an empty column; `Ok` is false when it is not a JSON object. */
type ParsedColumn = { Ok: true; Value: RecordChangeJSONObject | null } | { Ok: false };

/** Per-entity settings used while scrubbing rows. */
interface EntityScrubContext {
    Entity: EntityInfo;
    AdditionalFieldNames: string[];
    MaskOptions: RecordChangeMaskOptions;
}

function collectISADescendants(root: EntityInfo): EntityInfo[] {
    const visited = new UUIDSet();
    const out: EntityInfo[] = [];
    const queue: EntityInfo[] = [root];
    while (queue.length > 0) {
        const cur = queue.shift()!;
        if (visited.Has(cur.ID)) continue;
        visited.Add(cur.ID);
        out.push(cur);
        for (const child of cur.ChildEntities ?? []) {
            if (!visited.Has(child.ID)) {
                queue.push(child);
            }
        }
    }
    return out;
}

function parseJSONColumn(raw: string | null | undefined): ParsedColumn {
    if (!raw || raw.trim().length === 0) {
        return { Ok: true, Value: null };
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed === null) {
            return { Ok: true, Value: null };
        }
        if (typeof parsed === 'object' && !Array.isArray(parsed)) {
            return { Ok: true, Value: parsed as RecordChangeJSONObject };
        }
        return { Ok: false };
    } catch {
        return { Ok: false };
    }
}

function emptySummary(entity: EntityInfo): EntityScrubSummary {
    return {
        EntityName: entity.Name,
        EntityID: entity.ID,
        RowsScanned: 0,
        RowsNeedingScrub: 0,
        RowsScrubbed: 0,
        RowsFailed: 0,
        FailedRecordChangeIDs: [],
    };
}

function failedResult(dryRun: boolean, errorMessage: string): RecordChangeScrubResult {
    return {
        Success: false,
        DryRun: dryRun,
        RowsScanned: 0,
        RowsNeedingScrub: 0,
        RowsScrubbed: 0,
        RowsFailed: 0,
        FailedRecordChangeIDs: [],
        Entities: [],
        ErrorMessage: errorMessage,
    };
}

function combineSummaries(dryRun: boolean, summaries: EntityScrubSummary[]): RecordChangeScrubResult {
    const sum = (pick: (s: EntityScrubSummary) => number) => summaries.reduce((total, s) => total + pick(s), 0);
    const rowsFailed = sum((s) => s.RowsFailed);
    const firstError = summaries.find((s) => s.ErrorMessage)?.ErrorMessage;
    return {
        Success: rowsFailed === 0 && !firstError,
        DryRun: dryRun,
        RowsScanned: sum((s) => s.RowsScanned),
        RowsNeedingScrub: sum((s) => s.RowsNeedingScrub),
        RowsScrubbed: sum((s) => s.RowsScrubbed),
        RowsFailed: rowsFailed,
        FailedRecordChangeIDs: summaries.flatMap((s) => s.FailedRecordChangeIDs),
        Entities: summaries,
        ...(firstError ? { ErrorMessage: firstError } : {}),
    };
}

/**
 * Scans `MJ: Record Changes` for entities with own or IS-A inherited `Encrypt = true` fields
 * and replaces encrypted field values stored in `ChangesJSON` and `FullRecordJSON` with the
 * `ENCRYPTED_SENTINEL` placeholder, rebuilding `ChangesDescription` to match. Stored encrypted
 * forms (including custom `EncryptionKey.Marker` prefixes) in `FullRecordJSON` are kept.
 *
 * A column is written only when at least one value in it was actually replaced, and a description
 * only when it says something different from the rebuilt one, so rows that need nothing are never
 * saved. Rows whose JSON cannot be read are counted as failed and listed by ID.
 */
export class RecordChangeEncryptionScrubber {
    public async Scrub(
        provider: IMetadataProvider,
        options: RecordChangeScrubOptions = {},
    ): Promise<RecordChangeScrubResult> {
        const dryRun = options.DryRun !== false;
        const batchSize = Math.min(MAX_SCRUB_BATCH_SIZE, Math.max(1, options.BatchSize ?? DEFAULT_SCRUB_BATCH_SIZE));
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!systemUser) {
            return failedResult(dryRun, 'System user is required to scrub MJ: Record Changes.');
        }

        const targets = this.resolveTargetEntities(provider, options);
        if (targets.error) {
            return failedResult(dryRun, targets.error);
        }

        await EncryptionEngine.Instance.Config(false, systemUser);
        const summaries: EntityScrubSummary[] = [];
        await ServerOperationScopeManager.Instance.RunWithUnboundedRead(async () => {
            for (const entity of targets.entities) {
                const context = this.buildEntityContext(entity, options);
                summaries.push(await this.scrubEntity(provider, context, batchSize, dryRun, systemUser));
            }
        });
        return combineSummaries(dryRun, summaries);
    }

    private resolveTargetEntities(
        provider: IMetadataProvider,
        options: RecordChangeScrubOptions,
    ): { entities: EntityInfo[]; error?: string } {
        if (options.EntityName || options.EntityID) {
            const root = this.findRootEntity(provider, options);
            if (!root) {
                return { entities: [], error: `Target entity '${options.EntityName ?? options.EntityID}' not found in metadata.` };
            }
            const descendants = collectISADescendants(root);
            if (options.FieldName) {
                return { entities: descendants };
            }
            return { entities: descendants.filter((e) => EncryptedFieldsIncludingInherited(e).length > 0) };
        }
        const all = (provider.Entities ?? []).filter((e) => EncryptedFieldsIncludingInherited(e).length > 0);
        return { entities: all };
    }

    private findRootEntity(provider: IMetadataProvider, options: RecordChangeScrubOptions): EntityInfo | undefined {
        if (options.EntityName) {
            const target = options.EntityName.trim().toLowerCase();
            return typeof provider.EntityByName === 'function'
                ? provider.EntityByName(options.EntityName)
                : (provider.Entities ?? []).find((e) => e.Name.trim().toLowerCase() === target);
        }
        return typeof provider.EntityByID === 'function'
            ? provider.EntityByID(options.EntityID!)
            : (provider.Entities ?? []).find((e) => UUIDsEqual(e.ID, options.EntityID));
    }

    /**
     * The field names to treat as encrypted beyond the entity metadata: `options.FieldName` and,
     * when the entity has that field, its `CodeName`.
     */
    private additionalFieldNames(entity: EntityInfo, options: RecordChangeScrubOptions): string[] {
        if (!options.FieldName) {
            return [];
        }
        const target = options.FieldName.trim().toLowerCase();
        const field = (entity.Fields ?? []).find((f) => f.Name.trim().toLowerCase() === target);
        return field?.CodeName ? [options.FieldName, field.CodeName] : [options.FieldName];
    }

    private buildEntityContext(entity: EntityInfo, options: RecordChangeScrubOptions): EntityScrubContext {
        const additional = this.additionalFieldNames(entity, options);
        const markers = BuildEncryptedFieldMarkerMap(
            entity,
            (keyId) => EncryptionEngine.Instance.GetKeyMarker(keyId),
            additional,
            options.KeyMarker,
        );
        return {
            Entity: entity,
            AdditionalFieldNames: additional,
            MaskOptions: { MarkersByFieldLower: markers, AdditionalEncryptedFieldNames: additional },
        };
    }

    private async scrubEntity(
        provider: IMetadataProvider,
        context: EntityScrubContext,
        batchSize: number,
        dryRun: boolean,
        systemUser: UserInfo,
    ): Promise<EntityScrubSummary> {
        const summary = emptySummary(context.Entity);
        const rv = RunView.FromMetadataProvider(provider);
        let lastId: string | undefined;

        while (true) {
            const page = await this.loadPage(rv, context.Entity, lastId, batchSize, systemUser);
            if (!page.Success) {
                const err = `Failed to query MJ: Record Changes for '${context.Entity.Name}': ${page.ErrorMessage ?? 'query failed'}`;
                LogError(`RecordChangeEncryptionScrubber: ${err}`);
                summary.ErrorMessage = err;
                break;
            }
            const rows = page.Results;
            for (const row of rows) {
                await this.processRow(row, context, dryRun, summary);
            }
            if (rows.length < batchSize) break;
            lastId = rows[rows.length - 1].ID;
        }
        return summary;
    }

    /** Loads the next keyset page (`ID > lastId`, ordered by ID) of an entity's record changes. */
    private async loadPage(
        rv: RunView,
        entity: EntityInfo,
        lastId: string | undefined,
        batchSize: number,
        systemUser: UserInfo,
    ): Promise<{ Success: boolean; Results: MJRecordChangeEntity[]; ErrorMessage?: string }> {
        const filterParts = [`EntityID = '${EscapeSQLString(entity.ID)}'`];
        if (lastId) {
            filterParts.push(`ID > '${EscapeSQLString(lastId)}'`);
        }
        const page = await rv.RunView<MJRecordChangeEntity>(
            {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: filterParts.join(' AND '),
                OrderBy: 'ID ASC',
                MaxRows: batchSize,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        return { Success: page.Success, Results: page.Results ?? [], ErrorMessage: page.ErrorMessage };
    }

    private async processRow(
        row: MJRecordChangeEntity,
        context: EntityScrubContext,
        dryRun: boolean,
        summary: EntityScrubSummary,
    ): Promise<void> {
        summary.RowsScanned++;
        const plan = this.planRowScrub(row, context);
        if (plan.Outcome === 'Unchanged') {
            return;
        }
        if (plan.Outcome === 'Unreadable') {
            this.recordFailure(summary, row.ID, plan.Reason);
            return;
        }
        summary.RowsNeedingScrub++;
        if (dryRun) {
            return;
        }
        await this.saveRow(row, summary);
    }

    private async saveRow(row: MJRecordChangeEntity, summary: EntityScrubSummary): Promise<void> {
        try {
            if (await row.Save()) {
                summary.RowsScrubbed++;
            } else {
                this.recordFailure(summary, row.ID, `save failed: ${row.LatestResult?.CompleteMessage ?? 'no details returned'}`);
            }
        } catch (saveErr: unknown) {
            const msg = saveErr instanceof Error ? saveErr.message : String(saveErr);
            this.recordFailure(summary, row.ID, `save error: ${msg}`);
        }
    }

    private recordFailure(summary: EntityScrubSummary, rowId: string, reason: string): void {
        summary.RowsFailed++;
        summary.FailedRecordChangeIDs.push(rowId);
        LogError(`RecordChangeEncryptionScrubber: record change ${rowId} (${summary.EntityName}) not handled: ${reason}`);
    }

    /**
     * Decides what one row needs and, when it needs a change, sets only the columns in which a value
     * was actually replaced (plus `ChangesDescription` when it no longer matches the masked changes).
     */
    private planRowScrub(row: MJRecordChangeEntity, context: EntityScrubContext): RowScrubPlan {
        const full = parseJSONColumn(row.FullRecordJSON);
        if (!full.Ok) {
            return { Outcome: 'Unreadable', Reason: 'FullRecordJSON is not a JSON object' };
        }
        const changes = parseJSONColumn(row.ChangesJSON);
        if (!changes.Ok) {
            return { Outcome: 'Unreadable', Reason: 'ChangesJSON is not a JSON object' };
        }
        const fullChanged = this.applyFullRecordMask(row, full.Value, context);
        const changesChanged = this.applyChangesMask(row, changes.Value, context);
        return fullChanged || changesChanged ? { Outcome: 'Scrub' } : { Outcome: 'Unchanged' };
    }

    private applyFullRecordMask(
        row: MJRecordChangeEntity,
        full: RecordChangeJSONObject | null,
        context: EntityScrubContext,
    ): boolean {
        const result = MaskEncryptedFieldsInRecordSnapshotWithCount(full, context.Entity, context.MaskOptions);
        if (result.MaskedCount === 0) {
            return false;
        }
        row.FullRecordJSON = JSON.stringify(result.Value);
        return true;
    }

    private applyChangesMask(
        row: MJRecordChangeEntity,
        changes: RecordChangeJSONObject | null,
        context: EntityScrubContext,
    ): boolean {
        if (!changes || !HasEncryptedFieldChangesEntry(changes, context.Entity, context.AdditionalFieldNames)) {
            return false;
        }
        let changed = false;
        const result = MaskEncryptedFieldsInChangesWithCount(changes, context.Entity, context.MaskOptions);
        if (result.MaskedCount > 0) {
            row.ChangesJSON = JSON.stringify(result.Value);
            changed = true;
        }
        if (!RecordChangeDescriptionMatches(row.ChangesDescription, result.Value)) {
            row.ChangesDescription = BuildMaskedRecordChangeDescription(result.Value, row.ChangesDescription);
            changed = true;
        }
        return changed;
    }
}
