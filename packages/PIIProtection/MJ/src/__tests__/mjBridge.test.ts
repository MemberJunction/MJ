import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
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
    InMemoryEncryptedVaultStore,
    type IPIIVaultCipher,
    type IPromptExecutionAdapter,
    IsInsidePIIDecisionCall,
    MJPIIPolicyResolver,
    MJPIIProtectionEngine,
    MJPromptPIIDecisionModel,
    PII_SKIP_EGRESS_PARAM_KEY,
    PIIDataResidencyError,
    PIIRecursionGuardError,
    PIIVaultAccessDeniedError,
    PIIVaultExpiredError,
    type PIIVaultAuditEvent,
    RedactionModeResolver,
    type RedactionModeRow,
} from '../index.js';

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

class FakeLogprobLLM extends BaseLLM {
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
});

describe('MJPromptPIIDecisionModel', () => {
    it('enforces Data-Residency Trust Gate and classifies Local/VPC/BAA/Public tiers', async () => {
        expect(ClassifyVendorTrustTier({ DriverClass: 'LlamaCppLLM' })).toBe('Local');
        expect(ClassifyVendorTrustTier({ DriverClass: 'OllamaLLM' })).toBe('Local');
        expect(ClassifyVendorTrustTier({ VendorName: 'LM Studio' })).toBe('Local');
        expect(ClassifyVendorTrustTier({ VendorName: 'Vertex AI' })).toBe('VPC_Private');
        expect(ClassifyVendorTrustTier({ VendorName: 'Google' })).toBe('BAA_Cloud');
        expect(ClassifyVendorTrustTier({ VendorName: 'RandomPublicVendor' })).toBe('Public_Cloud');

        const blockedModel = new MJPromptPIIDecisionModel({
            ResidencyTarget: { VendorName: 'RandomPublicVendor', ModelName: 'public-mini' },
            MaxTrustTier: 'Local',
        });

        await expect(
            blockedModel.VerifyCandidates([
                { CandidateIndex: 0, EntityType: 'US_SSN', Stage1Score: 0.5, SanitizedSnippet: 'ID [[TARGET]]123456789[[/TARGET]]' },
            ])
        ).rejects.toBeInstanceOf(PIIDataResidencyError);
    });

    it('executes Skyfall single-token logprob fast-path with maxOutputTokens=1, temperature=0, includeLogProbs=true', async () => {
        const fakeLLM = new FakeLogprobLLM([
            { token: 'yes', logprob: -0.05, bytes: null },
            { token: 'no', logprob: -3.2, bytes: null },
        ]);

        const model = new MJPromptPIIDecisionModel({
            LogprobLLM: fakeLLM,
            LogprobModelName: 'gemma-4-e2b',
            ResidencyTarget: { DriverClass: 'LlamaCppLLM', ModelName: 'gemma-4-e2b' },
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
            ResidencyTarget: { VendorName: 'Google', ModelName: 'Gemini 3.1 Flash-Lite' },
            AllowedTrustTiers: ['Local', 'VPC_Private', 'BAA_Cloud'],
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

describe('MJPIIPolicyResolver & MJPIIProtectionEngine', () => {
    void TestEnterpriseDetectorProvider;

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
});
