/**
 * @fileoverview {@link XmlExtractor} — extracts structured text and bibliographic metadata from XML
 * documents, with dedicated DOM-order handling for JATS (`<article>`) and NISO BITS
 * (`<book-part-wrapper>`, `<book-part>`) publishing formats and a clean generic XML fallback.
 *
 * Subclass and override {@link XmlExtractor.ExtractDocument}, {@link XmlExtractor.RenderStructuredElement},
 * {@link XmlExtractor.ResolveDisplayLink}, or {@link XmlExtractor.FormatDecorator} to support additional
 * XML dialects or custom citation formatting without reimplementing {@link XmlExtractor.Extract}.
 *
 * @module @memberjunction/content-pipeline
 */

import * as cheerio from 'cheerio';
import { RegisterClass } from '@memberjunction/global';
import { CharsetOfContentType, KnownCharset } from '@memberjunction/network-utils';
import {
    BaseContentExtractor,
    ConfidenceScale,
    ContentBlock,
    DiscoveredField,
    ExtractRequest,
    ExtractResult,
    FatalStageError,
} from '@memberjunction/content-pipeline-base';

/** The registered key. */
export const XML_EXTRACTOR = 'Xml';

/** Longest title kept, matching `MJ: Content Items.Name` (`nvarchar(250)`). */
const MAX_XML_TITLE_CHARS = 250; // Matches nvarchar(250) column limit on MJ: Content Items.Name
/** How far into an XML buffer to prescan for the `<?xml encoding="..."?>` prolog. */
const XML_PROLOG_PRESCAN_BYTES = 512; // XML declaration appears at byte 0; 512 bytes covers BOM + attributes
/** Maximum author names rendered inline in the bibliographic decorator before truncating with `et al.`. */
const MAX_DECORATOR_AUTHORS = 4; // Keeps citation decorators concise in chunk prefixes

/** DOM node type returned by Cheerio's XML parser (derived from `cheerio` without a direct `domhandler` import). */
export type XmlNode = ReturnType<cheerio.CheerioAPI>[number];

/** Parsed bibliographic metadata shared by JATS, BITS, and custom XML dialects. */
export interface XmlDocumentMetadata {
    Title?: string;
    Date?: Date;
    JournalOrBook?: string;
    Authors: string[];
    Volume?: string;
    Issue?: string;
    Pages?: string;
    Doi?: string;
    Pmid?: string;
    Id?: string;
}

/** Output of {@link XmlExtractor.ExtractDocument}. */
export interface ExtractedXmlDocument {
    Text: string;
    Meta: XmlDocumentMetadata;
}

/**
 * Extracts text and bibliographic fields from XML documents (JATS, NISO BITS, and generic XML).
 */
@RegisterClass(BaseContentExtractor, XML_EXTRACTOR)
export class XmlExtractor extends BaseContentExtractor {
    public readonly Key = XML_EXTRACTOR;
    public readonly SupportedFileTypes = ['xml'];

    public async Extract(request: ExtractRequest): Promise<ExtractResult> {
        if (request.Content.byteLength === 0) {
            return { Blocks: [] };
        }
        const raw = decodeXmlBytes(request.Content, request.ContentType).trim();
        if (raw.length === 0) {
            return { Blocks: [] };
        }
        const sanitized = sanitizeBareAmpersands(raw);
        assertCompleteRootTag(sanitized, request.URL);

        const $ = cheerio.load(sanitized, { xml: true });
        const root = $.root().children().filter((_, el) => el.type === 'tag').first();
        if (root.length === 0) {
            return { Blocks: [] };
        }

        const rootName = localTagName(root[0]);
        const extracted = this.ExtractDocument($, root, rootName, request);
        return this.BuildExtractResult(extracted, request);
    }

    /**
     * Dispatches extraction by XML root element local name. Protected so subclasses can add new
     * XML dialects (e.g., DocBook, DITA, TEI) while reusing encoding, CDATA-safe sanitization,
     * truncation checks, and block construction.
     */
    protected ExtractDocument(
        $: cheerio.CheerioAPI,
        root: cheerio.Cheerio<XmlNode>,
        rootName: string,
        _request: ExtractRequest,
    ): ExtractedXmlDocument {
        if (rootName === 'article') {
            return this.extractJats($, root);
        }
        if (rootName === 'book-part-wrapper' || rootName === 'book-part') {
            return this.extractBits($, root);
        }
        return extractGenericXml($, root);
    }

    /** Renders a single element inside a JATS/BITS structured container. Protected for subclass overrides. */
    protected RenderStructuredElement(
        $: cheerio.CheerioAPI,
        node: XmlNode,
        tag: string,
        headingLevel: number,
    ): string {
        if (tag === 'title') {
            const heading = cleanInlineText($(node).text());
            return heading ? `${'#'.repeat(Math.min(headingLevel, 6))} ${heading}` : '';
        }
        if (tag === 'sec' || tag === 'boxed-text' || tag === 'app') {
            return this.RenderStructuredContainer($, node, headingLevel + 1);
        }
        if (tag === 'p' || tag === 'disp-quote') {
            return cleanInlineText($(node).text());
        }
        if (tag === 'list') {
            return renderList($, node);
        }
        if (tag === 'table-wrap') {
            return renderTableWrap($, node);
        }
        if (tag === 'fig') {
            return renderFigure($, node);
        }
        return cleanInlineText($(node).text());
    }

    /** Resolves a canonical citation/display URL from parsed metadata and extractor options. Protected for overrides. */
    protected ResolveDisplayLink(meta: XmlDocumentMetadata, request: ExtractRequest): string | undefined {
        const template = nonEmptyOption(request.Options, 'LinkTemplate') ?? nonEmptyOption(request.Options, 'link-template');
        if (template) {
            const replaced = template
                .replace(/\{doi\}/gi, (match) => meta.Doi ?? match)
                .replace(/\{pmid\}/gi, (match) => meta.Pmid ?? match)
                .replace(/\{id\}/gi, (match) => meta.Id ?? meta.Doi ?? match);
            if (!/\{(?:doi|pmid|id)\}/i.test(replaced)) {
                return replaced;
            }
        }
        return meta.Doi ? `https://doi.org/${meta.Doi}` : undefined;
    }

    /** Formats the citation `Decorator` string from extracted metadata. Protected for deployment-specific styles. */
    protected FormatDecorator(
        meta: XmlDocumentMetadata,
        displayLink: string | undefined,
        _request: ExtractRequest,
    ): string | undefined {
        const parts: string[] = [];
        if (meta.JournalOrBook) {
            parts.push(meta.JournalOrBook);
        }
        const year = meta.Date ? String(meta.Date.getUTCFullYear()) : undefined;
        const citationRef = [
            year,
            meta.Volume ? (meta.Issue ? `${meta.Volume}(${meta.Issue})` : meta.Volume) : undefined,
            meta.Pages,
        ]
            .filter(Boolean)
            .join('; ');
        if (citationRef) {
            parts.push(citationRef);
        }
        if (meta.Authors.length > 0) {
            const listed = meta.Authors.slice(0, MAX_DECORATOR_AUTHORS).join(', ');
            parts.push(meta.Authors.length > MAX_DECORATOR_AUTHORS ? `${listed}, et al.` : listed);
        }
        if (meta.Doi) {
            parts.push(`DOI: ${meta.Doi}`);
        } else if (displayLink) {
            parts.push(displayLink);
        }
        return parts.length > 0 ? parts.join(' | ') : undefined;
    }

    /** Builds the final {@link ExtractResult} from extracted text and metadata. Protected for subclass customization. */
    protected BuildExtractResult(extracted: ExtractedXmlDocument, request: ExtractRequest): ExtractResult {
        const text = extracted.Text.trim();
        if (text.length === 0) {
            return { Blocks: [] };
        }
        const confidence = request.Confidence?.ExtractorTitle ?? ConfidenceScale.ExtractorTitle;
        const fields: DiscoveredField[] = [];
        if (extracted.Meta.Date) {
            fields.push({ Field: 'Date', Value: extracted.Meta.Date, Confidence: confidence });
        }
        const displayLink = this.ResolveDisplayLink(extracted.Meta, request);
        const decorator = this.FormatDecorator(extracted.Meta, displayLink, request);
        if (decorator) {
            fields.push({ Field: 'Decorator', Value: decorator, Confidence: confidence });
        }

        const linkColumn = nonEmptyOption(request.Options, 'LinkColumn');
        const columns = displayLink && linkColumn ? { [linkColumn]: displayLink } : undefined;
        const block: ContentBlock = {
            Text: text,
            ...(extracted.Meta.Title ? { Title: truncateTitle(extracted.Meta.Title), TitleConfidence: confidence } : {}),
            ...(fields.length > 0 ? { Fields: fields } : {}),
            ...(columns ? { Columns: columns } : {}),
        };
        return { Blocks: [block] };
    }

    /** Renders a JATS/BITS container (`abstract`, `body`, `sec`, `boxed-text`, `app-group`, `app`) in strict DOM child order. */
    protected RenderStructuredContainer($: cheerio.CheerioAPI, node: XmlNode, headingLevel: number): string {
        const blocks: string[] = [];
        $(node).contents().each((_, child) => {
            if (child.type !== 'tag') {
                return;
            }
            const tag = localTagName(child);
            const rendered = this.RenderStructuredElement($, child, tag, headingLevel);
            if (rendered) {
                blocks.push(rendered);
            }
        });
        return blocks.join('\n\n');
    }

    private extractJats($: cheerio.CheerioAPI, root: cheerio.Cheerio<XmlNode>): ExtractedXmlDocument {
        const front = childrenByLocalName($, root, 'front').first();
        const articleMeta = findByLocalName($, front, 'article-meta').first();
        const journalMeta = findByLocalName($, front, 'journal-meta').first();
        const titleGroup = findByLocalName($, articleMeta, 'title-group').first();

        const mainTitle = cleanInlineText(childrenByLocalName($, titleGroup, 'article-title').first().text());
        const subtitle = cleanInlineText(childrenByLocalName($, titleGroup, 'subtitle').first().text());
        const title = mainTitle && subtitle ? `${mainTitle}: ${subtitle}` : (mainTitle || subtitle || undefined);
        const articleIds = findByLocalName($, articleMeta, 'article-id');
        const meta: XmlDocumentMetadata = {
            Title: title,
            Date: extractJatsDate($, articleMeta),
            JournalOrBook: cleanInlineText(findByLocalName($, journalMeta, 'journal-title').first().text()) || undefined,
            Authors: extractAuthors($, articleMeta),
            Volume: cleanInlineText(childrenByLocalName($, articleMeta, 'volume').first().text()) || undefined,
            Issue: cleanInlineText(childrenByLocalName($, articleMeta, 'issue').first().text()) || undefined,
            Pages: formatPageRange(
                cleanInlineText(childrenByLocalName($, articleMeta, 'fpage').first().text()),
                cleanInlineText(childrenByLocalName($, articleMeta, 'lpage').first().text()),
                cleanInlineText(childrenByLocalName($, articleMeta, 'elocation-id').first().text()),
            ),
            Doi: firstWithAttr($, articleIds, 'pub-id-type', 'doi'),
            Pmid: firstWithAttr($, articleIds, 'pub-id-type', 'pmid'),
            Id: cleanInlineText(articleIds.first().text()) || undefined,
        };

        const sections: string[] = [];
        if (title) {
            sections.push(title);
        }
        const keywords = findByLocalName($, findByLocalName($, articleMeta, 'kwd-group'), 'kwd')
            .map((_, el) => cleanInlineText($(el).text()))
            .get()
            .filter((k) => k.length > 0);
        if (keywords.length > 0) {
            sections.push(`Keywords: ${keywords.join(', ')}`);
        }
        childrenByLocalName($, articleMeta, 'abstract').each((_, el) => {
            const rendered = this.RenderStructuredContainer($, el, 2);
            if (rendered) {
                sections.push(rendered.startsWith('#') ? rendered : `## Abstract\n\n${rendered}`);
            }
        });
        const body = childrenByLocalName($, root, 'body').first();
        if (body.length > 0) {
            const renderedBody = this.RenderStructuredContainer($, body[0], 2);
            if (renderedBody) {
                sections.push(renderedBody);
            }
        }
        const back = childrenByLocalName($, root, 'back');
        childrenByLocalName($, back, 'app-group').each((_, appGroup) => {
            const renderedApps = this.RenderStructuredContainer($, appGroup, 2);
            if (renderedApps) {
                sections.push(renderedApps);
            }
        });
        const notes = findByLocalName($, childrenByLocalName($, back, 'fn-group'), 'fn');
        const noteLines = notes
            .map((_, el) => cleanInlineText($(el).text()))
            .get()
            .filter((line) => line.length > 0);
        if (noteLines.length > 0) {
            sections.push(`## Notes\n\n${noteLines.join('\n\n')}`);
        }
        return { Text: sections.join('\n\n'), Meta: meta };
    }

    private extractBits($: cheerio.CheerioAPI, root: cheerio.Cheerio<XmlNode>): ExtractedXmlDocument {
        const bookMeta = findByLocalName($, root, 'book-meta').first();
        const part = localTagName(root[0]) === 'book-part' ? root : findByLocalName($, root, 'book-part').first();
        const partMeta = childrenByLocalName($, part, 'book-part-meta').first();
        const partTitleGroup = findByLocalName($, partMeta, 'title-group').first();
        const bookTitleGroup = findByLocalName($, bookMeta, 'book-title-group').first();

        const mainTitle = cleanInlineText(childrenByLocalName($, partTitleGroup, 'title').first().text());
        const subtitle = cleanInlineText(childrenByLocalName($, partTitleGroup, 'subtitle').first().text());
        const title = mainTitle && subtitle ? `${mainTitle}: ${subtitle}` : (mainTitle || subtitle || undefined);
        const partIds = findByLocalName($, partMeta, 'book-part-id');
        const bookIds = findByLocalName($, bookMeta, 'book-id');
        const meta: XmlDocumentMetadata = {
            Title: title,
            Date: extractJatsDate($, partMeta) ?? extractJatsDate($, bookMeta),
            JournalOrBook: cleanInlineText(childrenByLocalName($, bookTitleGroup, 'book-title').first().text()) || undefined,
            Authors: extractAuthors($, partMeta.length > 0 ? partMeta : bookMeta),
            Doi:
                firstWithAttr($, partIds, 'pub-id-type', 'doi') ??
                firstWithAttr($, bookIds, 'pub-id-type', 'doi'),
            Id: cleanInlineText(partIds.first().text()) || undefined,
        };

        const sections: string[] = [];
        if (title) {
            sections.push(title);
        }
        childrenByLocalName($, partMeta, 'abstract').each((_, el) => {
            const rendered = this.RenderStructuredContainer($, el, 2);
            if (rendered) {
                sections.push(rendered.startsWith('#') ? rendered : `## Abstract\n\n${rendered}`);
            }
        });
        const body = childrenByLocalName($, part, 'body').first();
        if (body.length > 0) {
            const renderedBody = this.RenderStructuredContainer($, body[0], 2);
            if (renderedBody) {
                sections.push(renderedBody);
            }
        }
        return { Text: sections.join('\n\n'), Meta: meta };
    }
}

/** Decodes XML bytes honoring HTTP Content-Type charset, XML prolog encoding, or UTF-8. */
export function DecodeXmlCharset(content: Uint8Array, contentType?: string): string {
    const fromHeader = CharsetOfContentType(contentType);
    if (fromHeader) {
        return fromHeader;
    }
    const head = new TextDecoder('latin1').decode(content.subarray(0, XML_PROLOG_PRESCAN_BYTES));
    const prologStart = head.indexOf('<?xml');
    const prologEnd = prologStart >= 0 ? head.indexOf('?>', prologStart + 5) : -1;
    const prolog = prologStart >= 0 && prologEnd > prologStart ? head.slice(prologStart + 5, prologEnd) : '';
    const match = /\bencoding\s*=\s*(?:"([^"]{1,64})"|'([^']{1,64})')/i.exec(prolog);
    const fromProlog = match ? KnownCharset(match[1] ?? match[2]) : null;
    return fromProlog ?? 'utf-8';
}

function decodeXmlBytes(content: Uint8Array, contentType?: string): string {
    return new TextDecoder(DecodeXmlCharset(content, contentType), { fatal: false }).decode(content);
}

/** Escapes bare `&` outside CDATA blocks and valid XML entity references in linear time. */
function sanitizeBareAmpersands(xml: string): string {
    const out: string[] = [];
    let cursor = 0;
    while (cursor < xml.length) {
        const start = xml.indexOf('<![CDATA[', cursor);
        if (start < 0) {
            out.push(escapeBareAmpersandsInSegment(xml.slice(cursor)));
            break;
        }
        if (start > cursor) {
            out.push(escapeBareAmpersandsInSegment(xml.slice(cursor, start)));
        }
        const end = xml.indexOf(']]>', start + 9);
        if (end < 0) {
            out.push(xml.slice(start));
            break;
        }
        out.push(xml.slice(start, end + 3));
        cursor = end + 3;
    }
    return out.join('');
}

function escapeBareAmpersandsInSegment(segment: string): string {
    return segment.replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9._-]*|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');
}

/** Rejects truncated XML documents whose prolog/DOCTYPE or root element is not closed. */
function assertCompleteRootTag(xml: string, url: string): void {
    const start = skipLeadingXmlProlog(xml, url);
    if (start >= xml.length || xml[start] !== '<') {
        return;
    }
    const nameEnd = scanXmlTagNameEnd(xml, start + 1);
    if (nameEnd <= start + 1) {
        return;
    }
    const rootTag = xml.slice(start + 1, nameEnd);
    const afterName = xml[nameEnd];
    if (afterName !== '>' && afterName !== '/' && !isXmlWhitespace(afterName)) {
        return;
    }
    const openTagClose = findOpenTagClose(xml, nameEnd);
    if (openTagClose < 0) {
        throw new FatalStageError(`XML document '${url}' appears truncated: unclosed opening tag '<${rootTag}>'`);
    }
    const end = skipTrailingXmlMisc(xml);
    // Self-closing root element (e.g. `<root .../>`) with only trailing whitespace/comments/PIs.
    if (xml[openTagClose - 1] === '/' && openTagClose + 1 === end) {
        return;
    }
    if (!endsWithClosingTag(xml, end, rootTag)) {
        throw new FatalStageError(`XML document '${url}' appears truncated: missing closing tag '</${rootTag}>'`);
    }
}

function skipLeadingXmlProlog(xml: string, url: string): number {
    let i = xml.startsWith('\uFEFF') ? 1 : 0;
    while (i < xml.length) {
        while (i < xml.length && isXmlWhitespace(xml[i])) {
            i++;
        }
        if (xml.startsWith('<?', i)) {
            const close = xml.indexOf('?>', i + 2);
            if (close < 0) {
                throw new FatalStageError(`XML document '${url}' appears truncated: unclosed processing instruction '<?'`);
            }
            i = close + 2;
        } else if (xml.startsWith('<!--', i)) {
            const close = xml.indexOf('-->', i + 4);
            if (close < 0) {
                throw new FatalStageError(`XML document '${url}' appears truncated: unclosed XML comment '<!--'`);
            }
            i = close + 3;
        } else if (xml.slice(i, i + 9).toUpperCase() === '<!DOCTYPE') {
            const next = skipDoctypeDeclaration(xml, i + 9);
            if (next < 0) {
                throw new FatalStageError(`XML document '${url}' appears truncated: unclosed '<!DOCTYPE' declaration`);
            }
            i = next;
        } else {
            break;
        }
    }
    return i;
}

function skipDoctypeDeclaration(xml: string, start: number): number {
    let i = start;
    let inSubset = false;
    let quote = '';
    while (i < xml.length) {
        const ch = xml[i];
        if (quote) {
            if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '[') {
            inSubset = true;
        } else if (ch === ']') {
            inSubset = false;
        } else if (ch === '>' && !inSubset) {
            return i + 1;
        }
        i++;
    }
    return -1;
}

function skipTrailingXmlMisc(xml: string): number {
    let end = xml.length;
    while (end > 0) {
        while (end > 0 && isXmlWhitespace(xml[end - 1])) {
            end--;
        }
        if (end >= 3 && xml.slice(end - 3, end) === '-->') {
            const open = xml.lastIndexOf('<!--', end - 4);
            if (open < 0) break;
            end = open;
        } else if (end >= 2 && xml.slice(end - 2, end) === '?>') {
            const open = xml.lastIndexOf('<?', end - 3);
            if (open < 0) break;
            end = open;
        } else {
            break;
        }
    }
    return end;
}

function findOpenTagClose(xml: string, start: number): number {
    let quote = '';
    for (let i = start; i < xml.length; i++) {
        const ch = xml[i];
        if (quote) {
            if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '>') {
            return i;
        }
    }
    return -1;
}

function scanXmlTagNameEnd(xml: string, start: number): number {
    if (start >= xml.length || !/[A-Za-z_]/.test(xml[start])) {
        return start;
    }
    let i = start + 1;
    while (i < xml.length && /[\w.:-]/.test(xml[i])) {
        i++;
    }
    return i;
}

function endsWithClosingTag(xml: string, end: number, rootTag: string): boolean {
    if (end < rootTag.length + 3 || xml[end - 1] !== '>') {
        return false;
    }
    let cursor = end - 1;
    while (cursor > 0 && isXmlWhitespace(xml[cursor - 1])) {
        cursor--;
    }
    const prefix = `</${rootTag}`;
    return cursor >= prefix.length && xml.slice(cursor - prefix.length, cursor) === prefix;
}

function isXmlWhitespace(ch: string | undefined): boolean {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/** Generic fallback for non-JATS/BITS XML: preserves reading order (including mixed content) and `<title>`. */
function extractGenericXml($: cheerio.CheerioAPI, root: cheerio.Cheerio<XmlNode>): ExtractedXmlDocument {
    const title = cleanInlineText(root.find('title').first().text()) || undefined;
    const paragraphs: string[] = [];
    collectGenericBlocks($, root[0], paragraphs);
    const text = paragraphs.length > 0 ? paragraphs.join('\n\n') : cleanInlineText(root.text());
    return { Text: text, Meta: { Title: title, Authors: [] } };
}

function collectGenericBlocks($: cheerio.CheerioAPI, node: XmlNode, out: string[]): void {
    const contents = $(node).contents();
    const hasChildTags = contents.toArray().some((c) => c.type === 'tag');
    if (!hasChildTags) {
        const text = cleanInlineText($(node).text());
        if (text) {
            out.push(text);
        }
        return;
    }
    contents.each((_, child) => {
        if (child.type === 'text') {
            const text = cleanInlineText((child as { data?: string }).data ?? '');
            if (text) {
                out.push(text);
            }
            return;
        }
        if (child.type === 'cdata') {
            const cdataChildren = (child as { children?: Array<{ data?: string }> }).children ?? [];
            const text = cleanInlineText(cdataChildren.map((c) => c.data ?? '').join(''));
            if (text) {
                out.push(text);
            }
            return;
        }
        if (child.type !== 'tag') {
            return;
        }
        const tag = localTagName(child);
        if (tag === 'p' || tag === 'title' || tag === 'heading' || tag === 'item') {
            const text = cleanInlineText($(child).text());
            if (text) {
                out.push(text);
            }
            return;
        }
        collectGenericBlocks($, child, out);
    });
}

function renderList($: cheerio.CheerioAPI, node: XmlNode): string {
    const items = childrenByLocalName($, $(node), 'list-item')
        .map((_, item) => {
            const text = cleanInlineText($(item).text());
            return text ? `- ${text}` : '';
        })
        .get()
        .filter((line) => line.length > 0);
    return items.join('\n');
}

function renderTableWrap($: cheerio.CheerioAPI, node: XmlNode): string {
    const parts: string[] = [];
    const scope = $(node);
    const label = cleanInlineText(childrenByLocalName($, scope, 'label').first().text());
    const caption = cleanInlineText(childrenByLocalName($, scope, 'caption').first().text());
    const header = [label, caption].filter(Boolean).join(': ');
    if (header) {
        parts.push(header);
    }
    const rows = findByLocalName($, scope, 'tr')
        .map((_, tr) =>
            childrenByLocalName($, $(tr), 'th', 'td')
                .map((__, cell) => cleanInlineText($(cell).text()))
                .get()
                .join(' | '),
        )
        .get()
        .filter((row) => row.trim().length > 0);
    if (rows.length > 0) {
        parts.push(rows.join('\n'));
    }
    return parts.join('\n');
}

function renderFigure($: cheerio.CheerioAPI, node: XmlNode): string {
    const scope = $(node);
    const label = cleanInlineText(childrenByLocalName($, scope, 'label').first().text());
    const caption = cleanInlineText(childrenByLocalName($, scope, 'caption').first().text());
    return [label, caption].filter(Boolean).join(': ');
}

function extractJatsDate($: cheerio.CheerioAPI, scope: cheerio.Cheerio<XmlNode>): Date | undefined {
    const pubDates = childrenByLocalName($, scope, 'pub-date');
    const candidates = [
        pubDates.filter((_, el) => $(el).attr('pub-type') === 'epub').first(),
        pubDates.filter((_, el) => $(el).attr('date-type') === 'pub').first(),
        pubDates.filter((_, el) => $(el).attr('pub-type') === 'ppub').first(),
        pubDates.filter((_, el) => $(el).attr('pub-type') === 'collection').first(),
        pubDates.first(),
    ];
    for (const candidate of candidates) {
        if (candidate.length === 0) {
            continue;
        }
        const year = Number.parseInt(cleanInlineText(childrenByLocalName($, candidate, 'year').first().text()), 10);
        if (!Number.isFinite(year) || year < 1000 || year > 9999) {
            continue;
        }
        const month = Number.parseInt(cleanInlineText(childrenByLocalName($, candidate, 'month').first().text()), 10);
        const day = Number.parseInt(cleanInlineText(childrenByLocalName($, candidate, 'day').first().text()), 10);
        const safeMonth = Number.isFinite(month) && month >= 1 && month <= 12 ? month - 1 : 0;
        const safeDay = Number.isFinite(day) && day >= 1 && day <= 31 ? day : 1;
        return new Date(Date.UTC(year, safeMonth, safeDay));
    }
    return undefined;
}

function extractAuthors($: cheerio.CheerioAPI, scope: cheerio.Cheerio<XmlNode>): string[] {
    const authors: string[] = [];
    findByLocalName($, scope, 'contrib')
        .filter((_, el) => $(el).attr('contrib-type') === 'author')
        .each((_, el) => {
            const contrib = $(el);
            const nameEl = findByLocalName($, contrib, 'name', 'string-name').first();
            const surname = cleanInlineText(childrenByLocalName($, nameEl, 'surname').first().text());
            const given = cleanInlineText(childrenByLocalName($, nameEl, 'given-names').first().text());
            const stringName = nameEl.length > 0 && localTagName(nameEl[0]) === 'string-name' ? cleanInlineText(nameEl.text()) : '';
            const collab = cleanInlineText(findByLocalName($, contrib, 'collab').first().text());
            const full = surname && given ? `${given} ${surname}` : (surname || stringName || collab);
            if (full) {
                authors.push(full);
            }
        });
    return authors;
}

/** Selects direct child elements matching any of `localNames` regardless of XML namespace prefix. */
function childrenByLocalName(
    $: cheerio.CheerioAPI,
    scope: cheerio.Cheerio<XmlNode>,
    ...localNames: string[]
): cheerio.Cheerio<XmlNode> {
    const wanted = new Set(localNames.map((n) => n.toLowerCase()));
    return scope.children().filter((_, el) => el.type === 'tag' && wanted.has(localTagName(el)));
}

/** Selects descendant elements matching any of `localNames` regardless of XML namespace prefix. */
function findByLocalName(
    $: cheerio.CheerioAPI,
    scope: cheerio.Cheerio<XmlNode>,
    ...localNames: string[]
): cheerio.Cheerio<XmlNode> {
    const wanted = new Set(localNames.map((n) => n.toLowerCase()));
    return scope.find('*').filter((_, el) => el.type === 'tag' && wanted.has(localTagName(el)));
}

function firstWithAttr(
    $: cheerio.CheerioAPI,
    scope: cheerio.Cheerio<XmlNode>,
    attrName: string,
    attrValue: string,
): string | undefined {
    const matched = scope.filter((_, el) => $(el).attr(attrName) === attrValue).first();
    return cleanInlineText(matched.text()) || undefined;
}

function formatPageRange(fpage: string, lpage: string, elocation: string): string | undefined {
    if (fpage && lpage) {
        return `${fpage}-${lpage}`;
    }
    return fpage || elocation || undefined;
}

function nonEmptyOption(options: Readonly<Record<string, unknown>> | undefined, key: string): string | undefined {
    const value = options?.[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function localTagName(element: XmlNode | { name?: string } | undefined): string {
    const name = (element && 'name' in element && typeof element.name === 'string' ? element.name : '').toLowerCase();
    const colon = name.indexOf(':');
    return colon >= 0 ? name.slice(colon + 1) : name;
}

function cleanInlineText(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

function truncateTitle(title: string): string {
    return title.length <= MAX_XML_TITLE_CHARS ? title : title.slice(0, MAX_XML_TITLE_CHARS).trim();
}
