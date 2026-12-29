/**
 * @fileoverview Action for rotating encryption keys with atomic data re-encryption.
 *
 * Key rotation is a critical security operation that:
 * 1. Validates the key, target version, new key material, and historical access (preflight)
 * 2. Begins a single outer database transaction covering status update, all encrypted entity
 *    fields, participating registered stores, and final key metadata update
 * 3. Reads raw stored ciphertext (`PreserveAllCiphertext: true`, `CacheLocal: false`),
 *    verifies marker and key ownership, decrypts with the old key, and re-encrypts with
 *    the new key lookup value and incremented version
 * 4. Commits atomically (or rolls back all changes on any error) and refreshes engine caches
 *
 * @module @memberjunction/encryption
 */

import {
    ENCRYPTED_SENTINEL,
    ENCRYPTION_MARKER,
    EscapeSQLString,
    IsValidUUID,
    RegisterClass,
    UUIDsEqual
} from '@memberjunction/global';
import {
    DatabaseProviderBase,
    IMetadataProvider,
    LogError,
    LogStatus,
    Metadata,
    RunView,
    UserInfo
} from '@memberjunction/core';
import { ActionResultSimple, RunActionParams, ActionParam } from '@memberjunction/actions-base';
import { EncryptionEngine } from '../EncryptionEngine';
import { RotateKeyParams, RotateKeyResult } from '../interfaces';

/** Default batch size for key rotation pagination when BatchSize parameter is omitted. */
const DEFAULT_BATCH_SIZE = 100;
/** Upper ceiling on BatchSize to bound per-page memory footprint. */
const MAX_BATCH_SIZE = 10_000;
const SAFE_SQL_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const POSITIVE_INTEGER_VERSION_RE = /^[1-9]\d*$/;

/**
 * Action for rotating encryption keys with full re-encryption of affected data.
 *
 * ## Transaction Safety
 *
 * - Preflight validation runs before any mutation or transaction begins
 * - All entity-field batches, participating transactional stores, and key metadata updates
 *   execute inside a single outer database transaction
 * - Any error in any batch, field, store, or metadata save rolls back the entire rotation
 *
 * @security This is a privileged operation that should be restricted to administrators.
 */
@RegisterClass(Object, 'Rotate Encryption Key')
export class RotateEncryptionKeyAction {
    /**
     * Executes the key rotation operation.
     *
     * @param params - Action parameters including EncryptionKeyID and NewKeyLookupValue
     * @returns Result with success status and details about rotated fields/records
     */
    public async Run(params: RunActionParams): Promise<ActionResultSimple> {
        const { Params, ContextUser } = params;

        // Extract parameters
        const encryptionKeyIdParam = this.getParamValue(Params, 'EncryptionKeyID');
        const newKeyLookupValueParam = this.getParamValue(Params, 'NewKeyLookupValue');
        const batchSizeParam = this.getParamValue(Params, 'BatchSize');

        const encryptionKeyId = encryptionKeyIdParam != null ? String(encryptionKeyIdParam).trim() : '';
        const newKeyLookupValue = newKeyLookupValueParam != null ? String(newKeyLookupValueParam) : null;
        const batchSize = this.parseBatchSize(batchSizeParam);

        // Validate required parameters
        if (!encryptionKeyId) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'EncryptionKeyID is required',
                Params
            };
        }

        if (!IsValidUUID(encryptionKeyId)) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'EncryptionKeyID must be a valid UUID',
                Params
            };
        }

        if (!newKeyLookupValue) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'NewKeyLookupValue is required. This should be the environment variable name or config key for the new encryption key.',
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
            const result = await this.rotateKey({
                encryptionKeyId,
                newKeyLookupValue,
                batchSize
            }, ContextUser, params.Provider);

            // Update output parameters
            const outputParams = [...Params];
            const recordsParam = outputParams.find(p => p.Name === 'RecordsProcessed');
            if (recordsParam) recordsParam.Value = result.recordsProcessed;
            const fieldsParam = outputParams.find(p => p.Name === 'FieldsProcessed');
            if (fieldsParam) fieldsParam.Value = result.fieldsProcessed;
            const skippedParam = outputParams.find(p => p.Name === 'SkippedStores');
            if (skippedParam) skippedParam.Value = result.skippedStores ?? [];

            if (result.success) {
                const skippedNote = result.skippedStores && result.skippedStores.length > 0
                    ? ` Skipped ${result.skippedStores.length} registered store(s) without rotation handlers (${result.skippedStores.join(', ')}); retain historical key material to decrypt existing values.`
                    : '';
                const cacheWarning = result.cacheRefreshWarning
                    ? ` Warning: post-commit cache refresh failed (${result.cacheRefreshWarning}).`
                    : '';
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Key rotation completed successfully. Processed ${result.recordsProcessed} records across ${result.fieldsProcessed.length} fields.${skippedNote}${cacheWarning}`,
                    Params: outputParams
                };
            } else {
                return {
                    Success: false,
                    ResultCode: 'ROTATION_FAILED',
                    Message: result.error || 'Key rotation failed',
                    Params: outputParams
                };
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Key rotation failed: ${message}`);

            return {
                Success: false,
                ResultCode: 'ERROR',
                Message: `Key rotation failed: ${message}`,
                Params
            };
        }
    }

    /**
     * Performs the actual key rotation operation inside a single outer database transaction.
     *
     * @private
     */
    private async rotateKey(
        params: RotateKeyParams,
        contextUser?: UserInfo,
        callerProvider?: IMetadataProvider
    ): Promise<RotateKeyResult> {
        const { encryptionKeyId, newKeyLookupValue, batchSize = DEFAULT_BATCH_SIZE } = params;
        const escapedKeyId = EscapeSQLString(encryptionKeyId);
        const engine = EncryptionEngine.Instance;
        await engine.Config(false, contextUser);
        const md = (callerProvider ?? new Metadata()) as unknown as IMetadataProvider;
        const rv = callerProvider ? RunView.FromMetadataProvider(callerProvider) : new RunView();
        const provider = (callerProvider ?? Metadata.Provider) as DatabaseProviderBase;

        const fieldsProcessed: string[] = [];
        const skippedStores: string[] = [];
        let totalRecordsProcessed = 0;

        try {
            // === PHASE 1: PREFLIGHT (read-only validation before opening any transaction) ===

            // Step 1: Load the encryption key record first so we know its current status,
            // version, and custom marker before validating the target key material.
            const keyResult = await rv.RunView({
                EntityName: 'MJ: Encryption Keys',
                ExtraFilter: `ID = '${escapedKeyId}'`,
                CacheLocal: false,
                ResultType: 'entity_object'
            }, contextUser);

            if (!keyResult.Success || keyResult.Results.length === 0) {
                return {
                    success: false,
                    recordsProcessed: 0,
                    fieldsProcessed: [],
                    error: `Encryption key not found: ${encryptionKeyId}`
                };
            }

            const encryptionKey = keyResult.Results[0];
            if (encryptionKey.Status === 'Rotating') {
                return {
                    success: false,
                    recordsProcessed: 0,
                    fieldsProcessed: [],
                    error: `Encryption key ${encryptionKeyId} is already in "Rotating" status. Wait for the active rotation to finish or inspect its state before retrying.`
                };
            }

            const originalStatus = encryptionKey.Status;
            const originalLookupValue = encryptionKey.KeyLookupValue;
            const originalVersion = (encryptionKey.KeyVersion ?? '1').trim();
            if (!POSITIVE_INTEGER_VERSION_RE.test(originalVersion)) {
                return {
                    success: false,
                    recordsProcessed: 0,
                    fieldsProcessed: [],
                    error: `Encryption key ${encryptionKeyId} has an invalid KeyVersion "${encryptionKey.KeyVersion}". Expected a positive integer string.`
                };
            }
            const parsedOriginalVersion = Number.parseInt(originalVersion, 10);
            if (!Number.isSafeInteger(parsedOriginalVersion) || !Number.isSafeInteger(parsedOriginalVersion + 1)) {
                return {
                    success: false,
                    recordsProcessed: 0,
                    fieldsProcessed: [],
                    error: `Encryption key ${encryptionKeyId} KeyVersion "${originalVersion}" cannot be safely incremented.`
                };
            }
            const newVersion = String(parsedOriginalVersion + 1);
            const keyMarker = encryptionKey.Marker || engine.GetKeyMarker(encryptionKeyId) || ENCRYPTION_MARKER;
            const escapedMarker = EscapeSQLString(keyMarker);

            // Step 2: Validate the new key is accessible AT THE TARGET VERSION before mutating anything.
            LogStatus(`Validating new key material at lookup value: ${newKeyLookupValue} (version ${newVersion})`);
            await engine.ValidateKeyMaterial(newKeyLookupValue, encryptionKeyId, contextUser, newVersion);
            LogStatus('New key material validated successfully');

            // Step 3: Find and validate all entity fields using this key before opening the transaction.
            const fieldsResult = await rv.RunView({
                EntityName: 'MJ: Entity Fields',
                ExtraFilter: `EncryptionKeyID = '${escapedKeyId}' AND Encrypt = 1`,
                CacheLocal: false,
                ResultType: 'simple'
            }, contextUser);

            if (!fieldsResult.Success) {
                return {
                    success: false,
                    recordsProcessed: 0,
                    fieldsProcessed: [],
                    error: 'Failed to load entity fields using this key'
                };
            }

            const fields = fieldsResult.Results;
            const validatedFields: Array<{
                entityName: string;
                fieldName: string;
                fullFieldName: string;
                orderBy: string;
            }> = [];

            for (const field of fields) {
                const entityName = field.Entity;
                const fieldName = field.Name;
                const fullFieldName = `${entityName}.${fieldName}`;
                const entityInfo = md.EntityByName(entityName);
                if (!entityInfo) {
                    return {
                        success: false,
                        recordsProcessed: 0,
                        fieldsProcessed: [],
                        error: `Entity not found during key rotation: ${entityName}`
                    };
                }
                const fieldMeta = Array.isArray(entityInfo.Fields)
                    ? entityInfo.Fields.find(f => f.Name === fieldName)
                    : undefined;
                if (
                    !SAFE_SQL_IDENTIFIER_RE.test(fieldName) ||
                    (Array.isArray(entityInfo.Fields) && entityInfo.Fields.length > 0 && !fieldMeta)
                ) {
                    return {
                        success: false,
                        recordsProcessed: 0,
                        fieldsProcessed: [],
                        error: `Invalid field name: ${fieldName}`
                    };
                }
                if (fieldMeta?.ReadOnly) {
                    return {
                        success: false,
                        recordsProcessed: 0,
                        fieldsProcessed: [],
                        error: `Cannot rotate read-only field ${fullFieldName}.`
                    };
                }
                validatedFields.push({
                    entityName,
                    fieldName,
                    fullFieldName,
                    orderBy: entityInfo.PrimaryKeys.map(pk => pk.Name).join(', ')
                });
            }

            LogStatus(`Found ${validatedFields.length} encrypted fields to rotate`);

            // Step 4: Inventory registered out-of-band encrypted stores and verify atomicity &
            // historical decryption invariants BEFORE mutating any data.
            const registeredStores = engine.GetRegisteredEncryptedStores(encryptionKeyId);
            const storesWithoutRotation = registeredStores.filter(s => !s.rotate);
            const storesWithRotation = registeredStores.filter(s => typeof s.rotate === 'function');

            // C2: Every participating store must either share the provider transaction or supply
            // a compensating rollback callback so a later failure cannot leave mixed committed state.
            const nonAtomicStores = storesWithRotation.filter(
                s => s.participatesInProviderTransaction !== true && typeof s.rollback !== 'function'
            );
            if (nonAtomicStores.length > 0) {
                const names = nonAtomicStores.map(s => s.storeName).join(', ');
                return {
                    success: false,
                    recordsProcessed: 0,
                    fieldsProcessed: [],
                    error: `Cannot rotate key ${encryptionKeyId}: registered store(s) [${names}] supply a rotate callback without declaring participatesInProviderTransaction: true or a rollback handler.`
                };
            }

            // C3, H5 & H7: Skipped stores require (a) versioned envelope writes enabled ('always')
            // so rotated rows are distinguishable from retained historical rows, (b) an authenticated
            // (AEAD) algorithm, and (c) verified byte-for-byte identity for every retained version.
            if (storesWithoutRotation.length > 0) {
                if (engine.GetVersionedEnvelopeWriteMode() !== 'always') {
                    const names = storesWithoutRotation.map(s => s.storeName).join(', ');
                    return {
                        success: false,
                        recordsProcessed: 0,
                        fieldsProcessed: [],
                        error: `Cannot skip registered encrypted store(s) [${names}] while versioned envelope writes are in "legacy" mode. Upgrade all readers and set MJ_ENCRYPTION_VERSIONED_ENVELOPES=always before rotating with skipped stores.`
                    };
                }
                const isAEAD = await engine.IsKeyAlgorithmAEAD(encryptionKeyId, contextUser);
                if (!isAEAD) {
                    const names = storesWithoutRotation.map(s => s.storeName).join(', ');
                    return {
                        success: false,
                        recordsProcessed: 0,
                        fieldsProcessed: [],
                        error: `Cannot skip registered encrypted store(s) [${names}] when rotating non-AEAD encryption key ${encryptionKeyId}: unversioned non-AEAD ciphertexts cannot safely use historical fallback.`
                    };
                }
                await engine.ValidateHistoricalKeyAccess(
                    encryptionKeyId,
                    newKeyLookupValue,
                    originalVersion,
                    contextUser
                );
            }

            // === PHASE 2: SINGLE OUTER TRANSACTION (status + all fields + stores + metadata) ===
            const completedCompensatableStores: Array<{
                storeName: string;
                rollback: (context: import('../interfaces').EncryptedStoreRotationContext) => Promise<void>;
                context: import('../interfaces').EncryptedStoreRotationContext;
            }> = [];
            await provider.BeginTransaction();
            try {
                // Mark key status Rotating inside the transaction so rollback restores original state atomically.
                encryptionKey.Status = 'Rotating';
                const rotatingSave = await encryptionKey.Save();
                if (!rotatingSave) {
                    throw new Error('Failed to set key status to Rotating');
                }

                // Step 5a: Re-encrypt every entity field using this key.
                for (const fieldSpec of validatedFields) {
                    const { entityName, fieldName, fullFieldName, orderBy } = fieldSpec;
                    LogStatus(`Processing field: ${fullFieldName}`);

                    let offset = 0;
                    let hasMore = true;

                    while (hasMore) {
                        const batchResult = await rv.RunView({
                            EntityName: entityName,
                            ExtraFilter: `${fieldName} IS NOT NULL AND ${fieldName} LIKE '${escapedMarker}%'`,
                            OrderBy: orderBy,
                            StartRow: offset,
                            MaxRows: batchSize,
                            SkipTotalRowCount: true,
                            PreserveAllCiphertext: true,
                            CacheLocal: false,
                            ResultType: 'entity_object'
                        }, contextUser);

                        if (!batchResult.Success) {
                            throw new Error(
                                `Failed to query records for ${fullFieldName}: ${batchResult.ErrorMessage ?? 'unknown error'}`
                            );
                        }
                        if (batchResult.Results.length === 0) {
                            hasMore = false;
                            continue;
                        }

                        const records = batchResult.Results;
                        hasMore = records.length === batchSize;

                        for (const record of records) {
                            const rawValue = record.Get(fieldName);
                            if (rawValue === null || rawValue === undefined || rawValue === '') {
                                continue;
                            }
                            if (typeof rawValue !== 'string' || rawValue === ENCRYPTED_SENTINEL) {
                                throw new Error(
                                    `Cannot rotate field ${fullFieldName}: encountered redacted sentinel or non-string value instead of raw ciphertext.`
                                );
                            }
                            if (!engine.IsEncrypted(rawValue, keyMarker)) {
                                throw new Error(
                                    `Cannot rotate field ${fullFieldName}: row matched encrypted SQL filter for marker "${keyMarker}" ` +
                                    `but arrived as unencrypted value. Verify provider honors PreserveAllCiphertext.`
                                );
                            }

                            // Verify envelope ownership when ParseEncryptedValue returns parsed metadata
                            // (protects against mixed-key columns sharing the same marker).
                            const parsed = engine.ParseEncryptedValue(rawValue, keyMarker);
                            if (parsed && !UUIDsEqual(parsed.keyId, encryptionKeyId)) {
                                continue;
                            }

                            const decrypted = await engine.Decrypt(rawValue, contextUser, keyMarker);
                            const reEncrypted = await engine.EncryptWithLookup(
                                decrypted,
                                encryptionKeyId,
                                newKeyLookupValue,
                                contextUser,
                                newVersion
                            );

                            if (reEncrypted === rawValue) {
                                throw new Error(
                                    `Re-encryption produced unchanged ciphertext for ${fullFieldName}; aborting rotation.`
                                );
                            }
                            record.Set(fieldName, reEncrypted);
                            if (record.Get(fieldName) !== reEncrypted) {
                                throw new Error(
                                    `Failed to stage re-encrypted ciphertext on field ${fullFieldName} (field did not accept updated value).`
                                );
                            }
                            if ('Dirty' in record && !record.Dirty) {
                                throw new Error(
                                    `Field ${fullFieldName} was not marked dirty after staging re-encrypted ciphertext; aborting to prevent silent no-op save.`
                                );
                            }
                            if (!(await record.Save())) {
                                throw new Error(
                                    `Failed to save re-encrypted record in ${fullFieldName}: ${record.LatestResult?.CompleteMessage ?? 'unknown error'}`
                                );
                            }
                            if (record.LatestResult && record.LatestResult.Success === false) {
                                throw new Error(
                                    `Post-save verification failed for ${fullFieldName}: ${record.LatestResult.CompleteMessage ?? 'save reported failure'}`
                                );
                            }
                            if ('Dirty' in record && record.Dirty) {
                                throw new Error(
                                    `Post-save verification failed for ${fullFieldName}: record remained dirty after Save().`
                                );
                            }
                            if (record.Get(fieldName) !== reEncrypted) {
                                throw new Error(
                                    `Post-save verification failed for ${fullFieldName}: persisted value does not match re-encrypted ciphertext.`
                                );
                            }
                            totalRecordsProcessed++;
                        }

                        offset += batchSize;
                    }

                    fieldsProcessed.push(fullFieldName);
                    LogStatus(`Completed field: ${fullFieldName}`);
                }

                // Step 5b: Process registered out-of-band encrypted secret stores.
                for (const store of registeredStores) {
                    if (!store.rotate) {
                        skippedStores.push(store.storeName);
                        LogStatus(
                            `Skipping registered encrypted store "${store.storeName}" (no rotation callback registered). ` +
                            `Retain historical key version ${originalVersion} material to decrypt existing values.`
                        );
                        continue;
                    }

                    LogStatus(`Processing registered encrypted store: ${store.storeName}`);
                    const storeContext: import('../interfaces').EncryptedStoreRotationContext = {
                        encryptionKeyId,
                        newKeyLookupValue,
                        newKeyVersion: newVersion,
                        batchSize,
                        contextUser,
                        provider: md,
                        reEncrypt: async (ciphertext: string): Promise<string> => {
                            if (!ciphertext) {
                                return ciphertext;
                            }
                            if (ciphertext === ENCRYPTED_SENTINEL) {
                                throw new Error(
                                    `Cannot rotate registered store "${store.storeName}": encountered redacted encrypted sentinel.`
                                );
                            }
                            if (!engine.IsEncrypted(ciphertext, keyMarker)) {
                                return ciphertext;
                            }
                            const parsed = engine.ParseEncryptedValue(ciphertext, keyMarker);
                            if (parsed && !UUIDsEqual(parsed.keyId, encryptionKeyId)) {
                                return ciphertext;
                            }
                            const decrypted = await engine.Decrypt(ciphertext, contextUser, keyMarker);
                            return engine.EncryptWithLookup(
                                decrypted,
                                encryptionKeyId,
                                newKeyLookupValue,
                                contextUser,
                                newVersion
                            );
                        },
                    };
                    if (store.rollback) {
                        completedCompensatableStores.push({
                            storeName: store.storeName,
                            rollback: store.rollback,
                            context: storeContext,
                        });
                    }
                    const rotatedInStore = await store.rotate(storeContext);
                    totalRecordsProcessed += rotatedInStore;
                    fieldsProcessed.push(store.storeName);
                    LogStatus(`Completed registered encrypted store: ${store.storeName} (${rotatedInStore} record(s))`);
                }

                // Step 6: Update key metadata to point to new key inside the same outer transaction.
                encryptionKey.KeyLookupValue = newKeyLookupValue;
                encryptionKey.KeyVersion = newVersion;
                encryptionKey.Status = 'Active';
                const finalSaveResult = await encryptionKey.Save();
                if (!finalSaveResult) {
                    throw new Error('Failed to update key metadata after rotation.');
                }

                await provider.CommitTransaction();
            } catch (txError) {
                const txMsg = txError instanceof Error ? txError.message : String(txError);
                encryptionKey.Status = originalStatus;
                encryptionKey.KeyLookupValue = originalLookupValue;
                encryptionKey.KeyVersion = originalVersion;
                const rollbackErrors: string[] = [];
                for (let i = completedCompensatableStores.length - 1; i >= 0; i--) {
                    const entry = completedCompensatableStores[i];
                    try {
                        await entry.rollback(entry.context);
                    } catch (storeRbErr) {
                        const msg = storeRbErr instanceof Error ? storeRbErr.message : String(storeRbErr);
                        rollbackErrors.push(`${entry.storeName}: ${msg}`);
                    }
                }
                try {
                    await provider.RollbackTransaction();
                } catch (rollbackError) {
                    const rbMsg = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
                    LogError(`Key rotation rollback failed for ${encryptionKeyId}: ${rbMsg}`);
                    throw new Error(`${txMsg} (transaction rollback also failed: ${rbMsg})`);
                }
                if (rollbackErrors.length > 0) {
                    const combined = `${txMsg} (compensating store rollback failed: ${rollbackErrors.join('; ')})`;
                    LogError(`Key rotation rollback had compensating store failures for ${encryptionKeyId}: ${combined}`);
                    throw new Error(combined);
                }
                LogError(`Key rotation transaction rolled back for ${encryptionKeyId}: ${txMsg}`);
                throw txError;
            }

            // === PHASE 3: POST-COMMIT CACHE REFRESH ===
            let cacheRefreshWarning: string | undefined;
            try {
                await engine.ClearAllCaches();
            } catch (refreshError) {
                cacheRefreshWarning = refreshError instanceof Error ? refreshError.message : String(refreshError);
                LogError(`Key rotation for ${encryptionKeyId} committed, but reloading encryption key metadata failed: ${cacheRefreshWarning}`);
            }

            LogStatus(`Key rotation completed. Processed ${totalRecordsProcessed} records across ${fieldsProcessed.length} fields.`);

            return {
                success: true,
                recordsProcessed: totalRecordsProcessed,
                fieldsProcessed,
                ...(skippedStores.length > 0 ? { skippedStores } : {}),
                ...(cacheRefreshWarning ? { cacheRefreshWarning } : {})
            };

        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                success: false,
                recordsProcessed: 0,
                fieldsProcessed: [],
                ...(skippedStores.length > 0 ? { skippedStores } : {}),
                error: message
            };
        }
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
        const param = params.find(p => p.Name.toLowerCase() === name.toLowerCase());
        return param?.Value ?? null;
    }
}
