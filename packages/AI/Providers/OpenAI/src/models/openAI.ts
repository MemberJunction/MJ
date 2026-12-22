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
        let messages = params.messages;

        // Handle reasoning for GPT-OSS models via system prompt
        const supportsReasoningInSystemPrompt = this.supportsReasoningViaSystemPrompt(params.model);

        if (params.effortLevel && supportsReasoningInSystemPrompt) {
            const reasoningLevel = this.clampToSystemPromptLevel(this.getReasoningLevel(params.effortLevel));
            // Add or append to system message
            const systemMsg = messages.find(m => m.role === 'system');
            if (systemMsg) {
                // Append to existing system message
                systemMsg.content = `${systemMsg.content}\n\nReasoning: ${reasoningLevel}`;
            } else {
                // Prepend new system message
                messages = [
                    { role: 'system', content: `Reasoning: ${reasoningLevel}` },
                    ...messages
                ];
            }
        }

        const formattedMessages = this.ConvertMJToOpenAIChatMessages(messages);

        const startTime = new Date();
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

        // GPT 5 doesn't support a temperature value other than 1.
        if ((openAIParams.model.toLowerCase() === 'gpt-5') && (openAIParams.temperature)) {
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
     * The models (per endpoint) that refused function tools while reasoning was on. Learned from the
     * provider's own rejection, so a later request to the same model goes out right the first time.
     * Process-wide because the prompt runner creates a new driver instance for every call.
     */
    private static readonly toolsWithoutReasoningModels = new Set<string>();

    /**
     * Sends a non-streaming Chat Completions request, turning reasoning off when the model accepts
     * function tools only without it.
     *
     * Some reasoning models (GPT-6 Luna, for one) reject `tools` on Chat Completions unless
     * `reasoning_effort` is `'none'`. Leaving the field out is not enough, because the model reasons
     * by default. The provider's 400 says so in words, which is the signal used here: no model name
     * is listed in code, and a model that later accepts both is never touched. On that rejection the
     * request is resent once with `reasoning_effort: 'none'`, and the model is remembered so its later
     * requests skip the failed round trip. A model the catalog marks
     * (`LLM.ChatCompletionsToolsRequireNoReasoning`, passed as `ChatParams.toolsRequireNoReasoning`)
     * goes out with reasoning off on its first request. The tools are kept, which is the point: without this the
     * prompt runner retries on the envelope path and the model loses its tool declarations.
     *
     * The Responses API accepts tools and reasoning together for these models; moving tool calls to
     * it would keep their reasoning, and is a larger change than this driver makes.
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
            return await this.OpenAI.chat.completions.create(first, this.buildRequestOptions(params));
        } catch (error) {
            if (!this.isToolsWithReasoningRejection(error, first)) {
                throw error;
            }
            OpenAILLM.toolsWithoutReasoningModels.add(modelKey);
            return await this.OpenAI.chat.completions.create(this.withReasoningOffForTools(first), this.buildRequestOptions(params));
        }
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
            // Add or append to system message
            const systemMsg = messages.find(m => m.role === 'system');
            if (systemMsg) {
                // Append to existing system message
                systemMsg.content = `${systemMsg.content}\n\nReasoning: ${reasoningLevel}`;
            } else {
                // Prepend new system message
                messages = [
                    { role: 'system', content: `Reasoning: ${reasoningLevel}` },
                    ...messages
                ];
            }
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
        return this.OpenAI.chat.completions.create(openAIParams, this.buildRequestOptions(params));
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