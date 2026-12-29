import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as crypto from 'crypto';
import { EncryptionEngine } from '../EncryptionEngine';
import { EnvVarKeySource } from '../providers/EnvVarKeySource';
import { RotateEncryptionKeyAction } from '../actions/RotateEncryptionKeyAction';

const TEST_KEY_ID = '550e8400-e29b-41d4-a716-446655440000';
const KEY_V1_BYTES = crypto.randomBytes(32);
const KEY_V2_BYTES = crypto.randomBytes(32);

describe('Encryption envelope versioning & out-of-band store governance', () => {
    const engine = EncryptionEngine.Instance;
    const originalEnv = process.env;

    beforeEach(() => {
        process.env = {
            ...originalEnv,
            MJ_ROTATION_TEST_KEY: KEY_V1_BYTES.toString('base64'),
            MJ_ROTATION_TEST_KEY_V2: KEY_V2_BYTES.toString('base64'),
        };
        engine.ClearCaches();
        engine.ClearRegisteredEncryptedStores();
    });

    afterEach(() => {
        process.env = originalEnv;
        engine.SetVersionedEnvelopeWriteMode(null);
        engine.ClearCaches();
        engine.ClearRegisteredEncryptedStores();
        vi.restoreAllMocks();
    });

    describe('ParseEncryptedValue envelope compatibility', () => {
        it('parses inline versioned envelope ($ENC$<keyId>:<keyVersion>$...)', () => {
            const raw = `$ENC$${TEST_KEY_ID}:2$AES-256-GCM$aXZkYXRh$Y2lwaGVydGV4dA==$YXV0aHRhZw==`;
            const parsed = engine.ParseEncryptedValue(raw);

            expect(parsed.marker).toBe('$ENC$');
            expect(parsed.keyId).toBe(TEST_KEY_ID);
            expect(parsed.keyVersion).toBe('2');
            expect(parsed.algorithm).toBe('AES-256-GCM');
            expect(parsed.iv).toBe('aXZkYXRh');
            expect(parsed.ciphertext).toBe('Y2lwaGVydGV4dA==');
            expect(parsed.authTag).toBe('YXV0aHRhZw==');
        });

        it('parses segment versioned envelope ($ENC$<keyId>$v<keyVersion>$...)', () => {
            const raw = `$ENC$${TEST_KEY_ID}$v3$AES-256-GCM$aXZkYXRh$Y2lwaGVydGV4dA==$YXV0aHRhZw==`;
            const parsed = engine.ParseEncryptedValue(raw);

            expect(parsed.keyId).toBe(TEST_KEY_ID);
            expect(parsed.keyVersion).toBe('3');
            expect(parsed.algorithm).toBe('AES-256-GCM');
            expect(parsed.iv).toBe('aXZkYXRh');
            expect(parsed.ciphertext).toBe('Y2lwaGVydGV4dA==');
            expect(parsed.authTag).toBe('YXV0aHRhZw==');
        });

        it('parses legacy unversioned v1 envelope with keyVersion undefined', () => {
            const raw = `$ENC$${TEST_KEY_ID}$AES-256-GCM$aXZkYXRh$Y2lwaGVydGV4dA==$YXV0aHRhZw==`;
            const parsed = engine.ParseEncryptedValue(raw);

            expect(parsed.keyId).toBe(TEST_KEY_ID);
            expect(parsed.keyVersion).toBeUndefined();
            expect(parsed.algorithm).toBe('AES-256-GCM');
        });

        it('rejects empty inline key version after colon', () => {
            const raw = `$ENC$${TEST_KEY_ID}:$AES-256-GCM$aXZkYXRh$Y2lwaGVydGV4dA==$YXV0aHRhZw==`;
            expect(() => engine.ParseEncryptedValue(raw)).toThrow('Invalid key version');
        });
    });

    describe('Multi-version decryption across key rotation', () => {
        it('decrypts both newly rotated v2 envelopes and historical v1 envelopes after key metadata moves to v2', async () => {
            engine.SetVersionedEnvelopeWriteMode('always');
            let currentKeyVersion = '1';
            let currentLookupValue = 'MJ_ROTATION_TEST_KEY';

            vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(engine, 'GetKeyConfiguration').mockImplementation(() => ({
                key: {
                    ID: TEST_KEY_ID,
                    Name: 'Rotation Test Key',
                    KeyVersion: currentKeyVersion,
                    Marker: '$ENC$',
                    KeyLookupValue: currentLookupValue,
                    Status: 'Active',
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { key: infer K } | undefined ? K : never,
                algorithm: {
                    ID: 'alg-1',
                    Name: 'AES-256-GCM',
                    NodeCryptoName: 'aes-256-gcm',
                    KeyLengthBits: 256,
                    IVLengthBytes: 12,
                    IsAEAD: true,
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { algorithm: infer A } | undefined ? A : never,
                source: {
                    ID: 'src-1',
                    Name: 'Environment Variable',
                    DriverClass: 'EnvVarKeySource',
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { source: infer S } | undefined ? S : never,
            }));

            // Stub getOrCreateKeySource via EnvVarKeySource instance
            const envSource = new EnvVarKeySource();
            await envSource.Initialize();
            (engine as unknown as { _keySourceCache: Map<string, EnvVarKeySource> })._keySourceCache.set(
                'EnvVarKeySource',
                envSource
            );

            // 1. Encrypt under v1
            const v1Ciphertext = await engine.Encrypt('credential-secret-v1', TEST_KEY_ID);
            const v1Parts = engine.ParseEncryptedValue(v1Ciphertext);
            expect(v1Parts.keyVersion).toBe('1');

            // Also construct a legacy unversioned v1 envelope from the same v1 encryption
            const legacyUnversionedV1 = [
                '$ENC',
                v1Parts.keyId,
                v1Parts.algorithm,
                v1Parts.iv,
                v1Parts.ciphertext,
                v1Parts.authTag,
            ].join('$');

            // 2. Simulate EncryptWithLookup during rotation to v2
            const rotatedV2Ciphertext = await engine.EncryptWithLookup(
                'rotated-record-v2',
                TEST_KEY_ID,
                'MJ_ROTATION_TEST_KEY_V2',
                undefined,
                '2'
            );
            const v2Parts = engine.ParseEncryptedValue(rotatedV2Ciphertext);
            expect(v2Parts.keyVersion).toBe('2');

            // 3. Advance key metadata to v2 (as RotateEncryptionKeyAction does at Step 6)
            currentKeyVersion = '2';
            currentLookupValue = 'MJ_ROTATION_TEST_KEY_V2';
            engine.ClearCaches();

            // 4. Verify v2 ciphertext decrypts using MJ_ROTATION_TEST_KEY_V2
            expect(await engine.Decrypt(rotatedV2Ciphertext)).toBe('rotated-record-v2');

            // 5. Verify historical v1 ciphertext in an unrotated out-of-band store STILL decrypts
            // using MJ_ROTATION_TEST_KEY.
            expect(await engine.Decrypt(v1Ciphertext)).toBe('credential-secret-v1');

            // 6. For AEAD (AES-256-GCM), a legacy unversioned envelope written under v1 remains
            // recoverable after rotation to v2 via authenticated historical fallback (GCM auth tag
            // cryptographically verifies the exact encrypting key).
            expect(engine.ParseEncryptedValue(legacyUnversionedV1).keyVersion).toBeUndefined();
            expect(await engine.Decrypt(legacyUnversionedV1)).toBe('credential-secret-v1');
        });

        it('keeps reading a suffixed lookup value at its current version even when the bare sibling exists', async () => {
            engine.SetVersionedEnvelopeWriteMode('always');
            // A key configured as MJ_ROTATION_TEST_KEY_V2 that is still at version 1, alongside an
            // unrelated MJ_ROTATION_TEST_KEY: it must encrypt and decrypt with the _V2 material.
            vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(engine, 'GetKeyConfiguration').mockImplementation(() => ({
                key: {
                    ID: TEST_KEY_ID,
                    Name: 'Suffixed Key At Version 1',
                    KeyVersion: '1',
                    Marker: '$ENC$',
                    KeyLookupValue: 'MJ_ROTATION_TEST_KEY_V2',
                    Status: 'Active',
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { key: infer K } | undefined ? K : never,
                algorithm: {
                    ID: 'alg-1',
                    Name: 'AES-256-GCM',
                    NodeCryptoName: 'aes-256-gcm',
                    KeyLengthBits: 256,
                    IVLengthBytes: 12,
                    IsAEAD: true,
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { algorithm: infer A } | undefined ? A : never,
                source: {
                    ID: 'src-1',
                    Name: 'Environment Variable',
                    DriverClass: 'EnvVarKeySource',
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { source: infer S } | undefined ? S : never,
            }));

            const envSource = new EnvVarKeySource();
            await envSource.Initialize();
            (engine as unknown as { _keySourceCache: Map<string, EnvVarKeySource> })._keySourceCache.set(
                'EnvVarKeySource',
                envSource
            );

            const ciphertext = await engine.Encrypt('suffixed-key-secret', TEST_KEY_ID);
            const parts = engine.ParseEncryptedValue(ciphertext);
            expect(parts.keyVersion).toBe('1');

            // Decipher by hand with the _V2 bytes to prove which material was used.
            const decipher = crypto.createDecipheriv(
                'aes-256-gcm',
                Uint8Array.from(KEY_V2_BYTES),
                Uint8Array.from(Buffer.from(parts.iv, 'base64')),
                { authTagLength: 16 }
            );
            decipher.setAuthTag(Uint8Array.from(Buffer.from(parts.authTag!, 'base64')));
            const plaintext = Buffer.concat([
                decipher.update(Uint8Array.from(Buffer.from(parts.ciphertext, 'base64'))),
                decipher.final()
            ] as unknown as Uint8Array[]).toString('utf8');
            expect(plaintext).toBe('suffixed-key-secret');

            expect(await engine.Decrypt(ciphertext)).toBe('suffixed-key-secret');
        });
    });

    describe('Out-of-band EncryptedStoreRegistration registry', () => {
        it('registers, filters by encryptionKeyId, and unregisters encrypted stores', () => {
            const otherKeyId = '11111111-2222-3333-4444-555555555555';

            engine.RegisterEncryptedStore({
                storeName: 'MJ: Credentials.Values',
                // global store that may reference any encryption key
            });
            engine.RegisterEncryptedStore({
                storeName: 'WebhookSigningSecrets',
                encryptionKeyId: TEST_KEY_ID,
                rotate: async () => 4,
            });
            engine.RegisterEncryptedStore({
                storeName: 'OtherKeyStore',
                encryptionKeyId: otherKeyId,
            });

            const forTestKey = engine.GetRegisteredEncryptedStores(TEST_KEY_ID);
            expect(forTestKey.map(s => s.storeName)).toEqual([
                'MJ: Credentials.Values',
                'WebhookSigningSecrets',
            ]);

            expect(engine.UnregisterEncryptedStore('WebhookSigningSecrets')).toBe(true);
            expect(engine.GetRegisteredEncryptedStores(TEST_KEY_ID).map(s => s.storeName)).toEqual([
                'MJ: Credentials.Values',
            ]);
        });

        it('RotateEncryptionKeyAction rotates registered stores with rotate callbacks and reports skipped stores', async () => {
            let currentKeyVersion = '1';
            let currentLookupValue = 'MJ_ROTATION_TEST_KEY';

            vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(engine, 'RefreshAllItems').mockResolvedValue(undefined);
            vi.spyOn(engine, 'GetKeyConfiguration').mockImplementation(() => ({
                key: {
                    ID: TEST_KEY_ID,
                    Name: 'Rotation Test Key',
                    KeyVersion: currentKeyVersion,
                    Marker: '$ENC$',
                    KeyLookupValue: currentLookupValue,
                    Status: 'Active',
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { key: infer K } | undefined ? K : never,
                algorithm: {
                    ID: 'alg-1',
                    Name: 'AES-256-GCM',
                    NodeCryptoName: 'aes-256-gcm',
                    KeyLengthBits: 256,
                    IVLengthBytes: 12,
                    IsAEAD: true,
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { algorithm: infer A } | undefined ? A : never,
                source: {
                    ID: 'src-1',
                    Name: 'Environment Variable',
                    DriverClass: 'EnvVarKeySource',
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { source: infer S } | undefined ? S : never,
            }));

            const envSource = new EnvVarKeySource();
            await envSource.Initialize();
            (engine as unknown as { _keySourceCache: Map<string, EnvVarKeySource> })._keySourceCache.set(
                'EnvVarKeySource',
                envSource
            );

            // Seed an out-of-band secret under v1
            let outOfBandSecret = await engine.Encrypt('webhook-hmac-secret-v1', TEST_KEY_ID);
            const unrotatedVaultSecret = await engine.Encrypt('historical-vault-secret-v1', TEST_KEY_ID);

            engine.RegisterEncryptedStore({
                storeName: 'WebhookSigningSecrets',
                encryptionKeyId: TEST_KEY_ID,
                rotate: async (ctx) => {
                    outOfBandSecret = await ctx.reEncrypt(outOfBandSecret);
                    return 1;
                },
            });
            engine.RegisterEncryptedStore({
                storeName: 'HistoricalAuditVault',
                encryptionKeyId: TEST_KEY_ID,
                // no rotate callback -> reported in SkippedStores
            });

            const keyEntityStub = {
                ID: TEST_KEY_ID,
                KeyVersion: '1',
                KeyLookupValue: 'MJ_ROTATION_TEST_KEY',
                Status: 'Active',
                Save: vi.fn().mockImplementation(async () => {
                    currentKeyVersion = keyEntityStub.KeyVersion;
                    currentLookupValue = keyEntityStub.KeyLookupValue;
                    return true;
                }),
            };

            const mockProvider = {
                Entities: [],
                EntityByName: () => undefined,
                BeginTransaction: vi.fn().mockResolvedValue(undefined),
                CommitTransaction: vi.fn().mockResolvedValue(undefined),
                RollbackTransaction: vi.fn().mockResolvedValue(undefined),
                RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Encryption Keys') {
                        return { Success: true, Results: [keyEntityStub] };
                    }
                    if (params.EntityName === 'MJ: Entity Fields') {
                        return { Success: true, Results: [] };
                    }
                    return { Success: true, Results: [] };
                }),
            };

            const action = new RotateEncryptionKeyAction();
            const actionParams = [
                { Name: 'EncryptionKeyID', Value: TEST_KEY_ID, Type: 'Input' as const },
                { Name: 'NewKeyLookupValue', Value: 'MJ_ROTATION_TEST_KEY_V2', Type: 'Input' as const },
                { Name: 'RecordsProcessed', Value: 0, Type: 'Output' as const },
                { Name: 'FieldsProcessed', Value: [], Type: 'Output' as const },
                { Name: 'SkippedStores', Value: [], Type: 'Output' as const },
            ];

            const result = await action.Run({
                Params: actionParams,
                ContextUser: undefined,
                Provider: mockProvider as unknown as Parameters<typeof action.Run>[0]['Provider'],
            } as Parameters<typeof action.Run>[0]);

            expect(result.Success).toBe(true);
            expect(keyEntityStub.KeyVersion).toBe('2');
            expect(keyEntityStub.KeyLookupValue).toBe('MJ_ROTATION_TEST_KEY_V2');
            expect(actionParams.find(p => p.Name === 'RecordsProcessed')?.Value).toBe(1);
            expect(actionParams.find(p => p.Name === 'FieldsProcessed')?.Value).toEqual(['WebhookSigningSecrets']);
            expect(actionParams.find(p => p.Name === 'SkippedStores')?.Value).toEqual(['HistoricalAuditVault']);

            // Verify rotated store secret has :2 envelope and decrypts to original value
            expect(engine.ParseEncryptedValue(outOfBandSecret).keyVersion).toBe('2');
            expect(await engine.Decrypt(outOfBandSecret)).toBe('webhook-hmac-secret-v1');

            // Under default reader-first 'on-rotation' mode, v1 writes unversioned envelopes
            // for rolling-upgrade compatibility, while rotated v2 writes ALWAYS carry :2 — AND
            // skipped store's historical AEAD v1 ciphertext STILL decrypts cleanly after rotation!
            expect(engine.ParseEncryptedValue(unrotatedVaultSecret).keyVersion).toBeUndefined();
            expect(await engine.Decrypt(unrotatedVaultSecret)).toBe('historical-vault-secret-v1');
        });

        it('RotateEncryptionKeyAction refuses a new lookup value that cannot be resolved at the new version, before touching data or metadata', async () => {
            // Only the bare MJ_ROTATION_TEST_NEW exists. Re-encrypting at version 2 resolves
            // MJ_ROTATION_TEST_NEW_V2, so validating the bare name alone would let the rotation
            // start, fail on every value, and still move the key's metadata to version 2.
            process.env.MJ_ROTATION_TEST_NEW = crypto.randomBytes(32).toString('base64');

            vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(engine, 'GetKeyConfiguration').mockImplementation(() => ({
                key: {
                    ID: TEST_KEY_ID,
                    Name: 'Rotation Test Key',
                    KeyVersion: '1',
                    Marker: '$ENC$',
                    KeyLookupValue: 'MJ_ROTATION_TEST_KEY',
                    Status: 'Active',
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { key: infer K } | undefined ? K : never,
                algorithm: {
                    ID: 'alg-1',
                    Name: 'AES-256-GCM',
                    NodeCryptoName: 'aes-256-gcm',
                    KeyLengthBits: 256,
                    IVLengthBytes: 12,
                    IsAEAD: true,
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { algorithm: infer A } | undefined ? A : never,
                source: {
                    ID: 'src-1',
                    Name: 'Environment Variable',
                    DriverClass: 'EnvVarKeySource',
                    IsActive: true,
                } as ReturnType<typeof engine.GetKeyConfiguration> extends { source: infer S } | undefined ? S : never,
            }));

            const envSource = new EnvVarKeySource();
            await envSource.Initialize();
            (engine as unknown as { _keySourceCache: Map<string, EnvVarKeySource> })._keySourceCache.set(
                'EnvVarKeySource',
                envSource
            );

            const storeRotate = vi.fn().mockResolvedValue(0);
            engine.RegisterEncryptedStore({ storeName: 'WebhookSigningSecrets', encryptionKeyId: TEST_KEY_ID, rotate: storeRotate });

            const keyEntityStub = {
                ID: TEST_KEY_ID,
                KeyVersion: '1',
                KeyLookupValue: 'MJ_ROTATION_TEST_KEY',
                Status: 'Active',
                Save: vi.fn().mockResolvedValue(true),
            };
            const mockProvider = {
                Entities: [],
                EntityByName: () => undefined,
                RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) =>
                    params.EntityName === 'MJ: Encryption Keys'
                        ? { Success: true, Results: [keyEntityStub] }
                        : { Success: true, Results: [] }
                ),
            };

            const action = new RotateEncryptionKeyAction();
            const result = await action.Run({
                Params: [
                    { Name: 'EncryptionKeyID', Value: TEST_KEY_ID, Type: 'Input' as const },
                    { Name: 'NewKeyLookupValue', Value: 'MJ_ROTATION_TEST_NEW', Type: 'Input' as const },
                ],
                ContextUser: undefined,
                Provider: mockProvider as unknown as Parameters<typeof action.Run>[0]['Provider'],
            } as Parameters<typeof action.Run>[0]);

            expect(result.Success).toBe(false);
            expect(result.Message).toContain('MJ_ROTATION_TEST_NEW_V2');
            expect(storeRotate).not.toHaveBeenCalled();
            expect(keyEntityStub.KeyVersion).toBe('1');
            expect(keyEntityStub.KeyLookupValue).toBe('MJ_ROTATION_TEST_KEY');
        });
    });

    describe('Security & compatibility regression suite (C2, C3, H5, H6, H7, M1, M2)', () => {
        it('H7: defaults to reader-first on-rotation mode (v1 unversioned, v2+ versioned) and supports always mode', async () => {
            let currentVersion = '1';
            let currentLookup = 'MJ_ROTATION_TEST_KEY';
            const envSource = new EnvVarKeySource();
            vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(engine, 'GetKeyConfiguration').mockImplementation(() => ({
                key: { ID: TEST_KEY_ID, Name: 'K', KeyVersion: currentVersion, Marker: '$ENC$', KeyLookupValue: currentLookup, Status: 'Active', IsActive: true } as never,
                algorithm: { ID: 'a1', Name: 'AES-256-GCM', NodeCryptoName: 'aes-256-gcm', KeyLengthBits: 256, IVLengthBytes: 12, IsAEAD: true, IsActive: true } as never,
                source: { ID: 's1', Name: 'Env', DriverClass: 'EnvVarKeySource', IsActive: true } as never,
            }));
            (engine as unknown as { _keySourceCache: Map<string, EnvVarKeySource> })._keySourceCache.set('EnvVarKeySource', envSource);

            expect(engine.GetVersionedEnvelopeWriteMode()).toBe('on-rotation');
            const v1Default = await engine.Encrypt('rolling-safe', TEST_KEY_ID);
            expect(engine.ParseEncryptedValue(v1Default).keyVersion).toBeUndefined();
            expect(v1Default.startsWith(`$ENC$${TEST_KEY_ID}$`)).toBe(true);
            expect(v1Default.startsWith('$ENC$$')).toBe(false);

            engine.SetVersionedEnvelopeWriteMode('always');
            const v1Always = await engine.Encrypt('explicit-v1', TEST_KEY_ID);
            expect(engine.ParseEncryptedValue(v1Always).keyVersion).toBe('1');

            engine.SetVersionedEnvelopeWriteMode(null);
            currentVersion = '2';
            currentLookup = 'MJ_ROTATION_TEST_KEY_V2';
            engine.ClearCaches();
            const v2Default = await engine.Encrypt('rotated-v2', TEST_KEY_ID);
            expect(engine.ParseEncryptedValue(v2Default).keyVersion).toBe('2');
            expect(await engine.Decrypt(v2Default)).toBe('rotated-v2');
            expect(await engine.Decrypt(v1Default)).toBe('rolling-safe');
            expect(await engine.Decrypt(v1Always)).toBe('explicit-v1');
        });

        it('C3: does NOT blindly guess historical keys for non-AEAD AES-256-CBC unversioned envelopes', async () => {
            let currentVersion = '1';
            let currentLookup = 'MJ_ROTATION_TEST_KEY';
            const envSource = new EnvVarKeySource();
            vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(engine, 'GetKeyConfiguration').mockImplementation(() => ({
                key: { ID: TEST_KEY_ID, Name: 'CBC', KeyVersion: currentVersion, Marker: '$ENC$', KeyLookupValue: currentLookup, Status: 'Active', IsActive: true } as never,
                algorithm: { ID: 'a2', Name: 'AES-256-CBC', NodeCryptoName: 'aes-256-cbc', KeyLengthBits: 256, IVLengthBytes: 16, IsAEAD: false, IsActive: true } as never,
                source: { ID: 's1', Name: 'Env', DriverClass: 'EnvVarKeySource', IsActive: true } as never,
            }));
            (engine as unknown as { _keySourceCache: Map<string, EnvVarKeySource> })._keySourceCache.set('EnvVarKeySource', envSource);

            const cbcV1Unversioned = await engine.Encrypt('cbc-secret', TEST_KEY_ID);
            expect(engine.ParseEncryptedValue(cbcV1Unversioned).keyVersion).toBeUndefined();

            currentVersion = '2';
            currentLookup = 'MJ_ROTATION_TEST_KEY_V2';
            engine.ClearCaches();
            const histSpy = vi.spyOn(envSource, 'GetHistoricalKey');
            await expect(engine.Decrypt(cbcV1Unversioned)).rejects.toThrow();
            expect(histSpy).not.toHaveBeenCalled();
        });

        it('M1 & M2: parses legacy double-dollar, empty GCM ciphertext, custom marker versioned envelopes, and rejects invalid/conflicting versions', () => {
            const legacyDoubleDollar = `$ENC$$${TEST_KEY_ID}:2$AES-256-GCM$aXY=$Y3Q=$dGFn`;
            const parsedLegacy = engine.ParseEncryptedValue(legacyDoubleDollar);
            expect(parsedLegacy.keyId).toBe(TEST_KEY_ID);
            expect(parsedLegacy.keyVersion).toBe('2');

            const emptyGcm = `$ENC$${TEST_KEY_ID}:2$AES-256-GCM$aXY=$$dGFn`;
            const parsedEmpty = engine.ParseEncryptedValue(emptyGcm);
            expect(parsedEmpty.ciphertext).toBe('');
            expect(parsedEmpty.authTag).toBe('dGFn');

            const customVersioned = `$CUSTOM$${TEST_KEY_ID}:3$AES-256-GCM$aXY=$Y3Q=$dGFn`;
            const parsedCustom = engine.ParseEncryptedValue(customVersioned, '$CUSTOM$');
            expect(parsedCustom.marker).toBe('$CUSTOM$');
            expect(parsedCustom.keyVersion).toBe('3');

            expect(() => engine.ParseEncryptedValue(`$ENC$${TEST_KEY_ID}:0$AES-256-GCM$aXY=$Y3Q=$dGFn`)).toThrow(/Invalid key version/);
            expect(() => engine.ParseEncryptedValue(`$ENC$${TEST_KEY_ID}:2$v3$AES-256-GCM$aXY=$Y3Q=$dGFn`)).toThrow(/Conflicting key version/);
        });

        it('C2, H5, H6, M2: rolls back single outer transaction on store failure, preserves mixed-key store entries, rejects concurrent Rotating keys and invalid KeyVersion', async () => {
            const otherKeyId = '660e8400-e29b-41d4-a716-446655440000';
            const otherKeyBytes = crypto.randomBytes(32);
            process.env.MJ_OTHER_TEST_KEY = otherKeyBytes.toString('base64');

            const envSource = new EnvVarKeySource();
            vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
            vi.spyOn(engine, 'ClearAllCaches').mockResolvedValue(undefined);
            vi.spyOn(engine, 'GetKeyConfiguration').mockImplementation((id: string) => {
                if (id === otherKeyId) {
                    return {
                        key: { ID: otherKeyId, Name: 'Other', KeyVersion: '1', Marker: '$ENC$', KeyLookupValue: 'MJ_OTHER_TEST_KEY', Status: 'Active', IsActive: true } as never,
                        algorithm: { ID: 'a1', Name: 'AES-256-GCM', NodeCryptoName: 'aes-256-gcm', KeyLengthBits: 256, IVLengthBytes: 12, IsAEAD: true, IsActive: true } as never,
                        source: { ID: 's1', Name: 'Env', DriverClass: 'EnvVarKeySource', IsActive: true } as never,
                    };
                }
                return {
                    key: { ID: TEST_KEY_ID, Name: 'Main', KeyVersion: '1', Marker: '$ENC$', KeyLookupValue: 'MJ_ROTATION_TEST_KEY', Status: 'Active', IsActive: true } as never,
                    algorithm: { ID: 'a1', Name: 'AES-256-GCM', NodeCryptoName: 'aes-256-gcm', KeyLengthBits: 256, IVLengthBytes: 12, IsAEAD: true, IsActive: true } as never,
                    source: { ID: 's1', Name: 'Env', DriverClass: 'EnvVarKeySource', IsActive: true } as never,
                };
            });
            (engine as unknown as { _keySourceCache: Map<string, EnvVarKeySource> })._keySourceCache.set('EnvVarKeySource', envSource);

            const action = new RotateEncryptionKeyAction();

            // 1. Concurrent rotation rejected in preflight without touching transaction
            const rotatingKey = { ID: TEST_KEY_ID, KeyVersion: '1', KeyLookupValue: 'MJ_ROTATION_TEST_KEY', Status: 'Rotating', Save: vi.fn() };
            const providerBase = {
                Entities: [],
                EntityByName: () => undefined,
                BeginTransaction: vi.fn().mockResolvedValue(undefined),
                CommitTransaction: vi.fn().mockResolvedValue(undefined),
                RollbackTransaction: vi.fn().mockResolvedValue(undefined),
                RunView: vi.fn().mockResolvedValue({ Success: true, Results: [rotatingKey] }),
            };
            const concurrentRes = await action.Run({
                Params: [
                    { Name: 'EncryptionKeyID', Value: TEST_KEY_ID, Type: 'Input' as const },
                    { Name: 'NewKeyLookupValue', Value: 'MJ_ROTATION_TEST_KEY_V2', Type: 'Input' as const },
                ],
                Provider: providerBase as never,
            } as never);
            expect(concurrentRes.Success).toBe(false);
            expect(concurrentRes.Message).toContain('already in "Rotating" status');
            expect(providerBase.BeginTransaction).not.toHaveBeenCalled();

            // 2. Invalid KeyVersion rejected in preflight (M2)
            const badVerKey = { ID: TEST_KEY_ID, KeyVersion: 'abc', KeyLookupValue: 'MJ_ROTATION_TEST_KEY', Status: 'Active', Save: vi.fn() };
            providerBase.RunView.mockResolvedValue({ Success: true, Results: [badVerKey] });
            const badVerRes = await action.Run({
                Params: [
                    { Name: 'EncryptionKeyID', Value: TEST_KEY_ID, Type: 'Input' as const },
                    { Name: 'NewKeyLookupValue', Value: 'MJ_ROTATION_TEST_KEY_V2', Type: 'Input' as const },
                ],
                Provider: providerBase as never,
            } as never);
            expect(badVerRes.Success).toBe(false);
            expect(badVerRes.Message).toContain('invalid KeyVersion');

            // 3. Mixed-key store preserves unrelated key ciphertexts AND store failure rolls back outer transaction
            const otherKeyCiphertext = await engine.Encrypt('belongs-to-other-key', otherKeyId);
            const targetKeyCiphertext = await engine.Encrypt('belongs-to-target-key', TEST_KEY_ID);
            let preservedOther = '';
            let rotatedTarget = '';

            engine.RegisterEncryptedStore({
                storeName: 'MixedKeyStore',
                rotate: async (ctx) => {
                    preservedOther = await ctx.reEncrypt(otherKeyCiphertext);
                    rotatedTarget = await ctx.reEncrypt(targetKeyCiphertext);
                    return 1;
                },
            });
            engine.RegisterEncryptedStore({
                storeName: 'FailingStore',
                encryptionKeyId: TEST_KEY_ID,
                rotate: async () => {
                    throw new Error('downstream store write failed');
                },
            });

            const activeKey = { ID: TEST_KEY_ID, KeyVersion: '1', KeyLookupValue: 'MJ_ROTATION_TEST_KEY', Status: 'Active', Save: vi.fn().mockResolvedValue(true) };
            providerBase.RunView.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Encryption Keys') return { Success: true, Results: [activeKey] };
                return { Success: true, Results: [] };
            });

            const rollbackRes = await action.Run({
                Params: [
                    { Name: 'EncryptionKeyID', Value: TEST_KEY_ID, Type: 'Input' as const },
                    { Name: 'NewKeyLookupValue', Value: 'MJ_ROTATION_TEST_KEY_V2', Type: 'Input' as const },
                ],
                Provider: providerBase as never,
            } as never);
            expect(rollbackRes.Success).toBe(false);
            expect(preservedOther).toBe(otherKeyCiphertext);
            expect(engine.ParseEncryptedValue(rotatedTarget).keyVersion).toBe('2');
            expect(providerBase.BeginTransaction).toHaveBeenCalledTimes(1);
            expect(providerBase.RollbackTransaction).toHaveBeenCalledTimes(1);
            expect(providerBase.CommitTransaction).not.toHaveBeenCalled();
            expect(activeKey.Status).toBe('Active');
            expect(activeKey.KeyVersion).toBe('1');
        });
    });
});
