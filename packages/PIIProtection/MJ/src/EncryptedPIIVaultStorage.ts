/**
 * `EncryptedPIIVaultStorage` — Authenticated AES-256-GCM encrypted `IPIIVaultStorage`
 * backed by `@memberjunction/encryption` (`EncryptionEngine.Instance.Encrypt/Decrypt`).
 *
 * Security invariants:
 * - Never stores plaintext PII in backing storage (all snapshots encrypted via AES-256-GCM).
 * - Enforces strict principal authorization on `LoadForUser`: caller MUST be the vault's
 *   `OwnerUserID` (`UUIDsEqual`) OR hold an explicitly authorized vault-admin role.
 * - Never logs raw PII values in audit events or error messages.
 * - Supports both an in-memory encrypted store and optional `MJ: User Settings` persistence.
 */

import { type IMetadataProvider, LogStatus, Metadata, RunView, type UserInfo } from '@memberjunction/core';
import type { MJUserSettingEntity } from '@memberjunction/core-entities';
import { EncryptionEngine } from '@memberjunction/encryption';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { IPIIVaultStorage, PIIVaultSnapshot } from '@memberjunction/pii-protection';

/** Structured audit event emitted by `EncryptedPIIVaultStorage` (ZERO raw PII values). */
export interface PIIVaultAuditEvent {
    Action: 'Save' | 'Load' | 'Delete' | 'AccessDenied' | 'Expired';
    VaultID: string;
    OwnerUserID?: string;
    CallerUserID?: string;
    ConversationID?: string;
    EntryCount?: number;
    Authorized: boolean;
    Reason?: string;
    Timestamp: string;
}

/** Injectable encryption cipher seam (defaults to `EncryptionEngine.Instance`). */
export interface IPIIVaultCipher {
    Encrypt(plaintext: string, encryptionKeyID: string, contextUser?: UserInfo): Promise<string>;
    Decrypt(ciphertext: string, contextUser?: UserInfo): Promise<string>;
}

/** Pluggable backing persistence for encrypted vault envelopes. */
export interface EncryptedVaultEnvelope {
    VaultID: string;
    OwnerUserID?: string;
    ConversationID?: string;
    CreatedAt: number;
    ExpiresAt?: number;
    Ciphertext: string;
}

/** Backing store contract holding only encrypted `EncryptedVaultEnvelope` records. */
export interface IEncryptedVaultBackingStore {
    Put(envelope: EncryptedVaultEnvelope, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void>;
    Get(vaultID: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<EncryptedVaultEnvelope | undefined>;
    Delete(vaultID: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<boolean>;
    SweepExpired(nowMs: number): Promise<number>;
    Clear(): Promise<void>;
}

/** Typed access-denial error thrown when an unauthorized principal attempts to read a vault. */
export class PIIVaultAccessDeniedError extends Error {
    public readonly Code = 'VAULT_ACCESS_DENIED';
    public readonly VaultID: string;

    constructor(vaultID: string, message: string) {
        super(message);
        this.name = 'PIIVaultAccessDeniedError';
        this.VaultID = vaultID;
    }
}

/** Typed expiration error thrown when a caller loads an expired vault via `LoadForUserStrict`. */
export class PIIVaultExpiredError extends Error {
    public readonly Code = 'VAULT_EXPIRED';
    public readonly VaultID: string;

    constructor(vaultID: string) {
        super(`PII vault '${vaultID}' has expired.`);
        this.name = 'PIIVaultExpiredError';
        this.VaultID = vaultID;
    }
}

/** Default roles permitted to access another user's vault for compliance/audit rehydration. */
export const DEFAULT_VAULT_ADMIN_ROLES: readonly string[] = ['Administrator', 'PII Vault Admin'];

/** Setting key prefix used when persisting encrypted vaults in `MJ: User Settings`. */
export const USER_SETTING_VAULT_KEY_PREFIX = 'mj.pii.vault.';

/**
 * Default in-memory encrypted backing store. Holds ONLY ciphertext envelopes with TTL sweeping
 * and explicit `Clear()` teardown (zero arbitrary count caps).
 */
export class InMemoryEncryptedVaultStore implements IEncryptedVaultBackingStore {
    private readonly envelopes = new Map<string, EncryptedVaultEnvelope>();

    public async Put(envelope: EncryptedVaultEnvelope): Promise<void> {
        this.envelopes.set(envelope.VaultID, { ...envelope });
    }

    public async Get(vaultID: string): Promise<EncryptedVaultEnvelope | undefined> {
        const found = this.envelopes.get(vaultID);
        return found ? { ...found } : undefined;
    }

    public async Delete(vaultID: string): Promise<boolean> {
        return this.envelopes.delete(vaultID);
    }

    public async SweepExpired(nowMs: number): Promise<number> {
        let removed = 0;
        for (const [id, env] of this.envelopes.entries()) {
            if (env.ExpiresAt !== undefined && nowMs >= env.ExpiresAt) {
                this.envelopes.delete(id);
                removed++;
            }
        }
        return removed;
    }

    public async Clear(): Promise<void> {
        this.envelopes.clear();
    }

    /** Returns the raw stored envelope count (for tests & diagnostics). */
    public get Size(): number {
        return this.envelopes.size;
    }
}

/**
 * Optional `MJ: User Settings` backing store persisting encrypted vault envelopes for the owning user.
 */
export class UserSettingsEncryptedVaultStore implements IEncryptedVaultBackingStore {
    private readonly fallbackCache = new InMemoryEncryptedVaultStore();

    public async Put(
        envelope: EncryptedVaultEnvelope,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        await this.fallbackCache.Put(envelope);
        const effectiveProvider = provider ?? Metadata.Provider;
        const userID = envelope.OwnerUserID ?? contextUser?.ID;
        if (!effectiveProvider || !userID) {
            return;
        }
        const settingKey = `${USER_SETTING_VAULT_KEY_PREFIX}${envelope.VaultID}`;
        const rv = RunView.FromMetadataProvider(effectiveProvider);
        const existing = await rv.RunView<MJUserSettingEntity>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `UserID = '${EscapeSQLString(userID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            contextUser
        );
        const settingEntity =
            existing.Success && existing.Results.length > 0
                ? existing.Results[0]
                : await effectiveProvider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', contextUser);
        if (!existing.Success || existing.Results.length === 0) {
            settingEntity.NewRecord();
            settingEntity.UserID = userID;
            settingEntity.Setting = settingKey;
        }
        settingEntity.Value = JSON.stringify(envelope);
        const saved = await settingEntity.Save();
        if (!saved) {
            throw new Error(
                `Failed to persist encrypted PII vault '${envelope.VaultID}' to MJ: User Settings: ${
                    settingEntity.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
    }

    public async Get(
        vaultID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<EncryptedVaultEnvelope | undefined> {
        const cached = await this.fallbackCache.Get(vaultID);
        if (cached) {
            return cached;
        }
        const effectiveProvider = provider ?? Metadata.Provider;
        if (!effectiveProvider) {
            return undefined;
        }
        const settingKey = `${USER_SETTING_VAULT_KEY_PREFIX}${vaultID}`;
        const rv = RunView.FromMetadataProvider(effectiveProvider);
        const res = await rv.RunView<{ Value: string | null }>(
            {
                EntityName: 'MJ: User Settings',
                Fields: ['Value'],
                ExtraFilter: `Setting = '${EscapeSQLString(settingKey)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || res.Results.length === 0 || !res.Results[0].Value) {
            return undefined;
        }
        try {
            const envelope = JSON.parse(res.Results[0].Value) as EncryptedVaultEnvelope;
            await this.fallbackCache.Put(envelope);
            return envelope;
        } catch {
            return undefined;
        }
    }

    public async Delete(
        vaultID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<boolean> {
        const deletedCache = await this.fallbackCache.Delete(vaultID);
        const effectiveProvider = provider ?? Metadata.Provider;
        if (!effectiveProvider) {
            return deletedCache;
        }
        const settingKey = `${USER_SETTING_VAULT_KEY_PREFIX}${vaultID}`;
        const rv = RunView.FromMetadataProvider(effectiveProvider);
        const res = await rv.RunView<MJUserSettingEntity>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `Setting = '${EscapeSQLString(settingKey)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (res.Success && res.Results.length > 0) {
            const deleted = await res.Results[0].Delete();
            return deleted || deletedCache;
        }
        return deletedCache;
    }

    public async SweepExpired(nowMs: number): Promise<number> {
        return this.fallbackCache.SweepExpired(nowMs);
    }

    public async Clear(): Promise<void> {
        await this.fallbackCache.Clear();
    }
}

/** Options configuring `EncryptedPIIVaultStorage`. */
export interface EncryptedPIIVaultStorageOptions {
    /** UUID of the `MJ: Encryption Keys` row used for AES-256-GCM encryption. */
    EncryptionKeyID: string;
    /** Optional cipher override (defaults to `EncryptionEngine.Instance`). */
    Cipher?: IPIIVaultCipher;
    /** Optional backing store (defaults to `InMemoryEncryptedVaultStore`). */
    BackingStore?: IEncryptedVaultBackingStore;
    /** Role names allowed to load vaults belonging to another user. */
    VaultAdminRoles?: readonly string[];
    /** Optional structured audit hook receiving non-PII vault audit events. */
    OnAudit?: (event: PIIVaultAuditEvent) => void;
    /** Default `ContextUser` when calling the L0 `IPIIVaultStorage` 1-arg methods. */
    DefaultContextUser?: UserInfo;
    /** Optional default `IMetadataProvider`. */
    DefaultProvider?: IMetadataProvider;
}

/**
 * Authenticated AES-256-GCM encrypted `IPIIVaultStorage` with owner/admin principal enforcement
 * and zero-PII audit logging.
 */
export class EncryptedPIIVaultStorage implements IPIIVaultStorage {
    private readonly encryptionKeyID: string;
    private readonly cipher: IPIIVaultCipher;
    private readonly backingStore: IEncryptedVaultBackingStore;
    private readonly adminRoleSet: ReadonlySet<string>;
    private readonly onAudit?: (event: PIIVaultAuditEvent) => void;
    private readonly defaultContextUser?: UserInfo;
    private readonly defaultProvider?: IMetadataProvider;

    constructor(options: EncryptedPIIVaultStorageOptions) {
        if (!options.EncryptionKeyID || options.EncryptionKeyID.trim().length === 0) {
            throw new Error('EncryptedPIIVaultStorage requires a non-empty EncryptionKeyID.');
        }
        this.encryptionKeyID = options.EncryptionKeyID.trim();
        this.cipher = options.Cipher ?? {
            Encrypt: (plaintext, keyID, user) => EncryptionEngine.Instance.Encrypt(plaintext, keyID, user),
            Decrypt: (ciphertext, user) => EncryptionEngine.Instance.Decrypt(ciphertext, user),
        };
        this.backingStore = options.BackingStore ?? new InMemoryEncryptedVaultStore();
        this.adminRoleSet = new Set(
            (options.VaultAdminRoles ?? DEFAULT_VAULT_ADMIN_ROLES).map((r) => r.trim().toLowerCase())
        );
        this.onAudit = options.OnAudit;
        this.defaultContextUser = options.DefaultContextUser;
        this.defaultProvider = options.DefaultProvider;
    }

    /** Encrypts and stores `snapshot` (L0 `IPIIVaultStorage` contract). */
    public async Save(snapshot: PIIVaultSnapshot): Promise<void> {
        await this.SaveForUser(snapshot, this.defaultContextUser, this.defaultProvider);
    }

    /** Encrypts and stores `snapshot` with explicit `contextUser` and `provider`. */
    public async SaveForUser(
        snapshot: PIIVaultSnapshot,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        const ownerUserID = snapshot.OwnerUserID ?? contextUser?.ID;
        const snapshotWithOwner: PIIVaultSnapshot = {
            ...snapshot,
            OwnerUserID: ownerUserID,
        };
        const plaintext = JSON.stringify(snapshotWithOwner);
        const ciphertext = await this.cipher.Encrypt(plaintext, this.encryptionKeyID, contextUser);

        const envelope: EncryptedVaultEnvelope = {
            VaultID: snapshot.VaultID,
            OwnerUserID: ownerUserID,
            ConversationID: snapshot.ConversationID,
            CreatedAt: snapshot.CreatedAt,
            ExpiresAt: snapshot.ExpiresAt,
            Ciphertext: ciphertext,
        };

        await this.backingStore.Put(envelope, contextUser, provider ?? this.defaultProvider);
        this.emitAudit({
            Action: 'Save',
            VaultID: snapshot.VaultID,
            OwnerUserID: ownerUserID,
            CallerUserID: contextUser?.ID,
            ConversationID: snapshot.ConversationID,
            EntryCount: snapshot.Entries.length,
            Authorized: true,
            Timestamp: new Date().toISOString(),
        });
    }

    /**
     * Loads and decrypts a vault using `DefaultContextUser` (L0 `IPIIVaultStorage` contract).
     * Enforces strict owner/admin authorization whenever the vault records an `OwnerUserID`.
     */
    public async Load(vaultID: string): Promise<PIIVaultSnapshot | undefined> {
        return this.LoadForUser(vaultID, this.defaultContextUser, this.defaultProvider);
    }

    /**
     * Loads and decrypts a vault for an explicit `contextUser`, returning `undefined` when missing
     * or expired, and throwing `PIIVaultAccessDeniedError` when the principal is unauthorized.
     */
    public async LoadForUser(
        vaultID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: { ThrowOnExpired?: boolean }
    ): Promise<PIIVaultSnapshot | undefined> {
        const envelope = await this.backingStore.Get(vaultID, contextUser, provider ?? this.defaultProvider);
        if (!envelope) {
            return undefined;
        }

        if (!this.IsAuthorizedPrincipal(envelope.OwnerUserID, contextUser)) {
            this.emitAudit({
                Action: 'AccessDenied',
                VaultID: vaultID,
                OwnerUserID: envelope.OwnerUserID,
                CallerUserID: contextUser?.ID,
                ConversationID: envelope.ConversationID,
                Authorized: false,
                Reason: contextUser ? 'Caller is neither vault owner nor authorized vault admin.' : 'Missing ContextUser.',
                Timestamp: new Date().toISOString(),
            });
            throw new PIIVaultAccessDeniedError(
                vaultID,
                `Access denied for PII vault '${vaultID}': caller is not authorized to access this vault.`
            );
        }

        if (envelope.ExpiresAt !== undefined && Date.now() >= envelope.ExpiresAt) {
            await this.backingStore.Delete(vaultID, contextUser, provider ?? this.defaultProvider);
            this.emitAudit({
                Action: 'Expired',
                VaultID: vaultID,
                OwnerUserID: envelope.OwnerUserID,
                CallerUserID: contextUser?.ID,
                ConversationID: envelope.ConversationID,
                Authorized: true,
                Reason: 'Vault TTL expired.',
                Timestamp: new Date().toISOString(),
            });
            if (options?.ThrowOnExpired) {
                throw new PIIVaultExpiredError(vaultID);
            }
            return undefined;
        }

        const decrypted = await this.cipher.Decrypt(envelope.Ciphertext, contextUser);
        const snapshot = JSON.parse(decrypted) as PIIVaultSnapshot;

        this.emitAudit({
            Action: 'Load',
            VaultID: vaultID,
            OwnerUserID: envelope.OwnerUserID,
            CallerUserID: contextUser?.ID,
            ConversationID: envelope.ConversationID,
            EntryCount: snapshot.Entries.length,
            Authorized: true,
            Timestamp: new Date().toISOString(),
        });

        return snapshot;
    }

    /** Evaluates strict principal authorization: owner match via `UUIDsEqual` OR vault-admin role. */
    public IsAuthorizedPrincipal(ownerUserID: string | undefined, contextUser?: UserInfo): boolean {
        if (!contextUser || !contextUser.ID) {
            return false;
        }
        if (ownerUserID && UUIDsEqual(ownerUserID, contextUser.ID)) {
            return true;
        }
        const roles = contextUser.UserRoles ?? [];
        for (const userRole of roles) {
            const roleName = userRole.Role?.trim().toLowerCase();
            if (roleName && this.adminRoleSet.has(roleName)) {
                return true;
            }
        }
        return false;
    }

    /** Deletes a vault by ID. */
    public async Delete(vaultID: string): Promise<boolean> {
        return this.DeleteForUser(vaultID, this.defaultContextUser, this.defaultProvider);
    }

    /** Deletes a vault after verifying principal authorization when an envelope exists. */
    public async DeleteForUser(
        vaultID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<boolean> {
        const envelope = await this.backingStore.Get(vaultID, contextUser, provider ?? this.defaultProvider);
        if (!envelope) {
            return false;
        }
        if (envelope.OwnerUserID && !this.IsAuthorizedPrincipal(envelope.OwnerUserID, contextUser)) {
            throw new PIIVaultAccessDeniedError(
                vaultID,
                `Access denied deleting PII vault '${vaultID}'.`
            );
        }
        const removed = await this.backingStore.Delete(vaultID, contextUser, provider ?? this.defaultProvider);
        if (removed) {
            this.emitAudit({
                Action: 'Delete',
                VaultID: vaultID,
                OwnerUserID: envelope.OwnerUserID,
                CallerUserID: contextUser?.ID,
                Authorized: true,
                Timestamp: new Date().toISOString(),
            });
        }
        return removed;
    }

    /** Returns true when a non-expired vault envelope exists (without decrypting raw PII). */
    public async Has(vaultID: string): Promise<boolean> {
        const envelope = await this.backingStore.Get(vaultID, this.defaultContextUser, this.defaultProvider);
        if (!envelope) {
            return false;
        }
        if (envelope.ExpiresAt !== undefined && Date.now() >= envelope.ExpiresAt) {
            await this.backingStore.Delete(vaultID, this.defaultContextUser, this.defaultProvider);
            return false;
        }
        return true;
    }

    public async SweepExpired(nowMs: number = Date.now()): Promise<number> {
        return this.backingStore.SweepExpired(nowMs);
    }

    public async Dispose(): Promise<void> {
        await this.backingStore.Clear();
    }

    private emitAudit(event: PIIVaultAuditEvent): void {
        if (this.onAudit) {
            this.onAudit(event);
            return;
        }
        LogStatus(
            `[PIIVault:${event.Action}] vaultId=${event.VaultID} authorized=${event.Authorized} entries=${event.EntryCount ?? 0}`
        );
    }
}
