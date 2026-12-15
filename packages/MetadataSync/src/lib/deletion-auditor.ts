import { Metadata, UserInfo, RunView } from '@memberjunction/core';
import {
    FlattenedRecord,
    ReverseDependency,
    RecordDependencyAnalyzer
} from './record-dependency-analyzer';
import { DatabaseReference, DatabaseReferenceScanner } from './database-reference-scanner';
import { EntityForeignKeyHelper } from './entity-foreign-key-helper';
import { SyncEngine } from './sync-engine';
import { ParseEnvReference } from './env-reference';
import { METADATA_KEYWORDS } from '../constants/metadata-keywords';
/**
 * Complete audit result for deletion operations
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DeletionAudit {
    // Records explicitly marked for deletion (delete: true in metadata)
    explicitDeletes: Map<string, FlattenedRecord>;

    // Records that must be deleted due to FK dependencies
    implicitDeletes: Map<string, FlattenedRecord>;

    // Records marked for deletion that already don't exist in the database
    alreadyDeleted: Map<string, FlattenedRecord>;

    // Database records that reference records being deleted (not in metadata)
    databaseOnlyReferences: DatabaseReference[];

    // Synthetic FlattenedRecords created from database-only references for deletion
    // These are included in deletionLevels when deleteDbOnly option is enabled
    databaseOnlyDeletions: FlattenedRecord[];

    // Reverse dependency map: recordId -> records that depend on it
    reverseDependencies: Map<string, ReverseDependency[]>;

    // Deletion order (reverse topological sort) - highest dependency level first
    deletionLevels: FlattenedRecord[][];

    // Errors/warnings
    circularDependencies: string[][];
    orphanedReferences: ReverseDependency[];
}

/**
 * Performs comprehensive deletion auditing across all metadata files
 * Identifies all records that need to be deleted, in what order, and potential issues
 */
export class DeletionAuditor {
    /** Maximum number of values placed in a single `IN (...)` clause when batching existence checks. */
    private static readonly MAX_IN_CLAUSE = 1000;

    constructor(
        private metadata: Metadata,
        private contextUser: UserInfo
    ) {}

    /**
     * Perform comprehensive deletion audit across all metadata files
     *
     * This analyzes:
     * 1. Which records are explicitly marked for deletion
     * 2. Which records must be implicitly deleted (due to FK constraints)
     * 3. Database-only references that will prevent deletion
     * 4. Correct deletion order (reverse topological sort)
     * 5. Circular dependencies
     *
     * @param allRecords All flattened records from all metadata files
     * @param deleteDbOnly If true, includes database-only references in the deletion levels
     * @returns Complete deletion audit
     */
    async AuditDeletions(allRecords: FlattenedRecord[], deleteDbOnly: boolean = false): Promise<DeletionAudit> {
        // Step 1: Identify records explicitly marked for deletion
        const explicitDeletes = this.findExplicitDeletes(allRecords);

        // Step 2: Build reverse dependency map for all records
        const analyzer = new RecordDependencyAnalyzer();
        const reverseDependencies = analyzer.buildReverseDependencyMap(allRecords);

        // Step 3: Find implicit deletes (records that depend on explicit deletes)
        const implicitDeletes = this.findImplicitDeletes(
            explicitDeletes,
            reverseDependencies,
            allRecords
        );

        // Step 4: Check which records actually exist in the database
        const allDeletes = new Map([...explicitDeletes, ...implicitDeletes]);
        const { existingRecords, alreadyDeleted } = await this.checkRecordExistence(
            Array.from(allDeletes.values())
        );

        // Step 5: Scan database for existing references (only for records that still exist)
        const reverseFKMap = EntityForeignKeyHelper.buildReverseFKMap(this.metadata);
        const scanner = new DatabaseReferenceScanner(this.metadata, this.contextUser);

        const databaseReferences = await scanner.scanForReferences(
            existingRecords,
            reverseFKMap,
            allRecords  // Pass all metadata records for correct exists-in-metadata check
        );

        // Step 6: Identify orphaned references (DB records not in metadata)
        const orphanedReferences = this.findOrphanedReferences(
            databaseReferences,
            allRecords
        );

        // Step 6.5: Create synthetic FlattenedRecords for database-only references
        // These represent records in the DB that reference records being deleted but are not in metadata
        const databaseOnlyDeletions = this.createSyntheticRecordsFromDatabaseReferences(
            databaseReferences,
            existingRecords
        );

        // Step 7: Calculate deletion order (reverse topological sort)
        // If deleteDbOnly is enabled, include synthetic records in the sort
        let recordsForSort = existingRecords;
        let reverseDepsForSort = reverseDependencies;

        if (deleteDbOnly && databaseOnlyDeletions.length > 0) {
            // Combine metadata records with synthetic DB-only records
            recordsForSort = [...existingRecords, ...databaseOnlyDeletions];

            // Build reverse dependencies for synthetic records
            reverseDepsForSort = new Map(reverseDependencies);
            for (const syntheticRecord of databaseOnlyDeletions) {
                // Each synthetic record depends on a metadata record being deleted
                // Add the synthetic record as a dependent of the referenced record
                for (const depId of syntheticRecord.dependencies) {
                    if (!reverseDepsForSort.has(depId)) {
                        reverseDepsForSort.set(depId, []);
                    }
                    reverseDepsForSort.get(depId)!.push({
                        recordId: depId,
                        dependentId: syntheticRecord.id,
                        entityName: syntheticRecord.entityName,
                        fieldName: null, // We don't track which field for synthetic records
                        filePath: syntheticRecord.path
                    });
                }
            }
        }

        const deletionLevels = analyzer.reverseTopologicalSort(recordsForSort);

        // Step 8: Check for circular dependencies among records to delete
        const circularDependencies = this.findCircularDependencies(recordsForSort);

        return {
            explicitDeletes,
            implicitDeletes,
            alreadyDeleted,
            databaseOnlyReferences: databaseReferences,
            databaseOnlyDeletions,
            reverseDependencies: reverseDepsForSort,
            deletionLevels,
            circularDependencies,
            orphanedReferences
        };
    }

    /** @deprecated Use {@link AuditDeletions}. */
    async auditDeletions(allRecords: FlattenedRecord[], deleteDbOnly: boolean = false): Promise<DeletionAudit> {
        return this.AuditDeletions(allRecords, deleteDbOnly);
    }

    /**
     * Find all records marked with delete: true
     */
    private findExplicitDeletes(records: FlattenedRecord[]): Map<string, FlattenedRecord> {
        const deletes = new Map<string, FlattenedRecord>();

        for (const record of records) {
            if (record.record.deleteRecord?.delete === true) {
                deletes.set(record.id, record);
            }
        }

        return deletes;
    }

    /**
     * Find all records that depend on records being deleted (implicit deletes)
     * Uses BFS to find transitive dependents
     */
    private findImplicitDeletes(
        explicitDeletes: Map<string, FlattenedRecord>,
        reverseDependencies: Map<string, ReverseDependency[]>,
        allRecords: FlattenedRecord[]
    ): Map<string, FlattenedRecord> {
        const implicitDeletes = new Map<string, FlattenedRecord>();
        const visited = new Set<string>();

        // BFS to find all transitive dependents
        const queue = Array.from(explicitDeletes.keys());

        while (queue.length > 0) {
            const recordId = queue.shift()!;
            if (visited.has(recordId)) continue;
            visited.add(recordId);

            const dependents = reverseDependencies.get(recordId) || [];

            for (const dep of dependents) {
                // Add dependent to implicit deletes if not already explicit
                if (!explicitDeletes.has(dep.dependentId) &&
                    !implicitDeletes.has(dep.dependentId)) {

                    const record = allRecords.find(r => r.id === dep.dependentId);
                    if (record) {
                        implicitDeletes.set(dep.dependentId, record);
                        queue.push(dep.dependentId);
                    }
                }
            }
        }

        return implicitDeletes;
    }

    /**
     * Check which records actually exist in the database
     * Returns records separated into existing (need deletion) and already deleted
     */
    private async checkRecordExistence(
        records: FlattenedRecord[]
    ): Promise<{ existingRecords: FlattenedRecord[]; alreadyDeleted: Map<string, FlattenedRecord> }> {
        const existingRecords: FlattenedRecord[] = [];
        const alreadyDeleted = new Map<string, FlattenedRecord>();

        if (records.length === 0) {
            return { existingRecords, alreadyDeleted };
        }

        // Group by entity so each entity's keys can be checked in batched IN(...) queries
        // instead of one database round-trip per record.
        const byEntity = new Map<string, FlattenedRecord[]>();
        for (const record of records) {
            const list = byEntity.get(record.entityName);
            if (list) {
                list.push(record);
            } else {
                byEntity.set(record.entityName, [record]);
            }
        }

        for (const [entityName, entityRecords] of byEntity) {
            const entityInfo = this.metadata.Entities.find(e => e.Name === entityName);
            const primaryKeys = entityInfo?.PrimaryKeys ?? [];

            if (entityInfo && primaryKeys.length === 1) {
                await this.checkSinglePkExistence(entityName, primaryKeys[0].Name, entityRecords, existingRecords, alreadyDeleted);
            } else {
                // Composite key or unknown entity: fall back to per-record existence checks.
                await this.checkExistencePerRecord(entityRecords, existingRecords, alreadyDeleted);
            }
        }

        return { existingRecords, alreadyDeleted };
    }

    /**
     * Batched existence check for single-primary-key entities. Resolves all keys with a small
     * number of `IN (...)` queries instead of one round-trip per record.
     */
    private async checkSinglePkExistence(
        entityName: string,
        pkField: string,
        records: FlattenedRecord[],
        existingRecords: FlattenedRecord[],
        alreadyDeleted: Map<string, FlattenedRecord>
    ): Promise<void> {
        const recordByKey = new Map<string, FlattenedRecord>();
        for (const record of records) {
            const value = auditKeyValue(record.record.primaryKey?.[pkField] ?? record.record.fields?.[pkField]);
            if (value == null) {
                // Cannot determine the key — assume it still exists (safe: avoids skipping a real delete).
                existingRecords.push(record);
                continue;
            }
            recordByKey.set(value.toString().trim().toUpperCase(), record);
        }

        const existing = new Set<string>();
        const rv = new RunView();
        const keys = Array.from(recordByKey.keys());

        for (let i = 0; i < keys.length; i += DeletionAuditor.MAX_IN_CLAUSE) {
            const chunk = keys.slice(i, i + DeletionAuditor.MAX_IN_CLAUSE);
            const inList = chunk.map(v => `'${v.replace(/'/g, "''")}'`).join(', ');
            try {
                const result = await rv.RunView({
                    EntityName: entityName,
                    ExtraFilter: `${pkField} IN (${inList})`,
                    Fields: [pkField],
                    IgnoreMaxRows: true, // a full IN-chunk can equal/exceed the entity's UserViewMaxRows cap
                    ResultType: 'simple'
                }, this.contextUser);

                if (result.Success && result.Results) {
                    for (const row of result.Results) {
                        const v = row[pkField];
                        if (v != null) {
                            existing.add(v.toString().trim().toUpperCase());
                        }
                    }
                } else {
                    // Query failed — assume this chunk's records exist (safe default).
                    chunk.forEach(v => existing.add(v));
                }
            } catch {
                chunk.forEach(v => existing.add(v));
            }
        }

        for (const [key, record] of recordByKey) {
            if (existing.has(key)) {
                existingRecords.push(record);
            } else {
                alreadyDeleted.set(record.id, record);
            }
        }
    }

    /** Per-record existence fallback for composite-key or unknown entities. */
    private async checkExistencePerRecord(
        records: FlattenedRecord[],
        existingRecords: FlattenedRecord[],
        alreadyDeleted: Map<string, FlattenedRecord>
    ): Promise<void> {
        const syncEngine = new SyncEngine(this.contextUser);
        for (const record of records) {
            const key = auditKey(record.record.primaryKey || {});
            if (!key) {
                // A key variable that cannot be resolved: assume the record exists, so push reports it
                existingRecords.push(record);
                continue;
            }
            try {
                const existingEntity = await syncEngine.loadEntity(record.entityName, key);
                if (existingEntity) {
                    existingRecords.push(record);
                } else {
                    alreadyDeleted.set(record.id, record);
                }
            } catch (error) {
                // If we can't check, assume it exists to be safe
                existingRecords.push(record);
            }
        }
    }

    /**
     * Find orphaned references (database records not in metadata files)
     * These will prevent deletion unless handled
     */
    private findOrphanedReferences(
        databaseReferences: DatabaseReference[],
        allRecords: FlattenedRecord[]
    ): ReverseDependency[] {
        const orphaned: ReverseDependency[] = [];

        for (const ref of databaseReferences) {
            if (!ref.existsInMetadata) {
                orphaned.push({
                    recordId: ref.referencedKey.ToConcatenatedString(),
                    dependentId: ref.primaryKey.ToConcatenatedString(),
                    entityName: ref.entityName,
                    fieldName: ref.referencingField,
                    filePath: '<DATABASE ONLY>'
                });
            }
        }

        return orphaned;
    }

    /**
     * Create synthetic FlattenedRecord objects from database-only references.
     * These records exist in the database but not in metadata files, and they
     * reference records that are being deleted. When deleteDbOnly is enabled,
     * these synthetic records are included in the deletion levels so they are
     * deleted before the records they reference.
     *
     * @param databaseReferences All database references found
     * @param existingMetadataRecords Metadata records that exist in the database
     * @returns Synthetic FlattenedRecord objects for database-only references
     */
    private createSyntheticRecordsFromDatabaseReferences(
        databaseReferences: DatabaseReference[],
        existingMetadataRecords: FlattenedRecord[]
    ): FlattenedRecord[] {
        const syntheticRecords: FlattenedRecord[] = [];
        const seenPrimaryKeys = new Set<string>();

        // Build a map of metadata record primary keys for quick lookup
        const metadataRecordIdMap = new Map<string, FlattenedRecord>();
        for (const record of existingMetadataRecords) {
            const pkValue = record.record.primaryKey?.ID || record.record.fields?.ID;
            if (pkValue) {
                metadataRecordIdMap.set(`${record.entityName}:${pkValue}`, record);
            }
        }

        for (const ref of databaseReferences) {
            // Only process database-only references (not in metadata)
            if (ref.existsInMetadata) {
                continue;
            }

            // Dedupe by primary key to avoid creating multiple synthetic records for same DB record
            const pkString = ref.primaryKey.ToConcatenatedString();
            const dedupeKey = `${ref.entityName}:${pkString}`;
            if (seenPrimaryKeys.has(dedupeKey)) {
                continue;
            }
            seenPrimaryKeys.add(dedupeKey);

            // Find the metadata record this reference points to
            const referencedPkValue = ref.referencedKey.KeyValuePairs[0]?.Value;
            const metadataRecordKey = `${ref.referencedEntity}:${referencedPkValue}`;
            const referencedMetadataRecord = metadataRecordIdMap.get(metadataRecordKey);

            // Create a synthetic FlattenedRecord for this database-only reference
            const syntheticId = `DB_ONLY_${ref.entityName}_${pkString}`;

            // Build the primary key object from CompositeKey
            const primaryKeyObj: Record<string, string> = {};
            for (const kvp of ref.primaryKey.KeyValuePairs) {
                primaryKeyObj[kvp.FieldName] = kvp.Value;
            }

            const syntheticRecord: FlattenedRecord = {
                record: {
                    primaryKey: primaryKeyObj,
                    fields: {}, // We don't have the full record data, just the primary key
                },
                entityName: ref.entityName,
                parentContext: undefined,
                depth: 0,
                path: '<DATABASE>', // Special marker indicating this is a DB-only record
                dependencies: new Set<string>(),
                graphId: syntheticId,
                id: syntheticId,
                originalIndex: -1, // Not from a file
            };

            // Add dependency on the referenced metadata record
            // This ensures the synthetic record is deleted BEFORE the metadata record
            if (referencedMetadataRecord) {
                syntheticRecord.dependencies.add(referencedMetadataRecord.id);
            }

            syntheticRecords.push(syntheticRecord);
        }

        return syntheticRecords;
    }

    /**
     * Check for circular dependencies among records to delete
     * This would prevent safe deletion order
     */
    private findCircularDependencies(records: FlattenedRecord[]): string[][] {
        const cycles: string[][] = [];
        const visited = new Set<string>();
        const recursionStack = new Set<string>();

        const detectCycle = (record: FlattenedRecord, path: string[]): boolean => {
            visited.add(record.id);
            recursionStack.add(record.id);
            path.push(`${record.entityName}:${this.getRecordDisplayName(record)}`);

            for (const depId of record.dependencies) {
                // Only check dependencies among records being deleted
                const depRecord = records.find(r => r.id === depId);
                if (!depRecord) continue;

                if (!visited.has(depId)) {
                    if (detectCycle(depRecord, [...path])) {
                        return true;
                    }
                } else if (recursionStack.has(depId)) {
                    // Found a cycle
                    const cycleStart = path.findIndex(p => p.startsWith(depRecord.entityName));
                    const cycle = path.slice(cycleStart);
                    cycle.push(`${depRecord.entityName}:${this.getRecordDisplayName(depRecord)}`);
                    cycles.push(cycle);
                    return true;
                }
            }

            recursionStack.delete(record.id);
            return false;
        };

        // Check all records for cycles
        for (const record of records) {
            if (!visited.has(record.id)) {
                detectCycle(record, []);
            }
        }

        return cycles;
    }

    /**
     * Get a display name for a record (for error messages)
     */
    private getRecordDisplayName(record: FlattenedRecord): string {
        return record.record.fields?.Name ||
               record.record.primaryKey?.ID ||
               record.record.fields?.ID ||
               record.id;
    }

    /**
     * Check if deletion audit has blocking issues
     */
    IsValid(audit: DeletionAudit): boolean {
        return audit.orphanedReferences.length === 0 &&
               audit.circularDependencies.length === 0;
    }

    /** @deprecated Use {@link IsValid}. */
    isValid(audit: DeletionAudit): boolean {
        return this.IsValid(audit);
    }

    /**
     * Check if deletion audit requires user confirmation
     * (due to implicit deletes)
     */
    RequiresConfirmation(audit: DeletionAudit): boolean {
        return audit.implicitDeletes.size > 0;
    }

    /** @deprecated Use {@link RequiresConfirmation}. */
    requiresConfirmation(audit: DeletionAudit): boolean {
        return this.RequiresConfirmation(audit);
    }
}

/**
 * A key value as the database holds it: an `@env:` reference is replaced by its variable's value.
 * Undefined when the reference is malformed or its variable is not set.
 */
function auditKeyValue(value: unknown): unknown {
    if (typeof value !== 'string' || !value.startsWith(METADATA_KEYWORDS.ENV)) {
        return value;
    }
    const reference = ParseEnvReference(value);
    return reference ? process.env[reference.VariableName] : undefined;
}

/** The key with each `@env:` value resolved; null when one cannot be resolved. */
function auditKey(primaryKey: Record<string, unknown>): Record<string, unknown> | null {
    const key: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(primaryKey)) {
        const resolved = auditKeyValue(value);
        if (resolved === undefined) {
            return null;
        }
        key[field] = resolved;
    }
    return key;
}
