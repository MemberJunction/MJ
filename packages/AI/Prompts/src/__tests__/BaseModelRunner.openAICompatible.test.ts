/**
 * Verifies BaseModelRunner credential resolution for the metadata-driven `OpenAICompatibleLLM`:
 * 1. `MJ: Credentials` (via PlatformCredentialResolver) takes precedence over env vars.
 * 2. Legacy env fallback uses the vendor's `APIKeyEnvSuffix` (e.g. `AI_VENDOR_API_KEY__SUBQ`).
 * 3. Never leaks `AI_VENDOR_API_KEY__OPENAILLM` or `AI_VENDOR_API_KEY__OPENAICOMPATIBLELLM` to a
 *    third-party vendor — fails closed when neither MJ Credentials nor the vendor's suffix key exists.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AIAPIKeys } from '@memberjunction/ai';
import { AIPromptParams } from '@memberjunction/ai-core-plus';

const platformCredentialMock = vi.hoisted(() => ({
    ResolvePlatformAICredential: vi.fn<() => Promise<string | undefined>>(),
    FindVendorDefaultCredential: vi.fn<() => null>(),
}));

const engineMock = vi.hoisted(() => ({
    Instance: {
        Models: [] as Array<Record<string, unknown>>,
        ModelVendors: [] as Array<Record<string, unknown>>,
        ModelVendorsByModelID: new Map<string, Array<Record<string, unknown>>>(),
        PromptModels: [] as Array<Record<string, unknown>>,
        VendorTypeDefinitions: [{ ID: 'type-inf', Name: 'Inference Provider' }],
        HasCredentialBindings: vi.fn().mockReturnValue(false),
        IsInferenceProvider: vi.fn().mockReturnValue(true),
        GetEffectiveModelConfiguration: vi.fn(),
    },
}));

vi.mock('../PlatformCredentialResolver', () => ({
    ResolvePlatformAICredential: platformCredentialMock.ResolvePlatformAICredential,
    ResolvePlatformAICredentialDetailed: async (...args: Parameters<typeof platformCredentialMock.ResolvePlatformAICredential>) => {
        const value = await platformCredentialMock.ResolvePlatformAICredential(...args);
        return value !== undefined ? { Value: value, CredentialID: 'mock-cred-id', Source: 'VendorDefault' as const } : undefined;
    },
    PeekPlatformAICredentialIdentity: () => null,
    FindVendorDefaultCredential: platformCredentialMock.FindVendorDefaultCredential,
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: engineMock,
}));

import { AIPromptRunner } from '../AIPromptRunner';

interface ExposedRunner {
    HasCredentialsAvailable(
        driverClass: string,
        promptId: string | undefined,
        modelId: string | undefined,
        vendorId: string | undefined,
        params?: AIPromptParams
    ): boolean;
    ResolveCredentialForExecution(
        driverClass: string,
        promptId: string | undefined,
        modelId: string | undefined,
        vendorId: string | undefined,
        params: AIPromptParams
    ): Promise<string | undefined>;
}

const MODEL_ID = 'FF33693E-DEDB-4DFA-9436-4AB8E8263645';
const VENDOR_ID = 'C3DEB4CB-7736-4AE1-BDA9-01364E093473';
const MODEL_VENDOR_ID = '5CC41C39-72AE-4975-84E4-C9F908DE7F70';

describe('BaseModelRunner — OpenAICompatibleLLM credential resolution', () => {
    let runner: ExposedRunner;

    beforeEach(() => {
        vi.clearAllMocks();
        (AIAPIKeys as unknown as { _cachedAPIKeys: Record<string, string> })._cachedAPIKeys = {};
        platformCredentialMock.ResolvePlatformAICredential.mockResolvedValue(undefined);
        platformCredentialMock.FindVendorDefaultCredential.mockReturnValue(null);
        engineMock.Instance.HasCredentialBindings.mockReturnValue(false);
        const mvRow = {
            ID: MODEL_VENDOR_ID,
            ModelID: MODEL_ID,
            VendorID: VENDOR_ID,
            TypeID: 'type-inf',
            Status: 'Active',
            DriverClass: 'OpenAICompatibleLLM',
        };
        engineMock.Instance.ModelVendors = [mvRow];
        engineMock.Instance.ModelVendorsByModelID = new Map([[MODEL_ID.toLowerCase(), [mvRow]]]);
        engineMock.Instance.GetEffectiveModelConfiguration.mockReturnValue({
            LLM: {
                OpenAICompatible: {
                    BaseURL: 'https://api.subq.ai/v1',
                    APIKeyEnvSuffix: 'SubQ',
                    FixedTemperature: 1,
                },
            },
        });
        runner = new AIPromptRunner() as unknown as ExposedRunner;
    });

    afterEach(() => {
        delete process.env.AI_VENDOR_API_KEY__SUBQ;
        delete process.env.AI_VENDOR_API_KEY__OPENAILLM;
        delete process.env.AI_VENDOR_API_KEY__OPENAICOMPATIBLELLM;
        (AIAPIKeys as unknown as { _cachedAPIKeys: Record<string, string> })._cachedAPIKeys = {};
    });

    it('prefers MJ: Credentials over AI_VENDOR_API_KEY__SubQ env var', async () => {
        process.env.AI_VENDOR_API_KEY__SUBQ = 'env-subq-key';
        platformCredentialMock.ResolvePlatformAICredential.mockResolvedValue(
            JSON.stringify({ apiKey: 'mj-credential-subq-key' })
        );

        const resolved = await runner.ResolveCredentialForExecution(
            'OpenAICompatibleLLM',
            undefined,
            MODEL_ID,
            VENDOR_ID,
            new AIPromptParams()
        );

        expect(resolved).toBe(JSON.stringify({ apiKey: 'mj-credential-subq-key' }));
        expect(platformCredentialMock.ResolvePlatformAICredential).toHaveBeenCalledTimes(1);
    });

    it('falls back to AI_VENDOR_API_KEY__<APIKeyEnvSuffix> when no MJ Credential is bound', async () => {
        process.env.AI_VENDOR_API_KEY__SUBQ = 'env-subq-key';

        expect(runner.HasCredentialsAvailable('OpenAICompatibleLLM', undefined, MODEL_ID, VENDOR_ID, new AIPromptParams())).toBe(true);
        const resolved = await runner.ResolveCredentialForExecution(
            'OpenAICompatibleLLM',
            undefined,
            MODEL_ID,
            VENDOR_ID,
            new AIPromptParams()
        );
        expect(resolved).toBe('env-subq-key');
    });

    it('NEVER leaks AI_VENDOR_API_KEY__OPENAILLM or shared AI_VENDOR_API_KEY__OPENAICOMPATIBLELLM when vendor key is missing', async () => {
        process.env.AI_VENDOR_API_KEY__OPENAILLM = 'sk-openai-secret';
        process.env.AI_VENDOR_API_KEY__OPENAICOMPATIBLELLM = 'sk-shared-collision';

        expect(runner.HasCredentialsAvailable('OpenAICompatibleLLM', undefined, MODEL_ID, VENDOR_ID, new AIPromptParams())).toBe(false);
        const resolved = await runner.ResolveCredentialForExecution(
            'OpenAICompatibleLLM',
            undefined,
            MODEL_ID,
            VENDOR_ID,
            new AIPromptParams()
        );
        expect(resolved).toBeUndefined();
    });

    it('fails closed when APIKeyEnvSuffix is omitted from metadata', async () => {
        process.env.AI_VENDOR_API_KEY__OPENAILLM = 'sk-openai-secret';
        process.env.AI_VENDOR_API_KEY__OPENAICOMPATIBLELLM = 'sk-shared-collision';
        engineMock.Instance.GetEffectiveModelConfiguration.mockReturnValue({
            LLM: { OpenAICompatible: { BaseURL: 'https://api.subq.ai/v1' } },
        });

        expect(runner.HasCredentialsAvailable('OpenAICompatibleLLM', undefined, MODEL_ID, VENDOR_ID, new AIPromptParams())).toBe(false);
        const resolved = await runner.ResolveCredentialForExecution(
            'OpenAICompatibleLLM',
            undefined,
            MODEL_ID,
            VENDOR_ID,
            new AIPromptParams()
        );
        expect(resolved).toBeUndefined();
    });
});
