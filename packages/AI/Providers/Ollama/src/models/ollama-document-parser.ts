/**
 * @fileoverview Local Ollama document layout parser driver (`OllamaDocumentParser`).
 *
 * Uses a locally running Ollama server with an OCR-tuned or vision-language model (e.g. `glm-ocr`,
 * `ibm/granite-docling`, `qwen2.5vl`) to convert scanned PDFs and page images into structured
 * Markdown with zero cloud data egress. Vision-LLM outputs generally carry no bounding boxes, so
 * {@link OllamaDocumentParser.SupportsBoundingBoxes} returns `false`; if a future Ollama model
 * emits Nemotron `<x_...><class_...>` spatial tokens, those are parsed automatically as well.
 *
 * @module @memberjunction/ai-ollama
 */

import {
    BaseDocumentParser,
    JoinParsedElementsMarkdown,
    ParsedLayoutElement,
    ParseMarkdownToLayoutElements,
    ParseNemotronTokenOutput,
    ParsePageParams,
    ParsePageResult,
    ParsePageUsage,
} from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';
import { ChatRequest, ChatResponse, Ollama } from 'ollama';
import { CancellableOllamaClient, CreateCancellableOllamaClient } from './cancellable-client';

/** Default OCR prompt sent to local Ollama vision/OCR models. */
const DEFAULT_OLLAMA_OCR_PROMPT =
    'Transcribe this document page into clean GitHub-Flavored Markdown in reading order. ' +
    'Use Markdown headings (#, ##, ###) for titles and section headers, keep tables as Markdown tables, ' +
    'and omit commentary or code fences around the output.';

/**
 * Local Ollama driver for {@link BaseDocumentParser}. Keeps all document pages strictly local.
 */
@RegisterClass(BaseDocumentParser, 'OllamaDocumentParser')
export class OllamaDocumentParser extends BaseDocumentParser {
    /** Local Ollama does not require an API key. */
    public static override readonly RequiresAPIKey: boolean = false;

    /** Prevents accidental probes against localhost:11434 when Ollama is not configured/opted-in. */
    public static readonly RequiresExplicitVendorOptIn: boolean = true;

    /** Default local Ollama host URL. */
    public static readonly DEFAULT_BASE_URL = 'http://localhost:11434';

    /** Default local OCR model in the Ollama library. */
    public static readonly DEFAULT_MODEL = 'glm-ocr';

    private _baseUrl: string;
    private _keepAlive: string | number = '5m';
    private _prompt: string = DEFAULT_OLLAMA_OCR_PROMPT;

    /**
     * @param apiKey Optional empty string or JSON `API Key with Endpoint` credential carrying `endpoint`/`baseUrl`/`host`.
     * @param modelName Optional Ollama model tag (defaults to {@link DEFAULT_MODEL}).
     * @param baseUrl Optional Ollama host override (defaults to credential endpoint, `OLLAMA_BASE_URL`/`OLLAMA_HOST`, or `http://localhost:11434`).
     */
    constructor(apiKey?: string, modelName?: string, baseUrl?: string) {
        super(apiKey || '', modelName);
        this._baseUrl = normalizeOllamaBaseUrl(
            baseUrl?.trim() ||
                this.CredentialEndpoint ||
                process.env['OLLAMA_BASE_URL']?.trim() ||
                process.env['OLLAMA_HOST']?.trim() ||
                OllamaDocumentParser.DEFAULT_BASE_URL,
        );
    }

    /** Ollama vision/OCR models output Markdown without spatial bounding boxes. */
    public override get SupportsBoundingBoxes(): boolean {
        return false;
    }

    /** Effective Ollama server URL. */
    public get BaseURL(): string {
        return this._baseUrl;
    }

    /** Shared cached Ollama SDK client (invalidated whenever settings change). */
    public get OllamaClient(): Ollama {
        return this.GetOrCreateClient<Ollama>(() =>
            new Ollama({
                host: this._baseUrl,
                ...this.BuildTransportClientOptions(),
            }),
        );
    }

    /**
     * Supports `baseUrl` / `host` / `endpoint`, `keepAlive`, and `prompt`.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Matches BaseModel.SetAdditionalSettings signature
    public override SetAdditionalSettings(settings: Record<string, any>): void {
        if (!settings || typeof settings !== 'object') {
            return;
        }
        const host = settings['baseUrl'] ?? settings['host'] ?? settings['endpoint'];
        if (typeof host === 'string' && host.trim().length > 0) {
            this._baseUrl = normalizeOllamaBaseUrl(host.trim());
        }
        if (settings['keepAlive'] !== undefined) {
            this._keepAlive = settings['keepAlive'];
        }
        if (typeof settings['prompt'] === 'string' && settings['prompt'].trim().length > 0) {
            this._prompt = settings['prompt'];
        }
        super.SetAdditionalSettings(settings);
    }

    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        const model = this.ResolveModelName(params, OllamaDocumentParser.DEFAULT_MODEL);
        const base64Image = this.EncodeImageBase64(params.Image);
        const scoped = this.clientForRequest(params.Signal);

        const request: ChatRequest & { stream: false } = {
            model,
            stream: false,
            messages: [
                {
                    role: 'user',
                    content: this._prompt,
                    images: [base64Image],
                },
            ],
            options: {
                temperature: 0,
            },
            keep_alive: this._keepAlive,
        };

        const startMs = Date.now();
        let response: ChatResponse;
        try {
            response = await scoped.Client.chat(request);
        } finally {
            scoped.Dispose();
        }
        const elapsedMs = Math.max(0, Date.now() - startMs);

        const rawContent = response?.message?.content ?? '';
        let elements: ParsedLayoutElement[] = ParseNemotronTokenOutput(rawContent);
        if (elements.length === 0) {
            elements = ParseMarkdownToLayoutElements(rawContent, 'OllamaMarkdown');
        }

        const usage: ParsePageUsage = {
            ...(typeof response?.prompt_eval_count === 'number' ? { InputTokens: response.prompt_eval_count } : {}),
            ...(typeof response?.eval_count === 'number' ? { OutputTokens: response.eval_count } : {}),
            Milliseconds: elapsedMs,
        };

        return {
            PageNumber: params.PageNumber,
            Elements: elements,
            Markdown: JoinParsedElementsMarkdown(elements),
            Usage: usage,
        };
    }

    private clientForRequest(signal: AbortSignal | undefined): CancellableOllamaClient {
        if (!signal) {
            return { Client: this.OllamaClient, Dispose: () => undefined };
        }
        return CreateCancellableOllamaClient(this._baseUrl, signal, this.CustomFetch);
    }
}

function normalizeOllamaBaseUrl(rawUrl: string): string {
    const trimmed = trimTrailingSlashes(rawUrl.trim());
    if (trimmed.length === 0) {
        return OllamaDocumentParser.DEFAULT_BASE_URL;
    }
    if (!/^https?:\/\//i.test(trimmed)) {
        return `http://${trimmed}`;
    }
    return trimmed;
}

function trimTrailingSlashes(url: string): string {
    let end = url.length;
    while (end > 0 && url.charCodeAt(end - 1) === 47) {
        end--;
    }
    return url.slice(0, end);
}
