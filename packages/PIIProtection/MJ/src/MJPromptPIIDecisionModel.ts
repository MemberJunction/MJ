/**
 * `MJPromptPIIDecisionModel` — MJ-backed Stage-2 `IPIIDecisionModel` supporting:
 * 1. Data-Residency Trust Gate: classifies the ACTUAL executing `(model, vendor, driverClass)`
 *    routes (never trusting a spoofed caller-declared `ResidencyTarget` label!) into
 *    `PIIVendorTrustTier` (`Local`, `VPC_Private`, `BAA_Cloud`, `Public_Cloud`) and restricts
 *    BOTH primary selection and failover to allowed routes — refusing with `PIIDataResidencyError`
 *    when no allowed route exists.
 * 2. Skyfall Single-Token Logprob Fast-Path: derives residency tier directly from the actual
 *    `BaseLLM` driver class, then invokes `ChatCompletion` with `maxOutputTokens: 1`,
 *    `temperature: 0`, `includeLogProbs: true`, `topLogProbs: 20`, sanitizing snippets via L0
 *    `SanitizeStage2Snippet` and scoring via L0 `ComputeBinaryLogprobDecision`.
 * 3. Managed Prompt Path: falls back to `AIPromptRunner` (with residency-filtered candidate
 *    selection + failover) executing `"PII Protection - Verify Candidates"` or
 *    `"PII Protection - Extract Unstructured Spans"` (anchoring verbatim strings via L0
 *    `AnchorVerbatimSpans`), guarded by a strict recursion guard preventing recursive egress.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { BaseLLM, ChatMessageRole, ChatParams } from '@memberjunction/ai';
import { AIPromptParams, type AIPromptRunResult, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner, type ModelVendorCandidate } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GroupByUUID, IndexByUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    AnchorVerbatimSpans,
    ComputeBinaryLogprobDecision,
    type IPIIDecisionModel,
    type LogprobTokenEntry,
    type PIIBatchExtractRequest,
    type PIICandidateForVerification,
    type PIICandidateVerdict,
    type PIIEntityType,
    type PIISpan,
    type PIIVendorTrustTier,
    SanitizeStage2Snippet,
    type VerbatimExtractedItem,
} from '@memberjunction/pii-protection';

/** Name of the managed verification prompt in `metadata/prompts/.pii-protection-prompts.json`. */
export const PII_VERIFY_CANDIDATES_PROMPT_NAME = 'PII Protection - Verify Candidates';

/** Name of the managed unstructured extraction prompt in `metadata/prompts/.pii-protection-prompts.json`. */
export const PII_EXTRACT_SPANS_PROMPT_NAME = 'PII Protection - Extract Unstructured Spans';

/** Internal parameter key stamped on `AIPromptParams.additionalParameters` to disable egress recursion. */
export const PII_SKIP_EGRESS_PARAM_KEY = '__mjPiiSkipEgress';

/** Internal parameter key stamped with the residency-approved candidate routes for custom adapters. */
export const PII_ALLOWED_ROUTES_PARAM_KEY = '__mjPiiAllowedRoutes';

/** Default top-k logprobs requested on the Skyfall single-token verification fast-path. */
export const DEFAULT_SKYFALL_TOP_LOGPROBS = 20; // Matches OpenAI / llama-server max top_logprobs for yes/no mass calibration

/** Default max candidates bundled into a single managed-prompt JSON verification call. */
export const DEFAULT_VERIFY_BATCH_SIZE = 20; // Bounds prompt token count while amortizing LLM round trips

/** Default text chunk length in characters for managed-prompt verbatim span extraction. */
export const DEFAULT_EXTRACT_CHUNK_CHARS = 2_000; // Fits safely inside small/fast model context with high recall

/** Default overlap between adjacent extraction chunks in characters. */
export const DEFAULT_EXTRACT_OVERLAP_CHARS = 200; // Prevents entity splits across chunk boundaries

/** Default maximum concurrent chunk extraction calls per Stage-2 batch. */
export const DEFAULT_EXTRACT_CONCURRENCY = 4; // Bounds parallel Stage-2 chunk LLM calls so long documents finish fast without saturating provider rate limits

/** Default maximum concurrent verification calls per Stage-2 batch. */
export const DEFAULT_VERIFY_CONCURRENCY = 4; // Bounds parallel Stage-2 candidate verification calls per batch

/** Default per-call timeout ceiling in milliseconds for individual Stage-2 model invocations. */
export const DEFAULT_STAGE2_PER_CALL_TIMEOUT_MS = 15_000; // Bounds each individual Stage-2 LLM call while allowing multi-chunk batches to complete across waves

const LOCAL_DRIVER_TOKENS: readonly string[] = [
    'llamacppllm',
    'ollamallm',
    'lmstudiollm',
    'llamacpp',
    'ollama',
    'lm studio',
    'lmstudio',
    'local',
];

const VPC_DRIVER_TOKENS: readonly string[] = [
    'bedrock',
    'vertex',
    'azure',
    'vpc',
    'private',
];

const TRUST_TIER_RANK: Readonly<Record<PIIVendorTrustTier, number>> = {
    Local: 0,
    VPC_Private: 1,
    BAA_Cloud: 2,
    Public_Cloud: 3,
};

/** Async-local recursion guard preventing PII Stage-2 prompts from triggering recursive PII egress hooks. */
const piiDecisionRecursionStorage = new AsyncLocalStorage<boolean>();

/** Per-call execution context propagated through `AsyncLocalStorage` into Stage-2 `MJPromptPIIDecisionModel` calls. */
export interface PIIDecisionCallContext {
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
}

/** Async-local call context so a shared startup-wired `MJPromptPIIDecisionModel` honors per-call `ContextUser` & `Provider`. */
const piiDecisionCallContextStorage = new AsyncLocalStorage<PIIDecisionCallContext>();

/** Returns `true` when the current async execution context is already inside a PII Stage-2 decision call. */
export function IsInsidePIIDecisionCall(): boolean {
    return piiDecisionRecursionStorage.getStore() === true;
}

/** Returns the active per-call `PIIDecisionCallContext` if running inside `RunWithPIIDecisionContext`. */
export function GetActivePIIDecisionContext(): PIIDecisionCallContext | undefined {
    return piiDecisionCallContextStorage.getStore();
}

/** Executes `fn` with per-call `ContextUser` and `Provider` bound for any Stage-2 `MJPromptPIIDecisionModel` calls. */
export function RunWithPIIDecisionContext<T>(
    context: PIIDecisionCallContext,
    fn: () => Promise<T>
): Promise<T> {
    if (!context.ContextUser && !context.Provider) {
        return fn();
    }
    const parent = piiDecisionCallContextStorage.getStore();
    const merged: PIIDecisionCallContext = {
        ContextUser: context.ContextUser ?? parent?.ContextUser,
        Provider: context.Provider ?? parent?.Provider,
    };
    return piiDecisionCallContextStorage.run(merged, fn);
}

/** Target model/vendor descriptor evaluated by the Data-Residency Trust Gate. */
export interface PIIModelResidencyDescriptor {
    ModelName?: string;
    VendorName?: string;
    DriverClass?: string;
    ExplicitTrustTier?: PIIVendorTrustTier;
    HasBAA?: boolean;
    IsVPCPrivate?: boolean;
}

/** Concrete candidate model/vendor/driver route resolved for a managed prompt (including failover). */
export interface ResolvedPromptModelRoute extends PIIModelResidencyDescriptor {
    ModelID: string;
    ModelName: string;
    VendorID?: string;
    Priority?: number;
}

/** Optional server-side attestation context evaluated alongside a model route descriptor. */
export interface ClassifyVendorTrustTierOptions {
    /**
     * Explicit allow-list of vendor names or driver classes covered by an executed BAA
     * (e.g., `['Google', 'Anthropic']`). Direct cloud APIs (Google, Anthropic, OpenAI) default
     * to `'Public_Cloud'` unless `descriptor.HasBAA === true` or matched here.
     */
    AttestedBAAVendors?: readonly string[];
}

function isAttestedBAAVendor(
    descriptor: PIIModelResidencyDescriptor,
    attestedBAAVendors?: readonly string[]
): boolean {
    if (!attestedBAAVendors || attestedBAAVendors.length === 0) {
        return false;
    }
    const attestedSet = new Set(
        attestedBAAVendors.map((v) => v.trim().toLowerCase()).filter((v) => v.length > 0)
    );
    if (attestedSet.size === 0) {
        return false;
    }
    const vendor = descriptor.VendorName?.trim().toLowerCase();
    const driver = descriptor.DriverClass?.trim().toLowerCase();
    return Boolean((vendor && attestedSet.has(vendor)) || (driver && attestedSet.has(driver)));
}

/**
 * Classifies a `(model, vendor, driverClass)` descriptor into its `PIIVendorTrustTier`.
 *
 * Security invariant: direct vendor APIs (Google/Gemini, Anthropic/Claude, OpenAI) are NEVER
 * classified as `'BAA_Cloud'` by name alone — they classify as `'Public_Cloud'` unless explicitly
 * attested via `descriptor.HasBAA === true` or `options.AttestedBAAVendors`.
 */
export function ClassifyVendorTrustTier(
    descriptor: PIIModelResidencyDescriptor,
    options?: ClassifyVendorTrustTierOptions
): PIIVendorTrustTier {
    if (descriptor.ExplicitTrustTier) {
        return descriptor.ExplicitTrustTier;
    }
    const driverAndVendor = `${descriptor.DriverClass ?? ''} ${descriptor.VendorName ?? ''}`
        .trim()
        .toLowerCase();

    if (driverAndVendor.length > 0) {
        if (LOCAL_DRIVER_TOKENS.some((tok) => driverAndVendor.includes(tok))) {
            return 'Local';
        }
        if (descriptor.IsVPCPrivate || VPC_DRIVER_TOKENS.some((tok) => driverAndVendor.includes(tok))) {
            return 'VPC_Private';
        }
        if (descriptor.HasBAA || isAttestedBAAVendor(descriptor, options?.AttestedBAAVendors)) {
            return 'BAA_Cloud';
        }
        return 'Public_Cloud';
    }

    const modelOnly = (descriptor.ModelName ?? '').trim().toLowerCase();
    if (LOCAL_DRIVER_TOKENS.some((tok) => modelOnly.includes(tok))) {
        return 'Local';
    }
    if (descriptor.IsVPCPrivate || VPC_DRIVER_TOKENS.some((tok) => modelOnly.includes(tok))) {
        return 'VPC_Private';
    }
    if (descriptor.HasBAA) {
        return 'BAA_Cloud';
    }
    return 'Public_Cloud';
}

/** Typed error thrown when a Stage-2 target model fails the data-residency trust gate. */
export class PIIDataResidencyError extends Error {
    public readonly Code = 'DATA_RESIDENCY_VIOLATION';
    public readonly TargetTier: PIIVendorTrustTier;
    public readonly AllowedTiers: readonly PIIVendorTrustTier[];

    constructor(targetTier: PIIVendorTrustTier, allowedTiers: readonly PIIVendorTrustTier[], targetLabel: string) {
        super(
            `Data-residency gate refused to route PII snippet to '${targetLabel}' (tier '${targetTier}'). Allowed tiers: [${allowedTiers.join(', ')}].`
        );
        this.name = 'PIIDataResidencyError';
        this.TargetTier = targetTier;
        this.AllowedTiers = allowedTiers;
    }
}

/** Typed error thrown when a recursive Stage-2 PII invocation is detected. */
export class PIIRecursionGuardError extends Error {
    public readonly Code = 'PII_RECURSION_GUARD';

    constructor() {
        super('Recursive Stage-2 PII decision invocation blocked by recursion guard.');
        this.name = 'PIIRecursionGuardError';
    }
}

/** Optional runner interface for dependency injection / unit testing without live DB or network. */
export interface IPromptExecutionAdapter {
    ExecutePrompt<T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>>;
    FindPromptByName(
        name: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<MJAIPromptEntityExtended | undefined>;
    /**
     * Resolves all candidate model/vendor/driver routes (primary + failover) for `prompt`.
     * When omitted on a custom adapter, `MJPromptPIIDecisionModel` resolves routes directly from
     * `AIEngine.Instance` for `prompt.ID`.
     */
    ResolvePromptRoutes?(
        prompt: MJAIPromptEntityExtended,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ResolvedPromptModelRoute[]>;
}

/** Configuration for `MJPromptPIIDecisionModel`. */
export interface MJPromptPIIDecisionModelOptions {
    /** Optional `BaseLLM` instance used for the Skyfall single-token logprob verification fast-path. */
    LogprobLLM?: BaseLLM;
    /** Model name passed in `ChatParams.model` when using `LogprobLLM`. */
    LogprobModelName?: string;
    /**
     * Optional supplementary residency metadata (such as `HasBAA` or `IsVPCPrivate` attestation).
     * Never overrides the actual executing `LogprobLLM` driver or managed prompt candidate routes.
     */
    ResidencyTarget?: PIIModelResidencyDescriptor;
    /** Explicit allowed trust tiers (default: `['Local', 'VPC_Private', 'BAA_Cloud']`). */
    AllowedTrustTiers?: readonly PIIVendorTrustTier[];
    /** Alternative ceiling tier (e.g. `'Local'` allows only `Local`; `'VPC_Private'` allows `Local` + `VPC_Private`). */
    MaxTrustTier?: PIIVendorTrustTier;
    /**
     * Explicit server-configured list of vendor names or driver classes attested to have an executed BAA
     * (e.g. `['Google', 'Anthropic']`). Un-attested direct cloud APIs classify as `'Public_Cloud'`.
     */
    AttestedBAAVendors?: readonly string[];
    /** Caller context user forwarded to `AIPromptRunner`. */
    ContextUser?: UserInfo;
    /** Optional metadata provider. */
    Provider?: IMetadataProvider;
    /** Optional prompt runner adapter override (defaults to residency-filtered `AIPromptRunner` + `AIEngine`). */
    PromptAdapter?: IPromptExecutionAdapter;
    /** Optional custom prompt name for verification. */
    VerifyPromptName?: string;
    /** Optional custom prompt name for span extraction. */
    ExtractPromptName?: string;
    /** Optional override for verification batch size (default 20). */
    VerifyBatchSize?: number;
    /** Optional override for extraction chunk size in characters (default 2000). */
    ExtractChunkChars?: number;
    /** Optional override for extraction chunk overlap in characters (default 200). */
    ExtractOverlapChars?: number;
    /** Optional override for max concurrent extraction chunk LLM calls (default 4). */
    ExtractConcurrency?: number;
    /** Optional override for max concurrent verification LLM calls (default 4). */
    VerifyConcurrency?: number;
    /** Optional per-call timeout ceiling in milliseconds applied to each individual LLM call (default 15,000 ms). */
    PerCallTimeoutMs?: number;
}

const SKYFALL_SYSTEM_PROMPT =
    'You are a strict PII verification classifier. Determine whether the token marked between [[TARGET]] and [[/TARGET]] is real personal/sensitive information of the requested entity type (and NOT an order ID, ticket ID, software version, test stub, or generic code). Reply with a single word: yes or no.';

interface CompactVerifyItem {
    i?: number;
    v?: number | boolean;
    c?: number;
    r?: string;
    CandidateIndex?: number;
    IsPII?: boolean;
    Confidence?: number;
    Reason?: string;
}

interface CompactExtractItem {
    e?: string;
    v?: string;
    s?: number;
    EntityType?: string;
    Value?: string;
    Score?: number;
}

/**
 * `AIPromptRunner` subclass that filters BOTH primary selection AND failover candidates by
 * `allowedTiers` and `attestedBAAVendors`, refusing execution with `PIIDataResidencyError`
 * if no allowed route remains.
 */
class ResidencyFilteredAIPromptRunner extends AIPromptRunner {
    private readonly allowedTiers: readonly PIIVendorTrustTier[];
    private readonly allowedTierSet: ReadonlySet<PIIVendorTrustTier>;
    private readonly attestedBAAVendors: readonly string[];

    constructor(allowedTiers: readonly PIIVendorTrustTier[], attestedBAAVendors: readonly string[] = []) {
        super();
        this.allowedTiers = allowedTiers;
        this.allowedTierSet = new Set(allowedTiers);
        this.attestedBAAVendors = attestedBAAVendors;
    }

    /** Public helper exposing the runner's full unfiltered candidate routes for inspection & gating. */
    public ResolveCandidateRoutes(
        prompt: MJAIPromptEntityExtended,
        configurationId?: string
    ): ResolvedPromptModelRoute[] {
        const candidates = this.BuildUnfilteredCandidates(prompt, undefined, configurationId);
        return candidates.map((c) => ({
            ModelID: c.model.ID,
            ModelName: c.model.Name,
            VendorID: c.vendorId,
            VendorName: c.vendorName,
            DriverClass: c.driverClass,
            Priority: c.priority,
        }));
    }

    protected BuildUnfilteredCandidates(
        prompt: MJAIPromptEntityExtended,
        explicitModelId?: string,
        configurationId?: string,
        preferredVendorId?: string,
        verbose?: boolean
    ): ModelVendorCandidate[] {
        return super.BuildModelVendorCandidates(
            prompt,
            explicitModelId,
            configurationId,
            preferredVendorId,
            verbose
        );
    }

    protected override BuildModelVendorCandidates(
        prompt: MJAIPromptEntityExtended,
        explicitModelId?: string,
        configurationId?: string,
        preferredVendorId?: string,
        verbose?: boolean
    ): ModelVendorCandidate[] {
        const all = super.BuildModelVendorCandidates(
            prompt,
            explicitModelId,
            configurationId,
            preferredVendorId,
            verbose
        );
        const allowed: ModelVendorCandidate[] = [];
        let firstRejected: { Label: string; Tier: PIIVendorTrustTier } | undefined;

        for (const candidate of all) {
            const tier = ClassifyVendorTrustTier(
                {
                    ModelName: candidate.model.Name,
                    VendorName: candidate.vendorName,
                    DriverClass: candidate.driverClass,
                },
                { AttestedBAAVendors: this.attestedBAAVendors }
            );
            if (this.allowedTierSet.has(tier)) {
                allowed.push(candidate);
            } else if (!firstRejected) {
                firstRejected = {
                    Label: `${candidate.model.Name} (${candidate.vendorName ?? candidate.driverClass})`,
                    Tier: tier,
                };
            }
        }

        if (allowed.length === 0) {
            throw new PIIDataResidencyError(
                firstRejected?.Tier ?? 'Public_Cloud',
                this.allowedTiers,
                firstRejected?.Label ?? prompt.Name
            );
        }
        return allowed;
    }
}

/**
 * MemberJunction Stage-2 `IPIIDecisionModel` with real-route Data-Residency Trust Gate,
 * Skyfall single-token logprob fast-path, residency-filtered managed `AIPromptRunner` fallback,
 * and recursion guard.
 */
export class MJPromptPIIDecisionModel implements IPIIDecisionModel {
    public readonly Name = 'MJPromptPIIDecisionModel';
    public readonly SupportsCandidateVerification = true;
    public readonly SupportsSpanExtraction = true;
    public readonly TrustTier: PIIVendorTrustTier;

    private readonly logprobLLM?: BaseLLM;
    private readonly logprobModelName: string;
    private readonly residencyTarget?: PIIModelResidencyDescriptor;
    private readonly allowedTrustTiers: readonly PIIVendorTrustTier[];
    private readonly attestedBAAVendors: readonly string[];
    private readonly contextUser?: UserInfo;
    private readonly provider?: IMetadataProvider;
    private readonly promptAdapter: IPromptExecutionAdapter;
    private readonly usesCustomPromptAdapter: boolean;
    private readonly verifyPromptName: string;
    private readonly extractPromptName: string;
    private readonly verifyBatchSize: number;
    private readonly extractChunkChars: number;
    private readonly extractOverlapChars: number;
    private readonly extractConcurrency: number;
    private readonly verifyConcurrency: number;
    private readonly perCallTimeoutMs: number;

    constructor(options: MJPromptPIIDecisionModelOptions = {}) {
        this.logprobLLM = options.LogprobLLM;
        this.logprobModelName = options.LogprobModelName ?? options.ResidencyTarget?.ModelName ?? 'gemma-4-e2b';
        this.residencyTarget = options.ResidencyTarget;
        this.allowedTrustTiers = this.resolveAllowedTiers(options.AllowedTrustTiers, options.MaxTrustTier);
        this.attestedBAAVendors = this.buildEffectiveAttestedBAAVendors(options);
        this.TrustTier = this.logprobLLM
            ? ClassifyVendorTrustTier(this.buildLogprobResidencyDescriptor(), {
                  AttestedBAAVendors: this.attestedBAAVendors,
              })
            : options.ResidencyTarget
              ? ClassifyVendorTrustTier(options.ResidencyTarget, {
                    AttestedBAAVendors: this.attestedBAAVendors,
                })
              : this.attestedBAAVendors.length > 0
                ? 'BAA_Cloud'
                : 'Public_Cloud';
        this.contextUser = options.ContextUser;
        this.provider = options.Provider;
        this.usesCustomPromptAdapter = Boolean(options.PromptAdapter);
        this.promptAdapter = options.PromptAdapter ?? this.createDefaultPromptAdapter();
        this.verifyPromptName = options.VerifyPromptName ?? PII_VERIFY_CANDIDATES_PROMPT_NAME;
        this.extractPromptName = options.ExtractPromptName ?? PII_EXTRACT_SPANS_PROMPT_NAME;
        this.verifyBatchSize = Math.max(1, options.VerifyBatchSize ?? DEFAULT_VERIFY_BATCH_SIZE);
        this.extractChunkChars = Math.max(200, options.ExtractChunkChars ?? DEFAULT_EXTRACT_CHUNK_CHARS);
        this.extractOverlapChars = Math.max(
            0,
            Math.min(options.ExtractOverlapChars ?? DEFAULT_EXTRACT_OVERLAP_CHARS, Math.floor(this.extractChunkChars / 2))
        );
        this.extractConcurrency = Math.max(1, Math.floor(options.ExtractConcurrency ?? DEFAULT_EXTRACT_CONCURRENCY));
        this.verifyConcurrency = Math.max(1, Math.floor(options.VerifyConcurrency ?? DEFAULT_VERIFY_CONCURRENCY));
        this.perCallTimeoutMs =
            options.PerCallTimeoutMs !== undefined && Number.isFinite(options.PerCallTimeoutMs) && options.PerCallTimeoutMs > 0
                ? options.PerCallTimeoutMs
                : DEFAULT_STAGE2_PER_CALL_TIMEOUT_MS;
    }

    /**
     * Scales the outer batch deadline from `perCallTimeoutMs` according to the number of bounded-concurrency
     * waves required for the requested verification candidates and chunked extraction texts, while each
     * individual LLM call remains bounded by `perCallTimeoutMs`.
     */
    public EstimateBatchTimeoutMs(
        perCallTimeoutMs: number,
        verifyCandidateCount: number,
        extractTexts: readonly string[]
    ): number {
        if (!Number.isFinite(perCallTimeoutMs) || perCallTimeoutMs <= 0) {
            return 0;
        }
        let totalExtractChunks = 0;
        for (const text of extractTexts) {
            if (text.trim().length > 0) {
                totalExtractChunks += this.chunkText(text).length;
            }
        }
        const extractWaves =
            totalExtractChunks > 0 ? Math.ceil(totalExtractChunks / this.extractConcurrency) : 0;
        const verifyCalls =
            verifyCandidateCount > 0
                ? this.logprobLLM
                    ? verifyCandidateCount
                    : Math.ceil(verifyCandidateCount / this.verifyBatchSize)
                : 0;
        const verifyWaves = verifyCalls > 0 ? Math.ceil(verifyCalls / this.verifyConcurrency) : 0;
        const totalWaves = Math.max(1, extractWaves, verifyWaves);
        return perCallTimeoutMs * totalWaves;
    }

    /**
     * Evaluates a target descriptor against `allowedTrustTiers`.
     * When `targetOverride` is omitted:
     * - On the logprob path, evaluates the actual `LogprobLLM` driver class (never a spoofed label).
     * - On the managed-prompt path, evaluates `residencyTarget` only when explicitly provided.
     */
    public AssertDataResidencyAllowed(targetOverride?: PIIModelResidencyDescriptor): void {
        const target =
            targetOverride ??
            (this.logprobLLM ? this.buildLogprobResidencyDescriptor() : this.residencyTarget);
        if (!target) {
            return;
        }
        const tier = ClassifyVendorTrustTier(target, { AttestedBAAVendors: this.attestedBAAVendors });
        if (!this.allowedTrustTiers.includes(tier)) {
            const label = target.ModelName || target.DriverClass || target.VendorName || 'Stage2Model';
            throw new PIIDataResidencyError(tier, this.allowedTrustTiers, label);
        }
    }

    /**
     * Evaluates a prompt's actual candidate model/vendor/driver routes against `allowedTrustTiers`
     * and returns only the routes permitted to receive PII. Throws `PIIDataResidencyError` if
     * zero candidate routes are allowed.
     */
    public FilterAllowedPromptRoutes(
        promptName: string,
        routes: readonly ResolvedPromptModelRoute[]
    ): ResolvedPromptModelRoute[] {
        const allowed: ResolvedPromptModelRoute[] = [];
        let firstRejected: { Label: string; Tier: PIIVendorTrustTier } | undefined;

        for (const route of routes) {
            const tier = ClassifyVendorTrustTier(route, { AttestedBAAVendors: this.attestedBAAVendors });
            if (this.allowedTrustTiers.includes(tier)) {
                allowed.push(route);
            } else if (!firstRejected) {
                firstRejected = {
                    Label: `${route.ModelName} (${route.VendorName ?? route.DriverClass ?? 'unknown'})`,
                    Tier: tier,
                };
            }
        }

        if (allowed.length === 0) {
            throw new PIIDataResidencyError(
                firstRejected?.Tier ?? 'Public_Cloud',
                this.allowedTrustTiers,
                firstRejected?.Label ?? promptName
            );
        }
        return allowed;
    }

    /**
     * Verifies ambiguous Stage-1 candidates via Skyfall single-token logprobs when `LogprobLLM`
     * is configured, falling back to managed prompt `"PII Protection - Verify Candidates"` with
     * real-route data-residency filtering.
     */
    public async VerifyCandidates(
        candidates: readonly PIICandidateForVerification[],
        signal?: AbortSignal
    ): Promise<PIICandidateVerdict[]> {
        if (candidates.length === 0) {
            return [];
        }
        this.assertNotRecursive();

        if (this.logprobLLM) {
            this.AssertDataResidencyAllowed(this.buildLogprobResidencyDescriptor());
            return piiDecisionRecursionStorage.run(true, async () =>
                this.verifyCandidatesViaLogprobs(candidates, signal)
            );
        }

        return piiDecisionRecursionStorage.run(true, async () =>
            this.verifyCandidatesViaManagedPrompt(candidates, signal)
        );
    }

    /**
     * Extracts unstructured/semantic PII spans via managed prompt `"PII Protection - Extract Unstructured Spans"`
     * (enforcing real-route data residency across primary + failover candidates) and anchors every
     * returned verbatim value back to exact UTF-16 offsets via L0 `AnchorVerbatimSpans`.
     */
    public async ExtractSpans(
        request: PIIBatchExtractRequest,
        signal?: AbortSignal
    ): Promise<PIISpan[][]> {
        if (request.Texts.length === 0 || request.EntityTypes.length === 0) {
            return request.Texts.map(() => []);
        }
        this.assertNotRecursive();

        return piiDecisionRecursionStorage.run(true, async () => {
            const { Prompt: prompt, AllowedRoutes: allowedRoutes } =
                await this.resolveAuthorizedManagedPrompt(this.extractPromptName);

            const perCallTimeoutMs = this.resolveEffectivePerCallTimeoutMs(request.PerCallTimeoutMs);
            const chunkItemsByDoc: VerbatimExtractedItem[][][] = request.Texts.map(() => []);
            const chunkTasks: Array<(batchSignal: AbortSignal) => Promise<void>> = [];

            for (let docIdx = 0; docIdx < request.Texts.length; docIdx++) {
                const text = request.Texts[docIdx];
                if (text.trim().length === 0) {
                    continue;
                }
                const chunks = this.chunkText(text);
                chunkItemsByDoc[docIdx] = new Array<VerbatimExtractedItem[]>(chunks.length);
                for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
                    const chunkText = chunks[chunkIdx];
                    chunkTasks.push(async (batchSignal: AbortSignal) => {
                        chunkItemsByDoc[docIdx][chunkIdx] = await this.extractSingleChunk(
                            chunkText,
                            request,
                            prompt,
                            allowedRoutes,
                            perCallTimeoutMs,
                            batchSignal
                        );
                    });
                }
            }

            if (chunkTasks.length > 0) {
                await this.runWithBoundedConcurrency(chunkTasks, this.extractConcurrency, signal);
            }

            return request.Texts.map((text, docIdx) => {
                if (text.trim().length === 0) {
                    return [];
                }
                const flatItems: VerbatimExtractedItem[] = [];
                for (const chunkItems of chunkItemsByDoc[docIdx]) {
                    if (chunkItems) {
                        flatItems.push(...chunkItems);
                    }
                }
                return this.anchorExtractedItemsOrThrow(text, flatItems, docIdx);
            });
        });
    }

    public async HealthCheck(): Promise<boolean> {
        try {
            if (this.logprobLLM) {
                this.AssertDataResidencyAllowed(this.buildLogprobResidencyDescriptor());
                return true;
            }
            await this.resolveAuthorizedManagedPrompt(this.verifyPromptName);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Builds the residency descriptor for `this.logprobLLM` strictly from the actual `BaseLLM`
     * driver class so a caller-supplied `ResidencyTarget.DriverClass` or `ExplicitTrustTier` can
     * never disguise a cloud LLM driver as `'Local'`.
     */
    private buildLogprobResidencyDescriptor(): PIIModelResidencyDescriptor {
        const driverClass = this.logprobLLM?.constructor?.name ?? '';
        const driverTier = ClassifyVendorTrustTier({ DriverClass: driverClass });
        const target = this.residencyTarget;
        return {
            DriverClass: driverClass,
            ModelName: this.logprobModelName,
            // Only preserve VPC/BAA attestations when they do not falsely downgrade a known cloud driver to Local
            IsVPCPrivate: driverTier !== 'Local' ? target?.IsVPCPrivate : undefined,
            HasBAA: driverTier !== 'Local' ? target?.HasBAA : undefined,
        };
    }

    /**
     * Finds the managed prompt and verifies that at least one actual candidate model/vendor/driver
     * route satisfies `allowedTrustTiers` (never trusting a caller-declared `ResidencyTarget` to
     * bypass bound cloud routes).
     */
    private async resolveAuthorizedManagedPrompt(promptName: string): Promise<{
        Prompt: MJAIPromptEntityExtended;
        AllowedRoutes: ResolvedPromptModelRoute[];
    }> {
        const prompt = await this.promptAdapter.FindPromptByName(
            promptName,
            this.effectiveContextUser(),
            this.effectiveProvider()
        );
        if (!prompt) {
            // If a caller supplied an explicit disallowed ResidencyTarget and no prompt exists,
            // still surface a residency violation if that target is disallowed.
            if (this.residencyTarget) {
                this.AssertDataResidencyAllowed(this.residencyTarget);
            }
            throw new Error(`Managed prompt '${promptName}' was not found in AIEngine.`);
        }

        const routes = await this.resolvePromptRoutes(prompt);
        if (routes.length > 0) {
            const allowedRoutes = this.FilterAllowedPromptRoutes(prompt.Name, routes);
            return { Prompt: prompt, AllowedRoutes: allowedRoutes };
        }

        // Only when no concrete model/vendor routes exist (e.g., unit test stub prompt with no
        // AIEngine prompt-model rows or ResolvePromptRoutes hook), evaluate ResidencyTarget or fail closed.
        if (this.residencyTarget) {
            this.AssertDataResidencyAllowed(this.residencyTarget);
            return { Prompt: prompt, AllowedRoutes: [] };
        }

        throw new PIIDataResidencyError('Public_Cloud', this.allowedTrustTiers, prompt.Name);
    }

    private async resolvePromptRoutes(prompt: MJAIPromptEntityExtended): Promise<ResolvedPromptModelRoute[]> {
        if (this.promptAdapter.ResolvePromptRoutes) {
            return this.promptAdapter.ResolvePromptRoutes(
                prompt,
                this.effectiveContextUser(),
                this.effectiveProvider()
            );
        }
        return this.resolveRoutesFromAIEngine(prompt);
    }

    private effectiveContextUser(): UserInfo | undefined {
        return piiDecisionCallContextStorage.getStore()?.ContextUser ?? this.contextUser;
    }

    private effectiveProvider(): IMetadataProvider | undefined {
        return piiDecisionCallContextStorage.getStore()?.Provider ?? this.provider;
    }

    /**
     * Resolves concrete candidate `(model, vendor, driverClass)` routes for `prompt` from
     * `AIEngine.Instance` (`PromptModels`, `Models`, `Vendors`, `ModelVendors`).
     */
    private resolveRoutesFromAIEngine(prompt: MJAIPromptEntityExtended): ResolvedPromptModelRoute[] {
        const promptModels = (AIEngine.Instance.PromptModels ?? [])
            .filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID) && (pm.Status === 'Active' || pm.Status === 'Preview'))
            .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));

        if (promptModels.length === 0) {
            return [];
        }

        const modelsByID = IndexByUUID(AIEngine.Instance.Models ?? []);
        const vendorsByID = IndexByUUID(AIEngine.Instance.Vendors ?? []);
        const activeModelVendors = (AIEngine.Instance.ModelVendors ?? []).filter((mv) => mv.Status === 'Active');
        const activeModelVendorsByModelID = GroupByUUID(activeModelVendors, (mv) => mv.ModelID);
        const activeModelVendorsByPair = new Map<string, typeof activeModelVendors>();
        for (const mv of activeModelVendors) {
            const pairKey = `${NormalizeUUID(mv.ModelID)}::${NormalizeUUID(mv.VendorID)}`;
            const existing = activeModelVendorsByPair.get(pairKey);
            if (existing) {
                existing.push(mv);
            } else {
                activeModelVendorsByPair.set(pairKey, [mv]);
            }
        }

        const routes: ResolvedPromptModelRoute[] = [];
        for (const pm of promptModels) {
            const model =
                AIEngine.Instance.ModelsByID?.get(NormalizeUUID(pm.ModelID)) ??
                modelsByID.Get(pm.ModelID);
            const modelName = model?.Name ?? pm.Model ?? pm.ModelID;

            const matchingModelVendors = pm.VendorID
                ? (activeModelVendorsByPair.get(`${NormalizeUUID(pm.ModelID)}::${NormalizeUUID(pm.VendorID)}`) ?? [])
                : (activeModelVendorsByModelID.Get(pm.ModelID) ?? []);

            if (matchingModelVendors.length > 0) {
                for (const mv of matchingModelVendors) {
                    const vendor =
                        AIEngine.Instance.VendorsByID?.get(NormalizeUUID(mv.VendorID)) ??
                        vendorsByID.Get(mv.VendorID);
                    routes.push({
                        ModelID: pm.ModelID,
                        ModelName: modelName,
                        VendorID: mv.VendorID,
                        VendorName: vendor?.Name ?? mv.Vendor ?? pm.Vendor ?? undefined,
                        DriverClass: mv.DriverClass ?? model?.DriverClass ?? undefined,
                        Priority: pm.Priority ?? 0,
                    });
                }
            } else {
                const vendor = pm.VendorID
                    ? AIEngine.Instance.VendorsByID?.get(NormalizeUUID(pm.VendorID)) ??
                      vendorsByID.Get(pm.VendorID)
                    : undefined;
                routes.push({
                    ModelID: pm.ModelID,
                    ModelName: modelName,
                    VendorID: pm.VendorID ?? undefined,
                    VendorName: vendor?.Name ?? pm.Vendor ?? undefined,
                    DriverClass: model?.DriverClass ?? undefined,
                    Priority: pm.Priority ?? 0,
                });
            }
        }
        return routes;
    }

    private async verifyCandidatesViaLogprobs(
        candidates: readonly PIICandidateForVerification[],
        signal?: AbortSignal
    ): Promise<PIICandidateVerdict[]> {
        const llm = this.logprobLLM!;
        const verdicts: PIICandidateVerdict[] = new Array(candidates.length);
        const tasks = candidates.map((candidate, idx) => async (batchSignal: AbortSignal) => {
            if (batchSignal.aborted) {
                throw new Error('PII Stage-2 logprob verification aborted.');
            }
            const safeSnippet = SanitizeStage2Snippet(candidate.SanitizedSnippet);
            const fieldContext = candidate.FieldHint
                ? ` Field name hint: ${SanitizeStage2Snippet(candidate.FieldHint)}.`
                : '';

            const chatResult = await this.runWithPerCallTimeout(
                this.perCallTimeoutMs,
                batchSignal,
                async (callSignal) => {
                    const chatParams = new ChatParams();
                    chatParams.model = this.logprobModelName;
                    chatParams.maxOutputTokens = 1;
                    chatParams.temperature = 0;
                    chatParams.includeLogProbs = true;
                    chatParams.topLogProbs = DEFAULT_SKYFALL_TOP_LOGPROBS;
                    chatParams.cancellationToken = callSignal;
                    chatParams.messages = [
                        { role: ChatMessageRole.system, content: SKYFALL_SYSTEM_PROMPT },
                        {
                            role: ChatMessageRole.user,
                            content: `EntityType: ${candidate.EntityType}.${fieldContext}\nSnippet: ${safeSnippet}\nAnswer yes or no:`,
                        },
                    ];
                    return llm.ChatCompletion(chatParams);
                }
            );
            if (!chatResult.success) {
                throw new Error(chatResult.errorMessage || 'Skyfall logprob verification failed.');
            }

            verdicts[idx] = this.scoreLogprobChoice(candidate.CandidateIndex, chatResult);
        });

        await this.runWithBoundedConcurrency(tasks, this.verifyConcurrency, signal);
        return verdicts;
    }

    private scoreLogprobChoice(
        candidateIndex: number,
        chatResult: Awaited<ReturnType<BaseLLM['ChatCompletion']>>
    ): PIICandidateVerdict {
        const choice = chatResult.data?.choices?.[0];
        const firstToken = choice?.logprobs?.content?.[0];
        const topList = firstToken?.top_logprobs;

        if (Array.isArray(topList) && topList.length > 0) {
            const entries: LogprobTokenEntry[] = topList.map((t) => ({
                Token: t.token,
                LogProb: t.logprob,
            }));
            const decision = ComputeBinaryLogprobDecision(entries);
            return {
                CandidateIndex: candidateIndex,
                IsPII: decision.IsYes,
                Confidence: decision.Probability,
                LogOdds: decision.LogOdds,
                Reason: 'Skyfall logprob decision',
            };
        }

        const rawText = String(choice?.message?.content ?? '').trim().toLowerCase();
        const isYes = rawText.startsWith('y') || rawText === 'true' || rawText === '1';
        return {
            CandidateIndex: candidateIndex,
            IsPII: isYes,
            Confidence: isYes ? 0.85 : 0.15,
            Reason: 'Single-token text fallback (no logprobs returned)',
        };
    }

    private async verifyCandidatesViaManagedPrompt(
        candidates: readonly PIICandidateForVerification[],
        signal?: AbortSignal
    ): Promise<PIICandidateVerdict[]> {
        const { Prompt: prompt, AllowedRoutes: allowedRoutes } =
            await this.resolveAuthorizedManagedPrompt(this.verifyPromptName);

        const batches: PIICandidateForVerification[][] = [];
        for (let offset = 0; offset < candidates.length; offset += this.verifyBatchSize) {
            batches.push(candidates.slice(offset, offset + this.verifyBatchSize));
        }

        const batchVerdicts: PIICandidateVerdict[][] = new Array(batches.length);
        const tasks = batches.map((chunk, batchIdx) => async (batchSignal: AbortSignal) => {
            if (batchSignal.aborted) {
                throw new Error('PII Stage-2 prompt verification aborted.');
            }
            const sanitizedBatch = chunk.map((c) => ({
                i: c.CandidateIndex,
                entityType: c.EntityType,
                stage1Score: c.Stage1Score,
                snippet: SanitizeStage2Snippet(c.SanitizedSnippet),
                ...(c.FieldHint ? { fieldHint: SanitizeStage2Snippet(c.FieldHint) } : {}),
            }));

            const runResult = await this.runWithPerCallTimeout(
                this.perCallTimeoutMs,
                batchSignal,
                async (callSignal) => {
                    const promptParams = this.buildManagedPromptParams(
                        prompt,
                        { candidates: sanitizedBatch },
                        allowedRoutes,
                        callSignal
                    );
                    return this.promptAdapter.ExecutePrompt<unknown>(promptParams);
                }
            );
            if (!runResult.success) {
                throw new Error(runResult.errorMessage || `Prompt '${this.verifyPromptName}' failed.`);
            }

            const parsedItems = this.parseVerifyItems(runResult.result ?? runResult.rawResult);
            const verdicts: PIICandidateVerdict[] = [];
            for (const item of parsedItems) {
                const idx = item.CandidateIndex ?? item.i;
                if (typeof idx !== 'number') {
                    continue;
                }
                const isPII =
                    typeof item.IsPII === 'boolean'
                        ? item.IsPII
                        : item.v === true || item.v === 1;
                const confidence =
                    typeof item.Confidence === 'number'
                        ? item.Confidence
                        : typeof item.c === 'number'
                          ? item.c
                          : isPII
                            ? 0.85
                            : 0.15;
                verdicts.push({
                    CandidateIndex: idx,
                    IsPII: isPII,
                    Confidence: Math.max(0, Math.min(1, confidence)),
                    Reason: item.Reason ?? item.r,
                });
            }
            batchVerdicts[batchIdx] = verdicts;
        });

        await this.runWithBoundedConcurrency(tasks, this.verifyConcurrency, signal);
        return batchVerdicts.flat();
    }

    private async extractSingleChunk(
        chunkText: string,
        request: PIIBatchExtractRequest,
        prompt: MJAIPromptEntityExtended,
        allowedRoutes: readonly ResolvedPromptModelRoute[],
        perCallTimeoutMs: number,
        batchSignal: AbortSignal
    ): Promise<VerbatimExtractedItem[]> {
        if (batchSignal.aborted) {
            throw new Error('PII Stage-2 extraction aborted.');
        }
        const runResult = await this.runWithPerCallTimeout(
            perCallTimeoutMs,
            batchSignal,
            async (callSignal) => {
                const promptParams = this.buildManagedPromptParams(
                    prompt,
                    {
                        text: chunkText,
                        entityTypes: [...request.EntityTypes],
                        language: request.Language ?? 'en',
                        allowList: request.AllowList ? [...request.AllowList] : [],
                        contextWords: request.ContextWords ? [...request.ContextWords] : [],
                    },
                    allowedRoutes,
                    callSignal
                );
                return this.promptAdapter.ExecutePrompt<unknown>(promptParams);
            }
        );
        if (!runResult.success) {
            throw new Error(runResult.errorMessage || `Prompt '${this.extractPromptName}' failed.`);
        }

        const rawItems = this.parseExtractItems(runResult.result ?? runResult.rawResult);
        const extractedItems: VerbatimExtractedItem[] = [];
        for (const raw of rawItems) {
            const entityType = raw.EntityType as PIIEntityType;
            const value = raw.Value!;
            if (!request.EntityTypes.includes(entityType)) {
                continue;
            }
            extractedItems.push({
                EntityType: entityType,
                Value: value,
                Score: raw.Score,
                RecognizerName: this.Name,
            });
        }
        return extractedItems;
    }

    private resolveEffectivePerCallTimeoutMs(requestPerCallTimeoutMs?: number): number {
        if (
            requestPerCallTimeoutMs !== undefined &&
            Number.isFinite(requestPerCallTimeoutMs) &&
            requestPerCallTimeoutMs >= 0
        ) {
            return requestPerCallTimeoutMs;
        }
        return this.perCallTimeoutMs;
    }

    private async runWithBoundedConcurrency(
        tasks: readonly ((batchSignal: AbortSignal) => Promise<void>)[],
        concurrency: number,
        parentSignal?: AbortSignal
    ): Promise<void> {
        if (tasks.length === 0) {
            return;
        }
        if (parentSignal?.aborted) {
            throw new Error('PII Stage-2 operation aborted.');
        }

        const batchController = new AbortController();
        const onParentAbort = (): void => {
            batchController.abort(parentSignal?.reason ?? new Error('PII Stage-2 operation aborted.'));
        };
        if (parentSignal) {
            parentSignal.addEventListener('abort', onParentAbort, { once: true });
        }

        let nextIndex = 0;
        let firstError: unknown;
        let hasError = false;
        const workerCount = Math.min(Math.max(1, concurrency), tasks.length);

        const runWorker = async (): Promise<void> => {
            while (!hasError && !batchController.signal.aborted) {
                const idx = nextIndex++;
                if (idx >= tasks.length) {
                    return;
                }
                try {
                    await tasks[idx](batchController.signal);
                } catch (err) {
                    if (!hasError) {
                        hasError = true;
                        firstError = err;
                        batchController.abort(err);
                    }
                    return;
                }
            }
        };

        try {
            await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
        } finally {
            if (parentSignal) {
                parentSignal.removeEventListener('abort', onParentAbort);
            }
        }

        if (hasError) {
            throw firstError;
        }
        if (parentSignal?.aborted) {
            throw new Error('PII Stage-2 operation aborted.');
        }
    }

    private async runWithPerCallTimeout<T>(
        timeoutMs: number,
        parentSignal: AbortSignal | undefined,
        fn: (callSignal: AbortSignal) => Promise<T>
    ): Promise<T> {
        if (parentSignal?.aborted) {
            throw new Error('PII Stage-2 call aborted.');
        }
        const callController = new AbortController();
        let onParentAbort: (() => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const racers: Array<Promise<T>> = [fn(callController.signal)];
            if (Number.isFinite(timeoutMs) && timeoutMs >= 0) {
                racers.push(
                    new Promise<never>((_resolve, reject) => {
                        timer = setTimeout(() => {
                            const err = new Error(`Stage-2 model call timed out after ${timeoutMs} ms`);
                            callController.abort(err);
                            reject(err);
                        }, timeoutMs);
                    })
                );
            }
            if (parentSignal) {
                racers.push(
                    new Promise<never>((_resolve, reject) => {
                        onParentAbort = (): void => {
                            callController.abort(parentSignal.reason ?? new Error('PII Stage-2 call aborted.'));
                            reject(new Error('PII Stage-2 call aborted.'));
                        };
                        parentSignal.addEventListener('abort', onParentAbort, { once: true });
                    })
                );
            }
            return await Promise.race(racers);
        } finally {
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            if (parentSignal && onParentAbort) {
                parentSignal.removeEventListener('abort', onParentAbort);
            }
        }
    }

    private buildManagedPromptParams(
        prompt: MJAIPromptEntityExtended,
        data: Record<string, unknown>,
        allowedRoutes: readonly ResolvedPromptModelRoute[],
        signal?: AbortSignal
    ): AIPromptParams {
        const promptParams = new AIPromptParams();
        promptParams.prompt = prompt;
        promptParams.contextUser = this.effectiveContextUser();
        const activeProvider = this.effectiveProvider();
        if (activeProvider) {
            promptParams.provider = activeProvider;
        }
        promptParams.cancellationToken = signal;
        promptParams.data = data;
        // Disable HTML escaping so apostrophes, ampersands, quotes, and angle brackets in PII text
        // and JSON payloads render verbatim for exact Stage-2 substring anchoring (F-1).
        promptParams.templateAutoescape = false;
        // Never persist raw input text, candidate snippets, or extracted PII spans into MJ: AI Prompt Runs (F-2).
        promptParams.OmitResultAndMessagesInRunLog = true;
        promptParams.piiPolicy = 'Off';
        promptParams.additionalParameters = {
            [PII_SKIP_EGRESS_PARAM_KEY]: true,
            ...(allowedRoutes.length > 0 ? { [PII_ALLOWED_ROUTES_PARAM_KEY]: allowedRoutes } : {}),
        };
        // On custom adapters that do not use ResidencyFilteredAIPromptRunner, explicitly pin
        // the top allowed route so execution cannot drift onto a disallowed route.
        if (this.usesCustomPromptAdapter && allowedRoutes.length > 0) {
            promptParams.override = {
                modelId: allowedRoutes[0].ModelID,
                ...(allowedRoutes[0].VendorID ? { vendorId: allowedRoutes[0].VendorID } : {}),
            };
        }
        return promptParams;
    }

    private anchorExtractedItemsOrThrow(
        text: string,
        items: readonly VerbatimExtractedItem[],
        docIdx: number
    ): PIISpan[] {
        if (items.length === 0) {
            return [];
        }
        const anchorOptions = {
            CaseInsensitiveFallback: true,
            RequireWordBoundaries: true,
            DefaultRecognizerName: this.Name,
        };
        const spansByKey = new Map<string, PIISpan>();
        const unanchoredTypes = new Set<PIIEntityType>();
        let unanchoredCount = 0;

        for (const item of items) {
            const anchored = AnchorVerbatimSpans(text, [item], anchorOptions);
            if (anchored.length === 0) {
                unanchoredCount++;
                unanchoredTypes.add(item.EntityType);
                continue;
            }
            for (const span of anchored) {
                const key = `${span.Start}:${span.End}:${span.EntityType}`;
                const existing = spansByKey.get(key);
                if (!existing || span.Score > existing.Score) {
                    spansByKey.set(key, span);
                }
            }
        }

        if (unanchoredCount > 0) {
            // Never include raw extracted strings in the error message (may contain near-match PII).
            const typesList = Array.from(unanchoredTypes).join(', ');
            throw new Error(
                `Stage-2 extraction prompt '${this.extractPromptName}' returned ${unanchoredCount} extracted value(s) of requested type(s) [${typesList}] that anchored to zero spans in document ${docIdx}.`
            );
        }

        const merged = Array.from(spansByKey.values());
        merged.sort((a, b) => (a.Start !== b.Start ? a.Start - b.Start : a.End - b.End));
        return merged;
    }

    private chunkText(text: string): string[] {
        if (text.length <= this.extractChunkChars) {
            return [text];
        }
        const chunks: string[] = [];
        const step = Math.max(1, this.extractChunkChars - this.extractOverlapChars);
        for (let start = 0; start < text.length; start += step) {
            chunks.push(text.slice(start, start + this.extractChunkChars));
            if (start + this.extractChunkChars >= text.length) {
                break;
            }
        }
        return chunks;
    }

    private parseVerifyItems(raw: unknown): CompactVerifyItem[] {
        const parsed = this.tryParseJsonPayload(raw);
        if (Array.isArray(parsed)) {
            return parsed as CompactVerifyItem[];
        }
        if (parsed !== null && typeof parsed === 'object') {
            const obj = parsed as Record<string, unknown>;
            if (Array.isArray(obj['verdicts'])) {
                return obj['verdicts'] as CompactVerifyItem[];
            }
            if (Array.isArray(obj['results'])) {
                return obj['results'] as CompactVerifyItem[];
            }
        }
        throw new Error(
            `Stage-2 verification prompt '${this.verifyPromptName}' returned an unparseable or unrecognized payload (expected a JSON array or { verdicts | results } wrapper).`
        );
    }

    /**
     * Strictly parses Stage-2 extraction output (F-1): accepts ONLY a parsed JSON array or a
     * recognized wrapper object (`spans` | `entities` | `items`) whose value is an array, and
     * validates every element. Throws on refusals, empty strings, truncated JSON, unknown
     * wrapper objects, or malformed items so L0 applies FailClosed or marks Stage2Degraded.
     * A literal `[]` (or recognized empty wrapper) stays valid.
     */
    private parseExtractItems(raw: unknown): CompactExtractItem[] {
        const parsed = this.tryParseJsonPayload(raw);
        let items: unknown[] | null = null;
        if (Array.isArray(parsed)) {
            items = parsed;
        } else if (parsed !== null && typeof parsed === 'object') {
            const obj = parsed as Record<string, unknown>;
            if (Array.isArray(obj['spans'])) {
                items = obj['spans'];
            } else if (Array.isArray(obj['entities'])) {
                items = obj['entities'];
            } else if (Array.isArray(obj['items'])) {
                items = obj['items'];
            }
        }
        if (items === null) {
            throw new Error(
                `Stage-2 extraction prompt '${this.extractPromptName}' returned an unparseable or unrecognized payload (expected a JSON array or { spans | entities | items } wrapper).`
            );
        }
        return items.map((item, idx) => this.validateExtractItem(item, idx));
    }

    private validateExtractItem(item: unknown, index: number): CompactExtractItem {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            throw new Error(
                `Stage-2 extraction prompt '${this.extractPromptName}' returned a non-object item at index ${index}.`
            );
        }
        const record = item as Record<string, unknown>;
        const rawType = record['EntityType'] !== undefined ? record['EntityType'] : record['e'];
        const rawValue = record['Value'] !== undefined ? record['Value'] : record['v'];
        const rawScore = record['Score'] !== undefined ? record['Score'] : record['s'];

        if (typeof rawType !== 'string' || rawType.trim().length === 0) {
            throw new Error(
                `Stage-2 extraction prompt '${this.extractPromptName}' returned a malformed item at index ${index}: missing non-empty entity type.`
            );
        }
        if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
            throw new Error(
                `Stage-2 extraction prompt '${this.extractPromptName}' returned a malformed item at index ${index}: missing non-empty verbatim value.`
            );
        }
        if (rawScore !== undefined && (typeof rawScore !== 'number' || !Number.isFinite(rawScore))) {
            throw new Error(
                `Stage-2 extraction prompt '${this.extractPromptName}' returned a malformed item at index ${index}: score must be a finite number.`
            );
        }
        return {
            EntityType: rawType.trim(),
            Value: rawValue.trim(),
            ...(rawScore !== undefined ? { Score: rawScore } : {}),
        };
    }

    private tryParseJsonPayload(raw: unknown): unknown {
        if (typeof raw !== 'string') {
            return raw;
        }
        const trimmed = raw.trim();
        if (trimmed.length === 0) {
            return null;
        }
        try {
            return JSON.parse(trimmed);
        } catch {
            const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
            if (fenced && fenced[1]) {
                try {
                    return JSON.parse(fenced[1].trim());
                } catch {
                    return null;
                }
            }
            return null;
        }
    }

    private assertNotRecursive(): void {
        if (IsInsidePIIDecisionCall()) {
            throw new PIIRecursionGuardError();
        }
    }

    private resolveAllowedTiers(
        allowed?: readonly PIIVendorTrustTier[],
        maxTier?: PIIVendorTrustTier
    ): readonly PIIVendorTrustTier[] {
        if (allowed && allowed.length > 0) {
            return [...allowed];
        }
        if (maxTier) {
            const ceiling = TRUST_TIER_RANK[maxTier];
            return (Object.keys(TRUST_TIER_RANK) as PIIVendorTrustTier[]).filter(
                (t) => TRUST_TIER_RANK[t] <= ceiling
            );
        }
        return ['Local', 'VPC_Private', 'BAA_Cloud'];
    }

    private buildEffectiveAttestedBAAVendors(options: MJPromptPIIDecisionModelOptions): readonly string[] {
        const items: string[] = [];
        const seen = new Set<string>();
        const add = (val: string | undefined): void => {
            const trimmed = val?.trim();
            if (!trimmed) {
                return;
            }
            const lower = trimmed.toLowerCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                items.push(trimmed);
            }
        };
        for (const v of options.AttestedBAAVendors ?? []) {
            add(v);
        }
        if (options.ResidencyTarget?.HasBAA === true) {
            add(options.ResidencyTarget.VendorName);
            add(options.ResidencyTarget.DriverClass);
        }
        return items;
    }

    private createDefaultPromptAdapter(): IPromptExecutionAdapter {
        const allowedTiers = this.allowedTrustTiers;
        const attestedBAAVendors = this.attestedBAAVendors;
        return {
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                const runner = new ResidencyFilteredAIPromptRunner(allowedTiers, attestedBAAVendors);
                return runner.ExecutePrompt<T>(params);
            },
            FindPromptByName: async (
                name: string,
                contextUser?: UserInfo,
                provider?: IMetadataProvider
            ): Promise<MJAIPromptEntityExtended | undefined> => {
                await AIEngine.Instance.Config(false, contextUser, provider);
                const lower = name.trim().toLowerCase();
                return AIEngine.Instance.Prompts.find((p) => p.Name.trim().toLowerCase() === lower);
            },
            ResolvePromptRoutes: async (
                prompt: MJAIPromptEntityExtended,
                contextUser?: UserInfo,
                provider?: IMetadataProvider
            ): Promise<ResolvedPromptModelRoute[]> => {
                await AIEngine.Instance.Config(false, contextUser, provider);
                const runner = new ResidencyFilteredAIPromptRunner(allowedTiers, attestedBAAVendors);
                try {
                    const runnerRoutes = runner.ResolveCandidateRoutes(prompt);
                    if (runnerRoutes.length > 0) {
                        return runnerRoutes;
                    }
                } catch {
                    // Fall back to direct AIEngine prompt-model lookup when model-type catalog is partial
                }
                return this.resolveRoutesFromAIEngine(prompt);
            },
        };
    }
}
