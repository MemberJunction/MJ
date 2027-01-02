import type { AIErrorInfo } from '@memberjunction/ai';
import type {
    MJAIAgentEntity,
    MJAIConfigurationEntity,
    MJAIModelVendorEntity,
    MJAIPrivacyRequirementEntity,
    MJAIPrivacyRequirementEntity_AIPrivacyRequirementConfiguration,
    MJAIPromptEntity,
    MJAIVendorAgreementCredentialEntity,
    MJAIVendorAgreementCredentialEntity_AIVendorAgreementCredentialConfiguration,
    MJAIVendorAgreementEntity,
    MJAIVendorAgreementEntity_AIVendorAgreementConfiguration,
    MJAIVendorAgreementTermEntity,
    MJAIVendorAgreementTermEntity_AIVendorAgreementTermConfiguration,
    MJAIVendorEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

export type CacheStorageLevel = NonNullable<MJAIVendorAgreementTermEntity['CacheStorage']>;
export type HumanReviewLevel = NonNullable<MJAIVendorAgreementTermEntity['HumanReview']>;
export type HostingTypeValue = MJAIModelVendorEntity['HostingType'];

export type PrivacyRequirementTier =
    | 'Instance'
    | 'Configuration'
    | 'BaseAgent'
    | 'Agent'
    | 'ParentAgent'
    | 'ChildPrompt'
    | 'Prompt'
    | 'Run';

export type PrivacyCredentialSource =
    | 'PerRequest'
    | 'PromptModelBinding'
    | 'ModelVendorBinding'
    | 'VendorBinding'
    | 'VendorDefault'
    | 'AgentCredential'
    | 'RuntimeKey'
    | 'Environment'
    | 'Keyless';

/** Ordinal ranks (lower = stricter / more private for the customer). */
export const CACHE_STORAGE_RANK: Readonly<Record<CacheStorageLevel, number>> = {
    None: 0,
    'Memory Only': 1,
    Persisted: 2,
};

export const HUMAN_REVIEW_RANK: Readonly<Record<HumanReviewLevel, number>> = {
    Never: 0,
    'When Flagged': 1,
    Allowed: 2,
};

/**
 * Default warning threshold (90 days = one quarterly compliance review cycle) used when an active
 * privacy requirement leaves `MaxTermAgeDays` null and omits `ConfigurationObject.StaleTermWarningDays`.
 */
export const DEFAULT_STALE_TERM_WARNING_DAYS = 90;
const MS_PER_DAY = 86_400_000;

export interface PrivacyRequirementSourceRef {
    ID: string;
    Name: string;
    Tier: PrivacyRequirementTier;
}

/** Synthesized monotonic lattice join of all applicable AIPrivacyRequirement rows. */
export interface EffectivePrivacyRequirement {
    SourceRequirements: ReadonlyArray<PrivacyRequirementSourceRef>;
    PrimaryRequirementID: string;
    DisplayName: string;
    MaxRetentionDays: number | null;
    MaxCacheStorage: CacheStorageLevel | null;
    AllowTraining: boolean;
    MaxHumanReview: HumanReviewLevel | null;
    AllowContentRights: boolean;
    AllowPartnerHosted: boolean;
    AllowProxied: boolean;
    AllowVendorAddOnFeatures: boolean;
    RequireCredentialAgreement: boolean;
    MaxTermAgeDays: number | null;
    /** Minimum advisory stale-term warning threshold in days from `AIPrivacyRequirement.ConfigurationObject.StaleTermWarningDays`. */
    StaleTermWarningDays: number;
    /** Deduplicated audit tags from `AIPrivacyRequirement.ConfigurationObject.AuditTag`. */
    AuditTags: ReadonlyArray<string>;
}

export interface ResolvedEndpointTerms {
    ModelID: string;
    ModelName: string;
    VendorID: string;
    VendorName: string;
    ModelVendorID: string;
    HostingType: HostingTypeValue;
    CredentialID: string | null;
    CredentialSource: PrivacyCredentialSource;
    Agreement: MJAIVendorAgreementEntity | null;
    AgreementCredentialLink: MJAIVendorAgreementCredentialEntity | null;
    VendorTerm: MJAIVendorAgreementTermEntity | null;
    DeveloperTermsApplied: ReadonlyArray<MJAIVendorAgreementTermEntity>;
    CustomExemptionApplied: boolean;
    EffectiveFields: {
        MaxRetentionDays: number | null;
        CacheStorage: CacheStorageLevel | null;
        TrainsOnData: boolean | null;
        HumanReview: HumanReviewLevel | null;
        ClaimsContentRights: boolean | null;
    };
    FieldSources: {
        MaxRetentionDays: { Source: 'VendorTerm' | 'DeveloperTerm'; TermID?: string };
        CacheStorage: { Source: 'VendorTerm' | 'DeveloperTerm'; TermID?: string };
        TrainsOnData: { Source: 'VendorTerm' | 'DeveloperTerm'; TermID?: string };
        HumanReview: { Source: 'VendorTerm' | 'DeveloperTerm'; TermID?: string };
        ClaimsContentRights: { Source: 'VendorTerm' | 'DeveloperTerm'; TermID?: string };
    };
    StalenessWarnings: ReadonlyArray<string>;
    /** Typed configuration snapshots read from the 4 JSONType `Configuration` columns. */
    ConfigurationMetadata: {
        AgreementAccountIdentifier?: string;
        AgreementContractReference?: string;
        TermExemptionApprovalReference?: string;
        TermVerificationNotes?: string;
        CredentialProviderOrganizationId?: string;
        CredentialBillingProjectId?: string;
        CredentialRegionBinding?: string;
    };
}

export type PrivacyFailureField =
    | 'Requirement'
    | 'Configuration'
    | 'Endpoint'
    | 'Agreement'
    | 'Terms'
    | 'MaxRetentionDays'
    | 'CacheStorage'
    | 'TrainsOnData'
    | 'HumanReview'
    | 'ClaimsContentRights'
    | 'HostingType'
    | 'VendorAddOnFeatures'
    | 'TermStaleness'
    | 'CredentialAgreement';

export interface PrivacyFieldFailure {
    Field: PrivacyFailureField;
    Required: string;
    Actual: string;
    Source: 'Endpoint' | 'VendorTerm' | 'DeveloperTerm' | 'Credential' | 'Request' | 'Policy';
    TermID?: string;
}

export interface CandidatePrivacyEvaluation {
    Allowed: boolean;
    CandidateLabel: string;
    ModelID: string;
    VendorID: string;
    ModelVendorID: string;
    ResolvedTerms: ResolvedEndpointTerms;
    Failures: ReadonlyArray<PrivacyFieldFailure>;
}

/** Structured JSON snapshot stored in `AIPromptRun.PrivacyEvaluationJSON` and `MJ: Audit Logs`. */
export interface PrivacyEvaluationAuditSnapshot {
    Version: 1;
    EvaluatedAtUtc: string;
    Allowed: boolean;
    PrimaryRequirementID: string;
    RequirementDisplayName: string;
    SourceRequirements: ReadonlyArray<PrivacyRequirementSourceRef>;
    AuditTags: ReadonlyArray<string>;
    StaleTermWarningDays: number;
    EffectiveLimits: {
        MaxRetentionDays: number | null;
        MaxCacheStorage: CacheStorageLevel | null;
        AllowTraining: boolean;
        MaxHumanReview: HumanReviewLevel | null;
        AllowContentRights: boolean;
        AllowPartnerHosted: boolean;
        AllowProxied: boolean;
        AllowVendorAddOnFeatures: boolean;
        RequireCredentialAgreement: boolean;
        MaxTermAgeDays: number | null;
    };
    Endpoint: {
        ModelID: string;
        ModelName: string;
        VendorID: string;
        VendorName: string;
        ModelVendorID: string;
        HostingType: HostingTypeValue;
    };
    Credential: {
        CredentialID: string | null;
        Source: PrivacyCredentialSource;
        ProviderOrganizationId?: string;
        BillingProjectId?: string;
        RegionBinding?: string;
    };
    Agreement: {
        AgreementID: string | null;
        AgreementName: string | null;
        AgreementType: MJAIVendorAgreementEntity['AgreementType'] | null;
        AccountIdentifier?: string;
        ContractReference?: string;
    };
    Terms: {
        VendorAgreementTermID: string | null;
        DeveloperAgreementTermIDs: ReadonlyArray<string>;
        CustomExemptionApplied: boolean;
        ExemptionApprovalReference?: string;
        VerificationNotes?: string;
        VendorTermLastVerifiedAt: string | null;
        EffectiveFields: ResolvedEndpointTerms['EffectiveFields'];
    };
    StalenessWarnings: ReadonlyArray<string>;
    Failures: ReadonlyArray<PrivacyFieldFailure>;
}

/**
 * Thrown whenever no candidate satisfies the effective privacy requirement, a pre-call guard
 * fails, or a referenced privacy requirement / configuration hierarchy is broken or disabled.
 */
export class AIPrivacyViolationError extends Error {
    public readonly Requirement: EffectivePrivacyRequirement | null;
    public readonly RejectedCandidates: ReadonlyArray<CandidatePrivacyEvaluation>;
    public readonly errorInfo: AIErrorInfo;

    public constructor(
        requirement: EffectivePrivacyRequirement | null,
        rejectedCandidates: ReadonlyArray<CandidatePrivacyEvaluation>,
        contextMessage?: string
    ) {
        const reqName = requirement ? `"${requirement.DisplayName}"` : '(policy configuration)';
        const summary = rejectedCandidates
            .map(
                (c) =>
                    `${c.CandidateLabel}: ${c.Failures.map(
                        (f) => `${f.Field} (required ${f.Required}, actual ${f.Actual}${f.TermID ? `, term ${f.TermID}` : ''})`
                    ).join('; ')}`
            )
            .join(' | ');
        const msg =
            `AI privacy requirement ${reqName} refused execution` +
            (contextMessage ? ` (${contextMessage})` : '') +
            (summary ? `: ${summary}.` : ': no eligible model-vendor candidates.');
        super(msg);
        this.name = 'AIPrivacyViolationError';
        this.Requirement = requirement;
        this.RejectedCandidates = rejectedCandidates;
        this.errorInfo = {
            errorType: 'Authentication',
            severity: 'Fatal',
            canFailover: false,
            error: this,
        };
    }
}

type FieldReadableEntity = {
    IsFieldReadableByActiveUser?: (fieldName: string) => boolean;
};

type PrivacyRequirementHolder = FieldReadableEntity & {
    PrivacyRequirementID?: string | null;
};

type DefaultPrivacyRequirementHolder = FieldReadableEntity & {
    DefaultPrivacyRequirementID?: string | null;
};

function canReadField(entity: FieldReadableEntity | null | undefined, fieldName: string): boolean {
    if (!entity) return false;
    return typeof entity.IsFieldReadableByActiveUser === 'function' ? entity.IsFieldReadableByActiveUser(fieldName) : true;
}

/**
 * FLS-safe reader for `PrivacyRequirementID` on `AIAgent` and `AIPrompt`.
 * Mirrors `ReadRedactionModeID` in `PIIEgressInterceptor.ts`: if Field-Level Security denies the
 * active user read access to `PrivacyRequirementID`, falls back to the server-readable `AIEngine`
 * entity so privacy governance still enforces internally without leaking the column value.
 */
export function ReadPrivacyRequirementID<T extends PrivacyRequirementHolder>(
    entity: T | null | undefined,
    fallback?: () => PrivacyRequirementHolder | null | undefined
): string | null | undefined {
    if (!entity) return undefined;
    if (canReadField(entity, 'PrivacyRequirementID')) {
        return entity.PrivacyRequirementID;
    }
    const cached = fallback?.();
    if (cached && cached !== entity && canReadField(cached, 'PrivacyRequirementID')) {
        return cached.PrivacyRequirementID;
    }
    return undefined;
}

/**
 * FLS-safe reader for `DefaultPrivacyRequirementID` on `AIConfiguration`.
 */
export function ReadDefaultPrivacyRequirementID<T extends DefaultPrivacyRequirementHolder>(
    entity: T | null | undefined,
    fallback?: () => DefaultPrivacyRequirementHolder | null | undefined
): string | null | undefined {
    if (!entity) return undefined;
    if (canReadField(entity, 'DefaultPrivacyRequirementID')) {
        return entity.DefaultPrivacyRequirementID;
    }
    const cached = fallback?.();
    if (cached && cached !== entity && canReadField(cached, 'DefaultPrivacyRequirementID')) {
        return cached.DefaultPrivacyRequirementID;
    }
    return undefined;
}

/**
 * Read-only catalog interface satisfied by `AIEngineBase` (and lightweight mocks in unit tests).
 */
export interface PrivacyCatalogView {
    readonly PrivacyRequirementsByID: ReadonlyMap<string, MJAIPrivacyRequirementEntity>;
    readonly VendorAgreementsByID: ReadonlyMap<string, MJAIVendorAgreementEntity>;
    readonly ActiveStandardAgreementByVendorID: ReadonlyMap<string, MJAIVendorAgreementEntity>;
    readonly ActiveAgreementCredentialByCredentialID: ReadonlyMap<string, MJAIVendorAgreementCredentialEntity>;
    readonly TermsByAgreementID: ReadonlyMap<string, ReadonlyArray<MJAIVendorAgreementTermEntity>>;
    readonly ModelDevelopersByModelID: ReadonlyMap<string, ReadonlyArray<MJAIModelVendorEntity>>;
    readonly VendorsByID: ReadonlyMap<string, MJAIVendorEntity>;
    readonly ModelsByID: ReadonlyMap<string, { ID: string; Name: string }>;
    readonly ModelVendors: ReadonlyArray<MJAIModelVendorEntity>;
    readonly Configurations: ReadonlyArray<MJAIConfigurationEntity>;
    readonly InstanceDefaultPrivacyRequirementID: string | null;
    GetConfigurationChain(configurationId: string): MJAIConfigurationEntity[];
    GetAgentByID?(agentId: string): MJAIAgentEntity | undefined;
    GetAgentPrivacyRequirementChain?(agentId: string): ReadonlyArray<{ ID: string; Tier: 'BaseAgent' | 'Agent' }>;
    GetPromptByID?(promptId: string): MJAIPromptEntity | undefined;
    IsInferenceProvider(modelVendor: MJAIModelVendorEntity): boolean;
    IsModelDeveloper(modelVendor: MJAIModelVendorEntity): boolean;
}

export interface PrivacyRequirementResolutionInput {
    /** Optional `AIConfiguration.ID` for this run. */
    ConfigurationId?: string | null;
    /** Optional pre-loaded `AIConfiguration` row. */
    Configuration?: DefaultPrivacyRequirementHolder | null;
    /** Optional `AIAgent.ID` for this run. */
    AgentId?: string | null;
    /** Optional pre-loaded `AIAgent` row (may have FLS restrictions). */
    Agent?: PrivacyRequirementHolder | null;
    /** Inherited requirement IDs delegated from parent agent / async privacy scope. */
    InheritedRequirementIds?: ReadonlyArray<string | null | undefined>;
    /** Child prompts rendered as part of this prompt execution. */
    ChildPrompts?: ReadonlyArray<PrivacyRequirementHolder & { ID?: string }>;
    /** Primary prompt for this execution (may have FLS restrictions). */
    Prompt?: (PrivacyRequirementHolder & { ID?: string }) | null;
    /** Runtime per-run requirement ID (tighten-only; never loosens earlier tiers). */
    RunPrivacyRequirementId?: string | null;
}

export interface PrivacyCandidateTarget {
    ModelID: string;
    ModelName?: string;
    VendorID?: string | null;
    VendorName?: string;
    ModelVendorID?: string | null;
    ModelVendor?: MJAIModelVendorEntity | null;
    DriverClass?: string;
    CredentialID?: string | null;
    CredentialSource: PrivacyCredentialSource;
    HasVendorAddOnFeatures?: boolean;
}

function toUtcMs(value: Date | string | null | undefined): number | null {
    if (value == null) return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isNaN(ms) ? null : ms;
}

function isEffectiveAt(
    effectiveFrom: Date | string | null | undefined,
    effectiveTo: Date | string | null | undefined,
    asOfMs: number
): boolean {
    const fromMs = toUtcMs(effectiveFrom);
    if (fromMs !== null && fromMs > asOfMs) {
        return false;
    }
    const toMs = toUtcMs(effectiveTo);
    if (toMs !== null && toMs <= asOfMs) {
        return false;
    }
    return true;
}

function parseJsonConfig<T>(
    entity: { Configuration?: string | null; ConfigurationObject?: T | null } | null | undefined
): T | null {
    if (!entity) return null;
    if (typeof entity.ConfigurationObject !== 'undefined') {
        try {
            const obj = entity.ConfigurationObject;
            if (obj && typeof obj === 'object') {
                return obj;
            }
        } catch {
            // Fall through to tolerant raw parse
        }
    }
    if (typeof entity.Configuration === 'string' && entity.Configuration.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(entity.Configuration);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as T;
            }
        } catch {
            return null;
        }
    }
    return null;
}

function isStrictlyDominant(
    candidate: MJAIPrivacyRequirementEntity,
    effective: EffectivePrivacyRequirement
): boolean {
    const retentionOk =
        effective.MaxRetentionDays === null ||
        (candidate.MaxRetentionDays != null && candidate.MaxRetentionDays <= effective.MaxRetentionDays);
    const cacheOk =
        effective.MaxCacheStorage === null ||
        (candidate.MaxCacheStorage != null && CACHE_STORAGE_RANK[candidate.MaxCacheStorage] <= CACHE_STORAGE_RANK[effective.MaxCacheStorage]);
    const trainingOk = effective.AllowTraining || candidate.AllowTraining === false;
    const reviewOk =
        effective.MaxHumanReview === null ||
        (candidate.MaxHumanReview != null && HUMAN_REVIEW_RANK[candidate.MaxHumanReview] <= HUMAN_REVIEW_RANK[effective.MaxHumanReview]);
    const contentOk = effective.AllowContentRights || candidate.AllowContentRights === false;
    const partnerOk = effective.AllowPartnerHosted || candidate.AllowPartnerHosted === false;
    const proxyOk = effective.AllowProxied || candidate.AllowProxied === false;
    const addonOk = effective.AllowVendorAddOnFeatures || candidate.AllowVendorAddOnFeatures === false;
    const credOk = !effective.RequireCredentialAgreement || candidate.RequireCredentialAgreement === true;
    const ageOk =
        effective.MaxTermAgeDays === null ||
        (candidate.MaxTermAgeDays != null && candidate.MaxTermAgeDays <= effective.MaxTermAgeDays);
    return retentionOk && cacheOk && trainingOk && reviewOk && contentOk && partnerOk && proxyOk && addonOk && credOk && ageOk;
}

/**
 * Core deterministic evaluator for MemberJunction AI Vendor Agreements & Privacy Metadata.
 * Implements monotonic field-wise requirement composition and the 6-step fail-closed runtime
 * resolution algorithm.
 */
export class AIPrivacyPolicyEvaluator {
    private readonly _catalog: PrivacyCatalogView;

    public constructor(catalog: PrivacyCatalogView) {
        this._catalog = catalog;
    }

    /**
     * Collects all applicable `AIPrivacyRequirement` references across every tier and folds them
     * monotonically via field-wise lattice join `⊔`.
     *
     * Returns `null` when NO privacy requirement is configured anywhere (zero-overhead fast path).
     * Throws {@link AIPrivacyViolationError} (fail-closed) when:
     * - A provided `ConfigurationId` has a broken or cyclic `ParentID` chain
     * - Any referenced `AIPrivacyRequirementID` does not exist or has `Status !== 'Active'`
     */
    public ResolveEffectiveRequirement(input: PrivacyRequirementResolutionInput): EffectivePrivacyRequirement | null {
        const collected: Array<{ id: string; tier: PrivacyRequirementTier }> = [];

        // 1. Instance-wide default (`AI.DefaultPrivacyRequirementID` setting, or default AIConfiguration when no ConfigurationId)
        const instanceDefaultId = this._catalog.InstanceDefaultPrivacyRequirementID;
        if (instanceDefaultId) {
            collected.push({ id: instanceDefaultId, tier: 'Instance' });
        }

        // 2. AIConfiguration chain (root -> leaf; fail closed on missing/broken/cyclic chain!)
        const trimmedConfigId = input.ConfigurationId?.trim() || '';
        if (trimmedConfigId) {
            let chain: MJAIConfigurationEntity[];
            try {
                chain = this._catalog.GetConfigurationChain(trimmedConfigId);
            } catch (err) {
                throw new AIPrivacyViolationError(
                    null,
                    [],
                    `invalid or cyclic AIConfiguration chain for '${trimmedConfigId}': ${err instanceof Error ? err.message : String(err)}`
                );
            }
            if (chain.length === 0) {
                throw new AIPrivacyViolationError(null, [], `AIConfiguration '${trimmedConfigId}' could not be resolved`);
            }
            const rootConfig = chain[chain.length - 1];
            if (rootConfig?.ParentID) {
                throw new AIPrivacyViolationError(
                    null,
                    [],
                    `AIConfiguration '${trimmedConfigId}' has an unresolved ParentID '${rootConfig.ParentID}'`
                );
            }
            // Walk root -> leaf
            for (let i = chain.length - 1; i >= 0; i--) {
                const cfg = chain[i];
                const reqId = ReadDefaultPrivacyRequirementID(cfg);
                if (reqId) {
                    collected.push({ id: reqId, tier: 'Configuration' });
                }
            }
            if (input.Configuration) {
                const directCfgReq = ReadDefaultPrivacyRequirementID(input.Configuration, () => chain[0]);
                if (directCfgReq) {
                    collected.push({ id: directCfgReq, tier: 'Configuration' });
                }
            }
        } else {
            // No explicit ConfigurationId: consult explicit Configuration object OR the IsDefault=1 AIConfiguration
            const defaultCfg = this._catalog.Configurations.find((c) => c.IsDefault === true && c.Status === 'Active');
            const defaultCfgReq = ReadDefaultPrivacyRequirementID(input.Configuration, () => defaultCfg) ??
                ReadDefaultPrivacyRequirementID(defaultCfg);
            if (defaultCfgReq) {
                collected.push({ id: defaultCfgReq, tier: 'Instance' });
            }
        }

        // 3. BaseAgent chain + direct Agent (FLS-safe)
        const resolvedAgentId = input.AgentId?.trim() || (input.Agent as { ID?: string } | null | undefined)?.ID || '';
        if (resolvedAgentId && this._catalog.GetAgentPrivacyRequirementChain) {
            for (const entry of this._catalog.GetAgentPrivacyRequirementChain(resolvedAgentId)) {
                collected.push({ id: entry.ID, tier: entry.Tier });
            }
        }
        const agentFallback = () => (resolvedAgentId ? this._catalog.GetAgentByID?.(resolvedAgentId) : undefined);
        const directAgentReq = ReadPrivacyRequirementID(input.Agent, agentFallback) ?? ReadPrivacyRequirementID(agentFallback());
        if (directAgentReq) {
            collected.push({ id: directAgentReq, tier: 'Agent' });
        }

        // 4. Inherited parent-agent / async scope requirements
        for (const inheritedId of input.InheritedRequirementIds ?? []) {
            if (inheritedId && inheritedId.trim().length > 0) {
                collected.push({ id: inheritedId.trim(), tier: 'ParentAgent' });
            }
        }

        // 5. Child prompts & main prompt (FLS-safe)
        for (const child of input.ChildPrompts ?? []) {
            const childFallback = () => (child.ID ? this._catalog.GetPromptByID?.(child.ID) : undefined);
            const childReq = ReadPrivacyRequirementID(child, childFallback);
            if (childReq) {
                collected.push({ id: childReq, tier: 'ChildPrompt' });
            }
        }
        if (input.Prompt) {
            const promptFallback = () => (input.Prompt?.ID ? this._catalog.GetPromptByID?.(input.Prompt.ID) : undefined);
            const promptReq = ReadPrivacyRequirementID(input.Prompt, promptFallback);
            if (promptReq) {
                collected.push({ id: promptReq, tier: 'Prompt' });
            }
        }

        // 6. Per-run override (tighten-only!)
        if (input.RunPrivacyRequirementId && input.RunPrivacyRequirementId.trim().length > 0) {
            collected.push({ id: input.RunPrivacyRequirementId.trim(), tier: 'Run' });
        }

        if (collected.length === 0) {
            return null;
        }

        // Resolve and validate every referenced requirement (fail closed on missing or Disabled!)
        const resolvedRows: Array<{ row: MJAIPrivacyRequirementEntity; tier: PrivacyRequirementTier }> = [];
        const seenTierKey = new Set<string>();
        for (const item of collected) {
            const normId = NormalizeUUID(item.id);
            const dedupeKey = `${item.tier}:${normId}`;
            if (seenTierKey.has(dedupeKey)) continue;
            seenTierKey.add(dedupeKey);

            const row = this._catalog.PrivacyRequirementsByID.get(normId);
            if (!row) {
                throw new AIPrivacyViolationError(
                    null,
                    [],
                    `referenced AIPrivacyRequirement '${item.id}' (tier: ${item.tier}) was not found`
                );
            }
            if (row.Status !== 'Active') {
                throw new AIPrivacyViolationError(
                    null,
                    [],
                    `referenced AIPrivacyRequirement '${row.Name}' (${row.ID}, tier: ${item.tier}) has status '${row.Status}' (must be 'Active')`
                );
            }
            resolvedRows.push({ row, tier: item.tier });
        }

        return this.joinRequirements(resolvedRows);
    }

    /**
     * Composes one or more active `MJAIPrivacyRequirementEntity` rows via field-wise lattice join `⊔`.
     */
    private joinRequirements(
        entries: ReadonlyArray<{ row: MJAIPrivacyRequirementEntity; tier: PrivacyRequirementTier }>
    ): EffectivePrivacyRequirement {
        let maxRetentionDays: number | null = null;
        let maxCacheStorage: CacheStorageLevel | null = null;
        let allowTraining = true;
        let maxHumanReview: HumanReviewLevel | null = null;
        let allowContentRights = true;
        let allowPartnerHosted = true;
        let allowProxied = true;
        let allowVendorAddOnFeatures = true;
        let requireCredentialAgreement = false;
        let maxTermAgeDays: number | null = null;
        let minWarningDays: number | null = null;
        const auditTagSet = new Set<string>();
        const uniqueNames: string[] = [];
        const seenNames = new Set<string>();

        const sourceRequirements: PrivacyRequirementSourceRef[] = [];

        for (const { row, tier } of entries) {
            sourceRequirements.push({ ID: row.ID, Name: row.Name, Tier: tier });
            if (!seenNames.has(row.Name)) {
                seenNames.add(row.Name);
                uniqueNames.push(row.Name);
            }

            if (row.MaxRetentionDays != null) {
                maxRetentionDays =
                    maxRetentionDays === null ? row.MaxRetentionDays : Math.min(maxRetentionDays, row.MaxRetentionDays);
            }
            if (row.MaxCacheStorage != null) {
                maxCacheStorage =
                    maxCacheStorage === null || CACHE_STORAGE_RANK[row.MaxCacheStorage] < CACHE_STORAGE_RANK[maxCacheStorage]
                        ? row.MaxCacheStorage
                        : maxCacheStorage;
            }
            if (!row.AllowTraining) {
                allowTraining = false;
            }
            if (row.MaxHumanReview != null) {
                maxHumanReview =
                    maxHumanReview === null || HUMAN_REVIEW_RANK[row.MaxHumanReview] < HUMAN_REVIEW_RANK[maxHumanReview]
                        ? row.MaxHumanReview
                        : maxHumanReview;
            }
            if (!row.AllowContentRights) {
                allowContentRights = false;
            }
            if (!row.AllowPartnerHosted) {
                allowPartnerHosted = false;
            }
            if (!row.AllowProxied) {
                allowProxied = false;
            }
            if (!row.AllowVendorAddOnFeatures) {
                allowVendorAddOnFeatures = false;
            }
            if (row.RequireCredentialAgreement) {
                requireCredentialAgreement = true;
            }
            if (row.MaxTermAgeDays != null) {
                maxTermAgeDays = maxTermAgeDays === null ? row.MaxTermAgeDays : Math.min(maxTermAgeDays, row.MaxTermAgeDays);
            }

            // Read typed JSONType Configuration on AIPrivacyRequirement
            const cfg = parseJsonConfig<MJAIPrivacyRequirementEntity_AIPrivacyRequirementConfiguration>(row);
            if (cfg) {
                if (typeof cfg.StaleTermWarningDays === 'number' && Number.isFinite(cfg.StaleTermWarningDays) && cfg.StaleTermWarningDays > 0) {
                    minWarningDays =
                        minWarningDays === null
                            ? cfg.StaleTermWarningDays
                            : Math.min(minWarningDays, cfg.StaleTermWarningDays);
                }
                if (typeof cfg.AuditTag === 'string' && cfg.AuditTag.trim().length > 0) {
                    auditTagSet.add(cfg.AuditTag.trim());
                }
            }
        }

        const draft: EffectivePrivacyRequirement = {
            SourceRequirements: sourceRequirements,
            PrimaryRequirementID: entries[0].row.ID,
            DisplayName: uniqueNames.join(' + '),
            MaxRetentionDays: maxRetentionDays,
            MaxCacheStorage: maxCacheStorage,
            AllowTraining: allowTraining,
            MaxHumanReview: maxHumanReview,
            AllowContentRights: allowContentRights,
            AllowPartnerHosted: allowPartnerHosted,
            AllowProxied: allowProxied,
            AllowVendorAddOnFeatures: allowVendorAddOnFeatures,
            RequireCredentialAgreement: requireCredentialAgreement,
            MaxTermAgeDays: maxTermAgeDays,
            StaleTermWarningDays: minWarningDays ?? DEFAULT_STALE_TERM_WARNING_DAYS,
            AuditTags: [...auditTagSet],
        };

        // Pick a dominating single requirement as PrimaryRequirementID when one exists (e.g., True ZDR dominates No Training)
        const dominant = entries.find((e) => isStrictlyDominant(e.row, draft));
        if (dominant) {
            return {
                ...draft,
                PrimaryRequirementID: dominant.row.ID,
                DisplayName: uniqueNames.length === 1 ? dominant.row.Name : `${dominant.row.Name} (joined: ${uniqueNames.join(' + ')})`,
            };
        }

        return draft;
    }

    /**
     * Executes the full 6-step resolution and comparison algorithm for one candidate `(Model, InferenceModelVendor, Credential)`.
     */
    public EvaluateCandidate(
        target: PrivacyCandidateTarget,
        requirement: EffectivePrivacyRequirement,
        asOfUtc: Date = new Date()
    ): CandidatePrivacyEvaluation {
        const asOfMs = asOfUtc.getTime();
        const failures: PrivacyFieldFailure[] = [];
        const stalenessWarnings: string[] = [];

        // Step 1: Resolve Inference Provider endpoint & names
        const modelVendor = this.resolveInferenceModelVendor(target);
        const modelName =
            target.ModelName ||
            this._catalog.ModelsByID.get(NormalizeUUID(target.ModelID))?.Name ||
            target.ModelID;
        const resolvedVendorId = target.VendorID || modelVendor?.VendorID || '';
        const vendorName =
            target.VendorName ||
            (resolvedVendorId ? this._catalog.VendorsByID.get(NormalizeUUID(resolvedVendorId))?.Name : undefined) ||
            resolvedVendorId ||
            'Unknown Vendor';
        const hostingType: HostingTypeValue = modelVendor?.HostingType ?? 'Unknown';
        const driverSuffix = target.DriverClass || modelVendor?.DriverClass ? ` (${target.DriverClass || modelVendor?.DriverClass})` : '';
        const candidateLabel = `${modelName} via ${vendorName}${driverSuffix}`;

        if (!modelVendor) {
            failures.push({
                Field: 'Endpoint',
                Required: 'Active Inference Provider AIModelVendor row',
                Actual: 'Not found',
                Source: 'Endpoint',
            });
        }

        // Step 2: Resolve Active Agreement (Credential-linked -> else Vendor Standard)
        let agreement: MJAIVendorAgreementEntity | null = null;
        let credLink: MJAIVendorAgreementCredentialEntity | null = null;
        let agreementBlockedByCredentialRule = false;

        if (target.CredentialID) {
            const activeLink = this._catalog.ActiveAgreementCredentialByCredentialID.get(NormalizeUUID(target.CredentialID));
            if (activeLink && activeLink.Status === 'Active' && isEffectiveAt(activeLink.EffectiveFrom, activeLink.EffectiveTo, asOfMs)) {
                credLink = activeLink;
                const linkedAgreement = this._catalog.VendorAgreementsByID.get(NormalizeUUID(activeLink.AgreementID)) ?? null;
                if (!linkedAgreement) {
                    agreementBlockedByCredentialRule = true;
                    failures.push({
                        Field: 'Agreement',
                        Required: 'Active vendor agreement linked to credential',
                        Actual: `Linked agreement '${activeLink.AgreementID}' not found`,
                        Source: 'Credential',
                    });
                } else if (resolvedVendorId && !UUIDsEqual(linkedAgreement.VendorID, resolvedVendorId)) {
                    agreementBlockedByCredentialRule = true;
                    failures.push({
                        Field: 'Agreement',
                        Required: `Agreement for vendor '${vendorName}'`,
                        Actual: `Credential is linked to agreement '${linkedAgreement.Name}' belonging to a different vendor`,
                        Source: 'Credential',
                    });
                } else if (linkedAgreement.Status !== 'Active' || !isEffectiveAt(linkedAgreement.EffectiveFrom, linkedAgreement.EffectiveTo, asOfMs)) {
                    agreementBlockedByCredentialRule = true;
                    failures.push({
                        Field: 'Agreement',
                        Required: 'Active in-effect vendor agreement',
                        Actual: `Linked agreement '${linkedAgreement.Name}' is '${linkedAgreement.Status}' or outside effective dates`,
                        Source: 'Credential',
                    });
                } else {
                    agreement = linkedAgreement;
                }
            }
        }

        if (!agreement && !agreementBlockedByCredentialRule) {
            if (requirement.RequireCredentialAgreement) {
                failures.push({
                    Field: 'CredentialAgreement',
                    Required: 'Credential with an active linked AI Vendor Agreement',
                    Actual: target.CredentialID
                        ? `Credential '${target.CredentialID}' (${target.CredentialSource}) has no active agreement link`
                        : `Unbound ${target.CredentialSource} key has no CredentialID`,
                    Source: 'Credential',
                });
            } else if (resolvedVendorId) {
                const standardAgreement = this._catalog.ActiveStandardAgreementByVendorID.get(NormalizeUUID(resolvedVendorId)) ?? null;
                if (
                    standardAgreement &&
                    standardAgreement.Status === 'Active' &&
                    isEffectiveAt(standardAgreement.EffectiveFrom, standardAgreement.EffectiveTo, asOfMs)
                ) {
                    agreement = standardAgreement;
                } else {
                    failures.push({
                        Field: 'Agreement',
                        Required: 'Active vendor agreement (credential-linked or Standard)',
                        Actual: `No active Standard agreement found for vendor '${vendorName}'`,
                        Source: 'VendorTerm',
                    });
                }
            } else {
                failures.push({
                    Field: 'Agreement',
                    Required: 'Active vendor agreement',
                    Actual: 'VendorID is unknown',
                    Source: 'Endpoint',
                });
            }
        }

        // Step 3: Pick in-effect terms row at asOfUtc (Model-specific beats General)
        let vendorTerm: MJAIVendorAgreementTermEntity | null = null;
        if (agreement) {
            const agreementTerms = this._catalog.TermsByAgreementID.get(NormalizeUUID(agreement.ID)) ?? [];
            const inEffect = agreementTerms.filter((t) => isEffectiveAt(t.EffectiveFrom, t.EffectiveTo, asOfMs));
            const modelSpecific = inEffect.filter((t) => t.ModelID != null && UUIDsEqual(t.ModelID, target.ModelID));
            const general = inEffect.filter((t) => t.ModelID == null);

            vendorTerm = this.pickMostRecentTerm(modelSpecific) ?? this.pickMostRecentTerm(general);
            if (!vendorTerm) {
                failures.push({
                    Field: 'Terms',
                    Required: `In-effect terms row on agreement '${agreement.Name}' at ${asOfUtc.toISOString()}`,
                    Actual: 'No in-effect terms row found (Unknown)',
                    Source: 'VendorTerm',
                });
            }
        }

        // Step 4 & Step 5: Check ALL Model Developer rows unless Step 3 found a Custom model-specific exemption
        const customExemptionApplied = Boolean(
            agreement && agreement.AgreementType === 'Custom' && vendorTerm && vendorTerm.ModelID != null
        );
        const developerTermsApplied: MJAIVendorAgreementTermEntity[] = [];

        const effectiveFields: ResolvedEndpointTerms['EffectiveFields'] = {
            MaxRetentionDays: vendorTerm?.MaxRetentionDays ?? null,
            CacheStorage: vendorTerm?.CacheStorage ?? null,
            TrainsOnData: vendorTerm?.TrainsOnData ?? null,
            HumanReview: vendorTerm?.HumanReview ?? null,
            ClaimsContentRights: vendorTerm?.ClaimsContentRights ?? null,
        };
        const fieldSources: ResolvedEndpointTerms['FieldSources'] = {
            MaxRetentionDays: { Source: 'VendorTerm', TermID: vendorTerm?.ID },
            CacheStorage: { Source: 'VendorTerm', TermID: vendorTerm?.ID },
            TrainsOnData: { Source: 'VendorTerm', TermID: vendorTerm?.ID },
            HumanReview: { Source: 'VendorTerm', TermID: vendorTerm?.ID },
            ClaimsContentRights: { Source: 'VendorTerm', TermID: vendorTerm?.ID },
        };

        if (!customExemptionApplied && target.ModelID) {
            const targetModelNorm = NormalizeUUID(target.ModelID);
            const devModelVendors = this._catalog.ModelDevelopersByModelID.get(targetModelNorm) ?? [];
            const visitedDevVendors = new Set<string>();

            for (const devMv of devModelVendors) {
                const normDevVendorId = NormalizeUUID(devMv.VendorID);
                if (visitedDevVendors.has(normDevVendorId)) continue;
                visitedDevVendors.add(normDevVendorId);

                const devStandardAgreement = this._catalog.ActiveStandardAgreementByVendorID.get(normDevVendorId);
                if (
                    !devStandardAgreement ||
                    devStandardAgreement.Status !== 'Active' ||
                    !isEffectiveAt(devStandardAgreement.EffectiveFrom, devStandardAgreement.EffectiveTo, asOfMs)
                ) {
                    continue;
                }

                const devTerms = this._catalog.TermsByAgreementID.get(NormalizeUUID(devStandardAgreement.ID)) ?? [];
                const matchingDevTerms = devTerms.filter(
                    (t) =>
                        t.AppliesOnAllPlatforms === true &&
                        t.ModelID != null &&
                        NormalizeUUID(t.ModelID) === targetModelNorm &&
                        isEffectiveAt(t.EffectiveFrom, t.EffectiveTo, asOfMs)
                );
                const devTerm = this.pickMostRecentTerm(matchingDevTerms);
                if (!devTerm) continue;

                developerTermsApplied.push(devTerm);
                this.composeDeveloperTermMeet(effectiveFields, fieldSources, devTerm);
            }
        }

        // Read all typed Configuration objects for auditability & staleness policy
        const agreementCfg = parseJsonConfig<MJAIVendorAgreementEntity_AIVendorAgreementConfiguration>(agreement);
        const termCfg = parseJsonConfig<MJAIVendorAgreementTermEntity_AIVendorAgreementTermConfiguration>(vendorTerm);
        const credLinkCfg = parseJsonConfig<MJAIVendorAgreementCredentialEntity_AIVendorAgreementCredentialConfiguration>(credLink);

        // Step 6: Compare every constrained field (fail closed on Unknown/null)
        this.evaluateHostingType(hostingType, requirement, failures);
        this.evaluateVendorAddOnFeatures(target.HasVendorAddOnFeatures === true, requirement, failures);

        if (vendorTerm) {
            this.evaluatePrivacyFields(effectiveFields, fieldSources, requirement, failures);
            this.evaluateTermStaleness(vendorTerm, 'VendorTerm', requirement, asOfMs, failures, stalenessWarnings);
            for (const devTerm of developerTermsApplied) {
                this.evaluateTermStaleness(devTerm, 'DeveloperTerm', requirement, asOfMs, failures, stalenessWarnings);
            }
        }

        const resolvedTerms: ResolvedEndpointTerms = {
            ModelID: target.ModelID,
            ModelName: modelName,
            VendorID: resolvedVendorId,
            VendorName: vendorName,
            ModelVendorID: modelVendor?.ID || target.ModelVendorID || '',
            HostingType: hostingType,
            CredentialID: target.CredentialID ?? null,
            CredentialSource: target.CredentialSource,
            Agreement: agreement,
            AgreementCredentialLink: credLink,
            VendorTerm: vendorTerm,
            DeveloperTermsApplied: developerTermsApplied,
            CustomExemptionApplied: customExemptionApplied,
            EffectiveFields: effectiveFields,
            FieldSources: fieldSources,
            StalenessWarnings: stalenessWarnings,
            ConfigurationMetadata: {
                AgreementAccountIdentifier: agreementCfg?.AccountIdentifier,
                AgreementContractReference: agreementCfg?.ContractReference,
                TermExemptionApprovalReference: customExemptionApplied ? termCfg?.ExemptionApprovalReference : undefined,
                TermVerificationNotes: termCfg?.VerificationNotes,
                CredentialProviderOrganizationId: credLinkCfg?.ProviderOrganizationId,
                CredentialBillingProjectId: credLinkCfg?.BillingProjectId,
                CredentialRegionBinding: credLinkCfg?.RegionBinding,
            },
        };

        return {
            Allowed: failures.length === 0,
            CandidateLabel: candidateLabel,
            ModelID: target.ModelID,
            VendorID: resolvedVendorId,
            ModelVendorID: resolvedTerms.ModelVendorID,
            ResolvedTerms: resolvedTerms,
            Failures: failures,
        };
    }

    /**
     * Builds the structured JSON audit snapshot persisted to `AIPromptRun.PrivacyEvaluationJSON`
     * (and `MJ: Audit Logs` for non-prompt call paths).
     */
    public BuildAuditSnapshot(
        requirement: EffectivePrivacyRequirement,
        evaluation: CandidatePrivacyEvaluation,
        evaluatedAtUtc: Date = new Date()
    ): PrivacyEvaluationAuditSnapshot {
        const rt = evaluation.ResolvedTerms;
        const verifiedAt = rt.VendorTerm?.LastVerifiedAt
            ? rt.VendorTerm.LastVerifiedAt instanceof Date
                ? rt.VendorTerm.LastVerifiedAt.toISOString()
                : String(rt.VendorTerm.LastVerifiedAt)
            : null;

        return {
            Version: 1,
            EvaluatedAtUtc: evaluatedAtUtc.toISOString(),
            Allowed: evaluation.Allowed,
            PrimaryRequirementID: requirement.PrimaryRequirementID,
            RequirementDisplayName: requirement.DisplayName,
            SourceRequirements: requirement.SourceRequirements,
            AuditTags: requirement.AuditTags,
            StaleTermWarningDays: requirement.StaleTermWarningDays,
            EffectiveLimits: {
                MaxRetentionDays: requirement.MaxRetentionDays,
                MaxCacheStorage: requirement.MaxCacheStorage,
                AllowTraining: requirement.AllowTraining,
                MaxHumanReview: requirement.MaxHumanReview,
                AllowContentRights: requirement.AllowContentRights,
                AllowPartnerHosted: requirement.AllowPartnerHosted,
                AllowProxied: requirement.AllowProxied,
                AllowVendorAddOnFeatures: requirement.AllowVendorAddOnFeatures,
                RequireCredentialAgreement: requirement.RequireCredentialAgreement,
                MaxTermAgeDays: requirement.MaxTermAgeDays,
            },
            Endpoint: {
                ModelID: rt.ModelID,
                ModelName: rt.ModelName,
                VendorID: rt.VendorID,
                VendorName: rt.VendorName,
                ModelVendorID: rt.ModelVendorID,
                HostingType: rt.HostingType,
            },
            Credential: {
                CredentialID: rt.CredentialID,
                Source: rt.CredentialSource,
                ProviderOrganizationId: rt.ConfigurationMetadata.CredentialProviderOrganizationId,
                BillingProjectId: rt.ConfigurationMetadata.CredentialBillingProjectId,
                RegionBinding: rt.ConfigurationMetadata.CredentialRegionBinding,
            },
            Agreement: {
                AgreementID: rt.Agreement?.ID ?? null,
                AgreementName: rt.Agreement?.Name ?? null,
                AgreementType: rt.Agreement?.AgreementType ?? null,
                AccountIdentifier: rt.ConfigurationMetadata.AgreementAccountIdentifier,
                ContractReference: rt.ConfigurationMetadata.AgreementContractReference,
            },
            Terms: {
                VendorAgreementTermID: rt.VendorTerm?.ID ?? null,
                DeveloperAgreementTermIDs: rt.DeveloperTermsApplied.map((t) => t.ID),
                CustomExemptionApplied: rt.CustomExemptionApplied,
                ExemptionApprovalReference: rt.ConfigurationMetadata.TermExemptionApprovalReference,
                VerificationNotes: rt.ConfigurationMetadata.TermVerificationNotes,
                VendorTermLastVerifiedAt: verifiedAt,
                EffectiveFields: rt.EffectiveFields,
            },
            StalenessWarnings: rt.StalenessWarnings,
            Failures: evaluation.Failures,
        };
    }

    private resolveInferenceModelVendor(target: PrivacyCandidateTarget): MJAIModelVendorEntity | null {
        if (target.ModelVendor) {
            return target.ModelVendor;
        }
        if (target.ModelVendorID) {
            const byId = this._catalog.ModelVendors.find((mv) => UUIDsEqual(mv.ID, target.ModelVendorID));
            if (byId) return byId;
        }
        if (target.ModelID && target.VendorID) {
            const exact = this._catalog.ModelVendors.find(
                (mv) =>
                    UUIDsEqual(mv.ModelID, target.ModelID) &&
                    UUIDsEqual(mv.VendorID, target.VendorID) &&
                    this._catalog.IsInferenceProvider(mv)
            );
            if (exact) return exact;
        }
        return null;
    }

    private pickMostRecentTerm(terms: ReadonlyArray<MJAIVendorAgreementTermEntity>): MJAIVendorAgreementTermEntity | null {
        if (terms.length === 0) return null;
        if (terms.length === 1) return terms[0];
        return [...terms].sort((a, b) => (toUtcMs(b.EffectiveFrom) ?? 0) - (toUtcMs(a.EffectiveFrom) ?? 0))[0];
    }

    /**
     * Composes a developer `AppliesOnAllPlatforms` term onto the provider's effective fields via
     * lattice meet `⊓` (the less customer-favorable reading wins on every field specified by the
     * developer, while never masking a `null` Unknown field on the provider's own term).
     */
    private composeDeveloperTermMeet(
        effective: ResolvedEndpointTerms['EffectiveFields'],
        sources: ResolvedEndpointTerms['FieldSources'],
        devTerm: MJAIVendorAgreementTermEntity
    ): void {
        if (devTerm.MaxRetentionDays != null && effective.MaxRetentionDays !== null) {
            if (devTerm.MaxRetentionDays > effective.MaxRetentionDays) {
                effective.MaxRetentionDays = devTerm.MaxRetentionDays;
                sources.MaxRetentionDays = { Source: 'DeveloperTerm', TermID: devTerm.ID };
            }
        }
        if (devTerm.CacheStorage != null && effective.CacheStorage !== null) {
            if (CACHE_STORAGE_RANK[devTerm.CacheStorage] > CACHE_STORAGE_RANK[effective.CacheStorage]) {
                effective.CacheStorage = devTerm.CacheStorage;
                sources.CacheStorage = { Source: 'DeveloperTerm', TermID: devTerm.ID };
            }
        }
        if (devTerm.TrainsOnData != null && effective.TrainsOnData !== null) {
            if (devTerm.TrainsOnData && !effective.TrainsOnData) {
                effective.TrainsOnData = true;
                sources.TrainsOnData = { Source: 'DeveloperTerm', TermID: devTerm.ID };
            }
        }
        if (devTerm.HumanReview != null && effective.HumanReview !== null) {
            if (HUMAN_REVIEW_RANK[devTerm.HumanReview] > HUMAN_REVIEW_RANK[effective.HumanReview]) {
                effective.HumanReview = devTerm.HumanReview;
                sources.HumanReview = { Source: 'DeveloperTerm', TermID: devTerm.ID };
            }
        }
        if (devTerm.ClaimsContentRights != null && effective.ClaimsContentRights !== null) {
            if (devTerm.ClaimsContentRights && !effective.ClaimsContentRights) {
                effective.ClaimsContentRights = true;
                sources.ClaimsContentRights = { Source: 'DeveloperTerm', TermID: devTerm.ID };
            }
        }
    }

    private evaluateHostingType(
        hostingType: HostingTypeValue,
        requirement: EffectivePrivacyRequirement,
        failures: PrivacyFieldFailure[]
    ): void {
        if (hostingType === 'Self-Hosted') {
            return;
        }
        if (hostingType === 'Partner-Hosted') {
            if (!requirement.AllowPartnerHosted) {
                failures.push({
                    Field: 'HostingType',
                    Required: 'Self-Hosted (Partner-Hosted disallowed)',
                    Actual: 'Partner-Hosted',
                    Source: 'Endpoint',
                });
            }
            return;
        }
        if (hostingType === 'Proxied') {
            if (!requirement.AllowProxied) {
                failures.push({
                    Field: 'HostingType',
                    Required: requirement.AllowPartnerHosted ? 'Self-Hosted or Partner-Hosted (Proxied disallowed)' : 'Self-Hosted (Proxied disallowed)',
                    Actual: 'Proxied',
                    Source: 'Endpoint',
                });
            }
            return;
        }
        // 'Unknown' fails closed whenever hosting is restricted at all
        if (!requirement.AllowPartnerHosted || !requirement.AllowProxied) {
            failures.push({
                Field: 'HostingType',
                Required: !requirement.AllowPartnerHosted && !requirement.AllowProxied ? 'Self-Hosted' : 'Known hosting topology',
                Actual: 'Unknown',
                Source: 'Endpoint',
            });
        }
    }

    private evaluateVendorAddOnFeatures(
        hasVendorAddOnFeatures: boolean,
        requirement: EffectivePrivacyRequirement,
        failures: PrivacyFieldFailure[]
    ): void {
        if (hasVendorAddOnFeatures && !requirement.AllowVendorAddOnFeatures) {
            failures.push({
                Field: 'VendorAddOnFeatures',
                Required: 'Disabled (provider-hosted add-on features disallowed)',
                Actual: 'Enabled on request',
                Source: 'Request',
            });
        }
    }

    private evaluatePrivacyFields(
        eff: ResolvedEndpointTerms['EffectiveFields'],
        sources: ResolvedEndpointTerms['FieldSources'],
        req: EffectivePrivacyRequirement,
        failures: PrivacyFieldFailure[]
    ): void {
        if (req.MaxRetentionDays !== null) {
            if (eff.MaxRetentionDays === null) {
                failures.push({
                    Field: 'MaxRetentionDays',
                    Required: `<= ${req.MaxRetentionDays} days`,
                    Actual: 'Unknown',
                    Source: sources.MaxRetentionDays.Source,
                    TermID: sources.MaxRetentionDays.TermID,
                });
            } else if (eff.MaxRetentionDays > req.MaxRetentionDays) {
                failures.push({
                    Field: 'MaxRetentionDays',
                    Required: `<= ${req.MaxRetentionDays} days`,
                    Actual: `${eff.MaxRetentionDays} days`,
                    Source: sources.MaxRetentionDays.Source,
                    TermID: sources.MaxRetentionDays.TermID,
                });
            }
        }

        if (req.MaxCacheStorage !== null) {
            if (eff.CacheStorage === null) {
                failures.push({
                    Field: 'CacheStorage',
                    Required: `<= ${req.MaxCacheStorage}`,
                    Actual: 'Unknown',
                    Source: sources.CacheStorage.Source,
                    TermID: sources.CacheStorage.TermID,
                });
            } else if (CACHE_STORAGE_RANK[eff.CacheStorage] > CACHE_STORAGE_RANK[req.MaxCacheStorage]) {
                failures.push({
                    Field: 'CacheStorage',
                    Required: `<= ${req.MaxCacheStorage}`,
                    Actual: eff.CacheStorage,
                    Source: sources.CacheStorage.Source,
                    TermID: sources.CacheStorage.TermID,
                });
            }
        }

        if (!req.AllowTraining) {
            if (eff.TrainsOnData === null) {
                failures.push({
                    Field: 'TrainsOnData',
                    Required: 'false',
                    Actual: 'Unknown',
                    Source: sources.TrainsOnData.Source,
                    TermID: sources.TrainsOnData.TermID,
                });
            } else if (eff.TrainsOnData !== false) {
                failures.push({
                    Field: 'TrainsOnData',
                    Required: 'false',
                    Actual: 'true',
                    Source: sources.TrainsOnData.Source,
                    TermID: sources.TrainsOnData.TermID,
                });
            }
        }

        if (req.MaxHumanReview !== null) {
            if (eff.HumanReview === null) {
                failures.push({
                    Field: 'HumanReview',
                    Required: `<= ${req.MaxHumanReview}`,
                    Actual: 'Unknown',
                    Source: sources.HumanReview.Source,
                    TermID: sources.HumanReview.TermID,
                });
            } else if (HUMAN_REVIEW_RANK[eff.HumanReview] > HUMAN_REVIEW_RANK[req.MaxHumanReview]) {
                failures.push({
                    Field: 'HumanReview',
                    Required: `<= ${req.MaxHumanReview}`,
                    Actual: eff.HumanReview,
                    Source: sources.HumanReview.Source,
                    TermID: sources.HumanReview.TermID,
                });
            }
        }

        if (!req.AllowContentRights) {
            if (eff.ClaimsContentRights === null) {
                failures.push({
                    Field: 'ClaimsContentRights',
                    Required: 'false',
                    Actual: 'Unknown',
                    Source: sources.ClaimsContentRights.Source,
                    TermID: sources.ClaimsContentRights.TermID,
                });
            } else if (eff.ClaimsContentRights !== false) {
                failures.push({
                    Field: 'ClaimsContentRights',
                    Required: 'false',
                    Actual: 'true',
                    Source: sources.ClaimsContentRights.Source,
                    TermID: sources.ClaimsContentRights.TermID,
                });
            }
        }
    }

    private evaluateTermStaleness(
        term: MJAIVendorAgreementTermEntity,
        source: 'VendorTerm' | 'DeveloperTerm',
        req: EffectivePrivacyRequirement,
        asOfMs: number,
        failures: PrivacyFieldFailure[],
        warnings: string[]
    ): void {
        const verifiedMs = toUtcMs(term.LastVerifiedAt);
        const ageDays = verifiedMs !== null ? (asOfMs - verifiedMs) / MS_PER_DAY : null;

        if (req.MaxTermAgeDays !== null) {
            if (ageDays === null) {
                failures.push({
                    Field: 'TermStaleness',
                    Required: `verified within ${req.MaxTermAgeDays} days`,
                    Actual: 'never verified (LastVerifiedAt is null)',
                    Source: source,
                    TermID: term.ID,
                });
            } else if (ageDays > req.MaxTermAgeDays) {
                failures.push({
                    Field: 'TermStaleness',
                    Required: `verified within ${req.MaxTermAgeDays} days`,
                    Actual: `last verified ${Math.floor(ageDays)} days ago`,
                    Source: source,
                    TermID: term.ID,
                });
            }
            return;
        }

        // Advisory warning controlled by AIPrivacyRequirement.ConfigurationObject.StaleTermWarningDays
        const warnDays = req.StaleTermWarningDays;
        if (ageDays === null) {
            warnings.push(`${source} ${term.ID} has never been verified (LastVerifiedAt is null; warning threshold ${warnDays} days).`);
        } else if (ageDays > warnDays) {
            warnings.push(
                `${source} ${term.ID} was last verified ${Math.floor(ageDays)} days ago (exceeds advisory threshold of ${warnDays} days).`
            );
        }
    }
}
