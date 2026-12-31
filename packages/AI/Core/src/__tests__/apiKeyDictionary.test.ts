import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AIAPIKeys, AICredentialScope, CredentialScopeAllows, FormatCredentialValuesForAIDriver, GetAIAPIKey, GetAIAPIKeyGlobal, MakeAIAPIKeyResolver } from '../generic/apiKeyDictionary';
import { MJGlobal } from '@memberjunction/global';

describe('AIAPIKeys', () => {
    let originalEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
        originalEnv = { ...process.env };
        // Clear the cached API keys between tests
        (AIAPIKeys as Record<string, Record<string, string>>)['_cachedAPIKeys'] = {};
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    describe('GetAPIKey', () => {
        it('should find API key from environment variable', () => {
            process.env['AI_VENDOR_API_KEY__OPENAILLM'] = 'sk-test-key';
            const keys = new AIAPIKeys();

            const result = keys.GetAPIKey('OpenAILLM');

            expect(result).toBe('sk-test-key');
        });

        it('should normalize key to uppercase for lookup', () => {
            process.env['AI_VENDOR_API_KEY__OPENAILLM'] = 'sk-test-key';
            const keys = new AIAPIKeys();

            const result = keys.GetAPIKey('openaillm');

            expect(result).toBe('sk-test-key');
        });

        it('should return undefined for missing API key', () => {
            const keys = new AIAPIKeys();

            const result = keys.GetAPIKey('NonExistentDriver');

            expect(result).toBeUndefined();
        });

        it('should cache API key after first lookup', () => {
            process.env['AI_VENDOR_API_KEY__TESTDRIVER'] = 'cached-key';
            const keys = new AIAPIKeys();

            // First call: reads from env
            const first = keys.GetAPIKey('TestDriver');
            // Remove env variable
            delete process.env['AI_VENDOR_API_KEY__TESTDRIVER'];
            // Second call: should return cached value
            const second = keys.GetAPIKey('TestDriver');

            expect(first).toBe('cached-key');
            expect(second).toBe('cached-key');
        });

        it('should handle case-insensitive environment variable names', () => {
            process.env['ai_vendor_api_key__mydriver'] = 'case-insensitive-key';
            const keys = new AIAPIKeys();

            const result = keys.GetAPIKey('MyDriver');

            expect(result).toBe('case-insensitive-key');
        });
    });
});

describe('GetAIAPIKey', () => {
    beforeEach(() => {
        (AIAPIKeys as Record<string, Record<string, string>>)['_cachedAPIKeys'] = {};
    });

    it('should use local API key when provided and matching', () => {
        const localKeys = [{ driverClass: 'OpenAILLM', apiKey: 'local-key' }];

        const result = GetAIAPIKey('OpenAILLM', localKeys);

        expect(result).toBe('local-key');
    });

    it('should fall back to global API key when no local match', () => {
        // Mock MJGlobal.Instance.ClassFactory.CreateInstance
        const mockApiKeys = new AIAPIKeys();
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(mockApiKeys);
        vi.spyOn(mockApiKeys, 'GetAPIKey').mockReturnValue('global-key');

        const localKeys = [{ driverClass: 'OtherDriver', apiKey: 'other-key' }];
        const result = GetAIAPIKey('OpenAILLM', localKeys);

        expect(result).toBe('global-key');
    });

    it('should use global API key when no local keys provided', () => {
        const mockApiKeys = new AIAPIKeys();
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(mockApiKeys);
        vi.spyOn(mockApiKeys, 'GetAPIKey').mockReturnValue('global-key');

        const result = GetAIAPIKey('OpenAILLM');

        expect(result).toBe('global-key');
    });

    it('should log verbose messages when verbose flag is true', () => {
        const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const localKeys = [{ driverClass: 'OpenAILLM', apiKey: 'local-key' }];

        GetAIAPIKey('OpenAILLM', localKeys, true);

        expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Using local API key'));
        consoleSpy.mockRestore();
    });
});

describe('CredentialScopeAllows', () => {
    it('Any (and an omitted scope) allows every source', () => {
        for (const scope of ['Any', undefined] as const) {
            expect(CredentialScopeAllows(scope, 'Runtime')).toBe(true);
            expect(CredentialScopeAllows(scope, 'PlatformCredential')).toBe(true);
            expect(CredentialScopeAllows(scope, 'Environment')).toBe(true);
        }
    });

    it('RuntimeOnly allows only what the caller supplied', () => {
        expect(CredentialScopeAllows('RuntimeOnly', 'Runtime')).toBe(true);
        expect(CredentialScopeAllows('RuntimeOnly', 'PlatformCredential')).toBe(false);
        expect(CredentialScopeAllows('RuntimeOnly', 'Environment')).toBe(false);
    });

    it('fails closed on a value outside the type — an untyped caller gets an error, not the platform key', () => {
        expect(() => CredentialScopeAllows('runtimeonly' as AICredentialScope, 'Environment')).toThrow(/Unknown AI credential scope/);
    });
});

describe('GetAIAPIKey with a RuntimeOnly credential scope', () => {
    beforeEach(() => {
        (AIAPIKeys as Record<string, Record<string, string>>)['_cachedAPIKeys'] = {};
        process.env['AI_VENDOR_API_KEY__VERTEXLLM'] = 'platform-key';
    });

    afterEach(() => {
        delete process.env['AI_VENDOR_API_KEY__VERTEXLLM'];
    });

    it('still answers with the run key for a driver class the run carries', () => {
        const runKeys = [{ driverClass: 'GeminiLLM', apiKey: 'customer-key' }];
        expect(GetAIAPIKey('GeminiLLM', runKeys, false, 'RuntimeOnly')).toBe('customer-key');
    });

    it('never falls back to the platform key for a driver class the run does not carry', () => {
        // The #601 failover: the org keyed GeminiLLM, failover reached VertexLLM, and the platform paid.
        const runKeys = [{ driverClass: 'GeminiLLM', apiKey: 'customer-key' }];
        expect(GetAIAPIKey('VertexLLM', runKeys, false, 'RuntimeOnly')).toBeUndefined();
    });

    it('has no key at all when the run carries none — a caller that dropped apiKeys fails loudly', () => {
        expect(GetAIAPIKey('VertexLLM', undefined, false, 'RuntimeOnly')).toBeUndefined();
        expect(GetAIAPIKey('VertexLLM', [], false, 'RuntimeOnly')).toBeUndefined();
    });

    it('defaults to Any, which keeps the platform fallback', () => {
        expect(GetAIAPIKey('VertexLLM', [{ driverClass: 'GeminiLLM', apiKey: 'customer-key' }])).toBe('platform-key');
    });

    it('reaches MakeAIAPIKeyResolver too', () => {
        const resolve = MakeAIAPIKeyResolver([{ driverClass: 'GeminiLLM', apiKey: 'customer-key' }], false, 'RuntimeOnly');
        expect(resolve('GeminiLLM')).toBe('customer-key');
        expect(resolve('VertexLLM')).toBeUndefined();
    });
});

describe('GetAIAPIKeyGlobal', () => {
    it('should throw error when class factory cannot create instance', () => {
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(null);

        expect(() => GetAIAPIKeyGlobal('SomeDriver')).toThrow('Could not instantiate AIAPIKeys class');
    });

    it('should delegate to AIAPIKeys instance from ClassFactory', () => {
        const mockApiKeys = new AIAPIKeys();
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(mockApiKeys);
        vi.spyOn(mockApiKeys, 'GetAPIKey').mockReturnValue('factory-key');

        const result = GetAIAPIKeyGlobal('TestDriver');

        expect(result).toBe('factory-key');
    });
});

// ──────────────────────────────────────────────────────────────────────────────
// #3532 — one malformed AI model row must not take out prompt execution.
//
// `AIDriverName.toUpperCase()` threw `Cannot read properties of null (reading 'toUpperCase')` for a
// model row with a null DriverClass, naming neither the row nor the operation. It surfaced as
// ExecuteSimplePrompt being completely unusable.
// ──────────────────────────────────────────────────────────────────────────────

describe('AIAPIKeys.GetAPIKey — a driver name that is missing (#3532)', () => {
    it('returns undefined instead of throwing on null / undefined / empty', () => {
        const keys = new AIAPIKeys();
        // A row with no driver class has no key. That is an answer every caller already handles —
        // they check for a falsy key — and none of them expected this to throw.
        expect(() => keys.GetAPIKey(null as unknown as string)).not.toThrow();
        expect(keys.GetAPIKey(null as unknown as string)).toBeUndefined();
        expect(keys.GetAPIKey(undefined as unknown as string)).toBeUndefined();
        expect(keys.GetAPIKey('')).toBeUndefined();
    });

    it('still resolves a real driver name', () => {
        process.env['AI_VENDOR_API_KEY__TESTDRIVER3532'] = 'sk-test';
        try {
            expect(new AIAPIKeys().GetAPIKey('TestDriver3532')).toBe('sk-test');
        } finally {
            delete process.env['AI_VENDOR_API_KEY__TESTDRIVER3532'];
        }
    });

    it('GetAIAPIKey survives a missing driver name too', () => {
        expect(() => GetAIAPIKey(null as unknown as string)).not.toThrow();
        expect(GetAIAPIKey(null as unknown as string)).toBeUndefined();
    });
});

describe('MakeAIAPIKeyResolver', () => {
    /**
     * A way for a run's keys to reach code that spends them without that code holding the list.
     * Precedence is the one `GetAIAPIKey` already applies, so a caller that swaps a bare
     * `GetAIAPIKey(driverClass)` for a resolver cannot change behaviour by accident.
     */
    let originalEnv: NodeJS.ProcessEnv;
    beforeEach(() => { originalEnv = { ...process.env }; });
    afterEach(() => { process.env = originalEnv; });

    it('prefers the run\'s key for that driver class over the platform\'s', () => {
        process.env['AI_VENDOR_API_KEY__OPENAILLM'] = 'platform-key';
        const resolve = MakeAIAPIKeyResolver([{ driverClass: 'OpenAILLM', apiKey: 'sk-customer' }]);
        expect(resolve('OpenAILLM')).toBe('sk-customer');
    });

    it('falls back to the platform key PER DRIVER CLASS — a run keyed for one vendor still uses ours for another', () => {
        process.env['AI_VENDOR_API_KEY__OPENAIIMAGEGENERATOR'] = 'platform-image-key';
        const resolve = MakeAIAPIKeyResolver([{ driverClass: 'OpenAILLM', apiKey: 'sk-customer' }]);
        expect(resolve('OpenAIImageGenerator')).toBe('platform-image-key');
    });

    it('is exactly the platform lookup when the run has no keys, so no caller special-cases that', () => {
        process.env['AI_VENDOR_API_KEY__OPENAILLM'] = 'platform-key';
        expect(MakeAIAPIKeyResolver()('OpenAILLM')).toBe('platform-key');
        expect(MakeAIAPIKeyResolver([])('OpenAILLM')).toBe('platform-key');
    });

    it('answers undefined — never an empty string — when neither source has a key', () => {
        // Callers branch on falsiness to skip a vendor; '' and undefined must not diverge.
        delete process.env['AI_VENDOR_API_KEY__NOSUCHDRIVER'];
        expect(MakeAIAPIKeyResolver([])('NoSuchDriver')).toBeUndefined();
    });
});

describe('FormatCredentialValuesForAIDriver', () => {
    it('unwraps a single-field API Key credential to the bare trimmed key string', () => {
        expect(FormatCredentialValuesForAIDriver({ apiKey: 'AIza-test-key' })).toBe('AIza-test-key');
        expect(FormatCredentialValuesForAIDriver({ apiKey: '  sk-trimmed  ' })).toBe('sk-trimmed');
    });

    it('unwraps apiKey when optional companion fields are blank', () => {
        expect(FormatCredentialValuesForAIDriver({ apiKey: 'sk-only', endpoint: '' })).toBe('sk-only');
        expect(FormatCredentialValuesForAIDriver({ apiKey: 'sk-only', endpoint: '   ' })).toBe('sk-only');
    });

    it('preserves JSON serialization for multi-field credentials', () => {
        const apiKeyWithEndpoint = { apiKey: 'sk-1', endpoint: 'https://api.example.com/v1' };
        expect(FormatCredentialValuesForAIDriver(apiKeyWithEndpoint)).toBe(JSON.stringify(apiKeyWithEndpoint));

        const gcp = { project: 'my-proj', location: 'us-central1', serviceAccountJson: '{"type":"service_account"}' };
        expect(FormatCredentialValuesForAIDriver(gcp)).toBe(JSON.stringify(gcp));

        const aws = { accessKeyId: 'AKIA...', secretAccessKey: 'secret', region: 'us-east-1' };
        expect(FormatCredentialValuesForAIDriver(aws)).toBe(JSON.stringify(aws));

        const cloudflare = { apiKey: 'tok', accountId: 'acct-123' };
        expect(FormatCredentialValuesForAIDriver(cloudflare)).toBe(JSON.stringify(cloudflare));
    });

    it('returns an empty string when no non-empty values are present or input is an array', () => {
        expect(FormatCredentialValuesForAIDriver({})).toBe('');
        expect(FormatCredentialValuesForAIDriver({ apiKey: '' })).toBe('');
        expect(FormatCredentialValuesForAIDriver({ apiKey: '   ' })).toBe('');
        expect(FormatCredentialValuesForAIDriver(['sk-1'] as unknown as Record<string, string>)).toBe('');
    });

    it('preserves the JSON envelope when a single apiKey value starts with "{"', () => {
        const jsonLike = { apiKey: '{"foo":"bar"}' };
        expect(FormatCredentialValuesForAIDriver(jsonLike)).toBe(JSON.stringify(jsonLike));

        const malformedBrace = { apiKey: '{not-json' };
        expect(FormatCredentialValuesForAIDriver(malformedBrace)).toBe(JSON.stringify(malformedBrace));
    });
});

describe('OpenAIAudioGenerator API key fallback to OpenAILLM (Smoke Fix #5)', () => {
    let originalEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
        originalEnv = { ...process.env };
        (AIAPIKeys as Record<string, Record<string, string>>)['_cachedAPIKeys'] = {};
        delete process.env['AI_VENDOR_API_KEY__OPENAIAUDIOGENERATOR'];
        delete process.env['AI_VENDOR_API_KEY__OPENAILLM'];
    });

    afterEach(() => {
        process.env = originalEnv;
        (AIAPIKeys as Record<string, Record<string, string>>)['_cachedAPIKeys'] = {};
        vi.restoreAllMocks();
    });

    it('falls back to AI_VENDOR_API_KEY__OPENAILLM when AI_VENDOR_API_KEY__OPENAIAUDIOGENERATOR is unset', () => {
        process.env['AI_VENDOR_API_KEY__OPENAILLM'] = 'sk-openai-shared-key';
        const keys = new AIAPIKeys();

        expect(keys.GetAPIKey('OpenAIAudioGenerator')).toBe('sk-openai-shared-key');
        expect(keys.GetAPIKey('SyntheticUnrelatedTTSDriver')).toBeUndefined();
    });

    it('prefers explicit AI_VENDOR_API_KEY__OPENAIAUDIOGENERATOR over AI_VENDOR_API_KEY__OPENAILLM', () => {
        process.env['AI_VENDOR_API_KEY__OPENAILLM'] = 'sk-openai-llm-key';
        process.env['AI_VENDOR_API_KEY__OPENAIAUDIOGENERATOR'] = 'sk-openai-audio-dedicated';
        const keys = new AIAPIKeys();

        expect(keys.GetAPIKey('OpenAIAudioGenerator')).toBe('sk-openai-audio-dedicated');
    });

    it('resolves runtime OpenAILLM apiKeys entry for OpenAIAudioGenerator even under RuntimeOnly scope, with case-insensitive dedicated precedence (Astra M12)', () => {
        const runKeys = [{ driverClass: 'OpenAILLM', apiKey: 'sk-customer-openai' }];
        expect(GetAIAPIKey('OpenAIAudioGenerator', runKeys, false, 'RuntimeOnly')).toBe('sk-customer-openai');

        const mixedCaseDedicated = [
            { driverClass: 'OPENAIAUDIOGENERATOR', apiKey: 'sk-customer-audio-dedicated' },
            { driverClass: 'OpenAILLM', apiKey: 'sk-customer-openai-shared' },
        ];
        expect(GetAIAPIKey('OpenAIAudioGenerator', mixedCaseDedicated, false, 'RuntimeOnly')).toBe('sk-customer-audio-dedicated');
    });
});
