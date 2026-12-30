

// Google Gemini Import
import { GoogleGenAI, ApiError, Content, Part, Blob, FileData, FunctionDeclaration, FunctionCallingConfigMode, ToolConfig, ToolListUnion, GenerateContentResponseUsageMetadata, ThinkingConfig } from "@google/genai";

// MJ stuff
import { BaseLLM, ChatMessage, ChatParams, ChatResult, SummarizeParams, SummarizeResult, StreamingChatCallbacks, ChatMessageContent, ChatMessageContentBlock, ModelUsage, ErrorAnalyzer, FileCapabilities, ChatToolCall, ChatReasoningBlock, CHAT_FINISH_REASON_TOOL_CALLS, CHAT_FINISH_REASON_MALFORMED_TOOL_CALL, CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL, NormalizeFinishReason, type VolatileStateMessageMetadata } from "@memberjunction/ai";
import { RegisterClass, ToJSONSafe } from "@memberjunction/global";
import { AcceptsCustomSampling } from "./geminiSampling";
import { GeminiThinkingFallback, ResolveGeminiThinkingConfig } from "./geminiThinking";

/**
 * Snapshot of a request's cacheable-prefix info, captured so the GEMINI_CACHE_DEBUG diagnostics
 * can report it next to the provider's reported cache usage. The hash lets you compare two
 * "identical" runs: if the systemInstruction hash differs, the prefix is NOT byte-stable (e.g. a
 * timestamp/date is embedded in the system prompt), which silently defeats Gemini's implicit cache.
 */
type GeminiCacheDiagContext = {
    model: string;
    systemInstructionChars: number;
    systemInstructionHash: string;
    historyLength: number;
};

/** Minimal shape of the fields we read off Gemini's usageMetadata for diagnostics. */
type GeminiUsageMetadataLike = {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
};

/**
 * Gemini 3 requires a `thoughtSignature` on every replayed `functionCall` part. Calls the model made
 * carry their own (kept on `ChatToolCall.providerMetadata`); calls constructed outside the model —
 * a corpus history, a conversation transferred from another provider — use this documented
 * placeholder, which tells Gemini to skip signature validation for that part.
 */
const GEMINI_INJECTED_CALL_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';

/**
 * Where a thought signature was minted: serving endpoint plus model. A signature only validates where
 * it came from — after a failover from Google AI Studio to Vertex AI (or the reverse), or onto another
 * Gemini model, replaying it is a hard 400 "Corrupted thought signature." Recorded beside the signature
 * on capture, compared on replay, and a foreign signature is replaced with the placeholder.
 */
const THOUGHT_SIGNATURE_ORIGIN_KEY = 'thoughtSignatureOrigin';

/** The `provider` this driver (and Vertex, which extends it) stamps on its {@link ChatReasoningBlock}s. */
const GEMINI_REASONING_PROVIDER = 'gemini';

/**
 * The user turn every Gemini conversation opens with.
 *
 * It is the prompt-cache anchor. Gemini's implicit cache reuses a previous request only when the new
 * request repeats it past the system instruction into the first `contents` turn; a match on the system
 * instruction alone is not reused (measured on Gemini 3.8 Flash: 0 of 8 such requests hit, against 7 of
 * 8 with this fixed opening turn, each caching all but the last ~2,050 tokens of the previous request).
 * An agent loop changes its first turn between its first and second call (the first call's only turn is
 * per-turn state that the second call replaces), so without a fixed opening its second call never hits.
 * A conversation whose first turn already is this text is left as it is.
 *
 * Gemini requires `contents` to begin with a user turn, and enforces it hard for tool calls: a
 * `functionCall` turn is valid only "immediately after a user turn or after a function response
 * turn" (400 INVALID_ARGUMENT otherwise). An agent whose whole task lives in the system
 * instruction — Skip's agents send no user message at all — reaches its tool-result turn with
 * `[model(functionCall…), user(functionResponse…)]` and is rejected; the same agent on the envelope
 * path was tolerated only because a leading model TEXT turn is. The text names where the task is,
 * so the model reads it as the opening request rather than as noise.
 */
export const GEMINI_LEADING_USER_TURN_TEXT = 'Proceed with the task described in the system instructions.';

/**
 * The user turn Gemini is given when a conversation would otherwise end with a model turn.
 *
 * Gemini answers a request whose last turn is the user's; one ending with a model turn is a 400
 * ("Requests ending with a model turn are not supported"). The driver sends the last turn as the
 * new message, and the SDK always sends that message as a user turn, so a trailing model turn would
 * otherwise go out with its own parts relabelled as the user's. It stays a model turn in the
 * history instead, and this turn asks the model to go on. Gemini models here take no assistant
 * prefill, so no caller means a trailing model turn as one.
 */
export const GEMINI_TRAILING_USER_TURN_TEXT = 'Continue with the task.';

/**
 * The model turn placed between two consecutive user text turns, which Gemini would otherwise read as
 * one turn. Gemini's implicit cache reuses a previous request only up to a turn boundary that the new
 * request repeats, and a user turn that grows from one request to the next is never reused (measured
 * on Gemini 3.8 Flash: a growing single user turn caches nothing; the same text split by a model turn
 * caches everything before the last boundary). An agent's history is often all user messages — the
 * envelope path keeps action results, retries and runtime state as user messages — so without a
 * separator every request is the system prompt plus one changing turn, and nothing is cached.
 * The Anthropic driver uses the same filler to keep roles alternating around its cache breakpoint.
 */
export const GEMINI_USER_TURN_SEPARATOR_TEXT = 'OK';

@RegisterClass(BaseLLM, "GeminiLLM")
export class GeminiLLM extends BaseLLM {
    protected _gemini: GoogleGenAI | null = null;
    private _geminiPromise: Promise<GoogleGenAI> | null = null;

    // State tracking for streaming thinking extraction and final-chunk diagnostics
    private _streamingState: {
        accumulatedThinking: string;
        inThinkingBlock: boolean;
        pendingContent: string;
        thinkingComplete: boolean;
        modelName: string;
        lastFinishReason: string | undefined;
        lastUsageMetadata: GenerateContentResponseUsageMetadata | undefined;
    } = {
        accumulatedThinking: '',
        inThinkingBlock: false,
        pendingContent: '',
        thinkingComplete: false,
        modelName: '',
        lastFinishReason: undefined,
        lastUsageMetadata: undefined
    };

    // Diagnostic context for the in-flight streaming request, used only by the GEMINI_CACHE_DEBUG
    // logging path so the final chunk's usage can be reported alongside the request's prefix info.
    private _cacheDiagContext: GeminiCacheDiagContext | null = null;

    constructor(apiKey: string) {
        super(apiKey);
        // Note: We don't initialize the client here to allow subclasses to set up first
        // Initialization happens lazily on first use via ensureGeminiClient()
    }

    /**
     * Factory method to create the GoogleGenAI client instance
     * Subclasses can override this to provide custom configuration
     *
     * @returns Promise that resolves to a configured GoogleGenAI client
     */
    protected async createClient(): Promise<GoogleGenAI> {
        return new GoogleGenAI({ apiKey: this.apiKey });
    }

    /**
     * Ensure the Gemini client is initialized before use
     * This method should be called at the start of any method that uses the client
     */
    private async ensureGeminiClient(): Promise<GoogleGenAI> {
        if (this._gemini) {
            return this._gemini;
        }

        if (!this._geminiPromise) {
            this._geminiPromise = this.createClient();
        }

        this._gemini = await this._geminiPromise;
        return this._gemini;
    }

    /**
     * Static file capability descriptor so `AIPromptRunner.InspectDriverFileCapabilities`
     * can inspect Gemini/Vertex capabilities without constructing a driver with a dummy key (Finding 195).
     */
    public static GetFileCapabilities(): FileCapabilities {
        return {
            SupportedMimeTypes: [
                'application/pdf',
                'image/jpeg', 'image/png', 'image/gif', 'image/webp',
                'audio/mp3', 'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac',
                'video/mp4', 'video/mpeg', 'video/webm', 'video/quicktime',
                'text/plain', 'text/csv', 'text/html',
            ],
            MaxFileSize: 20 * 1024 * 1024,
            MaxFilesPerRequest: 10,
            HasFileAPI: true,
        };
    }

    /**
     * Gemini supports a wide range of file types natively, including via the Files API.
     */
    public override GetFileCapabilities(): FileCapabilities | null {
        return GeminiLLM.GetFileCapabilities();
    }

    /**
     * Read only getter method to get the Gemini client instance
     * Note: This is async now because the client may not be initialized yet
     */
    public get GeminiClient(): GoogleGenAI {
        if (!this._gemini) {
            throw new Error('Gemini client not initialized. Ensure async initialization is complete before accessing GeminiClient.');
        }
        return this._gemini;
    }

    /**
     * Gemini supports streaming
     */
    public override get SupportsStreaming(): boolean {
        return true;
    }

    /**
     * Gemini natively supports tool calling (`functionDeclarations` / `functionCall` /
     * `functionResponse` parts).
     */
    public override get SupportsTools(): boolean {
        return true;
    }

    /**
     * Finish reasons indicating Gemini attempted a native function/tool call even though the
     * caller declared no tools. Retried once via non-streaming with a cache-preserving trailing
     * clarification on the last user turn so transient agentic-prompt tool hallucinations recover
     * without discarding Gemini's implicit prompt cache.
     */
    private static readonly UNDECLARED_TOOL_CALL_FINISH_REASONS: ReadonlySet<string> = new Set([
        'MALFORMED_FUNCTION_CALL',
        'UNEXPECTED_TOOL_CALL',
    ]);

    /**
     * Concise trailing clarification appended to the last user turn on the single recovery retry
     * after a no-tools `MALFORMED_FUNCTION_CALL` / `UNEXPECTED_TOOL_CALL`. Placed on the final
     * user turn — never `systemInstruction` or earlier `history` — so Gemini's implicit prompt
     * cache prefix stays byte-identical.
     */
    private static readonly NO_TOOLS_RECOVERY_NOTE =
        '\n\n[System note: Native function/tool calling is disabled for this request. Do not emit native function calls; respond directly in text following the requested output format.]';

    /**
     * Wraps {@link BaseLLM.ChatCompletion} to recover once when a no-tools Gemini request fails
     * with `MALFORMED_FUNCTION_CALL` or `UNEXPECTED_TOOL_CALL` and zero visible text.
     *
     * Agentically-trained Gemini models (e.g. Gemini 3.7 / Gemini 4) occasionally emit native
     * function-call tokens on tool-heavy prose prompts even when no `tools` are declared; Google's
     * streaming endpoint suppresses the undeclared call and terminates with an empty stream. A
     * single non-streaming retry with a trailing clarification on the last user turn preserves the
     * cached prefix while steering the model back to text/JSON output.
     */
    public override async ChatCompletion(params: ChatParams): Promise<ChatResult> {
        const hasTools = Boolean(params.tools && params.tools.length > 0);
        if (hasTools) {
            return super.ChatCompletion(params);
        }

        const isStreaming = Boolean(params.streaming && params.streamingCallbacks && this.SupportsStreaming);
        if (!isStreaming) {
            const firstResult = await super.ChatCompletion(params);
            if (!params.cancellationToken?.aborted && this.isRecoverableUndeclaredToolCallFailure(firstResult)) {
                return this.retryAfterUndeclaredToolCall(params, firstResult);
            }
            return firstResult;
        }

        const originalCallbacks = params.streamingCallbacks;
        let emittedVisibleContent = false;
        let sawCompleteContent = false;
        let sawOnComplete = false;
        const proxiedCallbacks: StreamingChatCallbacks = {
            OnContent: originalCallbacks?.OnContent
                ? (content: string, isComplete: boolean) => {
                      if (isComplete) {
                          if (content.length > 0) {
                              emittedVisibleContent = true;
                              originalCallbacks.OnContent?.(content, false);
                          }
                          sawCompleteContent = true;
                          return;
                      }
                      if (content.length > 0) {
                          emittedVisibleContent = true;
                      }
                      originalCallbacks.OnContent?.(content, false);
                  }
                : undefined,
            OnComplete: originalCallbacks?.OnComplete
                ? () => {
                      sawOnComplete = true;
                  }
                : undefined,
            OnError: originalCallbacks?.OnError,
        };

        const proxiedParams: ChatParams = Object.assign(
            Object.create(Object.getPrototypeOf(params)) as ChatParams,
            params,
            { streamingCallbacks: proxiedCallbacks }
        );
        const firstResult = await super.ChatCompletion(proxiedParams);

        if (
            !emittedVisibleContent &&
            !params.cancellationToken?.aborted &&
            this.isRecoverableUndeclaredToolCallFailure(firstResult)
        ) {
            const recovered = await this.retryAfterUndeclaredToolCall(params, firstResult);
            const recoveredContent = recovered.success ? recovered.data?.choices?.[0]?.message?.content : undefined;
            if (typeof recoveredContent === 'string' && recoveredContent.length > 0) {
                originalCallbacks?.OnContent?.(recoveredContent, false);
            }
            if ((sawCompleteContent || recovered.success) && !(params.cancellationToken?.aborted && !recovered.success)) {
                originalCallbacks?.OnContent?.('', true);
            }
            if (sawOnComplete || originalCallbacks?.OnComplete) {
                originalCallbacks?.OnComplete?.(recovered);
            }
            return recovered;
        }

        if (sawCompleteContent) {
            originalCallbacks?.OnContent?.('', true);
        }
        if (sawOnComplete) {
            originalCallbacks?.OnComplete?.(firstResult);
        }
        return firstResult;
    }

    /**
     * True when a failed no-tools result terminated with `MALFORMED_FUNCTION_CALL` or
     * `UNEXPECTED_TOOL_CALL` and is eligible for the single non-streaming recovery retry.
     */
    private isRecoverableUndeclaredToolCallFailure(result: ChatResult): boolean {
        if (result.success) {
            return false;
        }
        const details = result.modelSpecificResponseDetails as { finishReason?: unknown } | undefined;
        const finishReason = typeof details?.finishReason === 'string' ? details.finishReason : undefined;
        return finishReason !== undefined && GeminiLLM.UNDECLARED_TOOL_CALL_FINISH_REASONS.has(finishReason);
    }

    /**
     * Executes the single cache-preserving non-streaming recovery retry after a no-tools
     * `MALFORMED_FUNCTION_CALL` or `UNEXPECTED_TOOL_CALL`, combining token usage across both
     * attempts and recording recovery diagnostics on `modelSpecificResponseDetails`.
     */
    private async retryAfterUndeclaredToolCall(params: ChatParams, firstResult: ChatResult): Promise<ChatResult> {
        const details = firstResult.modelSpecificResponseDetails as { finishReason?: string } | undefined;
        const initialFinishReason = details?.finishReason ?? 'MALFORMED_FUNCTION_CALL';
        const retryParams: ChatParams = Object.assign(
            Object.create(Object.getPrototypeOf(params)) as ChatParams,
            params,
            {
                streaming: false,
                streamingCallbacks: undefined,
                messages: GeminiLLM.appendNoToolsRecoveryNote(params.messages),
            }
        );

        const retryResult = await this.nonStreamingChatCompletion(retryParams);
        if (!retryResult.success && params.cancellationToken?.aborted) {
            return this.BuildCancelledChatResult(firstResult.startTime ?? retryResult.startTime, {
                error: retryResult.exception,
                signal: params.cancellationToken,
                message: retryResult.errorMessage,
            });
        }
        if (retryResult.data && firstResult.data?.usage) {
            const combinedUsage = GeminiLLM.combineUsage(firstResult.data.usage, retryResult.data.usage);
            retryResult.data.usage = combinedUsage;
            const totalCached = combinedUsage.cacheReadTokens ?? 0;
            retryResult.cacheInfo = {
                cacheHit: totalCached > 0,
                cachedTokenCount: totalCached,
            };
        }
        retryResult.startTime = firstResult.startTime;
        retryResult.modelSpecificResponseDetails = {
            ...retryResult.modelSpecificResponseDetails,
            malformedFunctionCallRetry: true,
            initialFinishReason,
        };
        return retryResult;
    }

    /**
     * Returns a shallow copy of `messages` with {@link NO_TOOLS_RECOVERY_NOTE} appended to the
     * final user turn (or a new trailing user turn when the conversation does not end with one),
     * leaving `system` and all prior history untouched to preserve Gemini's implicit prompt cache.
     */
    private static appendNoToolsRecoveryNote(messages: ChatMessage[]): ChatMessage[] {
        const copy = messages.slice();
        const lastIndex = copy.length - 1;
        const last = lastIndex >= 0 ? copy[lastIndex] : undefined;
        if (last && last.role === 'user') {
            if (typeof last.content === 'string') {
                copy[lastIndex] = { ...last, content: `${last.content}${GeminiLLM.NO_TOOLS_RECOVERY_NOTE}` };
            } else if (Array.isArray(last.content)) {
                copy[lastIndex] = {
                    ...last,
                    content: [...last.content, { type: 'text', content: GeminiLLM.NO_TOOLS_RECOVERY_NOTE }],
                };
            }
            return copy;
        }
        copy.push({ role: 'user', content: GeminiLLM.NO_TOOLS_RECOVERY_NOTE.trim() });
        return copy;
    }

    /**
     * Sums two {@link ModelUsage} objects across an initial failed attempt and its recovery retry
     * so prompt/completion/cache accounting reflects every billed token.
     */
    private static combineUsage(first: ModelUsage, second: ModelUsage | undefined): ModelUsage {
        const combined = new ModelUsage(
            (first.promptTokens ?? 0) + (second?.promptTokens ?? 0),
            (first.completionTokens ?? 0) + (second?.completionTokens ?? 0)
        );
        combined.cacheReadTokens = (first.cacheReadTokens ?? 0) + (second?.cacheReadTokens ?? 0);
        if (first.cacheWriteTokens || second?.cacheWriteTokens) {
            combined.cacheWriteTokens = (first.cacheWriteTokens ?? 0) + (second?.cacheWriteTokens ?? 0);
        }
        if (typeof first.thinkingTokens === 'number' || typeof second?.thinkingTokens === 'number') {
            combined.thinkingTokens = (first.thinkingTokens ?? 0) + (second?.thinkingTokens ?? 0);
        }
        return combined;
    }

    /**
     * Recognizes framework volatile-state messages (`<mj-runtime-state>` /
     * `<mj-agent-specialization>`), preferring explicit `metadata.volatileState` via `BaseLLM`
     * and falling back to tag-prefix detection on plain user messages (matching `AnthropicLLM` and
     * `BedrockLLM`) unless `metadata.volatileState === false` explicitly opts out.
     */
    protected override isVolatileStateMessage(message: ChatMessage | undefined): boolean {
        if (super.isVolatileStateMessage(message)) {
            return true;
        }
        if (!message || message.role !== 'user') {
            return false;
        }
        const metadata = message.metadata as VolatileStateMessageMetadata | undefined;
        if (metadata?.volatileState === false) {
            return false;
        }
        const tagPattern = /^<mj-(?:runtime-state|agent-specialization)>/;
        if (typeof message.content === 'string') {
            return tagPattern.test(message.content.trimStart());
        }
        if (Array.isArray(message.content)) {
            const first = message.content[0];
            return Boolean(
                first
                && (first.type === 'text' || first.type === 'tool_result')
                && typeof first.content === 'string'
                && tagPattern.test(first.content.trimStart())
            );
        }
        return false;
    }

    /**
     * Shapes converted messages into the alternating `contents` Gemini accepts: consecutive turns of
     * one role are combined, and the conversation opens with a user turn (see
     * {@link GEMINI_LEADING_USER_TURN_TEXT}).
     *
     * Exceptions to combining:
     * - A model turn with nothing in it (an assistant message with no text, no calls and no
     *   reasoning) is dropped. It carries nothing, and Gemini rejects an empty turn. So is a user turn of only empty text.
     * - Two user turns with no function responses are kept apart by a
     *   {@link GEMINI_USER_TURN_SEPARATOR_TEXT} model turn, so each message is a cache boundary that
     *   the next request repeats. Function-response turns are never separated this way: a function
     *   response must follow the model turn that made the call.
     * - A framework volatile-state user message (identified via `BaseLLM.isVolatileStateMessage`,
     *   e.g. `<mj-runtime-state>`) following a plain user text turn is merged into that user turn
     *   rather than placed behind a synthetic {@link GEMINI_USER_TURN_SEPARATOR_TEXT} (`'OK'`) model
     *   turn. Inserting `'OK'` right after a user's question demotes the question into "past history"
     *   as already answered, causing smaller Gemini models (e.g. Flash-Lite) to misread `'OK'` as a
     *   user acknowledgment and skip action execution.
     * - A user turn that follows a function-response turn is kept as a turn of its own (even when it
     *   is a volatile-state message). Vertex AI rejects a turn whose function responses are followed
     *   by text with "Requests ending with a model turn are not supported", although the turn is the
     *   user's. Google AI Studio accepts both shapes. The agent loop sends exactly this: a tool turn,
     *   then its per-turn runtime-state message.
     */
    protected geminiMessageSpacing(messages: Content[], volatileStateIndices?: ReadonlySet<number>): Content[] {
        const result: Content[] = [];
        for (let i = 0; i < messages.length; i++) {
            const message = messages[i];
            if (GeminiLLM.isEmptyModelTurn(message) || GeminiLLM.isEmptyUserTextTurn(message)) {
                continue;
            }
            const current = result[result.length - 1];
            const isVolatileState = volatileStateIndices?.has(i) === true;
            if (current && GeminiLLM.areSeparateUserTextTurns(current, message) && !isVolatileState) {
                result.push({ role: 'model', parts: [{ text: GEMINI_USER_TURN_SEPARATOR_TEXT }] });
                result.push({ role: message.role, parts: [...(message.parts ?? [])] });
            } else if (current && current.role === message.role && !GeminiLLM.endsFunctionResponseTurn(current, message)) {
                current.parts = [...(current.parts ?? []), ...(message.parts ?? [])];
            } else {
                result.push({ role: message.role, parts: [...(message.parts ?? [])] });
            }
        }
        if (result.length > 0 && result[0].role === 'model') {
            result.unshift({ role: 'user', parts: [{ text: GEMINI_LEADING_USER_TURN_TEXT }] });
        }
        return result;
    }

    /**
     * Converts non-system MJ messages to Gemini `Content` turns, preserving volatile-state markers
     * across spacing so `<mj-runtime-state>` merges into a preceding user text turn without an
     * intervening synthetic `'OK'` model turn, then prepends the cache anchor.
     */
    private prepareGeminiContents(noSystemMessages: ChatMessage[], modelName: string): Content[] {
        const signatureOrigin = this.thoughtSignatureOrigin(modelName);
        const volatileStateIndices = new Set<number>();
        const convertedMessages = noSystemMessages.map((m, i) => {
            if (this.isVolatileStateMessage(m)) {
                volatileStateIndices.add(i);
            }
            return GeminiLLM.MapMJMessageToGeminiHistoryEntry(m, signatureOrigin);
        });
        return this.withCacheAnchor(this.geminiMessageSpacing(convertedMessages, volatileStateIndices));
    }

    /**
     * Opens shaped `contents` with the fixed {@link GEMINI_LEADING_USER_TURN_TEXT} turn and a
     * {@link GEMINI_USER_TURN_SEPARATOR_TEXT} model turn — the prompt-cache anchor every request of a
     * conversation shares past the system instruction. Contents that already open with that turn
     * (`geminiMessageSpacing` adds it before a leading model turn) and empty contents are returned as they are.
     */
    protected withCacheAnchor(contents: Content[]): Content[] {
        if (contents.length === 0 || GeminiLLM.isLeadingUserTurn(contents[0])) {
            return contents;
        }
        return [
            { role: 'user', parts: [{ text: GEMINI_LEADING_USER_TURN_TEXT }] },
            { role: 'model', parts: [{ text: GEMINI_USER_TURN_SEPARATOR_TEXT }] },
            ...contents
        ];
    }

    /**
     * Whether a turn is a user turn whose only content is empty text. Gemini treats empty text as absent, so after the
     * cache-anchor turns such a request would end with the anchor's model turn and be rejected ("Requests ending with a
     * model turn are not supported"). Dropped like an empty model turn; a request left with no turns sends
     * {@link GEMINI_LEADING_USER_TURN_TEXT} as its message.
     */
    private static isEmptyUserTextTurn(content: Content): boolean {
        const parts = content.parts ?? [];
        return content.role === 'user' && parts.every((p) => p.text === '' && Object.keys(p).length === 1);
    }

    /** Whether a turn already is the fixed opening user turn. */
    private static isLeadingUserTurn(content: Content): boolean {
        const parts = content.parts ?? [];
        return content.role === 'user' && parts.length === 1 && parts[0].text === GEMINI_LEADING_USER_TURN_TEXT;
    }

    /** Whether a turn is a model turn with nothing in it: no parts, or only empty text with no signature. */
    private static isEmptyModelTurn(content: Content): boolean {
        return content.role === 'model'
            && (content.parts ?? []).every((p) => p.text === '' && !p.thoughtSignature && !p.thought && Object.keys(p).length === 1);
    }

    /** Whether two adjacent turns are both user turns without function responses, to be kept apart by a separator. */
    private static areSeparateUserTextTurns(current: Content, next: Content): boolean {
        const hasResponses = (c: Content) => (c.parts ?? []).some((p) => !!p.functionResponse);
        return current.role === 'user' && next.role === 'user' && !hasResponses(current) && !hasResponses(next);
    }

    /** Whether `next` is a user turn of other parts after a function-response turn, and so must stay separate. */
    private static endsFunctionResponseTurn(current: Content, next: Content): boolean {
        const hasResponses = (c: Content) => (c.parts ?? []).some((p) => !!p.functionResponse);
        return current.role === 'user' && hasResponses(current) && !(next.parts ?? []).every((p) => !!p.functionResponse);
    }

    /**
     * Splits shaped `contents` into the chat history and the message to send. The SDK sends the
     * message as a user turn, so only a user turn is taken off the end. A conversation that ends
     * with a model turn keeps it in the history and sends {@link GEMINI_TRAILING_USER_TURN_TEXT};
     * one with no turns at all sends {@link GEMINI_LEADING_USER_TURN_TEXT}, since Vertex AI rejects
     * an empty message ("Model input cannot be empty").
     */
    protected SplitForSend(contents: Content[]): { history: Content[]; message: Part[] } {
        const last = contents[contents.length - 1];
        if (!last) {
            return { history: [], message: [{ text: GEMINI_LEADING_USER_TURN_TEXT }] };
        }
        if (last.role === 'model') {
            return { history: contents, message: [{ text: GEMINI_TRAILING_USER_TURN_TEXT }] };
        }
        return { history: contents.slice(0, -1), message: last.parts?.length ? last.parts : [{ text: GEMINI_LEADING_USER_TURN_TEXT }] };
    }

    /**
     * Implementation of non-streaming chat completion for Gemini
     */
    protected async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        const startTime = new Date();
        try {
            // For text-only input, use the gemini-pro model
            const modelName = params.model || "gemini-pro";
            
            // Filter out system messages and extract system instruction content
            const noSystemMessages = params.messages.filter(m => m.role !== 'system');
            const sysPrompts = params.messages.filter(m => m.role === 'system');
            const systemInstructionText = sysPrompts.length > 0
                ? sysPrompts.map(m => GeminiLLM.mjContentToSystemInstructionText(m.content)).join('\n\n')
                : '';

            // Convert all non-system messages and apply role alternation
            const tempMessages = this.prepareGeminiContents(noSystemMessages, modelName);

            // All but the last user turn go in the history; that turn is the message sent. The system
            // prompt is passed via systemInstruction (below), NOT bundled into the user message —
            // bundling put the stable prompt AFTER the variable history, defeating Gemini's implicit
            // prompt caching.
            const { history, message: finalMessageParts } = this.SplitForSend(tempMessages);

            // Sampling + response-format options, shaped for the model's version (see buildGenerationOptions)
            const modelOptions = this.buildGenerationOptions(params, modelName);

            // Ensure Gemini client is initialized
            const client = await this.ensureGeminiClient();

            // Pass the system prompt as systemInstruction (a plain string — a string[] is invalid and
            // was the original reason this was bundled into the message). It becomes the stable,
            // cacheable prefix so Gemini's implicit cache can engage across turns.
            // NOTE: @google/genai's sendMessage `config` REPLACES (not merges) the session config, so
            // systemInstruction must ride in the per-request config (modelOptions) — that's the one
            // that applies, and the session config is never sent. The same holds for thinkingConfig.
            const requestConfig: Record<string, unknown> = { ...modelOptions };
            if (systemInstructionText) {
                requestConfig.systemInstruction = systemInstructionText;
            }
            this.applyToolParams(requestConfig, params);
            this.applyThinkingConfig(requestConfig, modelName, params.effortLevel);
            this.applyCancellationToken(requestConfig, params.cancellationToken);

            const result = await this.sendWithThinkingFallback(modelName, requestConfig, params.cancellationToken, config =>
                client.chats.create({ model: modelName, history }).sendMessage({ message: finalMessageParts, config })
            );

            // Check for blocked response or empty candidates
            if (!result.candidates || result.candidates.length === 0) {
                // Response was blocked or failed - check promptFeedback for details
                const blockReason = (result as any).promptFeedback?.blockReason;
                const safetyRatings = (result as any).promptFeedback?.safetyRatings;

                let errorMessage = 'No output received from model';
                if (blockReason) {
                    errorMessage += `: Blocked (${blockReason})`;
                    if (safetyRatings && safetyRatings.length > 0) {
                        const blockedCategories = safetyRatings
                            .filter((r: any) => r.blocked)
                            .map((r: any) => r.category)
                            .join(', ');
                        if (blockedCategories) {
                            errorMessage += ` - Categories: ${blockedCategories}`;
                        }
                    }
                } else if (result.usageMetadata?.candidatesTokenCount === 0) {
                    errorMessage += ': Model returned 0 completion tokens (possible timeout or internal error)';
                }

                throw new Error(errorMessage);
            }

            // Check finishReason for blocking or errors
            const candidate = result.candidates[0];
            const finishReason = (candidate as any).finishReason;

            // Detect problematic finishReasons that indicate the response should not be used
            if (finishReason && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'MODEL_ARMOR'].includes(finishReason)) {
                const safetyRatings = (candidate as any).safetyRatings || [];
                const blockedCategories = safetyRatings
                    .filter((r: any) => r.blocked || (r.probability && ['HIGH', 'MEDIUM'].includes(r.probability)))
                    .map((r: any) => `${r.category}(${r.probability})`)
                    .join(', ');

                throw new Error(`Content blocked by model: ${finishReason}${blockedCategories ? ` - ${blockedCategories}` : ''}`);
            }

            // Every visible text part, not only the first: a turn can split its answer across parts.
            const rawContent = (candidate.content?.parts ?? []).filter(part => part.text && !part.thought).map(part => part.text).join('');
            const thinking = (candidate.content?.parts ?? []).filter(part => part.thought && part.text).map(part => part.text).join('');
            const toolCalls = this.extractToolCalls(candidate.content?.parts, this.thoughtSignatureOrigin(modelName));
            const reasoning = GeminiLLM.extractReasoning(candidate.content?.parts, this.thoughtSignatureOrigin(modelName));

            // Extract thinking content if present before checking for empty visible output, so a
            // whitespace-only reply or a response containing only <think>...</think> (or thought:true
            // parts with no visible answer) is caught as an empty completion rather than succeeding
            // with content: "".
            let content: string = rawContent.trim();
            let thinkingContent: string | undefined = undefined;
            if (content.startsWith('<think>') && content.includes('</think>')) {
                // extract thinking content
                const thinkStart = content.indexOf('<think>') + '<think>'.length;
                const thinkEnd = content.indexOf('</think>');
                thinkingContent = content.substring(thinkStart, thinkEnd).trim();
                // remove thinking content from main content
                content = content.substring(thinkEnd + '</think>'.length).trim();
            }
            else {
                thinkingContent = thinking;
            }

            const geminiUsage = GeminiLLM.usageFromMetadata(result.usageMetadata);

            // Check if we got empty visible output despite no blocking. A native tool call IS output,
            // and a forced/clean tool-call turn legitimately carries no text at all — so tool calls
            // satisfy this check just as text does. A rejected tool call is an answer the tool loop
            // must correct (only for a request that declared tools). Thought-only output (spending
            // thinking tokens with zero visible text and zero tool calls) is NOT valid output and must
            // fail so AIPromptRunner can retry or fail over.
            const rejectedCall = params.tools?.length ? GeminiLLM.rejectedToolCallReason(finishReason) : undefined;
            if (!content && !toolCalls && !rejectedCall) {
                return this.buildEmptyOutputChatResult({
                    startTime,
                    modelName,
                    streaming: false,
                    finishReason,
                    usage: geminiUsage,
                    usageMetadata: result.usageMetadata,
                    hasThinking: Boolean(thinkingContent && thinkingContent.trim().length > 0),
                    rawResponse: result,
                });
            }

            const endTime = new Date();
            const geminiCachedTokens = geminiUsage.cacheReadTokens ?? 0;

            this.logCacheDiagnostics(
                'non-streaming',
                this.buildCacheDiagContext(modelName, systemInstructionText, history.length),
                result.usageMetadata
            );

            return {
                success: true,
                statusText: "OK",
                startTime: startTime,
                endTime: endTime,
                timeElapsed: endTime.getTime() - startTime.getTime(),
                cacheInfo: {
                    cacheHit: geminiCachedTokens > 0,
                    cachedTokenCount: geminiCachedTokens
                },
                data: {
                    choices: [{
                        message: {
                            role: 'assistant',
                            content: content,
                            thinking: thinkingContent || undefined,
                            toolCalls: toolCalls,
                            ...(reasoning ? { reasoning } : {})
                        },
                        // Tool calls and Gemini's "tried to call a tool but the call was unreadable" cases
                        // have their own markers; every other reason goes through NormalizeFinishReason.
                        finish_reason: toolCalls ? CHAT_FINISH_REASON_TOOL_CALLS : (rejectedCall ?? NormalizeFinishReason(finishReason)),
                        index: 0,
                        ...(rejectedCall && candidate.finishMessage ? { finishMessage: candidate.finishMessage } : {})
                    }],
                    usage: geminiUsage
                },
                // Full native Gemini response (circular-safe) for review/audit — includes
                // usageMetadata (cachedContentTokenCount etc.) and candidate/safety details.
                modelSpecificResponseDetails: {
                    provider: 'google',
                    model: modelName,
                    raw: ToJSONSafe(result)
                },
                errorMessage: "",
                exception: null,
            }
        }
        catch (e) {
            // Node's fetch, which @google/genai uses, rejects with an AbortError when the signal fires.
            if (this.IsCancellationError(e, params.cancellationToken)) {
                return this.BuildCancelledChatResult(startTime, { error: e, signal: params.cancellationToken });
            }
            return {
                success: false,
                statusText: e && e.message ? e.message : "Error",
                startTime: new Date(),
                endTime: new Date(),
                timeElapsed: 0,
                data: {
                    choices: [],
                    usage: new ModelUsage(0, 0) // Gemini doesn't provide detailed token usage
                },
                errorMessage: e.message,
                exception: e,
                errorInfo: ErrorAnalyzer.analyzeError(e, 'Gemini')
            }
        }
    }

    /**
     * Maps the neutral {@link ChatParams.tools} onto Gemini's `tools` / `toolConfig` request fields.
     *
     * Uses `parametersJsonSchema` rather than `parameters`: the neutral surface already speaks JSON
     * Schema, and `parameters` is Gemini's older OpenAPI-subset shape (the two are mutually
     * exclusive). Gemini spells "must call something" as `ANY` and has no per-request parallelism
     * switch, so {@link ChatParams.parallelToolCalls} has no mapping here.
     *
     * @param requestConfig The request config being assembled (mutated in place)
     * @param params The chat params for this request
     */
    private applyToolParams(requestConfig: Record<string, unknown>, params: ChatParams): void {
        if (!params.tools || params.tools.length === 0) {
            return;
        }

        const functionDeclarations: FunctionDeclaration[] = params.tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            parametersJsonSchema: tool.inputSchema
        }));
        const tools: ToolListUnion = [{ functionDeclarations }];
        requestConfig.tools = tools;

        if (params.toolChoice !== undefined) {
            const toolConfig: ToolConfig = { functionCallingConfig: this.mapToolChoice(params.toolChoice) };
            requestConfig.toolConfig = toolConfig;
        }

        // Gemini always allows parallel calls, so only a request to turn them off goes unmet.
        if (params.parallelToolCalls === false) {
            console.warn('Gemini provider does not support turning parallel tool calls off, ignoring parallelToolCalls=false');
        }
    }

    /**
     * Translates a neutral tool choice into Gemini's `functionCallingConfig`.
     *
     * @param choice The neutral tool choice
     * @returns Gemini's function-calling config
     */
    private mapToolChoice(choice: NonNullable<ChatParams['toolChoice']>): { mode: FunctionCallingConfigMode; allowedFunctionNames?: string[] } {
        if (choice === 'none') {
            return { mode: FunctionCallingConfigMode.NONE };
        }
        if (choice === 'required') {
            return { mode: FunctionCallingConfigMode.ANY };
        }
        if (choice === 'auto') {
            return { mode: FunctionCallingConfigMode.AUTO };
        }
        // Named tool: Gemini forces a call and restricts the candidate set to that one name.
        return { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: [choice.name] };
    }

    /**
     * The serving endpoint a thought signature from this driver is valid on. Vertex overrides it.
     */
    protected get ThoughtSignatureEndpoint(): string {
        return 'gemini-api';
    }

    /** Endpoint plus model — the scope a thought signature validates in. */
    protected thoughtSignatureOrigin(modelName: string): string {
        return `${this.ThoughtSignatureEndpoint}:${modelName}`;
    }

    /**
     * The normalized finish reason for a tool call Gemini rejected — `MALFORMED_FUNCTION_CALL` (the
     * call could not be read) or `UNEXPECTED_TOOL_CALL` (a call to a tool the request did not offer)
     * — or undefined for any other finish reason.
     */
    private static rejectedToolCallReason(finishReason: string | undefined): string | undefined {
        switch (finishReason) {
            case 'MALFORMED_FUNCTION_CALL': return CHAT_FINISH_REASON_MALFORMED_TOOL_CALL;
            case 'UNEXPECTED_TOOL_CALL': return CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL;
            default: return undefined;
        }
    }

    /**
     * Pulls `functionCall` parts out of a Gemini candidate and normalizes them.
     *
     * Gemini does not always populate a call `id`, so one is synthesized from the tool name and the
     * call's position in the turn. It must be stable, because it is what the matching
     * `functionResponse` echoes back.
     *
     * @param parts The candidate's content parts
     * @param signatureOrigin Where this response's thought signatures validate (see {@link thoughtSignatureOrigin})
     * @returns The normalized calls, or undefined when the model called nothing
     */
    private extractToolCalls(parts: Part[] | undefined, signatureOrigin: string): ChatToolCall[] | undefined {
        const calls: ChatToolCall[] = [];
        for (const part of parts ?? []) {
            const call = part.functionCall;
            if (!call?.name) {
                continue;
            }
            calls.push({
                id: call.id || `${call.name}_${calls.length}`,
                name: call.name,
                arguments: call.args ?? {},
                // Gemini 3 signs each function-call part; a replayed call without its signature is
                // rejected (HTTP 400). Keep it so history round-trips.
                ...(part.thoughtSignature
                    ? { providerMetadata: { thoughtSignature: part.thoughtSignature, [THOUGHT_SIGNATURE_ORIGIN_KEY]: signatureOrigin } }
                    : {})
            });
        }
        return calls.length > 0 ? calls : undefined;
    }

    /**
     * Attach the caller's cancellation token to a Gemini per-request config. @google/genai reads
     * `GenerateContentConfig.abortSignal` and forwards it to the underlying `fetch` call, so an
     * abort tears down the HTTP socket instead of merely abandoning the promise.
     */
    private applyCancellationToken(requestConfig: Record<string, unknown>, token: AbortSignal | undefined): void {
        if (token) {
            requestConfig.abortSignal = token;
        }
    }

    /**
     * Model + field pairs already warned about, so a prompt that sets `temperature` on every call
     * logs once per process instead of once per request.
     */
    private static readonly _warnedUnsupportedSampling = new Set<string>();
    /** Models already warned about dropping JSON responseMimeType alongside native tools. */
    private static readonly _warnedToolsWithJsonMode = new Set<string>();

    /**
     * Builds the per-request generation options: sampling, stop sequences, seed, response format.
     *
     * Sampling fields depend on the model's version. Models before Gemini 3.6 keep the original
     * shape (`temperature` defaulting to 0.5, `topP`, `topK`) because they still honor it. Every
     * other model gets none of the three: Google ignores them since Gemini 3.6 Flash and upcoming
     * models reject them with a 400, so a caller-supplied value is dropped with a one-time warning.
     *
     * A `ModelSpecific` response format is merged in after this gate, so it can still set these
     * fields explicitly; that is the caller's deliberate override.
     */
    private buildGenerationOptions(params: ChatParams, modelName: string): Record<string, unknown> {
        const modelOptions: Record<string, unknown> = {};

        if (AcceptsCustomSampling(modelName)) {
            modelOptions.temperature = params.temperature ?? 0.5;
            if (params.topP != null) {
                modelOptions.topP = params.topP;
            }
            if (params.topK != null) {
                modelOptions.topK = params.topK;
            }
        } else {
            this.warnUnsupportedSampling(modelName, 'temperature', params.temperature);
            this.warnUnsupportedSampling(modelName, 'topP', params.topP);
            this.warnUnsupportedSampling(modelName, 'topK', params.topK);
        }

        const hasTools = Boolean(params.tools && params.tools.length > 0);

        // Provider options (e.g. a thinkingConfig) ride along with JSON too, not only ModelSpecific.
        if (params.modelSpecificResponseFormat && (params.responseFormat === 'ModelSpecific' || params.responseFormat === 'JSON')) {
            Object.assign(modelOptions, params.modelSpecificResponseFormat);
        }
        if (params.responseFormat === 'JSON') {
            if (hasTools) {
                // Gemini rejects combining JSON structured-output fields (responseMimeType / responseSchema /
                // responseJsonSchema) with functionDeclarations (HTTP 400). Tools win — mirroring
                // CerebrasLLM and GroqLLM — while preserving non-MIME options like thinkingConfig.
                delete modelOptions.responseMimeType;
                delete modelOptions.responseSchema;
                delete modelOptions.responseJsonSchema;
                this.warnToolsWithJsonModeOnce(modelName);
            } else {
                modelOptions.responseMimeType = 'application/json';
            }
        } else if (
            hasTools &&
            (modelOptions.responseMimeType === 'application/json' ||
                modelOptions.responseSchema !== undefined ||
                modelOptions.responseJsonSchema !== undefined)
        ) {
            delete modelOptions.responseMimeType;
            delete modelOptions.responseSchema;
            delete modelOptions.responseJsonSchema;
            this.warnToolsWithJsonModeOnce(modelName);
        }

        // Apply the caller's budget after provider-specific defaults so a format override cannot raise it.
        if (params.maxOutputTokens != null) {
            const configured = modelOptions.maxOutputTokens;
            modelOptions.maxOutputTokens = typeof configured === 'number' && configured > 0
                ? Math.min(configured, params.maxOutputTokens)
                : params.maxOutputTokens;
        }
        if (params.stopSequences != null && params.stopSequences.length > 0) {
            modelOptions.stopSequences = params.stopSequences;
        }
        if (params.seed != null) {
            modelOptions.seed = params.seed;
        }

        // Gemini doesn't support these parameters - warn if provided
        if (params.frequencyPenalty != null) {
            console.warn('Gemini provider does not support frequencyPenalty parameter, ignoring');
        }
        if (params.presencePenalty != null) {
            console.warn('Gemini provider does not support presencePenalty parameter, ignoring');
        }
        if (params.minP != null) {
            console.warn('Gemini provider does not support minP parameter, ignoring');
        }

        return modelOptions;
    }

    private warnUnsupportedSampling(modelName: string, field: 'temperature' | 'topP' | 'topK', value: number | undefined): void {
        if (value == null) {
            return;
        }
        const key = `${modelName}:${field}`;
        if (GeminiLLM._warnedUnsupportedSampling.has(key)) {
            return;
        }
        GeminiLLM._warnedUnsupportedSampling.add(key);
        console.warn(`Gemini model ${modelName} does not accept a custom ${field}; omitting it so the model uses its default sampling.`);
    }

    private warnToolsWithJsonModeOnce(modelName: string): void {
        if (GeminiLLM._warnedToolsWithJsonMode.has(modelName)) {
            return;
        }
        GeminiLLM._warnedToolsWithJsonMode.add(modelName);
        console.warn(
            `GeminiLLM: omitting responseMimeType ('application/json') from requests to '${modelName}' ` +
            `that declare tools — Gemini rejects combining JSON mode with function calling.`
        );
    }

    /**
     * Thinking settings a model rejected in this process, mapped to what was sent instead (`null`
     * for no setting). Keyed by driver, model and setting, so a rejected `MINIMAL` does not stop
     * `HIGH` being sent, and a rejection through one driver does not affect another.
     */
    private static readonly _thinkingReplacements = new Map<string, ThinkingConfig | null>();
    /** Thinking warnings already logged, so each is logged once per process. */
    private static readonly _warnedThinking = new Set<string>();

    private thinkingReplacementKey(modelName: string, config: ThinkingConfig): string {
        // Sorted keys, so the same setting with its keys in another order hits the same memo.
        return `${this.constructor.name}|${modelName}|${JSON.stringify(config, Object.keys(config).sort())}`;
    }

    /**
     * Puts the `thinkingConfig` for `effortLevel` on the request (see {@link ResolveGeminiThinkingConfig}),
     * or what replaced it after the model rejected it earlier in this process. With no usable effort, a
     * `thinkingConfig` already on the request (from `modelSpecificResponseFormat`) gets the same
     * replacement, so a rejected setting is not re-sent on every call. An effort that cannot be used is
     * reported once.
     */
    private applyThinkingConfig(requestConfig: Record<string, unknown>, modelName: string, effortLevel: string | undefined): void {
        const resolution = ResolveGeminiThinkingConfig(modelName, effortLevel);
        if (resolution.Ignored) {
            this.warnThinkingOnce(`${modelName}:${resolution.Ignored}`, `Gemini: ${resolution.Ignored}; sending no thinking setting, so the model thinks at its default.`);
        }
        const supplied = requestConfig.thinkingConfig as ThinkingConfig | undefined;
        const wanted = resolution.Config ?? supplied;
        if (!wanted) {
            return;
        }
        const key = this.thinkingReplacementKey(modelName, wanted);
        const config = GeminiLLM._thinkingReplacements.has(key) ? GeminiLLM._thinkingReplacements.get(key) : wanted;
        if (config) {
            requestConfig.thinkingConfig = config;
        } else if (!supplied || wanted === supplied) {
            delete requestConfig.thinkingConfig;
        }
        // Otherwise the effort's own setting was rejected with nothing to fall back to, and the caller's
        // `thinkingConfig` stays, as it would have with no effort level.
    }

    /**
     * Sends a request, and when it carried a thinking setting and Google answered 400, sends it once
     * more with the setting's fallback (see {@link GeminiThinkingFallback}: `LOW` for a rejected
     * `MINIMAL`, otherwise none). Which levels a model accepts varies (Gemini 3.8 Flash rejects
     * `MINIMAL`), so an unsupported level must not fail the request. When the retry succeeds, the
     * rejected setting is replaced for this driver and model for the rest of the process; when it also
     * fails, the 400 had another cause, so the original error is thrown and nothing is remembered.
     */
    private async sendWithThinkingFallback<T>(
        modelName: string,
        requestConfig: Record<string, unknown>,
        cancellationToken: AbortSignal | undefined,
        send: (config: Record<string, unknown>) => Promise<T>
    ): Promise<T> {
        try {
            return await send(requestConfig);
        } catch (error) {
            const { thinkingConfig, ...withoutThinking } = requestConfig as Record<string, unknown> & { thinkingConfig?: ThinkingConfig };
            if (!thinkingConfig || !(error instanceof ApiError) || error.status !== 400 || cancellationToken?.aborted) {
                throw error;
            }
            const fallback = GeminiThinkingFallback(thinkingConfig);
            let result: T;
            try {
                result = await send(fallback ? { ...withoutThinking, thinkingConfig: fallback } : withoutThinking);
            } catch {
                throw error;
            }
            GeminiLLM._thinkingReplacements.set(this.thinkingReplacementKey(modelName, thinkingConfig), fallback ?? null);
            this.warnThinkingOnce(this.thinkingReplacementKey(modelName, thinkingConfig),
                `Gemini model ${modelName} rejected thinking setting ${JSON.stringify(thinkingConfig)} (${error.message}); ` +
                `sending ${fallback ? JSON.stringify(fallback) : 'no thinking setting'} instead for the rest of the process.`);
            return result;
        }
    }

    private warnThinkingOnce(key: string, message: string): void {
        if (GeminiLLM._warnedThinking.has(key)) {
            return;
        }
        GeminiLLM._warnedThinking.add(key);
        console.warn(message);
    }

    /**
     * Normalizes Gemini usage to the {@link ModelUsage} contract.
     *
     * - `promptTokenCount` includes cached tokens, reported separately as `cachedContentTokenCount`,
     *   so the cached count is subtracted (clamped at 0) and recorded as `cacheReadTokens`. Gemini
     *   reports no separate cache-write charge.
     * - `candidatesTokenCount` leaves out thinking, which Google counts in `thoughtsTokenCount` and
     *   bills as output, so completion tokens are the sum of the two.
     */
    private static usageFromMetadata(metadata: GenerateContentResponseUsageMetadata | undefined): ModelUsage {
        const cached = metadata?.cachedContentTokenCount ?? 0;
        const usage = new ModelUsage(
            Math.max(0, (metadata?.promptTokenCount ?? 0) - cached),
            (metadata?.candidatesTokenCount ?? 0) + (metadata?.thoughtsTokenCount ?? 0)
        );
        usage.cacheReadTokens = cached;
        if (typeof metadata?.thoughtsTokenCount === 'number') {
            usage.thinkingTokens = Math.max(0, metadata.thoughtsTokenCount);
        }
        return usage;
    }

    /**
     * Builds a retriable failed {@link ChatResult} when Gemini returns zero visible text and zero
     * tool calls (including thought-only responses where thinking consumed all output tokens).
     * Preserves token usage and rich provider diagnostics so `AIPromptRunner` can retry/fail over
     * while recording accurate accounting and audit details.
     */
    private buildEmptyOutputChatResult(options: {
        startTime: Date;
        modelName: string;
        streaming: boolean;
        finishReason: string | undefined;
        usage: ModelUsage;
        usageMetadata: GenerateContentResponseUsageMetadata | undefined;
        hasThinking: boolean;
        rawResponse: unknown;
    }): ChatResult {
        const endTime = new Date();
        const promptTokens = options.usageMetadata?.promptTokenCount ?? options.usage.promptTokens ?? 0;
        const candidatesTokens = options.usageMetadata?.candidatesTokenCount ?? 0;
        const thoughtsTokens = options.usageMetadata?.thoughtsTokenCount ?? 0;
        const thinkingOnly = options.hasThinking || thoughtsTokens > 0;
        const streamLabel = options.streaming ? ' in streaming response' : '';
        const thoughtNote = thinkingOnly ? 'thought-only response; ' : '';
        const errorMessage =
            `No output received from model${streamLabel} (` +
            `${thoughtNote}finishReason: ${options.finishReason || 'none'}, ` +
            `promptTokens: ${promptTokens}, ` +
            `completionTokens: ${candidatesTokens}, ` +
            `thoughtsTokens: ${thoughtsTokens})`;
        const error = new Error(errorMessage);
        const errorResult = new ChatResult(false, options.startTime, endTime);
        errorResult.statusText = 'No output received';
        errorResult.errorMessage = errorMessage;
        errorResult.exception = error;
        errorResult.errorInfo = ErrorAnalyzer.analyzeError(error, 'Gemini');
        errorResult.data = {
            choices: [],
            usage: options.usage,
        };
        errorResult.modelSpecificResponseDetails = {
            provider: 'google',
            model: options.modelName,
            ...(options.streaming ? { streaming: true } : {}),
            finishReason: options.finishReason ?? null,
            thinkingOnly,
            promptTokenCount: promptTokens,
            candidatesTokenCount: candidatesTokens,
            thoughtsTokenCount: thoughtsTokens,
            raw: ToJSONSafe(options.rawResponse),
        };
        return errorResult;
    }

    /**
     * Reset streaming state for a new request
     */
    protected resetStreamingState(): void {
        this._streamingState = {
            accumulatedThinking: '',
            inThinkingBlock: false,
            pendingContent: '',
            thinkingComplete: false,
            modelName: '',
            lastFinishReason: undefined,
            lastUsageMetadata: undefined
        };
    }

    /**
     * Create a streaming request for Gemini
     */
    protected async createStreamingRequest(params: ChatParams): Promise<any> {
        // Reset streaming state for new request
        this.resetStreamingState();
        const modelName = params.model || "gemini-pro";
        this._streamingState.modelName = modelName;

        // Filter out system messages and extract system instruction content
        const noSystemMessages = params.messages.filter(m => m.role !== 'system');
        const sysPrompts = params.messages.filter(m => m.role === 'system');
        const systemInstructionText = sysPrompts.length > 0
            ? sysPrompts.map(m => GeminiLLM.mjContentToSystemInstructionText(m.content)).join('\n\n')
            : '';

        // Convert all non-system messages and apply role alternation
        const tempMessages = this.prepareGeminiContents(noSystemMessages, modelName);

        // All but the last user turn go in the history; that turn is the message sent (see SplitForSend).
        const { history, message: finalMessageParts } = this.SplitForSend(tempMessages);

        // Capture the request's cacheable-prefix info so the final streamed chunk's usage can be
        // logged next to it (GEMINI_CACHE_DEBUG only; processStreamingChunk reads this).
        this._cacheDiagContext = process.env.GEMINI_CACHE_DEBUG
            ? this.buildCacheDiagContext(modelName, systemInstructionText, history.length)
            : null;

        // System prompt is passed via systemInstruction (below), NOT bundled into the user message
        // — bundling defeats Gemini's implicit prompt caching (stable prompt ends up after the
        // variable history).

        // Sampling + response-format options, shaped for the model's version (see buildGenerationOptions)
        const modelOptions = this.buildGenerationOptions(params, modelName);

        // Ensure Gemini client is initialized
        const client = await this.ensureGeminiClient();

        // systemInstruction (a plain string) is the stable, cacheable prefix. It must ride in the
        // per-request config since @google/genai's sendMessage config REPLACES the session config;
        // so must thinkingConfig.
        const requestConfig: Record<string, unknown> = { ...modelOptions };
        if (systemInstructionText) {
            requestConfig.systemInstruction = systemInstructionText;
        }
        this.applyToolParams(requestConfig, params);
        this.applyThinkingConfig(requestConfig, modelName, params.effortLevel);
        this.applyCancellationToken(requestConfig, params.cancellationToken);

        // Send the latest user message (streaming); system prompt rides in requestConfig. A rejected
        // request throws here, before any chunk, so the thinking fallback works as it does above.
        const streamResult = await this.sendWithThinkingFallback(modelName, requestConfig, params.cancellationToken, config =>
            client.chats.create({ model: modelName, history }).sendMessageStream({ message: finalMessageParts, config })
        );
        
        // Return the stream for the for-await loop to work
        return streamResult;
    }
    
    /**
     * Process a streaming chunk from Gemini
     */
    protected processStreamingChunk(chunk: any): {
        content: string;
        finishReason?: string;
        usage?: any;
    } {
        let content = '';
        let finishReason = undefined;

        // @google/genai shapes Candidate.content as a Content OBJECT (`{ parts: Part[] }`),
        // not an array as the legacy @google/generative-ai SDK did. The old `content[0].parts`
        // access always resolved to undefined on the new SDK, so the guard failed on every
        // chunk and no text was ever appended -- that's why streaming appeared dead.
        //
        // A single chunk's `parts` array can also mix reasoning ({thought:true, text}) and
        // answer ({text}) parts. Split them the same way the non-streaming path does, so
        // the reasoning summary never leaks into the user-visible stream.
        const parts: Array<{ text?: string; thought?: boolean }> | undefined =
            chunk?.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
            let visibleTextAdded = false;
            for (const part of parts) {
                if (!part?.text) continue;
                if (part.thought) {
                    this._streamingState.accumulatedThinking += part.text;
                } else {
                    this._streamingState.pendingContent += part.text;
                    visibleTextAdded = true;
                }
            }
            if (visibleTextAdded) {
                content = this.processThinkingInStreamingContent();
            }
        }

        // Check for finish reason if available
        if (chunk?.candidates?.[0]?.finishReason) {
            finishReason = chunk.candidates[0].finishReason;
            this._streamingState.lastFinishReason = finishReason;
        }

        // Extract usage from chunk if available (appears on final chunk).
        let usage = null;
        if (chunk.usageMetadata) {
            this._streamingState.lastUsageMetadata = chunk.usageMetadata;
            usage = GeminiLLM.usageFromMetadata(chunk.usageMetadata);

            // Usage only appears on the final chunk — log the cache diagnostic once here.
            this.logCacheDiagnostics('streaming', this._cacheDiagContext, chunk.usageMetadata);
        }

        return {
            content,
            finishReason,
            usage
        };
    }

    /**
     * Builds a {@link GeminiCacheDiagContext} snapshot for the current request. Cheap (one djb2
     * pass over the system prompt); only called when GEMINI_CACHE_DEBUG is set.
     */
    private buildCacheDiagContext(modelName: string, systemInstructionText: string, historyLength: number): GeminiCacheDiagContext {
        return {
            model: modelName,
            systemInstructionChars: systemInstructionText?.length ?? 0,
            systemInstructionHash: this.stableHash(systemInstructionText ?? ''),
            historyLength
        };
    }

    /**
     * Emits a one-line prompt-cache diagnostic for a Gemini call, gated behind the
     * GEMINI_CACHE_DEBUG env var so it is silent in normal operation. Surfaces exactly what we need
     * to explain a cache miss: whether a stable systemInstruction prefix was sent (chars + hash so
     * two runs can be compared), the history depth, the provider's native token split
     * (prompt/cached/net/completion), and whether a cache hit occurred. Warns when the input is
     * below Gemini's implicit-cache minimum or when no systemInstruction was sent at all.
     */
    private logCacheDiagnostics(
        context: 'non-streaming' | 'streaming',
        diag: GeminiCacheDiagContext | null,
        usageMetadata: GeminiUsageMetadataLike | null | undefined
    ): void {
        if (!process.env.GEMINI_CACHE_DEBUG || !diag) {
            return;
        }
        const promptTokens = usageMetadata?.promptTokenCount ?? 0;
        const cachedTokens = usageMetadata?.cachedContentTokenCount ?? 0;
        const completion = usageMetadata?.candidatesTokenCount ?? 0;
        const netPrompt = Math.max(0, promptTokens - cachedTokens);
        const cacheHit = cachedTokens > 0;
        // Implicit caching has a per-model minimum prefix (~1,024 tokens for Gemini 2.5 Flash, more
        // for Pro). Below that floor a cache can never form, which is the most common silent cause.
        const belowImplicitFloor = promptTokens < 1024;
        const warnings = [
            belowImplicitFloor ? 'prompt<1024 (below implicit-cache minimum)' : '',
            diag.systemInstructionChars === 0 ? 'no-systemInstruction (no stable cacheable prefix)' : ''
        ].filter(Boolean).join('; ');
        console.log(
            `[Gemini cache] ${context} model=${diag.model} ` +
            `systemInstruction{chars=${diag.systemInstructionChars}, hash=${diag.systemInstructionHash}} ` +
            `history=${diag.historyLength} ` +
            `tokens{prompt=${promptTokens}, cached=${cachedTokens}, net=${netPrompt}, completion=${completion}} ` +
            `cacheHit=${cacheHit}` +
            (warnings ? ` WARN=${warnings}` : '')
        );
    }

    /**
     * djb2 string hash → 8-char hex. Non-cryptographic; used only to compare whether the system
     * prompt prefix is byte-identical across two runs (a changing hash means the prefix is unstable
     * and implicit caching cannot engage). Dependency-free on purpose to keep this provider-local.
     */
    private stableHash(s: string): string {
        let h = 5381;
        for (let i = 0; i < s.length; i++) {
            h = ((h << 5) + h + s.charCodeAt(i)) | 0;
        }
        return (h >>> 0).toString(16).padStart(8, '0');
    }
    
    /**
     * Process pending content to extract thinking blocks
     * Returns content that should be emitted to the user
     */
    private processThinkingInStreamingContent(): string {
        const state = this._streamingState;
        let outputContent = '';
        
        // If thinking is already complete, just pass through content
        if (state.thinkingComplete) {
            outputContent = state.pendingContent;
            state.pendingContent = '';
            return outputContent;
        }
        
        // Check if we're currently in a thinking block
        if (state.inThinkingBlock) {
            // Look for end of thinking block
            const endIndex = state.pendingContent.indexOf('</think>');
            
            if (endIndex !== -1) {
                // Found end of thinking block
                state.accumulatedThinking += state.pendingContent.substring(0, endIndex);
                state.inThinkingBlock = false;
                state.thinkingComplete = true;
                
                // Keep remaining content after </think> for output
                state.pendingContent = state.pendingContent.substring(endIndex + '</think>'.length);
                outputContent = state.pendingContent.trim();
                state.pendingContent = '';
            } else {
                // Still in thinking block, accumulate all content
                state.accumulatedThinking += state.pendingContent;
                state.pendingContent = '';
            }
        } else {
            // Not in thinking block, check if one is starting
            const startIndex = state.pendingContent.indexOf('<think>');
            
            if (startIndex !== -1) {
                // Found start of thinking block
                if (startIndex === 0) {
                    // Thinking starts at beginning
                    state.inThinkingBlock = true;
                    state.pendingContent = state.pendingContent.substring('<think>'.length);
                    
                    // Process again to check for end tag in same chunk
                    return this.processThinkingInStreamingContent();
                } else {
                    // There's content before thinking block - this shouldn't happen
                    // with Gemini models, but handle it just in case
                    outputContent = state.pendingContent.substring(0, startIndex);
                    state.pendingContent = state.pendingContent.substring(startIndex);
                    state.inThinkingBlock = true;
                    state.pendingContent = state.pendingContent.substring('<think>'.length);
                }
            } else {
                // No thinking block found
                // Check if we might be at the start of a partial tag
                if (state.pendingContent.endsWith('<') || 
                    state.pendingContent.endsWith('<t') ||
                    state.pendingContent.endsWith('<th') ||
                    state.pendingContent.endsWith('<thi') ||
                    state.pendingContent.endsWith('<thin')) {
                    // Hold back content that might be start of tag
                    const lastOpenBracket = state.pendingContent.lastIndexOf('<');
                    outputContent = state.pendingContent.substring(0, lastOpenBracket);
                    state.pendingContent = state.pendingContent.substring(lastOpenBracket);
                } else {
                    // No thinking block and no partial tag, output all content
                    outputContent = state.pendingContent;
                    state.pendingContent = '';
                }
            }
        }
        
        return outputContent;
    }
    
    /**
     * Create the final response from streaming results for Gemini
     */
    protected finalizeStreamingResponse(
        accumulatedContent: string | null | undefined,
        lastChunk: any | null | undefined,
        usage: any | null | undefined
    ): ChatResult {
        // Extract finish reason from last chunk (or an earlier chunk that carried it)
        const finishReason: string =
            lastChunk?.candidates?.[0]?.finishReason ||
            this._streamingState.lastFinishReason ||
            'stop';
        const rawUsageMetadata: GenerateContentResponseUsageMetadata | undefined =
            lastChunk?.usageMetadata ?? this._streamingState.lastUsageMetadata;
        const resolvedModelName = this._streamingState.modelName || 'gemini';

        // Get thinking content from streaming state. Thought-only output with zero visible text is
        // NOT a completed answer and must fail so AIPromptRunner can retry or fail over.
        const thinkingContent = this._streamingState.accumulatedThinking.trim();
        const hasVisibleContent = Boolean(accumulatedContent && accumulatedContent.trim().length > 0);

        // Check for problematic finishReasons in streaming responses
        if (finishReason && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'MODEL_ARMOR'].includes(finishReason)) {
            const safetyRatings = lastChunk?.candidates?.[0]?.safetyRatings || [];
            const blockedCategories = safetyRatings
                .filter((r: any) => r.blocked || (r.probability && ['HIGH', 'MEDIUM'].includes(r.probability)))
                .map((r: any) => `${r.category}(${r.probability})`)
                .join(', ');

            // Create error result for blocked content
            const now = new Date();
            const errorResult = new ChatResult(false, now, now);
            errorResult.statusText = 'Content blocked';
            errorResult.errorMessage = `Content blocked by model: ${finishReason}${blockedCategories ? ` - ${blockedCategories}` : ''}`;
            errorResult.exception = new Error(errorResult.errorMessage);
            errorResult.errorInfo = ErrorAnalyzer.analyzeError(errorResult.exception, 'Gemini');
            errorResult.data = {
                choices: [],
                usage: usage || new ModelUsage(0, 0)
            };
            errorResult.modelSpecificResponseDetails = {
                provider: 'google',
                model: resolvedModelName,
                streaming: true,
                finishReason,
                raw: ToJSONSafe(lastChunk),
            };
            return errorResult;
        }

        // Check for empty visible response (including thought-only streaming turns)
        if (!hasVisibleContent) {
            return this.buildEmptyOutputChatResult({
                startTime: new Date(),
                modelName: resolvedModelName,
                streaming: true,
                finishReason,
                usage: usage || new ModelUsage(0, 0),
                usageMetadata: rawUsageMetadata,
                hasThinking: thinkingContent.length > 0,
                rawResponse: lastChunk,
            });
        }

        // Create dates (will be overridden by base class)
        const now = new Date();

        // Create a proper ChatResult instance with constructor params
        const result = new ChatResult(true, now, now);

        // Set all properties
        result.data = {
            choices: [{
                message: {
                    role: 'assistant',
                    content: accumulatedContent ? accumulatedContent : '',
                    thinking: thinkingContent || undefined
                },
                finish_reason: NormalizeFinishReason(finishReason),
                index: 0
            }],
            usage: usage || new ModelUsage(0, 0)
        };

        result.statusText = 'success';
        result.errorMessage = null;
        result.exception = null;
        const streamCachedTokens = usage?.cacheReadTokens || 0;
        result.cacheInfo = {
            cacheHit: streamCachedTokens > 0,
            cachedTokenCount: streamCachedTokens
        };
        result.modelSpecificResponseDetails = {
            provider: 'google',
            model: resolvedModelName,
            streaming: true,
            finishReason,
            promptTokenCount: rawUsageMetadata?.promptTokenCount ?? usage?.promptTokens ?? 0,
            candidatesTokenCount: rawUsageMetadata?.candidatesTokenCount ?? 0,
            thoughtsTokenCount: rawUsageMetadata?.thoughtsTokenCount ?? 0,
            raw: ToJSONSafe(lastChunk),
        };

        return result;
    }
    SummarizeText(params: SummarizeParams): Promise<SummarizeResult> {
        throw new Error("Method not implemented.");
    }
    ClassifyText(params: any): Promise<any> {
        throw new Error("Method not implemented.");   
    }

    /**
     * The default mimeType to assume for a media content block when neither an explicit
     * `mimeType` nor a data-URL-embedded mime is available. Keyed by MJ content-block type.
     */
    private static geminiDefaultMimeForBlockType(type: string): string {
        switch (type) {
            case 'image_url': return 'image/png';
            case 'audio_url': return 'audio/mpeg';
            case 'video_url': return 'video/mp4';
            default: return 'application/octet-stream';
        }
    }

    /**
     * Convert a single MJ content block into the matching Gemini {@link Part}. This is the one
     * type-aware mapping site so that text-only behavior stays byte-identical and every media
     * block (image/audio/video/file) becomes a real Gemini media part instead of a text blob of
     * its data URL.
     *
     * - `text` → `{ text }` (unchanged).
     * - any media block whose `content` is a `data:<mime>;base64,<b64>` data URL →
     *   `{ inlineData: { mimeType, data } }` carrying the raw base64 (prefix stripped).
     * - any media block whose `content` is an http(s) URL → `{ fileData: { mimeType, fileUri } }`,
     *   Gemini's remote-file part (mirrors how geminiImage.ts reads fileData.fileUri).
     * - a media block whose `content` is bare base64 (no data-URL prefix, but valid base64) →
     *   `{ inlineData }`, preserving the prior behavior.
     * - anything else (e.g. placeholder strings tagged onto a file_url block) → `{ text }` fallback.
     */
    private static mjContentBlockToGeminiPart(block: ChatMessageContentBlock): Part {
        if (block.type === 'text') {
            return { text: block.content };
        }

        // Tool results ride as `functionResponse` parts. Gemini wants a JSON object, and reads the
        // `output` / `error` keys by convention — so a failed call stays distinguishable from a
        // successful one that merely returned error-looking text.
        if (block.type === 'tool_result') {
            return {
                functionResponse: {
                    id: block.toolCallId,
                    name: block.toolName,
                    response: block.isError ? { error: block.content } : { output: block.content }
                }
            };
        }

        // Remote http(s) URL → Gemini fileData part (no inlining of remote bytes).
        if (/^https?:\/\//i.test(block.content)) {
            const fileData: FileData = {
                fileUri: block.content,
                mimeType: block.mimeType || GeminiLLM.geminiDefaultMimeForBlockType(block.type),
            };
            return { fileData };
        }

        // Strip data-URL prefix if present — Gemini expects raw base64.
        let rawBase64 = block.content;
        let detectedMime: string | undefined;
        const dataUrlMatch = rawBase64.match(/^data:([^;]+);base64,(.+)$/s);
        if (dataUrlMatch) {
            detectedMime = dataUrlMatch[1];
            rawBase64 = dataUrlMatch[2];
        }

        // Guard: if content isn't a data URL and isn't valid base64, fall back to a text part.
        // This handles placeholder strings (e.g. "[File: ... — accessible via artifact tools]")
        // that were tagged as file_url content blocks.
        if (!dataUrlMatch && !/^[A-Za-z0-9+/\r\n]+=*$/.test(rawBase64.substring(0, 100))) {
            return { text: block.content };
        }

        // Use the inlineData property which expects a Blob with data and mimeType.
        // Prefer the explicit mimeType from the content block; fall back to the data-URL
        // detected mime, then type-based defaults.
        const blob: Blob = {
            data: rawBase64,
            mimeType: block.mimeType || detectedMime || GeminiLLM.geminiDefaultMimeForBlockType(block.type),
        };
        return { inlineData: blob };
    }

    public static MapMJContentToGeminiParts(content: ChatMessageContent): Array<Part> {
        if (Array.isArray(content)) {
            return content.map(block => GeminiLLM.mjContentBlockToGeminiPart(block));
        }
        // we know that message.content is a string
        return [{ text: content }];
    }

    /**
     * The signature to replay on a call: its own when it was minted where this request is going,
     * otherwise the documented placeholder. A signature with no recorded origin is replayed as-is.
     */
    private static signatureForReplay(call: NonNullable<ChatMessage['toolCalls']>[number], signatureOrigin: string | undefined): string {
        const metadata = call.providerMetadata;
        const signature = metadata?.thoughtSignature;
        if (typeof signature !== 'string') {
            return GEMINI_INJECTED_CALL_THOUGHT_SIGNATURE;
        }
        const origin = metadata?.[THOUGHT_SIGNATURE_ORIGIN_KEY];
        const foreign = signatureOrigin !== undefined && typeof origin === 'string' && origin !== signatureOrigin;
        return foreign ? GEMINI_INJECTED_CALL_THOUGHT_SIGNATURE : signature;
    }

    /**
     * A turn's thought parts and signed text parts, as replayable reasoning.
     *
     * Thought parts are kept with their signature when they have one. Text parts are kept only when
     * at least one of them is signed, and then all of them, in order — the replay rebuilds the
     * turn's text from these blocks, so each signature lands back on the text it was minted for.
     * Function-call signatures travel on the calls themselves (see {@link extractToolCalls}).
     *
     * @param parts The candidate's content parts
     * @param signatureOrigin Where this response's signatures validate (see {@link thoughtSignatureOrigin})
     * @returns The blocks, or undefined when the turn had nothing to replay
     */
    private static extractReasoning(parts: Part[] | undefined, signatureOrigin: string): ChatReasoningBlock[] | undefined {
        const all = parts ?? [];
        const signature = (part: Part) => (part.thoughtSignature ? { signature: part.thoughtSignature } : {});
        const blocks: ChatReasoningBlock[] = all
            .filter((part) => part.thought && part.text)
            .map((part) => ({ provider: GEMINI_REASONING_PROVIDER, kind: 'thought', text: part.text, ...signature(part), origin: signatureOrigin }));
        // Gemini can put a turn's signature on a trailing part with empty text; it has to come back too.
        const textParts = all.filter((part) => typeof part.text === 'string' && !part.thought && !part.functionCall
            && (part.text.length > 0 || !!part.thoughtSignature));
        if (textParts.some((part) => part.thoughtSignature)) {
            blocks.push(...textParts.map((part): ChatReasoningBlock =>
                ({ provider: GEMINI_REASONING_PROVIDER, kind: 'signed_text', text: part.text, ...signature(part), origin: signatureOrigin })));
        }
        return blocks.length > 0 ? blocks : undefined;
    }

    /**
     * The parts that replay a model turn's own reasoning: its thought parts, and — when its text
     * parts were signed and the message text is still exactly theirs — those text parts with their
     * signatures. `text` is undefined when the message's content should be mapped as usual: no
     * signed text, or text that was changed after the turn (compaction), which a signature would
     * no longer match. Blocks from another provider, or signed where this request is not going,
     * are dropped — a foreign signature is a hard 400.
     */
    private static reasoningPartsForReplay(message: ChatMessage, signatureOrigin: string | undefined): { thoughts: Part[]; text?: Part[] } {
        const usable = (message.reasoning ?? []).filter((block) =>
            block.provider === GEMINI_REASONING_PROVIDER
            && !(signatureOrigin !== undefined && block.origin !== undefined && block.origin !== signatureOrigin));
        const toPart = (block: ChatReasoningBlock, thought: boolean): Part =>
            ({ text: block.text ?? '', ...(thought ? { thought: true } : {}), ...(block.signature ? { thoughtSignature: block.signature } : {}) });
        const thoughts = usable.filter((block) => block.kind === 'thought').map((block) => toPart(block, true));
        const signedText = usable.filter((block) => block.kind === 'signed_text');
        const textMatches = typeof message.content === 'string'
            && signedText.length > 0
            && signedText.map((block) => block.text ?? '').join('').trim() === message.content.trim();
        return { thoughts, text: textMatches ? signedText.map((block) => toPart(block, false)) : undefined };
    }

    /**
     * Maps one MJ message to a Gemini history entry.
     *
     * @param message The message to map
     * @param signatureOrigin Where this request is going (endpoint + model). When given, a replayed
     *   call's thought signature from anywhere else is swapped for the placeholder.
     */
    public static MapMJMessageToGeminiHistoryEntry(message: ChatMessage, signatureOrigin?: string): Content {
        // A model turn replays its own thoughts first, then its text, then its calls — the order
        // Gemini produced them in.
        const replay = message.role === 'assistant' ? GeminiLLM.reasoningPartsForReplay(message, signatureOrigin) : { thoughts: [] };
        const parts = [...replay.thoughts, ...(replay.text ?? GeminiLLM.MapMJContentToGeminiParts(message.content))];

        // An assistant turn that called tools must replay those calls as `functionCall` parts so the
        // `functionResponse` parts that follow have something to pair with.
        if (message.toolCalls?.length) {
            for (const call of message.toolCalls) {
                // Replay the signature the model gave us when it is valid here; a call this process
                // synthesized, or one signed by another endpoint or model, gets the placeholder.
                const signature = GeminiLLM.signatureForReplay(call, signatureOrigin);
                parts.push({ functionCall: { id: call.id, name: call.name, args: call.arguments ?? {} }, thoughtSignature: signature });
            }
        }

        // Gemini rejects an empty part list, and a pure tool-call turn has no prose — drop the empty
        // text part that content mapping produces once real parts are carrying the turn. An empty
        // part that carries a signature is the model's own, and stays.
        const meaningfulParts = parts.length > 1 ? parts.filter(p => p.text !== '' || !!p.thoughtSignature) : parts;

        return {
            role: message.role === 'assistant' ? 'model' : 'user', // google calls all messages other than the replies from the model 'user' which would include the system prompt
            parts: meaningfulParts.length > 0 ? meaningfulParts : [{ text: '' }]
        }
    }

    /**
     * Flatten an MJ message's content to a plain-text string for the Gemini systemInstruction.
     * Images and other media MUST NOT ride in the system instruction — emitting a giant base64
     * data URL there would both blow the cacheable prefix and fail to be interpreted as an image.
     * So we keep only `text` blocks here; a pure-string content stays as-is.
     */
    private static mjContentToSystemInstructionText(content: ChatMessageContent): string {
        if (typeof content === 'string') {
            return content;
        }
        return content
            .filter(block => block.type === 'text')
            .map(block => block.content)
            .join('\n');
    }
}
 

// Export image generation
export * from './geminiImage';

// Export realtime (Gemini Live) driver
export * from './geminiRealtime';
export { GEMINI_LIVE_MODEL_ALIASES_ENV, type GeminiLiveEndpoint } from './geminiLiveProfiles';

// Export the avatar video bitrate setting (MJ_GEMINI_AVATAR_VIDEO_BITRATE_BPS)
export { GEMINI_AVATAR_VIDEO_BITRATE_ENV, GEMINI_AVATAR_VIDEO_BITRATE_BPS_DEFAULT, ResolveGeminiAvatarVideoBitrateBps } from './geminiAvatarVideoBitrate';

// Export the Gemini Live setup writer and the relay policy (MJAPI's realtime relay)
export { BuildGeminiLiveSetup, BuildGeminiLiveModelPath, type GeminiLiveSetupTarget } from './geminiLiveSetup';
export { GeminiLiveRelayPolicy, type GeminiLiveRelayPolicyOptions } from './geminiLiveRelayPolicy';

// Export multimodal embeddings
export * from './geminiEmbedding';

// Export the Gemini Decisions API driver (Gemini Decision 1)
export * from './geminiDecision';

// Export speech-to-text driver
export * from './models/geminiSpeechToText';

// Export text-to-speech driver
export * from './models/geminiAudio';
