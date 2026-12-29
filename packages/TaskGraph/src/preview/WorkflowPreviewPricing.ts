import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import {
    AIDecisionParams,
    AIDecisionRunner,
    AIPromptRunner,
    AIPromptTemplateBlockedError,
    type ModelVendorCandidate,
} from '@memberjunction/ai-prompts';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { ChildPromptParam, type AIPromptParams, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { UUIDsEqual } from '@memberjunction/global';

export const UNKNOWN_PREVIEW_PRICE = 'Unknown price — cannot auto-estimate';

// AIPrompt invokes a model. The template extension and built-in loaders can pull in arbitrary
// additional templates, so reject those references outright, including dynamic ones.
const safePreviewTags = new Set([
    'if', 'elif', 'else', 'endif', 'for', 'endfor', 'set', 'endset', 'block', 'endblock',
    'raw', 'endraw', 'macro', 'endmacro', 'filter', 'endfilter', 'verbatim', 'endverbatim',
]);

/** Check every block opener, including whitespace-trimmed tags and tags in nested control flow.
 * The optional capture lets us reject malformed or unrecognizable names instead of skipping them. */
export function IsPreviewTemplateSafe(text: string): boolean {
    for (const [, tag] of text.matchAll(/{%-?\s*([a-zA-Z_]\w*(?=\s|\(|-?%}))?/g)) {
        if (!tag || !safePreviewTags.has(tag)) return false;
    }
    return true;
}

/** A one-dollar, per-request default bounds a single interactive test, including all loops and children. */
const DEFAULT_MAX_PREVIEW_AI_BUDGET_USD = 1;
/** A shorter preview answer for a chat vendor that publishes no output maximum. Sent as a hard driver cap. */
const DEFAULT_PREVIEW_OUTPUT_TOKENS = 2048;

export class PreviewBudgetError extends Error {}

/** The paid recheck could no longer price the request. Discard the previous estimate. */
export class PreviewPriceUnavailableError extends PreviewBudgetError {
    public constructor() {
        super(UNKNOWN_PREVIEW_PRICE);
    }
}

/** The environment can lower this to zero to disable paid previews entirely. Invalid settings fail closed. */
export function PreviewBudgetCeilingUSD(): number {
    const allowance = Number(process.env.MAX_PREVIEW_AI_BUDGET_USD ?? DEFAULT_MAX_PREVIEW_AI_BUDGET_USD);
    return Number.isFinite(allowance) && allowance >= 0 ? allowance : 0;
}

/** Validate before metadata reads, and again for direct users of the interpreter. */
export function CheckPreviewBudget(budget?: number): void {
    const ceiling = PreviewBudgetCeilingUSD();
    if (budget != null && (!Number.isFinite(budget) || budget < 0 || budget > ceiling)) {
        throw new PreviewBudgetError('Invalid preview budget. Server limit is $' + ceiling + ' per preview.');
    }
}

/**
 * Resolve with the same credential, preference and prompt-model rules as the chat runner.
 * Pin this exact candidate for the subsequent request, including its vendor and effort level.
 */
export class PreviewPromptRunner extends AIPromptRunner {
    private target?: ModelVendorCandidate;

    public Select(params: AIPromptParams): ModelVendorCandidate | null {
        const candidates = super.BuildModelVendorCandidates(params.prompt, undefined, params.configurationId);
        const { Candidate } = this.SelectCandidate(candidates, c =>
            this.HasCredentialsAvailable(c.driverClass, params.prompt.ID, c.model.ID, c.vendorId, params));
        this.target = Candidate ?? undefined;
        return Candidate;
    }

    /** The prompt's virtual TemplateText can be older than the renderer's highest-priority row.
     * Recheck the resolved contents at the final render boundary, including child templates. */
    protected override CanRenderTemplate(template: MJTemplateEntityExtended, selected: MJTemplateContentEntity): boolean {
        return !!selected.TemplateText && IsPreviewTemplateSafe(selected.TemplateText) &&
            template.Content.every(row => row === selected || IsPreviewTemplateSafe(row.TemplateText ?? ''));
    }

    protected override BuildModelVendorCandidates(): ModelVendorCandidate[] {
        return this.target ? [this.target] : [];
    }
}

/** Decision selection has a different model type and credential policy. */
export class PreviewDecisionRunner extends AIDecisionRunner {
    private target?: ModelVendorCandidate;

    public Select(params: AIPromptParams): ModelVendorCandidate | null {
        const candidates = super.BuildModelVendorCandidates(params.prompt, undefined, params.configurationId);
        const { Candidate } = this.SelectCandidate(candidates, c =>
            this.HasCredentialsAvailable(c.driverClass, params.prompt.ID, c.model.ID, c.vendorId, params));
        this.target = Candidate ?? undefined;
        return Candidate;
    }

    protected override BuildModelVendorCandidates(): ModelVendorCandidate[] {
        return this.target ? [this.target] : [];
    }
}

interface PreviewPrice {
    InputUSD: number;
    OutputTokenUSD: number;
    MaxOutputTokens: number;
    CanReduceOutput: boolean;
}

// These drivers pass the requested cap through unchanged. For other drivers (including typed
// decisions), only allow a call when the entire vendor-declared output maximum is affordable.
const cappedDrivers = new Set([
    'OpenAILLM', 'GeminiLLM', 'VertexLLM', 'GroqLLM', 'AzureLLM', 'CerebrasLLM',
    'OllamaLLM', 'LMStudioLLM', 'InceptionLLM', 'MistralLLM',
]);

/**
 * Count byte tokens in the rendered request, including message framing. Byte-pair tokenizers merge
 * these units. Using the unmerged count reserves an upper bound without sending user data to a
 * vendor token-count endpoint before consent. The ledger is debited by actual billed usage.
 */
function inputTokenBound(rendered: string): number {
    return Buffer.byteLength(rendered, 'utf8');
}

/** Use the cached active *token* tariff and its declared divisor (per thousand, per million, etc.). */
function quote(candidate: ModelVendorCandidate, input: string, decision?: AIDecisionParams): PreviewPrice | null {
    const engine = AIEngineBase.Instance;
    const { model, vendorId, driverClass } = candidate;
    if (!vendorId || driverClass === 'LLMDecision') return null;
    const vendor = model.ModelVendors.find(v => UUIDsEqual(v.VendorID, vendorId) && v.Status === 'Active' && engine.IsInferenceProvider(v));
    if (!vendor) return null;
    if (decision) {
        const limit = AIEngine.Instance.GetEffectiveModelConfiguration(model.ID, vendor.ID)?.Decision?.MaxQuestionsPerCall;
        // The typed runner splits such requests and bills each chunk separately.
        if (limit && limit > 0 && Object.keys(decision.Questions).length > limit) return null;
    }
    const tariff = engine.GetActiveModelCost(model.ID, vendorId, 'Realtime', 'Tokens');
    if (!tariff || tariff.Currency !== 'USD' || tariff.InputPricePerUnit == null || tariff.OutputPricePerUnit == null) return null;
    const unit = engine.GetPriceCalculator(tariff);
    if (!unit || unit.UnitKind !== 'Tokens' || !Number.isFinite(unit.UnitsPerBillingUnit) || unit.UnitsPerBillingUnit <= 0) return null;
    // Some providers charge a premium for writing a prefix to the cache. Reserve the highest rate.
    const inputRate = Math.max(tariff.InputPricePerUnit, tariff.CacheWritePricePerUnit ?? 0, tariff.CacheReadPricePerUnit ?? 0);
    const InputUSD = inputTokenBound(input) * inputRate / unit.UnitsPerBillingUnit;
    const OutputTokenUSD = tariff.OutputPricePerUnit / unit.UnitsPerBillingUnit;
    const CanReduceOutput = !decision && cappedDrivers.has(driverClass);
    // Input-only decision models answer with probabilities, so they have no generated-token ceiling.
    const MaxOutputTokens = decision && OutputTokenUSD === 0
        ? 0
        : vendor.MaxOutputTokens ?? (CanReduceOutput ? DEFAULT_PREVIEW_OUTPUT_TOKENS : 0);
    if (![InputUSD, OutputTokenUSD].every(n => Number.isFinite(n) && n >= 0)) return null;
    if (!Number.isSafeInteger(MaxOutputTokens) || MaxOutputTokens < 0 || (!MaxOutputTokens && !(decision && OutputTokenUSD === 0))) return null;
    return { InputUSD, OutputTokenUSD, MaxOutputTokens, CanReduceOutput };
}

/** The model receives at most the whole tokens that fit after paying for this iteration's actual input. */
function outputLimit(price: PreviewPrice, remaining: number): number {
    const { InputUSD, OutputTokenUSD, MaxOutputTokens, CanReduceOutput } = price;
    const available = remaining - InputUSD;
    if (!Number.isFinite(available) || available < 0) throw new PreviewBudgetError('Preview budget cannot cover this AI input.');
    if (remaining >= InputUSD + OutputTokenUSD * MaxOutputTokens) return MaxOutputTokens;
    const limit = Math.floor(available / OutputTokenUSD);
    if (limit < 1 || !CanReduceOutput) throw new PreviewBudgetError('Preview budget cannot cover this AI output.');
    return limit;
}

/** Never save these request-local prompt settings. One preview step authorizes one priced call. */
export function ConfigurePreviewPrompt(prompt: MJAIPromptEntityExtended): void {
    prompt.ParallelizationMode = 'None';
    prompt.FailoverStrategy = 'None';
    prompt.MaxRetries = 0;
}

/** Render once and supply the exact priced text to the execution phase. */
async function render(runner: PreviewPromptRunner, params: AIPromptParams): Promise<string | null> {
    let content: string;
    try {
        const { renderedTemplates } = await runner.RenderChildPromptTemplates([new ChildPromptParam(params, 'preview')], params);
        content = renderedTemplates.preview;
    } catch (error) {
        if (error instanceof AIPromptTemplateBlockedError) return null;
        throw error;
    }
    if (!content) return null;
    params.systemPromptOverride = content;
    params.conversationMessages = [{ role: 'user', content: 'Please proceed with the above instructions.' }];
    return JSON.stringify({
        messages: [{ role: 'system', content }, ...params.conversationMessages],
        prefill: params.prompt.AssistantPrefill,
        format: params.prompt.ModelSpecificResponseFormat,
    });
}

export type PreviewAIRequest =
    | { Kind: 'Prompt'; Runner: PreviewPromptRunner; Params: AIPromptParams }
    | { Kind: 'Decision'; Runner: PreviewDecisionRunner; Params: AIDecisionParams };

/** Resolve and render without making a model call. A paid run repeats this against the current input. */
export async function PricePreviewRequest(request: PreviewAIRequest, remaining?: number): Promise<number | null> {
    const { Kind, Runner, Params } = request;
    if (!IsPreviewTemplateSafe(Params.prompt.TemplateText ?? '')) return null;
    // A decision without explicit state would fall back to its own unpriced template renderer.
    if (Kind === 'Decision' && Params.State == null) return null;
    await AIEngine.Instance.Config(false, Params.contextUser, Params.provider);
    Runner.Provider = Params.provider;
    const candidate = Runner.Select(Params);
    if (!candidate) return null;
    const input = Kind === 'Prompt'
        ? await render(Runner, Params)
        : JSON.stringify({ State: Params.State, Questions: Params.Questions });
    if (input == null) return null;
    const price = quote(candidate, input, Kind === 'Decision' ? Params : undefined);
    if (!price) return null;
    if (remaining != null) {
        Params.override = { modelId: candidate.model.ID, vendorId: candidate.vendorId };
        const maxOutputTokens = outputLimit(price, remaining);
        if (maxOutputTokens > 0) Params.additionalParameters = { maxOutputTokens };
    }
    return price.InputUSD + price.OutputTokenUSD * price.MaxOutputTokens;
}
