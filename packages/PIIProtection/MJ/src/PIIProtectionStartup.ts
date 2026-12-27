/**
 * @fileoverview Server startup wiring for MemberJunction PII Protection (`PIIProtectionStartup`).
 *
 * Registered via `@RegisterForStartup` at priority 250 (after `EncryptionEngineBase` at 100 and
 * `EncryptionStartupValidator` at 200). Performs two startup responsibilities:
 * 1. Configures the default Stage-2 `MJPromptPIIDecisionModel` on `MJPIIProtectionEngine.Instance`
 *    with the Data-Residency Trust Gate (configurable via `MJ_PII_STAGE2_ALLOWED_TRUST_TIERS` /
 *    `MJ_PII_STAGE2_MAX_TRUST_TIER`, defaulting to `['Local', 'VPC_Private', 'BAA_Cloud']`) and
 *    per-call `ContextUser` + `Provider` propagation so `HIPAA_SafeHarbor`, `PCIDSS`, and
 *    `EnterpriseNER` use the shipped managed PII prompts out of the box.
 * 2. Resolves the configured `MJ: Encryption Keys` entry, validates that its key material is
 *    accessible, configures `MJPIIProtectionEngine.Instance` with durable `EncryptedPIIVaultStorage`
 *    backed by `UserSettingsEncryptedVaultStore`, and starts the periodic expired-vault sweeper.
 *
 * When no accessible encryption key is configured on the host, logs a clear status note and
 * leaves `MJPIIProtectionEngine` on its default ephemeral AES-256-GCM store (`IsDurable = false`)
 * so callers requiring durability (`PersistVault=true` or `ScrubPIIStage` reversible modes) fail
 * closed with `VAULT_STORAGE_NOT_CONFIGURED`.
 */

import {
    type IMetadataProvider,
    type IStartupSink,
    LogStatus,
    LogStatusEx,
    LogWarning,
    RegisterForStartup,
    type UserInfo,
} from '@memberjunction/core';
import type { MJEncryptionKeyEntity } from '@memberjunction/core-entities';
import { EncryptionEngine } from '@memberjunction/encryption';
import { BaseSingleton, UUIDsEqual } from '@memberjunction/global';
import type { PIIVendorTrustTier } from '@memberjunction/pii-protection';
import {
    EncryptedPIIVaultStorage,
    UserSettingsEncryptedVaultStore,
} from './EncryptedPIIVaultStorage.js';
import { LoadMJPIIEgressService } from './MJPIIEgressService.js';
import { DEFAULT_ALLOWED_TRUST_TIERS } from './MJPIIPolicyResolver.js';
import {
    DEFAULT_VAULT_SWEEP_INTERVAL_MS,
    MJPIIProtectionEngine,
} from './MJPIIProtectionEngine.js';
import {
    type IPromptExecutionAdapter,
    MJPromptPIIDecisionModel,
} from './MJPromptPIIDecisionModel.js';

/** Preferred key names searched when neither explicit env var is set. */
const PREFERRED_PII_VAULT_KEY_NAMES: readonly string[] = [
    'PII Vault Key',
    'PII Master Key',
    'Base Encryption Key',
];

const VALID_TRUST_TIERS: ReadonlySet<PIIVendorTrustTier> = new Set([
    'Local',
    'VPC_Private',
    'BAA_Cloud',
    'Public_Cloud',
]);

/** Default Stage-2 timeout in milliseconds for managed-prompt calls wired at server startup (15 seconds). */
export const DEFAULT_MANAGED_PROMPT_STAGE2_TIMEOUT_MS = 15_000; // Accommodates managed cloud/local LLM Stage-2 round trips while remaining bounded

/** Optional overrides accepted by `PIIProtectionStartup.ConfigureStage2Model`. */
export interface PIIStage2StartupOptions {
    /** Explicit allowed data-residency trust tiers (overrides `MJ_PII_STAGE2_ALLOWED_TRUST_TIERS`). */
    AllowedTrustTiers?: readonly PIIVendorTrustTier[];
    /** Alternative ceiling trust tier (overrides `MJ_PII_STAGE2_MAX_TRUST_TIER`). */
    MaxTrustTier?: PIIVendorTrustTier;
    /**
     * Explicit vendor names or driver classes with an executed BAA (overrides `MJ_PII_STAGE2_BAA_VENDORS`).
     * Defaults to empty `[]` so un-attested direct public cloud APIs (Google, Anthropic, OpenAI) are blocked
     * under the default trust tiers unless explicitly attested.
     */
    AttestedBAAVendors?: readonly string[];
    /** Optional Stage-2 per-call timeout ceiling in ms (overrides `MJ_PII_STAGE2_TIMEOUT_MS`, default 15,000 ms). */
    Stage2TimeoutMs?: number;
    /** Optional max concurrent Stage-2 chunk extraction calls (overrides `MJ_PII_STAGE2_EXTRACT_CONCURRENCY`, default 4). */
    ExtractConcurrency?: number;
    /** Optional managed prompt name override for candidate verification. */
    VerifyPromptName?: string;
    /** Optional managed prompt name override for unstructured span extraction. */
    ExtractPromptName?: string;
    /** Optional prompt execution adapter override (for unit tests). */
    PromptAdapter?: IPromptExecutionAdapter;
    /** Optional `MJPIIProtectionEngine` override for unit tests. */
    PIIEngineOverride?: MJPIIProtectionEngine;
}

/** Result of wiring Stage-2 `MJPromptPIIDecisionModel` at startup. */
export interface PIIStage2StartupResult {
    ConfiguredStage2Model: boolean;
    AllowedTrustTiers: readonly PIIVendorTrustTier[];
    AttestedBAAVendors: readonly string[];
    Stage2TimeoutMs: number;
    Reason?: string;
}

/** Optional overrides accepted by `PIIProtectionStartup.ConfigureVaultStorage`. */
export interface PIIVaultStartupOptions {
    /** Explicit `MJ: Encryption Keys` UUID (overrides `MJ_PII_VAULT_ENCRYPTION_KEY_ID`). */
    EncryptionKeyID?: string;
    /** Explicit `MJ: Encryption Keys` Name (overrides `MJ_PII_VAULT_ENCRYPTION_KEY_NAME`). */
    EncryptionKeyName?: string;
    /** Periodic expired-vault sweep interval in milliseconds (0 disables timer). */
    SweepIntervalMs?: number;
    /** Optional `EncryptionEngine` override for unit tests. */
    EncryptionEngineOverride?: Pick<
        EncryptionEngine,
        'Config' | 'GetKeyByID' | 'GetKeyByName' | 'ValidateAllKeys' | 'Encrypt' | 'Decrypt'
    >;
    /** Optional `MJPIIProtectionEngine` override for unit tests. */
    PIIEngineOverride?: MJPIIProtectionEngine;
}

/** Result of attempting to wire durable encrypted PII vault storage at startup. */
export interface PIIVaultStartupResult {
    ConfiguredDurableStorage: boolean;
    EncryptionKeyID?: string;
    EncryptionKeyName?: string;
    Reason?: string;
}

/**
 * Configures Stage-2 `MJPromptPIIDecisionModel`, durable AES-256-GCM PII vault storage,
 * and expired-vault sweeping at server boot.
 */
@RegisterForStartup({
    priority: 250,
    severity: 'warn',
    description: 'PII Protection Stage-2 decision model, durable encrypted vault storage, and expiry sweeper',
})
export class PIIProtectionStartup extends BaseSingleton<PIIProtectionStartup> implements IStartupSink {
    protected constructor() {
        super();
    }

    public static get Instance(): PIIProtectionStartup {
        return super.getInstance<PIIProtectionStartup>();
    }

    /** Invoked automatically by `StartupManager` during server bootstrap. */
    public async HandleStartup(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        LoadMJPIIEgressService();
        this.ConfigureStage2Model(contextUser, provider);
        await this.ConfigureVaultStorage(contextUser, provider);
    }

    /**
     * Configures the default Stage-2 `MJPromptPIIDecisionModel` on `MJPIIProtectionEngine` with
     * the Data-Residency Trust Gate, per-call `ContextUser`/`Provider` propagation, and
     * configurable allowed trust tiers.
     */
    public ConfigureStage2Model(
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: PIIStage2StartupOptions
    ): PIIStage2StartupResult {
        const piiEngine = options?.PIIEngineOverride ?? MJPIIProtectionEngine.Instance;
        const stage2TimeoutMs = this.resolveStage2TimeoutMs(options?.Stage2TimeoutMs);

        const disabledFlag = process.env.MJ_PII_STAGE2_ENABLED?.trim().toLowerCase();
        if (disabledFlag === 'false' || disabledFlag === '0' || disabledFlag === 'no') {
            piiEngine.ClearStage2Model();
            const reason = 'Stage-2 PII decision model explicitly disabled via MJ_PII_STAGE2_ENABLED=false.';
            LogStatus(`[PIIProtectionStartup] ${reason}`);
            return {
                ConfiguredStage2Model: false,
                AllowedTrustTiers: [],
                AttestedBAAVendors: [],
                Stage2TimeoutMs: stage2TimeoutMs,
                Reason: reason,
            };
        }

        const { AllowedTrustTiers, MaxTrustTier } = this.resolveStage2TrustTiers(options);
        const attestedBAAVendors = this.resolveAttestedBAAVendors(options);
        const extractConcurrency = this.resolveExtractConcurrency(options?.ExtractConcurrency);
        const stage2Model = new MJPromptPIIDecisionModel({
            AllowedTrustTiers: AllowedTrustTiers,
            MaxTrustTier: MaxTrustTier,
            AttestedBAAVendors: attestedBAAVendors,
            ContextUser: contextUser,
            Provider: provider,
            PromptAdapter: options?.PromptAdapter,
            VerifyPromptName: options?.VerifyPromptName ?? (process.env.MJ_PII_STAGE2_VERIFY_PROMPT_NAME?.trim() || undefined),
            ExtractPromptName: options?.ExtractPromptName ?? (process.env.MJ_PII_STAGE2_EXTRACT_PROMPT_NAME?.trim() || undefined),
            PerCallTimeoutMs: stage2TimeoutMs,
            ...(extractConcurrency !== undefined ? { ExtractConcurrency: extractConcurrency } : {}),
        });

        piiEngine.Configure({
            Stage2Model: stage2Model,
            CoreConfig: {
                Stage2TimeoutMs: stage2TimeoutMs,
            },
        });

        const effectiveTiers = AllowedTrustTiers ?? (MaxTrustTier ? tiersUpTo(MaxTrustTier) : DEFAULT_ALLOWED_TRUST_TIERS);
        LogStatusEx({
            message: `[PIIProtectionStartup] Configured Stage-2 MJPromptPIIDecisionModel (allowedTiers=[${effectiveTiers.join(', ')}], attestedBAAVendors=[${attestedBAAVendors.join(', ')}], timeoutMs=${stage2TimeoutMs}).`,
            verboseOnly: true,
        });

        return {
            ConfiguredStage2Model: true,
            AllowedTrustTiers: effectiveTiers,
            AttestedBAAVendors: attestedBAAVendors,
            Stage2TimeoutMs: stage2TimeoutMs,
        };
    }

    /**
     * Resolves an accessible encryption key, configures durable `EncryptedPIIVaultStorage` on
     * `MJPIIProtectionEngine`, and starts the expired-vault sweeper.
     */
    public async ConfigureVaultStorage(
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: PIIVaultStartupOptions
    ): Promise<PIIVaultStartupResult> {
        const piiEngine = options?.PIIEngineOverride ?? MJPIIProtectionEngine.Instance;
        const encEngine = options?.EncryptionEngineOverride ?? EncryptionEngine.Instance;
        const sweepIntervalMs = this.resolveSweepIntervalMs(options?.SweepIntervalMs);

        await encEngine.Config(false, contextUser, provider);

        const candidateKey = this.resolveCandidateKey(encEngine, options);
        if (!candidateKey) {
            piiEngine.StartVaultExpirySweeper(sweepIntervalMs);
            const reason =
                'No active MJ: Encryption Keys record matched for PII vault storage. ' +
                'Durable reversible PII vaults (PersistVault=true, ScrubPIIStage reversible modes) will fail closed until configured.';
            LogStatus(`[PIIProtectionStartup] ${reason}`);
            return { ConfiguredDurableStorage: false, Reason: reason };
        }

        const validations = await encEngine.ValidateAllKeys(contextUser);
        const validation = validations.find((v) => UUIDsEqual(v.KeyId, candidateKey.ID));
        if (!validation?.IsAccessible) {
            piiEngine.StartVaultExpirySweeper(sweepIntervalMs);
            const reason =
                `Encryption key '${candidateKey.Name}' (${candidateKey.ID}) is not accessible: ` +
                `${validation?.Error ?? 'key material not configured'}. ` +
                'Durable reversible PII vaults will fail closed until key material is provided.';
            LogWarning(`[PIIProtectionStartup] ${reason}`, 'PIIProtection');
            return {
                ConfiguredDurableStorage: false,
                EncryptionKeyID: candidateKey.ID,
                EncryptionKeyName: candidateKey.Name,
                Reason: reason,
            };
        }

        const storage = new EncryptedPIIVaultStorage({
            EncryptionKeyID: candidateKey.ID,
            Cipher: {
                Encrypt: (plaintext, keyID, user) => encEngine.Encrypt(plaintext, keyID, user),
                Decrypt: (ciphertext, user) => encEngine.Decrypt(ciphertext, user),
            },
            BackingStore: new UserSettingsEncryptedVaultStore(),
            DefaultContextUser: contextUser,
            DefaultProvider: provider,
        });

        piiEngine.Configure({ VaultStorage: storage });
        piiEngine.StartVaultExpirySweeper(sweepIntervalMs);

        LogStatusEx({
            message: `[PIIProtectionStartup] Configured durable AES-256-GCM PII vault storage using key '${candidateKey.Name}'.`,
            verboseOnly: true,
        });

        return {
            ConfiguredDurableStorage: true,
            EncryptionKeyID: candidateKey.ID,
            EncryptionKeyName: candidateKey.Name,
        };
    }

    private resolveCandidateKey(
        encEngine: Pick<EncryptionEngine, 'GetKeyByID' | 'GetKeyByName'>,
        options?: PIIVaultStartupOptions
    ): MJEncryptionKeyEntity | undefined {
        const explicitID = (options?.EncryptionKeyID ?? process.env.MJ_PII_VAULT_ENCRYPTION_KEY_ID ?? '').trim();
        if (explicitID.length > 0) {
            const byID = encEngine.GetKeyByID(explicitID);
            return byID?.IsActive ? byID : undefined;
        }

        const explicitName = (options?.EncryptionKeyName ?? process.env.MJ_PII_VAULT_ENCRYPTION_KEY_NAME ?? '').trim();
        if (explicitName.length > 0) {
            const byName = encEngine.GetKeyByName(explicitName);
            return byName?.IsActive ? byName : undefined;
        }

        for (const keyName of PREFERRED_PII_VAULT_KEY_NAMES) {
            const found = encEngine.GetKeyByName(keyName);
            if (found?.IsActive) {
                return found;
            }
        }
        return undefined;
    }

    private resolveStage2TrustTiers(options?: PIIStage2StartupOptions): {
        AllowedTrustTiers?: readonly PIIVendorTrustTier[];
        MaxTrustTier?: PIIVendorTrustTier;
    } {
        if (options?.AllowedTrustTiers && options.AllowedTrustTiers.length > 0) {
            return { AllowedTrustTiers: [...options.AllowedTrustTiers] };
        }
        if (options?.MaxTrustTier) {
            return { MaxTrustTier: options.MaxTrustTier };
        }

        const envList = process.env.MJ_PII_STAGE2_ALLOWED_TRUST_TIERS?.trim();
        if (envList && envList.length > 0) {
            const parsed = envList
                .split(',')
                .map((s) => s.trim())
                .filter((s): s is PIIVendorTrustTier => VALID_TRUST_TIERS.has(s as PIIVendorTrustTier));
            if (parsed.length > 0) {
                return { AllowedTrustTiers: parsed };
            }
            LogWarning(
                `[PIIProtectionStartup] Ignoring unrecognized MJ_PII_STAGE2_ALLOWED_TRUST_TIERS='${envList}'; falling back to default [${DEFAULT_ALLOWED_TRUST_TIERS.join(', ')}].`,
                'PIIProtection'
            );
        }

        const envMax = process.env.MJ_PII_STAGE2_MAX_TRUST_TIER?.trim();
        if (envMax && VALID_TRUST_TIERS.has(envMax as PIIVendorTrustTier)) {
            return { MaxTrustTier: envMax as PIIVendorTrustTier };
        }

        return { AllowedTrustTiers: DEFAULT_ALLOWED_TRUST_TIERS };
    }

    private resolveAttestedBAAVendors(options?: PIIStage2StartupOptions): readonly string[] {
        if (options?.AttestedBAAVendors !== undefined) {
            return options.AttestedBAAVendors.map((v) => v.trim()).filter((v) => v.length > 0);
        }
        const envList = process.env.MJ_PII_STAGE2_BAA_VENDORS?.trim();
        if (!envList) {
            return [];
        }
        return envList
            .split(',')
            .map((v) => v.trim())
            .filter((v) => v.length > 0);
    }

    private resolveStage2TimeoutMs(overrideMs?: number): number {
        if (overrideMs !== undefined && Number.isFinite(overrideMs) && overrideMs > 0) {
            return overrideMs;
        }
        const envRaw = process.env.MJ_PII_STAGE2_TIMEOUT_MS?.trim();
        if (envRaw && envRaw.length > 0) {
            const parsed = Number(envRaw);
            if (Number.isFinite(parsed) && parsed > 0) {
                return parsed;
            }
        }
        return DEFAULT_MANAGED_PROMPT_STAGE2_TIMEOUT_MS;
    }

    private resolveExtractConcurrency(overrideConcurrency?: number): number | undefined {
        if (overrideConcurrency !== undefined && Number.isFinite(overrideConcurrency) && overrideConcurrency >= 1) {
            return Math.floor(overrideConcurrency);
        }
        const envRaw = process.env.MJ_PII_STAGE2_EXTRACT_CONCURRENCY?.trim();
        if (envRaw && envRaw.length > 0) {
            const parsed = Number(envRaw);
            if (Number.isFinite(parsed) && parsed >= 1) {
                return Math.floor(parsed);
            }
        }
        return undefined;
    }

    private resolveSweepIntervalMs(overrideMs?: number): number {
        if (overrideMs !== undefined) {
            return overrideMs;
        }
        const envRaw = process.env.MJ_PII_VAULT_SWEEP_INTERVAL_MS?.trim();
        if (envRaw && envRaw.length > 0) {
            const parsed = Number(envRaw);
            if (Number.isFinite(parsed) && parsed >= 0) {
                return parsed;
            }
        }
        return DEFAULT_VAULT_SWEEP_INTERVAL_MS;
    }
}

const ORDERED_TRUST_TIERS: readonly PIIVendorTrustTier[] = [
    'Local',
    'VPC_Private',
    'BAA_Cloud',
    'Public_Cloud',
];

function tiersUpTo(maxTier: PIIVendorTrustTier): readonly PIIVendorTrustTier[] {
    const idx = ORDERED_TRUST_TIERS.indexOf(maxTier);
    return idx >= 0 ? ORDERED_TRUST_TIERS.slice(0, idx + 1) : DEFAULT_ALLOWED_TRUST_TIERS;
}
