import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, it, expect, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJEncryptionKeyEntity } from '@memberjunction/core-entities';
import { ChatParams, ChatResult, BaseLLM, type ChatResultData } from '@memberjunction/ai';
import type { AIPromptParams, AIPromptRunResult, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { ClassRequiresSubclass, RegisterClass } from '@memberjunction/global';
import {
    type IPIIDecisionModel,
    type PIISpan,
    PIIVault,
} from '@memberjunction/pii-protection';
import {
    BasePIIDetectorProvider,
    ClassifyVendorTrustTier,
    EncryptedPIIVaultStorage,
    FormatInvalidPIIEntityTypesMessage,
    InMemoryEncryptedVaultStore,
    type IPIIVaultCipher,
    type IPromptExecutionAdapter,
    IsInsidePIIDecisionCall,
    MJPIIPolicyResolver,
    MJPIIProtectionEngine,
    MJPromptPIIDecisionModel,
    NormalizeAndValidatePIIEntityType,
    NormalizeAndValidatePIIEntityTypes,
    PII_ALLOWED_ROUTES_PARAM_KEY,
    PII_SKIP_EGRESS_PARAM_KEY,
    PIIDataResidencyError,
    PIIProtectionStartup,
    PIIRecursionGuardError,
    PIIVaultAccessDeniedError,
    PIIVaultExpiredError,
    PIIVaultStorageNotConfiguredError,
    type PIIVaultAuditEvent,
    RedactionModeResolver,
    type RedactionModeRow,
    type ResolvedPromptModelRoute,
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
});
