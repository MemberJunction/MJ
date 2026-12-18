/**
 * @fileoverview {@link DocumentLayoutExtractor} — content-pipeline extractor for scanned PDFs and
 * page images powered by `BaseDocumentParser` models via {@link DocumentLayoutService}.
 *
 * Opt-in per source (never the default PDF extractor so tenant documents are never sent to a hosted
 * model unexpectedly). In default `Fallback` mode, born-digital PDFs use the embedded text layer
 * with zero model calls. Scanned PDFs and images (PNG/JPG/JPEG/TIFF) are rasterized/prepared and
 * parsed page by page, dropping `PageHeader`/`PageFooter` elements, splitting into one
 * `ContentBlock` per section (`Title`/`SectionHeader`) with stable `p{page}-s{n}` keys, preserving
 * Markdown tables intact, and attaching page-relative bounding-box regions in
 * `DocumentLayout.regions` for downstream citation highlighting.
 *
 * @module @memberjunction/content-pipeline
 */

import { RegisterClass } from '@memberjunction/global';
import type { DocumentBoundingBox, DocumentElementClass } from '@memberjunction/ai';
import {
    DocumentLayoutElement,
    DocumentLayoutMode,
    DocumentLayoutService,
    NoDocumentParserConfiguredError,
    UnsupportedDocumentFileTypeError,
} from '@memberjunction/ai-prompts';
import {
    PdfPageLimitExceededError,
    PdfRasterizerUnavailableError,
} from '@memberjunction/document-parsing';
import {
    BaseContentExtractor,
    ContentBlock,
    ExtractRequest,
    ExtractResult,
    FatalStageError,
    TransientStageError,
} from '@memberjunction/content-pipeline-base';

/** The registered extractor key. */
export const DOCUMENT_LAYOUT_EXTRACTOR = 'DocumentLayout';

/** One bounding-box region stored in the `DocumentLayout.regions` working-record extension. */
export interface DocumentLayoutRegion {
    /** 1-based page number. */
    PageNumber: number;
    /** Normalized semantic class of the element. */
    Class: DocumentElementClass;
    /** Normalized page-relative bounding box (`0..1`). */
    BoundingBox: DocumentBoundingBox;
}

/**
 * Turns scanned PDFs and page images into section-structured `ContentBlock`s using any registered
 * `Document Parser` AI model.
 */
@RegisterClass(BaseContentExtractor, DOCUMENT_LAYOUT_EXTRACTOR)
export class DocumentLayoutExtractor extends BaseContentExtractor {
    public readonly Key = DOCUMENT_LAYOUT_EXTRACTOR;
    public readonly SupportedFileTypes = ['pdf', 'png', 'jpg', 'jpeg', 'tiff', 'tif'] as const;

    private readonly _service: DocumentLayoutService;

    constructor(service?: DocumentLayoutService) {
        super();
        this._service = service instanceof DocumentLayoutService ? service : new DocumentLayoutService();
    }

    public async Extract(request: ExtractRequest): Promise<ExtractResult> {
        if (request.Signal.aborted) {
            throw new TransientStageError('DocumentLayout extraction cancelled before starting');
        }
        if (!(request.Content instanceof Uint8Array) || request.Content.byteLength === 0) {
            throw new FatalStageError('DocumentLayout extractor received empty content bytes');
        }

        const options = request.Options ?? {};
        const mode = resolveModeStrict(options['Mode']);
        const maxPages = positiveInt(options['MaxPages']) ?? request.Tuning?.MaxDocumentLayoutPages ?? null;
        if (maxPages === null) {
            throw new FatalStageError(
                'DocumentLayout extractor requires a page limit: configure ExtractorOptions.DocumentLayout.MaxPages or Tuning.MaxDocumentLayoutPages.',
            );
        }

        const concurrency = positiveInt(options['Concurrency']) ?? request.Tuning?.DocumentLayoutConcurrency;
        const dpi = parseValidatedDpi(options['Dpi']);
        const minTextLayerCharsPerPage = positiveInt(options['MinTextLayerCharsPerPage']) ?? undefined;
        const modelName = nonEmptyString(options['ModelName']);
        const modelID = nonEmptyString(options['ModelID']);
        const vendorName = nonEmptyString(options['VendorName']);
        const includeBoundingBoxes = options['IncludeBoundingBoxes'] !== false;

        try {
            const parsed = await this._service.ParseDocument({
                Bytes: request.Content,
                FileType: request.FileType,
                ContextUser: request.ContextUser,
                Provider: request.Provider,
                Mode: mode,
                MinTextLayerCharsPerPage: minTextLayerCharsPerPage,
                Dpi: dpi,
                MaxPages: maxPages,
                Concurrency: concurrency,
                ModelID: modelID,
                ModelName: modelName,
                VendorName: vendorName,
                IncludeBoundingBoxes: includeBoundingBoxes,
                Signal: request.Signal,
                ReportProgress: (msg) => request.ReportProgress(msg),
            });

            if (parsed.UsedTextLayer) {
                return parsed.Markdown.length === 0
                    ? { Blocks: [] }
                    : {
                          Blocks: [
                              {
                                  Text: parsed.Markdown,
                                  ...(parsed.DocumentTitle ? { Title: parsed.DocumentTitle } : {}),
                              },
                          ],
                      };
            }

            const blocks = BuildSectionBlocksFromLayout(parsed.Elements);
            return { Blocks: blocks };
        } catch (error: unknown) {
            if (error instanceof FatalStageError || error instanceof TransientStageError) {
                throw error;
            }
            if (
                error instanceof PdfPageLimitExceededError ||
                error instanceof NoDocumentParserConfiguredError ||
                error instanceof UnsupportedDocumentFileTypeError ||
                error instanceof PdfRasterizerUnavailableError
            ) {
                throw new FatalStageError(error.message, { cause: error });
            }
            if (!request.ContextUser && error instanceof Error && error.message.includes('ContextUser')) {
                throw new FatalStageError(error.message, { cause: error });
            }
            // Per-page failures, network timeouts, rate limits, and mid-document aborts are retriable
            // item failures rather than silent empty pages.
            const message = error instanceof Error ? error.message : String(error);
            throw new TransientStageError(`DocumentLayout extraction failed: ${message}`, { cause: error });
        }
    }
}

/**
 * Converts flat reading-order {@link DocumentLayoutElement}s into section-level {@link ContentBlock}s:
 * - Drops `PageHeader` and `PageFooter` elements
 * - Starts a new section block at each `Title` or `SectionHeader` (using the stripped heading as `Title`)
 * - Preserves tables and body elements intact as Markdown
 * - Assigns stable keys `p{startPage}-s{sectionIndexOnPage}` so re-extraction matches existing children
 * - Attaches each section's bounding boxes under `Extensions.DocumentLayout.regions`
 */
export function BuildSectionBlocksFromLayout(elements: readonly DocumentLayoutElement[]): ContentBlock[] {
    interface SectionAccumulator {
        StartPage: number;
        Title?: string;
        Parts: string[];
        Regions: DocumentLayoutRegion[];
    }

    const sections: SectionAccumulator[] = [];
    let current: SectionAccumulator | null = null;

    for (const element of elements) {
        if (element.Class === 'PageHeader' || element.Class === 'PageFooter') {
            continue;
        }
        const text = element.Text.trim();
        const isHeading = element.Class === 'Title' || element.Class === 'SectionHeader';

        if (isHeading) {
            current = {
                StartPage: element.PageNumber,
                Title: stripMarkdownHeadingPrefix(text) || undefined,
                Parts: text.length > 0 ? [text] : [],
                Regions: [],
            };
            sections.push(current);
        } else {
            if (!current) {
                current = {
                    StartPage: element.PageNumber,
                    Parts: [],
                    Regions: [],
                };
                sections.push(current);
            }
            if (text.length > 0) {
                current.Parts.push(text);
            }
        }

        if (element.BoundingBox) {
            current.Regions.push({
                PageNumber: element.PageNumber,
                Class: element.Class,
                BoundingBox: element.BoundingBox,
            });
        }
    }

    const sectionCountByPage = new Map<number, number>();
    const blocks: ContentBlock[] = [];

    for (const section of sections) {
        const joined = section.Parts.join('\n\n').trim();
        if (joined.length === 0) {
            continue;
        }
        const indexOnPage = (sectionCountByPage.get(section.StartPage) ?? 0) + 1;
        sectionCountByPage.set(section.StartPage, indexOnPage);

        const block: ContentBlock = {
            Key: `p${section.StartPage}-s${indexOnPage}`,
            Text: joined,
            ...(section.Title ? { Title: section.Title } : {}),
            ...(section.Regions.length > 0
                ? { Extensions: { [DOCUMENT_LAYOUT_EXTRACTOR]: { regions: section.Regions } } }
                : {}),
        };
        blocks.push(block);
    }

    return blocks;
}

function stripMarkdownHeadingPrefix(text: string): string {
    let i = 0;
    while (i < text.length && text[i] === '#') {
        i++;
    }
    return text.slice(i).trim();
}

/** Minimum accepted DPI matching `@memberjunction/document-parsing` `RenderPdfPages`. */
const MIN_LAYOUT_DPI = 36;

/** Maximum accepted DPI matching `@memberjunction/document-parsing` `RenderPdfPages`. */
const MAX_LAYOUT_DPI = 600;

function resolveModeStrict(raw: unknown): DocumentLayoutMode {
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
        return 'Fallback';
    }
    if (typeof raw === 'string') {
        const normalized = raw.trim().toLowerCase();
        if (normalized === 'always') {
            return 'Always';
        }
        if (normalized === 'fallback') {
            return 'Fallback';
        }
    }
    throw new FatalStageError(`Invalid DocumentLayout Mode '${String(raw)}'; expected 'Fallback' or 'Always'.`);
}

function parseValidatedDpi(raw: unknown): number | undefined {
    if (raw === undefined || raw === null) {
        return undefined;
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < MIN_LAYOUT_DPI || raw > MAX_LAYOUT_DPI) {
        throw new FatalStageError(
            `Invalid DocumentLayout Dpi '${String(raw)}'; expected a number between ${MIN_LAYOUT_DPI} and ${MAX_LAYOUT_DPI}.`,
        );
    }
    return Math.floor(raw);
}

function positiveInt(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

function nonEmptyString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}
