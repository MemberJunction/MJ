import { SaxesParser, type SaxesTagNS } from 'saxes';
import type { DocumentBlockSpec } from '../docs/document-blocks.js';
import type { DocumentDesignConfig } from '../docs/document-design-presets.js';
import type {
    DocxImportResult,
    DocxWriteOptions,
    OfficeAnchoredCommentItem,
    OfficeFidelityReport,
    OfficeFidelityWarning,
    OfficeParagraphNodeMapEntry,
    OfficeTrackedChangeItem,
} from './office-round-trip-types.js';
import { HasArchivedSnapshot, ProjectOfficeDocument } from './document-projection.js';
import {
    DecodeOfficeXml,
    DecodeUtf8,
    EncodeUtf8,
    EnsureContentTypeOverride,
    EnsureOfficeRelationship,
    EscapeMarkdownTableCell,
    EscapeOfficeXml,
    ExtractSafeZipArchive,
    BuildSafeZipArchive,
    ReadOfficeXmlAttr,
    type OfficeZipEntry,
} from './office-zip-util.js';

const REL_TYPE_COMMENTS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const REL_TYPE_CUSTOM_PROPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties';
const REL_TYPE_STYLES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const REL_TYPE_OFFICE_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const CT_COMMENTS = 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';
const CT_CUSTOM_PROPS = 'application/vnd.openxmlformats-officedocument.custom-properties+xml';
const CT_DOCUMENT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const CT_STYLES = 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml';

export const MJ_DOCX_CUSTOM_PROP_BLOCKS = 'MJBlocks';
export const MJ_DOCX_CUSTOM_PROP_DESIGN = 'MJDesignPreset';

const WORD_NAMESPACES = new Set([
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const REMOVED_REVIEW_ELEMENTS = new Set([
    'del', 'moveFrom', 'rPrChange', 'pPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'sectPrChange',
    'commentRangeStart', 'commentRangeEnd', 'commentReference', 'moveFromRangeStart', 'moveFromRangeEnd',
    'moveToRangeStart', 'moveToRangeEnd', 'trackRevisions',
]);
const REVIEW_RELATIONSHIP_TYPES = new Set([
    REL_TYPE_COMMENTS,
    'http://purl.oclc.org/ooxml/officeDocument/relationships/comments',
    'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
    'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds',
    'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible',
    'http://schemas.microsoft.com/office/2011/relationships/people',
]);

function isReviewPartLink(tag: SaxesTagNS): boolean {
    if (tag.local === 'Override') {
        return /^\/word\/(?:comments[^/]*|people|persons)\.xml$/i.test(tag.attributes.PartName?.value ?? '');
    }
    return tag.local === 'Relationship' && tag.attributes.TargetMode?.value !== 'External' &&
        REVIEW_RELATIONSHIP_TYPES.has(tag.attributes.Type?.value ?? '');
}

/** Saxes emits a close event for empty elements too. Slice only at tag boundaries to preserve the original XML. */
function acceptArchivedRevisions(xml: string, path: string, scope: 'rows' | 'all' = 'all'): string {
    if (scope === 'rows' && (!/<(?:[\w.-]+:)?trPr\b/.test(xml) || !/<(?:[\w.-]+:)?del\b/.test(xml))) return xml;
    const parser = new SaxesParser({ xmlns: true, fileName: path });
    const parts: string[] = [];
    const ancestors: { wordName: string; start: number; cursor: number; partCount: number }[] = [];
    let cursor = 0;
    let removedDepth = 0;
    const unwrap = (tag: SaxesTagNS) => scope === 'all' && WORD_NAMESPACES.has(tag.uri) && (tag.local === 'ins' || tag.local === 'moveTo');
    const tagStart = () => xml.lastIndexOf('<', parser.position - 1);
    const retainBeforeTag = () => parts.push(xml.slice(cursor, tagStart()));
    parser.on('opentag', tag => {
        if (removedDepth) {
            removedDepth++;
            return;
        }
        const wordName = WORD_NAMESPACES.has(tag.uri) ? tag.local : '';
        const row = ancestors.at(-2);
        if (wordName === 'del' && ancestors.at(-1)?.wordName === 'trPr' && row?.wordName === 'tr') {
            // A row deletion applies retroactively, including earlier edits to its properties.
            parts.length = row.partCount;
            parts.push(xml.slice(row.cursor, row.start));
            ancestors.length -= 2;
            removedDepth = 3; // Skip through the closing del, trPr and tr tags.
        } else if (scope === 'all' && (REMOVED_REVIEW_ELEMENTS.has(wordName) || isReviewPartLink(tag))) {
            retainBeforeTag();
            removedDepth = 1;
        } else {
            ancestors.push({ wordName, start: wordName === 'tr' ? tagStart() : 0, cursor, partCount: parts.length });
            if (unwrap(tag)) {
                retainBeforeTag();
                cursor = parser.position;
            }
        }
    });
    parser.on('closetag', tag => {
        if (removedDepth) {
            if (--removedDepth === 0) cursor = parser.position;
            return;
        }
        ancestors.pop();
        if (!tag.isSelfClosing && unwrap(tag)) {
            retainBeforeTag();
            cursor = parser.position;
        }
    });
    parser.write(xml).close();
    return parts.length ? parts.join('') + xml.slice(cursor) : xml;
}

interface ParsedWordParagraph {
    StartOffset: number;
    EndOffset: number;
    RawXml: string;
    PPrXml: string;
    FirstRPrXml: string;
    NodeID?: string;
    Kind: 'p' | 'h';
    HeadingLevel?: number;
    IsListItem: boolean;
    CleanText: string;
    MarkdownText: string;
    TrackedChanges: OfficeTrackedChangeItem[];
}

interface MarkdownBlockUnit {
    Kind: 'p' | 'h' | 'tbl';
    HeadingLevel?: number;
    PlainText: string;
    MarkdownText: string;
    IsListItem?: boolean;
    TableRows?: string[][];
}

/**
 * Headless, isomorphic OpenXML `.docx` round-trip adapter supporting:
 * - Lossless surgical patching (`PatchDocxBytes`) that passes every untouched XML & media part
 *   (headers, footers, footnotes, endnotes, styles, theme, media, charts, SmartArt, diagrams)
 *   through byte-for-byte while modifying only changed `<w:p>` runs.
 * - Full import (`ImportFromDocxBytes`) extracting Markdown, paragraph node map, native Word
 *   Track Changes (`<w:ins>`/`<w:del>`), native Word comments (`word/comments.xml`), and
 *   `docProps/custom.xml` (`MJBlocks`, `MJDesignPreset`).
 * - From-scratch generation (`ExportToDocxBytes`) in `'clean'` or `'markup'` mode.
 */
export class DocxOpenXmlAdapter {
    public constructor() {}

    /**
     * Imports a `.docx` binary archive into clean Markdown, structural node map, tracked changes,
     * anchored comments, MJ metadata, and a detailed fidelity report.
     */
    public ImportFromDocxBytes(
        bytes: Uint8Array | ArrayBuffer,
        options?: { FileName?: string }
    ): DocxImportResult {
        const fileName = options?.FileName ?? 'document.docx';
        const entries = ExtractSafeZipArchive(bytes);
        const documentXml = this.readTextEntry(entries, 'word/document.xml');
        if (!documentXml) {
            throw new Error(`Invalid .docx archive '${fileName}': missing word/document.xml.`);
        }
        const commentsXml = this.readTextEntry(entries, 'word/comments.xml');
        const customXml = this.readTextEntry(entries, 'docProps/custom.xml');

        // Markdown cannot carry deleted rows. Keep paragraph revisions for the tracked-change importer.
        const visibleRowsXml = acceptArchivedRevisions(documentXml, 'word/document.xml', 'rows');
        const parsed = this.parseDocumentBody(visibleRowsXml);
        const comments = this.parseComments(commentsXml, visibleRowsXml);
        const { mjBlocks, designConfig } = this.parseCustomProps(customXml);
        const passThroughParts = this.listPassThroughParts(entries);
        const markdown = this.composeImportedMarkdown(parsed.MarkdownLines, designConfig);

        const report = this.buildImportFidelityReport(
            fileName,
            entries,
            passThroughParts,
            parsed.NodeMap,
            parsed.TrackedChanges,
            comments,
            mjBlocks,
            designConfig
        );

        return {
            Markdown: markdown,
            ParagraphNodeMap: parsed.NodeMap,
            TrackedChanges: parsed.TrackedChanges,
            Comments: comments,
            MJBlocks: mjBlocks,
            DesignConfig: designConfig,
            Report: report,
        };
    }

    /**
     * Surgically patches an existing `.docx` archive with `updatedMarkdown`.
     * Every untouched ZIP member (headers, footers, footnotes, endnotes, styles, theme, media,
     * charts, diagrams, SmartArt, floating drawings) is copied byte-for-byte without modification.
     */
    public PatchDocxBytes(
        originalDocxBytes: Uint8Array | ArrayBuffer,
        updatedMarkdown: string,
        options?: DocxWriteOptions
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? 'document.docx';
        const exportMode = options?.ExportMode ?? 'clean';
        const entries = ExtractSafeZipArchive(originalDocxBytes);
        if (HasArchivedSnapshot(entries)) return this.ExportToDocxBytes(updatedMarkdown, options);
        ({ Markdown: updatedMarkdown, Options: options } = ProjectOfficeDocument(updatedMarkdown, options));
        const mutatedParts = this.removeReviewHistory(entries);
        const origDocumentXml = this.readTextEntry(entries, 'word/document.xml');
        if (!origDocumentXml) {
            throw new Error(`Invalid .docx archive '${fileName}': missing word/document.xml.`);
        }

        const strippedBody = this.stripFrontmatter(updatedMarkdown);
        const nextBlocks = this.parseMarkdownIntoBlocks(strippedBody);
        const patchedBodyResult = this.patchDocumentXmlBody(origDocumentXml, nextBlocks, exportMode, options);
        let nextDocumentXml = patchedBodyResult.Xml;

        mutatedParts.add('word/document.xml');
        const comments = exportMode === 'markup' ? (options?.Comments ?? []) : [];
        let commentsCount = 0;

        if (exportMode === 'markup' && comments.length > 0) {
            const commentInjected = this.applyCommentsToPackage(entries, nextDocumentXml, comments, options?.Author);
            nextDocumentXml = commentInjected.DocumentXml;
            mutatedParts.add('word/comments.xml');
            mutatedParts.add('word/_rels/document.xml.rels');
            mutatedParts.add('[Content_Types].xml');
            commentsCount = commentInjected.Count;
        }

        if (options?.MJBlocks !== undefined || options?.DesignConfig !== undefined) {
            this.upsertCustomPropsInPackage(entries, options.MJBlocks, options.DesignConfig ?? null);
            mutatedParts.add('docProps/custom.xml');
            mutatedParts.add('_rels/.rels');
            mutatedParts.add('[Content_Types].xml');
        }

        entries.set('word/document.xml', EncodeUtf8(nextDocumentXml));

        const outEntries: OfficeZipEntry[] = [];
        const preservedParts: string[] = [];
        for (const [name, data] of entries.entries()) {
            outEntries.push({ Name: name, Data: data });
            if (mutatedParts.has(name)) {
                new SaxesParser({ xmlns: true, fileName: name }).write(DecodeUtf8(data)).close();
            } else {
                preservedParts.push(name);
            }
        }

        const report: OfficeFidelityReport = {
            Format: 'docx',
            FileName: fileName,
            UsedLosslessPatch: true,
            PreservedPassThroughParts: preservedParts.sort(),
            HeadingsCount: nextBlocks.filter((b) => b.Kind === 'h').length,
            TablesCount: nextBlocks.filter((b) => b.Kind === 'tbl').length,
            ItemCount: nextBlocks.length,
            TrackedChangesCount: patchedBodyResult.TrackedChangesWritten,
            CommentsCount: commentsCount,
            RestoredMjBlocksCount: options?.MJBlocks?.length ?? 0,
            RestoredDesignPresetID: options?.DesignConfig?.PresetID ?? null,
            Warnings: [],
            SummaryText: `Losslessly patched ${fileName} (${preservedParts.length} parts preserved byte-for-byte, ${patchedBodyResult.PatchedParagraphs} paragraphs updated).`,
        };

        return { Bytes: BuildSafeZipArchive(outEntries), Report: report };
    }

    /**
     * Generates a standards-compliant `.docx` OpenXML archive from scratch when no original
     * source archive exists. Works identically in Node and browser runtimes.
     */
    public ExportToDocxBytes(
        markdown: string,
        options?: DocxWriteOptions
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? 'document.docx';
        const exportMode = options?.ExportMode ?? 'clean';
        ({ Markdown: markdown, Options: options } = ProjectOfficeDocument(markdown, options));
        const title = options?.Title ?? fileName.replace(/\.docx$/i, '');
        const strippedBody = this.stripFrontmatter(markdown);
        const blocks = this.parseMarkdownIntoBlocks(strippedBody);
        const suggestions = exportMode === 'markup' ? (options?.Suggestions ?? []) : [];
        const comments = exportMode === 'markup' ? (options?.Comments ?? []) : [];

        const bodyParagraphsXml = blocks.map((block, idx) =>
            this.buildFreshBlockXml(block, idx, suggestions, comments, options?.Author)
        );
        const bodyXml =
            bodyParagraphsXml.join('') +
            '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

        let documentXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            `<w:body>${bodyXml}</w:body></w:document>`;

        const entries = new Map<string, Uint8Array>();
        entries.set('[Content_Types].xml', EncodeUtf8(this.buildMinimalContentTypesXml()));
        entries.set('_rels/.rels', EncodeUtf8(this.buildRootRelsXml()));
        entries.set('word/_rels/document.xml.rels', EncodeUtf8(this.buildMinimalDocumentRelsXml()));
        entries.set('word/styles.xml', EncodeUtf8(this.buildMinimalStylesXml()));
        entries.set('word/document.xml', EncodeUtf8(documentXml));

        if (comments.length > 0) {
            const commentResult = this.applyCommentsToPackage(entries, documentXml, comments, options?.Author);
            documentXml = commentResult.DocumentXml;
            entries.set('word/document.xml', EncodeUtf8(documentXml));
        }
        if (options?.MJBlocks?.length || options?.DesignConfig) {
            this.upsertCustomPropsInPackage(entries, options.MJBlocks, options.DesignConfig ?? null);
        }

        const outEntries: OfficeZipEntry[] = [];
        for (const [name, data] of entries.entries()) {
            outEntries.push({ Name: name, Data: data });
        }

        const report: OfficeFidelityReport = {
            Format: 'docx',
            FileName: fileName,
            UsedLosslessPatch: false,
            PreservedPassThroughParts: [],
            HeadingsCount: blocks.filter((b) => b.Kind === 'h').length,
            TablesCount: blocks.filter((b) => b.Kind === 'tbl').length,
            ItemCount: blocks.length,
            TrackedChangesCount: suggestions.length,
            CommentsCount: comments.length,
            RestoredMjBlocksCount: options?.MJBlocks?.length ?? 0,
            RestoredDesignPresetID: options?.DesignConfig?.PresetID ?? null,
            Warnings: [],
            SummaryText: `Exported ${title} to .docx (${blocks.length} blocks, ${comments.length} comments, ${suggestions.length} revisions).`,
        };

        return { Bytes: BuildSafeZipArchive(outEntries), Report: report };
    }

    private readTextEntry(entries: Map<string, Uint8Array>, path: string): string {
        const bytes = entries.get(path);
        return bytes ? DecodeUtf8(bytes) : '';
    }

    private listPassThroughParts(entries: Map<string, Uint8Array>): string[] {
        const parts: string[] = [];
        for (const name of entries.keys()) {
            if (name !== 'word/document.xml' && name !== 'word/comments.xml' && name !== 'docProps/custom.xml') {
                parts.push(name);
            }
        }
        return parts.sort();
    }

    private parseDocumentBody(documentXml: string): {
        MarkdownLines: string[];
        NodeMap: OfficeParagraphNodeMapEntry[];
        TrackedChanges: OfficeTrackedChangeItem[];
    } {
        const bodySlice = this.extractTagInner(documentXml, 'w:body') ?? documentXml;
        const markdownLines: string[] = [];
        const nodeMap: OfficeParagraphNodeMapEntry[] = [];
        const trackedChanges: OfficeTrackedChangeItem[] = [];

        let cursor = 0;
        let origIdx = 0;
        while (cursor < bodySlice.length) {
            const nextP = this.findNextOpenTag(bodySlice, 'w:p', cursor);
            const nextTbl = this.findNextOpenTag(bodySlice, 'w:tbl', cursor);
            if (nextP < 0 && nextTbl < 0) {
                break;
            }
            if (nextTbl >= 0 && (nextP < 0 || nextTbl < nextP)) {
                const tblEnd = this.findMatchingCloseTag(bodySlice, 'w:tbl', nextTbl);
                if (tblEnd < 0) break;
                const tblXml = bodySlice.slice(nextTbl, tblEnd);
                const mdTable = this.extractTableMarkdown(tblXml);
                if (mdTable) {
                    markdownLines.push(mdTable);
                    nodeMap.push({
                        OriginalIndex: origIdx++,
                        Kind: 'tbl',
                        BaselineText: mdTable,
                        MarkdownText: mdTable,
                    });
                }
                cursor = tblEnd;
                continue;
            }
            const pEnd = this.findMatchingCloseTag(bodySlice, 'w:p', nextP);
            if (pEnd < 0) break;
            const pXml = bodySlice.slice(nextP, pEnd);
            const parsed = this.parseSingleParagraphXml(pXml, nextP, pEnd, origIdx);
            trackedChanges.push(...parsed.TrackedChanges);
            nodeMap.push({
                OriginalIndex: origIdx++,
                XmlNodeID: parsed.NodeID,
                Kind: parsed.Kind,
                HeadingLevel: parsed.HeadingLevel,
                BaselineText: parsed.CleanText,
                MarkdownText: parsed.MarkdownText,
            });
            markdownLines.push(parsed.MarkdownText);
            cursor = pEnd;
        }

        return { MarkdownLines: markdownLines, NodeMap: nodeMap, TrackedChanges: trackedChanges };
    }

    private parseSingleParagraphXml(pXml: string, start: number, end: number, index: number): ParsedWordParagraph {
        const openEnd = pXml.indexOf('>');
        const openTag = openEnd >= 0 ? pXml.slice(0, openEnd + 1) : '';
        const nodeId = ReadOfficeXmlAttr(openTag, 'w14:paraId') || undefined;
        const pPrXml = this.extractFullTag(pXml, 'w:pPr') ?? '';
        const firstRPrXml = this.extractFullTag(pXml, 'w:rPr') ?? '';
        const styleVal = this.extractPStyleVal(pPrXml);
        const headingLevel = this.detectHeadingLevel(styleVal);
        const isListItem = pPrXml.includes('<w:numPr');
        const trackedChanges = this.extractTrackedChangesFromParagraph(pXml, index);
        const cleanText = this.extractVisibleParagraphText(pXml);

        let markdownText = cleanText;
        if (headingLevel && cleanText) {
            markdownText = `${'#'.repeat(headingLevel)} ${cleanText}`;
        } else if (isListItem && cleanText) {
            markdownText = `- ${cleanText}`;
        }

        return {
            StartOffset: start,
            EndOffset: end,
            RawXml: pXml,
            PPrXml: pPrXml,
            FirstRPrXml: firstRPrXml,
            NodeID: nodeId,
            Kind: headingLevel ? 'h' : 'p',
            HeadingLevel: headingLevel,
            IsListItem: isListItem,
            CleanText: cleanText,
            MarkdownText: markdownText,
            TrackedChanges: trackedChanges,
        };
    }

    private extractTrackedChangesFromParagraph(pXml: string, paraIndex: number): OfficeTrackedChangeItem[] {
        const items: OfficeTrackedChangeItem[] = [];
        const insTags = this.extractAllFullTags(pXml, 'w:ins');
        const delTags = this.extractAllFullTags(pXml, 'w:del');
        const originalText = this.extractParagraphTextWithRevisions(pXml, 'original');
        const proposedText = this.extractParagraphTextWithRevisions(pXml, 'proposed');

        for (const tag of delTags) {
            const openEnd = tag.indexOf('>');
            const openTag = openEnd >= 0 ? tag.slice(0, openEnd + 1) : '';
            const deletedText = this.extractRunTexts(tag, 'w:delText');
            if (deletedText) {
                items.push({
                    Author: ReadOfficeXmlAttr(openTag, 'w:author') || 'Word Reviewer',
                    Date: ReadOfficeXmlAttr(openTag, 'w:date') || new Date().toISOString(),
                    DeletedText: deletedText,
                    InsertedText: '',
                    AnchorKey: `para:${paraIndex}`,
                    OriginalText: originalText,
                    ProposedText: proposedText,
                });
            }
        }
        for (const tag of insTags) {
            const openEnd = tag.indexOf('>');
            const openTag = openEnd >= 0 ? tag.slice(0, openEnd + 1) : '';
            const insertedText = this.extractRunTexts(tag, 'w:t');
            if (insertedText) {
                items.push({
                    Author: ReadOfficeXmlAttr(openTag, 'w:author') || 'Word Reviewer',
                    Date: ReadOfficeXmlAttr(openTag, 'w:date') || new Date().toISOString(),
                    DeletedText: '',
                    InsertedText: insertedText,
                    AnchorKey: `para:${paraIndex}`,
                    OriginalText: originalText,
                    ProposedText: proposedText,
                });
            }
        }
        return items;
    }

    private extractParagraphTextWithRevisions(pXml: string, mode: 'original' | 'proposed'): string {
        let xml = pXml;
        if (mode === 'original') {
            xml = this.stripAllTags(xml, 'w:ins');
            xml = xml.replace(/<w:delText\b[^>]*>([\s\S]*?)<\/w:delText>/g, '<w:t>$1</w:t>');
        } else {
            xml = this.stripAllTags(xml, 'w:del');
        }
        return this.extractRunTexts(xml, 'w:t');
    }

    private extractVisibleParagraphText(pXml: string): string {
        const withoutDel = this.stripAllTags(pXml, 'w:del');
        return this.extractRunTexts(withoutDel, 'w:t');
    }

    private extractRunTexts(xml: string, tagName: string): string {
        let out = '';
        let cursor = 0;
        while (cursor < xml.length) {
            const open = this.findNextOpenTag(xml, tagName, cursor);
            if (open < 0) break;
            const gt = xml.indexOf('>', open);
            if (gt < 0) break;
            if (xml[gt - 1] === '/') {
                cursor = gt + 1;
                continue;
            }
            const close = xml.indexOf(`</${tagName}>`, gt + 1);
            if (close < 0) break;
            out += DecodeOfficeXml(xml.slice(gt + 1, close));
            cursor = close + `</${tagName}>`.length;
        }
        return out;
    }

    private extractTableMarkdown(tblXml: string): string {
        const rows = this.extractAllFullTags(tblXml, 'w:tr');
        if (rows.length === 0) return '';
        const matrix = rows.map((rowXml) =>
            this.extractAllFullTags(rowXml, 'w:tc').map((cellXml) =>
                this.extractAllFullTags(cellXml, 'w:p')
                    .map((pXml) => this.extractVisibleParagraphText(pXml).trim())
                    .filter(Boolean)
                    .join(' ')
                    .trim()
            ).map((cellText) => EscapeMarkdownTableCell(cellText))
        );
        if (matrix.length === 0 || matrix[0].length === 0) return '';
        const header = `| ${matrix[0].join(' | ')} |`;
        const sep = `| ${matrix[0].map(() => '---').join(' | ')} |`;
        const body = matrix.slice(1).map((r) => `| ${r.join(' | ')} |`);
        return [header, sep, ...body].join('\n');
    }

    private parseComments(commentsXml: string, documentXml: string): OfficeAnchoredCommentItem[] {
        if (!commentsXml) return [];
        const quotedById = this.extractCommentRanges(documentXml);
        const commentTags = this.extractAllFullTags(commentsXml, 'w:comment');
        const results: OfficeAnchoredCommentItem[] = [];
        for (const tag of commentTags) {
            const openEnd = tag.indexOf('>');
            const openTag = openEnd >= 0 ? tag.slice(0, openEnd + 1) : '';
            const id = ReadOfficeXmlAttr(openTag, 'w:id');
            if (!id) continue;
            const author = ReadOfficeXmlAttr(openTag, 'w:author') || 'Word Reviewer';
            const initials = ReadOfficeXmlAttr(openTag, 'w:initials') || undefined;
            const date = ReadOfficeXmlAttr(openTag, 'w:date') || new Date().toISOString();
            const bodyText = this.extractAllFullTags(tag, 'w:p')
                .map((p) => this.extractRunTexts(p, 'w:t'))
                .join('\n')
                .trim();
            results.push({
                CommentID: id,
                Author: author,
                Initials: initials,
                Date: date,
                BodyText: bodyText,
                QuotedText: quotedById.get(id),
            });
        }
        return results;
    }

    private extractCommentRanges(documentXml: string): Map<string, string> {
        const quoted = new Map<string, string>();
        let cursor = 0;
        while (cursor < documentXml.length) {
            const start = documentXml.indexOf('<w:commentRangeStart', cursor);
            if (start < 0) break;
            const startGt = documentXml.indexOf('>', start);
            if (startGt < 0) break;
            const id = ReadOfficeXmlAttr(documentXml.slice(start, startGt + 1), 'w:id');
            if (id) {
                const endNeedle = `<w:commentRangeEnd w:id="${id}"`;
                const endIdx = documentXml.indexOf(endNeedle, startGt + 1);
                if (endIdx > startGt) {
                    const span = documentXml.slice(startGt + 1, endIdx);
                    const text = this.extractRunTexts(this.stripAllTags(span, 'w:del'), 'w:t').trim();
                    if (text) quoted.set(id, text);
                }
            }
            cursor = startGt + 1;
        }
        return quoted;
    }

    private parseCustomProps(customXml: string): {
        mjBlocks: DocumentBlockSpec[];
        designConfig: Partial<DocumentDesignConfig> | null;
    } {
        let mjBlocks: DocumentBlockSpec[] = [];
        let designConfig: Partial<DocumentDesignConfig> | null = null;
        const blocksRaw = this.readCustomProperty(customXml, MJ_DOCX_CUSTOM_PROP_BLOCKS);
        if (blocksRaw) {
            try {
                const parsed = JSON.parse(blocksRaw) as DocumentBlockSpec[];
                if (Array.isArray(parsed)) mjBlocks = parsed;
            } catch {
                // ignore malformed custom prop JSON
            }
        }
        const designRaw = this.readCustomProperty(customXml, MJ_DOCX_CUSTOM_PROP_DESIGN);
        if (designRaw) {
            try {
                const parsed = JSON.parse(designRaw) as Partial<DocumentDesignConfig>;
                if (parsed && typeof parsed === 'object') designConfig = parsed;
            } catch {
                // ignore malformed custom prop JSON
            }
        }
        return { mjBlocks, designConfig };
    }

    private readCustomProperty(customXml: string, propName: string): string | null {
        if (!customXml) return null;
        const props = this.extractAllFullTags(customXml, 'property');
        for (const prop of props) {
            const openEnd = prop.indexOf('>');
            const openTag = openEnd >= 0 ? prop.slice(0, openEnd + 1) : '';
            if (ReadOfficeXmlAttr(openTag, 'name') === propName) {
                const inner = this.extractTagInner(prop, 'vt:lpwstr');
                return inner !== null ? DecodeOfficeXml(inner) : null;
            }
        }
        return null;
    }

    private patchDocumentXmlBody(
        origDocumentXml: string,
        nextBlocks: MarkdownBlockUnit[],
        exportMode: 'clean' | 'markup',
        options?: DocxWriteOptions
    ): { Xml: string; PatchedParagraphs: number; TrackedChangesWritten: number } {
        const bodyOpenIdx = this.findNextOpenTag(origDocumentXml, 'w:body', 0);
        if (bodyOpenIdx < 0) {
            return { Xml: origDocumentXml, PatchedParagraphs: 0, TrackedChangesWritten: 0 };
        }
        const bodyOpenEnd = origDocumentXml.indexOf('>', bodyOpenIdx);
        const bodyCloseIdx = origDocumentXml.lastIndexOf('</w:body>');
        if (bodyOpenEnd < 0 || bodyCloseIdx < bodyOpenEnd) {
            return { Xml: origDocumentXml, PatchedParagraphs: 0, TrackedChangesWritten: 0 };
        }

        const inner = origDocumentXml.slice(bodyOpenEnd + 1, bodyCloseIdx);
        const sectPr = this.extractFullTag(inner, 'w:sectPr') ?? '';
        const origNodes = this.collectTopLevelBodyNodes(inner);
        const suggestions = exportMode === 'markup' ? (options?.Suggestions ?? []) : [];

        const rebuiltNodes: string[] = [];
        let patchedCount = 0;
        let trackedChangesWritten = 0;
        const maxLen = Math.max(origNodes.length, nextBlocks.length);

        for (let i = 0; i < maxLen; i++) {
            const orig = origNodes[i];
            const next = nextBlocks[i];

            if (orig && next) {
                if (orig.Kind === 'p' && (next.Kind === 'p' || next.Kind === 'h')) {
                    const parsedP = this.parseSingleParagraphXml(orig.RawXml, 0, orig.RawXml.length, i);
                    const matchingSuggestions = suggestions.filter((s) => this.suggestionMatchesNode(s, i, next.PlainText));
                    if (parsedP.CleanText === next.PlainText && parsedP.Kind === next.Kind && matchingSuggestions.length === 0) {
                        rebuiltNodes.push(orig.RawXml); // untouched paragraph preserved byte-for-byte
                    } else {
                        rebuiltNodes.push(
                            this.buildPatchedParagraphXml(parsedP, next, matchingSuggestions, options?.Author)
                        );
                        patchedCount++;
                        trackedChangesWritten += matchingSuggestions.length;
                    }
                } else if (orig.Kind === 'tbl' && next.Kind === 'tbl') {
                    const origMd = this.extractTableMarkdown(orig.RawXml);
                    if (origMd === next.MarkdownText) {
                        rebuiltNodes.push(orig.RawXml);
                    } else {
                        rebuiltNodes.push(this.buildTableXml(next.TableRows ?? []));
                        patchedCount++;
                    }
                } else {
                    rebuiltNodes.push(this.buildFreshBlockXml(next, i, suggestions, [], options?.Author));
                    patchedCount++;
                }
            } else if (!orig && next) {
                const matchingSuggestions = suggestions.filter((s) => this.suggestionMatchesNode(s, i, next.PlainText));
                rebuiltNodes.push(this.buildFreshBlockXml(next, i, matchingSuggestions, [], options?.Author));
                patchedCount++;
                trackedChangesWritten += matchingSuggestions.length;
            }
            // orig && !next => removed paragraph
        }

        const nextInner = rebuiltNodes.join('') + sectPr;
        const nextXml = origDocumentXml.slice(0, bodyOpenEnd + 1) + nextInner + origDocumentXml.slice(bodyCloseIdx);
        return { Xml: nextXml, PatchedParagraphs: patchedCount, TrackedChangesWritten: trackedChangesWritten };
    }

    private collectTopLevelBodyNodes(bodyInner: string): Array<{ Kind: 'p' | 'tbl'; RawXml: string }> {
        const nodes: Array<{ Kind: 'p' | 'tbl'; RawXml: string }> = [];
        let cursor = 0;
        while (cursor < bodyInner.length) {
            const nextP = this.findNextOpenTag(bodyInner, 'w:p', cursor);
            const nextTbl = this.findNextOpenTag(bodyInner, 'w:tbl', cursor);
            if (nextP < 0 && nextTbl < 0) break;
            if (nextTbl >= 0 && (nextP < 0 || nextTbl < nextP)) {
                const end = this.findMatchingCloseTag(bodyInner, 'w:tbl', nextTbl);
                if (end < 0) break;
                nodes.push({ Kind: 'tbl', RawXml: bodyInner.slice(nextTbl, end) });
                cursor = end;
            } else {
                const end = this.findMatchingCloseTag(bodyInner, 'w:p', nextP);
                if (end < 0) break;
                nodes.push({ Kind: 'p', RawXml: bodyInner.slice(nextP, end) });
                cursor = end;
            }
        }
        return nodes;
    }

    private buildPatchedParagraphXml(
        orig: ParsedWordParagraph,
        next: MarkdownBlockUnit,
        suggestions: readonly OfficeTrackedChangeItem[],
        author?: string
    ): string {
        const openEnd = orig.RawXml.indexOf('>');
        const openTag = openEnd >= 0 ? orig.RawXml.slice(0, openEnd + 1) : '<w:p>';
        const rPr = orig.FirstRPrXml || '';
        const runContent = this.buildTextRunWithSuggestionsXml(next.PlainText, rPr, suggestions, author);
        const pPr = orig.PPrXml || (next.Kind === 'h' ? `<w:pPr><w:pStyle w:val="Heading${next.HeadingLevel ?? 1}"/></w:pPr>` : '');
        return `${openTag}${pPr}${runContent}</w:p>`;
    }

    private buildFreshBlockXml(
        block: MarkdownBlockUnit,
        index: number,
        suggestions: readonly OfficeTrackedChangeItem[],
        comments: readonly OfficeAnchoredCommentItem[],
        author?: string
    ): string {
        if (block.Kind === 'tbl') {
            return this.buildTableXml(block.TableRows ?? []);
        }
        const matchingSuggestions = suggestions.filter((s) => this.suggestionMatchesNode(s, index, block.PlainText));
        const pPr =
            block.Kind === 'h'
                ? `<w:pPr><w:pStyle w:val="Heading${block.HeadingLevel ?? 1}"/></w:pPr>`
                : '';
        const inner = this.buildTextRunWithSuggestionsXml(block.PlainText, '', matchingSuggestions, author);
        void comments;
        return `<w:p>${pPr}${inner}</w:p>`;
    }

    private buildTextRunWithSuggestionsXml(
        plainText: string,
        rPrXml: string,
        suggestions: readonly OfficeTrackedChangeItem[],
        fallbackAuthor?: string
    ): string {
        let xml = `<w:r>${rPrXml}<w:t xml:space="preserve">${EscapeOfficeXml(plainText)}</w:t></w:r>`;
        let revId = 100;
        for (const s of suggestions) {
            const auth = EscapeOfficeXml(s.Author || fallbackAuthor || 'MemberJunction');
            const date = EscapeOfficeXml(s.Date || new Date().toISOString());
            if (s.DeletedText) {
                xml += `<w:del w:id="${revId++}" w:author="${auth}" w:date="${date}"><w:r>${rPrXml}<w:delText xml:space="preserve">${EscapeOfficeXml(s.DeletedText)}</w:delText></w:r></w:del>`;
            }
            if (s.InsertedText) {
                xml += `<w:ins w:id="${revId++}" w:author="${auth}" w:date="${date}"><w:r>${rPrXml}<w:t xml:space="preserve">${EscapeOfficeXml(s.InsertedText)}</w:t></w:r></w:ins>`;
            }
        }
        return xml;
    }

    private suggestionMatchesNode(suggestion: OfficeTrackedChangeItem, paraIndex: number, plainText: string): boolean {
        if (suggestion.AnchorKey === `para:${paraIndex}`) {
            return true;
        }
        if (suggestion.OriginalText && plainText && plainText.includes(suggestion.OriginalText)) {
            return true;
        }
        return !suggestion.AnchorKey && !suggestion.OriginalText && paraIndex === 0;
    }

    private buildTableXml(rows: string[][]): string {
        if (rows.length === 0) return '';
        const trXml = rows
            .map(
                (row) =>
                    '<w:tr>' +
                    row
                        .map(
                            (cell) =>
                                `<w:tc><w:p><w:r><w:t xml:space="preserve">${EscapeOfficeXml(cell)}</w:t></w:r></w:p></w:tc>`
                        )
                        .join('') +
                    '</w:tr>'
            )
            .join('');
        return `<w:tbl>${trXml}</w:tbl>`;
    }

    /** Accept old revisions, drop their original runs and discard all comment anchors before writing new markup. */
    private removeReviewHistory(entries: Map<string, Uint8Array>): Set<string> {
        const mutated = new Set<string>();
        for (const [path, bytes] of entries) {
            if (/^word\/(?:_rels\/)?(?:comments[^/]*|people|persons)\.xml(?:\.rels)?$/i.test(path)) {
                entries.delete(path);
                continue;
            }
            if (!/\.(xml|rels)$/i.test(path)) continue;
            const original = DecodeUtf8(bytes);
            if (!/(?:<|:)(?:del|ins|moveFrom|moveTo|comment|trackRevisions|\w+PrChange|Relationship|Override)/.test(original)) continue;
            const clean = acceptArchivedRevisions(original, path);
            if (clean !== original) {
                entries.set(path, EncodeUtf8(clean));
                mutated.add(path);
            }
        }
        return mutated;
    }

    private applyCommentsToPackage(
        entries: Map<string, Uint8Array>,
        documentXml: string,
        comments: readonly OfficeAnchoredCommentItem[],
        fallbackAuthor?: string
    ): { DocumentXml: string; Count: number } {
        const commentNodes: string[] = [];
        let nextDocXml = documentXml;

        comments.forEach((comment, idx) => {
            const numericId = String(idx + 1);
            const author = EscapeOfficeXml(comment.Author || fallbackAuthor || 'MemberJunction');
            const initials = EscapeOfficeXml(comment.Initials || author.slice(0, 2).toUpperCase());
            const date = EscapeOfficeXml(comment.Date || new Date().toISOString());
            const replySuffix =
                comment.Replies && comment.Replies.length > 0
                    ? comment.Replies.map(
                          (r) =>
                              `<w:p><w:r><w:t xml:space="preserve">${EscapeOfficeXml(`${r.Author}: ${r.BodyText}`)}</w:t></w:r></w:p>`
                      ).join('')
                    : '';
            commentNodes.push(
                `<w:comment w:id="${numericId}" w:author="${author}" w:date="${date}" w:initials="${initials}">` +
                    `<w:p><w:r><w:t xml:space="preserve">${EscapeOfficeXml(comment.BodyText)}</w:t></w:r></w:p>` +
                    replySuffix +
                    '</w:comment>'
            );

            const anchorMarker =
                `<w:commentRangeStart w:id="${numericId}"/>` +
                `<w:commentRangeEnd w:id="${numericId}"/>` +
                `<w:r><w:commentReference w:id="${numericId}"/></w:r>`;
            const lastParaClose = nextDocXml.lastIndexOf('</w:p>');
            if (lastParaClose >= 0) {
                nextDocXml =
                    nextDocXml.slice(0, lastParaClose) + anchorMarker + nextDocXml.slice(lastParaClose);
            }
        });

        const commentsXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
            commentNodes.join('') +
            '</w:comments>';
        entries.set('word/comments.xml', EncodeUtf8(commentsXml));

        const relsPath = 'word/_rels/document.xml.rels';
        const existingRels = this.readTextEntry(entries, relsPath);
        const relUpdated = EnsureOfficeRelationship(existingRels, REL_TYPE_COMMENTS, 'comments.xml');
        entries.set(relsPath, EncodeUtf8(relUpdated.Xml));

        const ctXml = this.readTextEntry(entries, '[Content_Types].xml');
        entries.set('[Content_Types].xml', EncodeUtf8(EnsureContentTypeOverride(ctXml, '/word/comments.xml', CT_COMMENTS)));

        return { DocumentXml: nextDocXml, Count: comments.length };
    }

    private upsertCustomPropsInPackage(
        entries: Map<string, Uint8Array>,
        mjBlocks?: readonly DocumentBlockSpec[],
        designConfig?: Partial<DocumentDesignConfig> | null
    ): void {
        const props: string[] = [];
        let pid = 2;
        if (mjBlocks && mjBlocks.length > 0) {
            props.push(
                `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${pid++}" name="${MJ_DOCX_CUSTOM_PROP_BLOCKS}">` +
                    `<vt:lpwstr>${EscapeOfficeXml(JSON.stringify(mjBlocks))}</vt:lpwstr></property>`
            );
        }
        if (designConfig && Object.keys(designConfig).length > 0) {
            props.push(
                `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${pid++}" name="${MJ_DOCX_CUSTOM_PROP_DESIGN}">` +
                    `<vt:lpwstr>${EscapeOfficeXml(JSON.stringify(designConfig))}</vt:lpwstr></property>`
            );
        }
        if (props.length === 0) return;

        const customXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" ' +
            'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
            props.join('') +
            '</Properties>';
        entries.set('docProps/custom.xml', EncodeUtf8(customXml));

        const rootRels = this.readTextEntry(entries, '_rels/.rels');
        const updatedRootRels = EnsureOfficeRelationship(rootRels, REL_TYPE_CUSTOM_PROPS, 'docProps/custom.xml');
        entries.set('_rels/.rels', EncodeUtf8(updatedRootRels.Xml));

        const ctXml = this.readTextEntry(entries, '[Content_Types].xml');
        entries.set(
            '[Content_Types].xml',
            EncodeUtf8(EnsureContentTypeOverride(ctXml, '/docProps/custom.xml', CT_CUSTOM_PROPS))
        );
    }

    private parseMarkdownIntoBlocks(markdown: string): MarkdownBlockUnit[] {
        const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
        const blocks: MarkdownBlockUnit[] = [];
        let i = 0;
        while (i < lines.length) {
            const line = lines[i];
            if (!line.trim()) {
                i++;
                continue;
            }
            if (line.trim().startsWith('|') && i + 1 < lines.length && /^\|?[\s:-]+\|/.test(lines[i + 1].trim())) {
                const tableRows: string[][] = [];
                while (i < lines.length && lines[i].trim().startsWith('|')) {
                    const cells = lines[i]
                        .trim()
                        .replace(/^\||\|$/g, '')
                        .split('|')
                        .map((c) => c.trim());
                    if (!cells.every((c) => /^:?-+:?$/.test(c))) {
                        tableRows.push(cells);
                    }
                    i++;
                }
                blocks.push({
                    Kind: 'tbl',
                    PlainText: tableRows.map((r) => r.join(' | ')).join('\n'),
                    MarkdownText: tableRows
                        .map((r, rIdx) =>
                            rIdx === 0
                                ? `| ${r.join(' | ')} |\n| ${r.map(() => '---').join(' | ')} |`
                                : `| ${r.join(' | ')} |`
                        )
                        .join('\n'),
                    TableRows: tableRows,
                });
                continue;
            }
            const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
            if (headingMatch) {
                const text = headingMatch[2].trim();
                blocks.push({
                    Kind: 'h',
                    HeadingLevel: headingMatch[1].length,
                    PlainText: text,
                    MarkdownText: line,
                });
                i++;
                continue;
            }
            const listMatch = /^[-*]\s+(.*)$/.exec(line.trim());
            blocks.push({
                Kind: 'p',
                PlainText: listMatch ? listMatch[1].trim() : line.trim(),
                MarkdownText: line,
                IsListItem: Boolean(listMatch),
            });
            i++;
        }
        return blocks;
    }

    private composeImportedMarkdown(
        lines: string[],
        designConfig: Partial<DocumentDesignConfig> | null
    ): string {
        const body = lines.filter((l) => l.length > 0).join('\n\n');
        if (designConfig?.PresetID) {
            return `---\nmjDesignPreset: "${designConfig.PresetID}"\n---\n\n${body}`;
        }
        return body;
    }

    private stripFrontmatter(markdown: string): string {
        if (!markdown.startsWith('---\n') && !markdown.startsWith('---\r\n')) {
            return markdown;
        }
        const closeIdx = markdown.indexOf('\n---', 3);
        if (closeIdx < 0) return markdown;
        const after = markdown.indexOf('\n', closeIdx + 4);
        return after >= 0 ? markdown.slice(after + 1) : '';
    }

    private buildImportFidelityReport(
        fileName: string,
        entries: Map<string, Uint8Array>,
        passThroughParts: string[],
        nodeMap: OfficeParagraphNodeMapEntry[],
        trackedChanges: OfficeTrackedChangeItem[],
        comments: OfficeAnchoredCommentItem[],
        mjBlocks: DocumentBlockSpec[],
        designConfig: Partial<DocumentDesignConfig> | null
    ): OfficeFidelityReport {
        const warnings: OfficeFidelityWarning[] = [];
        const addCountNotice = (code: string, predicate: (path: string) => boolean, label: string): void => {
            const count = passThroughParts.filter(predicate).length;
            if (count > 0) {
                warnings.push({
                    Severity: 'info',
                    Code: code,
                    Count: count,
                    Message: `${count} ${label} preserved byte-for-byte for lossless round-trip export.`,
                });
            }
        };
        addCountNotice('HEADERS_FOOTERS_PRESERVED', (p) => /^word\/(header|footer)\d*\.xml$/i.test(p), 'header/footer part(s)');
        addCountNotice('NOTES_PRESERVED', (p) => /^word\/(footnotes|endnotes)\.xml$/i.test(p), 'footnote/endnote part(s)');
        addCountNotice('SMARTART_PRESERVED', (p) => /^word\/diagrams\//i.test(p), 'SmartArt diagram part(s)');
        addCountNotice('CHARTS_PRESERVED', (p) => /^word\/charts\//i.test(p), 'embedded chart part(s)');
        addCountNotice('MEDIA_PRESERVED', (p) => /^word\/media\//i.test(p), 'embedded media asset(s)');

        void entries;
        return {
            Format: 'docx',
            FileName: fileName,
            UsedLosslessPatch: false,
            PreservedPassThroughParts: passThroughParts,
            HeadingsCount: nodeMap.filter((n) => n.Kind === 'h').length,
            TablesCount: nodeMap.filter((n) => n.Kind === 'tbl').length,
            ItemCount: nodeMap.length,
            TrackedChangesCount: trackedChanges.length,
            CommentsCount: comments.length,
            RestoredMjBlocksCount: mjBlocks.length,
            RestoredDesignPresetID: designConfig?.PresetID ?? null,
            Warnings: warnings,
            SummaryText: `Imported ${fileName} (${nodeMap.length} blocks, ${comments.length} comments, ${trackedChanges.length} tracked changes, ${passThroughParts.length} preserved parts).`,
        };
    }

    private extractPStyleVal(pPrXml: string): string {
        const tag = this.extractFullTag(pPrXml, 'w:pStyle');
        return tag ? ReadOfficeXmlAttr(tag, 'w:val') : '';
    }

    private detectHeadingLevel(styleVal: string): number | undefined {
        const m = /^heading\s*([1-6])$/i.exec(styleVal.trim());
        return m ? Number.parseInt(m[1], 10) : undefined;
    }

    private findNextOpenTag(xml: string, tagName: string, startPos: number): number {
        const needle = `<${tagName}`;
        let cursor = startPos;
        while (cursor < xml.length) {
            const idx = xml.indexOf(needle, cursor);
            if (idx < 0) return -1;
            const after = xml[idx + needle.length] ?? '';
            if (after === '>' || after === '/' || /\s/.test(after)) {
                return idx;
            }
            cursor = idx + needle.length;
        }
        return -1;
    }

    private findMatchingCloseTag(xml: string, tagName: string, openPos: number): number {
        const openEnd = xml.indexOf('>', openPos);
        if (openEnd < 0) return -1;
        if (xml[openEnd - 1] === '/') return openEnd + 1;
        let depth = 1;
        let cursor = openEnd + 1;
        const closeToken = `</${tagName}>`;
        while (depth > 0 && cursor < xml.length) {
            const nextOpen = this.findNextOpenTag(xml, tagName, cursor);
            const nextClose = xml.indexOf(closeToken, cursor);
            if (nextClose < 0) return -1;
            if (nextOpen >= 0 && nextOpen < nextClose) {
                const gt = xml.indexOf('>', nextOpen);
                if (gt < 0) return -1;
                if (xml[gt - 1] !== '/') depth++;
                cursor = gt + 1;
            } else {
                depth--;
                cursor = nextClose + closeToken.length;
            }
        }
        return cursor;
    }

    private extractFullTag(xml: string, tagName: string): string | null {
        const start = this.findNextOpenTag(xml, tagName, 0);
        if (start < 0) return null;
        const end = this.findMatchingCloseTag(xml, tagName, start);
        return end > start ? xml.slice(start, end) : null;
    }

    private extractTagInner(xml: string, tagName: string): string | null {
        const full = this.extractFullTag(xml, tagName);
        if (!full) return null;
        const gt = full.indexOf('>');
        if (gt < 0 || full[gt - 1] === '/') return '';
        const closeIdx = full.lastIndexOf(`</${tagName}>`);
        return closeIdx > gt ? full.slice(gt + 1, closeIdx) : '';
    }

    private extractAllFullTags(xml: string, tagName: string): string[] {
        const tags: string[] = [];
        let cursor = 0;
        while (cursor < xml.length) {
            const start = this.findNextOpenTag(xml, tagName, cursor);
            if (start < 0) break;
            const end = this.findMatchingCloseTag(xml, tagName, start);
            if (end < 0) break;
            tags.push(xml.slice(start, end));
            cursor = end;
        }
        return tags;
    }

    private stripAllTags(xml: string, tagName: string): string {
        let out = '';
        let cursor = 0;
        while (cursor < xml.length) {
            const start = this.findNextOpenTag(xml, tagName, cursor);
            if (start < 0) {
                out += xml.slice(cursor);
                break;
            }
            out += xml.slice(cursor, start);
            const end = this.findMatchingCloseTag(xml, tagName, start);
            if (end < 0) break;
            cursor = end;
        }
        return out;
    }

    private buildMinimalContentTypesXml(): string {
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            `<Override PartName="/word/document.xml" ContentType="${CT_DOCUMENT}"/>` +
            `<Override PartName="/word/styles.xml" ContentType="${CT_STYLES}"/>` +
            '</Types>'
        );
    }

    private buildRootRelsXml(): string {
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            `<Relationship Id="rId1" Type="${REL_TYPE_OFFICE_DOC}" Target="word/document.xml"/>` +
            '</Relationships>'
        );
    }

    private buildMinimalDocumentRelsXml(): string {
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            `<Relationship Id="rId1" Type="${REL_TYPE_STYLES}" Target="styles.xml"/>` +
            '</Relationships>'
        );
    }

    private buildMinimalStylesXml(): string {
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
            '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
            '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>' +
            '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>' +
            '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>' +
            '</w:styles>'
        );
    }
}

let defaultDocxOpenXmlAdapter: DocxOpenXmlAdapter | null = null;

/** Returns a shared L0 {@link DocxOpenXmlAdapter} instance for pure L0 callers. */
export function GetDefaultDocxOpenXmlAdapter(): DocxOpenXmlAdapter {
    if (!defaultDocxOpenXmlAdapter) {
        defaultDocxOpenXmlAdapter = new DocxOpenXmlAdapter();
    }
    return defaultDocxOpenXmlAdapter;
}
