/**
 * `MJPIIProtectionEngine` — MJ Platform Singleton (`extends BaseSingleton<MJPIIProtectionEngine>`)
 * composing:
 * - L0 `PIIProtectionEngine`
 * - Platform-wide `RedactionModeResolver` (`MJ: Redaction Modes` + `BasePIIRedactionMode` plugins)
 * - ClassFactory `BasePIIDetectorProvider` resolution
 * - Pluggable `IPIIVaultStorage` / `EncryptedPIIVaultStorage`
 * - `MJPIIPolicyResolver` (cascaded `RedactionModeID` + scoped allow-lists)
 * - `MJPromptPIIDecisionModel`
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseSingleton, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    type IPIIDecisionModel,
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
    type StructuredScrubOptions,
    type StructuredScrubResult,
} from '@memberjunction/pii-protection';
import { BasePIIDetectorProvider, type PIIDetectorProviderInitOptions } from './BasePIIDetectorProvider.js';
import {
    EncryptedPIIVaultStorage,
    PIIVaultAccessDeniedError,
    PIIVaultExpiredError,
} from './EncryptedPIIVaultStorage.js';
import { MJPIIPolicyResolver, type MJPIIPolicyCascadeInput, type ResolvedMJPIIPolicy } from './MJPIIPolicyResolver.js';
import { LoadBuiltInPIIRedactionModes } from './redaction-modes/BuiltInRedactionModes.js';
import { RedactionModeResolver, type ResolvedRedactionMode } from './redaction-modes/RedactionModeResolver.js';

/** Default in-memory/persisted vault TTL in milliseconds (60 minutes). */
export const DEFAULT_VAULT_TTL_MS = 60 * 60 * 1000; // 60m default vault lifetime for action/conversation pseudonymization

/** Extended redaction options supporting platform `RedactionModeID`, vault persistence, and MJ context. */
export interface MJPIIContextRedactOptions extends PIIRedactOptions {
    /** Optional `MJ: Redaction Modes` ID (or name/driver class) overriding `Mode`. */
    RedactionModeID?: string | null;
    /** Optional existing vault ID to load for coreference continuity. */
    VaultID?: string;
    /** When `true` and an encrypted storage is configured, persists the vault snapshot. */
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
    Stage2Model?: IPIIDecisionModel;
    VaultStorage?: IPIIVaultStorage;
    ModeResolver?: RedactionModeResolver;
    PolicyResolver?: MJPIIPolicyResolver;
}

/**
 * Default in-memory vault storage for `MJPIIProtectionEngine` that surfaces expired snapshots
 * to `loadAuthorizedVaultSnapshot` so callers receive `VAULT_EXPIRED` instead of `VAULT_NOT_FOUND`.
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

/**
 * MemberJunction PII Protection Engine singleton bridging L0 `@memberjunction/pii-protection`
 * with MJ metadata, ClassFactory plugins, encrypted vaults, and AI prompts.
 */
export class MJPIIProtectionEngine extends BaseSingleton<MJPIIProtectionEngine> {
    private coreConfig: PIIProtectionConfig = {};
    private stage2Model?: IPIIDecisionModel;
    private vaultStorage: IPIIVaultStorage = new MJPIIInMemoryVaultStorage();
    private modeResolver: RedactionModeResolver;
    private policyResolver: MJPIIPolicyResolver;
    private defaultEngine: PIIProtectionEngine;

    public constructor() {
        super();
        LoadBuiltInPIIRedactionModes();
        this.modeResolver = new RedactionModeResolver();
        this.policyResolver = new MJPIIPolicyResolver({ ModeResolver: this.modeResolver });
        this.defaultEngine = new PIIProtectionEngine(this.coreConfig);
    }

    public static get Instance(): MJPIIProtectionEngine {
        return super.getInstance<MJPIIProtectionEngine>();
    }

    /** Configures engine dependencies (Stage-2 model, encrypted vault storage, resolvers, core config). */
    public Configure(options: MJPIIEngineConfigureOptions): void {
        if (options.CoreConfig) {
            this.coreConfig = { ...options.CoreConfig };
        }
        if (options.Stage2Model !== undefined) {
            this.stage2Model = options.Stage2Model;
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
        this.defaultEngine = new PIIProtectionEngine({
            ...this.coreConfig,
            ...(this.stage2Model ? { Stage2Model: this.stage2Model } : {}),
        });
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
     * Detects PII in `text`, automatically merging the caller's scoped allow-list.
     */
    public async Detect(
        text: string,
        options?: PIIDetectOptions & { ContextUser?: UserInfo; Provider?: IMetadataProvider; TenantKey?: string }
    ): Promise<PIIDetectResult> {
        const scopedAllowList = await this.policyResolver.GetScopedAllowList(
            options?.ContextUser,
            options?.TenantKey,
            options?.Provider
        );
        const mergedAllowList =
            scopedAllowList.length > 0
                ? [...scopedAllowList, ...(options?.AllowList ?? [])]
                : options?.AllowList;
        return this.defaultEngine.Detect(text, {
            ...options,
            AllowList: mergedAllowList,
        });
    }

    /**
     * Redacts `text` using either an explicit `RedactionModeID` (resolved through `MJ: Redaction Modes`
     * + `BasePIIRedactionMode` plugin) or an L0 `Mode` operator name. Automatically handles reversible
     * vault creation/reuse and storage persistence.
     */
    public async Redact(
        text: string,
        options: MJPIIContextRedactOptions = {}
    ): Promise<PIIRedactResult> {
        const { Engine, EffectiveMode, OperatorConfig } = await this.prepareEngineAndMode(
            options.RedactionModeID,
            options.Mode,
            options.OperatorConfig,
            options.ContextUser,
            options.Provider
        );

        const scopedAllowList = await this.policyResolver.GetScopedAllowList(
            options.ContextUser,
            options.TenantKey,
            options.Provider
        );
        const mergedAllowList =
            scopedAllowList.length > 0
                ? [...scopedAllowList, ...(options.AllowList ?? [])]
                : options.AllowList;

        const vault = await this.resolveOrCreateVault(
            Engine,
            EffectiveMode,
            options.EntityOperators,
            options.Vault,
            options.VaultID,
            options.ContextUser,
            options.Provider,
            options.VaultOwnerUserID,
            options.VaultConversationID,
            options.VaultTTLMs
        );

        const result = await Engine.Redact(text, {
            ...options,
            Mode: EffectiveMode,
            OperatorConfig: OperatorConfig,
            AllowList: mergedAllowList,
            Vault: vault,
            VaultOwnerUserID: options.VaultOwnerUserID ?? options.ContextUser?.ID,
            VaultTTLMs: options.VaultTTLMs ?? DEFAULT_VAULT_TTL_MS,
        });

        if (result.Vault && (options.PersistVault || options.VaultID || result.Vault.Size > 0)) {
            await this.saveVaultSnapshot(result.Vault, options.ContextUser, options.Provider);
        }

        return result;
    }

    /**
     * Recursively scrubs structured JSON/object data using either `RedactionModeID` or `Mode`.
     */
    public async ScrubStructured<T>(
        data: T,
        options: MJPIIContextStructuredScrubOptions = {}
    ): Promise<StructuredScrubResult<T>> {
        const { Engine, EffectiveMode, OperatorConfig } = await this.prepareEngineAndMode(
            options.RedactionModeID,
            options.Mode,
            options.OperatorConfig,
            options.ContextUser,
            options.Provider
        );

        const scopedAllowList = await this.policyResolver.GetScopedAllowList(
            options.ContextUser,
            options.TenantKey,
            options.Provider
        );
        const mergedAllowList =
            scopedAllowList.length > 0
                ? [...scopedAllowList, ...(options.AllowList ?? [])]
                : options.AllowList;

        const vault = await this.resolveOrCreateVault(
            Engine,
            EffectiveMode,
            options.EntityOperators,
            options.Vault,
            options.VaultID,
            options.ContextUser,
            options.Provider,
            options.VaultOwnerUserID,
            options.VaultConversationID,
            options.VaultTTLMs
        );

        const result = await Engine.ScrubStructured(data, {
            ...options,
            Mode: EffectiveMode,
            OperatorConfig: OperatorConfig,
            AllowList: mergedAllowList,
            Vault: vault,
            VaultOwnerUserID: options.VaultOwnerUserID ?? options.ContextUser?.ID,
            VaultTTLMs: options.VaultTTLMs ?? DEFAULT_VAULT_TTL_MS,
        });

        if (result.Vault && (options.PersistVault || options.VaultID || result.Vault.Size > 0)) {
            await this.saveVaultSnapshot(result.Vault, options.ContextUser, options.Provider);
        }

        return result;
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
     * Builds an L0 `PIIProtectionEngine` pre-populated with a resolved `MJ: Redaction Modes` plugin
     * so callers (such as `InferProcessor` or `ScrubPIIStage`) can execute custom plugin modes seamlessly.
     */
    public CreateEngineForResolvedMode(resolvedMode: ResolvedRedactionMode): PIIProtectionEngine {
        const registry = PIIRedactionOperatorRegistry.CreateDefault();
        this.modeResolver.RegisterResolvedInto(resolvedMode, registry);
        return new PIIProtectionEngine({
            ...this.coreConfig,
            ...(this.stage2Model ? { Stage2Model: this.stage2Model } : {}),
            OperatorRegistry: registry,
        });
    }

    private async prepareEngineAndMode(
        redactionModeID: string | null | undefined,
        requestedMode: PIIOperatorType | undefined,
        operatorConfig: Partial<Omit<PIIOperatorConfig, 'Type'>> | undefined,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined
    ): Promise<{
        Engine: PIIProtectionEngine;
        EffectiveMode: PIIOperatorType;
        OperatorConfig?: Partial<Omit<PIIOperatorConfig, 'Type'>>;
    }> {
        if (redactionModeID && redactionModeID.trim().length > 0) {
            const resolved = await this.modeResolver.Resolve(redactionModeID, contextUser, provider);
            if (!resolved) {
                throw new Error(`Active MJ: Redaction Modes record '${redactionModeID}' was not found.`);
            }
            const engine = this.CreateEngineForResolvedMode(resolved);
            return {
                Engine: engine,
                EffectiveMode: resolved.OperatorName,
                OperatorConfig: operatorConfig,
            };
        }

        const modeName = requestedMode ?? 'redact';
        if (!this.defaultEngine.GetOperatorRegistry().Has(modeName)) {
            const resolvedByName = await this.modeResolver.Resolve(modeName, contextUser, provider);
            if (resolvedByName) {
                return {
                    Engine: this.CreateEngineForResolvedMode(resolvedByName),
                    EffectiveMode: resolvedByName.OperatorName,
                    OperatorConfig: operatorConfig,
                };
            }
        }

        return {
            Engine: this.defaultEngine,
            EffectiveMode: modeName,
            OperatorConfig: operatorConfig,
        };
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
    ): Promise<PIIVault | undefined> {
        if (providedVault) {
            return providedVault;
        }
        const registry = engine.GetOperatorRegistry();
        const isReversible =
            registry.Resolve(mode).IsReversible ||
            Object.values(entityOperators ?? {}).some(
                (cfg) => cfg && registry.Resolve(cfg.Type).IsReversible
            );
        if (!isReversible) {
            return undefined;
        }
        if (vaultID) {
            const existing = await this.loadAuthorizedVaultSnapshot(vaultID, contextUser, provider);
            if (existing) {
                return PIIVault.FromSnapshot(existing);
            }
        }
        return new PIIVault({
            VaultID: vaultID,
            OwnerUserID: ownerUserID ?? contextUser?.ID,
            ConversationID: conversationID,
            TTLMs: ttlMs ?? DEFAULT_VAULT_TTL_MS,
        });
    }

    private async saveVaultSnapshot(
        vault: PIIVault,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined
    ): Promise<void> {
        const snapshot = vault.ExportSnapshot();
        if (this.vaultStorage instanceof EncryptedPIIVaultStorage) {
            await this.vaultStorage.SaveForUser(snapshot, contextUser, provider);
        } else {
            await this.vaultStorage.Save(snapshot);
        }
    }

    private async loadAuthorizedVaultSnapshot(
        vaultID: string,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider | undefined,
        vaultAdminRoles?: readonly string[]
    ) {
        if (this.vaultStorage instanceof EncryptedPIIVaultStorage) {
            return this.vaultStorage.LoadForUser(vaultID, contextUser, provider, { ThrowOnExpired: true });
        }
        const snapshot = await this.vaultStorage.Load(vaultID);
        if (!snapshot) {
            if (this.vaultStorage instanceof MJPIIInMemoryVaultStorage && this.vaultStorage.WasExpired(vaultID)) {
                await this.vaultStorage.Delete(vaultID);
                throw new PIIVaultExpiredError(vaultID);
            }
            return undefined;
        }
        if (snapshot.ExpiresAt !== undefined && Date.now() >= snapshot.ExpiresAt) {
            await this.vaultStorage.Delete(vaultID);
            throw new PIIVaultExpiredError(vaultID);
        }
        if (snapshot.OwnerUserID) {
            if (!contextUser || !contextUser.ID) {
                throw new PIIVaultAccessDeniedError(vaultID, 'ContextUser is required to access an owned PII vault.');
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
        return snapshot;
    }
}
