/**
 * @fileoverview Action for enabling encryption on an existing entity field.
 *
 * When encryption is enabled on a field that already has data, this action:
 * 1. Verifies the encryption key is valid and accessible
 * 2. Loads existing records in batches
 * 3. Encrypts all non-null values
 * 4. Saves the encrypted values back to the database
 *
 * ## Usage
 *
 * This action is typically invoked after updating the EntityField metadata
 * to enable encryption:
 *
 * ```typescript
 * // First, update the EntityField to enable encryption
 * entityField.Encrypt = true;
 * entityField.EncryptionKeyID = 'key-uuid';
 * await entityField.Save();
 *
 * // Then, encrypt existing data
 * const result = await actionEngine.RunAction({
 *   ActionName: 'Enable Field Encryption',
 *   Params: [
 *     { Name: 'EntityFieldID', Value: entityField.ID },
 *     { Name: 'BatchSize', Value: 100 }
 *   ],
 *   ContextUser: currentUser
 * });
 * ```
 *
 * ## Security Considerations
 *
 * - This is a one-way operation - plaintext is replaced with ciphertext
 * - Ensure backups exist before running
 * - Values that are already encrypted are skipped
 * - Empty/null values are not encrypted
 *
 * @module @memberjunction/encryption
 */

import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER, EscapeSQLString, IsValidUUID, RegisterClass } from '@memberjunction/global';
import { IMetadataProvider, LogError, LogStatus, Metadata, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type { MJRecordChangeEntity } from '@memberjunction/core-entities';
import { ActionResultSimple, RunActionParams, ActionParam } from '@memberjunction/actions-base';
import { EncryptionEngine } from '../EncryptionEngine';
import { RecordChangeEncryptionScrubber } from '../RecordChangeEncryptionScrubber';
import { EnableFieldEncryptionParams, EnableFieldEncryptionResult } from '../interfaces';

/** Default batch size for field encryption when BatchSize parameter is omitted. */
const DEFAULT_BATCH_SIZE = 100;
/** Upper ceiling on BatchSize to bound per-batch memory and transaction lock footprint. */
const MAX_BATCH_SIZE = 10_000;
const SAFE_SQL_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Action for encrypting existing data when encryption is enabled on a field.
 *
 * This action handles the initial encryption of existing plaintext data
 * after the Encrypt flag is set on an EntityField.
 *
 * ## Process
 *
 * 1. Loads the EntityField metadata to get encryption settings
 * 2. Validates the encryption key is accessible
 * 3. Queries for all records where the field is not null
 * 4. For each record:
 *    - Skip if already encrypted
 *    - Encrypt the plaintext value
 *    - Save the encrypted value
 * 5. Returns statistics on encrypted/skipped records
 *
 * ## Batch Processing
 *
 * Records are processed in configurable batches to manage memory
 * and allow for progress tracking.
 *
 * @security This is a privileged operation that modifies data.
 *           Should be restricted to administrators.
 */
@RegisterClass(Object, 'Enable Field Encryption')
export class EnableFieldEncryptionAction {
    /**
     * Executes the field encryption operation.
     *
     * @param params - Action parameters including EntityFieldID and optional BatchSize
     * @returns Result with counts of encrypted and skipped records
     */
    public async Run(params: RunActionParams): Promise<ActionResultSimple> {
        const { Params, ContextUser } = params;

        // Extract parameters
        const entityFieldIdParam = this.getParamValue(Params, 'EntityFieldID');
        const entityFieldId = entityFieldIdParam != null ? String(entityFieldIdParam).trim() : '';
        const batchSize = this.parseBatchSize(this.getParamValue(Params, 'BatchSize'));

        // Validate required parameters
        if (!entityFieldId) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'EntityFieldID is required',
                Params
            };
        }

        if (!IsValidUUID(entityFieldId)) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'EntityFieldID must be a valid UUID',
                Params
            };
        }

        if (batchSize === null) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: `BatchSize must be an integer between 1 and ${MAX_BATCH_SIZE}`,
                Params
            };
        }

        try {
            const result = await this.enableFieldEncryption({
                entityFieldId,
                batchSize
            }, ContextUser, params.Provider);

            // Update output parameters
            const outputParams = [...Params];
            const encryptedParam = outputParams.find(p => p.Name === 'RecordsEncrypted');
            if (encryptedParam) encryptedParam.Value = result.recordsEncrypted;
            const skippedParam = outputParams.find(p => p.Name === 'RecordsSkipped');
            if (skippedParam) skippedParam.Value = result.recordsSkipped;

            if (result.success) {
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Field encryption completed. Encrypted ${result.recordsEncrypted} records, skipped ${result.recordsSkipped} already encrypted.`,
                    Params: outputParams
                };
            } else {
                return {
                    Success: false,
                    ResultCode: 'ENCRYPTION_FAILED',
                    Message: result.error || 'Field encryption failed',
                    Params: outputParams
                };
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Enable field encryption failed: ${message}`);

            return {
                Success: false,
                ResultCode: 'ERROR',
                Message: `Enable field encryption failed: ${message}`,
                Params
            };
        }
    }

    /**
     * Performs the actual field encryption operation.
     *
     * @private
     */
    private async enableFieldEncryption(
        params: EnableFieldEncryptionParams,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<EnableFieldEncryptionResult> {
        const { entityFieldId, batchSize = DEFAULT_BATCH_SIZE } = params;
        const engine = EncryptionEngine.Instance;
        await engine.Config(false, contextUser);
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const rv = provider ? RunView.FromMetadataProvider(provider as unknown as IMetadataProvider) : new RunView();

        let recordsEncrypted = 0;
        let recordsSkipped = 0;

        try {
            // Step 1: Load the EntityField metadata
            const fieldResult = await rv.RunView({
                EntityName: 'MJ: Entity Fields',
                ExtraFilter: `ID = '${EscapeSQLString(entityFieldId)}'`,
                ResultType: 'simple'
            }, contextUser);

            if (!fieldResult.Success || fieldResult.Results.length === 0) {
                return {
                    success: false,
                    recordsEncrypted: 0,
                    recordsSkipped: 0,
                    error: `EntityField not found: ${entityFieldId}`
                };
            }

            const fieldInfo = fieldResult.Results[0];
            const entityName = fieldInfo.Entity;
            const fieldName = fieldInfo.Name;
            const encryptionKeyId = fieldInfo.EncryptionKeyID;
            const keyMarker = engine.GetKeyMarker(encryptionKeyId) || ENCRYPTION_MARKER;
            const escapedMarker = EscapeSQLString(keyMarker);

            // Validate that encryption is enabled
            if (!fieldInfo.Encrypt) {
                return {
                    success: false,
                    recordsEncrypted: 0,
                    recordsSkipped: 0,
                    error: `Field ${entityName}.${fieldName} does not have encryption enabled. Set Encrypt=true first.`
                };
            }

            if (!encryptionKeyId) {
                return {
                    success: false,
                    recordsEncrypted: 0,
                    recordsSkipped: 0,
                    error: `Field ${entityName}.${fieldName} does not have an EncryptionKeyID set.`
                };
            }

            LogStatus(`Enabling encryption for field: ${entityName}.${fieldName}`);

            // Step 2: Validate the encryption key is accessible
            // This will throw if the key is not valid
            await engine.ValidateKeyMaterial(
                fieldInfo.KeyLookupValue || fieldInfo.EncryptionKeyID, // fallback to key ID if no lookup value in field
                encryptionKeyId,
                contextUser
            );
            LogStatus('Encryption key validated successfully');

            // Step 3: Get entity info for proper querying
            const entityInfo = md.Entities.find(e => e.Name === entityName);
            if (!entityInfo) {
                return {
                    success: false,
                    recordsEncrypted: 0,
                    recordsSkipped: 0,
                    error: `Entity not found: ${entityName}`
                };
            }

            if (
                !SAFE_SQL_IDENTIFIER_RE.test(fieldName) ||
                (Array.isArray(entityInfo.Fields) && entityInfo.Fields.length > 0 &&
                    !entityInfo.Fields.some(f => f.Name === fieldName))
            ) {
                return {
                    success: false,
                    recordsEncrypted: 0,
                    recordsSkipped: 0,
                    error: `Invalid field name: ${fieldName}`
                };
            }

            // Step 4: Process records in batches
            let hasMore = true;
            let offset = 0;

            while (hasMore) {
                // Query for records where field is not null and not already encrypted
                // We check for NOT LIKE '$ENC$%' to find unencrypted values
                const batchResult = await rv.RunView({
                    EntityName: entityName,
                    ExtraFilter: `${fieldName} IS NOT NULL AND ${fieldName} NOT LIKE '${escapedMarker}%'`,
                    OrderBy: entityInfo.PrimaryKeys.map(pk => pk.Name).join(', '),
                    MaxRows: batchSize,
                    ResultType: 'entity_object'
                }, contextUser);

                if (!batchResult.Success) {
                    LogError(`Failed to query records for ${entityName}.${fieldName}`);
                    hasMore = false;
                    continue;
                }

                const records = batchResult.Results;
                hasMore = records.length === batchSize;

                if (records.length === 0) {
                    break;
                }

                LogStatus(`Processing batch of ${records.length} records (offset: ${offset})`);

                // Encrypt each record
                for (const record of records) {
                    const plainValue = record.Get(fieldName);

                    // Double-check: skip null/empty values
                    if (plainValue === null || plainValue === undefined || plainValue === '') {
                        continue;
                    }

                    // Double-check: skip if somehow already encrypted
                    if (typeof plainValue === 'string' && engine.IsEncrypted(plainValue, keyMarker)) {
                        recordsSkipped++;
                        continue;
                    }

                    try {
                        // Convert to string if needed
                        const stringValue = typeof plainValue === 'string'
                            ? plainValue
                            : JSON.stringify(plainValue);

                        // Encrypt the value
                        const encryptedValue = await engine.Encrypt(
                            stringValue,
                            encryptionKeyId,
                            contextUser
                        );

                        // Update and save the record
                        record.Set(fieldName, encryptedValue);
                        const saveResult = await record.Save();

                        if (saveResult) {
                            recordsEncrypted++;
                        } else {
                            LogError(`Failed to save encrypted record in ${entityName}.${fieldName}`);
                        }
                    } catch (recordError) {
                        const msg = recordError instanceof Error ? recordError.message : String(recordError);
                        LogError(`Failed to encrypt record in ${entityName}.${fieldName}: ${msg}`);
                    }
                }

                offset += batchSize;
            }

            // Step 5: Scrub pre-existing plaintext values for this field from MJ: Record Changes
            const scrubUser = await this.resolveRecordChangesScrubUser(provider);
            if (!scrubUser) {
                const error = `Cannot scrub MJ: Record Changes for ${entityName}.${fieldName}: no system user is available.`;
                LogError(error);
                return {
                    success: false,
                    recordsEncrypted,
                    recordsSkipped,
                    error
                };
            }
            const scrubber = new RecordChangeEncryptionScrubber();
            const scrubSummary = await scrubber.Scrub(md, {
                DryRun: false,
                BatchSize: batchSize,
                EntityID: entityInfo.ID,
                FieldName: fieldName,
                KeyMarker: keyMarker,
            });
            const scrubResult = {
                queryFailed: !scrubSummary.Success && scrubSummary.RowsScanned === 0,
                scrubbedCount: scrubSummary.RowsScrubbed,
                failedCount: scrubSummary.RowsFailed,
            };

            if (scrubResult.queryFailed || scrubResult.failedCount > 0) {
                const error = scrubResult.queryFailed
                    ? `Failed to query MJ: Record Changes while scrubbing ${entityName}.${fieldName} (scrubbed ${scrubResult.scrubbedCount}, failed ${scrubResult.failedCount}).`
                    : `Failed to scrub ${scrubResult.failedCount} MJ: Record Changes row(s) for ${entityName}.${fieldName} (scrubbed ${scrubResult.scrubbedCount}).`;
                LogError(error);
                return {
                    success: false,
                    recordsEncrypted,
                    recordsSkipped,
                    error
                };
            }

            // Also count records that were already encrypted (query separately)
            const alreadyEncryptedResult = await rv.RunView({
                EntityName: entityName,
                ExtraFilter: `${fieldName} LIKE '${escapedMarker}%'`,
                MaxRows: 1, // Just checking count
                SkipTotalRowCount: true,
                ResultType: 'simple'
            }, contextUser);

            if (alreadyEncryptedResult.Success) {
                // The query itself would return count, but for simplicity we note there are some
                LogStatus(`Some records in ${entityName}.${fieldName} were already encrypted`);
            }

            LogStatus(
                `Field encryption completed for ${entityName}.${fieldName}. ` +
                `Encrypted: ${recordsEncrypted}, Skipped: ${recordsSkipped}`
            );

            return {
                success: true,
                recordsEncrypted,
                recordsSkipped
            };

        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Enable field encryption error: ${message}`);

            return {
                success: false,
                recordsEncrypted,
                recordsSkipped,
                error: message
            };
        }
    }

    /**
     * Resolves the system user required for privileged Record Changes scrubbing.
     */
    private async resolveRecordChangesScrubUser(
        provider: IMetadataProvider | undefined
    ): Promise<UserInfo | null> {
        const lookupProvider = provider ?? Metadata.Provider;
        if (!lookupProvider) {
            return null;
        }
        return (await WellKnownUserSource.Instance.GetSystemUser(lookupProvider)) ?? null;
    }

    /**
     * Scans existing MJ: Record Changes rows for `entityId` in batches and replaces non-sentinel
     * plaintext values of the newly encrypted field with {@link ENCRYPTED_SENTINEL}.
     */
    private async scrubRecordChangesForField(
        rv: RunView,
        entityId: string,
        fieldName: string,
        codeName: string | undefined,
        batchSize: number,
        contextUser?: UserInfo,
        keyMarker: string = ENCRYPTION_MARKER
    ): Promise<{ scrubbedCount: number; failedCount: number; queryFailed: boolean }> {
        const fieldNamesLower = new Set<string>([fieldName.trim().toLowerCase()]);
        if (codeName && codeName.trim().length > 0) {
            fieldNamesLower.add(codeName.trim().toLowerCase());
        }

        const escapedEntityId = EscapeSQLString(entityId);
        let startRow = 0;
        let hasMore = true;
        let scrubbedCount = 0;
        let failedCount = 0;
        let queryFailed = false;

        while (hasMore) {
            const rcResult = await rv.RunView<MJRecordChangeEntity>({
                EntityName: 'MJ: Record Changes',
                ExtraFilter: `EntityID = '${escapedEntityId}'`,
                OrderBy: 'ID',
                StartRow: startRow,
                MaxRows: batchSize,
                SkipTotalRowCount: true,
                ResultType: 'entity_object'
            }, contextUser);

            if (!rcResult.Success) {
                queryFailed = true;
                LogError(`Failed to query MJ: Record Changes for EntityID ${entityId} while scrubbing ${fieldName}`);
                break;
            }

            const rows = rcResult.Results ?? [];
            hasMore = rows.length === batchSize;
            if (rows.length === 0) {
                break;
            }

            for (const rc of rows) {
                const { changesModified, scrubbedChanges } = this.scrubChangesJSON(rc.ChangesJSON, fieldNamesLower, keyMarker);
                const { fullRecordModified, scrubbedFullRecord } = this.scrubFullRecordJSON(rc.FullRecordJSON, fieldNamesLower, keyMarker);

                if (!changesModified && !fullRecordModified) {
                    continue;
                }

                if (changesModified && scrubbedChanges !== undefined) {
                    rc.ChangesJSON = JSON.stringify(scrubbedChanges);
                    const rebuiltDescription = this.buildChangesDescription(scrubbedChanges);
                    rc.ChangesDescription = rebuiltDescription || ENCRYPTED_SENTINEL;
                }

                if (fullRecordModified && scrubbedFullRecord !== undefined) {
                    rc.FullRecordJSON = JSON.stringify(scrubbedFullRecord);
                }

                try {
                    const saved = await rc.Save();
                    if (saved) {
                        scrubbedCount++;
                    } else {
                        failedCount++;
                        LogError(`Failed to save scrubbed Record Change row for EntityID ${entityId} (${fieldName})`);
                    }
                } catch (rcError) {
                    failedCount++;
                    const msg = rcError instanceof Error ? rcError.message : String(rcError);
                    LogError(`Error saving scrubbed Record Change row for EntityID ${entityId} (${fieldName}): ${msg}`);
                }
            }

            startRow += batchSize;
        }

        if (scrubbedCount > 0) {
            LogStatus(`Scrubbed ${scrubbedCount} MJ: Record Changes row(s) for ${fieldName}`);
        }
        return { scrubbedCount, failedCount, queryFailed };
    }

    private scrubChangesJSON(
        raw: unknown,
        fieldNamesLower: ReadonlySet<string>,
        keyMarker: string = ENCRYPTION_MARKER
    ): { changesModified: boolean; scrubbedChanges?: Record<string, unknown> } {
        const parsed = this.parsePlainObject(raw);
        if (!parsed) {
            return { changesModified: false };
        }

        let changesModified = false;
        for (const key of Object.keys(parsed)) {
            const val = parsed[key];
            const matchesKey = fieldNamesLower.has(key.trim().toLowerCase());
            const matchesInnerField = typeof val === 'object'
                && val !== null
                && !Array.isArray(val)
                && typeof (val as Record<string, unknown>)['field'] === 'string'
                && fieldNamesLower.has(String((val as Record<string, unknown>)['field']).trim().toLowerCase());

            if (!matchesKey && !matchesInnerField) {
                continue;
            }

            if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
                const entry = val as Record<string, unknown>;
                if ('oldValue' in entry && this.needsScrubbing(entry['oldValue'], false, keyMarker)) {
                    entry['oldValue'] = ENCRYPTED_SENTINEL;
                    changesModified = true;
                }
                if ('newValue' in entry && this.needsScrubbing(entry['newValue'], false, keyMarker)) {
                    entry['newValue'] = ENCRYPTED_SENTINEL;
                    changesModified = true;
                }
            } else if (this.needsScrubbing(val, false, keyMarker)) {
                parsed[key] = ENCRYPTED_SENTINEL;
                changesModified = true;
            }
        }

        return changesModified ? { changesModified: true, scrubbedChanges: parsed } : { changesModified: false };
    }

    private scrubFullRecordJSON(
        raw: unknown,
        fieldNamesLower: ReadonlySet<string>,
        keyMarker: string = ENCRYPTION_MARKER
    ): { fullRecordModified: boolean; scrubbedFullRecord?: Record<string, unknown> } {
        const parsed = this.parsePlainObject(raw);
        if (!parsed) {
            return { fullRecordModified: false };
        }

        let fullRecordModified = false;
        for (const key of Object.keys(parsed)) {
            if (!fieldNamesLower.has(key.trim().toLowerCase())) {
                continue;
            }
            if (this.needsScrubbing(parsed[key], true, keyMarker)) {
                parsed[key] = ENCRYPTED_SENTINEL;
                fullRecordModified = true;
            }
        }

        return fullRecordModified ? { fullRecordModified: true, scrubbedFullRecord: parsed } : { fullRecordModified: false };
    }

    private parsePlainObject(raw: unknown): Record<string, unknown> | null {
        if (typeof raw !== 'string' || raw.trim().length === 0) {
            return null;
        }
        try {
            const parsed: unknown = JSON.parse(raw);
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch {
            return null;
        }
        return null;
    }

    private needsScrubbing(
        value: unknown,
        preserveCiphertext: boolean,
        keyMarker: string = ENCRYPTION_MARKER
    ): boolean {
        if (value === null || value === undefined || value === '' || value === ENCRYPTED_SENTINEL) {
            return false;
        }
        if (preserveCiphertext && typeof value === 'string' && value.startsWith(keyMarker)) {
            return false;
        }
        return true;
    }

    private buildChangesDescription(changes: Record<string, unknown>): string {
        const lines: string[] = [];
        for (const key of Object.keys(changes)) {
            const entry = changes[key];
            if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
                continue;
            }
            const change = entry as { field?: unknown; oldValue?: unknown; newValue?: unknown };
            const label = typeof change.field === 'string' ? change.field : key;
            const oldVal = change.oldValue;
            const newVal = change.newValue;
            if (oldVal && newVal) {
                lines.push(`${label} changed from ${this.trimDescriptionValue(oldVal)} to ${this.trimDescriptionValue(newVal)}`);
            } else if (newVal) {
                lines.push(`${label} set to ${this.trimDescriptionValue(newVal)}`);
            } else if (oldVal) {
                lines.push(`${label} cleared from ${this.trimDescriptionValue(oldVal)}`);
            }
        }
        return lines.join('\n');
    }

    private trimDescriptionValue(value: unknown, maxLength: number = 200): string {
        const str = String(value);
        return str.length > maxLength ? `${str.substring(0, maxLength)}...` : str;
    }

    /**
     * Parses and bounds the optional batch size parameter.
     * @private
     */
    private parseBatchSize(raw: string | number | boolean | null): number | null {
        if (raw === null || raw === undefined || raw === '') {
            return DEFAULT_BATCH_SIZE;
        }
        if (typeof raw === 'boolean') {
            return null;
        }
        const parsed = Number(raw);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_BATCH_SIZE) {
            return null;
        }
        return parsed;
    }

    /**
     * Helper to extract parameter value by name.
     * @private
     */
    private getParamValue(params: ActionParam[], name: string): string | number | boolean | null {
        const param = params.find(p => p.Name === name);
        return param?.Value ?? null;
    }
}
