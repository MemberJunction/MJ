/**
 * @fileoverview OpenAI chat-judge re-ranker (P2D.4).
 *
 * **Decision (2026-04-28):** OpenAI does not publish a first-party reranker endpoint.
 * Their offerings are completions, chat, embeddings, and moderation — there is no
 * dedicated `/rerank`. This implementation uses the documented fallback from the plan:
 * a small chat-completion-based "judge" that scores each candidate's relevance to the
 * query and returns the new ordering. Re-evaluate this decision when OpenAI ships a
 * first-party reranker — the canonical plan calls out swapping in the first-party
 * endpoint as soon as it exists.
 *
 * **Prompt Governance.** Executes the `Search OpenAI Rerank Judge` record from
 * `MJ: AI Prompts` (`metadata/prompts/.search-openai-rerank-judge-prompt.json`) through
 * `AIPromptRunner`, passing the query and numbered candidate documents as the user
 * message while keeping the judge instructions in the governed system template.
 *
 * **Cost.** Reports the provider-billed cost returned by `AIPromptRunner` (in USD,
 * converted to cents) when present, falling back to `promptTokens`/`completionTokens`
 * multiplied by the model's `gpt-4o-mini` / `gpt-4o` / `gpt-4.1*` rate card.
 *
 * **API key.** `GetAIAPIKey('OpenAILLM')` —
 * `AI_VENDOR_API_KEY__OPENAILLM` or any registered `AIAPIKeys` subclass.
 *
 * @module @memberjunction/search-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { LogError, UserInfo } from '@memberjunction/core';
import {
    BaseReranker as AIBaseReranker,
    RerankParams,
    RerankResult,
    GetAIAPIKey,
} from '@memberjunction/ai';
import { AIPromptParams, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import { BaseReRanker } from '../generic/BaseReRanker';
import { SearchResultItem } from '../generic/search.types';

/** Name of the governed `MJ: AI Prompts` record used by {@link OpenAIReRanker}. */
export const OPENAI_RERANK_PROMPT_NAME = 'Search OpenAI Rerank Judge';

/** Category of the governed `MJ: AI Prompts` record used by {@link OpenAIReRanker}. */
export const OPENAI_RERANK_PROMPT_CATEGORY = 'MJ: System';

interface OpenAIScoresPayload {
    scores?: unknown;
}

interface PricePerToken {
    input: number;  // cents per token
    output: number; // cents per token
}

interface OpenAIScopeRerankerOptions {
    apiKey: string;
    modelName: string;
    promptEntity: MJAIPromptEntityExtended;
    contextUser: UserInfo;
    overrideModelId?: string;
}

class OpenAIScopeAIReranker extends AIBaseReranker {
    /** Last call's prompt tokens, populated by `doRerank`. */
    public LastPromptTokens = 0;

    /** @deprecated Use {@link LastPromptTokens}. */
    public get lastPromptTokens() {
        return this.LastPromptTokens;
    }
    /** @deprecated Use {@link LastPromptTokens}. */
    public set lastPromptTokens(value) {
        this.LastPromptTokens = value;
    }

    /** Last call's completion tokens, populated by `doRerank`. */
    public LastCompletionTokens = 0;

    /** @deprecated Use {@link LastCompletionTokens}. */
    public get lastCompletionTokens() {
        return this.LastCompletionTokens;
    }
    /** @deprecated Use {@link LastCompletionTokens}. */
    public set lastCompletionTokens(value) {
        this.LastCompletionTokens = value;
    }

    /** Provider-reported cost in cents (when reported in USD), or `null`. */
    public LastCostCents: number | null = null;

    private readonly promptEntity: MJAIPromptEntityExtended;
    private readonly contextUser: UserInfo;
    private readonly overrideModelId?: string;

    constructor(options: OpenAIScopeRerankerOptions) {
        super(options.apiKey, options.modelName);
        this.promptEntity = options.promptEntity;
        this.contextUser = options.contextUser;
        this.overrideModelId = options.overrideModelId;
    }

    protected async doRerank(params: RerankParams): Promise<RerankResult[]> {
        this.LastPromptTokens = 0;
        this.LastCompletionTokens = 0;
        this.LastCostCents = null;

        const docList = params.documents
            .map((d, i) => `[${i}] ${d.text}`)
            .join('\n');
        const userPrompt = `Query:\n${params.query}\n\nDocuments:\n${docList}`;

        const promptParams = new AIPromptParams();
        promptParams.prompt = this.promptEntity;
        promptParams.contextUser = this.contextUser;
        promptParams.apiKeys = [{ driverClass: 'OpenAILLM', apiKey: this.apiKey }];
        promptParams.data = { documentCount: params.documents.length };
        promptParams.conversationMessages = [{ role: 'user', content: userPrompt }];
        promptParams.templateMessageRole = 'system';
        promptParams.templateAutoescape = false;
        promptParams.additionalParameters = { temperature: 0 };
        if (this.overrideModelId) {
            promptParams.override = { modelId: this.overrideModelId };
        }

        const runResult = await new AIPromptRunner().ExecutePrompt<OpenAIScoresPayload>(promptParams);
        this.LastPromptTokens = runResult.promptTokens ?? 0;
        this.LastCompletionTokens = runResult.completionTokens ?? 0;
        this.LastCostCents = toUsdCents(runResult.cost, runResult.costCurrency);

        if (!runResult.success) {
            throw new Error(`OpenAI rerank-judge call failed: ${runResult.errorMessage ?? 'unknown error'}`);
        }

        const parsed = parseScoresPayload(runResult.result, runResult.rawResult);
        if (!Array.isArray(parsed.scores)) {
            throw new Error(`OpenAI rerank-judge returned malformed scores: ${runResult.rawResult ?? JSON.stringify(parsed)}`);
        }
        const scores = parsed.scores;
        if (scores.length !== params.documents.length) {
            throw new Error(`OpenAI rerank-judge returned ${scores.length} scores for ${params.documents.length} documents`);
        }

        // Build (doc, score) pairs, sort descending by score, optionally slice topK.
        const pairs = params.documents.map((d, i) => ({
            doc: d,
            score: typeof scores[i] === 'number' ? scores[i] : 0,
        }));
        pairs.sort((a, b) => b.score - a.score);
        const topK = params.topK ?? pairs.length;
        return pairs.slice(0, topK).map((p, idx) => ({
            id: p.doc.id,
            relevanceScore: p.score,
            document: p.doc,
            rank: idx,
        }));
    }
}

/** Converts a USD provider cost into cents, returning `null` if unset or non-USD. */
function toUsdCents(cost: number | undefined, currency: string | undefined): number | null {
    if (typeof cost !== 'number' || !Number.isFinite(cost)) {
        return null;
    }
    return !currency || currency.toUpperCase() === 'USD' ? cost * 100 : null;
}

/** Reads the `{ scores: [...] }` payload from either the parsed `result` or `rawResult` JSON text. */
function parseScoresPayload(
    parsedResult: OpenAIScoresPayload | undefined,
    rawResult: string | undefined,
): OpenAIScoresPayload {
    if (parsedResult && typeof parsedResult === 'object' && !Array.isArray(parsedResult)) {
        return parsedResult;
    }
    const content = rawResult ?? '';
    return JSON.parse(content) as OpenAIScoresPayload;
}

/**
 * Chat-completion-based "judge" reranker. Configure per scope via
 * `SearchScope.ScopeConfig.reRanker.driverClass = 'OpenAIReRanker'`.
 *
 * Override the model via `ScopeConfig.reRanker.config.model`
 * (default: `gpt-4o-mini` — change when a first-party OpenAI rerank endpoint launches).
 */
@RegisterClass(BaseReRanker, 'OpenAIReRanker')
export class OpenAIReRanker extends BaseReRanker {
    /** Pricing in cents-per-token. As of 2026-04. */
    private static readonly PRICING: Record<string, PricePerToken> = {
        'gpt-4o-mini': { input: 0.15 / 1_000_000 * 100, output: 0.60 / 1_000_000 * 100 },
        'gpt-4o':      { input: 2.50 / 1_000_000 * 100, output: 10.00 / 1_000_000 * 100 },
        'gpt-4.1-mini':{ input: 0.40 / 1_000_000 * 100, output: 1.60 / 1_000_000 * 100 },
        'gpt-4.1':     { input: 2.00 / 1_000_000 * 100, output: 8.00 / 1_000_000 * 100 },
    };

    private currentAIReranker: OpenAIScopeAIReranker | null = null;

    public get DriverClass(): string {
        return 'OpenAIReRanker';
    }
    public override get Name(): string {
        return 'OpenAI';
    }
    public override get Version(): string {
        return '1';
    }

    /**
     * Effective limit when the candidate list plus prompt fits in the model's input
     * window. With gpt-4o-mini's 128k input context and ~80 tokens/doc, the practical
     * cap is well above 1000. Returning 1000 to match the other rerankers; the
     * SearchEngine will chunk above this when chunking is implemented.
     */
    public override GetMaxResultCount(): number {
        return 1000;
    }

    /**
     * Pre-call cost estimate. ~80 input tokens/doc + 50 system/query tokens, plus
     * 8 output tokens/doc. Conservative — actual usage tends to be lower.
     */
    public override EstimateCostCents(resultCount: number): number {
        const pricing = OpenAIReRanker.PRICING['gpt-4o-mini'];
        const inputTokens = resultCount * 80 + 50;
        const outputTokens = resultCount * 8;
        return inputTokens * pricing.input + outputTokens * pricing.output;
    }

    protected override getAIReranker(
        _config: Record<string, unknown> | undefined,
        _contextUser: UserInfo,
    ): AIBaseReranker | null {
        return this.currentAIReranker;
    }

    private resolveOverrideModelId(requestedModel: string): string | undefined {
        const needle = requestedModel.trim().toLowerCase();
        if (!needle) return undefined;
        const matched = (AIEngine.Instance.Models ?? []).find(
            (m) =>
                m.IsActive &&
                m.AIModelType?.trim().toLowerCase() === 'llm' &&
                ((m.Name ?? '').trim().toLowerCase() === needle ||
                    (m.APIName ?? '').trim().toLowerCase() === needle),
        );
        return matched?.ID;
    }

    private computeCallCostCents(apiReranker: OpenAIScopeAIReranker, modelName: string): number {
        if (apiReranker.LastCostCents != null) {
            return apiReranker.LastCostCents;
        }
        const pricing = OpenAIReRanker.PRICING[modelName] ?? OpenAIReRanker.PRICING['gpt-4o-mini'];
        return apiReranker.LastPromptTokens * pricing.input
            + apiReranker.LastCompletionTokens * pricing.output;
    }

    private async buildScopeReranker(
        config: Record<string, unknown> | undefined,
        contextUser: UserInfo,
        modelName: string,
    ): Promise<OpenAIScopeAIReranker | null> {
        const apiKey = GetAIAPIKey('OpenAILLM');
        if (!apiKey) {
            LogError('OpenAIReRanker: no API key found for driver "OpenAILLM" — set AI_VENDOR_API_KEY__OPENAILLM or register an AIAPIKeys subclass.');
            return null;
        }

        await AIEngine.Instance.Config(false, contextUser);
        const promptEntity = (AIEngine.Instance.Prompts ?? []).find(
            (p) => p.Name === OPENAI_RERANK_PROMPT_NAME && p.Category === OPENAI_RERANK_PROMPT_CATEGORY,
        );
        if (!promptEntity) {
            LogError(`OpenAIReRanker: governed AI prompt "${OPENAI_RERANK_PROMPT_NAME}" (${OPENAI_RERANK_PROMPT_CATEGORY}) was not found.`);
            return null;
        }

        const requestedModel = typeof config?.['model'] === 'string' ? config['model'].trim() : '';
        const overrideModelId = requestedModel ? this.resolveOverrideModelId(requestedModel) : undefined;
        return new OpenAIScopeAIReranker({
            apiKey,
            modelName,
            promptEntity,
            contextUser,
            overrideModelId,
        });
    }

    public override async ReRank(
        query: string,
        candidates: SearchResultItem[],
        topN: number,
        contextUser: UserInfo,
        config?: Record<string, unknown>,
    ): Promise<SearchResultItem[]> {
        if (topN <= 0 || candidates.length === 0) return [];
        this.currentAIReranker = null;
        const modelName = (config?.['model'] as string | undefined) ?? 'gpt-4o-mini';

        let apiReranker: OpenAIScopeAIReranker | null = null;
        try {
            apiReranker = await this.buildScopeReranker(config, contextUser, modelName);
            if (!apiReranker) return candidates.slice(0, topN);
            this.currentAIReranker = apiReranker;
            return await super.ReRank(query, candidates, topN, contextUser, config);
        } catch (err) {
            LogError(`OpenAIReRanker: failed to execute rerank prompt — ${err instanceof Error ? err.message : String(err)}`);
            return candidates.slice(0, topN);
        } finally {
            if (apiReranker) {
                const cents = this.computeCallCostCents(apiReranker, modelName);
                if (cents > 0) this.reportCost(cents);
            }
            this.currentAIReranker = null;
        }
    }
}

/** Tree-shake prevention helper. */
export function LoadOpenAIReRanker(): void {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _ref = OpenAIReRanker;
}
