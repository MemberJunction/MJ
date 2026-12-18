/**
 * @fileoverview Shared multi-page document layout parsing service.
 *
 * Used directly by both the content pipeline (`DocumentLayoutExtractor`) and core actions
 * (`Parse Document Layout`, `PDF Extractor` fallback) so text-layer detection, PDF rasterization,
 * image pass-through, page-range selection, concurrency control, and `BaseDocumentParser` execution
 * live in one place.
 *
 * @module @memberjunction/ai-prompts
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    AIAPIKey,
    AICredentialScope,
    BaseDocumentParser,
    ParsedLayoutElement,
    ParsePageMimeType,
    ParsePageResult,
    ParsePageUsage,
} from '@memberjunction/ai';
import {
    BuildStructuredPdfText,
    ParsePageRange,
    ParsePdfPages,
    PdfCanvasModule,
    PdfPageLimitExceededError,
    PrepareImagePages,
    RenderPdfPages,
} from '@memberjunction/document-parsing';
import { AIDocumentParserRunner } from './AIDocumentParserRunner';
import type { ResolvedDocumentParser } from './document-parser-runner.types';

/** Default minimum non-whitespace characters per page for a PDF text layer to count as readable. */
export const DEFAULT_MIN_TEXT_LAYER_CHARS_PER_PAGE = 50;

/** Default number of pages parsed concurrently when calling a document layout parser model. */
export const DEFAULT_DOCUMENT_LAYOUT_CONCURRENCY = 2;

/** Hard upper bound on per-document concurrent page calls to avoid overwhelming a single GPU/API. */
const MAX_DOCUMENT_LAYOUT_CONCURRENCY = 8;

/** File extensions supported by {@link DocumentLayoutService}. */
export const SUPPORTED_DOCUMENT_LAYOUT_FILE_TYPES = ['pdf', 'png', 'jpg', 'jpeg', 'tiff', 'tif'] as const;

const SUPPORTED_FILE_TYPE_SET = new Set<string>(SUPPORTED_DOCUMENT_LAYOUT_FILE_TYPES);

/** Whether to try the PDF's embedded text layer first (`Fallback`) or always invoke the layout model (`Always`). */
export type DocumentLayoutMode = 'Fallback' | 'Always';

/** One layout element annotated with its 1-based page number. */
export interface DocumentLayoutElement extends ParsedLayoutElement {
    /** 1-based page number where this element appeared. */
    PageNumber: number;
}

/** Per-page output returned by {@link DocumentLayoutService.ParseDocument}. */
export interface DocumentLayoutPage {
    /** 1-based page number. */
    PageNumber: number;
    /** Elements detected on this page (empty when `UsedTextLayer` is true). */
    Elements: ParsedLayoutElement[];
    /** Reading-order Markdown or text for this page. */
    Markdown: string;
}

/** Input parameters for {@link DocumentLayoutService.ParseDocument}. */
export interface ParseDocumentLayoutParams {
    /** Raw document bytes (PDF or image). */
    Bytes: Uint8Array;
    /** File extension or MIME-like token (`pdf`, `png`, `jpg`, `jpeg`, `tiff`, `tif`). */
    FileType: string;
    /** User on whose behalf `AIEngine` and credentials are resolved. Required when calling a model. */
    ContextUser?: UserInfo;
    /** Optional metadata provider forwarded to `AIEngine`. */
    Provider?: IMetadataProvider;
    /** `'Fallback'` (default) uses PDF text layer when meaningful; `'Always'` always runs the parser model. */
    Mode?: DocumentLayoutMode;
    /** Minimum average non-whitespace chars/page to accept a PDF's text layer in `Fallback` mode. Default 50. */
    MinTextLayerCharsPerPage?: number;
    /** Optional page selection (e.g. `"1-5"`, `"1,3,5"`, or `[1, 2]`). Applies to PDFs. */
    Pages?: string | readonly number[];
    /** Rasterization DPI for PDFs (default 150). */
    Dpi?: number;
    /** Maximum number of pages allowed to be parsed. Exceeding it throws {@link PdfPageLimitExceededError}. */
    MaxPages?: number;
    /** Concurrent page parse requests (`1..8`, default 2). */
    Concurrency?: number;
    /** Optional `MJ: AI Models.ID` override. */
    ModelID?: string;
    /** Optional `MJ: AI Models.Name` override. */
    ModelName?: string;
    /** Optional `MJ: AI Vendors.Name` override. */
    VendorName?: string;
    /** Whether to retain bounding boxes on parsed elements. Default `true`. */
    IncludeBoundingBoxes?: boolean;
    /** Whether to request semantic classes. Default `true`. */
    IncludeClasses?: boolean;
    /** Optional per-call API keys keyed by driver class. */
    APIKeys?: AIAPIKey[];
    /** Optional credential scope. */
    CredentialScope?: AICredentialScope;
    /** Optional per-request credential ID. */
    CredentialID?: string;
    /** Optional per-page timeout in milliseconds. */
    TimeoutMS?: number;
    /** Optional abort signal checked before and between pages and forwarded to drivers. */
    Signal?: AbortSignal;
    /** Optional progress callback invoked as pages are rasterized and parsed. */
    ReportProgress?: (message: string) => void;
    /** Optional Canvas module forwarded to `RenderPdfPages` / `PrepareImagePages`. */
    CanvasModule?: PdfCanvasModule;
    /** Optional pre-instantiated parser driver (bypasses `AIEngine` lookup when supplied). */
    ParserOverride?: {
        Driver: BaseDocumentParser;
        ModelName?: string;
        VendorName?: string;
        DriverClass?: string;
        APIName?: string;
    };
}

/** Result returned by {@link DocumentLayoutService.ParseDocument}. */
export interface ParseDocumentLayoutResult {
    /** Full document Markdown joined across pages in reading order. */
    Markdown: string;
    /** Flattened layout elements across all pages in reading order. */
    Elements: DocumentLayoutElement[];
    /** Per-page results in ascending page order. */
    Pages: DocumentLayoutPage[];
    /** Total number of pages processed. */
    PageCount: number;
    /** True when satisfied from the PDF's embedded text layer with zero model calls. */
    UsedTextLayer: boolean;
    /** Catalog name of the model that parsed the document, if a model ran. */
    UsedModel?: string;
    /** Catalog vendor name, if a model ran. */
    UsedVendor?: string;
    /** Driver class key that ran, if a model ran. */
    UsedDriverClass?: string;
    /** Document title read from PDF metadata when using the text layer. */
    DocumentTitle?: string;
    /** Aggregated token and wall-clock usage across all model-parsed pages. */
    Usage?: ParsePageUsage;
}

/** Thrown when no `Document Parser` model has credentials or endpoint configuration available. */
export class NoDocumentParserConfiguredError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'NoDocumentParserConfiguredError';
    }
}

/** Thrown when the input file type is not a supported PDF or image format. */
export class UnsupportedDocumentFileTypeError extends Error {
    public readonly FileType: string;

    constructor(fileType: string) {
        super(
            `Unsupported file type '${fileType}' for document layout parsing. ` +
            `Supported types: ${SUPPORTED_DOCUMENT_LAYOUT_FILE_TYPES.join(', ')}.`,
        );
        this.name = 'UnsupportedDocumentFileTypeError';
        this.FileType = fileType;
    }
}

/**
 * Orchestrates multi-page document layout parsing across born-digital PDFs, scanned PDFs, and
 * standalone page images.
 */
export class DocumentLayoutService {
    private readonly _runner: AIDocumentParserRunner;

    constructor(runner?: AIDocumentParserRunner) {
        this._runner = runner ?? new AIDocumentParserRunner();
    }

    /**
     * Parses a PDF or image into structured layout elements and reading-order Markdown.
     */
    public async ParseDocument(params: ParseDocumentLayoutParams): Promise<ParseDocumentLayoutResult> {
        const fileType = normalizeFileType(params.FileType);
        if (!SUPPORTED_FILE_TYPE_SET.has(fileType)) {
            throw new UnsupportedDocumentFileTypeError(params.FileType);
        }
        if (!(params.Bytes instanceof Uint8Array) || params.Bytes.byteLength === 0) {
            throw new Error('Document bytes must be a non-empty Uint8Array');
        }
        throwIfAborted(params.Signal);

        const mode: DocumentLayoutMode = params.Mode ?? 'Fallback';
        const requestedPages = params.Pages != null ? ParsePageRange(params.Pages, undefined, params.MaxPages) : undefined;

        if (fileType === 'pdf' && mode === 'Fallback') {
            const textLayerResult = await this.tryPdfTextLayer(params, requestedPages);
            if (textLayerResult) {
                return textLayerResult;
            }
        }

        // Verify a parser is available BEFORE spending CPU rasterizing pages, and resolve once per document.
        const resolvedOverride = params.ParserOverride;
        let preResolvedCandidates: readonly ResolvedDocumentParser[] | undefined;
        let defaultModelName = resolvedOverride?.ModelName;
        let defaultVendorName = resolvedOverride?.VendorName;
        let defaultDriverClass = resolvedOverride?.DriverClass;

        if (!resolvedOverride) {
            if (!params.ContextUser) {
                throw new Error('DocumentLayoutService requires ContextUser to resolve a Document Parser model');
            }
            const candidates = await this._runner.ResolveCandidates({
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                ModelID: params.ModelID,
                ModelName: params.ModelName,
                VendorName: params.VendorName,
                APIKeys: params.APIKeys,
                CredentialScope: params.CredentialScope,
                CredentialID: params.CredentialID,
            });
            if (candidates.length === 0) {
                throw new NoDocumentParserConfiguredError(
                    'No active Document Parser model has credentials or endpoint configuration available.',
                );
            }
            preResolvedCandidates = candidates;
            defaultModelName = candidates[0].ModelName;
            defaultVendorName = candidates[0].VendorName;
            defaultDriverClass = candidates[0].DriverClass;
        }

        const pageImages = await this.preparePages(params, fileType, requestedPages);
        if (pageImages.length === 0) {
            return {
                Markdown: '',
                Elements: [],
                Pages: [],
                PageCount: 0,
                UsedTextLayer: false,
                UsedModel: defaultModelName,
                UsedVendor: defaultVendorName,
                UsedDriverClass: defaultDriverClass,
            };
        }

        const concurrency = clampConcurrency(params.Concurrency);
        const pageOutputs = new Array<{
            Result: ParsePageResult;
            ModelName?: string;
            VendorName?: string;
            DriverClass?: string;
        }>(pageImages.length);
        let nextIndex = 0;
        let completedCount = 0;

        // Per-document AbortController linked to caller's signal so a failure on one page cancels sibling workers.
        const docAbort = new AbortController();
        let onParentAbort: (() => void) | undefined;
        if (params.Signal) {
            if (params.Signal.aborted) {
                docAbort.abort(params.Signal.reason);
            } else {
                onParentAbort = () => docAbort.abort(params.Signal?.reason);
                params.Signal.addEventListener('abort', onParentAbort, { once: true });
            }
        }

        const worker = async (): Promise<void> => {
            while (nextIndex < pageImages.length) {
                throwIfAborted(docAbort.signal);
                const idx = nextIndex++;
                const page = pageImages[idx];
                try {
                    const parsed = await this.parseSinglePage(page, params, docAbort.signal, preResolvedCandidates);
                    pageOutputs[idx] = parsed;
                    completedCount++;
                    params.ReportProgress?.(`parsed page ${page.PageNumber} (${completedCount}/${pageImages.length})`);
                } catch (error: unknown) {
                    if (!docAbort.signal.aborted) {
                        docAbort.abort(error);
                    }
                    throw error;
                }
            }
        };

        const workerCount = Math.min(concurrency, pageImages.length);
        try {
            await Promise.all(Array.from({ length: workerCount }, () => worker()));
        } finally {
            if (params.Signal && onParentAbort) {
                params.Signal.removeEventListener('abort', onParentAbort);
            }
        }

        const pages: DocumentLayoutPage[] = pageOutputs.map((out) => ({
            PageNumber: out.Result.PageNumber,
            Elements: out.Result.Elements,
            Markdown: out.Result.Markdown,
        }));

        const elements: DocumentLayoutElement[] = [];
        for (const page of pages) {
            for (const el of page.Elements) {
                elements.push({ ...el, PageNumber: page.PageNumber });
            }
        }

        const markdown = pages
            .map((p) => p.Markdown.trim())
            .filter((m) => m.length > 0)
            .join('\n\n');

        // Deterministic model/vendor attribution from ordered page results (no completion-order race).
        const firstAttributed = pageOutputs.find((o) => Boolean(o.ModelName || o.VendorName || o.DriverClass));
        const usedModel = firstAttributed?.ModelName ?? defaultModelName;
        const usedVendor = firstAttributed?.VendorName ?? defaultVendorName;
        const usedDriverClass = firstAttributed?.DriverClass ?? defaultDriverClass;
        const usage = aggregatePageUsage(pageOutputs.map((o) => o.Result.Usage));

        return {
            Markdown: markdown,
            Elements: elements,
            Pages: pages,
            PageCount: pages.length,
            UsedTextLayer: false,
            UsedModel: usedModel,
            UsedVendor: usedVendor,
            UsedDriverClass: usedDriverClass,
            ...(usage ? { Usage: usage } : {}),
        };
    }

    private async tryPdfTextLayer(
        params: ParseDocumentLayoutParams,
        requestedPages: number[] | undefined,
    ): Promise<ParseDocumentLayoutResult | null> {
        let parsedPdf;
        try {
            parsedPdf = await ParsePdfPages(params.Bytes);
        } catch {
            // If pdf-parse fails to read the text layer, fall through to rasterize + layout model.
            return null;
        }

        const totalPages = parsedPdf.PageTexts.length;
        if (totalPages === 0) {
            return null;
        }

        const selectedNumbers = requestedPages && requestedPages.length > 0
            ? requestedPages.filter((p) => p >= 1 && p <= totalPages)
            : Array.from({ length: totalPages }, (_, i) => i + 1);

        if (params.MaxPages != null && selectedNumbers.length > params.MaxPages) {
            throw new PdfPageLimitExceededError(selectedNumbers.length, params.MaxPages);
        }

        const selectedTexts = selectedNumbers.map((p) => parsedPdf.PageTexts[p - 1] ?? '');
        const nonWhitespaceChars = selectedTexts.reduce((sum, txt) => sum + txt.replace(/\s+/g, '').length, 0);
        const minPerPage = params.MinTextLayerCharsPerPage ?? DEFAULT_MIN_TEXT_LAYER_CHARS_PER_PAGE;

        if (selectedTexts.length === 0 || nonWhitespaceChars < minPerPage * selectedTexts.length) {
            return null;
        }

        const isFullDoc = selectedNumbers.length === totalPages;
        const markdown = isFullDoc
            ? BuildStructuredPdfText(parsedPdf).Text
            : selectedTexts.map((t) => t.trim()).filter((t) => t.length > 0).join('\n\n');

        const pages: DocumentLayoutPage[] = selectedNumbers.map((pageNumber, idx) => ({
            PageNumber: pageNumber,
            Elements: [],
            Markdown: selectedTexts[idx].trim(),
        }));

        params.ReportProgress?.(
            `extracted embedded text layer (${selectedNumbers.length} page(s), zero model calls)`,
        );

        return {
            Markdown: markdown,
            Elements: [],
            Pages: pages,
            PageCount: selectedNumbers.length,
            UsedTextLayer: true,
            DocumentTitle: parsedPdf.Title,
        };
    }

    private async preparePages(
        params: ParseDocumentLayoutParams,
        fileType: string,
        requestedPages: number[] | undefined,
    ): Promise<Array<{ PageNumber: number; Image: Uint8Array; MimeType: ParsePageMimeType }>> {
        if (fileType === 'pdf') {
            const rendered = await RenderPdfPages(params.Bytes, {
                Dpi: params.Dpi,
                MaxPages: params.MaxPages,
                Pages: requestedPages,
                Signal: params.Signal,
                CanvasModule: params.CanvasModule,
                OnPageRendered: (pageNum, idx, total) => {
                    params.ReportProgress?.(`rasterized PDF page ${pageNum} (${idx}/${total})`);
                },
            });
            return rendered.map((r) => ({
                PageNumber: r.PageNumber,
                Image: r.Png,
                MimeType: 'image/png' as const,
            }));
        }

        const images = await PrepareImagePages(params.Bytes, fileType, params.CanvasModule);
        if (params.MaxPages != null && images.length > params.MaxPages) {
            throw new PdfPageLimitExceededError(images.length, params.MaxPages);
        }
        return images;
    }

    private async parseSinglePage(
        page: { PageNumber: number; Image: Uint8Array; MimeType: ParsePageMimeType },
        params: ParseDocumentLayoutParams,
        signal: AbortSignal,
        preResolvedCandidates: readonly ResolvedDocumentParser[] | undefined,
    ): Promise<{ Result: ParsePageResult; ModelName?: string; VendorName?: string; DriverClass?: string }> {
        if (params.ParserOverride) {
            const result = await params.ParserOverride.Driver.ParsePage({
                Image: page.Image,
                MimeType: page.MimeType,
                PageNumber: page.PageNumber,
                Model: params.ParserOverride.APIName,
                Signal: signal,
                Options: {
                    IncludeBoundingBoxes: params.IncludeBoundingBoxes,
                    IncludeClasses: params.IncludeClasses,
                },
            });
            return {
                Result: result,
                ModelName: params.ParserOverride.ModelName,
                VendorName: params.ParserOverride.VendorName,
                DriverClass: params.ParserOverride.DriverClass,
            };
        }

        const run = await this._runner.ParsePage({
            ContextUser: params.ContextUser!,
            Provider: params.Provider,
            ModelID: params.ModelID,
            ModelName: params.ModelName,
            VendorName: params.VendorName,
            APIKeys: params.APIKeys,
            CredentialScope: params.CredentialScope,
            CredentialID: params.CredentialID,
            PreResolvedCandidates: preResolvedCandidates,
            Image: page.Image,
            MimeType: page.MimeType,
            PageNumber: page.PageNumber,
            Signal: signal,
            TimeoutMS: params.TimeoutMS,
            Options: {
                IncludeBoundingBoxes: params.IncludeBoundingBoxes,
                IncludeClasses: params.IncludeClasses,
            },
        });

        if (!run.Success || !run.Result) {
            if (run.ErrorCode === 'NO_PARSER_CONFIGURED') {
                throw new NoDocumentParserConfiguredError(run.ErrorMessage ?? 'No document parser configured');
            }
            if (run.ErrorCode === 'CANCELLED') {
                const abortErr = new Error(run.ErrorMessage ?? 'Document layout parsing was cancelled');
                abortErr.name = 'AbortError';
                throw abortErr;
            }
            throw new Error(`Failed to parse page ${page.PageNumber}: ${run.ErrorMessage ?? 'unknown error'}`);
        }

        return {
            Result: run.Result,
            ModelName: run.ModelName,
            VendorName: run.VendorName,
            DriverClass: run.DriverClass,
        };
    }
}

function aggregatePageUsage(usages: Array<ParsePageUsage | undefined>): ParsePageUsage | undefined {
    let hasAny = false;
    let hasInput = false;
    let hasOutput = false;
    let inputTokens = 0;
    let outputTokens = 0;
    let milliseconds = 0;

    for (const u of usages) {
        if (!u) {
            continue;
        }
        hasAny = true;
        if (typeof u.InputTokens === 'number' && Number.isFinite(u.InputTokens)) {
            hasInput = true;
            inputTokens += u.InputTokens;
        }
        if (typeof u.OutputTokens === 'number' && Number.isFinite(u.OutputTokens)) {
            hasOutput = true;
            outputTokens += u.OutputTokens;
        }
        if (typeof u.Milliseconds === 'number' && Number.isFinite(u.Milliseconds)) {
            milliseconds += u.Milliseconds;
        }
    }

    if (!hasAny) {
        return undefined;
    }
    return {
        ...(hasInput ? { InputTokens: inputTokens } : {}),
        ...(hasOutput ? { OutputTokens: outputTokens } : {}),
        Milliseconds: milliseconds,
    };
}

function normalizeFileType(fileType: string): string {
    const cleaned = (fileType ?? '').trim().toLowerCase().replace(/^\./, '');
    switch (cleaned) {
        case 'application/pdf':
            return 'pdf';
        case 'image/png':
            return 'png';
        case 'image/jpeg':
            return 'jpeg';
        case 'image/tiff':
            return 'tiff';
        default:
            return cleaned;
    }
}

function clampConcurrency(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
        return DEFAULT_DOCUMENT_LAYOUT_CONCURRENCY;
    }
    return Math.min(Math.floor(value), MAX_DOCUMENT_LAYOUT_CONCURRENCY);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
        const reason = signal.reason instanceof Error ? signal.reason : new Error('Document layout parsing aborted');
        throw reason;
    }
}
