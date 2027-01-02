import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { BaseResult } from '@memberjunction/ai';
import { AIPromptParams, type MJAIModelEntityExtended, type MJAIPromptEntityExtended, type MJAIPromptRunEntityExtended } from '@memberjunction/ai-core-plus';
import {
    AIEngine,
    AIPrivacyPolicyEvaluator,
    AIPrivacyViolationError,
    type PrivacyCatalogView,
} from '@memberjunction/aiengine';
import type {
    MJAIModelVendorEntity,
    MJAIPrivacyRequirementEntity,
    MJAIVendorAgreementEntity,
    MJAIVendorAgreementTermEntity,
    MJAIVendorEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID } from '@memberjunction/global';
import { BaseModelRunner, type FailoverConfiguration, type ModelVendorCandidate } from '../BaseModelRunner';

const IDS = {
    INF_TYPE: '5B043EC3-1FF2-4730-B5D2-7CFDA50979B3',
    REQ_ZDR: '90A19A80-BEA3-403A-A3A7-4F701C495075',
    VENDOR_ZDR_1: 'AAAA1001-0000-4000-8000-000000000001',
    VENDOR_NON_ZDR: 'AAAA1002-0000-4000-8000-000000000002',
    VENDOR_ZDR_2: 'AAAA1003-0000-4000-8000-000000000003',
    MODEL_PRIMARY: 'BBBB1001-0000-4000-8000-000000000001',
    MODEL_FALLBACK_BAD: 'BBBB1002-0000-4000-8000-000000000002',
    MODEL_FALLBACK_ZDR: 'BBBB1003-0000-4000-8000-000000000003',
};

class TestFailoverResult extends BaseResult {
    public CandidateModelId?: string;
}

class TestPrivacyRunner extends BaseModelRunner {
    public RunFailoverTest(
        prompt: MJAIPromptEntityExtended,
        params: AIPromptParams,
        candidates: ModelVendorCandidate[],
        failoverConfig: FailoverConfiguration,
        exec: (c: ModelVendorCandidate) => Promise<TestFailoverResult>,
        promptRun?: MJAIPromptRunEntityExtended
    ): Promise<TestFailoverResult> {
        return this.ExecuteWithFailover<TestFailoverResult>(
            prompt,
            params,
            candidates,
            failoverConfig,
            exec,
            (err) => {
                const res = new TestFailoverResult(false, new Date(), new Date());
                res.errorMessage = err?.message ?? 'failed';
                return res;
            },
            promptRun
        );
    }

    public RunSelectWithPrivacy(
        candidates: ModelVendorCandidate[],
        prompt: MJAIPromptEntityExtended,
        params: AIPromptParams
    ) {
        return this.SelectCandidateWithPrivacy(candidates, prompt, params, () => true, true);
    }

    public StampPreCall(
        params: AIPromptParams,
        prompt: MJAIPromptEntityExtended,
        model: MJAIModelEntityExtended,
        vendorId: string,
        driverClass: string,
        credentialId: string | null
    ) {
        return this.VerifyPreCallPrivacyAndStampRun(params, prompt, model, vendorId, driverClass, {
            Value: 'sk-test',
            CredentialID: credentialId,
            Source: credentialId ? 'PerRequest' : 'Environment',
        });
    }
}

describe('BaseModelRunner Privacy Dual-Check & Failover Enforcement (Case 11)', () => {
    let originalEvaluatorDescriptor: PropertyDescriptor | undefined;
    let originalModelVendorsDescriptor: PropertyDescriptor | undefined;
    let originalIsInferenceDescriptor: PropertyDescriptor | undefined;
    let originalPromptModelsDescriptor: PropertyDescriptor | undefined;
    let originalCredBindingsDescriptor: PropertyDescriptor | undefined;

    const mvPrimary = {
        ID: 'MV-1',
        ModelID: IDS.MODEL_PRIMARY,
        VendorID: IDS.VENDOR_ZDR_1,
        TypeID: IDS.INF_TYPE,
        Status: 'Active',
        HostingType: 'Self-Hosted',
        DriverClass: 'AcmePrimaryLLM',
        APIName: 'primary',
    } as unknown as MJAIModelVendorEntity;

    const mvBad = {
        ID: 'MV-2',
        ModelID: IDS.MODEL_FALLBACK_BAD,
        VendorID: IDS.VENDOR_NON_ZDR,
        TypeID: IDS.INF_TYPE,
        Status: 'Active',
        HostingType: 'Self-Hosted',
        DriverClass: 'LeakyFallbackLLM',
        APIName: 'leaky',
    } as unknown as MJAIModelVendorEntity;

    const mvZdrBackup = {
        ID: 'MV-3',
        ModelID: IDS.MODEL_FALLBACK_ZDR,
        VendorID: IDS.VENDOR_ZDR_2,
        TypeID: IDS.INF_TYPE,
        Status: 'Active',
        HostingType: 'Self-Hosted',
        DriverClass: 'AcmeBackupLLM',
        APIName: 'backup',
    } as unknown as MJAIModelVendorEntity;

    beforeEach(() => {
        const engineProto = Object.getPrototypeOf(AIEngine.Instance);
        originalEvaluatorDescriptor = Object.getOwnPropertyDescriptor(AIEngine.Instance, 'PrivacyEvaluator');
        originalModelVendorsDescriptor = Object.getOwnPropertyDescriptor(AIEngine.Instance, 'ModelVendors');
        originalIsInferenceDescriptor = Object.getOwnPropertyDescriptor(AIEngine.Instance, 'IsInferenceProvider');
        originalPromptModelsDescriptor = Object.getOwnPropertyDescriptor(AIEngine.Instance, 'PromptModels');
        originalCredBindingsDescriptor = Object.getOwnPropertyDescriptor(AIEngine.Instance, 'GetCredentialBindingsForTarget');

        const reqZdr = {
            ID: IDS.REQ_ZDR,
            Name: 'True ZDR',
            Status: 'Active',
            MaxRetentionDays: 0,
            MaxCacheStorage: 'Memory Only',
            AllowTraining: false,
            MaxHumanReview: 'Never',
            AllowContentRights: false,
            AllowPartnerHosted: false,
            AllowProxied: false,
            AllowVendorAddOnFeatures: false,
            RequireCredentialAgreement: false,
            MaxTermAgeDays: null,
            ConfigurationObject: { StaleTermWarningDays: 90, AuditTag: 'true-zdr' },
        } as unknown as MJAIPrivacyRequirementEntity;

        const agreements: MJAIVendorAgreementEntity[] = [
            { ID: 'AGR-1', VendorID: IDS.VENDOR_ZDR_1, Name: 'ZDR 1 Std', AgreementType: 'Standard', Status: 'Active' },
            { ID: 'AGR-2', VendorID: IDS.VENDOR_NON_ZDR, Name: 'Leaky Std', AgreementType: 'Standard', Status: 'Active' },
            { ID: 'AGR-3', VendorID: IDS.VENDOR_ZDR_2, Name: 'ZDR 2 Std', AgreementType: 'Standard', Status: 'Active' },
        ] as unknown as MJAIVendorAgreementEntity[];

        const terms: MJAIVendorAgreementTermEntity[] = [
            {
                ID: 'TERM-1',
                AgreementID: 'AGR-1',
                ModelID: null,
                AppliesOnAllPlatforms: false,
                MaxRetentionDays: 0,
                CacheStorage: 'Memory Only',
                TrainsOnData: false,
                HumanReview: 'Never',
                ClaimsContentRights: false,
                EffectiveFrom: new Date('2026-01-01T00:00:00Z'),
                EffectiveTo: null,
                LastVerifiedAt: new Date(),
            },
            {
                ID: 'TERM-2',
                AgreementID: 'AGR-2',
                ModelID: null,
                AppliesOnAllPlatforms: false,
                MaxRetentionDays: 30,
                CacheStorage: 'Persisted',
                TrainsOnData: true,
                HumanReview: 'Allowed',
                ClaimsContentRights: true,
                EffectiveFrom: new Date('2026-01-01T00:00:00Z'),
                EffectiveTo: null,
                LastVerifiedAt: new Date(),
            },
            {
                ID: 'TERM-3',
                AgreementID: 'AGR-3',
                ModelID: null,
                AppliesOnAllPlatforms: false,
                MaxRetentionDays: 0,
                CacheStorage: 'Memory Only',
                TrainsOnData: false,
                HumanReview: 'Never',
                ClaimsContentRights: false,
                EffectiveFrom: new Date('2026-01-01T00:00:00Z'),
                EffectiveTo: null,
                LastVerifiedAt: new Date(),
            },
        ] as unknown as MJAIVendorAgreementTermEntity[];

        const catalog: PrivacyCatalogView = {
            PrivacyRequirementsByID: new Map([[NormalizeUUID(IDS.REQ_ZDR), reqZdr]]),
            VendorAgreementsByID: new Map(agreements.map((a) => [NormalizeUUID(a.ID), a])),
            ActiveStandardAgreementByVendorID: new Map(agreements.map((a) => [NormalizeUUID(a.VendorID), a])),
            ActiveAgreementCredentialByCredentialID: new Map(),
            TermsByAgreementID: new Map(terms.map((t) => [NormalizeUUID(t.AgreementID), [t]])),
            ModelDevelopersByModelID: new Map(),
            VendorsByID: new Map([
                [NormalizeUUID(IDS.VENDOR_ZDR_1), { ID: IDS.VENDOR_ZDR_1, Name: 'Acme Primary' } as MJAIVendorEntity],
                [NormalizeUUID(IDS.VENDOR_NON_ZDR), { ID: IDS.VENDOR_NON_ZDR, Name: 'Leaky Cloud' } as MJAIVendorEntity],
                [NormalizeUUID(IDS.VENDOR_ZDR_2), { ID: IDS.VENDOR_ZDR_2, Name: 'Acme Backup' } as MJAIVendorEntity],
            ]),
            ModelsByID: new Map([
                [NormalizeUUID(IDS.MODEL_PRIMARY), { ID: IDS.MODEL_PRIMARY, Name: 'Titan-Primary' }],
                [NormalizeUUID(IDS.MODEL_FALLBACK_BAD), { ID: IDS.MODEL_FALLBACK_BAD, Name: 'Leaky-Fallback' }],
                [NormalizeUUID(IDS.MODEL_FALLBACK_ZDR), { ID: IDS.MODEL_FALLBACK_ZDR, Name: 'Titan-Backup' }],
            ]),
            ModelVendors: [mvPrimary, mvBad, mvZdrBackup],
            Configurations: [],
            InstanceDefaultPrivacyRequirementID: null,
            GetConfigurationChain: () => [],
            IsInferenceProvider: () => true,
            IsModelDeveloper: () => false,
        };

        const evaluator = new AIPrivacyPolicyEvaluator(catalog);
        Object.defineProperty(AIEngine.Instance, 'PrivacyEvaluator', { configurable: true, get: () => evaluator });
        Object.defineProperty(AIEngine.Instance, 'ModelVendors', { configurable: true, get: () => [mvPrimary, mvBad, mvZdrBackup] });
        Object.defineProperty(AIEngine.Instance, 'IsInferenceProvider', { configurable: true, value: () => true });
        Object.defineProperty(AIEngine.Instance, 'PromptModels', { configurable: true, get: () => [] });
        Object.defineProperty(AIEngine.Instance, 'GetCredentialBindingsForTarget', { configurable: true, value: () => [] });
        void engineProto;
    });

    afterEach(() => {
        const restore = (prop: string, desc: PropertyDescriptor | undefined) => {
            if (desc) Object.defineProperty(AIEngine.Instance, prop, desc);
            else delete (AIEngine.Instance as unknown as Record<string, unknown>)[prop];
        };
        restore('PrivacyEvaluator', originalEvaluatorDescriptor);
        restore('ModelVendors', originalModelVendorsDescriptor);
        restore('IsInferenceProvider', originalIsInferenceDescriptor);
        restore('PromptModels', originalPromptModelsDescriptor);
        restore('GetCredentialBindingsForTarget', originalCredBindingsDescriptor);
    });

    const mkModel = (id: string, name: string, mv: MJAIModelVendorEntity): MJAIModelEntityExtended =>
        ({ ID: id, Name: name, ModelVendors: [mv], DriverClass: mv.DriverClass, APIName: mv.APIName }) as unknown as MJAIModelEntityExtended;

    const mkPrompt = (reqId: string | null = IDS.REQ_ZDR): MJAIPromptEntityExtended =>
        ({ ID: 'PROMPT-1', Name: 'Sensitive Prompt', PrivacyRequirementID: reqId }) as unknown as MJAIPromptEntityExtended;

    it('Case 11a: Primary ZDR endpoint fails (503) and ONLY failover candidate is non-ZDR -> refuses with NO silent downgrade', async () => {
        const runner = new TestPrivacyRunner();
        const prompt = mkPrompt(IDS.REQ_ZDR);
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.apiKeys = [
            { driverClass: 'AcmePrimaryLLM', apiKey: 'sk-1' },
            { driverClass: 'LeakyFallbackLLM', apiKey: 'sk-2' },
        ];

        const candidates: ModelVendorCandidate[] = [
            { model: mkModel(IDS.MODEL_PRIMARY, 'Titan-Primary', mvPrimary), vendorId: IDS.VENDOR_ZDR_1, vendorName: 'Acme Primary', driverClass: 'AcmePrimaryLLM', apiName: 'primary', priority: 100, source: 'prompt-model' },
            { model: mkModel(IDS.MODEL_FALLBACK_BAD, 'Leaky-Fallback', mvBad), vendorId: IDS.VENDOR_NON_ZDR, vendorName: 'Leaky Cloud', driverClass: 'LeakyFallbackLLM', apiName: 'leaky', priority: 50, source: 'prompt-model' },
        ];

        const invokedDrivers: string[] = [];
        await expect(
            runner.RunFailoverTest(
                prompt,
                params,
                candidates,
                { enabled: true, maxRetries: 1, retryDelaySeconds: 0, maxAttempts: 3, strategy: 'NextBestModel', errorScope: 'All' },
                async (c) => {
                    invokedDrivers.push(c.driverClass);
                    const failRes = new TestFailoverResult(false, new Date(), new Date());
                    failRes.errorMessage = '503 Service Unavailable';
                    failRes.errorInfo = { errorType: 'ServiceUnavailable', severity: 'Retriable', canFailover: true };
                    return failRes;
                }
            )
        ).rejects.toThrow(AIPrivacyViolationError);

        // LeakyFallbackLLM MUST NEVER have been invoked!
        expect(invokedDrivers).toEqual(['AcmePrimaryLLM']);
    });

    it('Case 11b: Primary ZDR fails -> skips non-ZDR candidate #2 -> succeeds on ZDR candidate #3', async () => {
        const runner = new TestPrivacyRunner();
        const prompt = mkPrompt(IDS.REQ_ZDR);
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.apiKeys = [
            { driverClass: 'AcmePrimaryLLM', apiKey: 'sk-1' },
            { driverClass: 'LeakyFallbackLLM', apiKey: 'sk-2' },
            { driverClass: 'AcmeBackupLLM', apiKey: 'sk-3' },
        ];

        const candidates: ModelVendorCandidate[] = [
            { model: mkModel(IDS.MODEL_PRIMARY, 'Titan-Primary', mvPrimary), vendorId: IDS.VENDOR_ZDR_1, vendorName: 'Acme Primary', driverClass: 'AcmePrimaryLLM', apiName: 'primary', priority: 100, source: 'prompt-model' },
            { model: mkModel(IDS.MODEL_FALLBACK_BAD, 'Leaky-Fallback', mvBad), vendorId: IDS.VENDOR_NON_ZDR, vendorName: 'Leaky Cloud', driverClass: 'LeakyFallbackLLM', apiName: 'leaky', priority: 75, source: 'prompt-model' },
            { model: mkModel(IDS.MODEL_FALLBACK_ZDR, 'Titan-Backup', mvZdrBackup), vendorId: IDS.VENDOR_ZDR_2, vendorName: 'Acme Backup', driverClass: 'AcmeBackupLLM', apiName: 'backup', priority: 50, source: 'prompt-model' },
        ];

        const invokedDrivers: string[] = [];
        const res = await runner.RunFailoverTest(
            prompt,
            params,
            candidates,
            { enabled: true, maxRetries: 1, retryDelaySeconds: 0, maxAttempts: 3, strategy: 'NextBestModel', errorScope: 'All' },
            async (c) => {
                invokedDrivers.push(c.driverClass);
                if (c.driverClass === 'AcmePrimaryLLM') {
                    const failRes = new TestFailoverResult(false, new Date(), new Date());
                    failRes.errorMessage = '503 Service Unavailable';
                    failRes.errorInfo = { errorType: 'ServiceUnavailable', severity: 'Retriable', canFailover: true };
                    return failRes;
                }
                const ok = new TestFailoverResult(true, new Date(), new Date());
                ok.CandidateModelId = c.model.ID;
                return ok;
            }
        );

        expect(res.success).toBe(true);
        expect(res.CandidateModelId).toBe(IDS.MODEL_FALLBACK_ZDR);
        expect(invokedDrivers).toEqual(['AcmePrimaryLLM', 'AcmeBackupLLM']);
    });

    it('Check #1 selection filters out non-ZDR candidate and picks compliant ZDR candidate', () => {
        const runner = new TestPrivacyRunner();
        const prompt = mkPrompt(IDS.REQ_ZDR);
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.apiKeys = [
            { driverClass: 'LeakyFallbackLLM', apiKey: 'sk-2' },
            { driverClass: 'AcmeBackupLLM', apiKey: 'sk-3' },
        ];

        const candidates: ModelVendorCandidate[] = [
            { model: mkModel(IDS.MODEL_FALLBACK_BAD, 'Leaky-Fallback', mvBad), vendorId: IDS.VENDOR_NON_ZDR, vendorName: 'Leaky Cloud', driverClass: 'LeakyFallbackLLM', apiName: 'leaky', priority: 100, source: 'prompt-model' },
            { model: mkModel(IDS.MODEL_FALLBACK_ZDR, 'Titan-Backup', mvZdrBackup), vendorId: IDS.VENDOR_ZDR_2, vendorName: 'Acme Backup', driverClass: 'AcmeBackupLLM', apiName: 'backup', priority: 50, source: 'prompt-model' },
        ];

        const { Candidate } = runner.RunSelectWithPrivacy(candidates, prompt, params);
        expect(Candidate?.model.ID).toBe(IDS.MODEL_FALLBACK_ZDR);
    });

    it('Check #2 pre-call verification refuses non-ZDR model even if called directly', () => {
        const runner = new TestPrivacyRunner();
        const prompt = mkPrompt(IDS.REQ_ZDR);
        const params = new AIPromptParams();
        params.prompt = prompt;

        expect(() =>
            runner.StampPreCall(params, prompt, mkModel(IDS.MODEL_FALLBACK_BAD, 'Leaky-Fallback', mvBad), IDS.VENDOR_NON_ZDR, 'LeakyFallbackLLM', null)
        ).toThrow(AIPrivacyViolationError);
    });
});
