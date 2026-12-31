import { BaseEntity, EncryptedFieldsIncludingInherited, EntityFieldInfo, IMetadataProvider, Metadata } from '@memberjunction/core';
import { IsEncryptedSentinel } from '@memberjunction/global';
import { EncryptionEngine } from '@memberjunction/encryption';
import {
    ArchiveRecordContext,
    ArchiveRecordResult,
    RestoreRecordContext,
    RestoreRecordResult,
    ArchiveDocument,
    ArchivePrimaryKeyField,
    EligibilityFilterContext,
} from './types';

/**
 * Abstract base class for archive drivers. Concrete implementations handle
 * the specifics of how records are archived and restored.
 *
 * Use `@RegisterClass(BaseArchiveDriver, 'YourDriverName')` on concrete subclasses
 * to make them discoverable via the MJ ClassFactory.
 */
export abstract class BaseArchiveDriver {
    /** Optional metadata provider; falls back to Metadata.Provider when not set. */
    private _provider: IMetadataProvider | undefined;

    public set Provider(value: IMetadataProvider | undefined) {
        this._provider = value;
    }

    public get Provider(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }

    /**
     * Whether this driver can run when StorageMode is 'Purge', where the context has no
     * storage driver and no copy is kept. False by default. `DefaultArchiveDriver` returns
     * true, and its subclasses inherit that unless they override it.
     */
    public get SupportsPurge(): boolean {
        return false;
    }

    /**
     * Determines whether a given record should be archived based on its current field values.
     * @param context - The archive context including record, field config, etc.
     * @returns True if the record should be archived, false to skip it
     */
    public abstract ShouldArchiveRecord(context: ArchiveRecordContext): boolean;

    /**
     * Returns a SQL WHERE fragment that matches only the records {@link ShouldArchiveRecord}
     * would accept, so the engine never loads records the driver would skip (for example,
     * records a previous StripFields run already cleared). The engine ANDs it with the
     * retention cutoff and the configured FilterExpression. Column names must be written in
     * square brackets, which every provider accepts in a view filter. Returns null when the
     * driver cannot express its rule in SQL; every record in the cutoff is then loaded and
     * {@link ShouldArchiveRecord} decides. A subclass that overrides
     * {@link ShouldArchiveRecord} should override this to match, or return null.
     * @param _context - The field configuration, entity metadata and configuration records
     */
    public BuildEligibilityFilter(_context: EligibilityFilterContext): string | null {
        return null;
    }

    /**
     * Archives a single record and applies the configured mode to the source record.
     * On a Store run `context.StorageDriver` is set, and the driver writes the archive
     * document before it applies the mode. On a Purge run `context.StorageDriver` is null,
     * and the driver must write nothing and only apply the mode.
     * @param context - The archive context including record, storage driver, etc.
     * @returns Result indicating success/failure and storage details
     */
    public abstract ArchiveRecord(context: ArchiveRecordContext): Promise<ArchiveRecordResult>;

    /**
     * Restores a previously archived record by reading the archive document
     * from storage and setting the field values back on the source record.
     * @param context - The restore context including the ArchiveRunDetail record
     * @returns Result indicating success/failure and which fields were restored
     */
    public abstract RestoreRecord(context: RestoreRecordContext): Promise<RestoreRecordResult>;

    // ========================================
    // Protected Helpers
    // ========================================

    /**
     * Builds a storage path for an archive document.
     * Format: `{basePath}/{SanitizedEntityName}/{RecordID}/{VersionStamp}.json`
     * @param basePath - The configured base path prefix
     * @param entityName - The entity name (will be sanitized)
     * @param recordId - The primary key value of the record
     * @param versionStamp - The timestamp for this archive version
     * @returns The full storage path string
     */
    protected BuildStoragePath(basePath: string, entityName: string, recordId: string, versionStamp: Date): string {
        const sanitizedEntity = this.SanitizePathSegment(entityName);
        const sanitizedRecordId = this.SanitizePathSegment(recordId);
        const formattedStamp = this.FormatVersionStamp(versionStamp);
        const prefix = basePath ? `${basePath}/` : '';
        return `${prefix}${sanitizedEntity}/${sanitizedRecordId}/${formattedStamp}.json`;
    }

    /**
     * Builds the ArchiveDocument JSON structure from a record context, encrypting
     * any own or IS-A inherited encrypted fields so clear-text secrets never land
     * in external object storage, and recording their names in `encryptedFields`
     * so a restore decrypts exactly those fields. Fails closed (throws) if encryption fails.
     */
    protected async BuildArchiveDocument(context: ArchiveRecordContext, versionStamp: Date): Promise<ArchiveDocument> {
        const record = context.Record;
        const archivedFields = this.ExtractArchivedFields(context);
        const fullRecord = this.ExtractFullRecord(context);
        const encryptedFields = EncryptedFieldsIncludingInherited(record.EntityInfo);
        if (encryptedFields.length > 0) {
            await this.EncryptArchiveFieldMap(archivedFields, encryptedFields, context);
            if (fullRecord) {
                await this.EncryptArchiveFieldMap(fullRecord, encryptedFields, context);
            }
        }
        const primaryKey = this.ExtractPrimaryKey(record);

        return {
            archiveVersion: 1,
            entityName: record.EntityInfo.Name,
            entityId: record.EntityInfo.ID,
            recordId: primaryKey.length > 0 ? primaryKey[0].Value : '',
            primaryKey,
            versionStamp: versionStamp.toISOString(),
            archivedAt: new Date().toISOString(),
            archiveConfigurationEntityId: context.ConfigEntity.Get('ID') as string,
            archiveConfigurationId: context.Config.Get('ID') as string,
            mode: (context.ConfigEntity.Get('Mode') as string) ?? (context.Config.Get('DefaultMode') as string) ?? 'StripFields',
            archivedFields,
            fullRecord,
            encryptedFields: encryptedFields.map(f => f.Name),
        };
    }

    /**
     * Replaces, in place, each encrypted field's value in `map` with its stored encrypted form.
     * Empty values and values already in their stored encrypted form are kept as they are.
     *
     * Fails closed: throws when a field has no encryption key, when encryption fails, or when the
     * value is the encrypted-field placeholder. The placeholder means the record was loaded without
     * its stored value; archiving it would replace the value with the placeholder in storage while
     * the source field is then cleared or the record deleted, so the archive is refused instead.
     *
     * @param map - Field name to value map to rewrite (keys matched case-insensitively to Name or CodeName)
     * @param encryptedFields - The entity's own and IS-A inherited encrypted fields
     * @param context - The archive context; its ContextUser is used for encryption
     */
    protected async EncryptArchiveFieldMap(
        map: Record<string, unknown>,
        encryptedFields: ReadonlyArray<EntityFieldInfo>,
        context: ArchiveRecordContext,
    ): Promise<void> {
        const byLower = encryptedFieldLookup(encryptedFields);
        if (byLower.size === 0) return;
        const engine = EncryptionEngine.Instance;
        await engine.Config(false, context.ContextUser);
        for (const key of Object.keys(map)) {
            const field = byLower.get(key.trim().toLowerCase());
            if (field) {
                map[key] = await this.encryptArchiveValue(map[key], field, engine, context);
            }
        }
    }

    /** One encrypted field's value in its stored encrypted form; throws when that cannot be produced. */
    private async encryptArchiveValue(
        val: unknown,
        field: EntityFieldInfo,
        engine: EncryptionEngine,
        context: ArchiveRecordContext,
    ): Promise<unknown> {
        if (val === null || val === undefined || val === '') return val;
        if (typeof val === 'string' && IsEncryptedSentinel(val)) {
            throw new Error(
                `Cannot archive encrypted field '${field.Name}': the record holds the placeholder instead of the field's value. ` +
                `Load the record with its stored values before archiving.`
            );
        }
        const keyMarker = field.EncryptionKeyID ? engine.GetKeyMarker(field.EncryptionKeyID) : undefined;
        if (typeof val === 'string' && engine.IsEncrypted(val, keyMarker)) return val;
        if (!field.EncryptionKeyID) {
            throw new Error(`Cannot archive encrypted field '${field.Name}' without an EncryptionKeyID.`);
        }
        const plain = typeof val === 'string' ? val : JSON.stringify(val);
        return engine.Encrypt(plain, field.EncryptionKeyID, context.ContextUser);
    }

    /**
     * Extracts the values of fields configured for archiving from the record.
     */
    protected ExtractArchivedFields(context: ArchiveRecordContext): Record<string, unknown> {
        const fields: Record<string, unknown> = {};
        for (const fieldConfig of context.FieldConfig.Fields) {
            if (fieldConfig.IsActive !== false) {
                fields[fieldConfig.FieldName] = context.Record.Get(fieldConfig.FieldName);
            }
        }
        return fields;
    }

    /**
     * Extracts a full record snapshot if configured, otherwise returns null.
     */
    protected ExtractFullRecord(context: ArchiveRecordContext): Record<string, unknown> | null {
        if (!context.FieldConfig.ArchiveFullRecord) {
            return null;
        }
        return context.Record.GetAll();
    }

    /**
     * Extracts the primary key fields and values from a BaseEntity record.
     */
    protected ExtractPrimaryKey(record: BaseEntity): ArchivePrimaryKeyField[] {
        return record.PrimaryKey.KeyValuePairs.map(kvp => ({
            FieldName: kvp.FieldName,
            Value: String(kvp.Value),
        }));
    }

    /**
     * Sanitizes a string for use as a storage path segment by replacing
     * spaces, colons, and other problematic characters with underscores.
     */
    protected SanitizePathSegment(value: string): string {
        return value.replace(/[\s:\/\\]/g, '_');
    }

    /**
     * Formats a Date as an ISO 8601 string safe for use in file paths.
     * Colons are replaced with underscores.
     */
    protected FormatVersionStamp(date: Date): string {
        return date.toISOString().replace(/:/g, '_');
    }
}

/** Encrypted fields keyed by lower-cased Name and CodeName, for case-insensitive lookup by record key. */
function encryptedFieldLookup(fields: ReadonlyArray<EntityFieldInfo>): Map<string, EntityFieldInfo> {
    const byLower = new Map<string, EntityFieldInfo>();
    for (const f of fields) {
        byLower.set(f.Name.trim().toLowerCase(), f);
        if (f.CodeName) {
            byLower.set(f.CodeName.trim().toLowerCase(), f);
        }
    }
    return byLower;
}
