import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AIAPIKeys, BaseLLM } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import { MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import { UserInfo } from '@memberjunction/core';

const credentialEngineMock = vi.hoisted(() => ({
    Instance: {
        Config: vi.fn().mockResolvedValue(undefined),
        Credentials: [] as Array<Record<string, unknown>>,
        getCredentialById: vi.fn(),
        getCredential: vi.fn(),
        GetExpirationStatus: vi.fn().mockReturnValue({ usable: true }),
    },
}));

vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: credentialEngineMock,
}));

import { AIEngine } from '../AIEngine';

describe('AIEngine — MJ: Credentials resolution & OpenAICompatibleLLM wiring', () => {
    const modelId = 'FF33693E-DEDB-4DFA-9436-4AB8E8263645';
    const vendorId = 'C3DEB4CB-7736-4AE1-BDA9-01364E093473';
    const modelVendorId = '5CC41C39-72AE-4975-84E4-C9F908DE7F70';
    const contextUser = { ID: 'user-1', Name: 'Test' } as UserInfo;

    const subqModel = {
        ID: modelId,
        Name: 'SubQ Savant 1.5',
        DriverClass: 'OpenAICompatibleLLM',
        APIName: 'subq-savant-1.5',
        ModelVendors: [{
            ID: modelVendorId,
            ModelID: modelId,
            VendorID: vendorId,
            DriverClass: 'OpenAICompatibleLLM',
            APIName: 'subq-savant-1.5',
            TypeID: 'type-inf',
            Status: 'Active',
        }],
    } as unknown as MJAIModelEntityExtended;

    beforeEach(() => {
        vi.restoreAllMocks();
        (AIAPIKeys as unknown as { _cachedAPIKeys: Record<string, string> })._cachedAPIKeys = {};
        credentialEngineMock.Instance.Config.mockResolvedValue(undefined);
        credentialEngineMock.Instance.Credentials = [];
        credentialEngineMock.Instance.getCredentialById.mockReset();
        credentialEngineMock.Instance.getCredential.mockReset();
        credentialEngineMock.Instance.GetExpirationStatus.mockReturnValue({ usable: true });

        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'IsInferenceProvider').mockReturnValue(true);
        vi.spyOn(AIEngine.Instance, 'GetEffectiveModelConfiguration').mockReturnValue({
            LLM: {
                OpenAICompatible: {
                    BaseURL: 'https://api.subq.ai/v1',
                    APIKeyEnvSuffix: 'SubQ',
                    FixedTemperature: 1,
                },
            },
        });
        vi.spyOn(AIEngine.Instance, 'GetCredentialBindingsForTarget').mockReturnValue([]);
    });

    afterEach(() => {
        delete process.env.AI_VENDOR_API_KEY__SUBQ;
        delete process.env.AI_VENDOR_API_KEY__OPENAILLM;
        (AIAPIKeys as unknown as { _cachedAPIKeys: Record<string, string> })._cachedAPIKeys = {};
    });

    it('resolves MJ: Credentials before env vars in PrepareLLMInstance and passes OpenAICompatible config', async () => {
        process.env.AI_VENDOR_API_KEY__SUBQ = 'env-subq-key';
        vi.spyOn(AIEngine.Instance, 'GetCredentialBindingsForTarget').mockImplementation((targetType: string) =>
            targetType === 'Vendor'
                ? [{ CredentialID: 'cred-1', Priority: 1 } as never]
                : []
        );
        credentialEngineMock.Instance.getCredentialById.mockReturnValue({
            ID: 'cred-1',
            Name: 'SubQ Production Key',
            IsActive: true,
        });
        credentialEngineMock.Instance.getCredential.mockResolvedValue({
            values: { apiKey: 'mj-cred-subq-key' },
        });

        const fakeInstance = { id: 'fake-llm' } as unknown as BaseLLM;
        const createSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(fakeInstance);

        const { modelInstance } = await AIEngine.Instance.PrepareLLMInstance(contextUser, subqModel);

        expect(modelInstance).toBe(fakeInstance);
        expect(createSpy).toHaveBeenCalledWith(
            BaseLLM,
            'OpenAICompatibleLLM',
            'mj-cred-subq-key',
            expect.objectContaining({ BaseURL: 'https://api.subq.ai/v1', APIKeyEnvSuffix: 'SubQ', FixedTemperature: 1 })
        );
    });

    it('preserves multi-field JSON credentials and falls through when a credential resolves empty', async () => {
        process.env.AI_VENDOR_API_KEY__SUBQ = 'env-subq-fallback';
        vi.spyOn(AIEngine.Instance, 'GetCredentialBindingsForTarget').mockImplementation((targetType: string) =>
            targetType === 'Vendor'
                ? [{ CredentialID: 'cred-multi', Priority: 1 } as never]
                : []
        );
        credentialEngineMock.Instance.getCredentialById.mockReturnValue({
            ID: 'cred-multi',
            Name: 'SubQ Endpoint Key',
            IsActive: true,
        });
        credentialEngineMock.Instance.getCredential.mockResolvedValue({
            values: { apiKey: 'mj-cred-key', endpoint: 'https://custom.subq.ai/v1' },
        });

        const multiResult = await AIEngine.Instance.ResolveModelAPIKey(subqModel, contextUser, undefined, 'SubQ');
        expect(multiResult).toBe(JSON.stringify({ apiKey: 'mj-cred-key', endpoint: 'https://custom.subq.ai/v1' }));

        credentialEngineMock.Instance.getCredential.mockResolvedValue({
            values: { apiKey: '   ' },
        });
        const fallbackResult = await AIEngine.Instance.ResolveModelAPIKey(subqModel, contextUser, undefined, 'SubQ');
        expect(fallbackResult).toBe('env-subq-fallback');
    });

    it('falls back to AI_VENDOR_API_KEY__<APIKeyEnvSuffix> when no MJ Credential is bound and never leaks OpenAILLM key', async () => {
        process.env.AI_VENDOR_API_KEY__OPENAILLM = 'sk-openai-do-not-leak';
        const resolvedWithoutSubQ = await AIEngine.Instance.ResolveModelAPIKey(subqModel, contextUser, undefined, 'SubQ');
        expect(resolvedWithoutSubQ).toBeUndefined();

        process.env.AI_VENDOR_API_KEY__SUBQ = 'env-subq-key';
        const resolvedWithSubQ = await AIEngine.Instance.ResolveModelAPIKey(subqModel, contextUser, undefined, 'SubQ');
        expect(resolvedWithSubQ).toBe('env-subq-key');
    });

    it('fails fast in PrepareLLMInstance when the requested driver is not registered (Fatal if zero, Retriable if others exist)', async () => {
        const factory = MJGlobal.Instance.ClassFactory;
        const origCreate = factory.CreateInstance.bind(factory);
        vi.spyOn(factory, 'CreateInstance').mockImplementation((base, key, ...args) => {
            if (base === BaseLLM) {
                return Object.create(BaseLLM.prototype) as BaseLLM;
            }
            return origCreate(base, key, ...args);
        });

        vi.spyOn(factory, 'GetAllRegistrations').mockReturnValue([]);
        await expect(AIEngine.Instance.PrepareLLMInstance(contextUser, subqModel)).rejects.toMatchObject({
            message: expect.stringContaining('No BaseLLM providers are registered in this process'),
            errorInfo: { errorType: 'InvalidRequest', severity: 'Fatal', canFailover: false },
        });

        vi.spyOn(factory, 'GetAllRegistrations').mockReturnValue([
            { BaseClass: BaseLLM, SubClass: class DummyLLM {}, Key: 'OpenAILLM' } as never,
        ]);
        await expect(AIEngine.Instance.PrepareLLMInstance(contextUser, subqModel)).rejects.toMatchObject({
            message: expect.stringContaining("Missing LLM provider registration for driver class 'OpenAICompatibleLLM'"),
            errorInfo: { errorType: 'ModelError', severity: 'Retriable', canFailover: true },
        });
    });
});
