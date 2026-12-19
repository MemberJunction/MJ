/**
 * @fileoverview OpenAI-compatible document layout parser driver (e.g. vLLM serving Nemotron Parse
 * 2.0 / 3.5, or any OpenAI-compatible `/v1/chat/completions` vision/OCR endpoint).
 *
 * Unlike NVIDIA NIM (where the prompt is fixed and selected via tool mode), vLLM and Transformers
 * servers expect the Nemotron control-token prompt directly in the user message alongside the
 * rendered page image. This driver sends that prompt by default for Nemotron models (or a clean
 * Markdown OCR prompt when `promptMode: 'markdown'` or a custom `prompt` is configured) and
 * normalizes raw Nemotron spatial tokens, NIM JSON blocks, or plain Markdown into `ParsePageResult`.
 *
 * Data egress note: When pointed at a self-hosted vLLM server, all document pages stay local.
 *
 * @module @memberjunction/ai-openai
 */

import {
    BaseDocumentParser,
    BuildNemotronControlPrompt,
    JoinParsedElementsMarkdown,
    ParsedLayoutElement,
    ParseMarkdownToLayoutElements,
    ParseNemotronTokenOutput,
    ParseNimJsonElements,
    ParsePageParams,
    ParsePageResult,
    ParsePageUsage,
} from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';

/** Maximum characters of an error response body included in diagnostic messages. */
const ERROR_SNIPPET_LENGTH = 500;

/** Default maximum output tokens requested from OpenAI-compatible OCR endpoints per page. */
const DEFAULT_MAX_TOKENS_PER_PAGE = 4096;

/** Fallback Markdown prompt used when the endpoint serves a general vision LLM rather than Nemotron Parse. */
const DEFAULT_MARKDOWN_OCR_PROMPT =
    'Extract all text and structure from this document page as clean GitHub-Flavored Markdown. ' +
    'Preserve headings (# / ## / ###), bulleted and numbered lists, and tables as Markdown tables. ' +
    'Return only the Markdown content without commentary.';

type OpenAICompatHttpError = Error & {
    status: number; // case-violation-ok-legacy-back-compat: ErrorAnalyzer reads lowercase `status` on HTTP client errors
};

interface OpenAIChatCompletionResponse {
    choices?: Array<{
        message?: {
            content?: string | Array<{ type?: string; text?: string }> | null;
        };
    }>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
    };
}

/**
 * Document parser driver for OpenAI-compatible `/v1/chat/completions` endpoints (vLLM serving
 * Nemotron Parse 2.0 / 3.5, LiteLLM, or compatible vision OCR endpoints).
 */
@RegisterClass(BaseDocumentParser, 'OpenAICompatibleDocumentParser')
export class OpenAICompatibleDocumentParser extends BaseDocumentParser {
    /** Local vLLM servers commonly run without authentication. */
    public static override readonly RequiresAPIKey: boolean = false;

    /** Prevents auto-selecting an unconfigured local vLLM server when no endpoint is supplied. */
    public static readonly RequiresExplicitVendorOptIn: boolean = true;

    /** Default Hugging Face model ID when serving Nemotron 3.5 Parse on vLLM. */
    public static readonly DEFAULT_MODEL = 'nvidia/Nemotron-3.5-Parse';

    private _baseUrl: string;
    private _promptMode: 'auto' | 'nemotron' | 'markdown' = 'auto';
    private _customPrompt: string | undefined;
    private _maxTokens: number = DEFAULT_MAX_TOKENS_PER_PAGE;

    /**
     * @param apiKey Raw bearer token, empty string for local keyless vLLM, or JSON `API Key with Endpoint` credential.
     * @param modelName Optional default model name (defaults to {@link DEFAULT_MODEL}).
     * @param baseUrl Optional OpenAI-compatible base URL (e.g. `http://localhost:8000/v1`).
     */
    constructor(apiKey: string, modelName?: string, baseUrl?: string) {
        super(apiKey, modelName);
        const resolved =
            baseUrl?.trim() ||
            this.CredentialEndpoint ||
            process.env['OPENAI_COMPATIBLE_DOCUMENT_PARSER_BASE_URL']?.trim() ||
            process.env['VLLM_BASE_URL']?.trim() ||
            '';
        this._baseUrl = trimTrailingSlashes(resolved);
    }

    /** Effective OpenAI-compatible base URL. Empty when unconfigured. */
    public get BaseURL(): string {
        return this._baseUrl;
    }

    /**
     * Supports `baseUrl` / `endpoint`, `promptMode` (`'auto' | 'nemotron' | 'markdown'`),
     * `prompt`, and `maxTokens`.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Matches BaseModel.SetAdditionalSettings signature
    public override SetAdditionalSettings(settings: Record<string, any>): void {
        if (!settings || typeof settings !== 'object') {
            return;
        }
        const endpoint = settings['baseUrl'] ?? settings['endpoint'];
        if (typeof endpoint === 'string' && endpoint.trim().length > 0) {
            this._baseUrl = trimTrailingSlashes(endpoint.trim());
        }
        const promptMode = settings['promptMode'];
        if (promptMode === 'auto' || promptMode === 'nemotron' || promptMode === 'markdown') {
            this._promptMode = promptMode;
        }
        if (typeof settings['prompt'] === 'string' && settings['prompt'].trim().length > 0) {
            this._customPrompt = settings['prompt'];
        }
        if (typeof settings['maxTokens'] === 'number' && Number.isFinite(settings['maxTokens']) && settings['maxTokens'] > 0) {
            this._maxTokens = Math.floor(settings['maxTokens']);
        }
        super.SetAdditionalSettings(settings);
    }

    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        if (!this._baseUrl) {
            throw new Error(
                'OpenAICompatibleDocumentParser requires an endpoint URL (set via API Key with Endpoint credential, AdditionalSettings.baseUrl, or VLLM_BASE_URL).',
            );
        }

        const model = this.ResolveModelName(params, OpenAICompatibleDocumentParser.DEFAULT_MODEL);
        const prompt = this.resolvePrompt(model, params);
        const dataUrl = this.EncodeImageDataUrl(params.Image, params.MimeType);
        const url = this._baseUrl.endsWith('/chat/completions')
            ? this._baseUrl
            : `${this._baseUrl}/chat/completions`;

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            Accept: 'application/json',
        };
        if (this.ResolvedAPIKey.length > 0) {
            headers['Authorization'] = `Bearer ${this.ResolvedAPIKey}`;
        }

        const body = {
            model,
            messages: [
                {
                    role: 'user',
                    content: [
                        { type: 'image_url', image_url: { url: dataUrl } },
                        { type: 'text', text: prompt },
                    ],
                },
            ],
            temperature: 0.0,
            max_tokens: this._maxTokens,
        };

        const startMs = Date.now();
        const response = await this.BoundFetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: params.Signal,
        });
        const elapsedMs = Math.max(0, Date.now() - startMs);

        if (!response.ok) {
            const rawErr = await response.text().catch(() => '');
            const snippet = rawErr.slice(0, ERROR_SNIPPET_LENGTH).trim();
            const message = snippet.length > 0
                ? `OpenAI-compatible document parser request failed with HTTP ${response.status}: ${snippet}`
                : `OpenAI-compatible document parser request failed with HTTP ${response.status} ${response.statusText}`;
            const err = new Error(message) as OpenAICompatHttpError;
            err.status = response.status;
            throw err;
        }

        const json = (await response.json()) as OpenAIChatCompletionResponse;
        const content = extractMessageText(json?.choices?.[0]?.message?.content);

        let elements: ParsedLayoutElement[] = ParseNemotronTokenOutput(content);
        if (elements.length === 0) {
            elements = ParseNimJsonElements(content);
        }
        if (elements.length === 0 && content.trim().length > 0) {
            elements = ParseMarkdownToLayoutElements(content, 'OpenAICompatibleMarkdown');
        }

        const usage: ParsePageUsage = {
            ...(typeof json?.usage?.prompt_tokens === 'number' ? { InputTokens: json.usage.prompt_tokens } : {}),
            ...(typeof json?.usage?.completion_tokens === 'number' ? { OutputTokens: json.usage.completion_tokens } : {}),
            Milliseconds: elapsedMs,
        };

        return {
            PageNumber: params.PageNumber,
            Elements: elements,
            Markdown: JoinParsedElementsMarkdown(elements),
            Usage: usage,
        };
    }

    private resolvePrompt(model: string, params: ParsePageParams): string {
        if (this._customPrompt) {
            return this._customPrompt;
        }
        if (this._promptMode === 'markdown') {
            return DEFAULT_MARKDOWN_OCR_PROMPT;
        }
        if (this._promptMode === 'nemotron' || model.toLowerCase().includes('nemotron')) {
            return BuildNemotronControlPrompt(params.Options);
        }
        return DEFAULT_MARKDOWN_OCR_PROMPT;
    }
}

function extractMessageText(content: string | Array<{ type?: string; text?: string }> | null | undefined): string {
    if (typeof content === 'string') {
        return content;
    }
    if (Array.isArray(content)) {
        return content
            .filter((part) => typeof part?.text === 'string')
            .map((part) => part.text as string)
            .join('\n');
    }
    return '';
}

function trimTrailingSlashes(url: string): string {
    let end = url.length;
    while (end > 0 && url.charCodeAt(end - 1) === 47) {
        end--;
    }
    return url.slice(0, end);
}
