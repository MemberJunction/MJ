/**
 * @fileoverview Abstract base class for AI document layout parser implementations.
 *
 * Provides the provider-agnostic seam for models that turn a rendered document page image
 * (PNG/JPEG) into structured layout elements (semantic classes, Markdown text, and optional
 * normalized bounding boxes). Drivers register via `@RegisterClass(BaseDocumentParser, '<DriverClass>')`
 * and are resolved through `AIEngine` / `ClassFactory` by `MJ: AI Model Types` (`Document Parser`).
 *
 * @module @memberjunction/ai
 */

import { BaseModel } from './baseModel';
import { ThrowIfAborted } from './cancellation';
import {
    ClampBoundingBox,
    DocumentParserCredential,
    JoinParsedElementsMarkdown,
    NormalizeDocumentElementClass,
    ParseDocumentParserCredential,
    ParsedLayoutElement,
    ParsePageParams,
    ParsePageResult,
} from './documentParser.types';

const ALLOWED_MIME_TYPES = new Set<string>(['image/png', 'image/jpeg']);

/**
 * Abstract base class for document layout parsers (NVIDIA NIM Nemotron Parse, vLLM / OpenAI-compatible
 * endpoints, local Ollama vision/OCR models, and other vendors).
 *
 * Implementations should:
 * 1. Register with `@RegisterClass(BaseDocumentParser, '<DriverClass>')`
 * 2. Override {@link RequiresAPIKey} to `false` if the driver talks to a keyless local service (e.g. Ollama)
 * 3. Override {@link SupportsBoundingBoxes} to `false` if the driver cannot emit spatial coordinates
 * 4. Implement {@link DoParse} and forward `params.Signal` to every outbound HTTP request
 */
export abstract class BaseDocumentParser extends BaseModel {
    /**
     * Whether this driver requires a non-empty API key before executing. Local providers such as
     * Ollama override this to `false` so credential checks accept them without a key.
     */
    public static readonly RequiresAPIKey: boolean = true;

    protected _modelName: string;
    protected readonly _credential: DocumentParserCredential;

    /**
     * Creates a new document parser instance.
     * @param apiKey Raw API key string, or JSON-serialized AI Credential values (e.g. `{"apiKey":"…","endpoint":"…"}`).
     * @param modelName Optional default vendor model name to use when `params.Model` is not passed.
     */
    constructor(apiKey: string, modelName?: string) {
        super(apiKey);
        this._credential = ParseDocumentParserCredential(apiKey);
        this._modelName = modelName?.trim() || this._credential.Model || '';
    }

    /** Instance accessor for {@link BaseDocumentParser.RequiresAPIKey}. */
    public get RequiresAPIKey(): boolean {
        return (this.constructor as typeof BaseDocumentParser).RequiresAPIKey;
    }

    /** Configured default model name for this parser, if any. */
    public get ModelName(): string {
        return this._modelName;
    }

    /**
     * Whether this driver can emit page-relative bounding boxes. Vision-LLM drivers that only return
     * Markdown (such as Ollama vision models) override this to `false`.
     */
    public get SupportsBoundingBoxes(): boolean {
        return true;
    }

    /** Parsed API key string (empty when omitted or malformed). */
    protected get ResolvedAPIKey(): string {
        return this._credential.APIKey;
    }

    /** Endpoint URL carried by an `API Key with Endpoint` credential, if present. */
    protected get CredentialEndpoint(): string | undefined {
        return this._credential.Endpoint;
    }

    /**
     * Parses a single document page image into normalized layout elements and reading-order Markdown.
     *
     * Performs input validation, credential-parse verification, pre-flight cancellation checking,
     * bounding-box normalization/filtering, and timing capture around {@link DoParse}.
     */
    public async ParsePage(params: ParsePageParams): Promise<ParsePageResult> {
        this.validateParams(params);
        if (this._credential.ParseError) {
            throw new Error(this._credential.ParseError);
        }
        ThrowIfAborted(params.Signal, this.constructor.name);

        const startMs = Date.now();
        const raw = await this.DoParse(params);
        const elapsedMs = Math.max(0, Date.now() - startMs);

        return this.standardizeResult(raw, params, elapsedMs);
    }

    /**
     * Provider-specific single-page parsing implementation.
     * Subclasses must honor `params.Signal` on outbound requests and map vendor output into
     * {@link ParsePageResult}.
     */
    protected abstract DoParse(params: ParsePageParams): Promise<ParsePageResult>;

    /** Resolves the effective vendor model name from per-call params, instance config, or driver default. */
    protected ResolveModelName(params: ParsePageParams, defaultModel: string): string {
        const fromParams = params.Model?.trim();
        if (fromParams) {
            return fromParams;
        }
        const fromInstance = this._modelName.trim();
        if (fromInstance) {
            return fromInstance;
        }
        return defaultModel;
    }

    /** Encodes image bytes as a base64 string for JSON APIs. */
    protected EncodeImageBase64(image: Uint8Array): string {
        return Buffer.from(image.buffer, image.byteOffset, image.byteLength).toString('base64');
    }

    /** Encodes image bytes as a `data:<mime>;base64,...` URL for OpenAI-compatible vision APIs. */
    protected EncodeImageDataUrl(image: Uint8Array, mimeType: ParsePageParams['MimeType']): string {
        return `data:${mimeType};base64,${this.EncodeImageBase64(image)}`;
    }

    private validateParams(params: ParsePageParams): void {
        if (!params || typeof params !== 'object') {
            throw new Error('ParsePageParams is required');
        }
        if (!(params.Image instanceof Uint8Array) || params.Image.byteLength === 0) {
            throw new Error('ParsePageParams.Image must be a non-empty Uint8Array');
        }
        if (!ALLOWED_MIME_TYPES.has(params.MimeType)) {
            throw new Error(`Unsupported MimeType '${String(params.MimeType)}'; expected 'image/png' or 'image/jpeg'`);
        }
        if (!Number.isInteger(params.PageNumber) || params.PageNumber < 1) {
            throw new Error(`ParsePageParams.PageNumber must be a positive integer; received ${String(params.PageNumber)}`);
        }
    }

    private standardizeResult(
        raw: ParsePageResult,
        params: ParsePageParams,
        elapsedMs: number,
    ): ParsePageResult {
        const includeBoxes = this.SupportsBoundingBoxes && params.Options?.IncludeBoundingBoxes !== false;
        const elements: ParsedLayoutElement[] = (raw.Elements ?? []).map((el) => {
            const normalizedClass = el.Class ?? NormalizeDocumentElementClass(el.VendorClass);
            const normalizedBox = includeBoxes ? ClampBoundingBox(el.BoundingBox) : undefined;
            return {
                Class: normalizedClass,
                VendorClass: el.VendorClass ?? normalizedClass,
                Text: typeof el.Text === 'string' ? el.Text : '',
                ...(normalizedBox ? { BoundingBox: normalizedBox } : {}),
            };
        });

        const markdown = typeof raw.Markdown === 'string' && raw.Markdown.trim().length > 0
            ? raw.Markdown
            : JoinParsedElementsMarkdown(elements);

        return {
            PageNumber: params.PageNumber,
            Elements: elements,
            Markdown: markdown,
            Usage: {
                ...(raw.Usage?.InputTokens != null ? { InputTokens: raw.Usage.InputTokens } : {}),
                ...(raw.Usage?.OutputTokens != null ? { OutputTokens: raw.Usage.OutputTokens } : {}),
                Milliseconds: raw.Usage?.Milliseconds != null && Number.isFinite(raw.Usage.Milliseconds)
                    ? Math.max(0, raw.Usage.Milliseconds)
                    : elapsedMs,
            },
        };
    }
}
