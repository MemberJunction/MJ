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

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { DataFeaturePIIProtection } from '@memberjunction/feature-pipelines';
import {
    GetProfileDefinition,
    IsSemanticEntityType,
    type PIIPolicyProfile,
    type PIIProtectionEngine,
    type PIIStage2Mode,
    PIIVault,
    type StructuredScrubOptions,
} from '@memberjunction/pii-protection';
import {
    MJPIIProtectionEngine,
    RedactionModeResolver,
    type ResolvedRedactionMode,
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

    /** Returns `true` when any string inside `payload` contains a `[[PII:...]]` placeholder not in `recordID`'s vault. */
    public HasUnresolvedPlaceholders(recordID: string, payload: unknown): boolean {
        const vault = this.vaultsByRecordID.get(recordID);
        return this.hasUnresolvedRecursive(payload, vault, new WeakSet<object>());
    }

    /**
     * Scrubs a plain record payload before `FeatureValueCacheService.ComputeCacheKey` so
     * `KeyJSON`, `KeyDisplay`, and `InputHash` never persist raw PII.
     */
    public async ScrubRecordForCacheKey(
        recordID: string,
        recordData: Record<string, unknown>,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<Record<string, unknown>> {
        const resolved = await this.Resolve(contextUser, provider);
        const vault = this.getOrCreateRecordVault(recordID, resolved.Mode, contextUser);
        const result = await resolved.Engine.ScrubStructured(
            recordData,
            this.buildScrubOptions(resolved.Mode, vault)
        );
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
        const result = await resolved.Engine.ScrubStructured(
            promptData,
            this.buildScrubOptions(resolved.Mode, vault, PROMPT_DATA_ALLOW_PATHS)
        );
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

        // User messages from BuildUserMessage are JSON objects; scrub structurally to preserve field-name context hints
        try {
            const parsed = JSON.parse(userMessage) as unknown;
            if (parsed && typeof parsed === 'object') {
                const scrubbed = await resolved.Engine.ScrubStructured(
                    parsed,
                    this.buildScrubOptions(resolved.Mode, vault)
                );
                if (scrubbed.Vault) {
                    this.vaultsByRecordID.set(recordID, scrubbed.Vault);
                }
                return JSON.stringify(scrubbed.ScrubbedData);
            }
        } catch {
            // Fall through to plain text redaction
        }

        const profile: PIIPolicyProfile = this.piiConfig?.Profile ?? 'StructuredPII';
        const redacted = await resolved.Engine.Redact(userMessage, {
            Mode: resolved.Mode.OperatorName,
            Profile: profile,
            EntityTypes: this.piiConfig?.EntityTypes,
            ScoreThreshold: this.piiConfig?.ScoreThreshold,
            EnableStage2: this.resolveStage2Mode(profile),
            AllowList: this.piiConfig?.AllowList,
            Vault: vault,
        });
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
    private resolveStage2Mode(profile: PIIPolicyProfile): PIIStage2Mode | undefined {
        const explicit = this.piiConfig?.EnableStage2;
        if (explicit === undefined) {
            return undefined;
        }
        const profileDef = GetProfileDefinition(profile);
        if (explicit === false) {
            const requiresStage2 =
                profileDef.DefaultStage2FailureMode === 'FailClosed' ||
                profileDef.EntityTypes.some((e) => IsSemanticEntityType(e)) ||
                (this.piiConfig?.EntityTypes?.some((e) => IsSemanticEntityType(e)) ?? false);
            if (requiresStage2) {
                throw new Error(
                    `PIIProtection.EnableStage2 cannot be false for profile '${profile}', which requires Stage-2 semantic/fail-closed detection.`
                );
            }
            return 'Off';
        }
        return profileDef.DefaultStage2Mode === 'Always' ? 'Always' : 'AmbiguousOnly';
    }

    private buildScrubOptions(
        mode: ResolvedRedactionMode,
        vault: PIIVault | undefined,
        allowPaths?: readonly string[]
    ): StructuredScrubOptions {
        const profile: PIIPolicyProfile = this.piiConfig?.Profile ?? 'StructuredPII';
        return {
            Mode: mode.OperatorName,
            Profile: profile,
            EntityTypes: this.piiConfig?.EntityTypes,
            ScoreThreshold: this.piiConfig?.ScoreThreshold,
            EnableStage2: this.resolveStage2Mode(profile),
            AllowList: this.piiConfig?.AllowList,
            SkipUUIDValues: true,
            AllowPaths: allowPaths,
            Vault: vault,
        };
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
