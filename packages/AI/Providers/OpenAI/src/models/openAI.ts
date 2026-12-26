import { BaseLLM, ChatMessage, ChatMessageRole, ChatParams, ChatResult, ClassifyParams, ClassifyResult, GetUserMessageFromChatParams, ModelUsage, SummarizeParams, SummarizeResult, StreamingChatCallbacks, ErrorAnalyzer, FileCapabilities, ChatToolCall, getToolResultBlocks, CHAT_FINISH_REASON_TOOL_CALLS,
    CHAT_FINISH_REASON_MALFORMED_TOOL_CALL, type OpenAICompatibleToolCallReadout, type ThinkingTagFormat } from "@memberjunction/ai";
import { OpenAI } from "openai";
import { RegisterClass, ToJSONSafe } from '@memberjunction/global';
import { ChatCompletionAssistantMessageParam, ChatCompletionContentPart, ChatCompletionMessageFunctionToolCall, ChatCompletionMessageParam, ChatCompletionMessageToolCall, ChatCompletionSystemMessageParam, ChatCompletionTool, ChatCompletionUserMessageParam } from "openai/resources";

/**
 * OpenAI implementation of the BaseLLM class
 */
/**
 * The `reasoning_effort` values OpenAI accepts, in ascending order.
 *
 * Confirmed against the live API rather than taken from docs: the provider's rejection
 * message for an unsupported value enumerates this exact set. `xhigh` and `none` sit outside MJ's
 * numeric 1-100 effort scale by design — see {@link OpenAILLM.getReasoningLevel}.
 */
export const OPENAI_REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh'] as const;
export type OpenAIReasoningEffort = (typeof OPENAI_REASONING_EFFORTS)[number];

const ESTIMATED_CHARS_PER_TOKEN = 4; // Standard ~4 chars/token approximation when a provider omits usage

/** The fields {@link OpenAILLM} reads to decide whether to leave `temperature` out of a request body. */
interface TemperatureCarryingRequest {
    /** Optional only because the Responses API's request type declares it so; every request this driver builds sets it. */
    model?: string;
    temperature?: number | null;
    /** Chat Completions' reasoning effort. Some models accept a temperature only at effort `none`. */
    reasoning_effort?: string | null;
    /** The Responses API's form of the same setting. */
    reasoning?: { effort?: string | null } | null;
}

interface OpenAIUsageTokenDetails {
    cached_tokens?: number;
    reasoning_tokens?: number;
}

interface OpenAIRawUsage {
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
    prompt_tokens_details?: OpenAIUsageTokenDetails | null;
    input_tokens_details?: OpenAIUsageTokenDetails | null;
    completion_tokens_details?: OpenAIUsageTokenDetails | null;
    output_tokens_details?: OpenAIUsageTokenDetails | null;
    cost?: number;
    cost_details?: Record<string, unknown>;
}

interface ParsedOpenAIUsage {
    rawPromptTokens: number;
    completionTokens: number;
    cacheReadTokens: number;
    thinkingTokens?: number;
    cost?: number;
    costCurrency?: string;
    promptTokensDetails?: OpenAIUsageTokenDetails | null;
    completionTokensDetails?: OpenAIUsageTokenDetails | null;
    costDetails?: Record<string, unknown>;
    isEstimated: boolean;
}

interface StreamedUsageSummary {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cacheReadTokens: number;
    thinkingTokens?: number;
    cost?: number;
    costCurrency?: string;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

@RegisterClass(BaseLLM, 'OpenAILLM')
export class OpenAILLM extends BaseLLM {
    private _openAI: OpenAI;

    constructor(apiKey: string, baseURL?: string, additionalClientOptions?: Record<string, unknown>) {
        super(apiKey);

        // now create the OpenAI instance
        const params: Record<string, unknown> = {
            apiKey,
            ...this.BuildTransportClientOptions(),
            ...(additionalClientOptions ?? {}),
        };
        if (baseURL && baseURL.length > 0) {
            params.baseURL = baseURL; // OpenAI base URL is optional, lots of sub-classes and users might use other providers that are Open AI compatible
        }
        this._openAI = new OpenAI(params);
    }

    /**
     * Read only getter method to get the OpenAI instance
     */
    public get OpenAI(): OpenAI {
        return this._openAI;
    }

    /**
     * OpenAI supports streaming
     */
    public override get SupportsStreaming(): boolean {
        return true;
    }

    /**
     * OpenAI natively supports tool calling (`tools` / `tool_calls` / `tool` role messages).
     *
     * Subclasses targeting OpenAI-compatible gateways inherit this; one whose endpoint does NOT
     * accept a `tools` array should override it back to false.
     */
    public override get SupportsTools(): boolean {
        return true;
    }

    /**
     * OpenAI supports image file inputs natively via vision.
     *
     * Values reflect OpenAI's documented chat-completions vision API hard limits
     * (https://platform.openai.com/docs/guides/images-vision):
     *   - 512 MB total payload per request
     *   - 1500 individual image inputs per request
     *   - Supported formats: PNG, JPEG, WEBP, non-animated GIF
     *
     * Note: the docs specify NO per-image size cap — only the request-level
     * payload ceiling. We therefore set MaxFileSize to the same 512 MB value
     * so this layer never rejects a single file OpenAI would accept; the
     * effective constraint is that the SUM of all files in a request stays
     * under 512 MB, which callers must enforce.
     *
     * These are API-level constraints — consistent across vision-capable chat
     * models (gpt-4o, gpt-4.1, gpt-4-turbo, etc.), not per-model — so returning
     * them from the shared driver is correct. Subclasses/wrappers that target
     * non-standard endpoints (Azure OpenAI with its 50 MB cap, OpenAI-compatible
     * gateways, etc.) should override this method if their limits differ.
     */
    public override GetFileCapabilities(): FileCapabilities | null {
        return {
            SupportedMimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
            MaxFileSize: 512 * 1024 * 1024,
            MaxFilesPerRequest: 1500,
            HasFileAPI: false,
        };
    }

    /**
     * Check if the model supports reasoning via system prompt keywords
     * GPT-OSS models use "Reasoning: low/medium/high" in system prompt
     */
    /**
     * Clamps a reasoning level to the three the GPT-OSS *system prompt* channel understands.
     *
     * That path writes `Reasoning: <level>` into the system message rather than sending an API
     * field, and the harmony format defines only low/medium/high — `Reasoning: xhigh` would be
     * prose the model has never been trained on, which is worse than the nearest real level.
     */
    private clampToSystemPromptLevel(level: OpenAIReasoningEffort): 'low' | 'medium' | 'high' {
        if (level === 'xhigh') return 'high';
        if (level === 'none') return 'low';
        return level;
    }

    private supportsReasoningViaSystemPrompt(modelName: string): boolean {
        const lowerModel = modelName.toLowerCase();
        return lowerModel.includes('gpt-oss') || lowerModel.includes('gptoss');
    }

    /**
     * Returns a new message array with GPT-OSS's `Reasoning: <level>` system directive applied
     * without mutating the caller's `messages` array, message objects, or content-block arrays.
     * Replaces an existing `Reasoning: <level>` line if already present so retries / repeated calls
     * never duplicate the directive.
     */
    private applySystemPromptReasoning(
        messages: ChatMessage[],
        reasoningLevel: 'low' | 'medium' | 'high'
    ): ChatMessage[] {
        const directive = `Reasoning: ${reasoningLevel}`;
        const existingDirectivePattern = /(^|\n)Reasoning:\s*(?:low|medium|high)\b/i;
        const systemIndex = messages.findIndex(m => m.role === 'system');

        if (systemIndex === -1) {
            return [{ role: ChatMessageRole.system, content: directive }, ...messages];
        }

        const systemMsg = messages[systemIndex];
        let updatedContent: ChatMessage['content'];

        if (typeof systemMsg.content === 'string') {
            if (existingDirectivePattern.test(systemMsg.content)) {
                updatedContent = systemMsg.content.replace(existingDirectivePattern, (_match, prefix: string) => `${prefix}${directive}`);
            } else {
                updatedContent = systemMsg.content.length > 0
                    ? `${systemMsg.content}\n\n${directive}`
                    : directive;
            }
        } else if (Array.isArray(systemMsg.content)) {
            let replaced = false;
            const copiedBlocks = systemMsg.content.map(block => {
                if (!replaced && block.type === 'text' && typeof block.content === 'string' && existingDirectivePattern.test(block.content)) {
                    replaced = true;
                    return {
                        ...block,
                        content: block.content.replace(existingDirectivePattern, (_match, prefix: string) => `${prefix}${directive}`),
                    };
                }
                return block;
            });
            updatedContent = replaced
                ? copiedBlocks
                : [...copiedBlocks, { type: 'text' as const, content: directive }];
        } else {
            updatedContent = directive;
        }

        return messages.map((m, idx) => (idx === systemIndex ? { ...m, content: updatedContent } : m));
    }

    /**
     * Converts MJ's effort level to an OpenAI `reasoning_effort` value.
     *
     * Two input forms, deliberately not unified. **Numeric** 1-100 is MJ's cross-provider scale and
     * its three bands are replicated in the Groq and Cerebras drivers, so the bucket boundaries are
     * a shared convention and are left exactly as they were — re-banding them here would silently
     * reclassify every documented `effortLevel: 85` and mean something different per provider.
     * **Named** values pass through to the API instead, which is the only way to reach the two
     * levels that have no place on a 1-100 scale: `'xhigh'` above the top band and `'none'` below
     * the bottom one. Verified against the provider — OpenAI's own rejection message for
     * an unsupported value enumerates exactly `none, low, medium, high, xhigh`.
     */
    private getReasoningLevel(effortLevel: string): OpenAIReasoningEffort {
        const numValue = Number.parseInt(effortLevel);
        if (isNaN(numValue)) {
            const raw = effortLevel.trim().toLowerCase();
            // Mirror of the Anthropic mapping: `effortLevel` is not scoped per vendor, so failover
            // or model selection can deliver Anthropic's `max` here. It means the same thing as
            // `xhigh` — normalize rather than throwing on the other vendor's word for the top band.
            const level = raw === 'max' ? 'xhigh' : raw;
            if (OPENAI_REASONING_EFFORTS.includes(level as OpenAIReasoningEffort)) {
                return level as OpenAIReasoningEffort;
            }
            throw new Error(`Invalid effortLevel: ${effortLevel} (expected 1-100 or one of ${OPENAI_REASONING_EFFORTS.join(', ')})`);
        }
        // Map numeric values to levels
        if (numValue <= 33) return 'low';
        if (numValue <= 66) return 'medium';
        return 'high';
    }

    /**
     * Whether this OpenAI-compatible provider supports `top_k` sampling (via `getProviderRequestExtras`).
     * Standard OpenAI does not; compatible gateways such as Fireworks override this to `true`.
     */
    protected get SupportsTopK(): boolean {
        return false;
    }

    /**
     * Whether this OpenAI-compatible provider supports combining `response_format` with native
     * `tools` declarations in the same request. Standard OpenAI accepts both; multi-backend
     * routers such as OpenRouter override this to `false` because upstream providers (Gemini,
     * Groq, Kimi, MiniMax, etc.) reject the combination with HTTP 400.
     */
    protected get SupportsResponseFormatWithTools(): boolean {
        return true;
    }

    /**
     * Whether this endpoint implements OpenAI's `/v1/responses` API. Standard OpenAI does;
     * subclasses targeting OpenAI-compatible gateways (OpenRouter, Groq, Fireworks, Cerebras, etc.)
     * default to `false` unless they opt in.
     */
    protected get SupportsResponsesAPI(): boolean {
        return this.constructor === OpenAILLM;
    }

    /**
     * Applies `response_format` to an outgoing OpenAI-compatible request, omitting it when the
     * request declares tools and {@link SupportsResponseFormatWithTools} is `false`.
     */
    protected applyResponseFormat(
        request: OpenAI.Chat.Completions.ChatCompletionCreateParams,
        params: ChatParams
    ): void {
        const format = params.responseFormat;
        if (format !== 'JSON' && format !== 'ModelSpecific') {
            return;
        }
        const hasTools = (request as unknown as Record<string, unknown>).tools !== undefined
            || (params.tools != null && params.tools.length > 0);
        if (hasTools && !this.SupportsResponseFormatWithTools) {
            console.warn(
                `${this.constructor.name}: dropping response_format ('${format}') from the request to ` +
                `'${params.model}' because it declares tools — upstream models reject combining ` +
                `response_format with tools.`
            );
            return;
        }
        request.response_format = format === 'JSON'
            ? { type: 'json_object' }
            : params.modelSpecificResponseFormat;
    }

    /**
     * OpenAI supports thinking extraction using `<thinking>...</thinking>` tags (plus native
     * `reasoning_content` / `reasoning` delta fields on o1/o3/reasoning models).
     */
    protected override supportsThinkingModels(): boolean {
        return true;
    }

    protected override getThinkingTagFormat(): ThinkingTagFormat {
        return { open: '<thinking>', close: '</thinking>' };
    }

    /**
     * Extra request-body params merged into BOTH the streaming and non-streaming ChatCompletion
     * requests, beyond the standard OpenAI schema. Default is none. Subclasses targeting
     * OpenAI-compatible gateways override this to opt into provider extensions the OpenAI SDK
     * passes through verbatim — e.g. OpenRouter returns `usage.cost` / `usage.cost_details` only
     * when `usage: { include: true }` is sent on the request.
     */
    protected getProviderRequestExtras(params: ChatParams): Record<string, unknown> {
        return {};
    }

    /**
     * Per-request options handed to the OpenAI SDK as the SECOND argument of
     * `chat.completions.create(body, options)` — distinct from the request BODY.
     *
     * The only option we set today is `signal`, which carries `ChatParams.cancellationToken`
     * down to the SDK's `fetch` call so an abort (caller cancellation or an AIPromptRunner
     * timeout) actually tears down the HTTP socket instead of merely abandoning the promise.
     * This is honored on BOTH the streaming and non-streaming paths.
     *
     * The SDK's own retry loop checks `options.signal.aborted` before every attempt and throws
     * `APIUserAbortError` rather than retrying, so a cancelled request stays cancelled.
     *
     * Returned as a structural literal (rather than the SDK's `RequestOptions`, which is not
     * exported from the package root) — every field of `RequestOptions` is optional, so this is
     * assignable to it.
     */
    protected buildRequestOptions(params: ChatParams): { signal?: AbortSignal } {
        return params.cancellationToken ? { signal: params.cancellationToken } : {};
    }

    /**
     * Implementation of non-streaming chat completion for OpenAI
     */
    protected async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        const startTime = new Date();
        const modelKey = this.toolsWithoutReasoningKey(params.model);
        const hasTools = params.tools != null && params.tools.length > 0;

        // Models already learned to require /v1/responses (either Responses-only models or
        // reasoning-only models that reject both tools+reasoning and reasoning_effort:'none' on
        // Chat Completions) go straight there without repeating failed Chat Completions round trips.
        if (
            this.SupportsResponsesAPI
            && (
                OpenAILLM.responsesOnlyModels.has(modelKey)
                || (hasTools && OpenAILLM.toolsRequireResponsesModels.has(modelKey))
            )
        ) {
            return this.executeResponsesChatCompletion(params, startTime);
        }

        let messages = params.messages;

        // Handle reasoning for GPT-OSS models via system prompt
        const supportsReasoningInSystemPrompt = this.supportsReasoningViaSystemPrompt(params.model);

        if (params.effortLevel && supportsReasoningInSystemPrompt) {
            const reasoningLevel = this.clampToSystemPromptLevel(this.getReasoningLevel(params.effortLevel));
            messages = this.applySystemPromptReasoning(messages, reasoningLevel);
        }

        const formattedMessages = this.ConvertMJToOpenAIChatMessages(messages);

        const openAIParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
            model: params.model,
            messages: formattedMessages,
            temperature: params.temperature,
            max_completion_tokens: params.maxOutputTokens,
            logprobs: params.includeLogProbs === true ? true : false,
            top_logprobs: params.includeLogProbs && params.topLogProbs ? params.topLogProbs : undefined,
        };

        // Native tool calling (§5.1) — ephemeral per-call declarations, mapped straight through.
        this.applyToolParams(openAIParams, params);

        //Reasoning effort level has been provided and it wasn't handled via system prompt
        if (params.effortLevel && !supportsReasoningInSystemPrompt) {
            const reasoningLevel = this.getReasoningLevel(params.effortLevel);
            openAIParams.reasoning_effort = reasoningLevel;
        }

        // Add sampling and generation parameters
        if (params.topP != null) {
            openAIParams.top_p = params.topP;
        }
        if (params.frequencyPenalty != null) {
            openAIParams.frequency_penalty = params.frequencyPenalty;
        }
        if (params.presencePenalty != null) {
            openAIParams.presence_penalty = params.presencePenalty;
        }
        if (params.seed != null) {
            openAIParams.seed = params.seed;
        }
        if (params.stopSequences != null && params.stopSequences.length > 0) {
            openAIParams.stop = params.stopSequences;
        }

        // OpenAI doesn't support topK or minP - warn if provided (unless subclass supports topK)
        if (params.topK != null && !this.SupportsTopK) {
            console.warn('OpenAI provider does not support topK parameter, ignoring');
        }
        if (params.minP != null) {
            console.warn('OpenAI provider does not support minP parameter, ignoring');
        }

        this.applyResponseFormat(openAIParams, params);

        // GPT 5 doesn't support a temperature value other than 1. `!= null`, not truthiness: 0 is a value.
        // Other models with the same restriction are learned from their rejection (see sendWithDefaultTemperatureFallback).
        if ((openAIParams.model.toLowerCase() === 'gpt-5') && (openAIParams.temperature != null)) {
            if (openAIParams.temperature !== 1) {
                openAIParams.temperature = 1;
            }
        }

        // Merge any provider-specific extras (e.g. OpenRouter's usage accounting opt-in). The OpenAI
        // SDK forwards unknown body keys unchanged, so this is how compatible gateways are extended.
        Object.assign(openAIParams, this.getProviderRequestExtras(params));

        // The second argument carries the caller's AbortSignal (see buildRequestOptions) so a
        // cancellation/timeout aborts the underlying HTTP request instead of leaking the socket.
        let result: OpenAI.Chat.Completions.ChatCompletion;
        try {
            result = await this.createChatCompletion(openAIParams, params);
        } catch (error) {
            if (this.IsCancellationError(error, params.cancellationToken)) {
                return this.BuildCancelledChatResult(startTime, { error, signal: params.cancellationToken });
            }
            if (this.SupportsResponsesAPI && this.isResponsesEndpointRequiredError(error)) {
                OpenAILLM.responsesOnlyModels.add(modelKey);
                return this.executeResponsesChatCompletion(params, startTime);
            }
            // Reasoning-only models (e.g. gpt-6.3-astra) reject tools+reasoning on Chat Completions
            // AND reject the `reasoning_effort: 'none'` retry. Promote them to /v1/responses so
            // both the tools and the caller's requested reasoning effort are preserved.
            const callerRequestedNone = params.effortLevel?.trim().toLowerCase() === 'none';
            if (this.SupportsResponsesAPI && hasTools && !callerRequestedNone && this.isReasoningNoneUnsupportedError(error)) {
                OpenAILLM.toolsWithoutReasoningModels.delete(modelKey);
                OpenAILLM.toolsRequireResponsesModels.add(modelKey);
                return this.executeResponsesChatCompletion(params, startTime);
            }
            throw error; // all other failures propagate exactly as before
        }
        const endTime = new Date();
        const timeElapsed = endTime.getTime() - startTime.getTime();

        const mappedChoices = (result.choices ?? []).map((c: any) => {
                    // Extract thinking/reasoning content if present
                    let thinking: string | undefined = undefined;
                    let content = c.message.content;
                    
                    // For o1 models, OpenAI may include reasoning in a specific field or format
                    // Check if the message has any reasoning-related data
                    if (c.message.reasoning_content) {
                        thinking = c.message.reasoning_content;
                    } else if (c.message.reasoning) {
                        thinking = c.message.reasoning;
                    }
                    
                    // Some o1 models might include reasoning in the content with special markers
                    // Check for common reasoning patterns in the content itself
                    if (!thinking && content && typeof content === 'string') {
                        // Check for thinking tags similar to Anthropic's format
                        if (content.startsWith('<thinking>') && content.includes('</thinking>')) {
                            const thinkStart = content.indexOf('<thinking>') + '<thinking>'.length;
                            const thinkEnd = content.indexOf('</thinking>');
                            thinking = content.substring(thinkStart, thinkEnd).trim();
                            // Remove thinking content from main content
                            content = content.substring(thinkEnd + '</thinking>'.length).trim();
                        }
                    }
                    
                    const read = this.extractToolCalls(c.message?.tool_calls);
                    const toolCalls = read.Calls;

                    return {
                        message: {
                            role: ChatMessageRole.assistant,
                            content: content,
                            thinking: thinking,
                            toolCalls: toolCalls
                        },
                        // OpenAI already reports 'tool_calls' here; normalize defensively so the
                        // value is consistent even if a compatible endpoint reports something else.
                        finish_reason: toolCalls ? CHAT_FINISH_REASON_TOOL_CALLS : read.Malformed ? CHAT_FINISH_REASON_MALFORMED_TOOL_CALL : c.finish_reason,
                        ...(read.Malformed ? { finishMessage: read.Malformed } : {}),
                        index: c.index,
                        logprobs: c.logprobs // Include logprobs if present
                    }
                });

        // Create ModelUsage normalized to the uniform ModelUsage contract via BaseLLM.BuildNormalizedModelUsage.
        // OpenAI's `prompt_tokens` / `input_tokens` INCLUDE cached tokens (`cached_tokens`).
        const completionText = mappedChoices
            .map(c => this.collectCompletionText(c.message.content, c.message.thinking, c.message.toolCalls))
            .join('');
        const nestedUsage = (result as { response?: { usage?: unknown } }).response?.usage;
        const parsedUsage = this.parseOpenAIUsage(result.usage) ?? this.parseOpenAIUsage(nestedUsage);
        const effectiveUsage = this.resolveEffectiveUsage(parsedUsage, params.messages, completionText);
        const openAICachedTokens = effectiveUsage.cacheReadTokens;
        const usage = this.BuildNormalizedModelUsage({
            rawPromptTokens: effectiveUsage.rawPromptTokens,
            completionTokens: effectiveUsage.completionTokens,
            cacheReadTokens: openAICachedTokens,
            thinkingTokens: effectiveUsage.thinkingTokens,
            cost: effectiveUsage.cost,
            costCurrency: effectiveUsage.costCurrency,
        });
        
        const chatResult: ChatResult = {
            data: {
                choices: mappedChoices,
                usage: usage
            },
            success: !!result,
            statusText: 'success',
            startTime: startTime,
            endTime: endTime,
            timeElapsed: timeElapsed,
            errorMessage: null,
            exception: null
        } as ChatResult;
        
        // Surface cache hit info uniformly (cacheHit driven by cache READ tokens).
        chatResult.cacheInfo = {
            cacheHit: openAICachedTokens > 0,
            cachedTokenCount: openAICachedTokens
        };

        // Add model-specific response details
        const usageDetails: Record<string, unknown> = {
            reasoning_tokens: effectiveUsage.thinkingTokens,
            cached_tokens: openAICachedTokens,
            prompt_tokens_details: effectiveUsage.promptTokensDetails,
            completion_tokens_details: effectiveUsage.completionTokensDetails,
            // Present on OpenAI-compatible gateways that report cost (OpenRouter); undefined for OpenAI.
            cost: effectiveUsage.cost,
            cost_details: effectiveUsage.costDetails,
        };
        if (effectiveUsage.isEstimated) {
            usageDetails.usage_estimated = true;
            usageDetails.usage_source = 'char_estimate';
        }
        chatResult.modelSpecificResponseDetails = {
            provider: 'openai',
            model: result.model,
            systemFingerprint: result.system_fingerprint,
            created: result.created,
            id: result.id,
            object: result.object,
            service_tier: (result as { service_tier?: string }).service_tier,
            ...(effectiveUsage.isEstimated ? { usage_estimated: true } : {}),
            usage_details: usageDetails,
            // Full native provider response (circular-safe) for review/audit. OpenAI-compatible
            // gateways (OpenRouter, Groq, etc.) inherit this, so their raw payloads land here too.
            raw: ToJSONSafe(result)
        };
        
        return chatResult;
    }

    /**
     * The models (per endpoint) that refused function tools while reasoning was on, yet accepted
     * `reasoning_effort: 'none'` on Chat Completions. Learned from the provider's own rejection
     * after the `'none'` retry succeeds, so a later request goes out right the first time.
     * Process-wide because the prompt runner creates a new driver instance for every call.
     */
    private static readonly toolsWithoutReasoningModels = new Set<string>();

    /**
     * The models (per endpoint) whose tool-calling turns must use OpenAI's `/v1/responses` API
     * because `/v1/chat/completions` rejects function tools while reasoning is on AND the model
     * rejects `reasoning_effort: 'none'` (e.g. `gpt-6.3-astra`). Learned from the provider's own
     * rejections so subsequent tool-calling turns go straight to `/v1/responses` with reasoning intact.
     */
    private static readonly toolsRequireResponsesModels = new Set<string>();

    /**
     * The models (per endpoint) that only support `/v1/responses` and reject `/v1/chat/completions`
     * outright, even without tools.
     */
    private static readonly responsesOnlyModels = new Set<string>();

    /**
     * The model + reasoning-effort pairs (per endpoint) that accept only the default temperature and
     * reject any other value, e.g. `400 Unsupported value: 'temperature' does not support 0 with this
     * model. Only the default (1) value is supported.` Keyed by effort as well as model because some
     * models (gpt-5.2, gpt-5.4) accept a temperature at effort `none` and refuse it at any other
     * effort, so one high-effort refusal must not drop the temperature from that model's `none`
     * calls. Learned from the provider's own rejection, like the sets above, so no model name is
     * listed in code. Keys come from {@link defaultTemperatureKey}.
     */
    private static readonly defaultTemperatureOnlyModels = new Set<string>();

    /** The memo key for {@link defaultTemperatureOnlyModels}: endpoint, model and the reasoning effort the request sends. */
    private defaultTemperatureKey(request: TemperatureCarryingRequest): string {
        const effort = request.reasoning_effort ?? request.reasoning?.effort ?? '';
        return `${this.toolsWithoutReasoningKey(request.model ?? '')}|${effort}`;
    }

    /**
     * Sends one request, leaving `temperature` out when its model, at the effort it sends, is known to
     * accept only the default. When the provider refuses the caller's temperature for that reason,
     * the request is resent once without it, and the pair is remembered in
     * {@link defaultTemperatureOnlyModels} only if that retry succeeds. Wraps each request actually
     * sent — including the tools fallback's `none` resend — on the non-streaming, streaming and
     * `/v1/responses` paths, so the effort remembered is the one that went out.
     */
    private async sendWithDefaultTemperatureFallback<TRequest extends TemperatureCarryingRequest, TResult>(
        request: TRequest,
        send: (body: TRequest) => Promise<TResult>
    ): Promise<TResult> {
        const memoKey = this.defaultTemperatureKey(request);
        const first = OpenAILLM.defaultTemperatureOnlyModels.has(memoKey) ? this.withoutTemperature(request) : request;
        try {
            return await send(first);
        } catch (error) {
            if (!this.isDefaultTemperatureOnlyRejection(error, first)) {
                throw error;
            }
            console.warn(
                `OpenAI provider: ${request.model} accepts only its default temperature; ` +
                `resending without the requested temperature ${first.temperature}.`
            );
            const retried = await send(this.withoutTemperature(first));
            OpenAILLM.defaultTemperatureOnlyModels.add(memoKey);
            return retried;
        }
    }

    /** A copy of a request without `temperature`, so the model uses its default. */
    private withoutTemperature<TRequest extends TemperatureCarryingRequest>(request: TRequest): TRequest {
        const copy = { ...request };
        delete copy.temperature;
        return copy;
    }

    /**
     * Whether an error is the provider refusing a non-default temperature — a 400 naming
     * `temperature` as the unsupported value or parameter — for a request that sent one.
     */
    private isDefaultTemperatureOnlyRejection(error: unknown, request: TemperatureCarryingRequest): boolean {
        if (request.temperature == null || !(error instanceof Error)) {
            return false;
        }
        const status = (error as Error & { status?: number }).status;
        if (status !== 400) {
            return false;
        }
        return /only the default \(1\) value is supported/i.test(error.message)
            || /unsupported (?:value|parameter):?\s*['"]?temperature\b/i.test(error.message);
    }

    /**
     * Sends a non-streaming Chat Completions request, turning reasoning off when the model accepts
     * function tools only without it.
     *
     * Some reasoning models (GPT-6 Luna, for one) reject `tools` on Chat Completions unless
     * `reasoning_effort` is `'none'`. Leaving the field out is not enough, because the model reasons
     * by default. The provider's 400 says so in words, which is the signal used here: no model name
     * is listed in code, and a model that later accepts both is never touched. On that rejection the
     * request is resent once with `reasoning_effort: 'none'`, and the model is remembered in
     * {@link toolsWithoutReasoningModels} only if that retry succeeds. If the model also rejects
     * `reasoning_effort: 'none'` (reasoning-only models such as `gpt-6.3-astra`), the caller in
     * {@link nonStreamingChatCompletion} promotes it to {@link toolsRequireResponsesModels} and
     * fulfills the turn via `/v1/responses` with its requested reasoning effort preserved.
     *
     * A model the catalog marks (`LLM.ChatCompletionsToolsRequireNoReasoning`, passed as
     * `ChatParams.toolsRequireNoReasoning`) goes out with reasoning off on its first request.
     */
    protected async createChatCompletion(
        request: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
        params: ChatParams
    ): Promise<OpenAI.Chat.Completions.ChatCompletion> {
        const modelKey = this.toolsWithoutReasoningKey(request.model);
        const first = request.tools?.length
            && (params.toolsRequireNoReasoning === true || OpenAILLM.toolsWithoutReasoningModels.has(modelKey))
            ? this.withReasoningOffForTools(request)
            : request;
        try {
            return await this.sendChatCompletion(first, params);
        } catch (error) {
            if (!this.isToolsWithReasoningRejection(error, first)) {
                throw error;
            }
            const retried = await this.sendChatCompletion(this.withReasoningOffForTools(first), params);
            OpenAILLM.toolsWithoutReasoningModels.add(modelKey);
            return retried;
        }
    }

    /** One non-streaming Chat Completions request, through {@link sendWithDefaultTemperatureFallback}. */
    private sendChatCompletion(
        request: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
        params: ChatParams
    ): Promise<OpenAI.Chat.Completions.ChatCompletion> {
        return this.sendWithDefaultTemperatureFallback(request, body => this.OpenAI.chat.completions.create(body, this.buildRequestOptions(params)));
    }

    /** The memo key for a model: the same model name can mean different models on different endpoints. */
    private toolsWithoutReasoningKey(model: string): string {
        return `${this.OpenAI.baseURL ?? ''}|${model}`;
    }

    /** A copy of a request with `reasoning_effort: 'none'`, warning when that drops an effort the caller asked for. */
    private withReasoningOffForTools(
        request: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming
    ): OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming {
        if (request.reasoning_effort && request.reasoning_effort !== 'none') {
            console.warn(
                `OpenAI provider: ${request.model} accepts function tools on Chat Completions only with reasoning off; ` +
                `sending reasoning_effort 'none' instead of the requested '${request.reasoning_effort}'.`
            );
        }
        return { ...request, reasoning_effort: 'none' };
    }

    /**
     * Whether an error is the provider refusing function tools because reasoning is on — a 400 that
     * names both — for a request that declared tools and did not already turn reasoning off.
     */
    private isToolsWithReasoningRejection(
        error: unknown,
        request: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming
    ): boolean {
        if (!request.tools?.length || request.reasoning_effort === 'none' || !(error instanceof Error)) {
            return false;
        }
        const status = (error as Error & { status?: number }).status;
        return status === 400 && /function tools/i.test(error.message) && /reasoning_effort/i.test(error.message);
    }

    /**
     * Whether an error is OpenAI rejecting `reasoning_effort: 'none'` specifically on a
     * reasoning-only model (e.g. `400 Unsupported value: 'reasoning_effort' does not support 'none'
     * with this model`). Matches `'none'` as the rejected value rather than anywhere in the string,
     * so errors like `'reasoning_effort' does not support 'xhigh' ... Supported values are: 'none',
     * 'low', ...` do not falsely trigger `/v1/responses` promotion.
     */
    private isReasoningNoneUnsupportedError(error: unknown): boolean {
        if (!(error instanceof Error)) {
            return false;
        }
        const status = (error as Error & { status?: number }).status;
        if (status !== 400 || !/reasoning_effort/i.test(error.message)) {
            return false;
        }
        return /does not support ['"]?\bnone\b['"]?/i.test(error.message)
            || /['"]?\bnone\b['"]?\s+is not supported/i.test(error.message)
            || /(?:unsupported|invalid)\s+(?:value(?:\s+for\s+['"]?reasoning_effort['"]?)?|['"]?reasoning_effort['"]?)(?:\s*:\s*|\s+)['"]?\bnone\b['"]?/i.test(error.message)
            || /reasoning_effort['"]?\s+(?:cannot|can not|must not)\s+be\s+['"]?\bnone\b['"]?/i.test(error.message);
    }

    /**
     * Whether an error indicates the model is Responses-API-only and cannot be called on
     * `/v1/chat/completions` (e.g. `This model is only supported in v1/responses`).
     */
    private isResponsesEndpointRequiredError(error: unknown): boolean {
        if (!(error instanceof Error)) {
            return false;
        }
        const status = (error as Error & { status?: number }).status;
        return (status === 400 || status === 404)
            && (/only supported in \/?v1\/responses/i.test(error.message)
                || /not supported in \/?v1\/chat\/completions/i.test(error.message));
    }

    /**
     * Executes a non-streaming completion via OpenAI's `/v1/responses` API and normalizes the
     * response into MemberJunction's {@link ChatResult} / {@link ModelUsage} contract.
     *
     * Key Responses API differences handled explicitly here:
     * 1. Function tools default to `strict: true` on `/v1/responses` (unlike Chat Completions),
     *    which forces constrained decoding to emit optional parameters. We explicitly pass
     *    `strict: false` to preserve Chat Completions JSON-schema semantics.
     * 2. `usage.input_tokens` includes BOTH `cached_tokens` and `cache_write_tokens`; both are
     *    subtracted so `ModelUsage.promptTokens` stays strictly disjoint (uncached input only).
     * 3. Reasoning models reject sampling parameters (`temperature`, `top_p`) on `/v1/responses`,
     *    so they are omitted when reasoning is active or when routed via {@link toolsRequireResponsesModels}.
     * 4. `store: false` keeps turns stateless (matching Chat Completions ZDR semantics).
     */
    protected async executeResponsesChatCompletion(params: ChatParams, startTime: Date): Promise<ChatResult> {
        const input = this.convertMJToResponsesInput(params.messages);
        const reqBody: OpenAI.Responses.ResponseCreateParamsNonStreaming = {
            model: params.model,
            input,
            store: false,
        };

        const tools = this.buildResponsesTools(params);
        if (tools) {
            reqBody.tools = tools;
            const toolChoice = this.buildResponsesToolChoice(params);
            if (toolChoice !== undefined) {
                reqBody.tool_choice = toolChoice;
            }
            if (params.parallelToolCalls !== undefined) {
                reqBody.parallel_tool_calls = params.parallelToolCalls;
            }
        }

        if (params.maxOutputTokens != null) {
            reqBody.max_output_tokens = params.maxOutputTokens;
        }

        const modelKey = this.toolsWithoutReasoningKey(params.model);
        const reasoningRequiredForTools = OpenAILLM.toolsRequireResponsesModels.has(modelKey);
        if (params.effortLevel) {
            const effort = this.getReasoningLevel(params.effortLevel);
            // If this model specifically rejected `'none'`, omit `reasoning` rather than re-sending
            // `'none'` so the model uses its minimum supported reasoning level.
            if (!(effort === 'none' && reasoningRequiredForTools)) {
                reqBody.reasoning = { effort };
            }
        }

        // OpenAI reasoning models reject `temperature` / `top_p` on `/v1/responses` with HTTP 400.
        const reasoningActive = reqBody.reasoning != null || reasoningRequiredForTools;
        if (!reasoningActive) {
            if (params.temperature != null) {
                reqBody.temperature = params.temperature;
            }
            if (params.topP != null) {
                reqBody.top_p = params.topP;
            }
        }

        const textConfig = this.buildResponsesTextConfig(params);
        if (textConfig) {
            reqBody.text = textConfig;
        }

        let resp: OpenAI.Responses.Response;
        try {
            resp = await this.sendWithDefaultTemperatureFallback(reqBody, body => this.OpenAI.responses.create(body, this.buildRequestOptions(params)));
        } catch (error) {
            if (this.IsCancellationError(error, params.cancellationToken)) {
                return this.BuildCancelledChatResult(startTime, { error, signal: params.cancellationToken });
            }
            throw error;
        }

        return this.normalizeResponsesResult(resp, startTime, new Date());
    }

    /**
     * Converts MemberJunction {@link ChatMessage}s into OpenAI Responses API input items:
     * - `system` → `{ role: 'developer', content }`
     * - `user` → string or `input_text` / `input_image` parts
     * - `assistant` → optional `output_text` message plus `function_call` items for prior tool calls
     * - `tool` → one `function_call_output` item per `tool_result` block
     */
    private convertMJToResponsesInput(messages: ChatMessage[]): OpenAI.Responses.ResponseInputItem[] {
        const input: OpenAI.Responses.ResponseInputItem[] = [];

        for (const m of messages) {
            if (m.role === ChatMessageRole.tool) {
                const blocks = getToolResultBlocks(m.content);
                if (blocks.length === 0) {
                    console.warn('OpenAI provider: a tool-role message carried no tool_result blocks; skipping it.');
                    continue;
                }
                for (const block of blocks) {
                    const serialized = typeof block.content === 'string'
                        ? block.content
                        : JSON.stringify(block.content ?? '');
                    input.push({
                        type: 'function_call_output',
                        call_id: block.toolCallId,
                        output: block.isError ? `ERROR: ${serialized}` : serialized,
                    });
                }
                continue;
            }

            const role = this.ConvertMJToOpenAIRole(m.role);
            if (role === 'system') {
                const text = this.extractPlainText(m.content);
                if (text) {
                    input.push({ role: 'developer', content: text });
                }
                continue;
            }

            if (role === 'user') {
                if (typeof m.content === 'string') {
                    input.push({ role: 'user', content: m.content });
                } else if (Array.isArray(m.content)) {
                    const parts: OpenAI.Responses.ResponseInputMessageContentList = [];
                    for (const part of m.content) {
                        if (part.type === 'text') {
                            parts.push({ type: 'input_text', text: part.content });
                        } else if (part.type === 'image_url' || (part.type === 'file_url' && part.mimeType?.startsWith('image/'))) {
                            parts.push({ type: 'input_image', image_url: part.content, detail: 'auto' });
                        } else {
                            console.warn(`Unsupported content type for OpenAI Responses API: ${part.type} (mime: ${part.mimeType}). This content will be skipped.`);
                        }
                    }
                    input.push({ role: 'user', content: parts.length > 0 ? parts : '' });
                } else {
                    input.push({ role: 'user', content: String(m.content ?? '') });
                }
                continue;
            }

            // role === 'assistant'
            const text = this.extractPlainText(m.content);
            if (text) {
                input.push({
                    type: 'message',
                    role: 'assistant',
                    status: 'completed',
                    content: [{ type: 'output_text', text, annotations: [] }],
                } as OpenAI.Responses.ResponseInputItem);
            }
            if (m.toolCalls && m.toolCalls.length > 0) {
                for (const tc of m.toolCalls) {
                    input.push({
                        type: 'function_call',
                        call_id: tc.id,
                        name: tc.name,
                        arguments: JSON.stringify(tc.arguments ?? {}),
                    });
                }
            }
        }

        return input;
    }

    /** Extracts concatenated text content from a string or MJ content block array. */
    private extractPlainText(content: ChatMessage['content']): string {
        if (typeof content === 'string') {
            return content;
        }
        if (!Array.isArray(content)) {
            return content == null ? '' : String(content);
        }
        return content
            .filter(c => c.type === 'text')
            .map(c => c.content ?? '')
            .join('\n');
    }

    /**
     * Converts MJ tool declarations into OpenAI Responses API function tools with `strict: false`
     * (Responses API defaults `strict: true`, unlike Chat Completions).
     */
    private buildResponsesTools(params: ChatParams): OpenAI.Responses.FunctionTool[] | undefined {
        if (!params.tools || params.tools.length === 0) {
            return undefined;
        }
        return params.tools.map(t => ({
            type: 'function' as const,
            name: t.name,
            description: t.description ?? null,
            parameters: (t.inputSchema as Record<string, unknown>) ?? null,
            strict: false,
        }));
    }

    /** Maps MJ's normalized `toolChoice` onto the Responses API `tool_choice` shape. */
    private buildResponsesToolChoice(
        params: ChatParams
    ): OpenAI.Responses.ResponseCreateParamsNonStreaming['tool_choice'] {
        const choice = params.toolChoice;
        if (choice === undefined) {
            return undefined;
        }
        if (typeof choice === 'string') {
            return choice;
        }
        return { type: 'function', name: choice.name };
    }

    /** Maps MJ's `responseFormat` onto the Responses API `text.format` config. */
    private buildResponsesTextConfig(
        params: ChatParams
    ): OpenAI.Responses.ResponseCreateParamsNonStreaming['text'] {
        const format = params.responseFormat;
        if (format !== 'JSON' && format !== 'ModelSpecific') {
            return undefined;
        }
        if (params.tools && params.tools.length > 0 && !this.SupportsResponseFormatWithTools) {
            console.warn(
                `${this.constructor.name}: dropping response_format ('${format}') from the request to ` +
                `'${params.model}' because it declares tools — upstream models reject combining ` +
                `response_format with tools.`
            );
            return undefined;
        }
        if (format === 'JSON') {
            return { format: { type: 'json_object' } };
        }
        const rawFormat = params.modelSpecificResponseFormat as Record<string, unknown> | undefined;
        if (!rawFormat) {
            return undefined;
        }
        return { format: this.convertResponseFormatForResponsesAPI(rawFormat) };
    }

    /**
     * Converts a Chat Completions `response_format` object into the Responses API `text.format`
     * shape. Chat Completions nests `json_schema` fields under `{ type: 'json_schema', json_schema:
     * { name, schema, strict?, description? } }`, whereas `/v1/responses` expects those fields flat
     * directly on `text.format`.
     */
    private convertResponseFormatForResponsesAPI(
        rawFormat: Record<string, unknown>
    ): OpenAI.Responses.ResponseFormatTextConfig {
        if (
            rawFormat.type === 'json_schema'
            && rawFormat.json_schema != null
            && typeof rawFormat.json_schema === 'object'
        ) {
            const nested = rawFormat.json_schema as Record<string, unknown>;
            const flattened: Record<string, unknown> = {
                type: 'json_schema',
                name: nested.name,
                schema: nested.schema,
            };
            if (nested.strict !== undefined) {
                flattened.strict = nested.strict;
            }
            if (nested.description !== undefined) {
                flattened.description = nested.description;
            }
            return flattened as unknown as OpenAI.Responses.ResponseFormatTextConfig;
        }
        return rawFormat as unknown as OpenAI.Responses.ResponseFormatTextConfig;
    }

    /** Maps known OpenAI Responses API error codes to HTTP statuses for {@link ErrorAnalyzer}. */
    private responsesErrorCodeToHttpStatus(code?: string | null): number | undefined {
        if (!code) {
            return undefined;
        }
        switch (code) {
            case 'server_error':
                return 500;
            case 'rate_limit_exceeded':
                return 429;
            case 'vector_store_timeout':
                return 504;
            case 'invalid_prompt':
            case 'invalid_image':
            case 'invalid_image_format':
            case 'invalid_base64_image':
            case 'invalid_image_url':
            case 'image_too_large':
            case 'image_too_small':
            case 'image_parse_error':
            case 'image_content_policy_violation':
            case 'invalid_image_mode':
            case 'image_file_too_large':
            case 'unsupported_image_media_type':
            case 'empty_image_file':
            case 'failed_to_download_image':
            case 'image_file_not_found':
                return 400;
            default:
                return undefined;
        }
    }

    /** Normalizes a `/v1/responses` {@link OpenAI.Responses.Response} into a {@link ChatResult}. */
    private normalizeResponsesResult(
        resp: OpenAI.Responses.Response,
        startTime: Date,
        endTime: Date
    ): ChatResult {
        // OpenAI Responses API `usage.input_tokens` INCLUDES both `cached_tokens` AND
        // `cache_write_tokens` (when present on extended caching tiers). Subtract BOTH so
        // `ModelUsage.promptTokens` stays strictly disjoint (uncached input only).
        const rawUsage = resp?.usage as (OpenAI.Responses.ResponseUsage & {
            input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
            output_tokens_details?: { reasoning_tokens?: number };
        }) | undefined;
        const cacheReadTokens = rawUsage?.input_tokens_details?.cached_tokens ?? 0;
        const cacheWriteTokens = rawUsage?.input_tokens_details?.cache_write_tokens ?? 0;
        const netPromptTokens = Math.max(0, (rawUsage?.input_tokens ?? 0) - cacheReadTokens - cacheWriteTokens);
        const completionTokens = rawUsage?.output_tokens ?? 0;
        const reasoningTokens = rawUsage?.output_tokens_details?.reasoning_tokens;

        const usage = this.BuildNormalizedModelUsage({
            rawPromptTokens: netPromptTokens,
            completionTokens,
            cacheReadTokens,
            cacheWriteTokens,
            thinkingTokens: typeof reasoningTokens === 'number' ? reasoningTokens : undefined,
            promptTokensAlreadyExcludesCache: true,
        });

        // Responses API can return HTTP 200 with `status: 'failed'` and/or a non-null `error`
        // payload. Convert that into a failed ChatResult with structured ErrorAnalyzer metadata so
        // callers and AIPromptRunner failover handle it cleanly instead of treating it as success.
        if (!resp || resp.status === 'failed' || resp.error != null) {
            const errCode = resp?.error?.code;
            const errMsg = resp?.error?.message;
            const errorMessage = errCode && errMsg
                ? (errMsg.includes(errCode) ? errMsg : `${errCode}: ${errMsg}`)
                : errMsg
                    || (errCode ? `OpenAI Responses API error: ${errCode}` : `OpenAI Responses API returned status '${resp?.status ?? 'failed'}'`);
            const httpStatus = this.responsesErrorCodeToHttpStatus(errCode);
            const failureError = Object.assign(new Error(errorMessage), {
                ...(errCode ? { code: errCode } : {}),
                ...(httpStatus !== undefined ? { status: httpStatus } : {}),
            });

            const failedResult = new ChatResult(false, startTime, endTime);
            failedResult.data = { choices: [], usage };
            failedResult.statusText = 'error';
            failedResult.errorMessage = errorMessage;
            failedResult.exception = failureError;
            failedResult.errorInfo = ErrorAnalyzer.analyzeError(failureError, this.constructor.name);
            failedResult.cacheInfo = {
                cacheHit: cacheReadTokens > 0,
                cachedTokenCount: cacheReadTokens,
            };
            failedResult.modelSpecificResponseDetails = {
                provider: 'openai',
                api: 'responses',
                model: resp?.model,
                created: resp?.created_at,
                id: resp?.id,
                status: resp?.status,
                error: resp?.error ?? null,
                usage_details: {
                    reasoning_tokens: reasoningTokens,
                    cached_tokens: cacheReadTokens,
                    cache_write_tokens: cacheWriteTokens,
                    input_tokens_details: rawUsage?.input_tokens_details,
                    output_tokens_details: rawUsage?.output_tokens_details,
                },
                raw: ToJSONSafe(resp),
            };
            return failedResult;
        }

        const timeElapsed = endTime.getTime() - startTime.getTime();
        const textParts: string[] = [];
        const refusalParts: string[] = [];
        const thinkingParts: string[] = [];
        const rawFunctionCalls: ChatCompletionMessageToolCall[] = [];

        for (const item of resp.output ?? []) {
            if (item.type === 'message' && Array.isArray(item.content)) {
                for (const part of item.content) {
                    if (part.type === 'output_text' && typeof part.text === 'string') {
                        textParts.push(part.text);
                    } else if (part.type === 'refusal' && typeof part.refusal === 'string') {
                        refusalParts.push(part.refusal);
                    }
                }
            } else if (item.type === 'reasoning') {
                const reasoningItem = item as OpenAI.Responses.ResponseReasoningItem & {
                    content?: Array<{ text?: string }>;
                };
                for (const s of reasoningItem.summary ?? []) {
                    if (s.text) thinkingParts.push(s.text);
                }
                for (const c of reasoningItem.content ?? []) {
                    if (c.text) thinkingParts.push(c.text);
                }
            } else if (item.type === 'function_call') {
                rawFunctionCalls.push({
                    id: item.call_id || item.id || '',
                    type: 'function',
                    function: {
                        name: item.name,
                        arguments: item.arguments ?? '{}',
                    },
                });
            }
        }

        // Reuse the shared tool-call parser so malformed JSON arguments follow the exact same
        // contract as Chat Completions (toolCalls=undefined, finish_reason=malformed_tool_call).
        const read = this.extractToolCalls(rawFunctionCalls.length > 0 ? rawFunctionCalls : undefined);
        const toolCalls = read.Calls;

        const hasRefusal = refusalParts.length > 0;
        const combinedContent = hasRefusal
            ? [...textParts, ...refusalParts].join('\n')
            : textParts.join('\n');

        const finishReason = toolCalls
            ? CHAT_FINISH_REASON_TOOL_CALLS
            : read.Malformed
                ? CHAT_FINISH_REASON_MALFORMED_TOOL_CALL
                : resp.status === 'incomplete'
                    ? (resp.incomplete_details?.reason === 'content_filter' ? 'content_filter' : 'length')
                    : hasRefusal
                        ? 'content_filter'
                        : 'stop';

        const finishMessage = read.Malformed ?? (hasRefusal ? refusalParts.join('\n') : undefined);

        const chatResult: ChatResult = {
            data: {
                choices: [{
                    message: {
                        role: ChatMessageRole.assistant,
                        content: combinedContent,
                        thinking: thinkingParts.length > 0 ? thinkingParts.join('\n').trim() : undefined,
                        toolCalls,
                    },
                    finish_reason: finishReason,
                    ...(finishMessage ? { finishMessage } : {}),
                    index: 0,
                    logprobs: null,
                }],
                usage,
            },
            success: true,
            statusText: 'success',
            startTime,
            endTime,
            timeElapsed,
            errorMessage: null,
            exception: null,
        } as ChatResult;

        chatResult.cacheInfo = {
            cacheHit: cacheReadTokens > 0,
            cachedTokenCount: cacheReadTokens,
        };

        chatResult.modelSpecificResponseDetails = {
            provider: 'openai',
            api: 'responses',
            model: resp.model,
            created: resp.created_at,
            id: resp.id,
            status: resp.status,
            ...(resp.incomplete_details ? { incomplete_details: resp.incomplete_details } : {}),
            ...(hasRefusal ? { refusal: refusalParts.join('\n') } : {}),
            usage_details: {
                reasoning_tokens: reasoningTokens,
                cached_tokens: cacheReadTokens,
                cache_write_tokens: cacheWriteTokens,
                input_tokens_details: rawUsage?.input_tokens_details,
                output_tokens_details: rawUsage?.output_tokens_details,
            },
            raw: ToJSONSafe(resp),
        };

        return chatResult;
    }

    /**
     * Create a streaming request for OpenAI
     */
    /**
     * Whether a streaming request asks for the trailing usage chunk (`stream_options.include_usage`).
     * OpenAI and the compatible hosts this driver fronts accept the field; a subclass for a host that
     * rejects request fields it does not know returns false.
     */
    protected get IncludeStreamingUsage(): boolean {
        return true;
    }

    protected async createStreamingRequest(params: ChatParams): Promise<any> {
        // Reset streaming state for new request
        this.resetStreamingState();

        let messages = params.messages;

        // Handle reasoning for GPT-OSS models via system prompt
        if (params.effortLevel && this.supportsReasoningViaSystemPrompt(params.model)) {
            const reasoningLevel = this.clampToSystemPromptLevel(this.getReasoningLevel(params.effortLevel));
            messages = this.applySystemPromptReasoning(messages, reasoningLevel);
        }

        const formattedMessages = this.ConvertMJToOpenAIChatMessages(messages);

        const openAIParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
            model: params.model,
            messages: formattedMessages,
            temperature: params.temperature,
            max_completion_tokens: params.maxOutputTokens,
            stream: true,
            // The final chunk then carries `usage` (with prompt_tokens_details.cached_tokens, which
            // processStreamingChunk already reads). Without it a streamed call records zero prompt
            // tokens, zero cache reads and no cost.
            ...(this.IncludeStreamingUsage ? { stream_options: { include_usage: true } } : {}),
            logprobs: params.includeLogProbs === true ? true : false,
            top_logprobs: params.includeLogProbs && params.topLogProbs ? params.topLogProbs : undefined,
        };

        if (params.effortLevel) {
            const reasoningLevel = this.getReasoningLevel(params.effortLevel);
            openAIParams.reasoning_effort = reasoningLevel;
        }

        // Add sampling and generation parameters
        if (params.topP != null) {
            openAIParams.top_p = params.topP;
        }
        if (params.frequencyPenalty != null) {
            openAIParams.frequency_penalty = params.frequencyPenalty;
        }
        if (params.presencePenalty != null) {
            openAIParams.presence_penalty = params.presencePenalty;
        }
        if (params.seed != null) {
            openAIParams.seed = params.seed;
        }
        if (params.stopSequences != null && params.stopSequences.length > 0) {
            openAIParams.stop = params.stopSequences;
        }

        // OpenAI doesn't support topK or minP - warn if provided (unless subclass supports topK)
        if (params.topK != null && !this.SupportsTopK) {
            console.warn('OpenAI provider does not support topK parameter, ignoring');
        }
        if (params.minP != null) {
            console.warn('OpenAI provider does not support minP parameter, ignoring');
        }
        
        // Set response format if specified (omitted when tools are declared on gateways that forbid combining them)
        this.applyResponseFormat(openAIParams, params);
        
        // Merge any provider-specific extras (e.g. OpenRouter's usage accounting opt-in), same as the
        // non-streaming path. The OpenAI SDK forwards unknown body keys unchanged.
        Object.assign(openAIParams, this.getProviderRequestExtras(params));

        // Initialize BaseLLM's ThinkingStreamExtractor for this stream (tags: <thinking>...</thinking>)
        this.initializeThinkingStreamState();

        // Same request-option channel as the non-streaming path: aborting the signal cancels the
        // in-flight HTTP request AND the SSE stream, so we stop pulling chunks off a dead socket.
        return this.sendWithDefaultTemperatureFallback(openAIParams, body => this.OpenAI.chat.completions.create(body, this.buildRequestOptions(params)));
    }

    /**
     * Parses OpenAI usage from either Chat Completions (`prompt_tokens` / `completion_tokens`)
     * or Responses API (`input_tokens` / `output_tokens`) layouts. Returns `null` when absent or
     * when no numeric token count is present (e.g., an empty `{}` object).
     */
    private parseOpenAIUsage(rawUsage: unknown): ParsedOpenAIUsage | null {
        if (rawUsage === null || typeof rawUsage !== 'object') {
            return null;
        }
        const usage = rawUsage as OpenAIRawUsage;
        const promptTokens = isFiniteNumber(usage.prompt_tokens)
            ? usage.prompt_tokens
            : isFiniteNumber(usage.input_tokens)
                ? usage.input_tokens
                : undefined;
        const completionTokens = isFiniteNumber(usage.completion_tokens)
            ? usage.completion_tokens
            : isFiniteNumber(usage.output_tokens)
                ? usage.output_tokens
                : undefined;
        if (promptTokens === undefined && completionTokens === undefined) {
            return null;
        }
        const promptDetails = usage.prompt_tokens_details ?? usage.input_tokens_details;
        const completionDetails = usage.completion_tokens_details ?? usage.output_tokens_details;
        const cacheReadTokens = isFiniteNumber(promptDetails?.cached_tokens) ? promptDetails.cached_tokens : 0;
        const thinkingTokens = isFiniteNumber(completionDetails?.reasoning_tokens)
            ? completionDetails.reasoning_tokens
            : undefined;
        const hasProviderCost = isFiniteNumber(usage.cost);
        return {
            rawPromptTokens: Math.max(0, promptTokens ?? 0),
            completionTokens: Math.max(0, completionTokens ?? 0),
            cacheReadTokens: Math.max(0, cacheReadTokens),
            thinkingTokens,
            cost: hasProviderCost ? usage.cost : undefined,
            costCurrency: hasProviderCost ? 'USD' : undefined,
            promptTokensDetails: promptDetails,
            completionTokensDetails: completionDetails,
            costDetails: usage.cost_details,
            isEstimated: false,
        };
    }

    /**
     * Resolves effective usage, falling back to character-based estimation when the provider
     * omits usage or reports zero across all token fields for a non-empty exchange.
     */
    private resolveEffectiveUsage(
        parsedUsage: ParsedOpenAIUsage | null,
        messages: ChatMessage[] | undefined,
        completionText: string
    ): ParsedOpenAIUsage {
        if (parsedUsage && (parsedUsage.rawPromptTokens > 0 || parsedUsage.completionTokens > 0)) {
            return parsedUsage;
        }
        const estimated = this.estimateUsageFromChars(messages, completionText);
        if (estimated.rawPromptTokens === 0 && estimated.completionTokens === 0) {
            return parsedUsage ?? {
                rawPromptTokens: 0,
                completionTokens: 0,
                cacheReadTokens: 0,
                isEstimated: false,
            };
        }
        return {
            ...estimated,
            cost: parsedUsage?.cost,
            costCurrency: parsedUsage?.costCurrency,
            costDetails: parsedUsage?.costDetails,
        };
    }

    /** Estimates token usage from message and completion character lengths (~4 chars/token). */
    private estimateUsageFromChars(
        messages: ChatMessage[] | undefined,
        completionText: string
    ): ParsedOpenAIUsage {
        const promptChars = this.countMessageChars(messages);
        const promptTokens = promptChars > 0 ? Math.ceil(promptChars / ESTIMATED_CHARS_PER_TOKEN) : 0;
        const completionTokens = completionText.length > 0
            ? Math.ceil(completionText.length / ESTIMATED_CHARS_PER_TOKEN)
            : 0;
        return {
            rawPromptTokens: promptTokens,
            completionTokens,
            cacheReadTokens: 0,
            isEstimated: true,
        };
    }

    /** Counts text characters across outgoing chat messages, including serialized tool calls. */
    private countMessageChars(messages: ChatMessage[] | undefined): number {
        if (!messages || messages.length === 0) {
            return 0;
        }
        let chars = 0;
        for (const message of messages) {
            if (typeof message.content === 'string') {
                chars += message.content.length;
            } else if (Array.isArray(message.content)) {
                for (const part of message.content) {
                    if (part && part.type === 'text' && typeof part.content === 'string') {
                        chars += part.content.length;
                    }
                }
            }
            if (message.toolCalls && message.toolCalls.length > 0) {
                chars += JSON.stringify(message.toolCalls).length;
            }
        }
        return chars;
    }

    /** Collects text emitted in a completion choice (content, thinking, and serialized tool calls). */
    private collectCompletionText(
        content: unknown,
        thinking: string | undefined,
        toolCalls: ChatToolCall[] | undefined
    ): string {
        let text = '';
        if (typeof content === 'string') {
            text += content;
        } else if (Array.isArray(content)) {
            for (const part of content) {
                if (part && typeof part === 'object' && 'content' in part && typeof (part as { content?: unknown }).content === 'string') {
                    text += (part as { content: string }).content;
                }
            }
        }
        if (thinking) {
            text += thinking;
        }
        if (toolCalls && toolCalls.length > 0) {
            text += JSON.stringify(toolCalls);
        }
        return text;
    }

    /**
     * Wraps base streaming execution so a successful stream that received no usable usage chunk
     * still produces estimated token counts flagged as `usage_estimated: true`.
     */
    protected override async handleStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        const result = await super.handleStreamingChatCompletion(params);
        return this.applyStreamingUsageFallback(result, params);
    }

    /** Applies character-based usage estimation to a completed stream when no tokens were reported. */
    private applyStreamingUsageFallback(result: ChatResult, params: ChatParams): ChatResult {
        if (!result.success || !result.data) {
            return result;
        }
        const existingUsage = result.data.usage;
        const reportedTotal = (existingUsage?.promptTokens ?? 0)
            + (existingUsage?.cacheReadTokens ?? 0)
            + (existingUsage?.cacheWriteTokens ?? 0)
            + (existingUsage?.completionTokens ?? 0);
        if (reportedTotal > 0) {
            return result;
        }
        const choice = result.data.choices?.[0];
        const completionText = this.collectCompletionText(
            choice?.message?.content,
            choice?.message?.thinking,
            choice?.message?.toolCalls
        );
        const estimated = this.estimateUsageFromChars(params.messages, completionText);
        if (estimated.rawPromptTokens === 0 && estimated.completionTokens === 0) {
            return result;
        }
        result.data.usage = this.BuildNormalizedModelUsage({
            rawPromptTokens: estimated.rawPromptTokens,
            completionTokens: estimated.completionTokens,
            cacheReadTokens: 0,
            cost: existingUsage?.cost,
            costCurrency: existingUsage?.costCurrency,
        });
        const existingDetails = result.modelSpecificResponseDetails ?? {};
        const existingUsageDetails = (existingDetails.usage_details ?? {}) as Record<string, unknown>;
        result.modelSpecificResponseDetails = {
            ...existingDetails,
            provider: existingDetails.provider ?? 'openai',
            streaming: true,
            usage_estimated: true,
            usage_details: {
                ...existingUsageDetails,
                usage_estimated: true,
                usage_source: 'char_estimate',
            },
        };
        return result;
    }

    /**
     * Process a streaming chunk from OpenAI
     */
    protected processStreamingChunk(chunk: any): {
        content: string;
        finishReason?: string;
        usage?: any;
    } {
        // Handle potential null/undefined values safely
        let content = '';
        const parsedUsage = this.parseOpenAIUsage(chunk?.usage) ?? this.parseOpenAIUsage(chunk?.response?.usage);

        // Normalize the streaming usage once, to the uniform ModelUsage contract.
        const streamUsage: StreamedUsageSummary | null = parsedUsage ? {
            promptTokens: Math.max(0, parsedUsage.rawPromptTokens - parsedUsage.cacheReadTokens),
            completionTokens: parsedUsage.completionTokens,
            totalTokens: parsedUsage.rawPromptTokens + parsedUsage.completionTokens,
            cacheReadTokens: parsedUsage.cacheReadTokens,
            ...(parsedUsage.thinkingTokens !== undefined ? { thinkingTokens: Math.max(0, parsedUsage.thinkingTokens) } : {}),
            // Provider-reported cost (OpenRouter et al.) arrives on the final usage chunk; carry it
            // forward so finalizeStreamingResponse can surface it as the authoritative cost.
            cost: parsedUsage.cost,
            costCurrency: parsedUsage.costCurrency,
        } : null;

        // Check if chunk contains reasoning content (for o1 models)
        const delta = chunk?.choices?.[0]?.delta;
        if (delta) {
            if (!this._thinkingExtractor) {
                this.initializeThinkingStreamState();
            }
            // Check for reasoning fields specific to o1 models
            if (delta.reasoning_content) {
                this._thinkingExtractor?.AppendThinking(delta.reasoning_content);
                // Don't emit reasoning as regular content
                return {
                    content: '',
                    finishReason: chunk?.choices?.[0]?.finish_reason,
                    usage: streamUsage
                };
            } else if (delta.reasoning) {
                this._thinkingExtractor?.AppendThinking(delta.reasoning);
                // Don't emit reasoning as regular content
                return {
                    content: '',
                    finishReason: chunk?.choices?.[0]?.finish_reason,
                    usage: streamUsage
                };
            }

            // Process regular content through BaseLLM's ThinkingStreamExtractor
            const rawContent = delta.content || '';
            if (rawContent) {
                content = this.processStreamChunkWithThinking(rawContent);
            }
        }

        return {
            content,
            finishReason: chunk?.choices?.[0]?.finish_reason,
            usage: streamUsage
        };
    }
    
    /**
     * Create the final response from streaming results for OpenAI
     */
    protected finalizeStreamingResponse(
        accumulatedContent: string | null | undefined,
        lastChunk: any | null | undefined,
        usage: any | null | undefined
    ): ChatResult {
        // Handle possible null/undefined values
        const content = accumulatedContent || '';
        const promptTokens = usage?.promptTokens || 0;
        const completionTokens = usage?.completionTokens || 0;
        const cacheReadTokens = usage?.cacheReadTokens || 0;

        // Create dates (will be overridden by base class)
        const now = new Date();

        // Create a proper ChatResult instance with constructor params
        const result = new ChatResult(true, now, now);

        // Get thinking content from BaseLLM's ThinkingStreamExtractor
        const thinkingContent = this.thinkingStreamState?.accumulatedThinking.trim();

        // promptTokens here is already normalized to UNCACHED/net-new (processStreamingChunk
        // subtracted the cache-read count); cacheReadTokens is the disjoint cache-read subset.
        const hasProviderCost = typeof usage?.cost === 'number';
        const thinkingTokens = typeof usage?.thinkingTokens === 'number' ? usage.thinkingTokens : undefined;
        const modelUsage = this.BuildNormalizedModelUsage({
            rawPromptTokens: promptTokens,
            completionTokens,
            cacheReadTokens,
            thinkingTokens,
            cost: hasProviderCost ? usage.cost : undefined,
            costCurrency: hasProviderCost ? (usage.costCurrency || 'USD') : undefined,
            promptTokensAlreadyExcludesCache: true,
        });

        // Set all properties
        result.data = {
            choices: [{
                message: {
                    role: 'assistant',
                    content: content,
                    thinking: thinkingContent || undefined
                },
                finish_reason: lastChunk?.choices?.[0]?.finish_reason || 'stop',
                index: 0
            }],
            usage: modelUsage
        };

        result.statusText = 'success';
        result.errorMessage = null;
        result.exception = null;
        result.cacheInfo = {
            cacheHit: cacheReadTokens > 0,
            cachedTokenCount: cacheReadTokens
        };
        const rawLastUsage = lastChunk?.usage ?? lastChunk?.response?.usage;
        const lastCompletionDetails = rawLastUsage?.completion_tokens_details ?? rawLastUsage?.output_tokens_details;
        if (lastCompletionDetails || modelUsage.thinkingTokens !== undefined) {
            result.modelSpecificResponseDetails = {
                provider: 'openai',
                model: lastChunk?.model ?? lastChunk?.response?.model,
                streaming: true,
                usage_details: {
                    reasoning_tokens: modelUsage.thinkingTokens,
                    cached_tokens: cacheReadTokens,
                    completion_tokens_details: lastCompletionDetails,
                },
            };
        }

        return result;
    }


    public async SummarizeText(params: SummarizeParams): Promise<SummarizeResult> {
        const messages = this.ConvertMJToOpenAIChatMessages(params.messages);


        const startTime = new Date();
        // SummarizeParams extends ChatParams, so it can carry a cancellation token too.
        const result = await this.OpenAI.chat.completions.create({
            model: params.model,
            messages: messages
        }, this.buildRequestOptions(params));
        const endTime = new Date();

        const success = result && result.choices && result.choices.length > 0;
        let summaryText = null;
        if (success)
            summaryText = result.choices[0].message.content;

        return new SummarizeResult(GetUserMessageFromChatParams(params), summaryText, success, startTime, endTime);
    }

    public async ClassifyText(params: ClassifyParams): Promise<ClassifyResult> {
        throw new Error("Method not implemented.");
    }

    public ConvertMJToOpenAIChatMessages(messages: ChatMessage[]): ChatCompletionMessageParam[] {
        // flatMap, not map: one MJ `tool` turn carrying N results becomes N OpenAI `tool` messages,
        // because OpenAI pairs each result to its call with a per-message `tool_call_id`.
        return messages.flatMap(m => {
            if (m.role === ChatMessageRole.tool) {
                return this.convertToolResultMessage(m);
            }

            const role = this.ConvertMJToOpenAIRole(m.role);
            let content: unknown = m.content;
            
            // Process content if it's an array
            if (Array.isArray(content)) {
                // Filter out unsupported types and convert to OpenAI's expected format
                const contentParts = content
                    .map(c => {
                        // For text type
                        if (c.type === 'text') {
                            return {
                                type: 'text' as const,
                                text: c.content
                            };
                        } 
                        // For image_url type
                        else if (c.type === 'image_url') {
                            return {
                                type: 'image_url' as const,
                                image_url: { url: c.content }
                            };
                        }
                        // file_url with image MIME → treat as image_url (OpenAI vision)
                        else if (c.type === 'file_url' && c.mimeType && c.mimeType.startsWith('image/')) {
                            return {
                                type: 'image_url' as const,
                                image_url: { url: c.content }
                            };
                        }
                        // Warn about unsupported types
                        else {
                            console.warn(`Unsupported content type for OpenAI API: ${c.type} (mime: ${c.mimeType}). This content will be skipped.`);
                            return null;
                        }
                    })
                    .filter(part => part !== null);
                
                content = contentParts;
            }
            
            // Create the appropriate message type based on role
            switch (role) {
                case 'system':
                    return { 
                        role: 'system' as const, 
                        content 
                    } as ChatCompletionSystemMessageParam;
                
                case 'user':
                    return { 
                        role: 'user' as const, 
                        content 
                    } as ChatCompletionUserMessageParam;
                
                case 'assistant':
                    // `m.reasoning` is not replayed: Chat Completions has no field for reasoning
                    // items, so a reasoning model's thinking does not carry across tool turns here.
                    // That needs the Responses API, which this driver does not use yet.
                    return {
                        role: 'assistant' as const,
                        // OpenAI wants null, not '', when the turn is carried entirely by tool calls.
                        content: (m.toolCalls?.length && !content) ? null : content,
                        ...(m.toolCalls?.length ? { tool_calls: this.convertToolCallsToOpenAI(m.toolCalls) } : {})
                    } as ChatCompletionAssistantMessageParam;

                default:
                    throw new Error(`Unknown role ${m.role}`);
            }
        });
    }

    /**
     * Expands one MJ `tool` turn into OpenAI's per-result `tool` messages.
     *
     * @param message A `tool`-role message whose content holds `tool_result` blocks
     * @returns One OpenAI tool message per result block
     */
    private convertToolResultMessage(message: ChatMessage): ChatCompletionMessageParam[] {
        return this.FormatOpenAICompatibleToolResults(message, 'OpenAI provider') as ChatCompletionMessageParam[];
    }

    /**
     * Maps normalized tool calls onto OpenAI's `tool_calls`, whose arguments are a JSON STRING.
     *
     * @param toolCalls The normalized calls from a prior assistant turn
     * @returns OpenAI-shaped tool calls
     */
    private convertToolCallsToOpenAI(toolCalls: ChatToolCall[]): ChatCompletionMessageFunctionToolCall[] {
        return this.FormatOpenAICompatibleToolCalls(toolCalls) as ChatCompletionMessageFunctionToolCall[];
    }

    /**
     * Adds the native tool-calling fields to an outgoing request when the caller declared tools.
     *
     * OpenAI's `tool_choice` vocabulary is nearly the neutral one — `'auto' | 'none' | 'required'`
     * pass through unchanged; only the named form is reshaped. Parallelism is a top-level request
     * field here, unlike Anthropic where it hangs off the choice object.
     *
     * @param request The request body being assembled (mutated in place)
     * @param params The chat params for this request
     */
    protected applyToolParams(
        request: OpenAI.Chat.Completions.ChatCompletionCreateParams,
        params: ChatParams
    ): void {
        const tools = this.FormatOpenAICompatibleTools(params);
        if (!tools) {
            return;
        }

        request.tools = tools as ChatCompletionTool[];

        const toolChoice = this.FormatOpenAICompatibleToolChoice(params);
        if (toolChoice !== undefined) {
            request.tool_choice = toolChoice;
        }

        if (params.parallelToolCalls !== undefined) {
            request.parallel_tool_calls = params.parallelToolCalls;
        }
    }

    /**
     * Normalizes OpenAI's `tool_calls` — whose arguments arrive as a JSON STRING — into
     * {@link ChatToolCall}s with parsed arguments.
     *
     * A model can emit malformed JSON for a call's arguments. That is reported as a malformed tool
     * call, with what the model sent — never run with empty arguments, and never dropped, which
     * would look to the agent loop like the model said nothing.
     *
     * @param toolCalls The raw tool calls from the response, if any
     * @returns The normalized calls, or the malformed call's description
     */
    private extractToolCalls(toolCalls: ChatCompletionMessageToolCall[] | undefined): OpenAICompatibleToolCallReadout {
        return this.ParseOpenAICompatibleToolCalls(toolCalls, 'OpenAI provider');
    }


    /**
     * Utility method to map a MemberJunction role to OpenAI role
     *  - system maps to system
     *  - user maps to user
     *  - assistant maps to assistant
     *  - anything else throws an error
     * While the above is a direct 1:1 mapping, it is possible that OpenAI may have more roles in the future and this method will need to be updated for flexibility
     * @param role 
     * @returns 
     */
    public ConvertMJToOpenAIRole(role: string): 'system' | 'user' | 'assistant' {
        switch (role.trim().toLowerCase()) {
            case 'system':
                return 'system';
            case 'user':
                return 'user';
            case 'assistant':
                return 'assistant';
            default:
                throw new Error(`Unknown role ${role}`)
        }
    }
}