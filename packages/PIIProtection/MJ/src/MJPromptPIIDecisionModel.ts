/**
 * `MJPromptPIIDecisionModel` — MJ-backed Stage-2 `IPIIDecisionModel` supporting:
 * 1. Data-Residency Trust Gate: classifies `(model, vendor, driverClass)` into `PIIVendorTrustTier`
 *    (`Local`, `VPC_Private`, `BAA_Cloud`, `Public_Cloud`) and refuses to route raw PII snippets
 *    to disallowed tiers.
 * 2. Skyfall Single-Token Logprob Fast-Path: invokes `BaseLLM.ChatCompletion` with
 *    `maxOutputTokens: 1`, `temperature: 0`, `includeLogProbs: true`, `topLogProbs: 20`, sanitizing
 *    snippets via L0 `SanitizeStage2Snippet` and scoring via L0 `ComputeBinaryLogprobDecision`.
 * 3. Managed Prompt Path: falls back to `AIPromptRunner` executing `"PII Protection - Verify Candidates"`
 *    or `"PII Protection - Extract Unstructured Spans"` (anchoring verbatim strings via L0 `AnchorVerbatimSpans`),
 *    guarded by a strict recursion guard preventing recursive PII egress scrubbing.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { BaseLLM, ChatMessageRole, ChatParams } from '@memberjunction/ai';
import { AIPromptParams, type AIPromptRunResult, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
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

/** Default top-k logprobs requested on the Skyfall single-token verification fast-path. */
export const DEFAULT_SKYFALL_TOP_LOGPROBS = 20; // Matches OpenAI / llama-server max top_logprobs for yes/no mass calibration

/** Default max candidates bundled into a single managed-prompt JSON verification call. */
export const DEFAULT_VERIFY_BATCH_SIZE = 20; // Bounds prompt token count while amortizing LLM round trips

/** Default text chunk length in characters for managed-prompt verbatim span extraction. */
export const DEFAULT_EXTRACT_CHUNK_CHARS = 2_000; // Fits safely inside small/fast model context with high recall

/** Default overlap between adjacent extraction chunks in characters. */
export const DEFAULT_EXTRACT_OVERLAP_CHARS = 200; // Prevents entity splits across chunk boundaries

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

const BAA_VENDOR_TOKENS: readonly string[] = [
    'google',
    'anthropic',
    'openai',
    'azure',
    'aws',
    'amazon',
    'vertex',
];

const TRUST_TIER_RANK: Readonly<Record<PIIVendorTrustTier, number>> = {
    Local: 0,
    VPC_Private: 1,
    BAA_Cloud: 2,
    Public_Cloud: 3,
};

/** Async-local recursion guard preventing PII Stage-2 prompts from triggering recursive PII egress hooks. */
const piiDecisionRecursionStorage = new AsyncLocalStorage<boolean>();

/** Returns `true` when the current async execution context is already inside a PII Stage-2 decision call. */
export function IsInsidePIIDecisionCall(): boolean {
    return piiDecisionRecursionStorage.getStore() === true;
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

/**
 * Classifies a `(model, vendor, driverClass)` descriptor into its `PIIVendorTrustTier`.
 */
export function ClassifyVendorTrustTier(descriptor: PIIModelResidencyDescriptor): PIIVendorTrustTier {
    if (descriptor.ExplicitTrustTier) {
        return descriptor.ExplicitTrustTier;
    }
    const combined = `${descriptor.DriverClass ?? ''} ${descriptor.VendorName ?? ''} ${descriptor.ModelName ?? ''}`
        .trim()
        .toLowerCase();

    if (LOCAL_DRIVER_TOKENS.some((tok) => combined.includes(tok))) {
        return 'Local';
    }
    if (descriptor.IsVPCPrivate || VPC_DRIVER_TOKENS.some((tok) => combined.includes(tok))) {
        return 'VPC_Private';
    }
    if (descriptor.HasBAA || BAA_VENDOR_TOKENS.some((tok) => combined.includes(tok))) {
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
    FindPromptByName(name: string, contextUser?: UserInfo): Promise<MJAIPromptEntityExtended | undefined>;
}

/** Configuration for `MJPromptPIIDecisionModel`. */
export interface MJPromptPIIDecisionModelOptions {
    /** Optional `BaseLLM` instance used for the Skyfall single-token logprob verification fast-path. */
    LogprobLLM?: BaseLLM;
    /** Model name passed in `ChatParams.model` when using `LogprobLLM`. */
    LogprobModelName?: string;
    /** Target model/vendor descriptor for Data-Residency Trust Gate enforcement. */
    ResidencyTarget?: PIIModelResidencyDescriptor;
    /** Explicit allowed trust tiers (default: `['Local', 'VPC_Private', 'BAA_Cloud']`). */
    AllowedTrustTiers?: readonly PIIVendorTrustTier[];
    /** Alternative ceiling tier (e.g. `'Local'` allows only `Local`; `'VPC_Private'` allows `Local` + `VPC_Private`). */
    MaxTrustTier?: PIIVendorTrustTier;
    /** Caller context user forwarded to `AIPromptRunner`. */
    ContextUser?: UserInfo;
    /** Optional metadata provider. */
    Provider?: IMetadataProvider;
    /** Optional prompt runner adapter override (defaults to `AIPromptRunner` + `AIEngine`). */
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
 * MemberJunction Stage-2 `IPIIDecisionModel` with Data-Residency Trust Gate,
 * Skyfall single-token logprob fast-path, managed `AIPromptRunner` fallback, and recursion guard.
 */
export class MJPromptPIIDecisionModel implements IPIIDecisionModel {
    public readonly Name = 'MJPromptPIIDecisionModel';
    public readonly SupportsCandidateVerification = true;
    public readonly SupportsSpanExtraction = true;
    public readonly TrustTier: PIIVendorTrustTier;

    private readonly logprobLLM?: BaseLLM;
    private readonly logprobModelName: string;
    private readonly residencyTarget: PIIModelResidencyDescriptor;
    private readonly allowedTrustTiers: readonly PIIVendorTrustTier[];
    private readonly contextUser?: UserInfo;
    private readonly promptAdapter: IPromptExecutionAdapter;
    private readonly verifyPromptName: string;
    private readonly extractPromptName: string;
    private readonly verifyBatchSize: number;
    private readonly extractChunkChars: number;
    private readonly extractOverlapChars: number;

    constructor(options: MJPromptPIIDecisionModelOptions = {}) {
        this.logprobLLM = options.LogprobLLM;
        this.logprobModelName = options.LogprobModelName ?? options.ResidencyTarget?.ModelName ?? 'gemma-4-e2b';
        this.residencyTarget = options.ResidencyTarget ?? {
            DriverClass: options.LogprobLLM?.constructor?.name,
            ModelName: options.LogprobModelName,
        };
        this.TrustTier = ClassifyVendorTrustTier(this.residencyTarget);
        this.allowedTrustTiers = this.resolveAllowedTiers(options.AllowedTrustTiers, options.MaxTrustTier);
        this.contextUser = options.ContextUser;
        this.promptAdapter = options.PromptAdapter ?? this.createDefaultPromptAdapter();
        this.verifyPromptName = options.VerifyPromptName ?? PII_VERIFY_CANDIDATES_PROMPT_NAME;
        this.extractPromptName = options.ExtractPromptName ?? PII_EXTRACT_SPANS_PROMPT_NAME;
        this.verifyBatchSize = Math.max(1, options.VerifyBatchSize ?? DEFAULT_VERIFY_BATCH_SIZE);
        this.extractChunkChars = Math.max(200, options.ExtractChunkChars ?? DEFAULT_EXTRACT_CHUNK_CHARS);
        this.extractOverlapChars = Math.max(0, Math.min(options.ExtractOverlapChars ?? DEFAULT_EXTRACT_OVERLAP_CHARS, Math.floor(this.extractChunkChars / 2)));
    }

    /** Enforces the Data-Residency Trust Gate before any snippet leaves the process. */
    public AssertDataResidencyAllowed(targetOverride?: PIIModelResidencyDescriptor): void {
        const target = targetOverride ?? this.residencyTarget;
        const tier = ClassifyVendorTrustTier(target);
        if (!this.allowedTrustTiers.includes(tier)) {
            const label = target.ModelName || target.DriverClass || target.VendorName || 'Stage2Model';
            throw new PIIDataResidencyError(tier, this.allowedTrustTiers, label);
        }
    }

    /**
     * Verifies ambiguous Stage-1 candidates via Skyfall single-token logprobs when `LogprobLLM`
     * is configured, falling back to managed prompt `"PII Protection - Verify Candidates"`.
     */
    public async VerifyCandidates(
        candidates: readonly PIICandidateForVerification[],
        signal?: AbortSignal
    ): Promise<PIICandidateVerdict[]> {
        if (candidates.length === 0) {
            return [];
        }
        this.assertNotRecursive();
        this.AssertDataResidencyAllowed();

        return piiDecisionRecursionStorage.run(true, async () => {
            if (this.logprobLLM) {
                return this.verifyCandidatesViaLogprobs(candidates, signal);
            }
            return this.verifyCandidatesViaManagedPrompt(candidates, signal);
        });
    }

    /**
     * Extracts unstructured/semantic PII spans via managed prompt `"PII Protection - Extract Unstructured Spans"`
     * and anchors every returned verbatim value back to exact UTF-16 offsets via L0 `AnchorVerbatimSpans`.
     */
    public async ExtractSpans(
        request: PIIBatchExtractRequest,
        signal?: AbortSignal
    ): Promise<PIISpan[][]> {
        if (request.Texts.length === 0 || request.EntityTypes.length === 0) {
            return request.Texts.map(() => []);
        }
        this.assertNotRecursive();
        this.AssertDataResidencyAllowed();

        return piiDecisionRecursionStorage.run(true, async () => {
            const prompt = await this.promptAdapter.FindPromptByName(this.extractPromptName, this.contextUser);
            if (!prompt) {
                throw new Error(`Managed prompt '${this.extractPromptName}' was not found in AIEngine.`);
            }

            const results: PIISpan[][] = [];
            for (const text of request.Texts) {
                if (signal?.aborted) {
                    throw new Error('PII Stage-2 extraction aborted.');
                }
                const docSpans = await this.extractSingleDocument(text, request, prompt, signal);
                results.push(docSpans);
            }
            return results;
        });
    }

    public async HealthCheck(): Promise<boolean> {
        try {
            this.AssertDataResidencyAllowed();
            if (this.logprobLLM) {
                return true;
            }
            const prompt = await this.promptAdapter.FindPromptByName(this.verifyPromptName, this.contextUser);
            return prompt !== undefined;
        } catch {
            return false;
        }
    }

    private async verifyCandidatesViaLogprobs(
        candidates: readonly PIICandidateForVerification[],
        signal?: AbortSignal
    ): Promise<PIICandidateVerdict[]> {
        const llm = this.logprobLLM!;
        const verdicts: PIICandidateVerdict[] = [];

        for (const candidate of candidates) {
            if (signal?.aborted) {
                throw new Error('PII Stage-2 logprob verification aborted.');
            }
            const safeSnippet = SanitizeStage2Snippet(candidate.SanitizedSnippet);
            const fieldContext = candidate.FieldHint
                ? ` Field name hint: ${SanitizeStage2Snippet(candidate.FieldHint)}.`
                : '';

            const chatParams = new ChatParams();
            chatParams.model = this.logprobModelName;
            chatParams.maxOutputTokens = 1;
            chatParams.temperature = 0;
            chatParams.includeLogProbs = true;
            chatParams.topLogProbs = DEFAULT_SKYFALL_TOP_LOGPROBS;
            chatParams.cancellationToken = signal;
            chatParams.messages = [
                { role: ChatMessageRole.system, content: SKYFALL_SYSTEM_PROMPT },
                {
                    role: ChatMessageRole.user,
                    content: `EntityType: ${candidate.EntityType}.${fieldContext}\nSnippet: ${safeSnippet}\nAnswer yes or no:`,
                },
            ];

            const chatResult = await llm.ChatCompletion(chatParams);
            if (!chatResult.success) {
                throw new Error(chatResult.errorMessage || 'Skyfall logprob verification failed.');
            }

            verdicts.push(this.scoreLogprobChoice(candidate.CandidateIndex, chatResult));
        }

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
        const prompt = await this.promptAdapter.FindPromptByName(this.verifyPromptName, this.contextUser);
        if (!prompt) {
            throw new Error(`Managed prompt '${this.verifyPromptName}' was not found in AIEngine.`);
        }

        const verdicts: PIICandidateVerdict[] = [];
        for (let offset = 0; offset < candidates.length; offset += this.verifyBatchSize) {
            if (signal?.aborted) {
                throw new Error('PII Stage-2 prompt verification aborted.');
            }
            const chunk = candidates.slice(offset, offset + this.verifyBatchSize);
            const sanitizedBatch = chunk.map((c) => ({
                i: c.CandidateIndex,
                entityType: c.EntityType,
                stage1Score: c.Stage1Score,
                snippet: SanitizeStage2Snippet(c.SanitizedSnippet),
                ...(c.FieldHint ? { fieldHint: SanitizeStage2Snippet(c.FieldHint) } : {}),
            }));

            const promptParams = new AIPromptParams();
            promptParams.prompt = prompt;
            promptParams.contextUser = this.contextUser;
            promptParams.cancellationToken = signal;
            promptParams.data = { candidates: sanitizedBatch };
            promptParams.additionalParameters = { [PII_SKIP_EGRESS_PARAM_KEY]: true };

            const runResult = await this.promptAdapter.ExecutePrompt<unknown>(promptParams);
            if (!runResult.success) {
                throw new Error(runResult.errorMessage || `Prompt '${this.verifyPromptName}' failed.`);
            }

            const parsedItems = this.parseVerifyItems(runResult.result ?? runResult.rawResult);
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
        }

        return verdicts;
    }

    private async extractSingleDocument(
        text: string,
        request: PIIBatchExtractRequest,
        prompt: MJAIPromptEntityExtended,
        signal?: AbortSignal
    ): Promise<PIISpan[]> {
        if (text.trim().length === 0) {
            return [];
        }
        const chunks = this.chunkText(text);
        const extractedItems: VerbatimExtractedItem[] = [];

        for (const chunkText of chunks) {
            if (signal?.aborted) {
                throw new Error('PII Stage-2 extraction aborted.');
            }
            const promptParams = new AIPromptParams();
            promptParams.prompt = prompt;
            promptParams.contextUser = this.contextUser;
            promptParams.cancellationToken = signal;
            promptParams.data = {
                text: chunkText,
                entityTypes: [...request.EntityTypes],
                language: request.Language ?? 'en',
                allowList: request.AllowList ? [...request.AllowList] : [],
                contextWords: request.ContextWords ? [...request.ContextWords] : [],
            };
            promptParams.additionalParameters = { [PII_SKIP_EGRESS_PARAM_KEY]: true };

            const runResult = await this.promptAdapter.ExecutePrompt<unknown>(promptParams);
            if (!runResult.success) {
                throw new Error(runResult.errorMessage || `Prompt '${this.extractPromptName}' failed.`);
            }

            const rawItems = this.parseExtractItems(runResult.result ?? runResult.rawResult);
            for (const raw of rawItems) {
                const entityType = (raw.EntityType ?? raw.e)?.trim() as PIIEntityType | undefined;
                const value = (raw.Value ?? raw.v)?.trim();
                const score = raw.Score ?? raw.s;
                if (!entityType || !value) {
                    continue;
                }
                if (!request.EntityTypes.includes(entityType)) {
                    continue;
                }
                extractedItems.push({
                    EntityType: entityType,
                    Value: value,
                    Score: typeof score === 'number' ? score : undefined,
                    RecognizerName: this.Name,
                });
            }
        }

        return AnchorVerbatimSpans(text, extractedItems, {
            CaseInsensitiveFallback: true,
            RequireWordBoundaries: true,
            DefaultRecognizerName: this.Name,
        });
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
        if (parsed && typeof parsed === 'object') {
            const obj = parsed as Record<string, unknown>;
            if (Array.isArray(obj['verdicts'])) {
                return obj['verdicts'] as CompactVerifyItem[];
            }
            if (Array.isArray(obj['results'])) {
                return obj['results'] as CompactVerifyItem[];
            }
        }
        return [];
    }

    private parseExtractItems(raw: unknown): CompactExtractItem[] {
        const parsed = this.tryParseJsonPayload(raw);
        if (Array.isArray(parsed)) {
            return parsed as CompactExtractItem[];
        }
        if (parsed && typeof parsed === 'object') {
            const obj = parsed as Record<string, unknown>;
            if (Array.isArray(obj['spans'])) {
                return obj['spans'] as CompactExtractItem[];
            }
            if (Array.isArray(obj['entities'])) {
                return obj['entities'] as CompactExtractItem[];
            }
            if (Array.isArray(obj['items'])) {
                return obj['items'] as CompactExtractItem[];
            }
        }
        return [];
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
            const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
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

    private createDefaultPromptAdapter(): IPromptExecutionAdapter {
        return {
            ExecutePrompt: async <T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
                const runner = new AIPromptRunner();
                return runner.ExecutePrompt<T>(params);
            },
            FindPromptByName: async (
                name: string,
                contextUser?: UserInfo
            ): Promise<MJAIPromptEntityExtended | undefined> => {
                await AIEngine.Instance.Config(false, contextUser);
                const lower = name.trim().toLowerCase();
                return AIEngine.Instance.Prompts.find((p) => p.Name.trim().toLowerCase() === lower);
            },
        };
    }
}
