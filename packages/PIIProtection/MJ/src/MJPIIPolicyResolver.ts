/**
 * `MJPIIPolicyResolver` — Resolves org/configuration/agent/prompt/pipeline PII protection policies,
 * including `RedactionModeID` cascades and provider+user/org-scoped allow-list caching.
 *
 * Caching invariant: NEVER stores user-scoped state in an unkeyed global mutable cache.
 * Per-provider state is keyed via `WeakMap<IMetadataProvider, ...>` and per-user/org entries
 * are keyed via `UserScopedCacheKey` from `@memberjunction/global`.
 */

import { type IMetadataProvider, Metadata, type UserInfo } from '@memberjunction/core';
import { UserScopedCacheKey } from '@memberjunction/global';
import {
    GetProfileDefinition,
    type PIIEntityType,
    type PIIPolicyProfile,
    type PIIStage2FailureMode,
    type PIIStage2Mode,
    type PIIVendorTrustTier,
    ValidateStage2ModeForPolicy,
} from '@memberjunction/pii-protection';
import { RedactionModeResolver, type ResolvedRedactionMode } from './redaction-modes/RedactionModeResolver.js';

/** Source entities/overrides contributing to a cascaded PII protection policy. */
export interface MJPIIPolicyCascadeInput {
    /** Explicit per-call override (highest precedence). */
    ExplicitRedactionModeID?: string | null;
    /** Prompt-level `MJ: AI Prompts.RedactionModeID`. */
    PromptRedactionModeID?: string | null;
    /** Agent-level `MJ: AI Agents.RedactionModeID`. */
    AgentRedactionModeID?: string | null;
    /** Pipeline / RecordProcess-level `MJ: Record Processes.RedactionModeID`. */
    RecordProcessRedactionModeID?: string | null;
    /** ContentSource-level `MJ: Content Sources.RedactionModeID`. */
    ContentSourceRedactionModeID?: string | null;
    /** ContentType-level `MJ: Content Types.RedactionModeID`. */
    ContentTypeRedactionModeID?: string | null;
    /** Org/AI-Configuration-level `MJ: AI Configurations.DefaultRedactionModeID` (lowest precedence). */
    DefaultRedactionModeID?: string | null;
    /** Optional profile override. */
    Profile?: PIIPolicyProfile;
    /** Optional explicit entity types override. */
    EntityTypes?: readonly PIIEntityType[];
    /** Optional score threshold override. */
    ScoreThreshold?: number;
    /** Optional Stage-2 escalation mode override. */
    EnableStage2?: PIIStage2Mode;
    /** Optional Stage-2 failure behavior override. */
    Stage2FailureMode?: PIIStage2FailureMode;
    /** Optional allowed data-residency trust tiers for Stage-2 models. */
    AllowedTrustTiers?: readonly PIIVendorTrustTier[];
    /** Optional tenant/organization cache scope key (for org-level allow-lists). */
    TenantKey?: string;
    /** Additional call-specific allow-list entries merged on top of cached tenant/user allow-list. */
    AllowList?: readonly string[];
}

/** Fully resolved effective PII protection policy ready for execution. */
export interface ResolvedMJPIIPolicy {
    Enabled: boolean;
    EffectiveRedactionModeID: string | null;
    ResolvedMode: ResolvedRedactionMode | null;
    Profile: PIIPolicyProfile;
    EntityTypes?: readonly PIIEntityType[];
    ScoreThreshold?: number;
    EnableStage2: PIIStage2Mode;
    Stage2FailureMode: PIIStage2FailureMode;
    AllowedTrustTiers: readonly PIIVendorTrustTier[];
    AllowList: readonly string[];
}

/** Callback to fetch tenant/user allow-lists from an application store when not yet cached. */
export type AllowListLoader = (
    contextUser?: UserInfo,
    tenantKey?: string,
    provider?: IMetadataProvider
) => Promise<readonly string[]>;

interface AllowListCacheEntry {
    Terms: readonly string[];
    LoadedAtMs: number;
}

/** Default TTL for cached tenant/user allow-list entries (5 minutes). */
export const DEFAULT_ALLOW_LIST_CACHE_TTL_MS = 5 * 60 * 1000; // 5m TTL balances lookup overhead against prompt allow-list updates

/** Default allowed data-residency trust tiers for Stage-2 PII models (excludes untrusted public cloud by default). */
export const DEFAULT_ALLOWED_TRUST_TIERS: readonly PIIVendorTrustTier[] = [
    'Local',
    'VPC_Private',
    'BAA_Cloud',
];

/**
 * Resolves effective `RedactionModeID` cascades and caches tenant/user allow-lists strictly
 * scoped by `(IMetadataProvider, UserScopedCacheKey / TenantKey)`.
 */
export class MJPIIPolicyResolver {
    private readonly modeResolver: RedactionModeResolver;
    private readonly allowListLoader?: AllowListLoader;
    private readonly allowListCacheTtlMs: number;
    private readonly allowListByProvider = new WeakMap<IMetadataProvider, Map<string, AllowListCacheEntry>>();

    constructor(options?: {
        ModeResolver?: RedactionModeResolver;
        AllowListLoader?: AllowListLoader;
        AllowListCacheTTLMs?: number;
    }) {
        this.modeResolver = options?.ModeResolver ?? new RedactionModeResolver();
        this.allowListLoader = options?.AllowListLoader;
        this.allowListCacheTtlMs = options?.AllowListCacheTTLMs ?? DEFAULT_ALLOW_LIST_CACHE_TTL_MS;
    }

    /**
     * Resolves the first non-empty `RedactionModeID` in strict precedence order:
     * `Explicit > Prompt > Agent > RecordProcess > ContentSource > ContentType > Default (AIConfiguration)`.
     */
    public ResolveEffectiveRedactionModeID(input: MJPIIPolicyCascadeInput): string | null {
        const ordered: Array<string | null | undefined> = [
            input.ExplicitRedactionModeID,
            input.PromptRedactionModeID,
            input.AgentRedactionModeID,
            input.RecordProcessRedactionModeID,
            input.ContentSourceRedactionModeID,
            input.ContentTypeRedactionModeID,
            input.DefaultRedactionModeID,
        ];
        for (const candidate of ordered) {
            if (typeof candidate === 'string' && candidate.trim().length > 0) {
                return candidate.trim();
            }
        }
        return null;
    }

    /**
     * Resolves the full effective policy (cascaded `RedactionModeID`, instantiated plugin,
     * profile Stage-2 defaults, trust tiers, and merged allow-list).
     *
     * Fails closed by throwing when a non-null `EffectiveRedactionModeID` does not resolve
     * to an `Active` `MJ: Redaction Modes` row so a disabled or missing mode can never silently
     * turn PII protection off.
     */
    public async ResolvePolicy(
        input: MJPIIPolicyCascadeInput,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ResolvedMJPIIPolicy> {
        const effectiveModeID = this.ResolveEffectiveRedactionModeID(input);
        let resolvedMode: ResolvedRedactionMode | null = null;
        if (effectiveModeID) {
            resolvedMode = await this.modeResolver.ResolveByID(effectiveModeID, contextUser, provider);
            if (!resolvedMode) {
                throw new Error(
                    `Active MJ: Redaction Modes record '${effectiveModeID}' was not found.`
                );
            }
        }

        const profile: PIIPolicyProfile = input.Profile ?? 'StructuredPII';
        const profileDef = GetProfileDefinition(profile);
        const enableStage2: PIIStage2Mode = input.EnableStage2 ?? profileDef.DefaultStage2Mode;
        const stage2PolicyError = ValidateStage2ModeForPolicy(enableStage2, profile, input.EntityTypes);
        if (stage2PolicyError) {
            throw new Error(stage2PolicyError);
        }
        const stage2FailureMode: PIIStage2FailureMode =
            input.Stage2FailureMode ?? profileDef.DefaultStage2FailureMode;

        const scopedAllowList = await this.GetScopedAllowList(contextUser, input.TenantKey, provider);
        const mergedAllowList = this.deduplicateTerms([...scopedAllowList, ...(input.AllowList ?? [])]);

        return {
            Enabled: resolvedMode !== null,
            EffectiveRedactionModeID: effectiveModeID,
            ResolvedMode: resolvedMode,
            Profile: profile,
            EntityTypes: input.EntityTypes,
            ScoreThreshold: input.ScoreThreshold,
            EnableStage2: enableStage2,
            Stage2FailureMode: stage2FailureMode,
            AllowedTrustTiers: input.AllowedTrustTiers ?? DEFAULT_ALLOWED_TRUST_TIERS,
            AllowList: mergedAllowList,
        };
    }

    /**
     * Seeds or updates a scoped allow-list in the per-provider cache for `(provider, user/tenant)`.
     * Never writes to an unkeyed global cache: if neither `contextUser` nor `tenantKey` yields a
     * valid scope key, the write is ignored.
     */
    public SetScopedAllowList(
        terms: readonly string[],
        contextUser?: UserInfo,
        tenantKey?: string,
        provider?: IMetadataProvider
    ): void {
        const effectiveProvider = provider ?? Metadata.Provider;
        const scopeKey = this.buildScopeKey(contextUser, tenantKey);
        if (!effectiveProvider || !scopeKey) {
            return;
        }
        let providerMap = this.allowListByProvider.get(effectiveProvider);
        if (!providerMap) {
            providerMap = new Map<string, AllowListCacheEntry>();
            this.allowListByProvider.set(effectiveProvider, providerMap);
        }
        providerMap.set(scopeKey, {
            Terms: this.deduplicateTerms(terms),
            LoadedAtMs: Date.now(),
        });
    }

    /**
     * Returns the allow-list for `(provider, user/tenant)`, loading via `AllowListLoader` on cache miss.
     * Never caches when `buildScopeKey` returns `null` (fail-safe against cross-user cache leakage).
     */
    public async GetScopedAllowList(
        contextUser?: UserInfo,
        tenantKey?: string,
        provider?: IMetadataProvider
    ): Promise<readonly string[]> {
        const effectiveProvider = provider ?? Metadata.Provider;
        const scopeKey = this.buildScopeKey(contextUser, tenantKey);

        if (effectiveProvider && scopeKey) {
            const cached = this.allowListByProvider.get(effectiveProvider)?.get(scopeKey);
            if (cached && Date.now() - cached.LoadedAtMs < this.allowListCacheTtlMs) {
                return cached.Terms;
            }
        }

        if (!this.allowListLoader) {
            return [];
        }

        const loaded = this.deduplicateTerms(await this.allowListLoader(contextUser, tenantKey, effectiveProvider));
        if (effectiveProvider && scopeKey) {
            this.SetScopedAllowList(loaded, contextUser, tenantKey, effectiveProvider);
        }
        return loaded;
    }

    /** Clears all cached allow-lists for a specific provider. */
    public ClearProviderCache(provider: IMetadataProvider): void {
        this.allowListByProvider.delete(provider);
    }

    private buildScopeKey(contextUser?: UserInfo, tenantKey?: string): string | null {
        const normTenant = tenantKey?.trim().toLowerCase() || null;
        if (contextUser) {
            return normTenant
                ? UserScopedCacheKey(contextUser.ID, 'pii-allowlist', normTenant)
                : UserScopedCacheKey(contextUser.ID, 'pii-allowlist');
        }
        if (normTenant) {
            return `pii-allowlist:tenant:${normTenant}`;
        }
        return null;
    }

    private deduplicateTerms(terms: readonly string[]): string[] {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const term of terms) {
            const trimmed = term.trim();
            if (trimmed.length === 0) {
                continue;
            }
            const key = trimmed.toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                out.push(trimmed);
            }
        }
        return out;
    }
}
