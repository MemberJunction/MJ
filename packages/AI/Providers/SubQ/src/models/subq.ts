import { BaseLLM, ChatParams } from "@memberjunction/ai";
import { RegisterClass } from '@memberjunction/global';
import { OpenAILLM } from "@memberjunction/ai-openai";

interface SubQStreamDelta {
    content?: string | null;
    reasoning?: string | null;
    reasoning_content?: string | null;
}

interface SubQStreamChunk {
    choices?: Array<{
        delta?: SubQStreamDelta;
        finish_reason?: string | null;
    }>;
    usage?: unknown;
}

/**
 * Subquadratic (SubQ) implementation of {@link BaseLLM}.
 *
 * SubQ exposes an OpenAI-compatible Chat Completions API at `https://api.subq.ai/v1` serving
 * long-context reasoning models such as `subq-savant-1.5` (4M-token context window). Extending
 * {@link OpenAILLM} inherits streaming with trailing usage (`stream_options.include_usage`),
 * automatic prefix-cache accounting (`prompt_tokens_details.cached_tokens`), reasoning token and
 * `reasoning` content extraction, native tool calling (`tools` / `tool_choice`), structured
 * outputs, and cancellation forwarding.
 *
 * SubQ-specific adaptations verified against the live API:
 * - **Temperature:** SubQ Savant models reject `temperature` values other than `1` with HTTP 400
 *   (`"Unsupported value: 'temperature' must be 1."`), so non-1 temperatures are normalized to `1`
 *   on both streaming and non-streaming requests.
 * - **Combined streaming deltas:** SubQ can emit `delta.reasoning` and `delta.content` in the same
 *   SSE chunk (e.g. an opaque reasoning token attached to the first content chunk). We preserve
 *   both instead of letting {@link OpenAILLM.processStreamingChunk} return early on `delta.reasoning`.
 *
 * @see https://api.subq.ai/v1
 */
@RegisterClass(BaseLLM, 'SubQLLM')
export class SubQLLM extends OpenAILLM {
    /** Default SubQ OpenAI-compatible API base URL. */
    public static readonly DEFAULT_BASE_URL = 'https://api.subq.ai/v1';

    private static readonly REQUIRED_TEMPERATURE = 1; // SubQ Savant models reject temperature != 1 with HTTP 400

    constructor(apiKey: string, baseURL?: string) {
        super(apiKey, baseURL || SubQLLM.DEFAULT_BASE_URL);
    }

    /**
     * Normalizes `temperature` to `1` when callers pass a different value (such as MJ's default
     * prompt temperatures), because SubQ Savant models return HTTP 400 for any temperature other
     * than `1`. Omitted (`undefined`) temperatures are left unset.
     */
    protected override getProviderRequestExtras(params: ChatParams): Record<string, unknown> {
        if (params.temperature != null && params.temperature !== SubQLLM.REQUIRED_TEMPERATURE) {
            return { temperature: SubQLLM.REQUIRED_TEMPERATURE };
        }
        return {};
    }

    /**
     * Handles streaming chunks that carry both `delta.reasoning` (or `delta.reasoning_content`)
     * and `delta.content` in the same SSE event, which SubQ emits on the first content chunk.
     * {@link OpenAILLM.processStreamingChunk} returns early when `delta.reasoning` is present,
     * which would otherwise drop that chunk's `delta.content`.
     */
    protected override processStreamingChunk(chunk: SubQStreamChunk): {
        content: string;
        finishReason?: string;
        usage?: unknown;
    } {
        const firstChoice = chunk?.choices?.[0];
        const delta = firstChoice?.delta;
        const reasoningText = delta?.reasoning_content || delta?.reasoning;

        if (delta && reasoningText && delta.content) {
            if (!this._thinkingExtractor) {
                this.initializeThinkingStreamState();
            }
            this._thinkingExtractor?.AppendThinking(reasoningText);

            const contentOnlyChunk: SubQStreamChunk = {
                ...chunk,
                choices: [
                    {
                        ...firstChoice,
                        delta: {
                            ...delta,
                            reasoning: undefined,
                            reasoning_content: undefined,
                        },
                    },
                    ...(chunk.choices?.slice(1) ?? []),
                ],
            };
            return super.processStreamingChunk(contentOnlyChunk);
        }

        return super.processStreamingChunk(chunk);
    }
}
