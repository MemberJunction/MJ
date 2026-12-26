/**
 * @fileoverview Server startup wiring for MemberJunction PII Protection (`PIIProtectionStartup`).
 *
 * Registered via `@RegisterForStartup` at priority 250 (after `EncryptionEngineBase` at 100 and
 * `EncryptionStartupValidator` at 200). Resolves the configured `MJ: Encryption Keys` entry,
 * validates that its key material is accessible, configures `MJPIIProtectionEngine.Instance`
 * with durable `EncryptedPIIVaultStorage` backed by `UserSettingsEncryptedVaultStore`, and
 * starts the periodic expired-vault sweeper.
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
import {
    EncryptedPIIVaultStorage,
    UserSettingsEncryptedVaultStore,
} from './EncryptedPIIVaultStorage.js';
import {
    DEFAULT_VAULT_SWEEP_INTERVAL_MS,
    MJPIIProtectionEngine,
} from './MJPIIProtectionEngine.js';

/** Preferred key names searched when neither explicit env var is set. */
const PREFERRED_PII_VAULT_KEY_NAMES: readonly string[] = [
    'PII Vault Key',
    'PII Master Key',
    'Base Encryption Key',
];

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
 * Configures durable AES-256-GCM PII vault storage and expired-vault sweeping at server boot.
 */
@RegisterForStartup({
    priority: 250,
    severity: 'warn',
    description: 'PII Protection durable encrypted vault storage and expiry sweeper',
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
        await this.ConfigureVaultStorage(contextUser, provider);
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
