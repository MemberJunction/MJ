import { BaseLLM, ChatParams, ChatResult, ChatResultChoice, ChatMessageRole, toClassicChatMessageRole, ClassifyParams, ClassifyResult, SummarizeParams, SummarizeResult, ModelUsage, ErrorAnalyzer, ChatMessage, ChatMessageContentBlock,
    CHAT_FINISH_REASON_MALFORMED_TOOL_CALL, CHAT_FINISH_REASON_TOOL_CALLS, type ChatToolCall, type RawOpenAICompatibleToolCall } from '@memberjunction/ai';
import { GetToolUseFailedGeneration, ParseFailedGeneration } from './failedGeneration';
import { RegisterClass, ToJSONSafe } from '@memberjunction/global';
import Groq from 'groq-sdk';
import { ChatCompletion, ChatCompletionCreateParamsNonStreaming, ChatCompletionCreateParamsStreaming, ChatCompletionMessageParam, ChatCompletionContentPart, ChatCompletionChunk } from 'groq-sdk/resources/chat/completions';

/**
 * Groq implementation of the BaseLLM class
 */
@RegisterClass(BaseLLM, "GroqLLM")
export class GroqLLM extends BaseLLM {
    private _client: Groq;

    constructor(apiKey: string) {
        super(apiKey);
        this._client = new Groq({
            apiKey: apiKey,
            ...this.BuildTransportClientOptions(),
        });
    }

    /**
     * Read only getter method to get the Groq client instance
     */
    public get GroqClient(): Groq {
        return this._client;
    }

    /**
     * Read only getter method to get the Groq client instance
     */
    public get Client(): Groq {
        return this.GroqClient;
    }

    /** @deprecated Use {@link Client}. */
    public get client(): Groq {
        return this.Client;
    }
    
    /**
     * Groq supports streaming
     */
    public override get SupportsStreaming(): boolean {
        return true;
    }

    /**
     * Groq natively supports assistant prefill
     */
    public override get SupportsPrefill(): boolean {
        return true;
    }

    /**
     * Check if the provider supports thinking models
     * Groq supports thinking models with <think> blocks
     */
    protected supportsThinkingModels(): boolean {
        return true;
    }

    protected setGroqParamsEffortLevel(groqParams: any, params: ChatParams): void {
        let convertedEffortLevel = params.effortLevel;
        if (convertedEffortLevel) {
            const trimmed = convertedEffortLevel.trim().toLowerCase();
            const isGptOSSModel = params.model.toLowerCase().includes("gpt-oss");
            const isQwenModel = params.model.toLowerCase().includes("qwen");
            const parsed = Number.parseInt(trimmed, 10);
            const numericEffortLevel = Number.isNaN(parsed) ? null : parsed;
            if (isGptOSSModel) {
                // map our efforts as follows:
                // 0-33 = "low"
                // 34-66 = "medium"
                // 67-100 = "high"
                if (numericEffortLevel !== null) {
                    if (numericEffortLevel >= 0 && numericEffortLevel <= 33) {
                        convertedEffortLevel = "low";
                    } else if (numericEffortLevel > 33 && numericEffortLevel <= 66) {
                        convertedEffortLevel = "medium";
                    } else if (numericEffortLevel > 66 && numericEffortLevel <= 100) {
                        convertedEffortLevel = "high";
                    }
                } else {
                    convertedEffortLevel = trimmed;
                }
            } else if (isQwenModel) {
                // Groq Qwen3 models only support 'none' (disable reasoning) or 'default' (enable reasoning).
                if (trimmed === "none" || numericEffortLevel === 0) {
                    convertedEffortLevel = "none";
                } else if (trimmed === "default" || (numericEffortLevel !== null && numericEffortLevel > 0)) {
                    convertedEffortLevel = "default";
                } else if (
                    trimmed === "minimal" ||
                    trimmed === "low" ||
                    trimmed === "medium" ||
                    trimmed === "high" ||
                    trimmed === "xhigh" ||
                    trimmed === "max"
                ) {
                    convertedEffortLevel = "default";
                    console.warn(
                        `GroqLLM: mapping effortLevel='${params.effortLevel}' to 'default' for '${params.model}' ` +
                        `(Groq Qwen models only support 'none' or 'default').`
                    );
                } else {
                    convertedEffortLevel = "none";
                }
            }
            if (isGptOSSModel || isQwenModel){
                // right now, Groq only supports reasoning_effort with Qwen and GPT OSS models
                groqParams.reasoning_effort = convertedEffortLevel;
            }
        }
    }

    /**
     * Convert MJ messages to Groq-compatible format with proper multimodal support
     * Groq uses OpenAI-compatible format: { type: "image_url", image_url: { url: "..." } }
     */
    /**
     * Groq exposes OpenAI-compatible function calling across its hosted catalog, so the shared
     * OpenAI-shaped mapping applies unchanged.
     *
     * This is load-bearing for MJ specifically: GPT-OSS-120B on Groq is the second-most-deployed
     * (model, vendor) pair across the shipped agents, and until this override the capability gate
     * resolved to the envelope for it regardless of metadata.
     *
     * **Parallel calls are NOT universal here.** Groq documents parallel tool calling on
     * llama-3.3-70b, llama-3.1-8b, qwen3.6-27b and minimax-m2.7, but *not* on the gpt-oss models —
     * which is exactly the family MJ deploys most. {@link applyToolParams} therefore forwards
     * `parallel_tool_calls` only when the caller sets it explicitly, and never infers it. Groq's
     * Compound models reject caller-supplied tools outright; that is a per-model catalog fact for
     * the vendor-level capability flag, not something a driver can paper over.
     */
    public override get SupportsTools(): boolean {
        return true;
    }

    /**
     * Adds the native tool-calling fields when the caller declared tools.
     *
     * @param request The request body being assembled (mutated in place)
     * @param params The chat params for this request
     */
    protected applyToolParams(
        request: ChatCompletionCreateParamsNonStreaming | ChatCompletionCreateParamsStreaming,
        params: ChatParams
    ): void {
        const tools = this.FormatOpenAICompatibleTools(params);
        if (!tools) {
            return;
        }
        request.tools = tools;
        const toolChoice = this.FormatOpenAICompatibleToolChoice(params);
        if (toolChoice !== undefined) {
            request.tool_choice = toolChoice;
        }
        // Deliberately only when asked — see SupportsTools on the gpt-oss parallel gap.
        if (params.parallelToolCalls !== undefined) {
            request.parallel_tool_calls = params.parallelToolCalls;
        }
    }

    private convertToGroqMessages(messages: ChatMessage[]): ChatCompletionMessageParam[] {
        const groqMessages: ChatCompletionMessageParam[] = [];

        for (const msg of messages) {
            // A tool turn is not one message: it expands into one `tool` message per result, each
            // carrying the id of the call it answers.
            if (msg.role === ChatMessageRole.tool) {
                groqMessages.push(...this.FormatOpenAICompatibleToolResults(msg, 'Groq provider'));
                continue;
            }

            // Simple string content
            if (typeof msg.content === 'string') {
                const role = toClassicChatMessageRole(msg.role);
                groqMessages.push(role === 'assistant'
                    // The assistant's own calls must ride along, or the tool results answering
                    // them are orphaned and the request is rejected.
                    ? { role, content: msg.content, ...(msg.toolCalls?.length ? { tool_calls: this.FormatOpenAICompatibleToolCalls(msg.toolCalls) } : {}) }
                    : { role, content: msg.content });
                continue;
            }

            // Array of content blocks - convert to Groq format
            const contentBlocks = msg.content as ChatMessageContentBlock[];
            const groqContent: ChatCompletionContentPart[] = [];

            for (const block of contentBlocks) {
                if (block.type === 'text') {
                    groqContent.push({
                        type: 'text',
                        text: block.content
                    });
                } else if (block.type === 'image_url') {
                    groqContent.push({
                        type: 'image_url',
                        image_url: {
                            url: block.content
                        }
                    });
                }
                // Note: audio_url, video_url, file_url not yet supported by Groq
            }

            // If we have converted content blocks, use them; otherwise fall back to empty text.
            // toClassicChatMessageRole rather than a cast: a `tool` role is handled above, and
            // casting one through here would send a role the API rejects.
            groqMessages.push({
                role: toClassicChatMessageRole(msg.role),
                content: groqContent.length > 0 ? groqContent : ''
            } as ChatCompletionMessageParam);
        }

        return groqMessages;
    }

    /**
     * Implementation of non-streaming chat completion for Groq
     */
    protected async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        const startTime = new Date();

        // Convert to Groq-compatible message format with proper multimodal support
        const messages = this.convertToGroqMessages(params.messages);

        // If assistant prefill is specified, append it as the last message
        // Groq natively supports prefill via a trailing assistant message
        if (params.assistantPrefill) {
            messages.push({
                role: 'assistant',
                content: params.assistantPrefill
            });
        } else {
            // Groq wants a user message last (when not using prefill) — but a `tool` message is a
            // legitimate final turn in a tool conversation, and wedging a dummy user turn after
            // the results would separate them from the assistant call they answer. Same hazard as
            // the Anthropic alternation filler; skip the filler whenever tool results end the turn.
            const last = messages[messages.length - 1];
            const endsWithToolResults = last?.role === 'tool';
            if (messages.length > 0 && last.role !== 'user' && !endsWithToolResults) {
                messages.push({
                    role: 'user',
                    content: 'OK' // Dummy message to satisfy Groq's requirement
                });
            }
        }

        const groqParams: ChatCompletionCreateParamsNonStreaming = {
            model: params.model,
            messages: messages,
            max_tokens: params.maxOutputTokens,
            temperature: params.temperature
        };

        // Add reasoning_effort if supported by the model
        this.setGroqParamsEffortLevel(groqParams, params);
        this.applyToolParams(groqParams, params);

        // Add sampling and generation parameters
        if (params.topP != null) {
            groqParams.top_p = params.topP;
        }
        if (params.seed != null) {
            groqParams.seed = params.seed;
        }
        if (params.stopSequences != null && params.stopSequences.length > 0) {
            groqParams.stop = params.stopSequences;
        }
        if (params.frequencyPenalty != null) {
            groqParams.frequency_penalty = params.frequencyPenalty;
        }
        if (params.presencePenalty != null) {
            groqParams.presence_penalty = params.presencePenalty;
        }
        
        // Groq doesn't support topK - warn if provided
        if (params.topK != null) {
            console.warn('Groq provider does not support topK parameter, ignoring');
        }
         
        this.applyResponseFormat(groqParams, params);

        // Forward the cancellation token to the Groq SDK's RequestOptions so an abort tears down the
        // underlying HTTP socket rather than merely abandoning this promise.
        let chatResponse: ChatCompletion;
        try {
            chatResponse = await this.Client.chat.completions.create(groqParams, { signal: params.cancellationToken });
        } catch (error) {
            if (this.IsCancellationError(error, params.cancellationToken)) {
                return this.BuildCancelledChatResult(startTime, { error, signal: params.cancellationToken });
            }
            const recovered = this.recoverRejectedToolCalls(error, params, startTime);
            if (recovered) {
                return recovered;
            }
            throw error;
        }
        const endTime = new Date();

        let choices: ChatResultChoice[] = chatResponse.choices.map((choice: any) => {
            const rawMessage = choice.message.content;
            // in some cases, Groq models do thinking and return that as the first part 
            // of the message the very first characters will be <think> and it ends with
            // </think> so we need to remove that and put that into a new thinking response element
            // Extract thinking content if present using base class helper
            const extracted = this.extractThinkingFromContent(rawMessage);

            const read = this.ParseOpenAICompatibleToolCalls(
                choice.message?.tool_calls as RawOpenAICompatibleToolCall[] | undefined, 'Groq provider');
            const toolCalls = read.Calls;
            const res: ChatResultChoice = {
                message: {
                    role: ChatMessageRole.assistant,
                    content: extracted.content,
                    thinking: extracted.thinking || choice.message.reasoning,
                    ...(toolCalls ? { toolCalls } : {})
                },
                // Normalize the one value the tool surface defines; the rest passes through
                // untouched (MJ#4335 tracks normalizing the others).
                finish_reason: toolCalls ? 'tool_calls' : read.Malformed ? CHAT_FINISH_REASON_MALFORMED_TOOL_CALL : choice.finish_reason,
                ...(read.Malformed ? { finishMessage: read.Malformed } : {}),
                index: choice.index
            };
            return res;
        });
        
        // Groq supports automatic prompt caching (OpenAI-compatible usage shape): the cache-read
        // count is nested at prompt_tokens_details.cached_tokens and is INCLUDED in prompt_tokens.
        // Normalize to the uniform ModelUsage contract: promptTokens must be UNCACHED/net-new only,
        // so subtract the cache-read count (clamped at 0) and record it disjointly. Groq does not
        // bill cache writes separately, so cacheWriteTokens stays 0.
        const groqUsage = chatResponse.usage as typeof chatResponse.usage & {
            prompt_tokens_details?: { cached_tokens?: number };
            completion_tokens_details?: { reasoning_tokens?: number };
        };
        const groqCachedTokens = groqUsage.prompt_tokens_details?.cached_tokens ?? 0;
        const groqReasoningTokens = groqUsage.completion_tokens_details?.reasoning_tokens;
        const usage = this.BuildNormalizedModelUsage({
            rawPromptTokens: chatResponse.usage.prompt_tokens ?? 0,
            completionTokens: chatResponse.usage.completion_tokens,
            cacheReadTokens: groqCachedTokens,
            thinkingTokens: typeof groqReasoningTokens === 'number' ? groqReasoningTokens : undefined,
        });
        // Convert from seconds to milliseconds and truncate to integer.
        // Groq returns sub-second precision (e.g. 0.07161... s) which becomes
        // 71.610... ms after the multiply — those fractional ms reach
        // AIPromptRun.QueueTime/PromptTime/CompletionTime (declared INT4) and
        // PG strict typing rejects the float. Truncation (vs. rounding) keeps
        // PG behavior identical to SQL Server, whose documented FLOAT→INT
        // implicit conversion truncates toward zero.
        if (groqUsage.queue_time !== undefined) {
            usage.queueTime = Math.trunc(groqUsage.queue_time * 1000);
        }
        if (groqUsage.prompt_time !== undefined) {
            usage.promptTime = Math.trunc(groqUsage.prompt_time * 1000);
        }
        if (groqUsage.completion_time !== undefined) {
            usage.completionTime = Math.trunc(groqUsage.completion_time * 1000);
        }
        
        const result = {
            success: true,
            statusText: "OK",
            startTime: startTime,
            endTime: endTime,
            timeElapsed: endTime.getTime() - startTime.getTime(),
            data: {
                choices: choices,
                usage: usage
            },
            errorMessage: "",
            exception: null,
        } as ChatResult;

        result.cacheInfo = {
            cacheHit: (usage.cacheReadTokens ?? 0) > 0,
            cachedTokenCount: usage.cacheReadTokens ?? 0
        };

        // Add model-specific response details
        result.modelSpecificResponseDetails = {
            provider: 'groq',
            model: chatResponse.model,
            systemFingerprint: (chatResponse as any).system_fingerprint,
            raw: ToJSONSafe(chatResponse)
        };
        
        return result;
    }
    
    /**
     * Turns Groq's `tool_use_failed` rejection back into the tool call the model made (#5847).
     *
     * Groq checks tool arguments against the declared schema before answering and refuses a call
     * whose types do not match — a boolean sent as the string "true", say — although MJ's argument
     * coercion would accept it. The rejection's `failed_generation` still holds the call, so this
     * returns it as an ordinary tool-call result flagged {@link ChatResult.ToolCallsRecovered}.
     *
     * Recovery happens only when every parsed call names a tool this request declared; anything
     * else (no tools, an unparseable generation, a call to `json` or another undeclared name)
     * returns undefined and the caller rethrows as before.
     */
    private recoverRejectedToolCalls(error: unknown, params: ChatParams, startTime: Date): ChatResult | undefined {
        const declared = new Set((params.tools ?? []).map((t) => t.name));
        if (declared.size === 0) {
            return undefined;
        }
        const generation = GetToolUseFailedGeneration(error);
        if (generation === undefined) {
            return undefined;
        }
        const parsed = ParseFailedGeneration(generation);
        if (parsed.length === 0 || parsed.some((c) => !declared.has(c.Name))) {
            return undefined;
        }
        const toolCalls: ChatToolCall[] = parsed.map((c, i) => ({
            id: `call_recovered_${startTime.getTime()}_${i}`,
            name: c.Name,
            arguments: c.Arguments
        }));
        console.warn(`Groq provider: recovered ${toolCalls.length} tool call(s) (${toolCalls.map((c) => c.name).join(', ')}) ` +
            'from a tool_use_failed rejection; their arguments are passed on for coercion.');
        const endTime = new Date();
        const result = {
            success: true,
            statusText: 'OK',
            startTime,
            endTime,
            timeElapsed: endTime.getTime() - startTime.getTime(),
            data: {
                choices: [{
                    message: { role: ChatMessageRole.assistant, content: '', toolCalls },
                    finish_reason: CHAT_FINISH_REASON_TOOL_CALLS,
                    index: 0
                }],
                // The rejection reports no usage; the attempt is billed but not counted here.
                usage: new ModelUsage(0, 0)
            },
            errorMessage: '',
            exception: null,
            ToolCallsRecovered: true
        } as ChatResult;
        return result;
    }

    /**
     * Create a streaming request for Groq
     */
    protected async createStreamingRequest(params: ChatParams): Promise<AsyncIterable<ChatCompletionChunk>> {
        // Initialize streaming state for thinking extraction if supported
        if (this.supportsThinkingModels()) {
            this.initializeThinkingStreamState();
        }

        // Convert to Groq-compatible message format with proper multimodal support
        const messages = this.convertToGroqMessages(params.messages);

        // If assistant prefill is specified, append it as the last message
        if (params.assistantPrefill) {
            messages.push({
                role: 'assistant',
                content: params.assistantPrefill
            });
        }

        const groqParams: ChatCompletionCreateParamsStreaming = {
            model: params.model,
            messages: messages,
            max_tokens: params.maxOutputTokens,
            temperature: params.temperature,
            stream: true
        };
        
        // Add reasoning_effort if supported by the model
        this.setGroqParamsEffortLevel(groqParams, params);
        this.applyToolParams(groqParams, params);
        
        // Add sampling and generation parameters
        if (params.topP != null) {
            groqParams.top_p = params.topP;
        }
        if (params.seed != null) {
            groqParams.seed = params.seed;
        }
        if (params.stopSequences != null && params.stopSequences.length > 0) {
            groqParams.stop = params.stopSequences;
        }
        if (params.frequencyPenalty != null) {
            groqParams.frequency_penalty = params.frequencyPenalty;
        }
        if (params.presencePenalty != null) {
            groqParams.presence_penalty = params.presencePenalty;
        }
        
        // Groq doesn't support topK - warn if provided
        if (params.topK != null) {
            console.warn('Groq provider does not support topK parameter, ignoring');
        }
        
        // Set response format if specified (omitted when tools are declared)
        this.applyResponseFormat(groqParams, params);
        
        // Forward the cancellation token so an abort closes the streaming socket; BaseLLM reports the
        // aborted stream as cancelled.
        return this.Client.chat.completions.create(groqParams, { signal: params.cancellationToken });
    }

    /**
     * Applies `response_format` unless native tools are declared on the same request.
     *
     * Groq rejects combining `response_format` with `tools` with HTTP 400 across hosted models.
     * Tools win — mirroring `CerebrasLLM` and `GeminiLLM` — so prompts that inherit `ResponseFormat='JSON'`
     * alongside native tool declarations do not fail on Groq.
     */
    protected applyResponseFormat(
        request: ChatCompletionCreateParamsNonStreaming | ChatCompletionCreateParamsStreaming,
        params: ChatParams
    ): void {
        const format = params.responseFormat;
        if (format !== 'JSON' && format !== 'ModelSpecific') {
            return;
        }
        const hasTools = (request as unknown as Record<string, unknown>).tools !== undefined
            || (params.tools != null && params.tools.length > 0);
        if (hasTools) {
            console.warn(
                `GroqLLM: dropping response_format ('${format}') from the request to ` +
                `'${params.model}' because it declares tools — Groq rejects combining ` +
                `response_format with tools.`
            );
            return;
        }
        request.response_format = format === 'JSON'
            ? { type: 'json_object' }
            : params.modelSpecificResponseFormat;
    }

    /**
     * Process a streaming chunk from Groq
     */
    protected processStreamingChunk(chunk: any): {
        content: string;
        finishReason?: string;
        usage?: any;
    } {
        let content = '';
        let finishReason = undefined;
        
        if (chunk?.choices && chunk.choices.length > 0) {
            const choice = chunk.choices[0];
            
            if (typeof choice?.delta?.reasoning === 'string' && choice.delta.reasoning.length > 0) {
                if (!this._thinkingExtractor) {
                    this.initializeThinkingStreamState();
                }
                this._thinkingExtractor?.AppendThinking(choice.delta.reasoning);
            }

            if (choice?.delta?.content) {
                const rawContent = choice.delta.content;
                
                // Process the content with thinking extraction if supported
                content = this.supportsThinkingModels() 
                    ? this.processStreamChunkWithThinking(rawContent)
                    : rawContent;
            }
            
            if (choice?.finish_reason) {
                finishReason = choice.finish_reason;
            }
        }
        
        const rawUsage = chunk?.usage ?? chunk?.x_groq?.usage ?? null;
        const streamReasoningTokens = rawUsage?.completion_tokens_details?.reasoning_tokens;
        const streamUsage = rawUsage ? {
            promptTokens: rawUsage.prompt_tokens ?? 0,
            completionTokens: rawUsage.completion_tokens ?? 0,
            cacheReadTokens: rawUsage.prompt_tokens_details?.cached_tokens ?? 0,
            ...(typeof streamReasoningTokens === 'number' ? { thinkingTokens: Math.max(0, streamReasoningTokens) } : {}),
        } : null;

        return {
            content,
            finishReason,
            usage: streamUsage
        };
    }
    
    /**
     * Create the final response from streaming results for Groq
     */
    protected finalizeStreamingResponse(
        accumulatedContent: string | null | undefined,
        lastChunk: any | null | undefined,
        usage: any | null | undefined
    ): ChatResult {
        // Extract finish reason from last chunk if available
        let finishReason = 'stop';
        if (lastChunk?.choices && lastChunk.choices.length > 0 && lastChunk.choices[0].finish_reason) {
            finishReason = lastChunk.choices[0].finish_reason;
        }

        // Normalize streaming usage from the final chunk (including cache reads and reasoning tokens when reported).
        const promptTokens = usage?.promptTokens || 0;
        const completionTokens = usage?.completionTokens || 0;
        const cacheReadTokens = usage?.cacheReadTokens || 0;
        const thinkingTokens = typeof usage?.thinkingTokens === 'number' ? usage.thinkingTokens : undefined;
        const modelUsage = this.BuildNormalizedModelUsage({
            rawPromptTokens: promptTokens,
            completionTokens,
            cacheReadTokens,
            thinkingTokens,
        });
        
        // Create dates (will be overridden by base class)
        const now = new Date();
        
        // Create a proper ChatResult instance with constructor params
        const result = new ChatResult(true, now, now);
        
        // Get thinking content from streaming state if available
        const thinkingContent = this.thinkingStreamState?.accumulatedThinking.trim();
        
        // Set all properties
        result.data = {
            choices: [{
                message: this.addThinkingToMessage({
                    role: ChatMessageRole.assistant,
                    content: accumulatedContent ? accumulatedContent : ''
                }, thinkingContent),
                finish_reason: finishReason,
                index: 0
            }],
            usage: modelUsage
        };
        
        result.statusText = 'success';
        result.errorMessage = null;
        result.exception = null;
        
        return result;
    }
 
    public async SummarizeText(params: SummarizeParams): Promise<SummarizeResult> {
        throw new Error("Method not implemented.");
    }

    public async ClassifyText(params: ClassifyParams): Promise<ClassifyResult> {
        throw new Error("Method not implemented.");
    }
}
