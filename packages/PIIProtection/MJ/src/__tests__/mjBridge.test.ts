import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, afterEach } from 'vitest';
import type { EntitySaveOptions, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJEncryptionKeyEntity } from '@memberjunction/core-entities';
import { ChatParams, ChatResult, BaseLLM, type ChatResultData } from '@memberjunction/ai';
import type { AIPromptParams, AIPromptRunResult, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { ClassRequiresSubclass, RegisterClass } from '@memberjunction/global';
import {
    type IPIIDecisionModel,
    PIIProtectionEngine,
    type PIISpan,
    PIIStage2FailedClosedError,
    PIIVault,
} from '@memberjunction/pii-protection';
import {
    BasePIIDetectorProvider,
    ClassifyVendorTrustTier,
    DeriveUserSettingVaultRowID,
    EncryptedPIIVaultStorage,
    type EncryptedVaultEnvelope,
    type EncryptedVaultPutOptions,
    FormatInvalidPIIEntityTypesMessage,
    type IEncryptedVaultBackingStore,
    InMemoryEncryptedVaultStore,
    type IPIIVaultCipher,
    type IPromptExecutionAdapter,
    IsInsidePIIDecisionCall,
    MJPIIPolicyResolver,
    MJPIIProtectionEngine,
    MJPromptPIIDecisionModel,
    NormalizeAndValidatePIIEntityType,
    NormalizeAndValidatePIIEntityTypes,
    PIIInvalidScoreThresholdError,
    PII_ALLOWED_ROUTES_PARAM_KEY,
    PII_SKIP_EGRESS_PARAM_KEY,
    PIIDataResidencyError,
    PIIProtectionStartup,
    PIIRecursionGuardError,
    PIIVaultAccessDeniedError,
    PIIVaultConflictError,
    PIIVaultExpiredError,
    PIIVaultStorageError,
    PIIVaultStorageNotConfiguredError,
    type PIIVaultAuditEvent,
    RedactionModeResolver,
    type RedactionModeRow,
    type ResolvedPromptModelRoute,
    UserSettingsEncryptedVaultStore,
} from '../index.js';
import { AIEngine } from '@memberjunction/aiengine';
import { EncryptionEngine } from '@memberjunction/encryption';
import { vi } from 'vitest';

function createAes256GcmTestCipher(): IPIIVaultCipher {
    const key = randomBytes(32);
    return {
        async Encrypt(plaintext: string, encryptionKeyID: string): Promise<string> {
            const iv = randomBytes(12);
            const cipher = createCipheriv('aes-256-gcm', key, iv);
            const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
            const authTag = cipher.getAuthTag();
            return `$ENC$${encryptionKeyID}$AES-256-GCM$${iv.toString('base64')}$${encrypted.toString('base64')}$${authTag.toString('base64')}`;
        },
        async Decrypt(ciphertext: string): Promise<string> {
            const parts = ciphertext.split('$');
            const iv = Buffer.from(parts[4], 'base64');
            const data = Buffer.from(parts[5], 'base64');
            const authTag = Buffer.from(parts[6], 'base64');
            const decipher = createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAuthTag(authTag);
            return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
        },
    };
}

function makeUser(id: string, roles: string[] = []): UserInfo {
    return {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.org`,
        UserRoles: roles.map((r) => ({ Role: r })),
    } as unknown as UserInfo;
}

class FakeLocalLogprobLLM extends BaseLLM {
    public LastParams?: ChatParams;
    private readonly topLogProbs: Array<{ token: string; logprob: number; bytes: null }>;

    constructor(topLogProbs: Array<{ token: string; logprob: number; bytes: null }>) {
        super('test-key');
        this.topLogProbs = topLogProbs;
    }

    public async ChatCompletion(params: ChatParams): Promise<ChatResult> {
        this.LastParams = params;
        const result = new ChatResult(true, new Date(), new Date());
        result.success = true;
        result.statusText = 'OK';
        result.data = {
            choices: [
                {
                    index: 0,
                    finish_reason: 'stop',
                    message: { role: 'assistant', content: this.topLogProbs[0]?.token ?? 'yes' },
                    logprobs: {
                        content: [
                            {
                                token: this.topLogProbs[0]?.token ?? 'yes',
                                logprob: this.topLogProbs[0]?.logprob ?? -0.1,
                                bytes: null,
                                top_logprobs: this.topLogProbs,
                            },
                        ],
                        refusal: null,
                    },
                },
            ],
        } as ChatResultData;
        return result;
    }

    public async SummarizeText(): Promise<never> {
        throw new Error('not implemented');
    }

    public async ClassifyText(): Promise<never> {
        throw new Error('not implemented');
    }
}

class FakeOpenAILLM extends FakeLocalLogprobLLM {}

@RegisterClass(BasePIIDetectorProvider, 'TestEnterpriseDetector')
class TestEnterpriseDetectorProvider extends BasePIIDetectorProvider {
    public readonly ProviderName = 'TestEnterpriseDetector';
    public readonly TrustTier = 'Local' as const;

    public async CreateDecisionModel(): Promise<IPIIDecisionModel> {
        return {
            Name: 'TestEnterpriseModel',
            SupportsCandidateVerification: false,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            ExtractSpans: async (req): Promise<PIISpan[][]> =>
                req.Texts.map(() => []),
        };
    }
}

describe('EncryptedPIIVaultStorage', () => {
    const owner = makeUser('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA');
    const otherUser = makeUser('BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB');
    const adminUser = makeUser('CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC', ['Administrator']);

    it('encrypts vault snapshots with AES-256-GCM, prevents plaintext storage, and round-trips for owner', async () => {
        const backing = new InMemoryEncryptedVaultStore();
        const audits: PIIVaultAuditEvent[] = [];
        const storage = new EncryptedPIIVaultStorage({
            EncryptionKeyID: '11111111-1111-4111-8111-111111111111',
            Cipher: createAes256GcmTestCipher(),
            BackingStore: backing,
            OnAudit: (evt) => audits.push(evt),
        });

        const vault = new PIIVault({ OwnerUserID: owner.ID, ConversationID: 'conv-1', TTLMs: 60_000 });
        const token = vault.GetOrCreateToken('US_SSN', '123-45-6789');
        await storage.SaveForUser(vault.ExportSnapshot(), owner);

        // Backing store holds ciphertext only — ZERO plaintext PII
        const rawEnvelope = await backing.Get(vault.VaultID);
        expect(rawEnvelope?.Ciphertext).toContain('$AES-256-GCM$');
        expect(rawEnvelope?.Ciphertext).not.toContain('123-45-6789');

        // Case-insensitive UUID comparison succeeds for owner
        const lowerCaseOwner = makeUser(owner.ID.toLowerCase());
        const loaded = await storage.LoadForUser(vault.VaultID, lowerCaseOwner);
        expect(loaded).toBeDefined();
        const restoredVault = PIIVault.FromSnapshot(loaded!);
        expect(restoredVault.Rehydrate(`SSN is ${token}`).Text).toBe('SSN is 123-45-6789');

        // Audit log contains ZERO raw PII
        expect(JSON.stringify(audits)).not.toContain('123-45-6789');
        expect(audits.map((a) => a.Action)).toEqual(['Save', 'Load']);
    });

    it('denies cross-user access and missing ContextUser, while permitting authorized vault admin', async () => {
        const audits: PIIVaultAuditEvent[] = [];
        const storage = new EncryptedPIIVaultStorage({
            EncryptionKeyID: '11111111-1111-4111-8111-111111111111',
            Cipher: createAes256GcmTestCipher(),
            OnAudit: (evt) => audits.push(evt),
        });

        const vault = new PIIVault({ OwnerUserID: owner.ID, TTLMs: 60_000 });
        vault.GetOrCreateToken('EMAIL_ADDRESS', 'secret@example.org');
        await storage.SaveForUser(vault.ExportSnapshot(), owner);

        await expect(storage.LoadForUser(vault.VaultID, undefined)).rejects.toBeInstanceOf(PIIVaultAccessDeniedError);
        await expect(storage.LoadForUser(vault.VaultID, otherUser)).rejects.toBeInstanceOf(PIIVaultAccessDeniedError);

        const adminSnapshot = await storage.LoadForUser(vault.VaultID, adminUser);
        expect(adminSnapshot?.Entries.length).toBe(1);
        expect(audits.filter((a) => a.Action === 'AccessDenied').length).toBe(2);
    });

    it('rejects expired vaults with PIIVaultExpiredError when ThrowOnExpired is true', async () => {
        const storage = new EncryptedPIIVaultStorage({
            EncryptionKeyID: '11111111-1111-4111-8111-111111111111',
            Cipher: createAes256GcmTestCipher(),
        });

        const expiredVault = new PIIVault({
            OwnerUserID: owner.ID,
            CreatedAt: Date.now() - 10_000,
            ExpiresAt: Date.now() - 1_000,
        });
        expiredVault.GetOrCreateToken('US_SSN', '123-45-6789');
        await storage.SaveForUser(expiredVault.ExportSnapshot(), owner);

        await expect(
            storage.LoadForUser(expiredVault.VaultID, owner, undefined, { ThrowOnExpired: true })
        ).rejects.toBeInstanceOf(PIIVaultExpiredError);
    });

    it('rejects tampered plaintext envelopes forging OwnerUserID, ExpiresAt, or VaultID after decryption (F-9)', async () => {
        const backing = new InMemoryEncryptedVaultStore();
        const audits: PIIVaultAuditEvent[] = [];
        const storage = new EncryptedPIIVaultStorage({
            EncryptionKeyID: '11111111-1111-4111-8111-111111111111',
            Cipher: createAes256GcmTestCipher(),
            BackingStore: backing,
            OnAudit: (evt) => audits.push(evt),
        });

        // 1. Forged OwnerUserID: attacker copies owner's ciphertext into an envelope naming attacker as owner
        const ownerVault = new PIIVault({ OwnerUserID: owner.ID, TTLMs: 60_000 });
        ownerVault.GetOrCreateToken('US_SSN', '123-45-6789');
        await storage.SaveForUser(ownerVault.ExportSnapshot(), owner);
        const origEnvelope = (await backing.Get(ownerVault.VaultID))!;
        await backing.Put({
            ...origEnvelope,
            OwnerUserID: otherUser.ID, // Forged plaintext envelope owner
        });
        await expect(storage.LoadForUser(ownerVault.VaultID, otherUser)).rejects.toBeInstanceOf(
            PIIVaultAccessDeniedError
        );
        expect(audits.some((a) => a.Action === 'AccessDenied' && a.Reason?.includes('Authenticated snapshot'))).toBe(
            true
        );

        // 2. Forged VaultID transplant: ciphertext from ownerVault stored under a different VaultID
        const transplantedID = '99999999-9999-4999-8999-999999999999';
        await backing.Put({
            ...origEnvelope,
            VaultID: transplantedID,
            OwnerUserID: owner.ID,
        });
        await expect(storage.LoadForUser(transplantedID, owner)).rejects.toBeInstanceOf(PIIVaultAccessDeniedError);

        // 3. Forged extended ExpiresAt: expired vault ciphertext wrapped with future plaintext ExpiresAt
        const expiredVault = new PIIVault({
            OwnerUserID: owner.ID,
            CreatedAt: Date.now() - 20_000,
            ExpiresAt: Date.now() - 5_000,
        });
        expiredVault.GetOrCreateToken('EMAIL_ADDRESS', 'expired@example.org');
        await storage.SaveForUser(expiredVault.ExportSnapshot(), owner);
        const expiredEnv = (await backing.Get(expiredVault.VaultID))!;
        await backing.Put({
            ...expiredEnv,
            ExpiresAt: Date.now() + 3_600_000, // Forged future expiry in plaintext envelope
        });
        await expect(
            storage.LoadForUser(expiredVault.VaultID, owner, undefined, { ThrowOnExpired: true })
        ).rejects.toBeInstanceOf(PIIVaultExpiredError);
    });
});

describe('MJPromptPIIDecisionModel', () => {
    it('enforces Data-Residency Trust Gate and classifies un-attested public endpoints as Public_Cloud unless explicitly attested (F-3)', async () => {
        expect(ClassifyVendorTrustTier({ DriverClass: 'LlamaCppLLM' })).toBe('Local');
        expect(ClassifyVendorTrustTier({ DriverClass: 'OllamaLLM' })).toBe('Local');
        expect(ClassifyVendorTrustTier({ VendorName: 'LM Studio' })).toBe('Local');
        expect(ClassifyVendorTrustTier({ VendorName: 'Vertex AI' })).toBe('VPC_Private');
        // Direct vendor APIs MUST classify as Public_Cloud without explicit BAA attestation!
        expect(ClassifyVendorTrustTier({ VendorName: 'Google' })).toBe('Public_Cloud');
        expect(ClassifyVendorTrustTier({ DriverClass: 'GeminiLLM', VendorName: 'Google' })).toBe('Public_Cloud');
        expect(ClassifyVendorTrustTier({ DriverClass: 'AnthropicLLM', VendorName: 'Anthropic' })).toBe('Public_Cloud');
        expect(ClassifyVendorTrustTier({ DriverClass: 'OpenAILLM', VendorName: 'OpenAI' })).toBe('Public_Cloud');
        expect(ClassifyVendorTrustTier({ VendorName: 'RandomPublicVendor' })).toBe('Public_Cloud');
        // ModelName mentioning "local" cannot spoof an OpenAI driver to Local
        expect(ClassifyVendorTrustTier({ DriverClass: 'OpenAILLM', ModelName: 'local-gemma' })).toBe('Public_Cloud');
        // Explicit HasBAA or server-configured AttestedBAAVendors classifies as BAA_Cloud
        expect(ClassifyVendorTrustTier({ DriverClass: 'GeminiLLM', VendorName: 'Google', HasBAA: true })).toBe('BAA_Cloud');
        expect(
            ClassifyVendorTrustTier(
                { DriverClass: 'GeminiLLM', VendorName: 'Google' },
                { AttestedBAAVendors: ['Google'] }
            )
        ).toBe('BAA_Cloud');
        expect(
            ClassifyVendorTrustTier(
                { DriverClass: 'AnthropicLLM', VendorName: 'Anthropic' },
                { AttestedBAAVendors: ['Google'] }
            )
        ).toBe('Public_Cloud');

        const blockedModel = new MJPromptPIIDecisionModel({
            ResidencyTarget: { VendorName: 'RandomPublicVendor', ModelName: 'public-mini' },
            MaxTrustTier: 'Local',
            PromptAdapter: {
                FindPromptByName: async (name) => ({ ID: 'p-pub', Name: name } as unknown as MJAIPromptEntityExtended),
                ResolvePromptRoutes: async () => [
                    { ModelID: 'm-pub', ModelName: 'public-mini', VendorName: 'RandomPublicVendor', DriverClass: 'PublicLLM' },
                ],
                ExecutePrompt: async () => {
                    throw new Error('Must not execute disallowed route');
                },
            },
        });

        await expect(
            blockedModel.VerifyCandidates([
                { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'ID [[TARGET]]123456789[[/TARGET]]' },
            ])
        ).rejects.toBeInstanceOf(PIIDataResidencyError);
    });

    it('throws PIIDataResidencyError for un-attested Google and Anthropic routes under default tiers (F-3)', async () => {
        let executeCalled = false;
        const shippedPromptRoutes: ResolvedPromptModelRoute[] = [
            { ModelID: 'm-gem', ModelName: 'Gemini 3.1 Flash-Lite', VendorID: 'v-google', VendorName: 'Google', DriverClass: 'GeminiLLM', Priority: 1 },
            { ModelID: 'm-haiku', ModelName: 'Claude Haiku 4.5', VendorID: 'v-anth', VendorName: 'Anthropic', DriverClass: 'AnthropicLLM', Priority: 2 },
        ];
        const adapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: 'p-shipped', Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => shippedPromptRoutes,
            ExecutePrompt: async <T = unknown>(): Promise<AIPromptRunResult<T>> => {
                executeCalled = true;
                return { success: true, result: [] as unknown as T } as unknown as AIPromptRunResult<T>;
            },
        };

        // Default tiers = ['Local', 'VPC_Private', 'BAA_Cloud'] with NO BAA attestation -> MUST block both Google and Anthropic!
        const defaultModel = new MJPromptPIIDecisionModel({ PromptAdapter: adapter });
        await expect(
            defaultModel.VerifyCandidates([
                { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'SSN [[TARGET]]123456789[[/TARGET]]' },
            ])
        ).rejects.toBeInstanceOf(PIIDataResidencyError);
        await expect(
            defaultModel.ExtractSpans({ Texts: ['Patient Jane Doe'], EntityTypes: ['PERSON'] })
        ).rejects.toBeInstanceOf(PIIDataResidencyError);
        expect(executeCalled).toBe(false);

        // Also verify default adapter / ResidencyFilteredAIPromptRunner blocks un-attested Google + Anthropic
        // and allows ONLY explicitly attested vendors via AttestedBAAVendors!
        const envBaaSpy = vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined as never);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
            { ID: 'p-shipped', Name: 'PII Protection - Verify Candidates' } as unknown as MJAIPromptEntityExtended,
        ]);
        vi.spyOn(AIEngine.Instance, 'PromptModels', 'get').mockReturnValue([
            { PromptID: 'p-shipped', ModelID: 'm-gem', VendorID: 'v-google', Status: 'Active', Priority: 1 } as never,
            { PromptID: 'p-shipped', ModelID: 'm-haiku', VendorID: 'v-anth', Status: 'Active', Priority: 2 } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
            { ID: 'm-gem', Name: 'Gemini 3.1 Flash-Lite', DriverClass: 'GeminiLLM' } as never,
            { ID: 'm-haiku', Name: 'Claude Haiku 4.5', DriverClass: 'AnthropicLLM' } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([
            { ID: 'v-google', Name: 'Google' } as never,
            { ID: 'v-anth', Name: 'Anthropic' } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'ModelVendors', 'get').mockReturnValue([
            { ModelID: 'm-gem', VendorID: 'v-google', Status: 'Active', DriverClass: 'GeminiLLM' } as never,
            { ModelID: 'm-haiku', VendorID: 'v-anth', Status: 'Active', DriverClass: 'AnthropicLLM' } as never,
        ]);
        try {
            const unattestedDefaultAdapterModel = new MJPromptPIIDecisionModel();
            await expect(
                unattestedDefaultAdapterModel.VerifyCandidates([
                    { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'SSN [[TARGET]]123456789[[/TARGET]]' },
                ])
            ).rejects.toBeInstanceOf(PIIDataResidencyError);

            // Attesting ONLY Google allows Google and strips Anthropic
            const googleAttestedModel = new MJPromptPIIDecisionModel({
                AttestedBAAVendors: ['Google'],
                PromptAdapter: adapter,
            });
            const filtered = googleAttestedModel.FilterAllowedPromptRoutes('PII Protection - Verify Candidates', shippedPromptRoutes);
            expect(filtered.map((r) => r.VendorName)).toEqual(['Google']);
        } finally {
            envBaaSpy.mockRestore();
            vi.restoreAllMocks();
        }
    });

    it('blocks managed prompts bound to Google or Anthropic under MaxTrustTier=Local even when ResidencyTarget claims Local (F-7)', async () => {
        let executeCalled = false;
        const cloudRoutes: ResolvedPromptModelRoute[] = [
            { ModelID: 'm-gem', ModelName: 'Gemini 3.1 Flash-Lite', VendorID: 'v-google', VendorName: 'Google', DriverClass: 'GeminiLLM', Priority: 1 },
            { ModelID: 'm-haiku', ModelName: 'Claude Haiku 4.5', VendorID: 'v-anth', VendorName: 'Anthropic', DriverClass: 'AnthropicLLM', Priority: 2 },
        ];
        const adapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: 'p-cloud', Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => cloudRoutes,
            ExecutePrompt: async <T = unknown>(): Promise<AIPromptRunResult<T>> => {
                executeCalled = true;
                return { success: true, result: [] as unknown as T } as unknown as AIPromptRunResult<T>;
            },
        };

        // Caller claims Local in ResidencyTarget, but the prompt is bound to Google + Anthropic
        const spoofedLocal = new MJPromptPIIDecisionModel({
            ResidencyTarget: { DriverClass: 'LlamaCppLLM', ModelName: 'gemma-4-e2b' },
            MaxTrustTier: 'Local',
            PromptAdapter: adapter,
        });

        await expect(
            spoofedLocal.VerifyCandidates([
                { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'SSN [[TARGET]]123-45-6789[[/TARGET]]' },
            ])
        ).rejects.toBeInstanceOf(PIIDataResidencyError);
        await expect(
            spoofedLocal.ExtractSpans({ Texts: ['Patient Jane Doe'], EntityTypes: ['PERSON'] })
        ).rejects.toBeInstanceOf(PIIDataResidencyError);
        expect(executeCalled).toBe(false);
    });

    it('allows attested BAA_Cloud routes and filters mixed routes to allowed ones only (F-3, F-7)', async () => {
        let capturedParams: AIPromptParams | undefined;
        const mixedRoutes: ResolvedPromptModelRoute[] = [
            { ModelID: 'm-gem', ModelName: 'Gemini 3.1 Flash-Lite', VendorID: 'v-google', VendorName: 'Google', DriverClass: 'GeminiLLM', Priority: 10 },
            { ModelID: 'm-local', ModelName: 'gemma-4-e2b', VendorID: 'v-llama', VendorName: 'LlamaCpp', DriverClass: 'LlamaCppLLM', Priority: 5 },
        ];
        const adapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: 'p-mixed', Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => mixedRoutes,
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                capturedParams = params;
                return { success: true, result: [{ i: 0, v: 1, c: 0.92 }] as unknown as T } as unknown as AIPromptRunResult<T>;
            },
        };

        // 1. Default options WITHOUT BAA attestation strip un-attested Google and select Local only!
        const defaultModel = new MJPromptPIIDecisionModel({ PromptAdapter: adapter });
        const defaultVerdicts = await defaultModel.VerifyCandidates([
            { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'SSN [[TARGET]]123-45-6789[[/TARGET]]' },
        ]);
        expect(defaultVerdicts).toHaveLength(1);
        expect(defaultVerdicts[0].IsPII).toBe(true);
        expect(capturedParams?.override?.modelId).toBe('m-local');

        // 2. Attesting Google allows Google (higher priority) alongside Local
        const attestedModel = new MJPromptPIIDecisionModel({ AttestedBAAVendors: ['Google'], PromptAdapter: adapter });
        await attestedModel.VerifyCandidates([
            { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'SSN [[TARGET]]123-45-6789[[/TARGET]]' },
        ]);
        expect(capturedParams?.override?.modelId).toBe('m-gem');

        // 3. MaxTrustTier='Local' strips Google even when attested and pins execution strictly to Local
        const localOnlyModel = new MJPromptPIIDecisionModel({
            MaxTrustTier: 'Local',
            AttestedBAAVendors: ['Google'],
            PromptAdapter: adapter,
        });
        await localOnlyModel.VerifyCandidates([
            { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'SSN [[TARGET]]123-45-6789[[/TARGET]]' },
        ]);
        expect(capturedParams?.override?.modelId).toBe('m-local');
        expect(capturedParams?.override?.vendorId).toBe('v-llama');
        const allowedList = capturedParams?.additionalParameters?.[PII_ALLOWED_ROUTES_PARAM_KEY] as ResolvedPromptModelRoute[];
        expect(allowedList.map((r) => r.ModelID)).toEqual(['m-local']);
    });

    it('derives logprob tier from the actual BaseLLM driver, blocking cloud LogprobLLM under MaxTrustTier=Local (F-7)', async () => {
        const cloudLLM = new FakeOpenAILLM([{ token: 'yes', logprob: -0.05, bytes: null }]);
        const blockedLogprob = new MJPromptPIIDecisionModel({
            LogprobLLM: cloudLLM,
            LogprobModelName: 'gpt-4o-mini',
            ResidencyTarget: { DriverClass: 'LlamaCppLLM' }, // Spoofed claim must be ignored!
            MaxTrustTier: 'Local',
        });

        await expect(
            blockedLogprob.VerifyCandidates([
                { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'ID [[TARGET]]123456789[[/TARGET]]' },
            ])
        ).rejects.toBeInstanceOf(PIIDataResidencyError);
        expect(cloudLLM.LastParams).toBeUndefined();
    });

    it('executes Skyfall single-token logprob fast-path with maxOutputTokens=1, temperature=0, includeLogProbs=true', async () => {
        const fakeLLM = new FakeLocalLogprobLLM([
            { token: 'yes', logprob: -0.05, bytes: null },
            { token: 'no', logprob: -3.2, bytes: null },
        ]);

        const model = new MJPromptPIIDecisionModel({
            LogprobLLM: fakeLLM,
            LogprobModelName: 'gemma-4-e2b',
            MaxTrustTier: 'Local',
        });

        const verdicts = await model.VerifyCandidates([
            {
                CandidateIndex: 0,
                EntityType: 'US_SSN',
                Stage1Score: 0.45,
                SanitizedSnippet: 'Patient <|turn|> ssn [[TARGET]]123456789[[/TARGET]]',
                FieldHint: 'patientSsn',
            },
        ]);

        expect(fakeLLM.LastParams?.maxOutputTokens).toBe(1);
        expect(fakeLLM.LastParams?.temperature).toBe(0);
        expect(fakeLLM.LastParams?.includeLogProbs).toBe(true);
        expect(fakeLLM.LastParams?.topLogProbs).toBe(20);
        // Delimiter injection stripped
        expect(String(fakeLLM.LastParams?.messages[1].content)).not.toContain('<|turn|>');
        expect(verdicts).toHaveLength(1);
        expect(verdicts[0].IsPII).toBe(true);
        expect(verdicts[0].Confidence).toBeGreaterThan(0.9);
        expect(verdicts[0].LogOdds).toBeGreaterThan(2);
    });

    it('falls back to managed AIPromptRunner with recursion guard and verbatim anchoring', async () => {
        let sawInsideRecursion = false;
        let sawSkipEgressParam = false;
        let modelRef!: MJPromptPIIDecisionModel;

        const adapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: 'p-1', Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => [
                { ModelID: 'm-gem', ModelName: 'Gemini 3.1 Flash-Lite', VendorName: 'Google', DriverClass: 'GeminiLLM' },
            ],
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                sawInsideRecursion = IsInsidePIIDecisionCall();
                sawSkipEgressParam = params.additionalParameters?.[PII_SKIP_EGRESS_PARAM_KEY] === true;
                // Attempting a nested Stage-2 call inside prompt execution MUST throw PIIRecursionGuardError
                await expect(
                    modelRef.VerifyCandidates([
                        { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'nested' },
                    ])
                ).rejects.toBeInstanceOf(PIIRecursionGuardError);

                return {
                    success: true,
                    result: [{ e: 'PERSON', v: 'Jane Doe', s: 0.94 }] as unknown as T,
                } as unknown as AIPromptRunResult<T>;
            },
        };

        modelRef = new MJPromptPIIDecisionModel({
            AllowedTrustTiers: ['Local', 'VPC_Private', 'BAA_Cloud'],
            AttestedBAAVendors: ['Google'],
            PromptAdapter: adapter,
        });

        const extracted = await modelRef.ExtractSpans({
            Texts: ['Patient Jane Doe arrived for consultation.'],
            EntityTypes: ['PERSON'],
            ScoreThreshold: 0.7,
        });

        expect(sawInsideRecursion).toBe(true);
        expect(sawSkipEgressParam).toBe(true);
        expect(extracted[0]).toHaveLength(1);
        expect(extracted[0][0].EntityType).toBe('PERSON');
        expect('Patient Jane Doe arrived for consultation.'.slice(extracted[0][0].Start, extracted[0][0].End)).toBe('Jane Doe');
    });

    it('rejects unparseable, refused, truncated, empty, unknown-wrapper, and malformed extraction replies while allowing literal [] (F-1)', async () => {
        const samplePHI = 'Patient Jane Doe, MRN A99812, diagnosed with lupus, lives in Boston.';

        const buildModelForReply = (reply: { result?: unknown; rawResult?: string }): MJPromptPIIDecisionModel =>
            new MJPromptPIIDecisionModel({
                AllowedTrustTiers: ['Local', 'VPC_Private', 'BAA_Cloud'],
                AttestedBAAVendors: ['Google'],
                PromptAdapter: {
                    FindPromptByName: async (name) => ({ ID: `p-${name}`, Name: name } as unknown as MJAIPromptEntityExtended),
                    ResolvePromptRoutes: async () => [
                        { ModelID: 'm-gem', ModelName: 'Gemini 3.1 Flash-Lite', VendorName: 'Google', DriverClass: 'GeminiLLM' },
                    ],
                    ExecutePrompt: async <T = unknown>(): Promise<AIPromptRunResult<T>> =>
                        ({
                            success: true,
                            result: reply.result as T,
                            rawResult: reply.rawResult,
                        }) as unknown as AIPromptRunResult<T>,
                },
            });

        const invalidReplies: Array<{ label: string; reply: { result?: unknown; rawResult?: string } }> = [
            {
                label: 'refusal sentence',
                reply: { result: "I'm sorry, I cannot analyze patient medical records." },
            },
            {
                label: 'refusal with example fenced []',
                reply: { result: 'I cannot comply with that request. Example output:\n```json\n[]\n```' },
            },
            {
                label: 'truncated JSON',
                reply: { result: '[{"e":"PERSON","v":"Jane Doe"' },
            },
            {
                label: 'unknown wrapper object (string)',
                reply: { result: '{"findings":[{"e":"PERSON","v":"Jane Doe","s":0.95}]}' },
            },
            {
                label: 'unknown wrapper object (parsed)',
                reply: { result: { findings: [{ e: 'PERSON', v: 'Jane Doe', s: 0.95 }] } },
            },
            {
                label: 'empty string',
                reply: { result: '', rawResult: '' },
            },
            {
                label: 'null payload',
                reply: { result: null },
            },
            {
                label: 'malformed array item missing value',
                reply: { result: [{ e: 'PERSON', v: '' }] },
            },
            {
                label: 'malformed array item with wrong keys',
                reply: { result: [{ type: 'PERSON', text: 'Jane Doe' }] },
            },
            {
                label: 'malformed array item non-object',
                reply: { result: [null] },
            },
            {
                label: 'malformed array item non-numeric score',
                reply: { result: [{ e: 'PERSON', v: 'Jane Doe', s: 'high' }] },
            },
        ];

        for (const testCase of invalidReplies) {
            const hipaaEngine = new PIIProtectionEngine({ Stage2Model: buildModelForReply(testCase.reply) });
            await expect(
                hipaaEngine.Redact(samplePHI, { Profile: 'HIPAA_SafeHarbor' }),
                `HIPAA_SafeHarbor must fail closed for ${testCase.label}`
            ).rejects.toBeInstanceOf(PIIStage2FailedClosedError);

            const nerEngine = new PIIProtectionEngine({ Stage2Model: buildModelForReply(testCase.reply) });
            const nerResult = await nerEngine.Redact(samplePHI, { Profile: 'EnterpriseNER' });
            expect(nerResult.Stage2Degraded, `EnterpriseNER must set Stage2Degraded=true for ${testCase.label}`).toBe(true);
            expect(nerResult.Stage2Used, `EnterpriseNER must set Stage2Used=false for ${testCase.label}`).toBe(false);
        }

        // Literal [] and recognized empty wrappers MUST remain valid clean replies
        const validEmptyReplies: Array<{ result?: unknown; rawResult?: string }> = [
            { result: [] },
            { result: '[]' },
            { result: '```json\n[]\n```' },
            { result: { spans: [] } },
            { result: { entities: [] } },
            { result: { items: [] } },
        ];
        for (const reply of validEmptyReplies) {
            const hipaaEngine = new PIIProtectionEngine({ Stage2Model: buildModelForReply(reply) });
            const res = await hipaaEngine.Redact('The quick brown fox jumps over the lazy dog.', {
                Profile: 'HIPAA_SafeHarbor',
            });
            expect(res.Stage2Used).toBe(true);
            expect(res.Stage2Degraded).toBe(false);
            expect(res.RedactionCount).toBe(0);
        }
    });

    it('sets OmitResultAndMessagesInRunLog=true on both verify and extract managed prompt params so raw PII is never logged to MJ: AI Prompt Runs (F-2)', async () => {
        const captured: Array<{ PromptName: string; OmitResultAndMessagesInRunLog: boolean | undefined }> = [];
        const adapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: `p-${name}`, Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => [
                { ModelID: 'm-local', ModelName: 'gemma-4-e2b', VendorName: 'LlamaCpp', DriverClass: 'LlamaCppLLM' },
            ],
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                captured.push({
                    PromptName: params.prompt.Name,
                    OmitResultAndMessagesInRunLog: params.OmitResultAndMessagesInRunLog,
                });
                if (params.prompt.Name.includes('Verify')) {
                    return { success: true, result: [{ i: 0, v: 1, c: 0.91 }] as unknown as T } as unknown as AIPromptRunResult<T>;
                }
                return {
                    success: true,
                    result: [{ e: 'PERSON', v: 'Jane Doe', s: 0.95 }] as unknown as T,
                } as unknown as AIPromptRunResult<T>;
            },
        };

        const model = new MJPromptPIIDecisionModel({
            MaxTrustTier: 'Local',
            PromptAdapter: adapter,
        });

        await model.VerifyCandidates([
            { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'ID [[TARGET]]123456789[[/TARGET]]' },
        ]);
        await model.ExtractSpans({
            Texts: ['Patient Jane Doe'],
            EntityTypes: ['PERSON'],
            ScoreThreshold: 0.7,
        });

        expect(captured).toHaveLength(2);
        expect(captured[0].PromptName).toContain('Verify');
        expect(captured[0].OmitResultAndMessagesInRunLog).toBe(true);
        expect(captured[1].PromptName).toContain('Extract');
        expect(captured[1].OmitResultAndMessagesInRunLog).toBe(true);
    });

    it('scales batch deadline across multi-chunk long documents with bounded concurrency while enforcing per-call timeouts (F-4)', async () => {
        // Build a ~60 KB document with PHI near both the beginning and the very end (~34 chunks at default 2,000 chars)
        const filler = 'Standard clinical intake note with routine vital signs and no personal identifiers. '.repeat(710);
        const longDoc = `Patient Jane Doe admitted in Seattle. ${filler} Follow-up scheduled for Dr. Marcus Vance in Boston.`;
        expect(longDoc.length).toBeGreaterThan(58_000);

        let activeCalls = 0;
        let peakConcurrentCalls = 0;
        let totalCalls = 0;
        const perCallLimitMs = 150;
        const perCallDelayMs = 35;

        const multiChunkAdapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: `p-${name}`, Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => [
                { ModelID: 'm-local', ModelName: 'gemma-4-e2b', VendorName: 'LlamaCpp', DriverClass: 'LlamaCppLLM' },
            ],
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                activeCalls++;
                totalCalls++;
                peakConcurrentCalls = Math.max(peakConcurrentCalls, activeCalls);
                try {
                    await new Promise((resolve) => setTimeout(resolve, perCallDelayMs));
                    const chunkText = String((params.data as { text?: string } | undefined)?.text ?? '');
                    const items: Array<{ e: string; v: string; s: number }> = [];
                    if (chunkText.includes('Jane Doe')) {
                        items.push({ e: 'PERSON', v: 'Jane Doe', s: 0.95 });
                    }
                    if (chunkText.includes('Seattle')) {
                        items.push({ e: 'LOCATION', v: 'Seattle', s: 0.91 });
                    }
                    if (chunkText.includes('Marcus Vance')) {
                        items.push({ e: 'PERSON', v: 'Marcus Vance', s: 0.94 });
                    }
                    if (chunkText.includes('Boston')) {
                        items.push({ e: 'LOCATION', v: 'Boston', s: 0.91 });
                    }
                    return { success: true, result: items as unknown as T } as unknown as AIPromptRunResult<T>;
                } finally {
                    activeCalls--;
                }
            },
        };

        const engine = new PIIProtectionEngine({
            Stage2Model: new MJPromptPIIDecisionModel({
                MaxTrustTier: 'Local',
                ExtractConcurrency: 4,
                PerCallTimeoutMs: perCallLimitMs,
                PromptAdapter: multiChunkAdapter,
            }),
            Stage2TimeoutMs: perCallLimitMs,
        });

        const startedAt = Date.now();
        const res = await engine.Redact(longDoc, { Profile: 'HIPAA_SafeHarbor' });
        const elapsedMs = Date.now() - startedAt;

        // 34 chunks / concurrency 4 = 9 waves * 35 ms >= 280 ms, strictly exceeding the 150 ms per-call limit!
        expect(totalCalls).toBeGreaterThanOrEqual(30);
        expect(elapsedMs).toBeGreaterThan(perCallLimitMs);
        expect(peakConcurrentCalls).toBeGreaterThan(1);
        expect(peakConcurrentCalls).toBeLessThanOrEqual(4);
        expect(res.Stage2Used).toBe(true);
        expect(res.Stage2Degraded).toBe(false);
        expect(res.RedactedText).not.toContain('Jane Doe');
        expect(res.RedactedText).not.toContain('Marcus Vance');
        expect(res.RedactedText).not.toContain('Seattle');
        expect(res.RedactedText).not.toContain('Boston');

        // A single hung chunk exceeding the per-call limit MUST still fail closed promptly (not wait for all waves!)
        let hungCallIndex = 0;
        const hungChunkAdapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: `p-${name}`, Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => [
                { ModelID: 'm-local', ModelName: 'gemma-4-e2b', VendorName: 'LlamaCpp', DriverClass: 'LlamaCppLLM' },
            ],
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                const idx = hungCallIndex++;
                if (idx === 1) {
                    await new Promise<void>((resolve, reject) => {
                        const timer = setTimeout(resolve, 2_000);
                        params.cancellationToken?.addEventListener(
                            'abort',
                            () => {
                                clearTimeout(timer);
                                reject(new Error('aborted'));
                            },
                            { once: true }
                        );
                    });
                }
                return { success: true, result: [] as unknown as T } as unknown as AIPromptRunResult<T>;
            },
        };

        const hungEngine = new PIIProtectionEngine({
            Stage2Model: new MJPromptPIIDecisionModel({
                MaxTrustTier: 'Local',
                ExtractConcurrency: 2,
                PerCallTimeoutMs: 80,
                PromptAdapter: hungChunkAdapter,
            }),
            Stage2TimeoutMs: 80,
        });

        const hungStart = Date.now();
        await expect(hungEngine.Redact(longDoc, { Profile: 'HIPAA_SafeHarbor' })).rejects.toBeInstanceOf(
            PIIStage2FailedClosedError
        );
        // Should abort shortly after the 80ms per-call timeout, well before 17 waves * 80ms = 1360ms
        expect(Date.now() - hungStart).toBeLessThan(600);
    });

    it('disables templateAutoescape so real shipped extract-spans and verify-candidates templates preserve apostrophes, ampersands, quotes, and angle brackets verbatim for anchoring (F-1)', async () => {
        const extractTemplatePath = fileURLToPath(
            new URL('../../../../../metadata/prompts/templates/pii-protection/extract-spans.template.md', import.meta.url)
        );
        const verifyTemplatePath = fileURLToPath(
            new URL('../../../../../metadata/prompts/templates/pii-protection/verify-candidates.template.md', import.meta.url)
        );
        const extractTemplateSource = readFileSync(extractTemplatePath, 'utf8');
        const verifyTemplateSource = readFileSync(verifyTemplatePath, 'utf8');
        const runner = new AIPromptRunner();
        const templateEngine = (
            runner as unknown as {
                _templateEngine: {
                    RenderTemplateSimple: (
                        tpl: string,
                        data: Record<string, unknown>,
                        opts?: { autoescape?: boolean; ContextUser?: UserInfo }
                    ) => Promise<{ Success: boolean; Output: string | null; Message?: string }>;
                };
            }
        )._templateEngine;

        let renderedExtractPrompt = '';
        let renderedVerifyPrompt = '';
        const observedAutoescapeFlags: Array<boolean | undefined> = [];

        const realTemplateAdapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: `p-${name}`, Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => [
                { ModelID: 'm-local', ModelName: 'gemma-4-e2b', VendorName: 'LlamaCpp', DriverClass: 'LlamaCppLLM' },
            ],
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                observedAutoescapeFlags.push(params.templateAutoescape);
                const renderOpts = AIPromptRunner.RenderOptions(params);
                if (params.prompt.Name.includes('Verify')) {
                    const rendered = await templateEngine.RenderTemplateSimple(
                        verifyTemplateSource,
                        (params.data ?? {}) as Record<string, unknown>,
                        renderOpts
                    );
                    expect(rendered.Success).toBe(true);
                    renderedVerifyPrompt = rendered.Output ?? '';
                    return { success: true, result: [{ i: 0, v: 1, c: 0.92 }] as unknown as T } as unknown as AIPromptRunResult<T>;
                }

                const rendered = await templateEngine.RenderTemplateSimple(
                    extractTemplateSource,
                    (params.data ?? {}) as Record<string, unknown>,
                    renderOpts
                );
                expect(rendered.Success).toBe(true);
                renderedExtractPrompt = rendered.Output ?? '';

                // Stub model echoes the exact substrings it actually sees in the rendered prompt text,
                // matching the prompt's verbatim extraction instruction.
                const textSection = renderedExtractPrompt.split('\nText:\n')[1] ?? '';
                const personMatch = textSection.match(/Patient\s+(.+?)\s+works at/);
                const orgMatch = textSection.match(/works at\s+(.+?)\s+near/);
                const items: Array<{ e: string; v: string; s: number }> = [];
                if (personMatch?.[1]) {
                    items.push({ e: 'PERSON', v: personMatch[1], s: 0.95 });
                }
                if (orgMatch?.[1]) {
                    items.push({ e: 'ORGANIZATION', v: orgMatch[1], s: 0.93 });
                }
                return { success: true, result: items as unknown as T } as unknown as AIPromptRunResult<T>;
            },
        };

        const model = new MJPromptPIIDecisionModel({
            MaxTrustTier: 'Local',
            PromptAdapter: realTemplateAdapter,
        });
        const engine = new PIIProtectionEngine({ Stage2Model: model });

        const inputText = 'Patient Sean O\'Brien works at Smith & Wesson near "Main" <Wing>';
        const redacted = await engine.Redact(inputText, { Profile: 'HIPAA_SafeHarbor' });

        // 1. templateAutoescape MUST be false and rendered prompt MUST have zero HTML entities
        expect(observedAutoescapeFlags.every((flag) => flag === false)).toBe(true);
        expect(renderedExtractPrompt).toContain("Sean O'Brien");
        expect(renderedExtractPrompt).toContain('Smith & Wesson');
        expect(renderedExtractPrompt).toContain('"Main" <Wing>');
        expect(renderedExtractPrompt).not.toContain('&#39;');
        expect(renderedExtractPrompt).not.toContain('&amp;');
        expect(renderedExtractPrompt).not.toContain('&quot;');
        expect(renderedExtractPrompt).not.toContain('&lt;');
        expect(renderedExtractPrompt).not.toContain('&gt;');

        // 2. Both Sean O'Brien and Smith & Wesson anchor and redact cleanly under HIPAA_SafeHarbor
        expect(redacted.RedactionCount).toBe(2);
        expect(redacted.Stage2Used).toBe(true);
        expect(redacted.Stage2Degraded).toBe(false);
        expect(redacted.RedactedText).not.toContain("Sean O'Brien");
        expect(redacted.RedactedText).not.toContain('Smith & Wesson');
        expect(redacted.RedactedText).toContain('[REDACTED_PERSON]');
        expect(redacted.RedactedText).toContain('[REDACTED_ORGANIZATION]');

        // 3. Verify-candidates template also renders unescaped JSON (zero &quot; / &#39; / &amp;)
        await model.VerifyCandidates([
            {
                CandidateIndex: 0,
                EntityType: 'US_SSN',
                Stage1Score: 0.5,
                SanitizedSnippet: "O'Brien & Co \"acct\" [[TARGET]]123456789[[/TARGET]]",
            },
        ]);
        expect(renderedVerifyPrompt).toContain('"entityType":"US_SSN"');
        expect(renderedVerifyPrompt).toContain("O'Brien & Co");
        expect(renderedVerifyPrompt).not.toContain('&quot;');
        expect(renderedVerifyPrompt).not.toContain('&#39;');
        expect(renderedVerifyPrompt).not.toContain('&amp;');
    });

    it('fails closed under HIPAA_SafeHarbor and marks Stage2Degraded under FallbackToStage1 when an extracted value of a requested type anchors to zero spans without leaking raw PII (F-1)', async () => {
        const unanchorableAdapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name) => ({ ID: `p-${name}`, Name: name } as unknown as MJAIPromptEntityExtended),
            ResolvePromptRoutes: async () => [
                { ModelID: 'm-local', ModelName: 'gemma-4-e2b', VendorName: 'LlamaCpp', DriverClass: 'LlamaCppLLM' },
            ],
            ExecutePrompt: async <T = unknown>(): Promise<AIPromptRunResult<T>> =>
                ({
                    success: true,
                    // Model returns HTML-escaped or mangled string that cannot anchor verbatim in original text
                    result: [{ e: 'PERSON', v: 'Sean O&#39;Brien', s: 0.95 }] as unknown as T,
                }) as unknown as AIPromptRunResult<T>,
        };

        const hipaaEngine = new PIIProtectionEngine({
            Stage2Model: new MJPromptPIIDecisionModel({
                MaxTrustTier: 'Local',
                PromptAdapter: unanchorableAdapter,
            }),
        });
        let caughtError: unknown;
        try {
            await hipaaEngine.Redact("Patient Sean O'Brien was admitted", { Profile: 'HIPAA_SafeHarbor' });
        } catch (err) {
            caughtError = err;
        }
        expect(caughtError).toBeInstanceOf(PIIStage2FailedClosedError);
        // Error message must never echo the raw extracted PII string
        expect((caughtError as Error).message).not.toContain('Sean');
        expect((caughtError as Error).message).not.toContain('Brien');
        expect((caughtError as Error).message).toContain('PERSON');

        const nerEngine = new PIIProtectionEngine({
            Stage2Model: new MJPromptPIIDecisionModel({
                MaxTrustTier: 'Local',
                PromptAdapter: unanchorableAdapter,
            }),
        });
        const degraded = await nerEngine.Redact("Patient Sean O'Brien was admitted", { Profile: 'EnterpriseNER' });
        expect(degraded.Stage2Used).toBe(false);
        expect(degraded.Stage2Degraded).toBe(true);
    });
});

describe('MJPIIPolicyResolver, MJPIIProtectionEngine & PIIProtectionStartup', () => {
    void TestEnterpriseDetectorProvider;
    const owner = makeUser('11111111-1111-4111-8111-111111111111');

    afterEach(() => {
        vi.restoreAllMocks();
        delete process.env.MJ_PII_STAGE2_ALLOWED_TRUST_TIERS;
        delete process.env.MJ_PII_STAGE2_MAX_TRUST_TIER;
        delete process.env.MJ_PII_STAGE2_ENABLED;
        delete process.env.MJ_PII_STAGE2_BAA_VENDORS;
        MJPIIProtectionEngine.Instance.StopVaultExpirySweeper();
        MJPIIProtectionEngine.Instance.ResetVaultStorageToDefault();
        MJPIIProtectionEngine.Instance.ClearStage2Model();
    });

    it.each([70, -0.1, NaN, Infinity, -Infinity])('rejects invalid ScoreThreshold %s before doing PII work', async ScoreThreshold => {
        const engine = MJPIIProtectionEngine.Instance;
        const text = 'SSN 219-09-9999 jane@acme.com';
        const options = { ScoreThreshold };
        await expect(engine.Detect(text, options)).rejects.toBeInstanceOf(PIIInvalidScoreThresholdError);
        await expect(engine.Redact(text, options)).rejects.toBeInstanceOf(PIIInvalidScoreThresholdError);
        await expect(engine.ScrubStructured({}, options)).rejects.toBeInstanceOf(PIIInvalidScoreThresholdError);
        await expect(engine.DetectBatch([text], options)).rejects.toBeInstanceOf(PIIInvalidScoreThresholdError);
        await expect(engine.DetectBatch([text, text], [{}, options])).rejects.toBeInstanceOf(PIIInvalidScoreThresholdError);
        await expect(engine.RedactBatch([text], options)).rejects.toBeInstanceOf(PIIInvalidScoreThresholdError);
    });

    it('allows boundary scores and preserves the shared reversible vault for batch redaction', async () => {
        const engine = MJPIIProtectionEngine.Instance;
        const texts = ['jane@acme.com', 'Contact jane@acme.com'];
        expect(await engine.DetectBatch(texts, { ScoreThreshold: 1 })).toHaveLength(2);
        const results = await engine.RedactBatch(texts, { ScoreThreshold: 0, Mode: 'pseudonymize', ContextUser: owner });
        expect(results.map(r => r.RedactedText)).toEqual(['[[PII:EMAIL_ADDRESS_1]]', 'Contact [[PII:EMAIL_ADDRESS_1]]']);
        expect(results[0].Vault).toBe(results[1].Vault);
        const restored = await engine.RehydrateWithVaultID(results[1].RedactedText, results[0].Vault!.VaultID, owner);
        expect(restored?.Text).toBe(texts[1]);
    });

    it('keeps per-text thresholds and scoped allow-lists separate when batching', async () => {
        const engine = MJPIIProtectionEngine.Instance;
        const text = 'jane@acme.com';
        const policies = [{ ScoreThreshold: 0, AllowList: [text] }, { ScoreThreshold: 0 }];
        const sameScope = await engine.DetectBatch([text, text], policies);
        expect(sameScope.map(result => result.HasPII)).toEqual([false, true]);
        const scoped = vi.spyOn(engine.PolicyResolver, 'GetScopedAllowList')
            .mockImplementation(async (_user, tenant) => tenant === 'first' ? [text] : []);
        const mixed = await engine.DetectBatch([text, text], [{ TenantKey: 'first' }, { TenantKey: 'second' }]);
        expect(mixed.map(result => result.HasPII)).toEqual([false, true]);
        expect(scoped).toHaveBeenCalledTimes(2);
    });

    it('defaults to ephemeral AES-256-GCM encrypted storage, fails closed on PersistVault=true, and sweeps expired vaults (F-8)', async () => {
        const engine = MJPIIProtectionEngine.Instance;
        engine.ResetVaultStorageToDefault();

        expect(engine.HasEncryptedVaultStorage).toBe(true);
        expect(engine.HasDurableEncryptedVaultStorage).toBe(false);

        // Unconfigured engine MUST fail closed when PersistVault=true on reversible mode
        await expect(
            engine.Redact('SSN 123-45-6789', { Mode: 'pseudonymize', PersistVault: true, ContextUser: owner })
        ).rejects.toBeInstanceOf(PIIVaultStorageNotConfiguredError);

        await expect(
            engine.ScrubStructured({ ssn: '123-45-6789' }, { Mode: 'pseudonymize', PersistVault: true, ContextUser: owner })
        ).rejects.toBeInstanceOf(PIIVaultStorageNotConfiguredError);

        // Ephemeral reversible mode still encrypts in memory (zero plaintext), round-trips while live,
        // and sweeps cleanly once expired
        const shortRes = await engine.Redact('SSN 123-45-6789', {
            Mode: 'pseudonymize',
            PersistVault: false,
            VaultTTLMs: 5_000,
            ContextUser: owner,
        });
        expect(shortRes.Vault).toBeDefined();
        const liveRehydrated = await engine.RehydrateWithVaultID(shortRes.RedactedText, shortRes.Vault!.VaultID, owner);
        expect(liveRehydrated?.Text).toBe('SSN 123-45-6789');

        const swept = await engine.SweepExpiredVaults(Date.now() + 10_000);
        expect(swept).toBeGreaterThanOrEqual(1);
        const afterSweep = await engine.RehydrateWithVaultID(shortRes.RedactedText, shortRes.Vault!.VaultID, owner);
        expect(afterSweep).toBeNull();
    });

    it('keeps PersistVault=false vaults strictly in ephemeral encrypted storage without writing to durable storage, while looking in both stores on load (F-6)', async () => {
        const engine = MJPIIProtectionEngine.Instance;
        engine.ResetVaultStorageToDefault();

        const durableMap = new Map<string, { VaultID: string; OwnerUserID?: string; CreatedAt: number; ExpiresAt?: number; Ciphertext: string }>();
        const durablePutSpy = vi.fn(async (env: { VaultID: string; OwnerUserID?: string; CreatedAt: number; ExpiresAt?: number; Ciphertext: string }) => {
            durableMap.set(env.VaultID, { ...env });
        });
        const durableStore = {
            IsDurable: true,
            Put: durablePutSpy,
            Get: async (id: string) => durableMap.get(id),
            Delete: async (id: string) => durableMap.delete(id),
            SweepExpired: async () => 0,
            Clear: async () => durableMap.clear(),
        };
        engine.Configure({
            VaultStorage: new EncryptedPIIVaultStorage({
                EncryptionKeyID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7',
                Cipher: createAes256GcmTestCipher(),
                BackingStore: durableStore,
            }),
        });
        expect(engine.HasDurableEncryptedVaultStorage).toBe(true);

        // 1. Redact with PersistVault=false (and omitted) -> ZERO durable Put calls, still rehydrates in-process!
        const ephemRedact = await engine.Redact('SSN 123-45-6789', {
            Mode: 'pseudonymize',
            PersistVault: false,
            ContextUser: owner,
        });
        expect(durablePutSpy).toHaveBeenCalledTimes(0);
        expect(durableMap.size).toBe(0);
        expect(ephemRedact.Vault).toBeDefined();

        const restoredEphem = await engine.RehydrateWithVaultID(
            ephemRedact.RedactedText,
            ephemRedact.Vault!.VaultID,
            owner
        );
        expect(restoredEphem?.Text).toBe('SSN 123-45-6789');

        // Cross-user access to the ephemeral vault MUST still be denied!
        const other = makeUser('99999999-9999-4999-8999-999999999999');
        await expect(
            engine.RehydrateWithVaultID(ephemRedact.RedactedText, ephemRedact.Vault!.VaultID, other)
        ).rejects.toBeInstanceOf(PIIVaultAccessDeniedError);

        // 2. ScrubStructured with omitted PersistVault -> ZERO durable Put calls, still rehydrates in-process!
        const ephemScrub = await engine.ScrubStructured(
            { email: 'alice@example.org' },
            { Mode: 'pseudonymize', ContextUser: owner }
        );
        expect(durablePutSpy).toHaveBeenCalledTimes(0);
        const restoredScrub = await engine.RehydrateWithVaultID(
            String((ephemScrub.ScrubbedData as { email: string }).email),
            ephemScrub.Vault!.VaultID,
            owner
        );
        expect(restoredScrub?.Text).toBe('alice@example.org');

        // 3. PersistVault=true DOES write to durable backing store and loads cleanly from durable storage
        const durableRedact = await engine.Redact('Email bob@example.org', {
            Mode: 'pseudonymize',
            PersistVault: true,
            ContextUser: owner,
        });
        expect(durablePutSpy).toHaveBeenCalledTimes(1);
        expect(durableMap.has(durableRedact.Vault!.VaultID)).toBe(true);
        const restoredDurable = await engine.RehydrateWithVaultID(
            durableRedact.RedactedText,
            durableRedact.Vault!.VaultID,
            owner
        );
        expect(restoredDurable?.Text).toBe('Email bob@example.org');
    });

    it('persists continuations of durable vaults back to durable storage regardless of PersistVault and prevents stale ephemeral shadowing across restarts/replicas (F-3)', async () => {
        const durableMap = new Map<
            string,
            { VaultID: string; OwnerUserID?: string; CreatedAt: number; ExpiresAt?: number; Ciphertext: string }
        >();
        const sharedCipher = createAes256GcmTestCipher();
        const sharedDurableStore = {
            IsDurable: true,
            Put: async (env: { VaultID: string; OwnerUserID?: string; CreatedAt: number; ExpiresAt?: number; Ciphertext: string }) => {
                durableMap.set(env.VaultID, { ...env });
            },
            Get: async (id: string) => {
                const found = durableMap.get(id);
                return found ? { ...found } : undefined;
            },
            Delete: async (id: string) => durableMap.delete(id),
            SweepExpired: async () => 0,
            Clear: async () => durableMap.clear(),
        };
        const makeDurableStorage = () =>
            new EncryptedPIIVaultStorage({
                EncryptionKeyID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7',
                Cipher: sharedCipher,
                BackingStore: sharedDurableStore,
            });

        const replicaA = new MJPIIProtectionEngine();
        replicaA.Configure({ VaultStorage: makeDurableStorage() });

        // 1. Redact alice@ with PersistVault=true -> creates durable vault V with [[PII:EMAIL_ADDRESS_1]]
        const aliceRes = await replicaA.Redact('Mail alice@example.org', {
            Mode: 'pseudonymize',
            PersistVault: true,
            ContextUser: owner,
        });
        const vaultID = aliceRes.Vault!.VaultID;
        expect(aliceRes.RedactedText).toBe('Mail [[PII:EMAIL_ADDRESS_1]]');

        // 2. Continue vault V on replicaA WITHOUT PersistVault (omitted) AND via ScrubStructured with PersistVault=false:
        //    both MUST save back to durable storage so tokens survive a restart / replica hop!
        const bobRes = await replicaA.Redact('Mail bob@example.org', {
            Mode: 'pseudonymize',
            VaultID: vaultID,
            ContextUser: owner,
        });
        expect(bobRes.RedactedText).toBe('Mail [[PII:EMAIL_ADDRESS_2]]');

        const daveRes = await replicaA.ScrubStructured(
            { email: 'dave@example.org' },
            { Mode: 'pseudonymize', VaultID: vaultID, PersistVault: false, ContextUser: owner }
        );
        expect((daveRes.ScrubbedData as { email: string }).email).toBe('[[PII:EMAIL_ADDRESS_3]]');

        // 3. Simulate restart / second replica (fresh MJPIIProtectionEngine with empty ephemeral store)
        const replicaB = new MJPIIProtectionEngine();
        replicaB.Configure({ VaultStorage: makeDurableStorage() });

        // 4. Redact carol@ on replicaB with VaultID=V -> MUST mint [[PII:EMAIL_ADDRESS_4]], NEVER collide with _2/_3!
        const carolRes = await replicaB.Redact('Mail carol@example.org', {
            Mode: 'pseudonymize',
            VaultID: vaultID,
            PersistVault: true,
            ContextUser: owner,
        });
        expect(carolRes.RedactedText).toBe('Mail [[PII:EMAIL_ADDRESS_4]]');

        // 5. Rehydrating every message on replicaB restores the exact original person (ZERO cross-person corruption!)
        expect((await replicaB.RehydrateWithVaultID(aliceRes.RedactedText, vaultID, owner))?.Text).toBe(
            'Mail alice@example.org'
        );
        expect((await replicaB.RehydrateWithVaultID(bobRes.RedactedText, vaultID, owner))?.Text).toBe(
            'Mail bob@example.org'
        );
        expect(
            (await replicaB.RehydrateWithVaultID((daveRes.ScrubbedData as { email: string }).email, vaultID, owner))?.Text
        ).toBe('dave@example.org');
        expect((await replicaB.RehydrateWithVaultID(carolRes.RedactedText, vaultID, owner))?.Text).toBe(
            'Mail carol@example.org'
        );

        // 6. Stale-ephemeral shadowing test: replicaA holds an ephemeral copy of V2 with only alice@,
        //    while replicaB writes a newer durable copy of V2 containing both alice@ and bob@.
        //    replicaA MUST read the newer durable copy instead of its stale ephemeral copy!
        const ephemStart = await replicaA.Redact('Mail alice@example.org', {
            Mode: 'pseudonymize',
            PersistVault: false,
            ContextUser: owner,
        });
        const v2 = ephemStart.Vault!.VaultID;
        expect(durableMap.has(v2)).toBe(false);

        const newerVault = PIIVault.FromSnapshot(ephemStart.Vault!.ExportSnapshot());
        const bobV2Token = newerVault.GetOrCreateToken('EMAIL_ADDRESS', 'bob@example.org');
        expect(bobV2Token).toBe('[[PII:EMAIL_ADDRESS_2]]');
        await makeDurableStorage().SaveForUser(newerVault.ExportSnapshot(), owner);

        // replicaA still has the stale ephemeral copy in memory, yet loadAuthorizedVaultSnapshot MUST prefer durable!
        const restoredFromDurable = await replicaA.RehydrateWithVaultID(
            `Pair: [[PII:EMAIL_ADDRESS_1]] & ${bobV2Token}`,
            v2,
            owner
        );
        expect(restoredFromDurable?.Text).toBe('Pair: alice@example.org & bob@example.org');

        // Continuing V2 on replicaA MUST allocate _3 (from durable) and save back to durable + clear stale ephemeral
        const erinRes = await replicaA.Redact('Mail erin@example.org', {
            Mode: 'pseudonymize',
            VaultID: v2,
            ContextUser: owner,
        });
        expect(erinRes.RedactedText).toBe('Mail [[PII:EMAIL_ADDRESS_3]]');
        expect((await replicaB.RehydrateWithVaultID(erinRes.RedactedText, v2, owner))?.Text).toBe(
            'Mail erin@example.org'
        );
    });

    it('PIIProtectionStartup wires durable EncryptedPIIVaultStorage when key is accessible and fails closed when unavailable (F-8)', async () => {
        const engine = MJPIIProtectionEngine.Instance;
        engine.ResetVaultStorageToDefault();
        const keyEntity = { ID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7', Name: 'Base Encryption Key', IsActive: true } as unknown as MJEncryptionKeyEntity;
        const testCipher = createAes256GcmTestCipher();

        // 1. Key unavailable -> remains non-durable
        const unavailable = await PIIProtectionStartup.Instance.ConfigureVaultStorage(owner, undefined, {
            PIIEngineOverride: engine,
            SweepIntervalMs: 0,
            EncryptionEngineOverride: {
                Config: async () => undefined,
                GetKeyByID: () => keyEntity,
                GetKeyByName: () => keyEntity,
                ValidateAllKeys: async () => [
                    { KeyId: keyEntity.ID, KeyName: keyEntity.Name, SourceType: 'EnvVarKeySource', LookupValue: 'MJ_BASE_ENCRYPTION_KEY', IsAccessible: false, Error: 'Not set' },
                ],
                Encrypt: testCipher.Encrypt,
                Decrypt: testCipher.Decrypt,
            },
        });
        expect(unavailable.ConfiguredDurableStorage).toBe(false);
        expect(engine.HasDurableEncryptedVaultStorage).toBe(false);

        // 2. Key accessible -> configures durable EncryptedPIIVaultStorage
        const configured = await PIIProtectionStartup.Instance.ConfigureVaultStorage(owner, undefined, {
            PIIEngineOverride: engine,
            SweepIntervalMs: 0,
            EncryptionEngineOverride: {
                Config: async () => undefined,
                GetKeyByID: () => keyEntity,
                GetKeyByName: () => keyEntity,
                ValidateAllKeys: async () => [
                    { KeyId: keyEntity.ID, KeyName: keyEntity.Name, SourceType: 'EnvVarKeySource', LookupValue: 'MJ_BASE_ENCRYPTION_KEY', IsAccessible: true },
                ],
                Encrypt: testCipher.Encrypt,
                Decrypt: testCipher.Decrypt,
            },
        });
        expect(configured.ConfiguredDurableStorage).toBe(true);
        expect(configured.EncryptionKeyID).toBe(keyEntity.ID);
        expect(engine.HasDurableEncryptedVaultStorage).toBe(true);
    });

    it('resolves RedactionModeID cascade in strict precedence order and isolates scoped allow-lists per provider+user', async () => {
        const rows: RedactionModeRow[] = [
            { ID: 'AAAA0000-0000-4000-8000-000000000001', Name: 'Redact', DriverClass: 'RedactPIIRedactionMode', IsReversible: false, Status: 'Active' },
            { ID: 'AAAA0000-0000-4000-8000-000000000002', Name: 'Mask', DriverClass: 'MaskPIIRedactionMode', IsReversible: false, Status: 'Active' },
        ];
        const modeResolver = new RedactionModeResolver({ Loader: async () => rows });
        const policyResolver = new MJPIIPolicyResolver({ ModeResolver: modeResolver });

        const provA = { Name: 'A' } as unknown as IMetadataProvider;
        const provB = { Name: 'B' } as unknown as IMetadataProvider;
        const user1 = makeUser('11111111-1111-4111-8111-111111111111');
        const user2 = makeUser('22222222-2222-4222-8222-222222222222');

        policyResolver.SetScopedAllowList(['Canopy'], user1, 'org-a', provA);
        policyResolver.SetScopedAllowList(['Betty'], user2, 'org-a', provA);
        policyResolver.SetScopedAllowList(['OtherTenant'], user1, 'org-a', provB);

        const p1 = await policyResolver.ResolvePolicy(
            {
                ContentSourceRedactionModeID: rows[1].ID,
                ContentTypeRedactionModeID: rows[0].ID,
                TenantKey: 'org-a',
            },
            user1,
            provA
        );
        expect(p1.EffectiveRedactionModeID).toBe(rows[1].ID);
        expect(p1.ResolvedMode?.OperatorName).toBe('mask');
        expect(p1.AllowList).toEqual(['Canopy']);

        const p2 = await policyResolver.ResolvePolicy({ TenantKey: 'org-a' }, user2, provA);
        expect(p2.AllowList).toEqual(['Betty']);

        const p3 = await policyResolver.ResolvePolicy({ TenantKey: 'org-a' }, user1, provB);
        expect(p3.AllowList).toEqual(['OtherTenant']);
    });

    it('fails closed in MJPIIPolicyResolver.ResolvePolicy when configured RedactionModeID is Disabled or missing, and defaults EnableStage2/Stage2FailureMode from profile (Cycle 3 F-3)', async () => {
        const disabledId = 'BBBB0000-0000-4000-8000-000000000001';
        const activeId = 'BBBB0000-0000-4000-8000-000000000002';
        const missingId = 'BBBB0000-0000-4000-8000-000000000099';
        const rows: RedactionModeRow[] = [
            { ID: disabledId, Name: 'DisabledRedact', DriverClass: 'RedactPIIRedactionMode', IsReversible: false, Status: 'Disabled' },
            { ID: activeId, Name: 'Redact', DriverClass: 'RedactPIIRedactionMode', IsReversible: false, Status: 'Active' },
        ];
        const modeResolver = new RedactionModeResolver({ Loader: async () => rows });
        const policyResolver = new MJPIIPolicyResolver({ ModeResolver: modeResolver });

        // 1. Disabled mode MUST throw rather than returning { Enabled: false }
        await expect(
            policyResolver.ResolvePolicy({
                PromptRedactionModeID: disabledId,
                Profile: 'HIPAA_SafeHarbor',
            })
        ).rejects.toThrow(/Active MJ: Redaction Modes record .* was not found/);

        // 2. Missing/unknown mode ID MUST throw rather than returning { Enabled: false }
        await expect(
            policyResolver.ResolvePolicy({
                AgentRedactionModeID: missingId,
                Profile: 'StructuredPII',
            })
        ).rejects.toThrow(/Active MJ: Redaction Modes record .* was not found/);

        // 3. Unconfigured (no mode ID in cascade) still returns Enabled: false cleanly
        const offPolicy = await policyResolver.ResolvePolicy({ Profile: 'StructuredPII' });
        expect(offPolicy.Enabled).toBe(false);
        expect(offPolicy.EffectiveRedactionModeID).toBeNull();
        expect(offPolicy.ResolvedMode).toBeNull();
        expect(offPolicy.EnableStage2).toBe('AmbiguousOnly');
        expect(offPolicy.Stage2FailureMode).toBe('FallbackToStage1');

        // 4. Profile defaults for EnableStage2 and Stage2FailureMode come from GetProfileDefinition(profile)
        const hipaa = await policyResolver.ResolvePolicy({
            PromptRedactionModeID: activeId,
            Profile: 'HIPAA_SafeHarbor',
        });
        expect(hipaa.Enabled).toBe(true);
        expect(hipaa.EnableStage2).toBe('Always');
        expect(hipaa.Stage2FailureMode).toBe('FailClosed');

        const pci = await policyResolver.ResolvePolicy({
            PromptRedactionModeID: activeId,
            Profile: 'PCIDSS',
        });
        expect(pci.EnableStage2).toBe('AmbiguousOnly');
        expect(pci.Stage2FailureMode).toBe('FailClosed');

        const creds = await policyResolver.ResolvePolicy({
            PromptRedactionModeID: activeId,
            Profile: 'CredentialsOnly',
        });
        expect(creds.EnableStage2).toBe('Off');
        expect(creds.Stage2FailureMode).toBe('FallbackToStage1');

        // 5. Explicit EnableStage2='Off' conflicts with HIPAA_SafeHarbor fail-closed profile and throws
        await expect(
            policyResolver.ResolvePolicy({
                PromptRedactionModeID: activeId,
                Profile: 'HIPAA_SafeHarbor',
                EnableStage2: 'Off',
            })
        ).rejects.toThrow(/EnableStage2 cannot be 'Off'/);
    });

    it('resolves BasePIIDetectorProvider via ClassFactory and enforces @RequiresSubclass()', async () => {
        expect(ClassRequiresSubclass(BasePIIDetectorProvider)).toBe(true);
        const model = await MJPIIProtectionEngine.Instance.CreateDetectorModel('TestEnterpriseDetector');
        expect(model.Name).toBe('TestEnterpriseModel');
        expect(model.TrustTier).toBe('Local');
    });

    it('PIIProtectionStartup.HandleStartup wires MJPromptPIIDecisionModel onto MJPIIProtectionEngine with per-call ContextUser/Provider and residency gate (F-4)', async () => {
        const engine = MJPIIProtectionEngine.Instance;
        engine.ClearStage2Model();
        expect(engine.Stage2Model).toBeUndefined();

        const startupUser = makeUser('AAAAAAAA-1111-4111-8111-111111111111');
        const callUserA = makeUser('BBBBBBBB-2222-4222-8222-222222222222');
        const callUserB = makeUser('CCCCCCCC-3333-4333-8333-333333333333');
        const startupProvider = { Tag: 'startup-provider' } as unknown as IMetadataProvider;
        const callProviderA = { Tag: 'call-provider-A' } as unknown as IMetadataProvider;
        const callProviderB = { Tag: 'call-provider-B' } as unknown as IMetadataProvider;

        const observedCalls: Array<{
            UserID?: string;
            ProviderTag?: string;
            PromptName: string;
        }> = [];

        const adapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name, ctxUser, prov) => {
                observedCalls.push({
                    UserID: ctxUser?.ID,
                    ProviderTag: (prov as { Tag?: string } | undefined)?.Tag,
                    PromptName: name,
                });
                return { ID: `p-${name}`, Name: name } as unknown as MJAIPromptEntityExtended;
            },
            ResolvePromptRoutes: async () => [
                {
                    ModelID: 'm-gem',
                    ModelName: 'Gemini 3.1 Flash-Lite',
                    VendorID: 'v-google',
                    VendorName: 'Google',
                    DriverClass: 'GeminiLLM',
                    Priority: 1,
                },
            ],
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                expect(params.contextUser).toBeDefined();
                expect(params.provider).toBeDefined();
                const text = String((params.data as { text?: string } | undefined)?.text ?? '');
                const items: Array<{ e: string; v: string; s: number }> = [];
                if (text.includes('Jane Doe')) {
                    items.push({ e: 'PERSON', v: 'Jane Doe', s: 0.95 });
                }
                if (text.includes('Boston')) {
                    items.push({ e: 'LOCATION', v: 'Boston', s: 0.91 });
                }
                return { success: true, result: items as unknown as T } as unknown as AIPromptRunResult<T>;
            },
        };

        const stage2Startup = PIIProtectionStartup.Instance.ConfigureStage2Model(startupUser, startupProvider, {
            PIIEngineOverride: engine,
            AttestedBAAVendors: ['Google'],
            PromptAdapter: adapter,
        });
        expect(stage2Startup.ConfiguredStage2Model).toBe(true);
        expect(stage2Startup.AllowedTrustTiers).toEqual(['Local', 'VPC_Private', 'BAA_Cloud']);
        expect(stage2Startup.AttestedBAAVendors).toEqual(['Google']);
        expect(engine.Stage2Model).toBeInstanceOf(MJPromptPIIDecisionModel);

        // 1. Concurrent HIPAA_SafeHarbor + PCIDSS + EnterpriseNER calls through engine as startup left it
        // MUST preserve per-call ContextUser and Provider without cross-call bleed!
        const [hipaaRes, pciRes, nerRes] = await Promise.all([
            engine.Detect('Patient Jane Doe in Boston', {
                Profile: 'HIPAA_SafeHarbor',
                ContextUser: callUserA,
                Provider: callProviderA,
            }),
            engine.Detect('Card 4532-0151-1283-0366', {
                Profile: 'PCIDSS',
                ContextUser: callUserA,
                Provider: callProviderA,
            }),
            engine.Detect('Patient Jane Doe lives in Boston', {
                Profile: 'EnterpriseNER',
                EnableStage2: 'Always',
                ContextUser: callUserB,
                Provider: callProviderB,
            }),
        ]);

        expect(hipaaRes.HasPII).toBe(true);
        expect(hipaaRes.Stage2Used).toBe(true);
        expect(hipaaRes.Stage2Degraded).toBe(false);
        expect(hipaaRes.Spans.some((s) => s.EntityType === 'PERSON')).toBe(true);

        expect(pciRes.HasPII).toBe(true);
        expect(pciRes.Stage2Used).toBe(true);
        expect(pciRes.Stage2Degraded).toBe(false);
        expect(pciRes.Spans.some((s) => s.EntityType === 'CREDIT_CARD')).toBe(true);

        expect(nerRes.HasPII).toBe(true);
        expect(nerRes.Stage2Used).toBe(true);
        expect(nerRes.Stage2Degraded).toBe(false);
        expect(nerRes.Spans.some((s) => s.EntityType === 'PERSON')).toBe(true);
        expect(nerRes.Spans.some((s) => s.EntityType === 'LOCATION')).toBe(true);

        expect(observedCalls).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ UserID: callUserA.ID, ProviderTag: 'call-provider-A' }),
                expect.objectContaining({ UserID: callUserB.ID, ProviderTag: 'call-provider-B' }),
            ])
        );

        // 2. Real HandleStartup() path (without injected PromptAdapter and WITHOUT BAA attestation)
        // blocks un-attested Google route by default under the Data-Residency Trust Gate (F-3)!
        engine.ClearStage2Model();
        delete process.env.MJ_PII_STAGE2_MAX_TRUST_TIER;
        delete process.env.MJ_PII_STAGE2_BAA_VENDORS;
        vi.spyOn(EncryptionEngine.Instance, 'Config').mockResolvedValue(undefined as never);
        vi.spyOn(EncryptionEngine.Instance, 'GetKeyByName').mockReturnValue(undefined);
        const encSpy = vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined as never);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
            { ID: 'p-ext', Name: 'PII Protection - Extract Unstructured Spans' } as unknown as MJAIPromptEntityExtended,
        ]);
        vi.spyOn(AIEngine.Instance, 'PromptModels', 'get').mockReturnValue([
            { PromptID: 'p-ext', ModelID: 'm-gem', VendorID: 'v-google', Status: 'Active', Priority: 1 } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
            { ID: 'm-gem', Name: 'Gemini 3.1 Flash-Lite', DriverClass: 'GeminiLLM' } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([
            { ID: 'v-google', Name: 'Google' } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'ModelVendors', 'get').mockReturnValue([
            { ModelID: 'm-gem', VendorID: 'v-google', Status: 'Active', DriverClass: 'GeminiLLM' } as never,
        ]);

        await PIIProtectionStartup.Instance.HandleStartup(startupUser, startupProvider);
        expect(engine.Stage2Model).toBeInstanceOf(MJPromptPIIDecisionModel);
        expect(engine.Stage2Model?.Name).toBe('MJPromptPIIDecisionModel');

        // Without MJ_PII_STAGE2_BAA_VENDORS, un-attested Google classifies as Public_Cloud and is blocked
        // under default tiers (EnterpriseNER degrades with Stage2Degraded=true; HIPAA fails closed!).
        const degradedRes = await engine.Detect('Patient Jane Doe lives in Boston', {
            Profile: 'EnterpriseNER',
            EnableStage2: 'Always',
            ContextUser: callUserA,
            Provider: callProviderA,
        });
        expect(degradedRes.Stage2Used).toBe(false);
        expect(degradedRes.Stage2Degraded).toBe(true);
        expect(encSpy).toHaveBeenCalledWith(false, callUserA, callProviderA);
    });

    it('normalizes and validates PIIEntityTypes including lowercase, CUSTOM:*, registered custom types, and rejects invalid names (F-5)', () => {
        expect(NormalizeAndValidatePIIEntityType('us_ssn')).toBe('US_SSN');
        expect(NormalizeAndValidatePIIEntityType(' email_address ')).toBe('EMAIL_ADDRESS');
        expect(NormalizeAndValidatePIIEntityType('person')).toBe('PERSON');
        expect(NormalizeAndValidatePIIEntityType('custom:employee_id')).toBe('CUSTOM:EMPLOYEE_ID');
        expect(NormalizeAndValidatePIIEntityType('CUSTOM:')).toBeNull();
        expect(NormalizeAndValidatePIIEntityType('SSN')).toBeNull();
        expect(NormalizeAndValidatePIIEntityType('EMAIL')).toBeNull();

        const registered = new Set(['INTERNAL_BADGE_NO']);
        expect(NormalizeAndValidatePIIEntityType('internal_badge_no', registered)).toBe('INTERNAL_BADGE_NO');

        const batch = NormalizeAndValidatePIIEntityTypes(['us_ssn', 'SSN', 'EMAIL', 'custom:acct'], registered);
        expect(batch.Valid).toEqual(['US_SSN', 'CUSTOM:ACCT']);
        expect(batch.Invalid).toEqual(['SSN', 'EMAIL']);
        expect(FormatInvalidPIIEntityTypesMessage('EntityTypes', batch.Invalid)).toContain('US_SSN');
        expect(FormatInvalidPIIEntityTypesMessage('EntityTypes', batch.Invalid)).toContain('EMAIL_ADDRESS');
    });

    it('serializes concurrent Redact/Redact and Redact/ScrubStructured calls sharing a VaultID so tokens never collide and each text rehydrates to the right person (F-2)', async () => {
        const sharedCipher = createAes256GcmTestCipher();
        const backing = new InMemoryEncryptedVaultStore();
        const delayedBacking: IEncryptedVaultBackingStore = {
            IsDurable: true,
            Put: async (env, user, prov, opts) => {
                await new Promise((resolve) => setTimeout(resolve, 15));
                await backing.Put(env, user, prov, opts);
            },
            Get: async (id) => {
                await new Promise((resolve) => setTimeout(resolve, 15));
                return backing.Get(id);
            },
            Delete: (id) => backing.Delete(id),
            SweepExpired: (now) => backing.SweepExpired(now),
            Clear: () => backing.Clear(),
        };

        const engine = new MJPIIProtectionEngine();
        engine.Configure({
            VaultStorage: new EncryptedPIIVaultStorage({
                EncryptionKeyID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7',
                Cipher: sharedCipher,
                BackingStore: delayedBacking,
            }),
        });

        // Seed vault V with an initial entry
        const initial = await engine.Redact('Seed seed@corp.org', {
            Mode: 'pseudonymize',
            PersistVault: true,
            ContextUser: owner,
        });
        const vaultID = initial.Vault!.VaultID;
        expect(initial.RedactedText).toBe('Seed [[PII:EMAIL_ADDRESS_1]]');

        // 1. Concurrent Redact + Redact on the SAME VaultID (using mixed UUID case to verify normalization)
        const [aliceRes, bobRes] = await Promise.all([
            engine.Redact('Mail alice@corp.org', {
                Mode: 'pseudonymize',
                VaultID: vaultID.toUpperCase(),
                ContextUser: owner,
            }),
            engine.Redact('Mail bob@corp.org', {
                Mode: 'pseudonymize',
                VaultID: vaultID.toLowerCase(),
                ContextUser: owner,
            }),
        ]);

        expect(aliceRes.RedactedText).not.toBe(bobRes.RedactedText);
        expect(new Set([aliceRes.RedactedText, bobRes.RedactedText])).toEqual(
            new Set(['Mail [[PII:EMAIL_ADDRESS_2]]', 'Mail [[PII:EMAIL_ADDRESS_3]]'])
        );
        expect((await engine.RehydrateWithVaultID(aliceRes.RedactedText, vaultID, owner))?.Text).toBe(
            'Mail alice@corp.org'
        );
        expect((await engine.RehydrateWithVaultID(bobRes.RedactedText, vaultID, owner))?.Text).toBe(
            'Mail bob@corp.org'
        );

        // 2. Concurrent Redact + ScrubStructured on the SAME VaultID
        const [carolRes, daveScrubRes] = await Promise.all([
            engine.Redact('Mail carol@corp.org', {
                Mode: 'pseudonymize',
                VaultID: vaultID,
                ContextUser: owner,
            }),
            engine.ScrubStructured(
                { contact: { email: 'dave@corp.org' } },
                {
                    Mode: 'pseudonymize',
                    VaultID: vaultID,
                    ContextUser: owner,
                }
            ),
        ]);

        const daveToken = (daveScrubRes.ScrubbedData as { contact: { email: string } }).contact.email;
        expect(carolRes.RedactedText).not.toContain(daveToken);
        expect(new Set([carolRes.RedactedText, `Mail ${daveToken}`])).toEqual(
            new Set(['Mail [[PII:EMAIL_ADDRESS_4]]', 'Mail [[PII:EMAIL_ADDRESS_5]]'])
        );
        expect((await engine.RehydrateWithVaultID(carolRes.RedactedText, vaultID, owner))?.Text).toBe(
            'Mail carol@corp.org'
        );
        expect((await engine.RehydrateWithVaultID(daveToken, vaultID, owner))?.Text).toBe('dave@corp.org');

        // 3. Per-VaultID lock map MUST be completely empty after all concurrent calls settle
        const lockMap = (engine as unknown as { vaultLocks: Map<string, Promise<void>> }).vaultLocks;
        expect(lockMap.size).toBe(0);
    });

    it('enforces optimistic version checks across two server instances sharing a durable vault, reloading and retrying on conflict without overwriting (F-2)', async () => {
        const sharedCipher = createAes256GcmTestCipher();
        const backing = new InMemoryEncryptedVaultStore();

        // Barrier forces both replicas to read version 1 BEFORE either saves version 2
        let readsOnVersion1 = 0;
        let releaseBarrier!: () => void;
        const bothLoadedVersion1 = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });
        let conflictCount = 0;

        const racingDurableStore: IEncryptedVaultBackingStore = {
            IsDurable: true,
            Get: async (id) => {
                const env = await backing.Get(id);
                if (env && env.Version === 1 && readsOnVersion1 < 2) {
                    readsOnVersion1++;
                    if (readsOnVersion1 === 2) {
                        releaseBarrier();
                    } else {
                        await bothLoadedVersion1;
                    }
                }
                return env;
            },
            Put: async (env, user, prov, opts) => {
                try {
                    await backing.Put(env, user, prov, opts);
                } catch (err) {
                    if (err instanceof PIIVaultConflictError) {
                        conflictCount++;
                    }
                    throw err;
                }
            },
            Delete: (id) => backing.Delete(id),
            SweepExpired: (now) => backing.SweepExpired(now),
            Clear: () => backing.Clear(),
        };

        // Distinct subclasses simulate separate server processes (separate BaseSingleton instances & lock maps)
        class ReplicaAEngine extends MJPIIProtectionEngine {}
        class ReplicaBEngine extends MJPIIProtectionEngine {}
        class ConflictOnlyEngine extends MJPIIProtectionEngine {}

        const configureReplica = (eng: MJPIIProtectionEngine, backingStore: IEncryptedVaultBackingStore) => {
            eng.Configure({
                VaultStorage: new EncryptedPIIVaultStorage({
                    EncryptionKeyID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7',
                    Cipher: sharedCipher,
                    BackingStore: backingStore,
                }),
            });
            return eng;
        };

        const replicaA = configureReplica(new ReplicaAEngine(), racingDurableStore);
        const replicaB = configureReplica(new ReplicaBEngine(), racingDurableStore);
        expect(replicaA).not.toBe(replicaB);

        // Seed durable vault version 1 on replica A
        const seed = await replicaA.Redact('Seed seed@corp.org', {
            Mode: 'pseudonymize',
            PersistVault: true,
            ContextUser: owner,
        });
        const vaultID = seed.Vault!.VaultID;
        expect((await backing.Get(vaultID))?.Version).toBe(1);

        // Two separate server instances race concurrently on the SAME VaultID
        const [aliceRes, bobRes] = await Promise.all([
            replicaA.Redact('Mail alice@corp.org', {
                Mode: 'pseudonymize',
                VaultID: vaultID,
                ContextUser: owner,
            }),
            replicaB.Redact('Mail bob@corp.org', {
                Mode: 'pseudonymize',
                VaultID: vaultID,
                ContextUser: owner,
            }),
        ]);

        // Conflict was detected on the losing replica, which reloaded v2 and saved v3 cleanly!
        expect(conflictCount).toBe(1);
        expect((await backing.Get(vaultID))?.Version).toBe(3);
        expect(aliceRes.RedactedText).not.toBe(bobRes.RedactedText);
        expect(new Set([aliceRes.RedactedText, bobRes.RedactedText])).toEqual(
            new Set(['Mail [[PII:EMAIL_ADDRESS_2]]', 'Mail [[PII:EMAIL_ADDRESS_3]]'])
        );

        // Both replicas rehydrate every token to the exact right person
        expect((await replicaA.RehydrateWithVaultID(aliceRes.RedactedText, vaultID, owner))?.Text).toBe(
            'Mail alice@corp.org'
        );
        expect((await replicaB.RehydrateWithVaultID(bobRes.RedactedText, vaultID, owner))?.Text).toBe(
            'Mail bob@corp.org'
        );

        // Exhausted conflicts MUST throw PIIVaultConflictError rather than silently overwriting
        const alwaysConflictingStore: IEncryptedVaultBackingStore = {
            IsDurable: true,
            Get: (id) => backing.Get(id),
            Put: async (env: EncryptedVaultEnvelope, _u, _p, opts?: EncryptedVaultPutOptions) => {
                throw new PIIVaultConflictError(env.VaultID, opts?.ExpectedVersion ?? 0, 999);
            },
            Delete: (id) => backing.Delete(id),
            SweepExpired: (now) => backing.SweepExpired(now),
            Clear: () => backing.Clear(),
        };
        const conflictEngine = configureReplica(new ConflictOnlyEngine(), alwaysConflictingStore);
        await expect(
            conflictEngine.Redact('Mail fail@corp.org', {
                Mode: 'pseudonymize',
                VaultID: vaultID,
                ContextUser: owner,
            })
        ).rejects.toBeInstanceOf(PIIVaultConflictError);
    });

    it('UserSettingsEncryptedVaultStore enforces ConcurrencyCheck=enforce on updates and maps DB concurrency/unique violations to PIIVaultConflictError (F-2)', async () => {
        const store = new UserSettingsEncryptedVaultStore();
        const existingEnvelope: EncryptedVaultEnvelope = {
            VaultID: 'AAAAAAAA-1111-4111-8111-111111111111',
            OwnerUserID: owner.ID,
            CreatedAt: Date.now(),
            Version: 2,
            Ciphertext: '$ENC$v2',
        };
        const capturedSaveOptions: Array<EntitySaveOptions | undefined> = [];
        let simulateConcurrencyConflict = false;
        let simulateInsertUniqueViolation = false;
        let hasExistingRow = true;

        const provider = {
            RunView: async (params: { BypassCache?: boolean }) => {
                expect(params.BypassCache).toBe(true);
                if (!hasExistingRow) {
                    return { Success: true, Results: [] };
                }
                const row = {
                    UserID: owner.ID,
                    Setting: `mj.pii.vault.${existingEnvelope.VaultID.toLowerCase()}`,
                    Value: JSON.stringify(existingEnvelope),
                    LatestResult: {
                        CompleteMessage: simulateConcurrencyConflict ? 'Concurrency conflict' : '',
                        ConcurrencyConflict: simulateConcurrencyConflict ? { ConflictingFields: ['Value'] } : undefined,
                    },
                    Save: async (opts?: EntitySaveOptions) => {
                        capturedSaveOptions.push(opts);
                        return !simulateConcurrencyConflict;
                    },
                };
                return { Success: true, Results: [row] };
            },
            GetEntityObject: async () => ({
                NewRecord: () => undefined,
                UserID: '',
                Setting: '',
                Value: '',
                LatestResult: {
                    CompleteMessage: 'Unique violation',
                    ConstraintViolation: simulateInsertUniqueViolation ? { Kind: 'unique' as const } : null,
                },
                Save: async () => !simulateInsertUniqueViolation,
            }),
        } as unknown as IMetadataProvider;

        // 1. Stale ExpectedVersion caught immediately before Save
        await expect(
            store.Put({ ...existingEnvelope, Ciphertext: '$ENC$stale' }, owner, provider, { ExpectedVersion: 1 })
        ).rejects.toBeInstanceOf(PIIVaultConflictError);

        // 2. Matching ExpectedVersion passes ConcurrencyCheck='enforce' and converts DB ConcurrencyConflict -> PIIVaultConflictError
        simulateConcurrencyConflict = true;
        await expect(
            store.Put({ ...existingEnvelope, Ciphertext: '$ENC$v3' }, owner, provider, { ExpectedVersion: 2 })
        ).rejects.toBeInstanceOf(PIIVaultConflictError);
        expect(capturedSaveOptions[0]?.ConcurrencyCheck).toBe('enforce');

        // 3. Concurrent create unique violation converts to PIIVaultConflictError
        hasExistingRow = false;
        simulateInsertUniqueViolation = true;
        await expect(
            store.Put({ ...existingEnvelope, Ciphertext: '$ENC$v1' }, owner, provider, { ExpectedVersion: 0 })
        ).rejects.toBeInstanceOf(PIIVaultConflictError);
    });

    it('UserSettingsEncryptedVaultStore.Get throws PIIVaultStorageError on either failing RunView query and returns undefined only on successful empty result (Cycle 3 F-2)', async () => {
        const store = new UserSettingsEncryptedVaultStore();
        const vaultID = 'BBBBBBBB-2222-4222-8222-222222222222';

        // 1. Caller-scoped (UserID + Setting) RunView fails -> throws PIIVaultStorageError (never undefined)
        const failOwnProvider = {
            RunView: async () => ({ Success: false, Results: [], ErrorMessage: 'simulated timeout on own query' }),
        } as unknown as IMetadataProvider;
        await expect(store.Get(vaultID, owner, failOwnProvider)).rejects.toBeInstanceOf(PIIVaultStorageError);

        // 2. Caller-scoped query succeeds empty, fallback (Setting-only) RunView fails -> throws PIIVaultStorageError
        let callIndex = 0;
        const failFallbackProvider = {
            RunView: async () => {
                callIndex++;
                if (callIndex === 1) {
                    return { Success: true, Results: [] };
                }
                return { Success: false, Results: [], ErrorMessage: 'simulated timeout on fallback query' };
            },
        } as unknown as IMetadataProvider;
        await expect(store.Get(vaultID, owner, failFallbackProvider)).rejects.toBeInstanceOf(PIIVaultStorageError);

        // 3. No contextUser (skips caller-scoped query), Setting-only query fails -> throws PIIVaultStorageError
        await expect(store.Get(vaultID, undefined, failOwnProvider)).rejects.toBeInstanceOf(PIIVaultStorageError);

        // 4. Both queries succeed empty -> returns undefined cleanly
        const emptySuccessProvider = {
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
        await expect(store.Get(vaultID, owner, emptySuccessProvider)).resolves.toBeUndefined();
    });

    it('UserSettingsEncryptedVaultStore.SweepExpired scans narrow simple projections in keyset pages and only hydrates expired rows for deletion (Cycle 4 F-3)', async () => {
        const nowMs = 1_750_000_000_000;
        const rows = [
            {
                ID: '00000001-0000-4000-8000-000000000001',
                Setting: 'mj.pii.vault.v1',
                Value: JSON.stringify({ VaultID: 'v1', CreatedAt: nowMs - 20_000, ExpiresAt: nowMs - 5_000, Ciphertext: '$ENC$1' }),
            },
            {
                ID: '00000002-0000-4000-8000-000000000002',
                Setting: 'mj.pii.vault.v2',
                Value: JSON.stringify({ VaultID: 'v2', CreatedAt: nowMs - 10_000, ExpiresAt: nowMs + 60_000, Ciphertext: '$ENC$2' }),
            },
            {
                ID: '00000003-0000-4000-8000-000000000003',
                Setting: 'mj.pii.vault.v3',
                Value: JSON.stringify({ VaultID: 'v3', CreatedAt: nowMs - 10_000, ExpiresAt: nowMs + 90_000, Ciphertext: '$ENC$3' }),
            },
            {
                ID: '00000004-0000-4000-8000-000000000004',
                Setting: 'mj.pii.vault.v4',
                Value: JSON.stringify({ VaultID: 'v4', CreatedAt: nowMs - 10_000, ExpiresAt: nowMs + 120_000, Ciphertext: '$ENC$4' }),
            },
            {
                ID: '00000005-0000-4000-8000-000000000005',
                Setting: 'mj.pii.vault.v5',
                Value: JSON.stringify({ VaultID: 'v5', CreatedAt: nowMs - 30_000, ExpiresAt: nowMs - 1_000, Ciphertext: '$ENC$5' }),
            },
        ];
        const liveById = new Map(rows.map((r) => [r.ID, { ...r }]));
        const deletedIds: string[] = [];
        const scanCalls: Array<{
            ResultType?: string;
            Fields?: string[];
            OrderBy?: string;
            MaxRows?: number;
            SkipTotalRowCount?: boolean;
            BypassCache?: boolean;
            AfterKey?: string | null;
        }> = [];
        const deleteFetchCalls: Array<{ ResultType?: string; ExtraFilter?: string }> = [];

        const provider = {
            RunView: async (params: {
                EntityName: string;
                ExtraFilter?: string;
                Fields?: string[];
                OrderBy?: string;
                MaxRows?: number;
                SkipTotalRowCount?: boolean;
                BypassCache?: boolean;
                ResultType?: string;
                AfterKey?: { KeyValuePairs?: Array<{ Value: unknown }> };
            }) => {
                if (params.EntityName !== 'MJ: User Settings') {
                    return { Success: true, Results: [] };
                }
                if (params.ResultType === 'simple') {
                    const afterId = params.AfterKey?.KeyValuePairs?.[0]?.Value
                        ? String(params.AfterKey.KeyValuePairs[0].Value)
                        : null;
                    scanCalls.push({
                        ResultType: params.ResultType,
                        Fields: params.Fields,
                        OrderBy: params.OrderBy,
                        MaxRows: params.MaxRows,
                        SkipTotalRowCount: params.SkipTotalRowCount,
                        BypassCache: params.BypassCache,
                        AfterKey: afterId,
                    });
                    const sorted = Array.from(liveById.values()).sort((a, b) => a.ID.localeCompare(b.ID));
                    const filtered = afterId ? sorted.filter((r) => r.ID > afterId) : sorted;
                    const page = params.MaxRows ? filtered.slice(0, params.MaxRows) : filtered;
                    return {
                        Success: true,
                        Results: page.map((r) => ({ ID: r.ID, Value: r.Value })),
                    };
                }
                deleteFetchCalls.push({ ResultType: params.ResultType, ExtraFilter: params.ExtraFilter });
                const matchedIds = Array.from(
                    (params.ExtraFilter ?? '').matchAll(/'([0-9a-f-]+)'/gi),
                    (m) => m[1]
                );
                const entityRows = matchedIds
                    .map((id) => liveById.get(id))
                    .filter((r): r is NonNullable<typeof r> => Boolean(r))
                    .map((r) => ({
                        ID: r.ID,
                        Value: r.Value,
                        Delete: async () => {
                            liveById.delete(r.ID);
                            deletedIds.push(r.ID);
                            return true;
                        },
                    }));
                return { Success: true, Results: entityRows };
            },
        } as unknown as IMetadataProvider;

        const store = new UserSettingsEncryptedVaultStore(2);
        const swept = await store.SweepExpired(nowMs, owner, provider);

        expect(swept).toBe(2);
        expect(deletedIds).toEqual([
            '00000001-0000-4000-8000-000000000001',
            '00000005-0000-4000-8000-000000000005',
        ]);
        expect(Array.from(liveById.keys())).toEqual([
            '00000002-0000-4000-8000-000000000002',
            '00000003-0000-4000-8000-000000000003',
            '00000004-0000-4000-8000-000000000004',
        ]);
        // 3 narrow keyset pages: page 1 (v1,v2), page 2 (v3,v4 — zero expired!), page 3 (v5)
        expect(scanCalls).toHaveLength(3);
        expect(scanCalls[0]).toEqual({
            ResultType: 'simple',
            Fields: ['ID', 'Value'],
            OrderBy: 'ID ASC',
            MaxRows: 2,
            SkipTotalRowCount: true,
            BypassCache: true,
            AfterKey: null,
        });
        expect(scanCalls[1]?.AfterKey).toBe('00000002-0000-4000-8000-000000000002');
        expect(scanCalls[2]?.AfterKey).toBe('00000004-0000-4000-8000-000000000004');
        // Page 2 had ZERO expired rows, so only 2 entity_object delete lookups ran (never hydrating v2, v3, v4)!
        expect(deleteFetchCalls).toHaveLength(2);
        expect(deleteFetchCalls[0]?.ExtraFilter).toContain('00000001-0000-4000-8000-000000000001');
        expect(deleteFetchCalls[0]?.ExtraFilter).not.toContain('00000002-0000-4000-8000-000000000002');
        expect(deleteFetchCalls[1]?.ExtraFilter).toContain('00000005-0000-4000-8000-000000000005');
    });

    it('derives a deterministic PK on UserSetting and resolves concurrent create-only races on both PK-only and duplicate-allowing backing stores (Cycle 2 F-3)', async () => {
        const vaultID = 'DDDDDDDD-4444-4444-8444-444444444444';
        const derivedUpper = DeriveUserSettingVaultRowID(owner.ID.toUpperCase(), vaultID.toUpperCase());
        const derivedLower = DeriveUserSettingVaultRowID(owner.ID.toLowerCase(), vaultID.toLowerCase());
        expect(derivedUpper).toBe(derivedLower);
        expect(derivedUpper).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(derivedUpper).not.toBe(
            DeriveUserSettingVaultRowID('22222222-2222-4222-8222-222222222222', vaultID)
        );
        expect(derivedUpper).not.toBe(DeriveUserSettingVaultRowID(owner.ID, 'EEEEEEEE-5555-4555-8555-555555555555'));

        const sharedCipher = createAes256GcmTestCipher();

        // Helper building a realistic MJ: User Settings table mock with NO unique constraint on (UserID, Setting).
        // `mode: 'pk-only'` enforces ONLY PK uniqueness on ID (matching SQL Server/PostgreSQL UserSetting schema).
        // `mode: 'allow-duplicates'` ALSO ignores caller-supplied IDs and allows duplicate (UserID, Setting) inserts.
        const createUserSettingTableProvider = (mode: 'pk-only' | 'allow-duplicates') => {
            interface StoredSettingRow {
                ID: string;
                UserID: string;
                Setting: string;
                Value: string;
                __mj_CreatedAt: Date;
                _rev: number;
            }
            const rows: StoredSettingRow[] = [];
            let initialEmptyReads = 0;
            let releaseReadBarrier!: () => void;
            const bothSawEmpty = new Promise<void>((resolve) => {
                releaseReadBarrier = resolve;
            });
            let insertedCount = 0;
            let releaseInsertBarrier!: () => void;
            const bothInserted = new Promise<void>((resolve) => {
                releaseInsertBarrier = resolve;
            });
            let randomSeq = 1;

            const makeEntityProxy = (backing: StoredSettingRow | null) => {
                let loadedRev = backing?._rev ?? 0;
                const draft: { ID: string; UserID: string; Setting: string; Value: string } = backing
                    ? { ID: backing.ID, UserID: backing.UserID, Setting: backing.Setting, Value: backing.Value }
                    : { ID: '', UserID: '', Setting: '', Value: '' };
                const entity = {
                    get ID() {
                        return draft.ID;
                    },
                    set ID(v: string) {
                        draft.ID = v;
                    },
                    get UserID() {
                        return draft.UserID;
                    },
                    set UserID(v: string) {
                        draft.UserID = v;
                    },
                    get Setting() {
                        return draft.Setting;
                    },
                    set Setting(v: string) {
                        draft.Setting = v;
                    },
                    get Value() {
                        return draft.Value;
                    },
                    set Value(v: string) {
                        draft.Value = v;
                    },
                    LatestResult: {
                        CompleteMessage: '',
                        ConcurrencyConflict: undefined as { ConflictingFields: string[] } | undefined,
                        ConstraintViolation: null as { Kind: 'unique' } | null,
                    },
                    NewRecord: () => {
                        draft.ID = `00000000-0000-4000-8000-${String(randomSeq++).padStart(12, '0')}`;
                    },
                    Save: async (opts?: EntitySaveOptions) => {
                        if (backing) {
                            const live = rows.find((r) => r.ID.toLowerCase() === backing.ID.toLowerCase());
                            if (!live) {
                                return false;
                            }
                            if (opts?.ConcurrencyCheck === 'enforce' && live._rev !== loadedRev) {
                                entity.LatestResult.ConcurrencyConflict = { ConflictingFields: ['Value'] };
                                entity.LatestResult.CompleteMessage = 'Concurrency conflict';
                                return false;
                            }
                            live.Value = draft.Value;
                            live._rev++;
                            loadedRev = live._rev;
                            return true;
                        }
                        const assignedID =
                            mode === 'allow-duplicates'
                                ? `99999999-0000-4000-8000-${String(randomSeq++).padStart(12, '0')}`
                                : draft.ID;
                        draft.ID = assignedID;
                        if (mode === 'pk-only' && rows.some((r) => r.ID.toLowerCase() === assignedID.toLowerCase())) {
                            entity.LatestResult.ConstraintViolation = { Kind: 'unique' };
                            entity.LatestResult.CompleteMessage = 'Violation of PRIMARY KEY constraint PK_UserSetting';
                            return false;
                        }
                        rows.push({
                            ID: assignedID,
                            UserID: draft.UserID,
                            Setting: draft.Setting,
                            Value: draft.Value,
                            __mj_CreatedAt: new Date(1_750_000_000_000),
                            _rev: 1,
                        });
                        if (mode === 'allow-duplicates' && insertedCount < 2) {
                            insertedCount++;
                            if (insertedCount === 2) {
                                releaseInsertBarrier();
                            } else {
                                await bothInserted;
                            }
                        }
                        return true;
                    },
                    Delete: async () => {
                        const idx = rows.findIndex((r) => r.ID.toLowerCase() === draft.ID.toLowerCase());
                        if (idx >= 0) {
                            rows.splice(idx, 1);
                            return true;
                        }
                        return false;
                    },
                };
                return entity;
            };

            const provider = {
                RunView: async (params: {
                    EntityName: string;
                    ExtraFilter?: string;
                    ResultType?: string;
                }) => {
                    if (params.EntityName !== 'MJ: User Settings') {
                        return { Success: true, Results: [] };
                    }
                    const settingMatch = /Setting\s*=\s*'([^']+)'/i.exec(params.ExtraFilter ?? '');
                    const userMatch = /UserID\s*=\s*'([^']+)'/i.exec(params.ExtraFilter ?? '');
                    const matched = rows.filter(
                        (r) =>
                            (!settingMatch || r.Setting.toLowerCase() === settingMatch[1].toLowerCase()) &&
                            (!userMatch || r.UserID.toLowerCase() === userMatch[1].toLowerCase())
                    );
                    if (matched.length === 0 && params.ResultType === 'entity_object' && initialEmptyReads < 2) {
                        initialEmptyReads++;
                        if (initialEmptyReads === 2) {
                            releaseReadBarrier();
                        } else {
                            await bothSawEmpty;
                        }
                    }
                    if (params.ResultType === 'entity_object') {
                        return { Success: true, Results: matched.map((r) => makeEntityProxy(r)) };
                    }
                    return {
                        Success: true,
                        Results: matched.map((r) => ({
                            ID: r.ID,
                            UserID: r.UserID,
                            Value: r.Value,
                            __mj_CreatedAt: r.__mj_CreatedAt,
                        })),
                    };
                },
                GetEntityObject: async () => makeEntityProxy(null),
            } as unknown as IMetadataProvider;

            return { provider, rows };
        };

        class FirstCreateReplicaA extends MJPIIProtectionEngine {}
        class FirstCreateReplicaB extends MJPIIProtectionEngine {}

        for (const mode of ['pk-only', 'allow-duplicates'] as const) {
            const { provider, rows } = createUserSettingTableProvider(mode);
            const replicaA = new FirstCreateReplicaA();
            const replicaB = new FirstCreateReplicaB();
            const makeStorage = () =>
                new EncryptedPIIVaultStorage({
                    EncryptionKeyID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7',
                    Cipher: sharedCipher,
                    BackingStore: new UserSettingsEncryptedVaultStore(),
                });
            replicaA.Configure({ VaultStorage: makeStorage() });
            replicaB.Configure({ VaultStorage: makeStorage() });

            // Both replicas race to create the SAME caller-supplied VaultID with PersistVault=true!
            const [resA, resB] = await Promise.all([
                replicaA.Redact('Mail alice@corp.org', {
                    Mode: 'pseudonymize',
                    VaultID: vaultID,
                    PersistVault: true,
                    ContextUser: owner,
                    Provider: provider,
                }),
                replicaB.Redact('Mail bob@corp.org', {
                    Mode: 'pseudonymize',
                    VaultID: vaultID,
                    PersistVault: true,
                    ContextUser: owner,
                    Provider: provider,
                }),
            ]);

            // Exactly ONE row must survive at Version 2 — zero duplicate rows and zero lost tokens!
            expect(rows).toHaveLength(1);
            if (mode === 'pk-only') {
                expect(rows[0].ID).toBe(derivedLower);
            }
            const storedEnv = JSON.parse(rows[0].Value) as EncryptedVaultEnvelope;
            expect(storedEnv.Version).toBe(2);
            expect(resA.RedactedText).not.toBe(resB.RedactedText);
            expect(new Set([resA.RedactedText, resB.RedactedText])).toEqual(
                new Set(['Mail [[PII:EMAIL_ADDRESS_1]]', 'Mail [[PII:EMAIL_ADDRESS_2]]'])
            );

            // Both replicas rehydrate every token cleanly to the exact original owner
            expect(
                (await replicaA.RehydrateWithVaultID(resA.RedactedText, vaultID, owner, { Provider: provider }))?.Text
            ).toBe('Mail alice@corp.org');
            expect(
                (await replicaB.RehydrateWithVaultID(resB.RedactedText, vaultID, owner, { Provider: provider }))?.Text
            ).toBe('Mail bob@corp.org');
            expect(
                (await replicaA.RehydrateWithVaultID(resB.RedactedText, vaultID, owner, { Provider: provider }))?.Text
            ).toBe('Mail bob@corp.org');
        }
    });
});
