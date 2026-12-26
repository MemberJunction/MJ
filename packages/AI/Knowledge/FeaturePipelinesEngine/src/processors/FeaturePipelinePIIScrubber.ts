/**
 * @fileoverview `FeaturePipelinePIIScrubber` — helper used by `InferProcessor` when
 * `MJ: Record Processes.RedactionModeID` is configured.
 *
 * Resolves the `MJ: Redaction Modes` plugin via `RedactionModeResolver` (supporting all 5 built-ins
 * and any customer-registered `@RegisterClass(BasePIIRedactionMode, ...)` plugin), scrubs record data
 * BEFORE `FeatureValueCache` keys (`KeyJSON` / `KeyDisplay` / `InputHash`) and BEFORE LLM/Decision
 * drivers or shadow challengers receive `promptData` or `BuildUserMessage`, and optionally rehydrates
 * string output values (on fresh computes, single-record cache hits, batch cache hits, and batch
 * miss fan-out) when the resolved mode has `IsReversible === true` AND
 * `spec.PIIProtection?.RehydrateOutputs === true`.
 *
 * When `spec.PIIProtection?.EnableStage2` is omitted, passes `undefined` to L0 so the chosen
 * `PIIPolicyProfile`'s own `DefaultStage2Mode` and `DefaultStage2FailureMode` apply (for example,
 * `HIPAA_SafeHarbor` defaults to `'Always'` + `'FailClosed'`).
 *
 * @module @memberjunction/feature-pipelines-engine
 */

import { createHmac } from 'node:crypto';
import { type IMetadataProvider, LogWarning, type UserInfo } from '@memberjunction/core';
import { Canonicalize, NormalizeUUID } from '@memberjunction/global';
import { type DataFeaturePIIProtection, FeatureValueKey } from '@memberjunction/feature-pipelines';
import {
    GetProfileDefinition,
    IsSemanticEntityType,
    type PIIEntityType,
    type PIIPolicyProfile,
    type PIIProtectionEngine,
    PIIStage2FailedClosedError,
    type PIIStage2Mode,
    PIIVault,
    type StructuredScrubOptions,
} from '@memberjunction/pii-protection';
import {
    FormatInvalidPIIEntityTypesMessage,
    MJPIIProtectionEngine,
    NormalizeAndValidatePIIEntityTypes,
    RedactionModeResolver,
    type ResolvedRedactionMode,
    RunWithPIIDecisionContext,
} from '@memberjunction/pii-protection-mj';

/** Preserved prompt-data keys that carry framework constraint instructions rather than record PII. */
const PROMPT_DATA_ALLOW_PATHS: readonly string[] = ['constraints', 'ConstraintBlock'];

/** Resolved runtime state for one pipeline run's active `RedactionModeID`. */
interface ResolvedPipelineRedaction {
    Mode: ResolvedRedactionMode;
    Engine: PIIProtectionEngine;
}

/**
 * Per-processor PII scrubber managing mode resolution and ephemeral per-record `PIIVault` instances
 * for reversible output rehydration.
 */
export class FeaturePipelinePIIScrubber {
    private readonly redactionModeID: string;
    private readonly piiConfig?: DataFeaturePIIProtection;
    private readonly modeResolver?: RedactionModeResolver;
    private resolvedPromise?: Promise<ResolvedPipelineRedaction>;
    private readonly vaultsByRecordID = new Map<string, PIIVault>();
    private stage2DegradedCount = 0;
    private lastStage2Degraded = false;
    private loggedDegradedWarning = false;

    constructor(
        redactionModeID: string,
        piiConfig?: DataFeaturePIIProtection,
        modeResolver?: RedactionModeResolver
    ) {
        this.redactionModeID = redactionModeID;
        this.piiConfig = piiConfig;
        this.modeResolver = modeResolver;
    }

    /** Resolves and caches the `MJ: Redaction Modes` plugin + L0 engine for this run. */
    public async Resolve(
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ResolvedPipelineRedaction> {
        this.resolvedPromise ??= this.resolveInternal(contextUser, provider);
        return this.resolvedPromise;
    }

    /** Returns `true` when `RehydrateOutputs === true` AND the active redaction mode is reversible. */
    public async ShouldRehydrateOutputs(
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<boolean> {
        if (this.piiConfig?.RehydrateOutputs !== true) {
            return false;
        }
        const resolved = await this.Resolve(contextUser, provider);
        return resolved.Mode.IsReversible;
    }

    /** Returns `true` when a per-record ephemeral vault already exists for `recordID`. */
    public HasVault(recordID: string): boolean {
        return this.vaultsByRecordID.has(recordID);
    }

    /** Number of scrub invocations in this run where Stage-2 verification degraded under a Stage-1-only fallback profile. */
    public get Stage2DegradedCount(): number {
        return this.stage2DegradedCount;
    }

    /** True when the most recent scrub invocation degraded Stage-2 verification and continued with Stage-1 results. */
    public get LastStage2Degraded(): boolean {
        return this.lastStage2Degraded;
    }

    /** Returns `true` when any string inside `payload` contains a `[[PII:...]]` placeholder not in `recordID`'s vault. */
    public HasUnresolvedPlaceholders(recordID: string, payload: unknown): boolean {
        const vault = this.vaultsByRecordID.get(recordID);
        return this.hasUnresolvedRecursive(payload, vault, new WeakSet<object>());
    }

    /**
     * Builds the normalized raw cache-key object mirroring `FeatureValueCacheService.ComputeCacheKey`
     * normalization so equivalent raw key inputs produce identical keyed HMACs while distinct PII
     * values (such as Alice's vs Bob's email) never collapse onto one cache row (F-2).
     */
    public NormalizeRawCacheKeyBasis(
        rawRecordData: Record<string, unknown>,
        keyFields?: readonly string[]
    ): Record<string, unknown> {
        if (keyFields && keyFields.length > 0) {
            const keyObj: Record<string, unknown> = {};
            for (const field of keyFields) {
                const val = this.readFieldCaseInsensitive(rawRecordData, field);
                keyObj[field] = val !== undefined ? this.normalizeKeyInput(val) : null;
            }
            return keyObj;
        }
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawRecordData)) {
            out[k] = this.normalizeKeyInput(v);
        }
        return out;
    }

    /**
     * Computes a 64-char hex server-keyed HMAC-SHA256 cache hash combining the normalized
     * `RedactionModeID` + canonicalized `PIIProtection` policy, the scrubbed key hash, and the
     * normalized raw key basis so:
     * - `KeyJSON` and `KeyDisplay` remain 100% scrubbed (zero raw PII stored in cache metadata).
     * - Distinct raw PII key values produce distinct `keyHash`es (no cross-record cache collapse).
     * - Changing `RedactionModeID` or any `PIIProtection` setting (profile, entity types, threshold,
     *   Stage-2 flag, allow-list, or output rehydration) invalidates old cache entries even when
     *   `Caching.KeyFields` contain no detected PII (F-7).
     * - Low-entropy PII (SSNs, phone numbers) cannot be offline brute-forced from `KeyHash` (F-2).
     */
    public ComputeKeyedCacheHash(
        scrubbedKeyHash: string,
        rawKeyBasis: Record<string, unknown>,
        hmacSecretOverride?: Buffer
    ): string {
        const secret = hmacSecretOverride ?? MJPIIProtectionEngine.Instance.GetCacheKeyHmacSecret();
        const policyBasis = this.buildPolicyCacheHashBasis();
        return createHmac('sha256', secret)
            .update(
                `mj-pii-cache-key-v2\0${Canonicalize(policyBasis)}\0${scrubbedKeyHash}\0${Canonicalize(rawKeyBasis)}`
            )
            .digest('hex');
    }

    private buildPolicyCacheHashBasis(): Record<string, unknown> {
        const cfg = this.piiConfig;
        return {
            RedactionModeID: NormalizeUUID(this.redactionModeID),
            Profile: cfg?.Profile ?? 'StructuredPII',
            ...(cfg?.EntityTypes && cfg.EntityTypes.length > 0
                ? { EntityTypes: [...cfg.EntityTypes].map((e) => e.trim().toUpperCase()).sort() }
                : {}),
            ...(cfg?.ScoreThreshold !== undefined ? { ScoreThreshold: cfg.ScoreThreshold } : {}),
            ...(cfg?.EnableStage2 !== undefined ? { EnableStage2: cfg.EnableStage2 } : {}),
            ...(cfg?.AllowList && cfg.AllowList.length > 0
                ? { AllowList: [...cfg.AllowList].map((a) => a.trim()).sort() }
                : {}),
            ...(cfg?.RehydrateOutputs !== undefined ? { RehydrateOutputs: cfg.RehydrateOutputs } : {}),
        };
    }

    /**
     * Scrubs a plain record payload before `FeatureValueCacheService.ComputeCacheKey` so
     * `KeyJSON` and `KeyDisplay` never persist raw PII.
     */
    public async ScrubRecordForCacheKey(
        recordID: string,
        recordData: Record<string, unknown>,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<Record<string, unknown>> {
        const resolved = await this.Resolve(contextUser, provider);
        const vault = this.getOrCreateRecordVault(recordID, resolved.Mode, contextUser);
        const profile: PIIPolicyProfile = this.piiConfig?.Profile ?? 'StructuredPII';
        const entityTypes = this.resolveValidatedEntityTypes(resolved.Engine);
        const result = await RunWithPIIDecisionContext({ ContextUser: contextUser, Provider: provider }, () =>
            resolved.Engine.ScrubStructured(recordData, this.buildScrubOptions(resolved, vault))
        );
        this.assertNotDegradedWhenProtected(result.Stage2Degraded, profile, entityTypes);
        if (result.Vault) {
            this.vaultsByRecordID.set(recordID, result.Vault);
        }
        return result.ScrubbedData;
    }

    /**
     * Scrubs `promptData` (keeping `constraints` and `ConstraintBlock` untouched) before passing it
     * to `LLMFeaturePipelineDriver`, `DecisionFeaturePipelineDriver`, or a shadow challenger.
     */
    public async ScrubPromptData(
        recordID: string,
        promptData: Record<string, unknown>,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<Record<string, unknown>> {
        const resolved = await this.Resolve(contextUser, provider);
        const vault = this.getOrCreateRecordVault(recordID, resolved.Mode, contextUser);
        const profile: PIIPolicyProfile = this.piiConfig?.Profile ?? 'StructuredPII';
        const entityTypes = this.resolveValidatedEntityTypes(resolved.Engine);
        const result = await RunWithPIIDecisionContext({ ContextUser: contextUser, Provider: provider }, () =>
            resolved.Engine.ScrubStructured(
                promptData,
                this.buildScrubOptions(resolved, vault, PROMPT_DATA_ALLOW_PATHS)
            )
        );
        this.assertNotDegradedWhenProtected(result.Stage2Degraded, profile, entityTypes);
        if (result.Vault) {
            this.vaultsByRecordID.set(recordID, result.Vault);
        }
        return result.ScrubbedData;
    }

    /**
     * Scrubs a JSON-encoded `BuildUserMessage` string before it reaches `LLMFeaturePipelineDriver`
     * or a shadow challenger.
     */
    public async ScrubUserMessage(
        recordID: string,
        userMessage: string | null,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<string | null> {
        if (userMessage === null || userMessage.length === 0) {
            return userMessage;
        }
        const resolved = await this.Resolve(contextUser, provider);
        const vault = this.getOrCreateRecordVault(recordID, resolved.Mode, contextUser);

        const profile: PIIPolicyProfile = this.piiConfig?.Profile ?? 'StructuredPII';
        const entityTypes = this.resolveValidatedEntityTypes(resolved.Engine);

        // User messages from BuildUserMessage are JSON objects; scrub structurally to preserve field-name context hints
        let parsedObject: object | null = null;
        try {
            const parsed = JSON.parse(userMessage) as unknown;
            if (parsed && typeof parsed === 'object') {
                parsedObject = parsed;
            }
        } catch {
            // Fall through to plain text redaction
        }

        if (parsedObject !== null) {
            const scrubbed = await RunWithPIIDecisionContext(
                { ContextUser: contextUser, Provider: provider },
                () => resolved.Engine.ScrubStructured(parsedObject, this.buildScrubOptions(resolved, vault))
            );
            this.assertNotDegradedWhenProtected(scrubbed.Stage2Degraded, profile, entityTypes);
            if (scrubbed.Vault) {
                this.vaultsByRecordID.set(recordID, scrubbed.Vault);
            }
            return JSON.stringify(scrubbed.ScrubbedData);
        }

        const redacted = await RunWithPIIDecisionContext({ ContextUser: contextUser, Provider: provider }, () =>
            resolved.Engine.Redact(userMessage, {
                Mode: resolved.Mode.OperatorName,
                Profile: profile,
                EntityTypes: entityTypes,
                ScoreThreshold: this.piiConfig?.ScoreThreshold,
                EnableStage2: this.resolveStage2Mode(profile, entityTypes),
                AllowList: this.piiConfig?.AllowList,
                Vault: vault,
            })
        );
        this.assertNotDegradedWhenProtected(redacted.Stage2Degraded, profile, entityTypes);
        if (redacted.Vault) {
            this.vaultsByRecordID.set(recordID, redacted.Vault);
        }
        return redacted.RedactedText;
    }

    /**
     * When the resolved mode has `IsReversible === true` AND `spec.PIIProtection?.RehydrateOutputs === true`,
     * recursively rehydrates string values inside `payload` using the record's in-memory `PIIVault`.
     */
    public async RehydrateOutputPayload<T>(
        recordID: string,
        payload: T,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<T> {
        if (this.piiConfig?.RehydrateOutputs !== true || payload === null || payload === undefined) {
            return payload;
        }
        const resolved = await this.Resolve(contextUser, provider);
        if (!resolved.Mode.IsReversible) {
            return payload;
        }
        const vault = this.vaultsByRecordID.get(recordID);
        if (!vault || vault.Size === 0) {
            return payload;
        }
        return this.rehydrateRecursive(payload, vault, new WeakSet<object>()) as T;
    }

    /** Releases the ephemeral in-memory vault for a single finished record. */
    public ClearRecordVault(recordID: string): void {
        this.vaultsByRecordID.delete(recordID);
    }

    /** Releases all ephemeral in-memory vaults held by this scrubber. */
    public ClearAllVaults(): void {
        this.vaultsByRecordID.clear();
    }

    private async resolveInternal(
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ResolvedPipelineRedaction> {
        const resolver = this.modeResolver ?? MJPIIProtectionEngine.Instance.ModeResolver;
        const mode = await resolver.ResolveByID(this.redactionModeID, contextUser, provider);
        if (!mode) {
            throw new Error(
                `Feature Pipeline RedactionModeID '${this.redactionModeID}' could not be resolved to an Active MJ: Redaction Modes row.`
            );
        }
        const engine = MJPIIProtectionEngine.Instance.CreateEngineForResolvedMode(mode);
        return { Mode: mode, Engine: engine };
    }

    private getOrCreateRecordVault(
        recordID: string,
        mode: ResolvedRedactionMode,
        contextUser?: UserInfo
    ): PIIVault | undefined {
        if (!mode.IsReversible) {
            return undefined;
        }
        let vault = this.vaultsByRecordID.get(recordID);
        if (!vault) {
            vault = new PIIVault({ OwnerUserID: contextUser?.ID });
            this.vaultsByRecordID.set(recordID, vault);
        }
        return vault;
    }

    /**
     * Resolves `EnableStage2` without silently disabling profile-mandated Stage-2 detection (F-6).
     * - Omitted (`undefined`): returns `undefined` so L0 honors the profile's default mode and failure mode.
     * - Explicit `false`: honored ONLY for Stage-1-only profiles (`StructuredPII`, `CredentialsOnly`);
     *   throws for semantic/fail-closed profiles (`HIPAA_SafeHarbor`, `EnterpriseNER`, `PCIDSS`).
     * - Explicit `true`: preserves `'Always'` when the profile requires it, otherwise `'AmbiguousOnly'`.
     */
    private resolveStage2Mode(
        profile: PIIPolicyProfile,
        entityTypes?: readonly PIIEntityType[]
    ): PIIStage2Mode | undefined {
        const explicit = this.piiConfig?.EnableStage2;
        if (explicit === undefined) {
            return undefined;
        }
        const profileDef = GetProfileDefinition(profile);
        if (explicit === false) {
            const requiresStage2 =
                profileDef.DefaultStage2FailureMode === 'FailClosed' ||
                profileDef.EntityTypes.some((e) => IsSemanticEntityType(e)) ||
                (entityTypes?.some((e) => IsSemanticEntityType(e)) ?? false);
            if (requiresStage2) {
                throw new Error(
                    `PIIProtection.EnableStage2 cannot be false for profile '${profile}', which requires Stage-2 semantic/fail-closed detection.`
                );
            }
            return 'Off';
        }
        return profileDef.DefaultStage2Mode === 'Always' ? 'Always' : 'AmbiguousOnly';
    }

    /**
     * Fails closed whenever Stage-2 detection degraded while a semantic profile, `FailClosed` profile,
     * semantic entity type, or explicit `EnableStage2: true` is active (F-3, F-4). For Stage-1-only
     * profiles with `DefaultStage2FailureMode === 'FallbackToStage1'` (such as the default `StructuredPII`
     * profile), records `Stage2Degraded` and continues with deterministic Stage-1 results.
     */
    private assertNotDegradedWhenProtected(
        stage2Degraded: boolean,
        profile: PIIPolicyProfile,
        entityTypes?: readonly PIIEntityType[]
    ): void {
        this.lastStage2Degraded = stage2Degraded;
        if (!stage2Degraded) {
            return;
        }
        const profileDef = GetProfileDefinition(profile);
        const requiresStage2 =
            profileDef.DefaultStage2FailureMode === 'FailClosed' ||
            profileDef.EntityTypes.some((e) => IsSemanticEntityType(e)) ||
            (entityTypes?.some((e) => IsSemanticEntityType(e)) ?? false) ||
            this.piiConfig?.EnableStage2 === true;
        if (requiresStage2) {
            throw new PIIStage2FailedClosedError(
                `Feature Pipeline PII scrubbing degraded: Stage-2 decision model was unavailable while semantic/Stage-2 protection is active for profile '${profile}'; failing closed to prevent raw PII egress.`
            );
        }
        this.stage2DegradedCount++;
        if (!this.loggedDegradedWarning) {
            this.loggedDegradedWarning = true;
            LogWarning(
                `FeaturePipelinePIIScrubber: Stage-2 PII verification degraded under profile '${profile}' (FallbackToStage1); continuing with Stage-1 deterministic results.`,
                'PIIProtection'
            );
        }
    }

    private resolveValidatedEntityTypes(engine: PIIProtectionEngine): PIIEntityType[] | undefined {
        const raw = this.piiConfig?.EntityTypes;
        if (!raw || raw.length === 0) {
            return undefined;
        }
        const registered = new Set<string>(engine.GetRecognizers().map((r) => r.EntityType));
        const { Valid, Invalid } = NormalizeAndValidatePIIEntityTypes(raw, registered);
        if (Invalid.length > 0) {
            throw new Error(`FeaturePipelinePIIScrubber: ${FormatInvalidPIIEntityTypesMessage('PIIProtection.EntityTypes', Invalid)}`);
        }
        return Valid;
    }

    private buildScrubOptions(
        resolved: ResolvedPipelineRedaction,
        vault: PIIVault | undefined,
        allowPaths?: readonly string[]
    ): StructuredScrubOptions {
        const profile: PIIPolicyProfile = this.piiConfig?.Profile ?? 'StructuredPII';
        const entityTypes = this.resolveValidatedEntityTypes(resolved.Engine);
        return {
            Mode: resolved.Mode.OperatorName,
            Profile: profile,
            EntityTypes: entityTypes,
            ScoreThreshold: this.piiConfig?.ScoreThreshold,
            EnableStage2: this.resolveStage2Mode(profile, entityTypes),
            AllowList: this.piiConfig?.AllowList,
            SkipUUIDValues: true,
            AllowPaths: allowPaths,
            Vault: vault,
        };
    }

    private readFieldCaseInsensitive(data: Record<string, unknown>, field: string): unknown {
        if (field in data) {
            return data[field];
        }
        const wanted = field.toLowerCase();
        const actual = Object.keys(data).find((k) => k.toLowerCase() === wanted);
        return actual === undefined ? undefined : data[actual];
    }

    private normalizeKeyInput(value: unknown): unknown {
        return typeof value === 'string' ? FeatureValueKey.NormalizeValue(value) : value;
    }

    private hasUnresolvedRecursive(value: unknown, vault: PIIVault | undefined, seen: WeakSet<object>): boolean {
        if (typeof value === 'string') {
            if (!value.includes('[[PII:')) {
                return false;
            }
            if (!vault) {
                return true;
            }
            return vault.Rehydrate(value).UnresolvedTokens.length > 0;
        }
        if (value === null || value === undefined || typeof value !== 'object') {
            return false;
        }
        if (seen.has(value)) {
            return false;
        }
        seen.add(value);
        if (Array.isArray(value)) {
            return value.some((item) => this.hasUnresolvedRecursive(item, vault, seen));
        }
        for (const v of Object.values(value as Record<string, unknown>)) {
            if (this.hasUnresolvedRecursive(v, vault, seen)) {
                return true;
            }
        }
        return false;
    }

    private rehydrateRecursive(value: unknown, vault: PIIVault, seen: WeakSet<object>): unknown {
        if (typeof value === 'string') {
            return vault.Rehydrate(value).Text;
        }
        if (value === null || value === undefined || typeof value !== 'object') {
            return value;
        }
        if (seen.has(value)) {
            return value;
        }
        seen.add(value);
        if (Array.isArray(value)) {
            return value.map((item) => this.rehydrateRecursive(item, vault, seen));
        }
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            out[k] = this.rehydrateRecursive(v, vault, seen);
        }
        return out;
    }
}
