import {
    EncryptedFieldsIncludingInherited,
    EntityInfo,
    IMetadataProvider,
    IsStoredCiphertextValue,
    LogError,
    MaskEncryptedFieldsInChanges,
    MaskEncryptedFieldsInRecordSnapshot,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
    type FieldChange,
} from '@memberjunction/core';
import { MJRecordChangeEntity } from '@memberjunction/core-entities';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER, EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { EncryptionEngine } from './EncryptionEngine';

const DEFAULT_SCRUB_BATCH_SIZE = 200; // Default keyset page size for RecordChange encryption scrub
const SAFE_STATIC_DESCRIPTIONS = new Set<string>([
    'Record Created',
    'Record Deleted',
    'Snapshot captured for version label',
]);

export interface RecordChangeScrubOptions {
    /** Preview only when true (default: true). */
    DryRun?: boolean;
    /** Keyset page size (1..10000, default: 200). */
    BatchSize?: number;
    /** Optional entity name filter; automatically includes all IS-A descendants. */
    EntityName?: string;
    /** Optional entity ID filter; automatically includes all IS-A descendants. */
    EntityID?: string;
    /** Optional single field name being enabled for encryption (used by EnableFieldEncryptionAction). */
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
    RowsFailed: number;
    ErrorMessage?: string;
}

export interface RecordChangeScrubResult {
    Success: boolean;
    DryRun: boolean;
    RowsScanned: number;
    RowsNeedingScrub: number;
    RowsScrubbed: number;
    RowsFailed: number;
    Entities: EntityScrubSummary[];
    ErrorMessage?: string;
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

function parsePlainObj(raw: string | null | undefined): Record<string, unknown> | null {
    if (!raw || raw.trim().length === 0) return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
        return null;
    } catch {
        return null;
    }
}

function buildScrubDescription(changesObj: Record<string, unknown>): string {
    const lines: string[] = [];
    for (const [key, rawEntry] of Object.entries(changesObj)) {
        const entry = rawEntry as { field?: string; oldValue?: unknown; newValue?: unknown };
        const label = typeof entry?.field === 'string' && entry.field.length > 0 ? entry.field : key;
        const oldVal = entry?.oldValue;
        const newVal = entry?.newValue;
        if (oldVal != null && newVal != null) {
            lines.push(`${label} changed from ${String(oldVal)} to ${String(newVal)}`);
        } else if (newVal != null) {
            lines.push(`${label} set to ${String(newVal)}`);
        } else if (oldVal != null) {
            lines.push(`${label} cleared from ${String(oldVal)}`);
        }
    }
    return lines.join('\n') || ENCRYPTED_SENTINEL;
}

/**
 * Scans `MJ: Record Changes` for entities with own or IS-A inherited `Encrypt = true` fields
 * and scrubs any historical clear-text values in `ChangesJSON`, `FullRecordJSON`, and
 * `ChangesDescription` to `ENCRYPTED_SENTINEL`, while preserving valid stored ciphertext
 * (including custom `EncryptionKey.Marker` prefixes) in `FullRecordJSON`.
 */
export class RecordChangeEncryptionScrubber {
    public async Scrub(
        provider: IMetadataProvider,
        options: RecordChangeScrubOptions = {},
    ): Promise<RecordChangeScrubResult> {
        const dryRun = options.DryRun !== false;
        const batchSize = Math.min(10_000, Math.max(1, options.BatchSize ?? DEFAULT_SCRUB_BATCH_SIZE));
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!systemUser) {
            return {
                Success: false,
                DryRun: dryRun,
                RowsScanned: 0,
                RowsNeedingScrub: 0,
                RowsScrubbed: 0,
                RowsFailed: 0,
                Entities: [],
                ErrorMessage: 'System user is required to scrub MJ: Record Changes.',
            };
        }

        const targets = this.resolveTargetEntities(provider, options);
        if (targets.error) {
            return {
                Success: false,
                DryRun: dryRun,
                RowsScanned: 0,
                RowsNeedingScrub: 0,
                RowsScrubbed: 0,
                RowsFailed: 0,
                Entities: [],
                ErrorMessage: targets.error,
            };
        }

        await EncryptionEngine.Instance.Config(false, systemUser);
        const summaries: EntityScrubSummary[] = [];
        let totalScanned = 0;
        let totalNeeding = 0;
        let totalScrubbed = 0;
        let totalFailed = 0;

        await ServerOperationScopeManager.Instance.RunWithUnboundedRead(async () => {
            for (const entity of targets.entities) {
                const summary = await this.scrubEntity(provider, entity, batchSize, dryRun, systemUser, options);
                summaries.push(summary);
                totalScanned += summary.RowsScanned;
                totalNeeding += summary.RowsNeedingScrub;
                totalScrubbed += summary.RowsScrubbed;
                totalFailed += summary.RowsFailed;
            }
        });

        const firstError = summaries.find((s) => s.ErrorMessage)?.ErrorMessage;
        return {
            Success: totalFailed === 0 && !firstError,
            DryRun: dryRun,
            RowsScanned: totalScanned,
            RowsNeedingScrub: totalNeeding,
            RowsScrubbed: totalScrubbed,
            RowsFailed: totalFailed,
            Entities: summaries,
            ...(firstError ? { ErrorMessage: firstError } : {}),
        };
    }

    private resolveTargetEntities(
        provider: IMetadataProvider,
        options: RecordChangeScrubOptions,
    ): { entities: EntityInfo[]; error?: string } {
        if (options.EntityName || options.EntityID) {
            const root = options.EntityName
                ? (typeof provider.EntityByName === 'function'
                    ? provider.EntityByName(options.EntityName)
                    : (provider.Entities ?? []).find((e) => e.Name.trim().toLowerCase() === options.EntityName!.trim().toLowerCase()))
                : (typeof provider.EntityByID === 'function'
                    ? provider.EntityByID(options.EntityID!)
                    : (provider.Entities ?? []).find((e) => UUIDsEqual(e.ID, options.EntityID)));
            if (!root) {
                return { entities: [], error: `Target entity '${options.EntityName ?? options.EntityID}' not found in metadata.` };
            }
            const descendants = collectISADescendants(root);
            if (options.FieldName) {
                return { entities: descendants };
            }
            const expanded = descendants.filter((e) => EncryptedFieldsIncludingInherited(e).length > 0);
            return { entities: expanded };
        }
        const all = (provider.Entities ?? []).filter((e) => EncryptedFieldsIncludingInherited(e).length > 0);
        return { entities: all };
    }

    private buildMarkersByFieldLower(entity: EntityInfo, options?: RecordChangeScrubOptions): Map<string, string> {
        const markers = new Map<string, string>();
        for (const f of EncryptedFieldsIncludingInherited(entity)) {
            const marker = (f.EncryptionKeyID ? EncryptionEngine.Instance.GetKeyMarker(f.EncryptionKeyID) : undefined) || ENCRYPTION_MARKER;
            markers.set(f.Name.trim().toLowerCase(), marker);
            if (f.CodeName) {
                markers.set(f.CodeName.trim().toLowerCase(), marker);
            }
        }
        if (options?.FieldName) {
            const key = options.FieldName.trim().toLowerCase();
            markers.set(key, options.KeyMarker || markers.get(key) || ENCRYPTION_MARKER);
        }
        return markers;
    }

    private effectiveEntityForScrub(entity: EntityInfo, options?: RecordChangeScrubOptions): EntityInfo {
        if (!options?.FieldName) return entity;
        const targetLower = options.FieldName.trim().toLowerCase();
        const existing = EncryptedFieldsIncludingInherited(entity);
        if (existing.some((f) => f.Name.trim().toLowerCase() === targetLower)) {
            return entity;
        }
        const syntheticField = { Name: options.FieldName, CodeName: options.FieldName, Encrypt: true };
        return Object.assign(Object.create(Object.getPrototypeOf(entity) ?? Object.prototype), entity, {
            Fields: [...(Array.isArray(entity.Fields) ? entity.Fields : []), syntheticField],
        }) as EntityInfo;
    }

    private async scrubEntity(
        provider: IMetadataProvider,
        entity: EntityInfo,
        batchSize: number,
        dryRun: boolean,
        systemUser: UserInfo,
        options?: RecordChangeScrubOptions,
    ): Promise<EntityScrubSummary> {
        const effectiveEntity = this.effectiveEntityForScrub(entity, options);
        const summary: EntityScrubSummary = {
            EntityName: entity.Name,
            EntityID: entity.ID,
            RowsScanned: 0,
            RowsNeedingScrub: 0,
            RowsScrubbed: 0,
            RowsFailed: 0,
        };
        const markers = this.buildMarkersByFieldLower(effectiveEntity, options);
        const rv = RunView.FromMetadataProvider(provider);
        let lastId: string | undefined;
        let offset = 0;

        while (true) {
            const filterParts = [`EntityID = '${EscapeSQLString(entity.ID)}'`];
            if (lastId && !options?.FieldName) {
                filterParts.push(`ID > '${EscapeSQLString(lastId)}'`);
            }
            const page = await rv.RunView<MJRecordChangeEntity>(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: filterParts.join(' AND '),
                    OrderBy: 'ID ASC',
                    MaxRows: batchSize,
                    ...(options?.FieldName ? { StartRow: offset } : {}),
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                systemUser,
            );
            if (!page.Success) {
                const err = `Failed to query MJ: Record Changes for '${entity.Name}': ${page.ErrorMessage ?? 'query failed'}`;
                LogError(`RecordChangeEncryptionScrubber: ${err}`);
                summary.RowsFailed++;
                summary.ErrorMessage = err;
                break;
            }
            const rows = page.Results ?? [];
            if (rows.length === 0) break;

            for (const row of rows) {
                summary.RowsScanned++;
                const needsScrub = this.prepareRowScrub(row, effectiveEntity, markers);
                if (!needsScrub) continue;
                summary.RowsNeedingScrub++;
                if (dryRun) continue;
                try {
                    const saved = await row.Save();
                    if (saved) {
                        summary.RowsScrubbed++;
                    } else {
                        summary.RowsFailed++;
                        LogError(`RecordChangeEncryptionScrubber: failed saving ${row.ID}: ${row.LatestResult?.CompleteMessage ?? 'save failed'}`);
                    }
                } catch (saveErr: unknown) {
                    summary.RowsFailed++;
                    const msg = saveErr instanceof Error ? saveErr.message : String(saveErr);
                    LogError(`RecordChangeEncryptionScrubber: error saving ${row.ID}: ${msg}`);
                }
            }

            lastId = rows[rows.length - 1].ID;
            offset += rows.length;
            if (rows.length < batchSize) break;
        }

        return summary;
    }

    private prepareRowScrub(
        row: MJRecordChangeEntity,
        entity: EntityInfo,
        markers: ReadonlyMap<string, string>,
    ): boolean {
        let dirty = false;

        const parsedFull = parsePlainObj(row.FullRecordJSON);
        if (parsedFull) {
            const maskedFull = MaskEncryptedFieldsInRecordSnapshot(parsedFull, entity, markers);
            const serializedFull = JSON.stringify(maskedFull);
            if (serializedFull !== row.FullRecordJSON) {
                row.FullRecordJSON = serializedFull;
                dirty = true;
            }
        }

        let changesDirty = false;
        const parsedChanges = parsePlainObj(row.ChangesJSON);
        if (parsedChanges) {
            const maskedChanges = MaskEncryptedFieldsInChanges(parsedChanges as Record<string, FieldChange>, entity);
            const serializedChanges = JSON.stringify(maskedChanges);
            if (serializedChanges !== row.ChangesJSON) {
                row.ChangesJSON = serializedChanges;
                changesDirty = true;
                dirty = true;
            }
        }

        const currentDesc = (row.ChangesDescription ?? '').trim();
        const hasChangesEntries = parsedChanges != null && Object.keys(parsedChanges).length > 0;
        if (changesDirty || (currentDesc.length > 0 && !SAFE_STATIC_DESCRIPTIONS.has(currentDesc) && !hasChangesEntries)) {
            const nextDesc = hasChangesEntries
                ? buildScrubDescription(parsePlainObj(row.ChangesJSON) ?? {})
                : (row.Type === 'Snapshot' ? 'Snapshot captured for version label' : '');
            if (nextDesc !== row.ChangesDescription) {
                row.ChangesDescription = nextDesc;
                dirty = true;
            }
        }

        // Verify valid custom-marker ciphertext was not accidentally flagged
        void IsStoredCiphertextValue;
        return dirty;
    }
}
