/**
 * @fileoverview NVIDIA NIM / hosted NVIDIA API document layout parser driver for Nemotron Parse.
 *
 * Supports both:
 * - OpenAI-compatible NIM chat completions (`POST {baseUrl}/chat/completions` with `markdown_bbox` /
 *   `markdown_no_bbox` tool mode)
 * - Newer NIM dedicated parse route (`POST {baseUrl}/parse`)
 *
 * Works with Nemotron Parse 2.0, Nemotron 3.5 Parse, and v1.1/v1.2 responses across JSON block
 * arrays, raw `<x_...><y_...><class_...>` control-token streams, and Markdown-only outputs.
 *
 * Data egress note: The default endpoint (`https://integrate.api.nvidia.com/v1`) sends page images
 * to NVIDIA's hosted API. Pointing the credential's `endpoint` (or `AdditionalSettings.baseUrl`) at
 * a self-hosted NIM container keeps all document bytes local to your infrastructure.
 *
 * @module @memberjunction/ai-nvidia
 */

import {
    BaseDocumentParser,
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

/** Maximum error body snippet characters included in HTTP error diagnostics. */
const ERROR_SNIPPET_LENGTH = 500;

/** An error annotated with an HTTP status code so `ErrorAnalyzer` classifies retries and failover. */
type NimHttpError = Error & {
    status: number; // case-violation-ok-legacy-back-compat: ErrorAnalyzer reads lowercase `status` on HTTP client errors
};

interface NimChatCompletionResponse {
    choices?: Array<{
        message?: {
            content?: string | null;
            tool_calls?: Array<{
                function?: {
                    name?: string;
                    arguments?: string;
                };
            }>;
        };
    }>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
    };
}

/**
 * NVIDIA NIM & hosted NVIDIA API driver for {@link BaseDocumentParser}.
 */
@RegisterClass(BaseDocumentParser, 'NvidiaNimDocumentParser')
export class NvidiaNimDocumentParser extends BaseDocumentParser {
    /** Default NVIDIA hosted API base URL. */
    public static readonly DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

    /** Default Nemotron Parse model identifier on NVIDIA NIM / hosted API. */
    public static readonly DEFAULT_MODEL = 'nvidia/nemotron-3.5-parse';

    private _baseUrl: string;
    private _useParseEndpoint: boolean;

    /**
     * @param apiKey NVIDIA API key string or JSON-serialized `API Key with Endpoint` credential.
     * @param modelName Optional default model API name (defaults to {@link DEFAULT_MODEL}).
     * @param baseUrl Optional endpoint override (takes precedence over credential `endpoint` and {@link DEFAULT_BASE_URL}).
     */
    constructor(apiKey: string, modelName?: string, baseUrl?: string) {
        super(apiKey, modelName);
        const resolved = baseUrl?.trim() || this.CredentialEndpoint || process.env['NVIDIA_NIM_BASE_URL']?.trim() || NvidiaNimDocumentParser.DEFAULT_BASE_URL;
        this._baseUrl = trimTrailingSlashes(resolved);
        this._useParseEndpoint = this._baseUrl.endsWith('/parse');
    }

    /** Effective base URL or direct `/v1/parse` endpoint URL. */
    public get BaseURL(): string {
        return this._baseUrl;
    }

    /**
     * Overrides `SetAdditionalSettings` to accept `baseUrl` / `endpoint` and `useParseEndpoint`.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Matches BaseModel.SetAdditionalSettings signature
    public override SetAdditionalSettings(settings: Record<string, any>): void {
        if (!settings || typeof settings !== 'object') {
            return;
        }
        const endpoint = settings['baseUrl'] ?? settings['endpoint'];
        if (typeof endpoint === 'string' && endpoint.trim().length > 0) {
            this._baseUrl = trimTrailingSlashes(endpoint.trim());
            if (settings['useParseEndpoint'] === undefined) {
                this._useParseEndpoint = this._baseUrl.endsWith('/parse');
            }
        }
        if (typeof settings['useParseEndpoint'] === 'boolean') {
            this._useParseEndpoint = settings['useParseEndpoint'];
        }
        super.SetAdditionalSettings(settings);
    }

    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        const model = this.ResolveModelName(params, NvidiaNimDocumentParser.DEFAULT_MODEL);
        const includeBoxes = params.Options?.IncludeBoundingBoxes !== false;
        const toolName = includeBoxes ? 'markdown_bbox' : 'markdown_no_bbox';
        const dataUrl = this.EncodeImageDataUrl(params.Image, params.MimeType);

        if (this._useParseEndpoint) {
            return this.callParseEndpoint(model, dataUrl, toolName, params);
        }

        try {
            return await this.callChatCompletionsEndpoint(model, dataUrl, toolName, params);
        } catch (error: unknown) {
            // Newer standalone NIM containers expose `POST /v1/parse` instead of `/v1/chat/completions`.
            const status = (error as Partial<NimHttpError>)?.status;
            if ((status === 404 || status === 405) && !this._baseUrl.endsWith('/chat/completions')) {
                return this.callParseEndpoint(model, dataUrl, toolName, params);
            }
            throw error;
        }
    }

    private async callChatCompletionsEndpoint(
        model: string,
        dataUrl: string,
        toolName: string,
        params: ParsePageParams,
    ): Promise<ParsePageResult> {
        const url = this._baseUrl.endsWith('/chat/completions')
            ? this._baseUrl
            : `${this._baseUrl}/chat/completions`;

        const body = {
            model,
            messages: [
                {
                    role: 'user',
                    content: [
                        {
                            type: 'image_url',
                            image_url: { url: dataUrl },
                        },
                    ],
                },
            ],
            tools: [
                {
                    type: 'function',
                    function: { name: toolName },
                },
            ],
            tool_choice: {
                type: 'function',
                function: { name: toolName },
            },
            temperature: 0.0,
        };

        const startMs = Date.now();
        const json = (await this.postJson(url, body, params.Signal)) as NimChatCompletionResponse;
        const elapsedMs = Math.max(0, Date.now() - startMs);

        return this.parseChatCompletionPayload(json, params.PageNumber, elapsedMs);
    }

    private async callParseEndpoint(
        model: string,
        dataUrl: string,
        toolName: string,
        params: ParsePageParams,
    ): Promise<ParsePageResult> {
        const url = this._baseUrl.endsWith('/parse')
            ? this._baseUrl
            : `${this._baseUrl}/parse`;

        const body = {
            model,
            input: [{ type: 'image_url', url: dataUrl }],
            tool_name: toolName,
        };

        const startMs = Date.now();
        const json = await this.postJson(url, body, params.Signal);
        const elapsedMs = Math.max(0, Date.now() - startMs);

        return this.parseDedicatedEndpointPayload(json, params.PageNumber, elapsedMs);
    }

    private async postJson(url: string, body: unknown, signal: AbortSignal | undefined): Promise<unknown> {
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            Accept: 'application/json',
        };
        if (this.ResolvedAPIKey.length > 0) {
            headers['Authorization'] = `Bearer ${this.ResolvedAPIKey}`;
        }

        const response = await this.BoundFetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal,
        });

        if (!response.ok) {
            const rawErr = await response.text().catch(() => '');
            const snippet = rawErr.slice(0, ERROR_SNIPPET_LENGTH).trim();
            const message = snippet.length > 0
                ? `NVIDIA NIM document parser request failed with HTTP ${response.status}: ${snippet}`
                : `NVIDIA NIM document parser request failed with HTTP ${response.status} ${response.statusText}`;
            const err = new Error(message) as NimHttpError;
            err.status = response.status;
            throw err;
        }

        return response.json();
    }

    private parseChatCompletionPayload(
        json: NimChatCompletionResponse,
        pageNumber: number,
        elapsedMs: number,
    ): ParsePageResult {
        const message = json?.choices?.[0]?.message;
        const toolArgs = message?.tool_calls?.[0]?.function?.arguments;
        const content = message?.content ?? undefined;

        let elements: ParsedLayoutElement[] = [];
        if (toolArgs) {
            elements = ParseNimJsonElements(toolArgs);
            if (elements.length === 0) {
                elements = ParseNemotronTokenOutput(toolArgs);
            }
        }
        if (elements.length === 0 && content) {
            elements = ParseNimJsonElements(content);
            if (elements.length === 0) {
                elements = ParseNemotronTokenOutput(content);
            }
            if (elements.length === 0) {
                elements = ParseMarkdownToLayoutElements(content, 'NimMarkdown');
            }
        }

        const usage: ParsePageUsage = {
            ...(typeof json?.usage?.prompt_tokens === 'number' ? { InputTokens: json.usage.prompt_tokens } : {}),
            ...(typeof json?.usage?.completion_tokens === 'number' ? { OutputTokens: json.usage.completion_tokens } : {}),
            Milliseconds: elapsedMs,
        };

        return {
            PageNumber: pageNumber,
            Elements: elements,
            Markdown: JoinParsedElementsMarkdown(elements),
            Usage: usage,
        };
    }

    private parseDedicatedEndpointPayload(
        json: unknown,
        pageNumber: number,
        elapsedMs: number,
    ): ParsePageResult {
        let elements = ParseNimJsonElements(json);
        if (elements.length === 0 && typeof json === 'object' && json !== null) {
            const obj = json as Record<string, unknown>;
            const rawText = typeof obj['text'] === 'string'
                ? obj['text']
                : typeof obj['markdown'] === 'string'
                    ? obj['markdown']
                    : undefined;
            if (rawText) {
                elements = ParseNemotronTokenOutput(rawText);
                if (elements.length === 0) {
                    elements = ParseMarkdownToLayoutElements(rawText, 'NimMarkdown');
                }
            }
        }

        const usageObj = typeof json === 'object' && json !== null
            ? (json as Record<string, unknown>)['usage'] as Record<string, unknown> | undefined
            : undefined;
        const usage: ParsePageUsage = {
            ...(typeof usageObj?.['prompt_tokens'] === 'number' ? { InputTokens: usageObj['prompt_tokens'] as number } : {}),
            ...(typeof usageObj?.['completion_tokens'] === 'number' ? { OutputTokens: usageObj['completion_tokens'] as number } : {}),
            Milliseconds: elapsedMs,
        };

        return {
            PageNumber: pageNumber,
            Elements: elements,
            Markdown: JoinParsedElementsMarkdown(elements),
            Usage: usage,
        };
    }
}

function trimTrailingSlashes(url: string): string {
    let end = url.length;
    while (end > 0 && url.charCodeAt(end - 1) === 47) {
        end--;
    }
    return url.slice(0, end);
}
