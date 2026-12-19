/**
 * @fileoverview Types and pure normalization helpers for document layout parsing (`BaseDocumentParser`).
 *
 * Keeps all vendor-specific wire formats and class vocabularies at the driver boundary so downstream
 * consumers (the content pipeline, core actions, agents) work exclusively with normalized layout
 * elements, reading-order Markdown, and 0..1 page-relative bounding boxes.
 *
 * @module @memberjunction/ai
 */

/**
 * Normalized semantic layout classes shared across all document parser drivers.
 * Drivers map their vendor-specific labels onto this vocabulary and preserve the raw label in
 * {@link ParsedLayoutElement.VendorClass}.
 */
export const DOCUMENT_ELEMENT_CLASSES = [
    'Title',
    'SectionHeader',
    'Text',
    'ListItem',
    'Table',
    'Picture',
    'Chart',
    'Caption',
    'Formula',
    'Footnote',
    'PageHeader',
    'PageFooter',
    'Other',
] as const;

/** Normalized semantic class of a parsed document element. */
export type DocumentElementClass = (typeof DOCUMENT_ELEMENT_CLASSES)[number];

/** Image MIME types accepted by {@link BaseDocumentParser.ParsePage}. */
export type ParsePageMimeType = 'image/png' | 'image/jpeg';

/**
 * Page-relative bounding box in normalized `[0, 1]` coordinates with origin `(0, 0)` at top-left.
 */
export interface DocumentBoundingBox {
    /** Horizontal coordinate of the top-left corner, in `[0, 1]`. */
    X: number;
    /** Vertical coordinate of the top-left corner, in `[0, 1]`. */
    Y: number;
    /** Normalized width of the box, in `[0, 1]`. */
    Width: number;
    /** Normalized height of the box, in `[0, 1]`. */
    Height: number;
}

/** Optional switches controlling how a driver parses a page. */
export interface ParsePageOptions {
    /** Whether to emit normalized bounding boxes when the driver supports them. Default `true`. */
    IncludeBoundingBoxes?: boolean;
    /** Whether to request semantic layout classes when the driver supports them. Default `true`. */
    IncludeClasses?: boolean;
    /** Whether to extract text inside pictures/figures when supported by the model. Default `false`. */
    IncludeTextInPictures?: boolean;
}

/** Input parameters for parsing a single document page image. */
export interface ParsePageParams {
    /** One rendered page image (PNG or JPEG bytes). */
    Image: Uint8Array;
    /** MIME type of {@link Image}. */
    MimeType: ParsePageMimeType;
    /** 1-based page number, preserved in {@link ParsePageResult.PageNumber}. */
    PageNumber: number;
    /** Vendor-specific API model identifier when overriding the driver's configured model. */
    Model?: string;
    /** Optional abort signal cancelling the in-flight provider request. */
    Signal?: AbortSignal;
    /** Optional parsing switches. */
    Options?: ParsePageOptions;
}

/** One semantic layout element extracted from a single page. */
export interface ParsedLayoutElement {
    /** Normalized semantic class. */
    Class: DocumentElementClass;
    /** The model's raw class label before normalization, retained for debugging. */
    VendorClass: string;
    /** Element content as Markdown (tables formatted as Markdown tables where supported). */
    Text: string;
    /** Page-relative normalized bounding box (`0..1`), absent when unsupported or disabled. */
    BoundingBox?: DocumentBoundingBox;
}

/** Token and latency usage for parsing one page. */
export interface ParsePageUsage {
    /** Input tokens reported by the provider, if available. */
    InputTokens?: number;
    /** Output tokens reported by the provider, if available. */
    OutputTokens?: number;
    /** Wall-clock duration in milliseconds for parsing the page. */
    Milliseconds: number;
}

/** Standardized result returned by {@link BaseDocumentParser.ParsePage}. */
export interface ParsePageResult {
    /** 1-based page number matching the request. */
    PageNumber: number;
    /** Parsed elements in reading order. */
    Elements: ParsedLayoutElement[];
    /** Elements joined as reading-order Markdown. */
    Markdown: string;
    /** Token counts and wall-clock milliseconds for this page. */
    Usage?: ParsePageUsage;
}

/**
 * Credential parsed from the `apiKey` constructor argument passed to a {@link BaseDocumentParser}.
 * Bound AI Credentials arrive serialized as JSON (`{"apiKey":"…","endpoint":"…"}`), while legacy
 * environment keys arrive as a raw token string.
 */
export interface DocumentParserCredential {
    /** The API key or bearer token, or empty string when omitted (e.g. local endpoints). */
    APIKey: string;
    /** Optional endpoint or base URL supplied by an `API Key with Endpoint` credential. */
    Endpoint?: string;
    /** Optional model identifier carried in the credential payload. */
    Model?: string;
    /** Set when the input begins with `{` but is not valid JSON so the raw text is never sent as a bearer token. */
    ParseError?: string;
}

/**
 * Parses a driver's constructor `apiKey` argument. Handles both JSON-serialized credential objects
 * (from `BaseModelRunner` / `CredentialEngine`) and raw string keys. Never quotes secret text in
 * {@link DocumentParserCredential.ParseError}.
 */
export function ParseDocumentParserCredential(apiKey: string): DocumentParserCredential {
    const raw = apiKey ?? '';
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) {
        return { APIKey: raw };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        return {
            APIKey: '',
            ParseError: 'The document parser credential starts with "{" but is not valid JSON; check the bound AI Credential or AI_VENDOR_API_KEY__* value.',
        };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { APIKey: raw };
    }
    const obj = parsed as Record<string, unknown>;
    return {
        APIKey: nonEmptyString(obj['apiKey']) ?? nonEmptyString(obj['APIKey']) ?? '',
        Endpoint: nonEmptyString(obj['endpoint']) ?? nonEmptyString(obj['baseUrl']) ?? nonEmptyString(obj['host']),
        Model: nonEmptyString(obj['model']),
    };
}

/**
 * Maps a vendor-specific layout class label (e.g. `Section-header`, `<class_Chart>`, `List-item`,
 * `Page-footer`, `Figure`) onto MJ's normalized {@link DocumentElementClass}.
 */
export function NormalizeDocumentElementClass(vendorClass: string | null | undefined): DocumentElementClass {
    if (!vendorClass || typeof vendorClass !== 'string') {
        return 'Other';
    }
    let cleaned = vendorClass.trim();
    // Strip Nemotron control-token wrapper `<class_...>` if present
    if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
        cleaned = cleaned.slice(1, -1);
    }
    if (cleaned.toLowerCase().startsWith('class_')) {
        cleaned = cleaned.slice('class_'.length);
    }
    const normalized = cleaned.toLowerCase().replace(/[^a-z0-9]+/g, '');
    switch (normalized) {
        case 'title':
        case 'doctitle':
        case 'documenttitle':
            return 'Title';
        case 'sectionheader':
        case 'header':
        case 'heading':
        case 'subheading':
        case 'subtitle':
            return 'SectionHeader';
        case 'text':
        case 'paragraph':
        case 'body':
        case 'toc':
        case 'tableofcontents':
        case 'bibliography':
        case 'reference':
        case 'references':
            return 'Text';
        case 'listitem':
        case 'list':
        case 'bullet':
            return 'ListItem';
        case 'table':
            return 'Table';
        case 'picture':
        case 'figure':
        case 'image':
        case 'graphic':
            return 'Picture';
        case 'chart':
        case 'graph':
        case 'plot':
            return 'Chart';
        case 'caption':
        case 'tablecaption':
        case 'figurecaption':
            return 'Caption';
        case 'formula':
        case 'equation':
        case 'math':
            return 'Formula';
        case 'footnote':
        case 'endnote':
            return 'Footnote';
        case 'pageheader':
        case 'runningheader':
            return 'PageHeader';
        case 'pagefooter':
        case 'runningfooter':
        case 'pagenumber':
            return 'PageFooter';
        default:
            return 'Other';
    }
}

/**
 * Clamps a {@link DocumentBoundingBox} into `[0, 1]` and returns `undefined` when any coordinate is
 * non-finite or the resulting box has zero/negative area.
 */
export function ClampBoundingBox(box: DocumentBoundingBox | undefined): DocumentBoundingBox | undefined {
    if (!box) {
        return undefined;
    }
    const { X, Y, Width, Height } = box;
    if (!Number.isFinite(X) || !Number.isFinite(Y) || !Number.isFinite(Width) || !Number.isFinite(Height)) {
        return undefined;
    }
    const x1 = clampUnit(X);
    const y1 = clampUnit(Y);
    const x2 = clampUnit(X + Width);
    const y2 = clampUnit(Y + Height);
    const width = x2 - x1;
    const height = y2 - y1;
    if (width <= 0 || height <= 0) {
        return undefined;
    }
    return {
        X: roundCoord(x1),
        Y: roundCoord(y1),
        Width: roundCoord(width),
        Height: roundCoord(height),
    };
}

/**
 * Converts corner coordinates `(xmin, ymin, xmax, ymax)` into a clamped {@link DocumentBoundingBox}.
 */
export function BoundingBoxFromCorners(
    xmin: number,
    ymin: number,
    xmax: number,
    ymax: number,
): DocumentBoundingBox | undefined {
    if (!Number.isFinite(xmin) || !Number.isFinite(ymin) || !Number.isFinite(xmax) || !Number.isFinite(ymax)) {
        return undefined;
    }
    const left = Math.min(xmin, xmax);
    const right = Math.max(xmin, xmax);
    const top = Math.min(ymin, ymax);
    const bottom = Math.max(ymin, ymax);
    return ClampBoundingBox({
        X: left,
        Y: top,
        Width: right - left,
        Height: bottom - top,
    });
}

/**
 * Joins parsed elements in reading order into a single Markdown string, skipping empty elements.
 */
export function JoinParsedElementsMarkdown(elements: readonly ParsedLayoutElement[]): string {
    return elements
        .map((element) => element.Text.trim())
        .filter((text) => text.length > 0)
        .join('\n\n');
}

function clampUnit(value: number): number {
    if (value < 0) {
        return 0;
    }
    if (value > 1) {
        return 1;
    }
    return value;
}

/** Four decimal places preserves sub-pixel precision on 300 DPI pages without noisy float tails. */
const COORD_PRECISION_SCALE = 10_000;

function roundCoord(value: number): number {
    return Math.round(value * COORD_PRECISION_SCALE) / COORD_PRECISION_SCALE;
}

function nonEmptyString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}
