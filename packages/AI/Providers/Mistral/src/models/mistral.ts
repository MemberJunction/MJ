import { BaseLLM, ChatParams, ChatResult, ChatResultChoice, ChatMessageRole, ClassifyParams, ClassifyResult, SummarizeParams, SummarizeResult, ModelUsage, ChatMessage, NormalizeFinishReason } from '@memberjunction/ai';
import { RegisterClass, ToJSONSafe } from '@memberjunction/global';
import { Mistral, HTTPClient } from "@mistralai/mistralai";
import {
    ChatCompletionChoice,
    ContentChunk,
    ResponseFormat,
    CompletionEvent,
    CompletionResponseStreamChoice,
    ChatCompletionStreamRequest,
    MistralPromptMode,
    ThinkChunk,
} from '@mistralai/mistralai/models/components';
// Type-only import (elided at emit) — RequestOptions is the SDK's per-call options bag, which
// extends RequestInit and therefore accepts a `signal` for cancellation.
import type { RequestOptions } from '@mistralai/mistralai/lib/sdks';

type MistralContentInput = string | readonly (ContentChunk | string)[] | null | undefined;

function extractThinkChunkText(chunk: ThinkChunk): string {
    const parts: string[] = [];
    for (const item of chunk.thinking) {
        if ('text' in item && typeof item.text === 'string') {
            parts.push(item.text);
        }
    }
    return parts.join('');
}

/**
 * Extracts text and structured thinking content from a Mistral `message.content` or `delta.content`
 * payload, supporting both plain strings and SDK `ContentChunk[]` (`TextChunk`, `ThinkChunk`, etc.)
 * without stringifying chunk objects to `"[object Object]"`.
 */
function extractMistralContentParts(content: MistralContentInput): { text: string; thinking: string } {
    if (!content) {
        return { text: '', thinking: '' };
    }
    if (typeof content === 'string') {
        return { text: content, thinking: '' };
    }
    if (!Array.isArray(content)) {
        return { text: '', thinking: '' };
    }
    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    for (const chunk of content) {
        if (typeof chunk === 'string') {
            textParts.push(chunk);
        } else if (chunk && typeof chunk === 'object') {
            if ('text' in chunk && typeof chunk.text === 'string' && (!('type' in chunk) || chunk.type === undefined || chunk.type === 'text')) {
                textParts.push(chunk.text);
            } else if (
                'thinking' in chunk &&
                Array.isArray(chunk.thinking) &&
                (!('type' in chunk) || chunk.type === undefined || chunk.type === 'thinking')
            ) {
                thinkingParts.push(extractThinkChunkText(chunk));
            }
        }
    }
    return {
        text: textParts.join(''),
        thinking: thinkingParts.join(''),
    };
}

@RegisterClass(BaseLLM, "MistralLLM")
export class MistralLLM extends BaseLLM {
    private _client: Mistral;

    constructor(apiKey: string) {
        super(apiKey);
        const customFetch = this.CustomFetch;
        this._client = new Mistral({
            apiKey: apiKey,
            ...(customFetch ? { httpClient: new HTTPClient({ fetcher: customFetch }) } : {}),
        });
    }

    public get Client(): Mistral {return this._client;}
    
    /**
     * Mistral supports streaming
     */
    public override get SupportsStreaming(): boolean {
        return true;
    }

    /**
     * Mistral natively supports assistant prefill via the prefix flag
     */
    public override get SupportsPrefill(): boolean {
        return true;
    }

    /**
     * Mistral (Magistral) supports thinking models using `<think>...</think>` blocks.
     */
    protected override supportsThinkingModels(): boolean {
        return true;
    }

    /**
     * Implementation of non-streaming chat completion for Mistral
     */
    protected async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        const startTime = new Date();

        let responseFormat: ResponseFormat | undefined = undefined;
        switch (params.responseFormat) {
            case 'JSON':
                responseFormat = { type: "json_object" };
                break;
            case 'ModelSpecific':
                if (params.modelSpecificResponseFormat) {
                    responseFormat = params.modelSpecificResponseFormat as ResponseFormat;
                }
                break;
        }

        // Convert messages to format expected by Mistral, with optional prefill
        const messages = this.MapMJMessagesToMistral(params.messages, params.assistantPrefill);
        // Create params object
        const params_obj: any = {
            model: params.model,
            messages: messages, 
            maxTokens: params.maxOutputTokens,
            responseFormat: responseFormat
        };

        // Add temperature if specified
        if (params.temperature != null) {
            params_obj.temperature = params.temperature;
        }

        // Add supported parameters
        if (params.topP != null) {
            params_obj.topP = params.topP;
        }
        if (params.topK != null) {
            params_obj.topK = params.topK;
        }
        if (params.seed != null) {
            params_obj.randomSeed = params.seed; // Mistral uses randomSeed instead of seed
        }
        if (params.stopSequences != null && params.stopSequences.length > 0) {
            params_obj.stop = params.stopSequences;
        }

        // Mistral doesn't support these parameters - warn if provided
        if (params.frequencyPenalty != null) {
            console.warn('Mistral provider does not support frequencyPenalty parameter, ignoring');
        }
        if (params.presencePenalty != null) {
            console.warn('Mistral provider does not support presencePenalty parameter, ignoring');
        }
        if (params.minP != null) {
            console.warn('Mistral provider does not support minP parameter, ignoring');
        }
        
        this.applyEffortLevel(params_obj, params);

        // An abort rejects with the SDK's RequestAbortedError, which BaseLLM reports as a
        // cancellation; the SDK's retry policy never retries one.
        const chatResponse = await this.Client.chat.complete(params_obj, this.buildRequestOptions(params.cancellationToken));

        const endTime = new Date();

        let choices: ChatResultChoice[] = chatResponse.choices.map((choice: ChatCompletionChoice) => {
            const parts = extractMistralContentParts(choice.message.content);

            // Extract thinking content from <think> tags in text chunks and combine with structured ThinkChunk reasoning.
            const extracted = this.extractThinkingFromContent(parts.text);
            const combinedThinking =
                [parts.thinking.trim(), extracted.thinking?.trim()]
                    .filter((segment): segment is string => Boolean(segment && segment.length > 0))
                    .join('\n\n') || undefined;

            const res: ChatResultChoice = {
                message: {
                    role: ChatMessageRole.assistant,
                    content: extracted.content,
                    thinking: combinedThinking
                },
                finish_reason: NormalizeFinishReason(choice.finishReason),
                index: choice.index
            };
            return res;
        });
        
        // Create ModelUsage
        const usage = new ModelUsage(chatResponse.usage.promptTokens, chatResponse.usage.completionTokens);
        
        const chatResult: ChatResult = {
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
        };
        
        // Add model-specific response details
        chatResult.modelSpecificResponseDetails = {
            provider: 'mistral',
            model: chatResponse.model,
            id: chatResponse.id,
            object: chatResponse.object,
            created: chatResponse.created,
            raw: ToJSONSafe(chatResponse)
        };
        
        return chatResult;
    }
    
    /**
     * Maps `params.effortLevel` onto Mistral SDK's `promptMode: 'reasoning'` only for `magistral-*`
     * models. Non-Magistral reasoning models (e.g. `mistral-small-2603`, `mistral-medium-3-5`) use
     * `reasoning_effort` and reject `prompt_mode` with HTTP 400 (code 3051), while
     * `@mistralai/mistralai` v1.14.0's Zod outbound schema strips `reasoning_effort` — so for those
     * models we omit `promptMode` and warn rather than sending an invalid parameter.
     */
    private applyEffortLevel(request: { promptMode?: MistralPromptMode | null | undefined }, params: ChatParams): void {
        const raw = params.effortLevel?.trim().toLowerCase();
        if (!raw || raw === 'none' || raw === '0') {
            return;
        }
        const model = (params.model ?? '').trim().toLowerCase();
        if (model.startsWith('magistral')) {
            request.promptMode = MistralPromptMode.Reasoning;
            console.warn(
                `MistralLLM: mapping effortLevel='${params.effortLevel}' to promptMode='reasoning' for '${params.model}' ` +
                `(granular reasoning_effort is not supported by @mistralai/mistralai v1.14.0 outbound schema).`
            );
            return;
        }
        console.warn(
            `MistralLLM: omitting effortLevel='${params.effortLevel}' for '${params.model}' ` +
            `(this model uses reasoning_effort, which @mistralai/mistralai v1.14.0 strips, and rejects prompt_mode).`
        );
    }

    /**
     * Build the per-call Mistral {@link RequestOptions}, threading the caller's cancellation token
     * through as the `fetch` request's `signal`. `RequestOptions` extends `RequestInit`, so the
     * signal reaches the underlying `fetch` directly and an abort tears down the HTTP socket.
     */
    private buildRequestOptions(token: AbortSignal | undefined): RequestOptions | undefined {
        return token ? { signal: token } : undefined;
    }

    /**
     * Create a streaming request for Mistral
     */
    protected async createStreamingRequest(params: ChatParams): Promise<any> {
        // Initialize BaseLLM's ThinkingStreamExtractor for this stream
        this.initializeThinkingStreamState();
        let responseFormat: ResponseFormat | undefined = undefined;
        switch (params.responseFormat) {
            case 'JSON':
                responseFormat = { type: "json_object" };
                break;
            case 'ModelSpecific':
                if (params.modelSpecificResponseFormat) {
                    responseFormat = params.modelSpecificResponseFormat as ResponseFormat;
                }
                break;
        }

        // Convert messages to format expected by Mistral, with optional prefill
        const messages = this.MapMJMessagesToMistral(params.messages, params.assistantPrefill);

        // Create params object
        const params_obj: ChatCompletionStreamRequest = {
            model: params.model,
            messages: messages,
            maxTokens: params.maxOutputTokens,
            responseFormat: responseFormat,
        };

        // Add temperature if specified
        if (params.temperature != null) {
            (params_obj as any).temperature = params.temperature;
        }

        // Add supported parameters
        if (params.topP != null) {
            (params_obj as any).topP = params.topP;
        }
        if (params.topK != null) {
            (params_obj as any).topK = params.topK;
        }
        if (params.seed != null) {
            (params_obj as any).randomSeed = params.seed; // Mistral uses randomSeed instead of seed
        }
        if (params.stopSequences != null && params.stopSequences.length > 0) {
            (params_obj as any).stop = params.stopSequences;
        }

        // Mistral doesn't support these parameters - warn if provided
        if (params.frequencyPenalty != null) {
            console.warn('Mistral provider does not support frequencyPenalty parameter, ignoring');
        }
        if (params.presencePenalty != null) {
            console.warn('Mistral provider does not support presencePenalty parameter, ignoring');
        }
        if (params.minP != null) {
            console.warn('Mistral provider does not support minP parameter, ignoring');
        }
        
        this.applyEffortLevel(params_obj, params);
        
        return this.Client.chat.stream(params_obj, this.buildRequestOptions(params.cancellationToken));
    }
    
    /**
     * Process a streaming chunk from Mistral
     */
    protected processStreamingChunk(chunk: any): {
        content: string;
        finishReason?: string;
        usage?: any;
    } {
        let content = '';
        let usage = null;
        let finishReason = undefined;
        
        if (chunk?.data?.choices && chunk.data.choices.length > 0) {
            const choice = chunk.data.choices[0];
            
            // Extract content and structured thinking from the choice delta
            if (choice?.delta?.content) {
                if (!this._thinkingExtractor) {
                    this.initializeThinkingStreamState();
                }
                const parts = extractMistralContentParts(choice.delta.content);
                if (parts.thinking) {
                    this._thinkingExtractor?.AppendThinking(parts.thinking);
                }
                content = parts.text ? this.processStreamChunkWithThinking(parts.text) : '';
            }
            
            if (choice?.finishReason) {
                finishReason = choice.finishReason;
            }
            
            // Save usage information if available
            if (chunk?.data?.usage) {
                usage = new ModelUsage(
                    chunk.data.usage.promptTokens || 0,
                    chunk.data.usage.completionTokens || 0
                );
            }
        }
        
        return {
            content,
            finishReason,
            usage
        };
    }
    
    /**
     * Create the final response from streaming results for Mistral
     */
    protected finalizeStreamingResponse(
        accumulatedContent: string | null | undefined,
        lastChunk: any | null | undefined,
        usage: any | null | undefined
    ): ChatResult {
        // Create dates (will be overridden by base class)
        const now = new Date();

        // Create a proper ChatResult instance with constructor params
        const result = new ChatResult(true, now, now);

        // Get thinking content from BaseLLM's ThinkingStreamExtractor
        const thinkingContent = this.thinkingStreamState?.accumulatedThinking.trim();
        
        // Set all properties
        result.data = {
            choices: [{
                message: {
                    role: ChatMessageRole.assistant,
                    content: accumulatedContent ? accumulatedContent : '',
                    thinking: thinkingContent || undefined
                },
                finish_reason: NormalizeFinishReason(lastChunk?.data?.choices?.[0]?.finishReason),
                index: 0
            }],
            usage: usage || new ModelUsage(0, 0)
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

    protected MapMJMessagesToMistral(messages: ChatMessage[], assistantPrefill?: string): Array<any> {
        const returnMessages: Array<any> = messages.map(m => {
            if (typeof m.content === 'string') {
                return {
                    role: m.role,
                    content: m.content
                };
            } else {
                return {
                    role: m.role,
                    content: m.content.map(block => {
                        let mistralType = undefined;
                        switch (block.type) {
                            case 'text':
                                mistralType = 'text';
                                break;
                            case 'image_url':
                                mistralType = 'image_url';
                                break;
                            case 'file_url':
                                mistralType = 'document_url';
                                break;
                            default:
                                console.warn(`${block.type} type is not supported in Mistral`);
                                break;
                        }
                        return {
                            type: block.type,
                            content: block.content
                        }
                    }).filter(block => block.type !== undefined)
                }
            }
        });

        // If assistant prefill is specified, append it with prefix: true
        // This tells Mistral to treat it as the beginning of the assistant's response
        if (assistantPrefill) {
            // Mistral's prefix API flag tells the model this is the start of its response
            // The 'prefix' property is Mistral-specific and not part of the MJ ChatMessage type
            const prefillMessage: Record<string, unknown> = {
                role: 'assistant',
                content: assistantPrefill,
                prefix: true
            };
            returnMessages.push(prefillMessage);
        } else {
            // Mistral expects the last message to either be a user message or a tool message
            // Only enforce this when NOT using prefill (prefill deliberately ends with an assistant message)
            if (returnMessages.length > 0) {
                const lastMessage = returnMessages[returnMessages.length - 1];
                if (lastMessage.role !== 'user' /*&& lastMessage.role !== 'tool' -- in future if BaseLLM supports tool messages*/) {
                    returnMessages.push({
                        role: 'user',
                        content: 'ok' // Placeholder message to satisfy Mistral's requirement
                    });
                }
            }
        }
        return returnMessages;
    }
}