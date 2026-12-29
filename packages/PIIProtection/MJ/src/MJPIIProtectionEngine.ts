/**
 * `MJPIIProtectionEngine` — MJ Platform Singleton (`extends BaseSingleton<MJPIIProtectionEngine>`)
 * composing:
 * - L0 `PIIProtectionEngine`
 * - Platform-wide `RedactionModeResolver` (`MJ: Redaction Modes` + `BasePIIRedactionMode` plugins)
 * - ClassFactory `BasePIIDetectorProvider` resolution
 * - Pluggable AES-256-GCM `EncryptedPIIVaultStorage` (ephemeral encrypted by default; upgraded to
 *   durable `UserSettingsEncryptedVaultStore` via `PIIProtectionStartup` at server boot)
 * - Automatic expired-vault sweeping (periodic + opportunistic) with `ShutdownRegistry` teardown
 * - `MJPIIPolicyResolver` (cascaded `RedactionModeID` + scoped allow-lists)
 * - `MJPromptPIIDecisionModel`
 */

import { createHmac, randomBytes } from 'node:crypto';
import { type IMetadataProvider, LogError, type UserInfo } from '@memberjunction/core';
import { BaseSingleton, type IShutdownable, MJGlobal, NormalizeUUID, ShutdownRegistry, UUIDsEqual } from '@memberjunction/global';
import {
    type IPIIDecisionModel,
    type IPIIRecognizer,
    type IPIIVaultStorage,
    InMemoryPIIVaultStorage,
    type PIIDetectOptions,
    type PIIDetectResult,
    type PIIOperatorConfig,
    type PIIOperatorType,
    type PIIProtectionConfig,
    PIIProtectionEngine,
    type PIIRedactOptions,
    type PIIRedactResult,
    PIIRedactionOperatorRegistry,
    type PIIRehydrateOptions,
    type PIIRehydrateResult,
    PIIVault,
    type PIIVaultSnapshot,
    type StructuredScrubOptions,
    type StructuredScrubResult,
} from '@memberjunction/pii-protection';
import { BasePIIDetectorProvider, type PIIDetectorProviderInitOptions } from './BasePIIDetectorProvider.js';
import {
    CreateEphemeralAes256GcmCipher,
    EncryptedPIIVaultStorage,
    InMemoryEncryptedVaultStore,
    PIIVaultAccessDeniedError,
    PIIVaultConflictError,
    PIIVaultExpiredError,
    PIIVaultStorageNotConfiguredError,
} from './EncryptedPIIVaultStorage.js';
import { MJPIIPolicyResolver, type MJPIIPolicyCascadeInput, type ResolvedMJPIIPolicy } from './MJPIIPolicyResolver.js';
import { RunWithPIIDecisionContext } from './MJPromptPIIDecisionModel.js';
import { KeyedHmacHashOperator, PIIHashSecretProvider, type ResolvedPIIHashSecret } from './PIIHashSecret.js';
import { LoadBuiltInPIIRedactionModes } from './redaction-modes/BuiltInRedactionModes.js';
import { RedactionModeResolver, type ResolvedRedactionMode } from './redaction-modes/RedactionModeResolver.js';

/** Default in-memory/persisted vault TTL in milliseconds (60 minutes). */
export const DEFAULT_VAULT_TTL_MS = 60 * 60 * 1000; // 60m default vault lifetime for action/conversation pseudonymization

/** Default periodic background sweep interval for expired PII vaults (5 minutes). */
export const DEFAULT_VAULT_SWEEP_INTERVAL_MS = 5 * 60 * 1000; // 5m periodic expiry sweep bounding memory & User Settings growth

const MIN_OPPORTUNISTIC_SWEEP_INTERVAL_MS = 60 * 1000; // 60s throttle between opportunistic save-path expiry sweeps
export const MAX_VAULT_SAVE_CONFLICT_RETRIES = 5; // Maximum optimistic-concurrency reload-and-retry attempts when another replica concurrently updates the same durable vault
const EPHEMERAL_ENCRYPTION_KEY_LABEL = 'ephemeral-process-aes-256-gcm';
const CACHE_HMAC_SECRET_BYTES = 32; // 256-bit key length for server-keyed HMAC-SHA256 cache key hashing
const CACHE_HMAC_DOMAIN_LABEL = 'mj:pii:feature-cache-hmac:v1';

/** A malformed confidence threshold must never turn a positive detection into a clean result. */
export class PIIInvalidScoreThresholdError extends RangeError {
    public constructor() {
        super('ScoreThreshold must be a finite number between 0 and 1.');
        this.name = 'PIIInvalidScoreThresholdError';
    }
}

/** Validates a user-supplied probability, leaving omitted thresholds to the selected profile. */
export function ValidatePIIScoreThreshold(value: number | undefined): void {
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) {
        throw new PIIInvalidScoreThresholdError();
    }
}

/** Detection options scoped to the caller and tenant for a single text or batch. */
export interface MJPIIContextDetectOptions extends PIIDetectOptions {
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
    TenantKey?: string;
}

function hasPerTextOptions(
    options: MJPIIContextDetectOptions | readonly MJPIIContextDetectOptions[]
): options is readonly MJPIIContextDetectOptions[] {
    return Array.isArray(options);
}

/** Extended redaction options supporting platform `RedactionModeID`, vault persistence, and MJ context. */
export interface MJPIIContextRedactOptions extends PIIRedactOptions {
    /** Optional `MJ: Redaction Modes` ID (or name/driver class) overriding `Mode`. */
    RedactionModeID?: string | null;
    /** Optional existing vault ID to load for coreference continuity. */
    VaultID?: string;
    /** When `true`, requires a durable encrypted vault store (fails with `PIIVaultStorageNotConfiguredError` otherwise). */
    PersistVault?: boolean;
    /** Caller user context (required for vault ownership & persistence). */
    ContextUser?: UserInfo;
    /** Optional metadata provider override (falls back to global only if omitted). */
    Provider?: IMetadataProvider;
    /** Optional tenant key for scoped allow-list merging. */
    TenantKey?: string;
}

/** Extended structured scrub options supporting platform `RedactionModeID` and MJ context. */
export interface MJPIIContextStructuredScrubOptions extends StructuredScrubOptions {
    RedactionModeID?: string | null;
    VaultID?: string;
    PersistVault?: boolean;
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
    TenantKey?: string;
}

/** Result of principal-authorized rehydration via `MJPIIProtectionEngine.RehydrateWithVaultID`. */
export interface MJPIIVaultRehydrateResult extends PIIRehydrateResult {
    VaultID: string;
}

/** Configuration overrides for `MJPIIProtectionEngine.Configure`. */
export interface MJPIIEngineConfigureOptions {
    CoreConfig?: PIIProtectionConfig;
    /** Pass `null` to explicitly clear the Stage-2 model (e.g. in unit tests). */
    Stage2Model?: IPIIDecisionModel | null;
    VaultStorage?: IPIIVaultStorage;
    ModeResolver?: RedactionModeResolver;
    PolicyResolver?: MJPIIPolicyResolver;
    /** Optional explicit server-keyed secret for HMAC hashing of scrubbed Feature Pipeline cache keys. */
    CacheKeyHmacSecret?: string | Buffer | null;
    /** Optional explicit server-keyed secret for HMAC-SHA256 `Hash` redaction mode (`null` clears override). */
    HashHmacSecret?: string | Buffer | null;
    /** When `true`, refuses ephemeral hash secret fallback and fails closed if no stable hash secret is configured. */
    RequireStableHashSecret?: boolean;
}

/**
 * Plaintext in-memory vault storage retained for explicit unit-test injection where callers inspect
 * `WasExpired` without encryption setup. The default `MJPIIProtectionEngine` singleton instead uses
 * `EncryptedPIIVaultStorage` with an ephemeral AES-256-GCM cipher so raw PII is never held in plaintext.
 */
export class MJPIIInMemoryVaultStorage extends InMemoryPIIVaultStorage {
    private readonly expiryByVaultID = new Map<string, number>();

    public override async Save(snapshot: Parameters<InMemoryPIIVaultStorage['Save']>[0]): Promise<void> {
        if (snapshot.ExpiresAt !== undefined) {
            this.expiryByVaultID.set(snapshot.VaultID, snapshot.ExpiresAt);
        } else {
            this.expiryByVaultID.delete(snapshot.VaultID);
        }
        await super.Save(snapshot);
    }

    public override async Delete(vaultID: string): Promise<boolean> {
        this.expiryByVaultID.delete(vaultID);
        return super.Delete(vaultID);
    }

    public override async Dispose(): Promise<void> {
        this.expiryByVaultID.clear();
        await super.Dispose();
    }

    /** Returns `true` when `vaultID` was previously saved with an `ExpiresAt` that has now elapsed. */
    public WasExpired(vaultID: string, nowMs: number = Date.now()): boolean {
        const exp = this.expiryByVaultID.get(vaultID);
        return exp !== undefined && nowMs >= exp;
    }
}

/** Derives a domain-separated 256-bit HMAC key from caller/environment key material. */
function deriveDomainSeparatedSecret(raw: string | Buffer): Buffer {
    return createHmac('sha256', raw).update(CACHE_HMAC_DOMAIN_LABEL).digest();
}

/** Builds the default ephemeral AES-256-GCM in-memory vault storage (`IsDurable = false`). */
function createDefaultEphemeralEncryptedStorage(): EncryptedPIIVaultStorage {
    return new EncryptedPIIVaultStorage({
        EncryptionKeyID: EPHEMERAL_ENCRYPTION_KEY_LABEL,
        Cipher: CreateEphemeralAes256GcmCipher(),
        BackingStore: new InMemoryEncryptedVaultStore(),
    });
}

/**
 * MemberJunction PII Protection Engine singleton bridging L0 `@memberjunction/pii-protection`
 * with MJ metadata, ClassFactory plugins, encrypted vaults, and AI prompts.
 */
export class MJPIIProtectionEngine extends BaseSingleton<MJPIIProtectionEngine> implements IShutdownable {
    public readonly ShutdownName = 'MJPIIProtectionEngine';

    private coreConfig: PIIProtectionConfig = {};
    private stage2Model?: IPIIDecisionModel;
    private ephemeralVaultStorage: EncryptedPIIVaultStorage;
    private vaultStorage: IPIIVaultStorage;
    private modeResolver: RedactionModeResolver;
    private policyResolver: MJPIIPolicyResolver;
    private defaultEngine: PIIProtectionEngine;
    private defaultEngineSeededRecognizerCount = 0;
    private sweepTimer: ReturnType<typeof setInterval> | null = null;
    private lastOpportunisticSweepAtMs = 0;
    private cacheKeyHmacSecret?: Buffer;
    private ephemeralCacheKeyHmacSecret?: Buffer;
    private readonly vaultLocks = new Map<string, Promise<void>>();

    public constructor() {
        super();
        LoadBuiltInPIIRedactionModes();
        this.ephemeralVaultStorage = createDefaultEphemeralEncryptedStorage();
        this.vaultStorage = this.ephemeralVaultStorage;
        this.modeResolver = new RedactionModeResolver();
        this.policyResolver = new MJPIIPolicyResolver({ ModeResolver: this.modeResolver });
        const initial = this.createCoreEngine(this.createDefaultOperatorRegistry(), [], true);
        this.defaultEngine = initial.Engine;
        this.defaultEngineSeededRecognizerCount = initial.SeededRecognizerCount;
        ShutdownRegistry.Instance.Register(this);
    }

    public static get Instance(): MJPIIProtectionEngine {
        return super.getInstance<MJPIIProtectionEngine>();
    }

    /** Configures engine dependencies (Stage-2 model, encrypted vault storage, resolvers, core config). */
    public Configure(options: MJPIIEngineConfigureOptions): void {
        const hasExplicitRecognizersOverride = Boolean(
            options.CoreConfig && Object.prototype.hasOwnProperty.call(options.CoreConfig, 'Recognizers')
        );
        const runtimeRecognizers = hasExplicitRecognizersOverride ? [] : this.getRuntimeRegisteredRecognizers();
        const hasExplicitOperatorOverride = Boolean(
            options.CoreConfig &&
                (Object.prototype.hasOwnProperty.call(options.CoreConfig, 'OperatorRegistry') ||
                    Object.prototype.hasOwnProperty.call(options.CoreConfig, 'AdditionalOperators'))
        );
        const preservedOperatorRegistry = hasExplicitOperatorOverride
            ? null
            : this.defaultEngine.GetOperatorRegistry().Clone();

        if (options.CoreConfig) {
            this.coreConfig = { ...this.coreConfig, ...options.CoreConfig };
        }
        if (options.Stage2Model !== undefined) {
            this.stage2Model = options.Stage2Model ?? undefined;
        }
        if (options.VaultStorage) {
            this.vaultStorage = options.VaultStorage;
        }
        if (options.ModeResolver) {
            this.modeResolver = options.ModeResolver;
        }
        if (options.PolicyResolver) {
            this.policyResolver = options.PolicyResolver;
        }
        if (options.CacheKeyHmacSecret !== undefined) {
            this.cacheKeyHmacSecret =
                options.CacheKeyHmacSecret === null
                    ? undefined
                    : deriveDomainSeparatedSecret(options.CacheKeyHmacSecret);
        }
        if (options.HashHmacSecret !== undefined || options.RequireStableHashSecret !== undefined) {
            PIIHashSecretProvider.Instance.Configure({
                ...(options.HashHmacSecret !== undefined ? { Secret: options.HashHmacSecret } : {}),
                ...(options.RequireStableHashSecret !== undefined
                    ? { RequireStableSecret: options.RequireStableHashSecret }
                    : {}),
            });
        }
        const rebuilt = this.createCoreEngine(
            preservedOperatorRegistry ?? this.createDefaultOperatorRegistry(),
            runtimeRecognizers,
            hasExplicitOperatorOverride
        );
        this.defaultEngine = rebuilt.Engine;
        this.defaultEngineSeededRecognizerCount = rebuilt.SeededRecognizerCount;
    }

    /** Clears the configured Stage-2 decision model (primarily for unit tests). */
    public ClearStage2Model(): void {
        this.Configure({ Stage2Model: null });
    }

    /** Returns the currently configured Stage-2 decision model, if any. */
    public get Stage2Model(): IPIIDecisionModel | undefined {
        return this.stage2Model;
    }

    /**
     * Returns the set of all Stage-1 recognizer entity types currently registered on `CoreEngine`
     * (built-in plus any custom registered recognizers).
     */
    public GetRegisteredEntityTypes(): ReadonlySet<string> {
        const types = new Set<string>();
        for (const rec of this.defaultEngine.GetRecognizers()) {
            types.add(rec.EntityType);
        }
        return types;
    }

    /**
     * Returns a server-keyed 256-bit HMAC secret for keyed cache hashing of scrubbed inputs so
     * distinct PII values never collapse onto one cache key and low-entropy PII (SSNs, phone numbers)
     * cannot be brute-forced from `KeyHash`.
     *
     * Resolution order: explicit `Configure({ CacheKeyHmacSecret })` > `MJ_PII_CACHE_HMAC_KEY` >
     * `MJ_BASE_ENCRYPTION_KEY` (domain-separated) > process-scoped CSPRNG 32-byte key.
     */
    public GetCacheKeyHmacSecret(): Buffer {
        if (this.cacheKeyHmacSecret) {
            return this.cacheKeyHmacSecret;
        }
        const envKey = process.env.MJ_PII_CACHE_HMAC_KEY?.trim() || process.env.MJ_BASE_ENCRYPTION_KEY?.trim();
        if (envKey && envKey.length > 0) {
            return deriveDomainSeparatedSecret(envKey);
        }
        this.ephemeralCacheKeyHmacSecret ??= randomBytes(CACHE_HMAC_SECRET_BYTES);
        return this.ephemeralCacheKeyHmacSecret;
    }

    /** Resolves the server-keyed 256-bit HMAC secret used by built-in `Hash` redaction mode. */
    public GetHashHmacSecret(): ResolvedPIIHashSecret {
        return PIIHashSecretProvider.Instance.ResolveSecret();
    }

    /** Resets vault storage back to the default unconfigured ephemeral AES-256-GCM store (for tests). */
    public ResetVaultStorageToDefault(): void {
        this.ephemeralVaultStorage = createDefaultEphemeralEncryptedStorage();
        this.vaultStorage = this.ephemeralVaultStorage;
        this.lastOpportunisticSweepAtMs = 0;
    }

    public get ModeResolver(): RedactionModeResolver {
        return this.modeResolver;
    }

    public get PolicyResolver(): MJPIIPolicyResolver {
        return this.policyResolver;
    }

    public get VaultStorage(): IPIIVaultStorage {
        return this.vaultStorage;
    }

    public get CoreEngine(): PIIProtectionEngine {
        return this.defaultEngine;
    }

    /** True when the active vault storage encrypts all snapshots with AES-256-GCM. */
    public get HasEncryptedVaultStorage(): boolean {
        return this.vaultStorage instanceof EncryptedPIIVaultStorage;
    }

    /**
     * True ONLY when the active vault storage is BOTH AES-256-GCM encrypted AND backed by a
     * durable store (e.g., `UserSettingsEncryptedVaultStore` wired at server startup).
     */
    public get HasDurableEncryptedVaultStorage(): boolean {
        return this.vaultStorage instanceof EncryptedPIIVaultStorage && this.vaultStorage.IsDurable;
    }

    /**
     * Throws `PIIVaultStorageNotConfiguredError` when durable encrypted vault storage is not configured.
     */
    public AssertDurableEncryptedVaultStorage(callerDescription: string): void {
        if (!this.HasDurableEncryptedVaultStorage) {
            throw new PIIVaultStorageNotConfiguredError(
                `${callerDescription} requires a durable encrypted PII vault store backed by EncryptionEngine, ` +
                    'but none is configured. Configure an active MJ: Encryption Keys entry (for example ' +
                    "'Base Encryption Key' via MJ_BASE_ENCRYPTION_KEY, or set MJ_PII_VAULT_ENCRYPTION_KEY_ID / " +
                    'MJ_PII_VAULT_ENCRYPTION_KEY_NAME) and ensure PIIProtectionStartup runs at server boot.'
            );
        }
    }

    /** Sweeps expired vaults from BOTH ephemeral and configured durable vault storage and returns total removed. */
    public async SweepExpiredVaults(
        nowMs: number = Date.now(),
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<number> {
        let removed =
            this.vaultStorage instanceof EncryptedPIIVaultStorage
                ? await this.vaultStorage.SweepExpired(nowMs, contextUser, provider)
                : await this.vaultStorage.SweepExpired(nowMs);
        if (this.vaultStorage !== this.ephemeralVaultStorage) {
            removed += await this.ephemeralVaultStorage.SweepExpired(nowMs, contextUser, provider);
        }
        return removed;
    }

    /** Starts a periodic unref'd background timer that sweeps expired vaults. */
    public StartVaultExpirySweeper(intervalMs: number = DEFAULT_VAULT_SWEEP_INTERVAL_MS): void {
        this.StopVaultExpirySweeper();
        if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
            return;
        }
        this.sweepTimer = setInterval(() => {
            void this.SweepExpiredVaults().catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`MJPIIProtectionEngine: periodic expired-vault sweep failed: ${msg}`);
            });
        }, intervalMs);
        if (typeof this.sweepTimer.unref === 'function') {
            this.sweepTimer.unref();
        }
    }

    /** Stops the periodic expired-vault sweep timer if running. */
    public StopVaultExpirySweeper(): void {
        if (this.sweepTimer !== null) {
            clearInterval(this.sweepTimer);
            this.sweepTimer = null;
        }
    }

    /** Releases timers on coordinated server shutdown (`IShutdownable`). */
    public Shutdown(): void {
        this.StopVaultExpirySweeper();
    }

    /**
     * Resolves an optional enterprise `BasePIIDetectorProvider` via `ClassFactory` and builds its
     * `IPIIDecisionModel` (e.g. `'Presidio'`, `'LocalGLiNER'`).
     */
    public async CreateDetectorModel(
        driverKey: string,
        initOptions?: PIIDetectorProviderInitOptions
    ): Promise<IPIIDecisionModel> {
        const provider = MJGlobal.Instance.ClassFactory.CreateInstance<BasePIIDetectorProvider>(
            BasePIIDetectorProvider,
            driverKey
        );
        if (!provider || !(provider instanceof BasePIIDetectorProvider)) {
            throw new Error(
                `PII detector provider '${driverKey}' is not registered with @RegisterClass(BasePIIDetectorProvider, '${driverKey}').`
            );
        }
        return provider.CreateDecisionModel(initOptions);
    }

    /**
     * Resolves a full cascaded policy from entity-level `RedactionModeID` fields and scoped allow-lists.
     */
    public async ResolvePolicy(
        input: MJPIIPolicyCascadeInput,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ResolvedMJPIIPolicy> {
        return this.policyResolver.ResolvePolicy(input, contextUser, provider);
    }

    /**
     * Detects PII in `text`, automatically merging the caller's scoped allow-list and binding
     * per-call `ContextUser` and `Provider` for Stage-2 `MJPromptPIIDecisionModel` execution.
     */
    public async Detect(
        text: string,
        options?: MJPIIContextDetectOptions
    ): Promise<PIIDetectResult> {
        const [result] = await this.DetectBatch([text], options);
        return result;
    }

    /** Validates the whole batch before any text reaches a model, including per-text options. */
    public async DetectBatch(
        texts: readonly string[],
        options: MJPIIContextDetectOptions | readonly MJPIIContextDetectOptions[] = {}
    ): Promise<PIIDetectResult[]> {
        const policies = hasPerTextOptions(options) ? options : [options];
        for (const policy of policies) {
            ValidatePIIScoreThreshold(policy.ScoreThreshold);
        }
        const { ContextUser, Provider, TenantKey } = policies[0] ?? {};
        // A Stage-2 call has a single principal. Keep different callers' data and allow-lists separate.
        if (hasPerTextOptions(options) && (policies.length !== texts.length ||
            policies.some(p => p.ContextUser !== ContextUser || p.Provider !== Provider || p.TenantKey !== TenantKey))) {
            return Promise.all(texts.map((text, index) => this.Detect(text, policies[index])));
        }
        const scoped = await this.policyResolver.GetScopedAllowList(ContextUser, TenantKey, Provider);
        const merge = (policy: MJPIIContextDetectOptions): PIIDetectOptions => ({
            ...policy, AllowList: scoped.length ? [...scoped, ...(policy.AllowList ?? [])] : policy.AllowList,
        });
        const resolved = hasPerTextOptions(options) ? options.map(merge) : merge(options);
        return RunWithPIIDecisionContext(
            { ContextUser, Provider },
            () => this.defaultEngine.DetectBatch(texts, resolved)
        );
    }

    /**
     * Redacts `text` using either an explicit `RedactionModeID` (resolved through `MJ: Redaction Modes`
     * + `BasePIIRedactionMode` plugin) or an L0 `Mode` operator name. Automatically handles reversible
     * vault creation/reuse and storage persistence; refuses `PersistVault=true` when no durable
     * encrypted vault storage is configured.
     */
    public async Redact(
        text: string,
        options: MJPIIContextRedactOptions = {}
    ): Promise<PIIRedactResult> {
        return this.executeRedaction(options, (engine, resolved) => engine.Redact(text, resolved));
    }

    /** Redacts texts together so reversible tokens share a single authorized vault and save. */
    public async RedactBatch(
        texts: readonly string[],
        options: MJPIIContextRedactOptions = {}
    ): Promise<PIIRedactResult[]> {
        const batch = await this.executeRedaction(options, async (engine, resolved) => {
            const results = await engine.RedactBatch(texts, resolved);
            return { Results: results, Vault: results[0]?.Vault };
        });
        return batch.Results;
    }

    /**
     * Recursively scrubs structured JSON/object data using either `RedactionModeID` or `Mode`.
     */
    public async ScrubStructured<T>(
        data: T,
        options: MJPIIContextStructuredScrubOptions = {}
    ): Promise<StructuredScrubResult<T>> {
        return this.executeRedaction(options, (engine, resolved) => engine.ScrubStructured(data, resolved));
    }

    /** Validate before resolving modes or loading a vault, even for an empty payload. */
    private async executeRedaction<TResult extends { Vault?: PIIVault }>(
        options: MJPIIContextStructuredScrubOptions,
        operation: (engine: PIIProtectionEngine, resolved: StructuredScrubOptions) => Promise<TResult>
    ): Promise<TResult> {
        ValidatePIIScoreThreshold(options.ScoreThreshold);
        const { Engine, EffectiveMode, OperatorConfig, EffectiveEntityOperators } = await this.prepareEngineAndMode(
            options.RedactionModeID,
            options.Mode,
            options.OperatorConfig,
            options.EntityOperators,
            options.ContextUser,
            options.Provider
        );

        const persistVault = options.PersistVault === true;
        const requiresVault = this.isReversibleMode(Engine, EffectiveMode, EffectiveEntityOperators) || Boolean(options.Vault);
        if (persistVault && requiresVault) {
            this.AssertDurableEncryptedVaultStorage('PersistVault=true');
        }

        const scoped = await this.policyResolver.GetScopedAllowList(options.ContextUser, options.TenantKey, options.Provider);
        const mergedAllowList = scoped.length ? [...scoped, ...(options.AllowList ?? [])] : options.AllowList;

        return this.executeWithVaultConcurrency(
            Engine,
            EffectiveMode,
            { ...options, EntityOperators: EffectiveEntityOperators },
            requiresVault,
            persistVault,
            (vault) =>
                operation(Engine, {
                    ...options,
                    Mode: EffectiveMode,
                    OperatorConfig: OperatorConfig,
                    EntityOperators: EffectiveEntityOperators,
                    AllowList: mergedAllowList,
                    Vault: vault,
                    VaultOwnerUserID: options.VaultOwnerUserID ?? options.ContextUser?.ID,
                    VaultTTLMs: options.VaultTTLMs ?? DEFAULT_VAULT_TTL_MS,
                })
        );
    }

    /**
     * Loads a vault by `vaultID` with strict principal enforcement (`OwnerUserID` match via `UUIDsEqual`
     * or vault-admin role) and restores `[[PII:TYPE_N]]` placeholders.
     */
    public async RehydrateWithVaultID(
        text: string,
        vaultID: string,
        contextUser: UserInfo | undefined,
        options?: PIIRehydrateOptions & { Provider?: IMetadataProvider; VaultAdminRoles?: readonly string[] }
    ): Promise<MJPIIVaultRehydrateResult | null> {
        if (!contextUser || !contextUser.ID) {
            throw new PIIVaultAccessDeniedError(vaultID, 'ContextUser is required to rehydrate PII vaults.');
        }

        const snapshot = await this.loadAuthorizedVaultSnapshot(
            vaultID,
            contextUser,
            options?.Provider,
            options?.VaultAdminRoles
        );
        if (!snapshot) {
            return null;
        }

        const vault = PIIVault.FromSnapshot(snapshot);
        if (vault.IsExpired()) {
            throw new PIIVaultExpiredError(vaultID);
        }

        const restored = vault.Rehydrate(text, {
            AllowedEntityTypes: options?.AllowedEntityTypes,
            UnknownTokenBehavior: options?.UnknownTokenBehavior,
        });

        return {
            ...restored,
            VaultID: vaultID,
        };
    }

    /**
     * Builds an L0 `PIIProtectionEngine` pre-populated with server-keyed HMAC `hash`, all live
     * runtime-registered `CoreEngine` recognizers, plus a resolved `MJ: Redaction Modes` plugin so
     * callers (`InferProcessor`, `ScrubPIIStage`, actions) execute both built-in and custom plugin
     * modes cleanly without ever falling back to unsalted SHA-256 or dropping custom recognizers.
     */
    public CreateEngineForResolvedMode(resolvedMode: ResolvedRedactionMode): PIIProtectionEngine {
        const registry = this.defaultEngine.GetOperatorRegistry().Clone();
        if (!this.coreConfig.OperatorRegistry && !registry.Has('hash')) {
            registry.Register(new KeyedHmacHashOperator());
        }
        this.modeResolver.RegisterResolvedInto(resolvedMode, registry);
        return this.createCoreEngine(registry, this.getRuntimeRegisteredRecognizers(), false).Engine;
    }

    private createDefaultOperatorRegistry(): PIIRedactionOperatorRegistry {
        const registry = this.coreConfig.OperatorRegistry
            ? this.coreConfig.OperatorRegistry.Clone()
            : PIIRedactionOperatorRegistry.CreateDefault();
        if (!this.coreConfig.OperatorRegistry) {
            registry.Register(new KeyedHmacHashOperator());
        }
        return registry;
    }

    /**
     * Returns Stage-1 recognizers added at runtime through `CoreEngine.RegisterRecognizer(...)`
     * (entries appended beyond the initial built-in / `CoreConfig` recognizer set).
     */
    private getRuntimeRegisteredRecognizers(): readonly IPIIRecognizer[] {
        const recognizers = this.defaultEngine.GetRecognizers();
        if (recognizers.length <= this.defaultEngineSeededRecognizerCount) {
            return [];
        }
        return recognizers.slice(this.defaultEngineSeededRecognizerCount);
    }

    /**
     * Unified L0 engine factory used across constructor, `Configure()`, `CreateEngineForResolvedMode()`,
     * and `prepareEngineAndMode()`. Re-registers runtime-added recognizers via `RegisterRecognizer()`
     * rather than passing built-ins through `config.Recognizers` so narrow profiles like
     * `CredentialsOnly` never widen with built-in entity types while explicit `CoreConfig.Recognizers`
     * overrides remain in full effect.
     */
    private createCoreEngine(
        operatorRegistry: PIIRedactionOperatorRegistry,
        runtimeRecognizers: readonly IPIIRecognizer[],
        includeAdditionalOperators: boolean
    ): { Engine: PIIProtectionEngine; SeededRecognizerCount: number } {
        const { AdditionalOperators, ...restCoreConfig } = this.coreConfig;
        const engine = new PIIProtectionEngine({
            ...restCoreConfig,
            ...(includeAdditionalOperators && AdditionalOperators ? { AdditionalOperators } : {}),
            ...(this.stage2Model ? { Stage2Model: this.stage2Model } : {}),
            OperatorRegistry: operatorRegistry,
        });
        const seededRecognizerCount = engine.GetRecognizers().length;
        if (runtimeRecognizers.length > 0) {
            const existing = new Set<IPIIRecognizer>(engine.GetRecognizers());
            for (const recognizer of runtimeRecognizers) {
                if (!existing.has(recognizer)) {
                    engine.RegisterRecognizer(recognizer);
                    existing.add(recognizer);
                }
            }
        }
        return { Engine: engine, SeededRecognizerCount: seededRecognizerCount };
    }

    private isReversibleMode(
        engine: PIIProtectionEngine,
        mode: PIIOperatorType,
        entityOperators: Readonly<Partial<Record<string, PIIOperatorConfig>>> | undefined
    ): boolean {
        const registry = engine.GetOperatorRegistry();
        return (
            registry.Resolve(mode).IsReversible ||
            Object.values(entityOperators ?? {}).some(
                (cfg) => cfg && registry.Resolve(cfg.Type).IsReversible
            )
        );
    }

    private async prepareEngineAndMode(
        redactionModeID: string | null | undefined,
        requestedMode: PIIOperatorType | undefined,
        operatorConfig: Partial<Omit<PIIOperatorConfig, 'Type'>> | undefined,
        entityOperators: MJPIIContextRedactOptions['EntityOperators'],
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined
    ): Promise<{
        Engine: PIIProtectionEngine;
        EffectiveMode: PIIOperatorType;
        OperatorConfig?: Partial<Omit<PIIOperatorConfig, 'Type'>>;
        EffectiveEntityOperators?: MJPIIContextRedactOptions['EntityOperators'];
    }> {
        const baseRegistry = this.defaultEngine.GetOperatorRegistry();
        const topLevel = await this.resolveTopLevelMode(
            redactionModeID,
            requestedMode,
            baseRegistry,
            contextUser,
            provider
        );

        const entityResult = await this.resolveEntityOperatorModes(
            entityOperators,
            baseRegistry,
            topLevel.WorkingRegistry,
            contextUser,
            provider
        );

        const finalEngine = entityResult.WorkingRegistry
            ? this.createCoreEngine(
                  entityResult.WorkingRegistry,
                  this.getRuntimeRegisteredRecognizers(),
                  false
              ).Engine
            : this.defaultEngine;

        return {
            Engine: finalEngine,
            EffectiveMode: topLevel.EffectiveMode,
            OperatorConfig: operatorConfig,
            EffectiveEntityOperators: entityResult.EffectiveEntityOperators,
        };
    }

    /**
     * Resolves a top-level `RedactionModeID` or unregistered `Mode` name onto a cloned registry
     * under its unique per-row scoped key so built-in operators in `baseRegistry` are never clobbered.
     */
    private async resolveTopLevelMode(
        redactionModeID: string | null | undefined,
        requestedMode: PIIOperatorType | undefined,
        baseRegistry: PIIRedactionOperatorRegistry,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined
    ): Promise<{
        EffectiveMode: PIIOperatorType;
        WorkingRegistry: PIIRedactionOperatorRegistry | null;
    }> {
        if (redactionModeID && redactionModeID.trim().length > 0) {
            const resolved = await this.modeResolver.Resolve(redactionModeID, contextUser, provider);
            if (!resolved) {
                throw new Error(`Active MJ: Redaction Modes record '${redactionModeID}' was not found.`);
            }
            const workingRegistry = baseRegistry.Clone();
            const scopedKey = this.modeResolver.RegisterResolvedScopedInto(resolved, workingRegistry);
            return { EffectiveMode: scopedKey, WorkingRegistry: workingRegistry };
        }

        const modeName = requestedMode ?? 'redact';
        if (!baseRegistry.Has(modeName)) {
            const resolvedByName = await this.modeResolver.Resolve(modeName, contextUser, provider);
            if (resolvedByName) {
                const workingRegistry = baseRegistry.Clone();
                const scopedKey = this.modeResolver.RegisterResolvedScopedInto(resolvedByName, workingRegistry);
                return { EffectiveMode: scopedKey, WorkingRegistry: workingRegistry };
            }
        }
        return { EffectiveMode: modeName, WorkingRegistry: null };
    }

    /**
     * Resolves any unregistered `MJ: Redaction Modes` rows referenced inside `EntityOperators` under
     * unique per-row scoped keys so two rows sharing a `DriverClass` (or a top-level `RedactionModeID`
     * sharing a `DriverClass`) never overwrite each other or any built-in operator in `baseRegistry`.
     */
    private async resolveEntityOperatorModes(
        entityOperators: MJPIIContextRedactOptions['EntityOperators'],
        baseRegistry: PIIRedactionOperatorRegistry,
        initialWorkingRegistry: PIIRedactionOperatorRegistry | null,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined
    ): Promise<{
        WorkingRegistry: PIIRedactionOperatorRegistry | null;
        EffectiveEntityOperators?: MJPIIContextRedactOptions['EntityOperators'];
    }> {
        if (!entityOperators || Object.keys(entityOperators).length === 0) {
            return { WorkingRegistry: initialWorkingRegistry, EffectiveEntityOperators: entityOperators };
        }

        let workingRegistry = initialWorkingRegistry;
        let effectiveEntityOps: Record<string, PIIOperatorConfig> | null = null;
        const resolvedByType = new Map<string, ResolvedRedactionMode | null>();

        for (const [entityKey, cfg] of Object.entries(entityOperators)) {
            if (!cfg || !cfg.Type) {
                continue;
            }
            const opType = String(cfg.Type);
            if (baseRegistry.Has(opType)) {
                continue;
            }
            const lookupKey = opType.trim().toLowerCase();
            let resolvedOp = resolvedByType.get(lookupKey);
            if (resolvedOp === undefined) {
                resolvedOp = await this.modeResolver.Resolve(opType, contextUser, provider);
                resolvedByType.set(lookupKey, resolvedOp);
            }
            if (resolvedOp) {
                workingRegistry ??= baseRegistry.Clone();
                const scopedKey = this.modeResolver.RegisterResolvedScopedInto(resolvedOp, workingRegistry);
                effectiveEntityOps ??= { ...(entityOperators as Record<string, PIIOperatorConfig>) };
                effectiveEntityOps[entityKey] = {
                    ...cfg,
                    Type: scopedKey,
                };
            }
        }

        return {
            WorkingRegistry: workingRegistry,
            EffectiveEntityOperators: (effectiveEntityOps ?? entityOperators) as MJPIIContextRedactOptions['EntityOperators'],
        };
    }

    /**
     * Runs a vault-bearing redaction or structured scrub inside a per-normalized-VaultID
     * in-process lock with optimistic-concurrency reload-and-retry on `PIIVaultConflictError` (F-2).
     */
    private async executeWithVaultConcurrency<TResult extends { Vault?: PIIVault }>(
        engine: PIIProtectionEngine,
        effectiveMode: PIIOperatorType,
        options: Pick<
            MJPIIContextRedactOptions,
            | 'EntityOperators'
            | 'Vault'
            | 'VaultID'
            | 'ContextUser'
            | 'Provider'
            | 'VaultOwnerUserID'
            | 'VaultConversationID'
            | 'VaultTTLMs'
        >,
        requiresVault: boolean,
        persistVault: boolean,
        operation: (vault: PIIVault | undefined) => Promise<TResult>
    ): Promise<TResult> {
        const lockVaultID = requiresVault ? (options.VaultID ?? options.Vault?.VaultID) : undefined;
        return this.WithVaultLock(lockVaultID, async () => {
            for (let attempt = 0; ; attempt++) {
                const {
                    Vault: vault,
                    LoadedFromDurable: loadedFromDurable,
                    LoadedFromPrimary: loadedFromPrimary,
                    LoadedVersion: loadedVersion,
                } = await this.resolveOrCreateVault(
                    engine,
                    effectiveMode,
                    options.EntityOperators,
                    options.Vault,
                    options.VaultID,
                    options.ContextUser,
                    options.Provider,
                    options.VaultOwnerUserID,
                    options.VaultConversationID,
                    options.VaultTTLMs
                );

                const result = await RunWithPIIDecisionContext(
                    { ContextUser: options.ContextUser, Provider: options.Provider },
                    () => operation(vault)
                );

                const effectivePersistToDurable = persistVault || loadedFromDurable;
                if (result.Vault && (effectivePersistToDurable || options.VaultID || result.Vault.Size > 0)) {
                    try {
                        await this.saveVaultSnapshot(
                            result.Vault,
                            effectivePersistToDurable,
                            options.ContextUser,
                            options.Provider,
                            options.Vault
                                ? undefined
                                : { LoadedFromPrimary: loadedFromPrimary, LoadedVersion: loadedVersion }
                        );
                    } catch (err) {
                        if (
                            err instanceof PIIVaultConflictError &&
                            !options.Vault &&
                            attempt < MAX_VAULT_SAVE_CONFLICT_RETRIES
                        ) {
                            continue;
                        }
                        throw err;
                    }
                }

                return result;
            }
        });
    }

    /**
     * Serializes the full load-redact-save critical section per normalized `VaultID` in process,
     * deterministically removing the lock entry once the last queued operation settles (F-2).
     */
    public async WithVaultLock<T>(vaultID: string | undefined, fn: () => Promise<T>): Promise<T> {
        const trimmed = vaultID?.trim();
        if (!trimmed) {
            return fn();
        }
        const lockKey = NormalizeUUID(trimmed);
        const previous = this.vaultLocks.get(lockKey) ?? Promise.resolve();

        let release!: () => void;
        const current = new Promise<void>((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => current);
        this.vaultLocks.set(lockKey, tail);

        await previous;
        try {
            return await fn();
        } finally {
            release();
            if (this.vaultLocks.get(lockKey) === tail) {
                this.vaultLocks.delete(lockKey);
            }
        }
    }

    private async resolveOrCreateVault(
        engine: PIIProtectionEngine,
        mode: PIIOperatorType,
        entityOperators: Readonly<Partial<Record<string, PIIOperatorConfig>>> | undefined,
        providedVault: PIIVault | undefined,
        vaultID: string | undefined,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined,
        ownerUserID: string | undefined,
        conversationID: string | undefined,
        ttlMs: number | undefined
    ): Promise<{
        Vault: PIIVault | undefined;
        LoadedFromDurable: boolean;
        LoadedFromPrimary: boolean;
        LoadedVersion: number;
    }> {
        if (providedVault) {
            return { Vault: providedVault, LoadedFromDurable: false, LoadedFromPrimary: false, LoadedVersion: 0 };
        }
        if (!this.isReversibleMode(engine, mode, entityOperators)) {
            return { Vault: undefined, LoadedFromDurable: false, LoadedFromPrimary: false, LoadedVersion: 0 };
        }
        if (vaultID) {
            const existing = await this.loadAuthorizedVaultSnapshotWithSource(vaultID, contextUser, provider);
            if (existing) {
                return {
                    Vault: PIIVault.FromSnapshot(existing.Snapshot),
                    LoadedFromDurable: existing.LoadedFromDurable,
                    LoadedFromPrimary: existing.LoadedFromPrimary,
                    LoadedVersion: existing.Version,
                };
            }
        }
        return {
            Vault: new PIIVault({
                VaultID: vaultID,
                OwnerUserID: ownerUserID ?? contextUser?.ID,
                ConversationID: conversationID,
                TTLMs: ttlMs ?? DEFAULT_VAULT_TTL_MS,
            }),
            LoadedFromDurable: false,
            LoadedFromPrimary: false,
            LoadedVersion: 0,
        };
    }

    private async saveVaultSnapshot(
        vault: PIIVault,
        persistToDurable: boolean,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined,
        concurrency?: { LoadedFromPrimary: boolean; LoadedVersion: number }
    ): Promise<void> {
        const snapshot = vault.ExportSnapshot();
        // When PersistVault is false/omitted AND the vault was not loaded from durable storage,
        // keep new or already-ephemeral vaults strictly in the ephemeral AES-256-GCM in-memory store
        // so nothing is written to MJ: User Settings unless PersistVault=true or continuing a durable vault.
        const targetStorage: IPIIVaultStorage =
            !persistToDurable && this.HasDurableEncryptedVaultStorage
                ? this.ephemeralVaultStorage
                : this.vaultStorage;

        if (targetStorage instanceof EncryptedPIIVaultStorage) {
            let expectedVersion: number | undefined;
            if (concurrency) {
                const targetIsPrimary = targetStorage === this.vaultStorage;
                expectedVersion = targetIsPrimary
                    ? concurrency.LoadedFromPrimary
                        ? concurrency.LoadedVersion
                        : 0
                    : !concurrency.LoadedFromPrimary && concurrency.LoadedVersion > 0
                      ? concurrency.LoadedVersion
                      : 0;
            }
            await targetStorage.SaveForUser(
                snapshot,
                contextUser,
                provider,
                expectedVersion !== undefined ? { ExpectedVersion: expectedVersion } : undefined
            );
        } else {
            await targetStorage.Save(snapshot);
        }

        if (persistToDurable && this.vaultStorage !== this.ephemeralVaultStorage) {
            // Remove any prior ephemeral copy when promoting or updating a durable vault so a stale
            // in-process copy can never diverge from durable storage.
            await this.ephemeralVaultStorage.DeleteForUser(snapshot.VaultID, contextUser, provider);
        }

        await this.maybeSweepExpired(contextUser, provider);
    }

    private async maybeSweepExpired(
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined
    ): Promise<void> {
        const now = Date.now();
        if (now - this.lastOpportunisticSweepAtMs < MIN_OPPORTUNISTIC_SWEEP_INTERVAL_MS) {
            return;
        }
        this.lastOpportunisticSweepAtMs = now;
        try {
            await this.SweepExpiredVaults(now, contextUser, provider);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`MJPIIProtectionEngine: opportunistic expired-vault sweep failed: ${msg}`);
        }
    }

    private async loadAuthorizedVaultSnapshot(
        vaultID: string,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined,
        vaultAdminRoles?: readonly string[]
    ): Promise<PIIVaultSnapshot | undefined> {
        const loaded = await this.loadAuthorizedVaultSnapshotWithSource(
            vaultID,
            contextUser,
            provider,
            vaultAdminRoles
        );
        return loaded?.Snapshot;
    }

    private async loadAuthorizedVaultSnapshotWithSource(
        vaultID: string,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined,
        vaultAdminRoles?: readonly string[]
    ): Promise<{ Snapshot: PIIVaultSnapshot; LoadedFromDurable: boolean; LoadedFromPrimary: boolean; Version: number } | undefined> {
        // Always check the configured primary/durable storage FIRST so a stale in-process ephemeral copy
        // can NEVER shadow a newer durable vault (or mask durable expiry / access denial — F-3).
        if (this.vaultStorage instanceof EncryptedPIIVaultStorage) {
            const primaryLoaded = await this.vaultStorage.LoadForUserWithVersion(vaultID, contextUser, provider, {
                ThrowOnExpired: true,
            });
            if (primaryLoaded) {
                return {
                    Snapshot: primaryLoaded.Snapshot,
                    LoadedFromDurable: this.vaultStorage.IsDurable,
                    LoadedFromPrimary: true,
                    Version: primaryLoaded.Version,
                };
            }
        } else {
            const snapshot = await this.vaultStorage.Load(vaultID);
            if (!snapshot) {
                if (this.vaultStorage instanceof MJPIIInMemoryVaultStorage && this.vaultStorage.WasExpired(vaultID)) {
                    await this.vaultStorage.Delete(vaultID);
                    throw new PIIVaultExpiredError(vaultID);
                }
            } else {
                if (snapshot.ExpiresAt !== undefined && Date.now() >= snapshot.ExpiresAt) {
                    await this.vaultStorage.Delete(vaultID);
                    throw new PIIVaultExpiredError(vaultID);
                }
                if (snapshot.OwnerUserID) {
                    if (!contextUser || !contextUser.ID) {
                        throw new PIIVaultAccessDeniedError(
                            vaultID,
                            'ContextUser is required to access an owned PII vault.'
                        );
                    }
                    const isOwner = UUIDsEqual(snapshot.OwnerUserID, contextUser.ID);
                    const adminSet = new Set(
                        (vaultAdminRoles ?? ['Administrator', 'PII Vault Admin']).map((r) => r.trim().toLowerCase())
                    );
                    const isAdmin = (contextUser.UserRoles ?? []).some(
                        (ur) => ur.Role && adminSet.has(ur.Role.trim().toLowerCase())
                    );
                    if (!isOwner && !isAdmin) {
                        throw new PIIVaultAccessDeniedError(
                            vaultID,
                            `Access denied for PII vault '${vaultID}': caller is not the vault owner or an authorized admin.`
                        );
                    }
                }
                return { Snapshot: snapshot, LoadedFromDurable: false, LoadedFromPrimary: true, Version: 1 };
            }
        }

        // Fall back to the in-process ephemeral encrypted store only when primary/durable storage has no copy.
        if (this.vaultStorage !== this.ephemeralVaultStorage) {
            const ephemeralLoaded = await this.ephemeralVaultStorage.LoadForUserWithVersion(
                vaultID,
                contextUser,
                provider,
                { ThrowOnExpired: true }
            );
            if (ephemeralLoaded) {
                return {
                    Snapshot: ephemeralLoaded.Snapshot,
                    LoadedFromDurable: false,
                    LoadedFromPrimary: false,
                    Version: ephemeralLoaded.Version,
                };
            }
        }

        return undefined;
    }
}
