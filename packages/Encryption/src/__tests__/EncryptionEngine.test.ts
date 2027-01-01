import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as crypto from 'crypto';

// Shared singleton store used by both BaseSingleton and FakeEncryptionEngineBase
const singletonStore: Record<string, unknown> = {};

// Mock all external MJ dependencies
vi.mock('@memberjunction/global', () => {
    const ENCRYPTION_MARKER = '$ENC$';
    const ENCRYPTED_SENTINEL = '[!ENCRYPTED$]';

    // Minimal BaseSingleton that EncryptionEngine extends
    class BaseSingleton<T> {
        protected static getInstance<T>(this: new () => T): T {
            const key = this.name;
            if (!singletonStore[key]) {
                singletonStore[key] = new this();
            }
            return singletonStore[key] as T;
        }
    }

    return {
        ENCRYPTION_MARKER,
        ENCRYPTED_SENTINEL,
        NormalizeUUID: (id: string) => id.toUpperCase(),
        BaseSingleton,
        IsValueEncrypted: (value: string | null | undefined, marker?: string): boolean => {
            if (!value || typeof value !== 'string') return false;
            if (value === ENCRYPTED_SENTINEL) return true;
            return value.startsWith(marker || ENCRYPTION_MARKER);
        },
        RegisterClass: () => (target: Function) => target,
        MJGlobal: {
            Instance: {
                ClassFactory: {
                    CreateInstance: vi.fn()
                }
            }
        }
    };
});

vi.mock('@memberjunction/core', () => ({
    IMetadataProvider: {},
    LogError: vi.fn(),
    LogErrorEx: vi.fn(),
    WithoutDiagnosticCapture: (fn: () => void) => fn(),
    UserInfo: class {},
    RegisterForStartup: () => (target: Function) => target
}));

vi.mock('@memberjunction/core-entities', () => {
    // Standalone fake that EncryptionEngine accesses via .Instance
    class FakeEncryptionEngineBase {
        static _singleton: FakeEncryptionEngineBase | null = null;
        _loaded = false;

        static get Instance(): FakeEncryptionEngineBase {
            if (!FakeEncryptionEngineBase._singleton) {
                FakeEncryptionEngineBase._singleton = new FakeEncryptionEngineBase();
            }
            return FakeEncryptionEngineBase._singleton;
        }

        get Loaded() { return this._loaded; }

        async Config() {
            this._loaded = true;
        }

        async RefreshAllItems() {}

        GetKeyConfiguration(_keyId: string): Record<string, unknown> | undefined {
            return undefined; // Default - tests will override
        }

        // Delegated property stubs
        get EncryptionKeys() { return []; }
        get ActiveEncryptionKeys() { return []; }
        get EncryptionAlgorithms() { return []; }
        get ActiveEncryptionAlgorithms() { return []; }
        get EncryptionKeySources() { return []; }
        get ActiveEncryptionKeySources() { return []; }
        GetKeyByID() { return undefined; }
        GetKeyByName() { return undefined; }
        GetAlgorithmByID() { return undefined; }
        GetAlgorithmByName() { return undefined; }
        GetKeySourceByID() { return undefined; }
        GetKeySourceByDriverClass() { return undefined; }
        ValidateKey() { return { isValid: true }; }
        GetKeyMarker() { return '$ENC$'; }
    }

    return {
        EncryptionEngineBase: FakeEncryptionEngineBase,
        MJEncryptionKeyEntity: class {},
        MJEncryptionAlgorithmEntity: class {},
        MJEncryptionKeySourceEntity: class {}
    };
});

import { EncryptionEngine } from '../EncryptionEngine';
import { MJGlobal } from '@memberjunction/global';

describe('EncryptionEngine', () => {
    let engine: EncryptionEngine;

    beforeEach(() => {
        engine = EncryptionEngine.Instance;
        engine.ClearCaches();
    });

    describe('Instance', () => {
        it('should return a singleton instance', () => {
            const instance1 = EncryptionEngine.Instance;
            const instance2 = EncryptionEngine.Instance;
            expect(instance1).toBe(instance2);
        });

        it('should be an instance of EncryptionEngine', () => {
            expect(EncryptionEngine.Instance).toBeInstanceOf(EncryptionEngine);
        });
    });

    describe('IsEncrypted', () => {
        it('should return true for value starting with $ENC$', () => {
            expect(engine.IsEncrypted('$ENC$key-id$AES-256-GCM$iv$ciphertext$tag')).toBe(true);
        });

        it('should return false for plain text', () => {
            expect(engine.IsEncrypted('hello world')).toBe(false);
        });

        it('should return false for null', () => {
            expect(engine.IsEncrypted(null)).toBe(false);
        });

        it('should return false for undefined', () => {
            expect(engine.IsEncrypted(undefined)).toBe(false);
        });

        it('should return false for empty string', () => {
            expect(engine.IsEncrypted('')).toBe(false);
        });

        it('should return false for number', () => {
            expect(engine.IsEncrypted(42)).toBe(false);
        });

        it('should return true for encrypted sentinel', () => {
            expect(engine.IsEncrypted('[!ENCRYPTED$]')).toBe(true);
        });

        it('should check custom marker when provided', () => {
            expect(engine.IsEncrypted('$CUSTOM$data', '$CUSTOM$')).toBe(true);
            expect(engine.IsEncrypted('$ENC$data', '$CUSTOM$')).toBe(false);
        });
    });

    describe('ParseEncryptedValue', () => {
        it('should parse a valid encrypted value with auth tag (GCM)', () => {
            const value = '$ENC$550e8400-e29b-41d4-a716-446655440000$AES-256-GCM$aXZkYXRh$Y2lwaGVydGV4dA==$YXV0aHRhZw==';
            const parts = engine.ParseEncryptedValue(value);

            expect(parts.marker).toBe('$ENC$');
            expect(parts.keyId).toBe('550e8400-e29b-41d4-a716-446655440000');
            expect(parts.algorithm).toBe('AES-256-GCM');
            expect(parts.iv).toBe('aXZkYXRh');
            expect(parts.ciphertext).toBe('Y2lwaGVydGV4dA==');
            expect(parts.authTag).toBe('YXV0aHRhZw==');
        });

        it('should parse a valid encrypted value without auth tag (CBC)', () => {
            const value = '$ENC$550e8400-e29b-41d4-a716-446655440000$AES-256-CBC$aXZkYXRh$Y2lwaGVydGV4dA==';
            const parts = engine.ParseEncryptedValue(value);

            expect(parts.marker).toBe('$ENC$');
            expect(parts.keyId).toBe('550e8400-e29b-41d4-a716-446655440000');
            expect(parts.algorithm).toBe('AES-256-CBC');
            expect(parts.iv).toBe('aXZkYXRh');
            expect(parts.ciphertext).toBe('Y2lwaGVydGV4dA==');
            expect(parts.authTag).toBeUndefined();
        });

        it('should throw for null input', () => {
            expect(() => engine.ParseEncryptedValue(null as unknown as string)).toThrow(
                'Cannot parse encrypted value'
            );
        });

        it('should throw for empty string', () => {
            expect(() => engine.ParseEncryptedValue('')).toThrow(
                'Cannot parse encrypted value'
            );
        });

        it('should throw for non-string input', () => {
            expect(() => engine.ParseEncryptedValue(123 as unknown as string)).toThrow(
                'Cannot parse encrypted value'
            );
        });

        it('should throw for too few parts', () => {
            expect(() => engine.ParseEncryptedValue('$ENC$key$alg')).toThrow(
                'Invalid encrypted value format'
            );
        });

        it('should throw for invalid marker', () => {
            expect(() => engine.ParseEncryptedValue(
                '$BAD$550e8400-e29b-41d4-a716-446655440000$AES-256-GCM$iv$ct'
            )).toThrow('Invalid encryption marker');
        });

        it('should throw for invalid key ID (not a UUID)', () => {
            expect(() => engine.ParseEncryptedValue(
                '$ENC$not-a-uuid$AES-256-GCM$iv$ct'
            )).toThrow('Invalid key ID');
        });

        it('should throw for completely random string', () => {
            expect(() => engine.ParseEncryptedValue('random-text')).toThrow();
        });
    });

    describe('Encrypt', () => {
        it('should return null as-is', async () => {
            const result = await engine.Encrypt(null as unknown as string, 'any-key-id');
            expect(result).toBeNull();
        });

        it('should return undefined as-is', async () => {
            const result = await engine.Encrypt(undefined as unknown as string, 'any-key-id');
            expect(result).toBeUndefined();
        });

        it('should throw for invalid key ID (empty)', async () => {
            await expect(engine.Encrypt('plaintext', '')).rejects.toThrow(
                'Invalid encryption key ID'
            );
        });

        it('should throw for invalid key ID (not a UUID)', async () => {
            await expect(engine.Encrypt('plaintext', 'not-a-uuid')).rejects.toThrow(
                'Invalid encryption key ID'
            );
        });

        it('should throw for null key ID', async () => {
            await expect(engine.Encrypt('plaintext', null as unknown as string)).rejects.toThrow(
                'Invalid encryption key ID'
            );
        });
    });

    describe('Decrypt', () => {
        it('should return non-encrypted value as-is', async () => {
            const result = await engine.Decrypt('plain text');
            expect(result).toBe('plain text');
        });

        it('should return empty string as-is', async () => {
            const result = await engine.Decrypt('');
            expect(result).toBe('');
        });
    });

    describe('ClearCaches', () => {
        it('should not throw', () => {
            expect(() => engine.ClearCaches()).not.toThrow();
        });

        it('should be callable multiple times', () => {
            engine.ClearCaches();
            engine.ClearCaches();
            // No error means success
        });
    });

    describe('EncryptWithLookup', () => {
        it('should return null as-is', async () => {
            const result = await engine.EncryptWithLookup(
                null as unknown as string,
                'key-id',
                'lookup'
            );
            expect(result).toBeNull();
        });

        it('should return undefined as-is', async () => {
            const result = await engine.EncryptWithLookup(
                undefined as unknown as string,
                'key-id',
                'lookup'
            );
            expect(result).toBeUndefined();
        });
    });

    describe('ValidateKeyMaterial', () => {
        it('should throw for empty lookup value', async () => {
            await expect(engine.ValidateKeyMaterial('', 'key-id')).rejects.toThrow(
                'Invalid lookup value'
            );
        });

        it('should throw for null lookup value', async () => {
            await expect(engine.ValidateKeyMaterial(
                null as unknown as string,
                'key-id'
            )).rejects.toThrow('Invalid lookup value');
        });

        it('should throw for non-string lookup value', async () => {
            await expect(engine.ValidateKeyMaterial(
                123 as unknown as string,
                'key-id'
            )).rejects.toThrow('Invalid lookup value');
        });
    });

    describe('ValidateAllKeys', () => {
        it('should return empty array when no active keys exist', async () => {
            vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);
            vi.spyOn(engine, 'ActiveEncryptionKeys', 'get').mockReturnValue([]);

            const results = await engine.ValidateAllKeys();
            expect(results).toEqual([]);
        });

        it('should delegate validation to the key source provider', async () => {
            const mockValidateKeyAccessibility = vi.fn().mockResolvedValue({ IsAccessible: true });
            const mockSource = {
                ValidateKeyAccessibility: mockValidateKeyAccessibility,
                Initialize: vi.fn(),
                ValidateConfiguration: vi.fn().mockReturnValue(true),
                SourceName: 'Mock Source'
            };

            vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);
            vi.spyOn(engine, 'ActiveEncryptionKeys', 'get').mockReturnValue([
                { ID: 'key-1', Name: 'Test Key', KeyLookupValue: 'MY_KEY', IsActive: true } as Record<string, unknown>
            ] as never);

            vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
                keyId: 'key-1',
                keyVersion: '1',
                marker: '$ENC$',
                algorithm: { name: 'AES-256-GCM', keyLengthBits: 256 },
                source: { driverClass: 'MockSource', lookupValue: 'MY_KEY' }
            });

            vi.spyOn(engine as Record<string, Function>, 'getOrCreateKeySource' as string).mockResolvedValue(mockSource);

            const results = await engine.ValidateAllKeys();
            expect(results).toHaveLength(1);
            expect(results[0].IsAccessible).toBe(true);
            expect(results[0].KeyName).toBe('Test Key');

            // Verify the provider's ValidateKeyAccessibility was called with correct params
            expect(mockValidateKeyAccessibility).toHaveBeenCalledWith('MY_KEY', '1', 32);
        });

        it('redacts provider details on validation failure', async () => {
            const mockSource = {
                ValidateKeyAccessibility: vi.fn().mockResolvedValue({
                    IsAccessible: false,
                    Error: 'Environment variable "MY_KEY" is not set. Set it with: export MY_KEY=$(openssl rand -base64 32)'
                }),
                Initialize: vi.fn(),
                ValidateConfiguration: vi.fn().mockReturnValue(true),
                SourceName: 'Mock Source'
            };

            vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);
            vi.spyOn(engine, 'ActiveEncryptionKeys', 'get').mockReturnValue([
                { ID: 'key-1', Name: 'Test Key', KeyLookupValue: 'MY_KEY', IsActive: true } as Record<string, unknown>
            ] as never);
            vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
                keyId: 'key-1', keyVersion: '1', marker: '$ENC$',
                algorithm: { name: 'AES-256-GCM', keyLengthBits: 256 },
                source: { driverClass: 'MockSource', lookupValue: 'MY_KEY' }
            });
            vi.spyOn(engine as Record<string, Function>, 'getOrCreateKeySource' as string).mockResolvedValue(mockSource);

            const results = await engine.ValidateAllKeys();
            expect(results[0].IsAccessible).toBe(false);
            expect(results[0].Error).toBe('Encryption key unavailable — contact administrator');
        });

        it('should handle buildKeyConfiguration errors gracefully', async () => {
            vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);
            vi.spyOn(engine, 'ActiveEncryptionKeys', 'get').mockReturnValue([
                { ID: 'bad-key', Name: 'Bad Key', KeyLookupValue: 'X', IsActive: true } as Record<string, unknown>
            ] as never);
            vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockImplementation(() => {
                throw new Error('Encryption key not found: bad-key');
            });

            const results = await engine.ValidateAllKeys();
            expect(results[0].IsAccessible).toBe(false);
            expect(results[0].Error).toBe('Encryption key unavailable — contact administrator');
        });

        it('engine should never receive key material during validation', async () => {
            const mockSource = {
                ValidateKeyAccessibility: vi.fn().mockResolvedValue({ IsAccessible: true }),
                // GetKey should NOT be called by ValidateAllKeys
                GetKey: vi.fn().mockRejectedValue(new Error('GetKey should not be called during validation')),
                Initialize: vi.fn(),
                ValidateConfiguration: vi.fn().mockReturnValue(true),
                SourceName: 'Mock Source'
            };

            vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);
            vi.spyOn(engine, 'ActiveEncryptionKeys', 'get').mockReturnValue([
                { ID: 'key-1', Name: 'Test Key', KeyLookupValue: 'MY_KEY', IsActive: true } as Record<string, unknown>
            ] as never);
            vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
                keyId: 'key-1', keyVersion: '1', marker: '$ENC$',
                algorithm: { name: 'AES-256-GCM', keyLengthBits: 256 },
                source: { driverClass: 'MockSource', lookupValue: 'MY_KEY' }
            });
            vi.spyOn(engine as Record<string, Function>, 'getOrCreateKeySource' as string).mockResolvedValue(mockSource);

            const results = await engine.ValidateAllKeys();
            expect(results[0].IsAccessible).toBe(true);

            // Verify GetKey was never called — engine should not touch key material
            expect(mockSource.GetKey).not.toHaveBeenCalled();

            // Verify ValidateKeyAccessibility was called instead
            expect(mockSource.ValidateKeyAccessibility).toHaveBeenCalledOnce();
        });
    });
});

describe('EncryptionStartupValidator - BaseSingleton pattern', () => {
    it('should use BaseSingleton (not manual static _instance)', async () => {
        // Import the module to verify it compiles with BaseSingleton
        const mod = await import('../EncryptionStartupValidator');
        const ValidatorClass = mod.EncryptionStartupValidator;

        // The Instance static getter should exist
        expect(typeof ValidatorClass.Instance).not.toBe('undefined');

        // Singleton should return the same instance
        const a = ValidatorClass.Instance;
        const b = ValidatorClass.Instance;
        expect(a).toBe(b);
    });
});

describe('EncryptionEngine - buffer zeroing security', () => {
    let engine: EncryptionEngine;

    beforeEach(() => {
        engine = EncryptionEngine.Instance;
    });

    it('ClearCaches should zero all cached key material buffers', () => {
        // Access private cache via bracket notation for testing
        const cache = (engine as Record<string, unknown>)['_keyMaterialCache'] as Map<string, { value: Buffer; expiry: Date }>;

        // Simulate cached key material
        const keyBuf1 = Buffer.from('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'utf8');
        const keyBuf2 = Buffer.from('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'utf8');
        cache.set('key1:1', { value: keyBuf1, expiry: new Date(Date.now() + 60000) });
        cache.set('key2:1', { value: keyBuf2, expiry: new Date(Date.now() + 60000) });

        // Verify buffers have non-zero content before clearing
        expect(keyBuf1[0]).not.toBe(0);
        expect(keyBuf2[0]).not.toBe(0);

        engine.ClearCaches();

        // Buffers should now be zeroed
        expect(keyBuf1.every(b => b === 0)).toBe(true);
        expect(keyBuf2.every(b => b === 0)).toBe(true);

        // Cache should be empty
        expect(cache.size).toBe(0);
    });

    it('ClearAllCaches should zero all cached key material buffers', async () => {
        const cache = (engine as Record<string, unknown>)['_keyMaterialCache'] as Map<string, { value: Buffer; expiry: Date }>;

        const keyBuf = Buffer.from('cccccccccccccccccccccccccccccccccc', 'utf8');
        cache.set('key3:1', { value: keyBuf, expiry: new Date(Date.now() + 60000) });

        await engine.ClearAllCaches();

        expect(keyBuf.every(b => b === 0)).toBe(true);
        expect(cache.size).toBe(0);
    });

    it('getKeyMaterial should zero stale buffer when replacing cache entry', async () => {
        const staleBuf = Buffer.alloc(32, 0xAA);
        const freshBuf = Buffer.alloc(32, 0xBB);

        // Set up a stale cache entry (expired)
        const cache = (engine as Record<string, unknown>)['_keyMaterialCache'] as Map<string, { value: Buffer; expiry: Date }>;
        cache.set('key-stale:1', { value: staleBuf, expiry: new Date(Date.now() - 1000) }); // already expired

        // Mock the internal methods so getKeyMaterial fetches a new key
        vi.spyOn(engine as Record<string, Function>, 'getOrCreateKeySource' as string).mockResolvedValue({
            GetKey: vi.fn().mockResolvedValue(freshBuf),
            Initialize: vi.fn(),
            ValidateConfiguration: vi.fn().mockReturnValue(true),
        });

        const config = {
            keyId: 'key-stale',
            keyVersion: '1',
            marker: '$ENC$',
            algorithm: { name: 'AES-256-GCM', nodeCryptoName: 'aes-256-gcm', keyLengthBits: 256, ivLengthBytes: 12, isAEAD: true },
            source: { driverClass: 'MockSource', lookupValue: 'MY_KEY' }
        };

        // Call the private getKeyMaterial
        const getKeyMaterial = (engine as Record<string, Function>)['getKeyMaterial'].bind(engine);
        await getKeyMaterial(config);

        // The stale buffer should be zeroed
        expect(staleBuf.every(b => b === 0)).toBe(true);
    });
});

describe('EncryptionEngine - end-to-end encrypt/decrypt', () => {
    /**
     * This test suite exercises the actual crypto operations (performEncryption/performDecryption)
     * by setting up the engine with a mock key source and key configuration.
     */
    it('should successfully encrypt and decrypt with AES-256-GCM', async () => {
        const keyMaterial = crypto.randomBytes(32);
        const keyId = '550e8400-e29b-41d4-a716-446655440000';

        const engine = EncryptionEngine.Instance;

        // Mock the internal methods via prototype
        const buildKeyConfigSpy = vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
            keyId,
            keyVersion: '1',
            marker: '$ENC$',
            algorithm: {
                name: 'AES-256-GCM',
                nodeCryptoName: 'aes-256-gcm',
                keyLengthBits: 256,
                ivLengthBytes: 12,
                isAEAD: true
            },
            source: {
                driverClass: 'EnvVarKeySource',
                lookupValue: 'TEST_KEY'
            }
        });

        const getKeyMaterialSpy = vi.spyOn(engine as Record<string, Function>, 'getKeyMaterial' as string).mockResolvedValue(keyMaterial);

        const ensureConfiguredSpy = vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);

        // Encrypt
        const plaintext = 'Hello, MemberJunction!';
        const encrypted = await engine.Encrypt(plaintext, keyId);

        // Verify encrypted format
        expect(encrypted).toMatch(/^\$ENC\$/);
        expect(encrypted).toContain(keyId);
        expect(encrypted).toContain('AES-256-GCM');

        // Decrypt
        const decrypted = await engine.Decrypt(encrypted);
        expect(decrypted).toBe(plaintext);

        // Cleanup
        buildKeyConfigSpy.mockRestore();
        getKeyMaterialSpy.mockRestore();
        ensureConfiguredSpy.mockRestore();
    });

    it('should successfully encrypt and decrypt with AES-256-CBC', async () => {
        const keyMaterial = crypto.randomBytes(32);
        const keyId = '660e8400-e29b-41d4-a716-446655440000';

        const engine = EncryptionEngine.Instance;

        vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
            keyId,
            keyVersion: '1',
            marker: '$ENC$',
            algorithm: {
                name: 'AES-256-CBC',
                nodeCryptoName: 'aes-256-cbc',
                keyLengthBits: 256,
                ivLengthBytes: 16,
                isAEAD: false
            },
            source: {
                driverClass: 'EnvVarKeySource',
                lookupValue: 'TEST_KEY'
            }
        });

        vi.spyOn(engine as Record<string, Function>, 'getKeyMaterial' as string).mockResolvedValue(keyMaterial);
        vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);

        const plaintext = 'Sensitive data for CBC test';
        const encrypted = await engine.Encrypt(plaintext, keyId);

        expect(encrypted).toMatch(/^\$ENC\$/);
        expect(encrypted).toContain('AES-256-CBC');

        const decrypted = await engine.Decrypt(encrypted);
        expect(decrypted).toBe(plaintext);
    });

    it('should produce different ciphertexts for same plaintext (random IV)', async () => {
        const keyMaterial = crypto.randomBytes(32);
        const keyId = '550e8400-e29b-41d4-a716-446655440000';

        const engine = EncryptionEngine.Instance;

        vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
            keyId,
            keyVersion: '1',
            marker: '$ENC$',
            algorithm: {
                name: 'AES-256-GCM',
                nodeCryptoName: 'aes-256-gcm',
                keyLengthBits: 256,
                ivLengthBytes: 12,
                isAEAD: true
            },
            source: {
                driverClass: 'EnvVarKeySource',
                lookupValue: 'TEST_KEY'
            }
        });

        vi.spyOn(engine as Record<string, Function>, 'getKeyMaterial' as string).mockResolvedValue(keyMaterial);
        vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);

        const plaintext = 'Same data encrypted twice';
        const encrypted1 = await engine.Encrypt(plaintext, keyId);
        const encrypted2 = await engine.Encrypt(plaintext, keyId);

        // Should be different due to random IV
        expect(encrypted1).not.toBe(encrypted2);

        // But both should decrypt to the same value
        const decrypted1 = await engine.Decrypt(encrypted1);
        const decrypted2 = await engine.Decrypt(encrypted2);
        expect(decrypted1).toBe(plaintext);
        expect(decrypted2).toBe(plaintext);
    });

    it('should fail to decrypt with wrong key', async () => {
        const keyMaterial = crypto.randomBytes(32);
        const wrongKeyMaterial = crypto.randomBytes(32);
        const keyId = '550e8400-e29b-41d4-a716-446655440000';

        const engine = EncryptionEngine.Instance;

        vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
            keyId,
            keyVersion: '1',
            marker: '$ENC$',
            algorithm: {
                name: 'AES-256-GCM',
                nodeCryptoName: 'aes-256-gcm',
                keyLengthBits: 256,
                ivLengthBytes: 12,
                isAEAD: true
            },
            source: {
                driverClass: 'EnvVarKeySource',
                lookupValue: 'TEST_KEY'
            }
        });

        const getKeyMock = vi.spyOn(engine as Record<string, Function>, 'getKeyMaterial' as string);
        vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);

        // Encrypt with correct key
        getKeyMock.mockResolvedValue(keyMaterial);
        const encrypted = await engine.Encrypt('secret data', keyId);

        // Try to decrypt with wrong key
        getKeyMock.mockResolvedValue(wrongKeyMaterial);
        await expect(engine.Decrypt(encrypted)).rejects.toThrow('Decryption failed');
    });

    it('should handle empty string plaintext', async () => {
        const keyMaterial = crypto.randomBytes(32);
        const keyId = '550e8400-e29b-41d4-a716-446655440000';

        const engine = EncryptionEngine.Instance;

        vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
            keyId,
            keyVersion: '1',
            marker: '$ENC$',
            algorithm: {
                name: 'AES-256-GCM',
                nodeCryptoName: 'aes-256-gcm',
                keyLengthBits: 256,
                ivLengthBytes: 12,
                isAEAD: true
            },
            source: {
                driverClass: 'EnvVarKeySource',
                lookupValue: 'TEST_KEY'
            }
        });

        vi.spyOn(engine as Record<string, Function>, 'getKeyMaterial' as string).mockResolvedValue(keyMaterial);
        vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);

        // Empty string can be encrypted successfully
        const encrypted = await engine.Encrypt('', keyId);
        expect(encrypted).toMatch(/^\$ENC\$/);
        expect(encrypted).toContain(keyId);

        // Positional parsing preserves empty GCM ciphertext segments so empty-string
        // plaintext round-trips cleanly without misidentifying the auth tag.
        const decrypted = await engine.Decrypt(encrypted);
        expect(decrypted).toBe('');
    });

    it('should handle Buffer input for plaintext', async () => {
        const keyMaterial = crypto.randomBytes(32);
        const keyId = '550e8400-e29b-41d4-a716-446655440000';

        const engine = EncryptionEngine.Instance;

        vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
            keyId,
            keyVersion: '1',
            marker: '$ENC$',
            algorithm: {
                name: 'AES-256-GCM',
                nodeCryptoName: 'aes-256-gcm',
                keyLengthBits: 256,
                ivLengthBytes: 12,
                isAEAD: true
            },
            source: {
                driverClass: 'EnvVarKeySource',
                lookupValue: 'TEST_KEY'
            }
        });

        vi.spyOn(engine as Record<string, Function>, 'getKeyMaterial' as string).mockResolvedValue(keyMaterial);
        vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);

        const plaintext = Buffer.from('Buffer input test', 'utf8');
        const encrypted = await engine.Encrypt(plaintext, keyId);
        expect(encrypted).toMatch(/^\$ENC\$/);

        const decrypted = await engine.Decrypt(encrypted);
        expect(decrypted).toBe('Buffer input test');
    });

    it('should handle unicode plaintext', async () => {
        const keyMaterial = crypto.randomBytes(32);
        const keyId = '550e8400-e29b-41d4-a716-446655440000';

        const engine = EncryptionEngine.Instance;

        vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string).mockReturnValue({
            keyId,
            keyVersion: '1',
            marker: '$ENC$',
            algorithm: {
                name: 'AES-256-GCM',
                nodeCryptoName: 'aes-256-gcm',
                keyLengthBits: 256,
                ivLengthBytes: 12,
                isAEAD: true
            },
            source: {
                driverClass: 'EnvVarKeySource',
                lookupValue: 'TEST_KEY'
            }
        });

        vi.spyOn(engine as Record<string, Function>, 'getKeyMaterial' as string).mockResolvedValue(keyMaterial);
        vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);

        const plaintext = 'Hello World! Special chars: @#$%^& and accents: cafe\u0301';
        const encrypted = await engine.Encrypt(plaintext, keyId);
        const decrypted = await engine.Decrypt(encrypted);
        expect(decrypted).toBe(plaintext);
    });
});

describe('EncryptionEngine - security fixes', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('fails closed and does not cache a key source with invalid configuration', async () => {
        const engine = EncryptionEngine.Instance;
        const source = {
            Initialize: vi.fn().mockResolvedValue(undefined),
            ValidateConfiguration: vi.fn().mockReturnValue(false),
            Dispose: vi.fn().mockResolvedValue(undefined)
        };
        const createInstanceSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance');
        createInstanceSpy.mockReturnValue(source as never);
        const privateEngine = engine as unknown as {
            getOrCreateKeySource: (driverClass: string) => Promise<unknown>
        };

        await expect(privateEngine.getOrCreateKeySource('InvalidConfigTestSource')).rejects.toThrow(
            /configuration validation failed/
        );
        expect(source.Dispose).toHaveBeenCalledTimes(1);

        await expect(privateEngine.getOrCreateKeySource('InvalidConfigTestSource')).rejects.toThrow(
            /configuration validation failed/
        );
        expect(createInstanceSpy).toHaveBeenCalledTimes(2);
    });

    it('round-trips custom markers and rejects a marker/key configuration mismatch', async () => {
        const keyMaterial = crypto.randomBytes(32);
        const keyId = '550e8400-e29b-41d4-a716-446655440000';
        const engine = EncryptionEngine.Instance;
        const keyConfig = {
            keyId,
            keyVersion: '1',
            marker: '$CUSTOM$',
            algorithm: {
                name: 'AES-256-GCM',
                nodeCryptoName: 'aes-256-gcm',
                keyLengthBits: 256,
                ivLengthBytes: 12,
                isAEAD: true
            },
            source: {
                driverClass: 'EnvVarKeySource',
                lookupValue: 'TEST_KEY'
            }
        };
        const buildKeyConfigSpy = vi.spyOn(engine as Record<string, Function>, 'buildKeyConfiguration' as string)
            .mockReturnValue(keyConfig);
        vi.spyOn(engine as Record<string, Function>, 'getKeyMaterial' as string).mockResolvedValue(keyMaterial);
        vi.spyOn(engine as Record<string, Function>, 'ensureConfigured' as string).mockResolvedValue(undefined);
        vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(engine, 'EncryptionKeys', 'get').mockReturnValue([
            { ID: keyId, Marker: '$CUSTOM$' }
        ] as never);

        const plaintext = 'custom marker plaintext';
        const encrypted = await engine.Encrypt(plaintext, keyId);
        expect(encrypted.startsWith('$CUSTOM$')).toBe(true);
        expect(await engine.Decrypt(encrypted)).toBe(plaintext);
        expect(engine.ParseEncryptedValue(encrypted).marker).toBe('$CUSTOM$');

        buildKeyConfigSpy.mockReturnValue({ ...keyConfig, marker: '$OTHER$' });
        await expect(engine.Decrypt(encrypted)).rejects.toThrow('Encryption marker mismatch');
    });
});

describe('EncryptionEngine.ValidateKeyForWrite with an environment-variable key', () => {
    const KEY_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    const ENV_NAME = 'MJ_TEST_VALIDATE_FOR_WRITE_KEY';
    let engine: EncryptionEngine;

    beforeEach(async () => {
        const { EnvVarKeySource } = await import('../providers/EnvVarKeySource');
        const { EncryptionEngineBase } = await import('@memberjunction/core-entities');
        engine = EncryptionEngine.Instance;
        engine.ClearCaches();
        (engine as unknown as { _keySourceCache: Map<string, unknown> })._keySourceCache.clear();
        process.env[ENV_NAME] = crypto.randomBytes(32).toString('base64');
        vi.spyOn(EncryptionEngineBase.Instance, 'GetKeyConfiguration').mockReturnValue({
            key: { ID: KEY_ID, Name: 'Env Key', Status: 'Active', IsActive: true, KeyVersion: '1', KeyLookupValue: ENV_NAME, Marker: null },
            algorithm: { Name: 'AES-256-GCM', NodeCryptoName: 'aes-256-gcm', KeyLengthBits: 256, IVLengthBytes: 12, IsAEAD: true, IsActive: true },
            source: { Name: 'Environment Variable', DriverClass: 'EnvVarKeySource', IsActive: true },
        } as never);
        vi.mocked(MJGlobal.Instance.ClassFactory.CreateInstance).mockImplementation(() => new EnvVarKeySource() as never);
    });

    afterEach(() => {
        delete process.env[ENV_NAME];
        vi.restoreAllMocks();
    });

    it("loads the key material from the environment variable the key's KeyLookupValue names", async () => {
        await expect(engine.ValidateKeyForWrite(KEY_ID)).resolves.toBeUndefined();
    });

    it('rejects when that environment variable is not set', async () => {
        delete process.env[ENV_NAME];
        await expect(engine.ValidateKeyForWrite(KEY_ID)).rejects.toThrow();
    });

    it('cannot resolve an environment-variable key by its ID used as a lookup value', async () => {
        await expect(engine.ValidateKeyMaterial(KEY_ID, KEY_ID)).rejects.toThrow();
    });
});
