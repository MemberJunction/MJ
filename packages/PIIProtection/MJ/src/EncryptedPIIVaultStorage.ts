/**
 * `EncryptedPIIVaultStorage` — Authenticated AES-256-GCM encrypted `IPIIVaultStorage`
 * backed by `@memberjunction/encryption` (`EncryptionEngine.Instance.Encrypt/Decrypt`).
 *
 * Security invariants:
 * - Never stores plaintext PII in backing storage (all snapshots encrypted via AES-256-GCM).
 * - Enforces strict principal authorization on `LoadForUser` BOTH before decryption (fast-fail)
 *   AND after decryption against the AEAD-authenticated snapshot's `VaultID`, `OwnerUserID`,
 *   and `ExpiresAt` fields so forged/tampered plaintext envelope metadata can never bypass
 *   ownership, vault-ID binding, or expiration checks.
 * - Never logs raw PII values in audit events or error messages.
 * - Supports both an in-memory encrypted store (`IsDurable = false`) and durable `MJ: User Settings`
 *   persistence (`IsDurable = true`).
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { CompositeKey, EntitySaveOptions, type IMetadataProvider, IsUniqueViolation, LogError, LogStatus, Metadata, RunView, type UserInfo } from '@memberjunction/core';
import type { MJUserSettingEntity } from '@memberjunction/core-entities';
import { EncryptionEngine } from '@memberjunction/encryption';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { IPIIVaultStorage, PIIVaultSnapshot } from '@memberjunction/pii-protection';

const AES_256_KEY_BYTES = 32; // 256-bit symmetric key required by AES-256-GCM
const AES_GCM_IV_BYTES = 12; // NIST SP 800-38D recommended 96-bit nonce length for GCM
const EPHEMERAL_ENVELOPE_PREFIX = '$EPHEMERAL_ENC$AES-256-GCM$';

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
    /** Monotonically increasing optimistic-concurrency version (1 on first persisted write). */
    Version?: number;
    Ciphertext: string;
}

/** Optional optimistic-concurrency preconditions for `IEncryptedVaultBackingStore.Put`. */
export interface EncryptedVaultPutOptions {
    /**
     * Expected current version of the stored envelope before writing:
     * - `0`: create-only (fails with `PIIVaultConflictError` if a vault with this ID already exists).
     * - `N > 0`: update-only when the stored envelope is currently at version `N`.
     * - `undefined`: unconditional upsert.
     */
    ExpectedVersion?: number;
}

/** Backing store contract holding only encrypted `EncryptedVaultEnvelope` records. */
export interface IEncryptedVaultBackingStore {
    /** True when envelopes survive process restarts and are shared across server instances. */
    readonly IsDurable?: boolean;
    Put(
        envelope: EncryptedVaultEnvelope,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: EncryptedVaultPutOptions
    ): Promise<void>;
    Get(vaultID: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<EncryptedVaultEnvelope | undefined>;
    Delete(vaultID: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<boolean>;
    SweepExpired(nowMs: number, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<number>;
    Clear(): Promise<void>;
}

/** Typed optimistic-concurrency conflict error thrown when a vault was modified concurrently by another writer. */
export class PIIVaultConflictError extends Error {
    public readonly Code = 'VAULT_CONFLICT';
    public readonly VaultID: string;
    public readonly ExpectedVersion: number;
    public readonly ActualVersion?: number;

    constructor(vaultID: string, expectedVersion: number, actualVersion?: number) {
        super(
            `Optimistic concurrency conflict saving PII vault '${vaultID}': expected version ${expectedVersion}, found ${actualVersion ?? 'unknown'}.`
        );
        this.name = 'PIIVaultConflictError';
        this.VaultID = vaultID;
        this.ExpectedVersion = expectedVersion;
        this.ActualVersion = actualVersion;
    }
}

/** Typed access-denial error thrown when an unauthorized principal attempts to read or tamper with a vault. */
export class PIIVaultAccessDeniedError extends Error {
    public readonly Code = 'VAULT_ACCESS_DENIED';
    public readonly VaultID: string;

    constructor(vaultID: string, message: string) {
        super(message);
        this.name = 'PIIVaultAccessDeniedError';
        this.VaultID = vaultID;
    }
}

/** Typed expiration error thrown when a caller loads an expired vault via `LoadForUser` with `ThrowOnExpired`. */
export class PIIVaultExpiredError extends Error {
    public readonly Code = 'VAULT_EXPIRED';
    public readonly VaultID: string;

    constructor(vaultID: string) {
        super(`PII vault '${vaultID}' has expired.`);
        this.name = 'PIIVaultExpiredError';
        this.VaultID = vaultID;
    }
}

/** Typed configuration error thrown when a caller requires durable encrypted PII vault storage
 * (e.g., `PersistVault=true` or `ScrubPIIStage` reversible mode) and none is configured.
 */
export class PIIVaultStorageNotConfiguredError extends Error {
    public readonly Code = 'VAULT_STORAGE_NOT_CONFIGURED';

    constructor(message: string) {
        super(message);
        this.name = 'PIIVaultStorageNotConfiguredError';
    }
}

/** Typed storage error thrown when a backing vault query or persistence call fails (e.g. transient DB error). */
export class PIIVaultStorageError extends Error {
    public readonly Code = 'VAULT_STORAGE_ERROR';
    public readonly VaultID: string;

    constructor(vaultID: string, message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'PIIVaultStorageError';
        this.VaultID = vaultID;
    }
}

/** Default roles permitted to access another user's vault for compliance/audit rehydration. */
export const DEFAULT_VAULT_ADMIN_ROLES: readonly string[] = ['Administrator', 'PII Vault Admin'];

/** Setting key prefix used when persisting encrypted vaults in `MJ: User Settings`. */
export const USER_SETTING_VAULT_KEY_PREFIX = 'mj.pii.vault.';

const USER_SETTING_VAULT_ROW_ID_NAMESPACE = 'mj:pii-vault:user-setting-row:v1';

/**
 * Derives a deterministic RFC-4122 UUID primary key for a `(UserID, VaultID)` row in
 * `MJ: User Settings`. Because `UserSetting.ID` is a database `PRIMARY KEY` on both
 * SQL Server and PostgreSQL, concurrent create-only (`ExpectedVersion: 0`) inserts for
 * the same `(UserID, VaultID)` collide atomically on the PK constraint without needing
 * an extra unique constraint on `(UserID, Setting)`.
 */
export function DeriveUserSettingVaultRowID(userID: string, vaultID: string): string {
    const digest = createHash('sha256')
        .update(`${USER_SETTING_VAULT_ROW_ID_NAMESPACE}\0${NormalizeUUID(userID)}\0${NormalizeUUID(vaultID)}`, 'utf8')
        .digest();
    digest[6] = (digest[6] & 0x0f) | 0x50;
    digest[8] = (digest[8] & 0x3f) | 0x80;
    const hex = digest.subarray(0, 16).toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Default page size used by `UserSettingsEncryptedVaultStore.SweepExpired` for narrow keyset scans. */
export const DEFAULT_VAULT_SWEEP_PAGE_SIZE = 250; // Bounded keyset page size avoiding full-table entity hydration during periodic sweeps

/**
 * Creates an in-process AES-256-GCM cipher backed by a fresh CSPRNG 256-bit key.
 * Used as the default ephemeral cipher so even unconfigured in-memory vaults never hold
 * plaintext `OriginalValue` entries in process memory.
 */
export function CreateEphemeralAes256GcmCipher(): IPIIVaultCipher {
    const key = randomBytes(AES_256_KEY_BYTES);
    return {
        async Encrypt(plaintext: string): Promise<string> {
            const iv = randomBytes(AES_GCM_IV_BYTES);
            const cipher = createCipheriv('aes-256-gcm', key, iv);
            const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
            const authTag = cipher.getAuthTag();
            return `${EPHEMERAL_ENVELOPE_PREFIX}${iv.toString('base64')}$${encrypted.toString('base64')}$${authTag.toString('base64')}`;
        },
        async Decrypt(ciphertext: string): Promise<string> {
            if (!ciphertext.startsWith(EPHEMERAL_ENVELOPE_PREFIX)) {
                throw new Error('Invalid ephemeral encrypted PII vault ciphertext format.');
            }
            const rest = ciphertext.slice(EPHEMERAL_ENVELOPE_PREFIX.length);
            const parts = rest.split('$');
            if (parts.length !== 3) {
                throw new Error('Malformed ephemeral encrypted PII vault ciphertext.');
            }
            const iv = Buffer.from(parts[0], 'base64');
            const data = Buffer.from(parts[1], 'base64');
            const authTag = Buffer.from(parts[2], 'base64');
            const decipher = createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAuthTag(authTag);
            return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
        },
    };
}

/**
 * Default in-memory encrypted backing store (`IsDurable = false`).
 * Holds ONLY ciphertext envelopes with TTL sweeping and explicit `Clear()` teardown
 * (zero arbitrary count caps).
 */
export class InMemoryEncryptedVaultStore implements IEncryptedVaultBackingStore {
    public readonly IsDurable = false;
    private readonly envelopes = new Map<string, EncryptedVaultEnvelope>();

    public async Put(
        envelope: EncryptedVaultEnvelope,
        _contextUser?: UserInfo,
        _provider?: IMetadataProvider,
        options?: EncryptedVaultPutOptions
    ): Promise<void> {
        const key = NormalizeUUID(envelope.VaultID);
        const current = this.envelopes.get(key);
        const currentVersion = current ? (current.Version ?? 1) : 0;
        if (options?.ExpectedVersion !== undefined && currentVersion !== options.ExpectedVersion) {
            throw new PIIVaultConflictError(envelope.VaultID, options.ExpectedVersion, currentVersion);
        }
        const nextVersion = currentVersion + 1;
        this.envelopes.set(key, {
            ...envelope,
            Version: options?.ExpectedVersion !== undefined ? nextVersion : (envelope.Version ?? nextVersion),
        });
    }

    public async Get(vaultID: string): Promise<EncryptedVaultEnvelope | undefined> {
        const found = this.envelopes.get(NormalizeUUID(vaultID));
        return found ? { ...found } : undefined;
    }

    public async Delete(vaultID: string): Promise<boolean> {
        return this.envelopes.delete(NormalizeUUID(vaultID));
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
 * Durable `MJ: User Settings` backing store (`IsDurable = true`) persisting encrypted vault
 * envelopes for the owning user across server restarts and horizontal replicas.
 */
export class UserSettingsEncryptedVaultStore implements IEncryptedVaultBackingStore {
    public readonly IsDurable = true;
    private readonly fallbackCache = new InMemoryEncryptedVaultStore();
    private readonly sweepPageSize: number;

    constructor(sweepPageSize: number = DEFAULT_VAULT_SWEEP_PAGE_SIZE) {
        this.sweepPageSize =
            Number.isFinite(sweepPageSize) && sweepPageSize >= 1
                ? Math.floor(sweepPageSize)
                : DEFAULT_VAULT_SWEEP_PAGE_SIZE;
    }

    public async Put(
        envelope: EncryptedVaultEnvelope,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: EncryptedVaultPutOptions
    ): Promise<void> {
        const effectiveProvider = provider ?? Metadata.Provider;
        const userID = envelope.OwnerUserID ?? contextUser?.ID;
        if (!effectiveProvider || !hasRunView(effectiveProvider) || !userID) {
            throw new PIIVaultStorageNotConfiguredError(
                `Cannot durably persist PII vault '${envelope.VaultID}': a database metadata provider and OwnerUserID/ContextUser are required.`
            );
        }
        const settingKey = `${USER_SETTING_VAULT_KEY_PREFIX}${NormalizeUUID(envelope.VaultID)}`;
        const deterministicRowID = DeriveUserSettingVaultRowID(userID, envelope.VaultID);
        const rv = RunView.FromMetadataProvider(effectiveProvider);
        const existing = await rv.RunView<MJUserSettingEntity>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `UserID = '${EscapeSQLString(userID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
                OrderBy: 'ID ASC',
                ResultType: 'entity_object',
                BypassCache: true,
            },
            contextUser
        );
        if (!existing.Success) {
            throw new PIIVaultStorageError(
                envelope.VaultID,
                `Failed querying MJ: User Settings for PII vault '${envelope.VaultID}': ${existing.ErrorMessage ?? 'unknown error'}`
            );
        }
        const existingRow = this.selectCanonicalRow(existing.Results, deterministicRowID);
        const existingEnvelope = existingRow?.Value ? this.parseEnvelope(existingRow.Value) : undefined;
        const currentVersion = existingRow ? (existingEnvelope?.Version ?? 1) : 0;

        if (options?.ExpectedVersion !== undefined && currentVersion !== options.ExpectedVersion) {
            throw new PIIVaultConflictError(envelope.VaultID, options.ExpectedVersion, currentVersion);
        }

        const nextVersion = currentVersion + 1;
        const storedEnvelope: EncryptedVaultEnvelope = {
            ...envelope,
            Version: nextVersion,
        };
        const serializedEnvelope = JSON.stringify(storedEnvelope);

        const settingEntity =
            existingRow ??
            (await effectiveProvider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', contextUser));
        if (!existingRow) {
            settingEntity.NewRecord();
            settingEntity.ID = deterministicRowID;
            settingEntity.UserID = userID;
            settingEntity.Setting = settingKey;
        }
        settingEntity.Value = serializedEnvelope;

        let saved: boolean;
        if (existingRow) {
            const saveOptions = new EntitySaveOptions();
            saveOptions.ConcurrencyCheck = 'enforce';
            saved = await settingEntity.Save(saveOptions);
        } else {
            saved = await settingEntity.Save();
        }
        if (!saved) {
            if (settingEntity.LatestResult?.ConcurrencyConflict) {
                throw new PIIVaultConflictError(
                    envelope.VaultID,
                    options?.ExpectedVersion ?? currentVersion
                );
            }
            if (!existingRow && IsUniqueViolation(settingEntity.LatestResult)) {
                throw new PIIVaultConflictError(envelope.VaultID, options?.ExpectedVersion ?? 0);
            }
            throw new Error(
                `Failed to persist encrypted PII vault '${envelope.VaultID}' to MJ: User Settings: ${
                    settingEntity.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }

        if (!existingRow) {
            await this.verifyUniqueCreateOrResolveConflict(
                rv,
                userID,
                settingKey,
                envelope.VaultID,
                deterministicRowID,
                settingEntity,
                serializedEnvelope,
                options?.ExpectedVersion ?? 0,
                contextUser
            );
        }
        await this.fallbackCache.Put(storedEnvelope);
    }

    /**
     * Defense-in-depth post-insert check for backing stores that ignore caller-supplied primary keys
     * or permit duplicate `(UserID, Setting)` rows: deterministically selects one canonical winner,
     * removes the losing duplicate row, and throws `PIIVaultConflictError` for the loser so the
     * engine reloads the winning vault and merges its tokens cleanly.
     */
    private async verifyUniqueCreateOrResolveConflict(
        rv: RunView,
        userID: string,
        settingKey: string,
        vaultID: string,
        deterministicRowID: string,
        insertedEntity: MJUserSettingEntity,
        serializedEnvelope: string,
        expectedVersion: number,
        contextUser?: UserInfo
    ): Promise<void> {
        const postCheck = await rv.RunView<MJUserSettingEntity>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `UserID = '${EscapeSQLString(userID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
                OrderBy: 'ID ASC',
                ResultType: 'entity_object',
                BypassCache: true,
            },
            contextUser
        );
        if (!postCheck.Success) {
            throw new PIIVaultStorageError(
                vaultID,
                `Failed verifying created MJ: User Settings row for PII vault '${vaultID}': ${postCheck.ErrorMessage ?? 'unknown error'}`
            );
        }
        if (postCheck.Results.length <= 1) {
            return;
        }

        const winner = this.selectCanonicalRow(postCheck.Results, deterministicRowID);
        if (!winner) {
            return;
        }
        const insertedID = insertedEntity.ID;
        const sameID = Boolean(insertedID && winner.ID && UUIDsEqual(insertedID, winner.ID));
        const distinctIDs = Boolean(insertedID && winner.ID && !UUIDsEqual(insertedID, winner.ID));
        const isLoser = distinctIDs || (sameID && winner.Value !== serializedEnvelope);
        if (!isLoser) {
            return;
        }

        const loserRow =
            (distinctIDs
                ? postCheck.Results.find((r) => r.ID && UUIDsEqual(r.ID, insertedID))
                : postCheck.Results.find((r) => r !== winner && r.Value === serializedEnvelope)) ?? insertedEntity;
        try {
            if (typeof loserRow.Delete === 'function') {
                await loserRow.Delete();
            }
        } catch {
            // Best-effort cleanup of duplicate losing row before surfacing conflict to caller
        }
        const winnerVersion = winner.Value ? (this.parseEnvelope(winner.Value)?.Version ?? 1) : 1;
        throw new PIIVaultConflictError(vaultID, expectedVersion, winnerVersion);
    }

    public async Get(
        vaultID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<EncryptedVaultEnvelope | undefined> {
        const effectiveProvider = provider ?? Metadata.Provider;
        if (!effectiveProvider || !hasRunView(effectiveProvider)) {
            return this.fallbackCache.Get(vaultID);
        }

        const settingKey = `${USER_SETTING_VAULT_KEY_PREFIX}${NormalizeUUID(vaultID)}`;
        const rv = RunView.FromMetadataProvider(effectiveProvider);

        // Prefer the caller's own User Settings row first so a forged row under another user's ID
        // cannot shadow the legitimate owner's row; fall back to any matching Setting for vault admins.
        if (contextUser?.ID) {
            const ownRes = await rv.RunView<{ ID?: string; Value: string | null; __mj_CreatedAt?: Date | string | null }>(
                {
                    EntityName: 'MJ: User Settings',
                    Fields: ['ID', 'Value', '__mj_CreatedAt'],
                    ExtraFilter: `UserID = '${EscapeSQLString(contextUser.ID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
                    OrderBy: 'ID ASC',
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser
            );
            if (!ownRes.Success) {
                throw new PIIVaultStorageError(
                    vaultID,
                    `Failed querying MJ: User Settings for PII vault '${vaultID}': ${ownRes.ErrorMessage ?? 'unknown error'}`
                );
            }
            const ownWinner = this.selectCanonicalRow(
                ownRes.Results,
                DeriveUserSettingVaultRowID(contextUser.ID, vaultID)
            );
            if (ownWinner?.Value) {
                return this.parseEnvelope(ownWinner.Value);
            }
        }

        const res = await rv.RunView<{
            ID?: string;
            UserID?: string;
            Value: string | null;
            __mj_CreatedAt?: Date | string | null;
        }>(
            {
                EntityName: 'MJ: User Settings',
                Fields: ['ID', 'UserID', 'Value', '__mj_CreatedAt'],
                ExtraFilter: `Setting = '${EscapeSQLString(settingKey)}'`,
                OrderBy: 'ID ASC',
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser
        );
        if (!res.Success) {
            throw new PIIVaultStorageError(
                vaultID,
                `Failed querying MJ: User Settings for PII vault '${vaultID}': ${res.ErrorMessage ?? 'unknown error'}`
            );
        }
        const fallbackWinner = this.selectCanonicalRow(res.Results, undefined, vaultID);
        if (!fallbackWinner?.Value) {
            return undefined;
        }
        return this.parseEnvelope(fallbackWinner.Value);
    }

    public async Delete(
        vaultID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<boolean> {
        const deletedCache = await this.fallbackCache.Delete(vaultID);
        const effectiveProvider = provider ?? Metadata.Provider;
        if (!effectiveProvider || !hasRunView(effectiveProvider)) {
            return deletedCache;
        }
        const settingKey = `${USER_SETTING_VAULT_KEY_PREFIX}${NormalizeUUID(vaultID)}`;
        const rv = RunView.FromMetadataProvider(effectiveProvider);
        const res = await rv.RunView<MJUserSettingEntity>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `Setting = '${EscapeSQLString(settingKey)}'`,
                ResultType: 'entity_object',
            },
            contextUser
        );
        let deletedAny = deletedCache;
        if (res.Success && res.Results.length > 0) {
            for (const row of res.Results) {
                if (await row.Delete()) {
                    deletedAny = true;
                }
            }
        }
        return deletedAny;
    }

    public async SweepExpired(
        nowMs: number,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<number> {
        const effectiveProvider = provider ?? Metadata.Provider;
        if (!effectiveProvider || !hasRunView(effectiveProvider)) {
            return this.fallbackCache.SweepExpired(nowMs);
        }

        const rv = RunView.FromMetadataProvider(effectiveProvider);
        let removed = 0;
        let afterKey: CompositeKey | undefined;
        let previousCursorID: string | undefined;

        while (true) {
            const res = await rv.RunView<{ ID: string; Value: string | null }>(
                {
                    EntityName: 'MJ: User Settings',
                    Fields: ['ID', 'Value'],
                    ExtraFilter: `Setting LIKE '${EscapeSQLString(USER_SETTING_VAULT_KEY_PREFIX)}%'`,
                    OrderBy: 'ID ASC',
                    MaxRows: this.sweepPageSize,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                    BypassCache: true,
                    ...(afterKey ? { AfterKey: afterKey } : {}),
                },
                contextUser
            );
            if (!res.Success) {
                LogError(`UserSettingsEncryptedVaultStore.SweepExpired query failed: ${res.ErrorMessage ?? 'unknown error'}`);
                break;
            }
            const rows = res.Results ?? [];
            if (rows.length === 0) {
                break;
            }

            const expiredOnPage = this.collectExpiredPageRows(rows, nowMs);
            if (expiredOnPage.length > 0) {
                removed += await this.deleteExpiredSettingRows(rv, expiredOnPage, contextUser);
            }

            const lastRow = rows[rows.length - 1];
            if (rows.length < this.sweepPageSize || !lastRow?.ID) {
                break;
            }
            if (previousCursorID && UUIDsEqual(previousCursorID, lastRow.ID)) {
                break;
            }
            previousCursorID = lastRow.ID;
            afterKey = CompositeKey.FromID(lastRow.ID); // first-pk-ok: MJ: User Settings core entity has single-column ID primary key for keyset AfterKey cursor
        }

        removed += await this.fallbackCache.SweepExpired(nowMs);
        return removed;
    }

    private collectExpiredPageRows(
        rows: ReadonlyArray<{ ID: string; Value: string | null }>,
        nowMs: number
    ): Array<{ ID: string; VaultID: string }> {
        const expired: Array<{ ID: string; VaultID: string }> = [];
        for (const row of rows) {
            if (!row.ID || !row.Value) {
                continue;
            }
            const envelope = this.parseEnvelope(row.Value);
            if (envelope?.ExpiresAt !== undefined && nowMs >= envelope.ExpiresAt) {
                expired.push({ ID: row.ID, VaultID: envelope.VaultID });
            }
        }
        return expired;
    }

    private async deleteExpiredSettingRows(
        rv: RunView,
        expiredOnPage: ReadonlyArray<{ ID: string; VaultID: string }>,
        contextUser?: UserInfo
    ): Promise<number> {
        const vaultIDByRowID = new UUIDMap<string>();
        const idLiterals: string[] = [];
        for (const item of expiredOnPage) {
            vaultIDByRowID.Set(item.ID, item.VaultID);
            idLiterals.push(`'${EscapeSQLString(item.ID)}'`);
        }
        const delRes = await rv.RunView<MJUserSettingEntity>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `ID IN (${idLiterals.join(', ')})`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            contextUser
        );
        if (!delRes.Success) {
            LogError(
                `UserSettingsEncryptedVaultStore.SweepExpired delete lookup failed: ${delRes.ErrorMessage ?? 'unknown error'}`
            );
            return 0;
        }
        let deleted = 0;
        for (const row of delRes.Results ?? []) {
            if (await row.Delete()) {
                const vaultID = vaultIDByRowID.Get(row.ID);
                if (vaultID) {
                    await this.fallbackCache.Delete(vaultID);
                }
                deleted++;
            }
        }
        return deleted;
    }

    public async Clear(): Promise<void> {
        await this.fallbackCache.Clear();
    }

    private selectCanonicalRow<
        TRow extends {
            ID?: string | null;
            UserID?: string | null;
            Value?: string | null;
            __mj_CreatedAt?: Date | string | null;
        },
    >(rows: readonly TRow[], deterministicRowID?: string, vaultIDForRowMatch?: string): TRow | undefined {
        if (!rows || rows.length === 0) {
            return undefined;
        }
        if (rows.length === 1) {
            return rows[0];
        }
        const sorted = [...rows].sort((a, b) => this.compareSettingRows(a, b, deterministicRowID, vaultIDForRowMatch));
        return sorted[0];
    }

    private compareSettingRows<
        TRow extends {
            ID?: string | null;
            UserID?: string | null;
            Value?: string | null;
            __mj_CreatedAt?: Date | string | null;
        },
    >(a: TRow, b: TRow, deterministicRowID?: string, vaultIDForRowMatch?: string): number {
        const verA = a.Value ? (this.parseEnvelope(a.Value)?.Version ?? 1) : 0;
        const verB = b.Value ? (this.parseEnvelope(b.Value)?.Version ?? 1) : 0;
        if (verA !== verB) {
            return verB - verA;
        }
        const matchA = this.matchesDeterministicRowID(a, deterministicRowID, vaultIDForRowMatch) ? 1 : 0;
        const matchB = this.matchesDeterministicRowID(b, deterministicRowID, vaultIDForRowMatch) ? 1 : 0;
        if (matchA !== matchB) {
            return matchB - matchA;
        }
        const tsA = this.parseTimestampMs(a.__mj_CreatedAt);
        const tsB = this.parseTimestampMs(b.__mj_CreatedAt);
        if (tsA !== null && tsB !== null && tsA !== tsB) {
            return tsA - tsB;
        }
        const idA = a.ID ? NormalizeUUID(a.ID) : '';
        const idB = b.ID ? NormalizeUUID(b.ID) : '';
        return idA.localeCompare(idB);
    }

    private matchesDeterministicRowID(
        row: { ID?: string | null; UserID?: string | null },
        deterministicRowID?: string,
        vaultIDForRowMatch?: string
    ): boolean {
        if (!row.ID) {
            return false;
        }
        if (deterministicRowID) {
            return UUIDsEqual(row.ID, deterministicRowID);
        }
        if (vaultIDForRowMatch && row.UserID) {
            return UUIDsEqual(row.ID, DeriveUserSettingVaultRowID(row.UserID, vaultIDForRowMatch));
        }
        return false;
    }

    private parseTimestampMs(raw: Date | string | null | undefined): number | null {
        if (raw instanceof Date) {
            const ms = raw.getTime();
            return Number.isFinite(ms) ? ms : null;
        }
        if (typeof raw === 'string' && raw.length > 0) {
            const ms = Date.parse(raw);
            return Number.isFinite(ms) ? ms : null;
        }
        return null;
    }

    private parseEnvelope(raw: string): EncryptedVaultEnvelope | undefined {
        try {
            const parsed = JSON.parse(raw) as EncryptedVaultEnvelope;
            if (!parsed || typeof parsed.Ciphertext !== 'string') {
                return undefined;
            }
            return parsed;
        } catch {
            return undefined;
        }
    }
}

function hasRunView(provider: IMetadataProvider): boolean {
    return 'RunView' in provider && typeof (provider as { RunView?: unknown }).RunView === 'function';
}

function vaultIdsMatch(a: string | undefined, b: string): boolean {
    if (!a || typeof a !== 'string') {
        return false;
    }
    return a.trim().toLowerCase() === b.trim().toLowerCase();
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
 * Authenticated AES-256-GCM encrypted `IPIIVaultStorage` with pre- and post-decryption
 * authenticated owner/admin, vault-ID, and expiry enforcement, plus zero-PII audit logging.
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

    /** True when backed by a durable store (survives process restarts and multi-replica hops). */
    public get IsDurable(): boolean {
        return this.backingStore.IsDurable === true;
    }

    /** Encrypts and stores `snapshot` (L0 `IPIIVaultStorage` contract). */
    public async Save(snapshot: PIIVaultSnapshot): Promise<void> {
        await this.SaveForUser(snapshot, this.defaultContextUser, this.defaultProvider);
    }

    /** Encrypts and stores `snapshot` with explicit `contextUser`, `provider`, and optional optimistic concurrency check. */
    public async SaveForUser(
        snapshot: PIIVaultSnapshot,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: EncryptedVaultPutOptions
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
            ...(options?.ExpectedVersion !== undefined ? { Version: options.ExpectedVersion + 1 } : {}),
            Ciphertext: ciphertext,
        };

        await this.backingStore.Put(envelope, contextUser, provider ?? this.defaultProvider, options);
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
     * or expired, and throwing `PIIVaultAccessDeniedError` when the principal is unauthorized or
     * when decrypted AEAD-authenticated snapshot metadata disagrees with the request/envelope.
     */
    public async LoadForUser(
        vaultID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: { ThrowOnExpired?: boolean }
    ): Promise<PIIVaultSnapshot | undefined> {
        const loaded = await this.LoadForUserWithVersion(vaultID, contextUser, provider, options);
        return loaded?.Snapshot;
    }

    /**
     * Loads and decrypts a vault alongside its persisted optimistic-concurrency `Version`
     * (defaulting to `1` for legacy envelopes saved without a `Version` field).
     */
    public async LoadForUserWithVersion(
        vaultID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: { ThrowOnExpired?: boolean }
    ): Promise<{ Snapshot: PIIVaultSnapshot; Version: number } | undefined> {
        const effectiveProvider = provider ?? this.defaultProvider;
        const envelope = await this.backingStore.Get(vaultID, contextUser, effectiveProvider);
        if (!envelope) {
            return undefined;
        }

        // Pre-decryption fast-fail checks against envelope metadata
        this.assertAuthorizedOrDeny(vaultID, envelope.OwnerUserID, envelope.ConversationID, contextUser, false);
        if (await this.isExpiredAndCleanup(vaultID, envelope.ExpiresAt, envelope.OwnerUserID, envelope.ConversationID, contextUser, effectiveProvider, options)) {
            return undefined;
        }

        const decrypted = await this.cipher.Decrypt(envelope.Ciphertext, contextUser);
        const snapshot = JSON.parse(decrypted) as PIIVaultSnapshot;

        // Post-decryption authenticated checks against AEAD-protected snapshot fields (F-9):
        // plaintext envelope fields are untrusted and could be tampered with by an attacker
        // who copies another user's ciphertext into their own MJ: User Settings row.
        if (!vaultIdsMatch(snapshot?.VaultID, vaultID)) {
            this.emitAudit({
                Action: 'AccessDenied',
                VaultID: vaultID,
                OwnerUserID: snapshot?.OwnerUserID,
                CallerUserID: contextUser?.ID,
                ConversationID: snapshot?.ConversationID,
                Authorized: false,
                Reason: 'Authenticated snapshot VaultID does not match requested VaultID.',
                Timestamp: new Date().toISOString(),
            });
            throw new PIIVaultAccessDeniedError(
                vaultID,
                `Access denied for PII vault '${vaultID}': authenticated vault identifier mismatch.`
            );
        }

        this.assertAuthorizedOrDeny(vaultID, snapshot.OwnerUserID, snapshot.ConversationID, contextUser, true);
        if (await this.isExpiredAndCleanup(vaultID, snapshot.ExpiresAt, snapshot.OwnerUserID, snapshot.ConversationID, contextUser, effectiveProvider, options)) {
            return undefined;
        }

        this.emitAudit({
            Action: 'Load',
            VaultID: snapshot.VaultID,
            OwnerUserID: snapshot.OwnerUserID,
            CallerUserID: contextUser?.ID,
            ConversationID: snapshot.ConversationID,
            EntryCount: snapshot.Entries.length,
            Authorized: true,
            Timestamp: new Date().toISOString(),
        });

        return {
            Snapshot: snapshot,
            Version: envelope.Version ?? 1,
        };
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
        const effectiveProvider = provider ?? this.defaultProvider;
        const envelope = await this.backingStore.Get(vaultID, contextUser, effectiveProvider);
        if (!envelope) {
            return false;
        }
        if (envelope.OwnerUserID && !this.IsAuthorizedPrincipal(envelope.OwnerUserID, contextUser)) {
            throw new PIIVaultAccessDeniedError(
                vaultID,
                `Access denied deleting PII vault '${vaultID}'.`
            );
        }
        const removed = await this.backingStore.Delete(vaultID, contextUser, effectiveProvider);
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

    public async SweepExpired(
        nowMs: number = Date.now(),
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<number> {
        return this.backingStore.SweepExpired(
            nowMs,
            contextUser ?? this.defaultContextUser,
            provider ?? this.defaultProvider
        );
    }

    public async Dispose(): Promise<void> {
        await this.backingStore.Clear();
    }

    private assertAuthorizedOrDeny(
        vaultID: string,
        ownerUserID: string | undefined,
        conversationID: string | undefined,
        contextUser: UserInfo | undefined,
        postDecryption: boolean
    ): void {
        if (this.IsAuthorizedPrincipal(ownerUserID, contextUser)) {
            return;
        }
        const reason = !contextUser
            ? 'Missing ContextUser.'
            : postDecryption
              ? 'Authenticated snapshot owner mismatch: caller is neither vault owner nor authorized vault admin.'
              : 'Caller is neither vault owner nor authorized vault admin.';
        this.emitAudit({
            Action: 'AccessDenied',
            VaultID: vaultID,
            OwnerUserID: ownerUserID,
            CallerUserID: contextUser?.ID,
            ConversationID: conversationID,
            Authorized: false,
            Reason: reason,
            Timestamp: new Date().toISOString(),
        });
        throw new PIIVaultAccessDeniedError(
            vaultID,
            `Access denied for PII vault '${vaultID}': caller is not authorized to access this vault.`
        );
    }

    private async isExpiredAndCleanup(
        vaultID: string,
        expiresAt: number | undefined,
        ownerUserID: string | undefined,
        conversationID: string | undefined,
        contextUser: UserInfo | undefined,
        effectiveProvider: IMetadataProvider | undefined,
        options?: { ThrowOnExpired?: boolean }
    ): Promise<boolean> {
        if (expiresAt === undefined || Date.now() < expiresAt) {
            return false;
        }
        await this.backingStore.Delete(vaultID, contextUser, effectiveProvider);
        this.emitAudit({
            Action: 'Expired',
            VaultID: vaultID,
            OwnerUserID: ownerUserID,
            CallerUserID: contextUser?.ID,
            ConversationID: conversationID,
            Authorized: true,
            Reason: 'Vault TTL expired.',
            Timestamp: new Date().toISOString(),
        });
        if (options?.ThrowOnExpired) {
            throw new PIIVaultExpiredError(vaultID);
        }
        return true;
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
