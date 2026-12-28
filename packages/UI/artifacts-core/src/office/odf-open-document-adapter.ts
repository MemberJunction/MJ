import type { SlideDeckSpec, SlideDeckThemeSpec, SlideSpec } from '../slides/slide-deck-engine.js';
import type { SpreadsheetCellSpec, WorkbookSpec, WorksheetSpec } from '../sheets/spreadsheet-engine.js';
import type {
    OdtImportResult,
    OdtWriteOptions,
    OfficeAnchoredCommentItem,
    OfficeFidelityReport,
    OfficeParagraphNodeMapEntry,
    OfficeTrackedChangeItem,
} from './office-round-trip-types.js';
import { HasArchivedSnapshot, ProjectOfficeDocument } from './document-projection.js';
import {
    BuildSafeZipArchive,
    DecodeOfficeXml,
    DecodeUtf8,
    EncodeUtf8,
    EscapeMarkdownTableCell,
    EscapeOfficeXml,
    ExtractSafeZipArchive,
    ReadOfficeXmlAttr,
    StripXmlTagsLinear,
    type OfficeZipEntry,
} from './office-zip-util.js';

const DEFAULT_ODP_THEME: SlideDeckThemeSpec = {
    ThemeID: 'mj-default',
    Name: 'MJ Brand Indigo',
    PrimaryColor: '#4f46e5',
    AccentColor: '#0ea5e9',
    BackgroundColor: '#ffffff',
    SurfaceColor: '#f8fafc',
    TextColor: '#0f172a',
    MutedTextColor: '#475569',
    HeadingFont: 'Inter, system-ui, sans-serif',
    BodyFont: 'Inter, system-ui, sans-serif',
    BrandSeedSource: 'MJ Default Design Tokens',
    SecondaryGradientColor: '#eef2ff',
    BackgroundStyle: 'accent-strip',
    CardRadiusPx: 14,
    CardElevation: 'soft',
};

const ODF_MIME_ODT = 'application/vnd.oasis.opendocument.text';
const ODF_MIME_ODS = 'application/vnd.oasis.opendocument.spreadsheet';
const ODF_MIME_ODP = 'application/vnd.oasis.opendocument.presentation';

/** Result of importing an `.ods` OpenDocument Spreadsheet archive. */
export interface OdsImportResult {
    Workbook: WorkbookSpec;
    Comments: OfficeAnchoredCommentItem[];
    Report: OfficeFidelityReport;
}

/** Result of importing an `.odp` OpenDocument Presentation archive. */
export interface OdpImportResult {
    Deck: SlideDeckSpec;
    Comments: OfficeAnchoredCommentItem[];
    Report: OfficeFidelityReport;
}

/**
 * Headless, isomorphic OpenDocument Format (`ODF 1.2/1.3`) round-trip adapter supporting
 * `.odt` (Writer), `.ods` (Calc), and `.odp` (Impress) with:
 * - OASIS-compliant uncompressed `mimetype` entry written first
 * - Byte-for-byte pass-through of untouched `styles.xml`, `Pictures/*`, `meta.xml`, `META-INF/manifest.xml`
 * - OpenFormula (`of:=...`) ↔ Excel (`=...`) conversion for `.ods`
 * - `<text:tracked-changes>` import/export for `.odt`
 * - `<office:annotation>` comments import/export across `.odt`, `.ods`, and `.odp`
 * - `<presentation:notes>` speaker notes round-trip for `.odp`
 */
export class OdfOpenDocumentAdapter {
    public constructor() {}

    // -----------------------------------------------------------------------
    // .odt ↔ MJ Docs
    // -----------------------------------------------------------------------

    public ImportFromOdtBytes(bytes: Uint8Array | ArrayBuffer, options?: { FileName?: string }): OdtImportResult {
        const fileName = options?.FileName ?? 'document.odt';
        const entries = ExtractSafeZipArchive(bytes);
        const contentXml = this.readText(entries, 'content.xml');
        if (!contentXml) {
            throw new Error(`Invalid .odt archive '${fileName}': missing content.xml.`);
        }
        const body = this.extractTagInner(contentXml, 'office:text') ?? contentXml;
        const trackedChanges = this.parseOdtTrackedChanges(body);
        const comments = this.parseOdfAnnotations(body, 'doc');
        const nodeMap: OfficeParagraphNodeMapEntry[] = [];
        const lines: string[] = [];

        let cursor = 0;
        let idx = 0;
        while (cursor < body.length) {
            const nextH = this.findNextOpenTag(body, 'text:h', cursor);
            const nextP = this.findNextOpenTag(body, 'text:p', cursor);
            const nextTbl = this.findNextOpenTag(body, 'table:table', cursor);
            const candidates = [
                nextH >= 0 ? { pos: nextH, tag: 'text:h' as const } : null,
                nextP >= 0 ? { pos: nextP, tag: 'text:p' as const } : null,
                nextTbl >= 0 ? { pos: nextTbl, tag: 'table:table' as const } : null,
            ].filter((c): c is { pos: number; tag: 'text:h' | 'text:p' | 'table:table' } => c !== null);
            if (candidates.length === 0) break;
            candidates.sort((a, b) => a.pos - b.pos);
            const picked = candidates[0];
            const end = this.findMatchingCloseTag(body, picked.tag, picked.pos);
            if (end < 0) break;
            const raw = body.slice(picked.pos, end);
            if (picked.tag === 'table:table') {
                const mdTbl = this.extractOdfTableMarkdown(raw);
                if (mdTbl) {
                    lines.push(mdTbl);
                    nodeMap.push({ OriginalIndex: idx++, Kind: 'tbl', BaselineText: mdTbl, MarkdownText: mdTbl });
                }
            } else if (picked.tag === 'text:h') {
                const openEnd = raw.indexOf('>');
                const level = Number.parseInt(ReadOfficeXmlAttr(raw.slice(0, openEnd + 1), 'text:outline-level') || '1', 10);
                const safeLevel = Math.min(6, Math.max(1, Number.isFinite(level) ? level : 1));
                const text = StripXmlTagsLinear(this.stripAnnotations(raw));
                const decoded = DecodeOfficeXml(text).trim();
                const md = `${'#'.repeat(safeLevel)} ${decoded}`;
                lines.push(md);
                nodeMap.push({ OriginalIndex: idx++, Kind: 'h', HeadingLevel: safeLevel, BaselineText: decoded, MarkdownText: md });
            } else {
                const text = StripXmlTagsLinear(this.stripAnnotations(raw));
                const decoded = DecodeOfficeXml(text).trim();
                if (decoded) {
                    lines.push(decoded);
                    nodeMap.push({ OriginalIndex: idx++, Kind: 'p', BaselineText: decoded, MarkdownText: decoded });
                }
            }
            cursor = end;
        }

        const passThroughParts = this.listPassThroughParts(entries);
        return {
            Markdown: lines.join('\n\n'),
            ParagraphNodeMap: nodeMap,
            TrackedChanges: trackedChanges,
            Comments: comments,
            Report: {
                Format: 'odt',
                FileName: fileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: passThroughParts,
                HeadingsCount: nodeMap.filter((n) => n.Kind === 'h').length,
                TablesCount: nodeMap.filter((n) => n.Kind === 'tbl').length,
                ItemCount: nodeMap.length,
                TrackedChangesCount: trackedChanges.length,
                CommentsCount: comments.length,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Imported ${fileName} (${nodeMap.length} blocks, ${comments.length} annotations, ${trackedChanges.length} tracked changes).`,
            },
        };
    }

    public ExportToOdtBytes(markdown: string, options?: OdtWriteOptions): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? 'document.odt';
        ({ Markdown: markdown, Options: options } = ProjectOfficeDocument(markdown, options));
        const bodyContent = this.buildOdtBodyXml(markdown, options);
        const contentXml =
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
            'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
            'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ' +
            'xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2">' +
            `<office:body><office:text>${bodyContent}</office:text></office:body></office:document-content>`;

        const entries = this.createBaseOdfEntries(ODF_MIME_ODT, contentXml, options?.Title ?? fileName);
        return {
            Bytes: this.buildOdfZip(entries),
            Report: {
                Format: 'odt',
                FileName: fileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: [],
                HeadingsCount: (markdown.match(/^#{1,6}\s+/gm) ?? []).length,
                TablesCount: 0,
                ItemCount: markdown.split(/\n{2,}/).filter((s) => s.trim()).length,
                TrackedChangesCount: options?.ExportMode === 'markup' ? (options.Suggestions?.length ?? 0) : 0,
                CommentsCount: options?.ExportMode === 'markup' ? (options.Comments?.length ?? 0) : 0,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Exported ${fileName} to OpenDocument Text (.odt).`,
            },
        };
    }

    public PatchOdtBytes(
        originalBytes: Uint8Array | ArrayBuffer,
        updatedMarkdown: string,
        options?: OdtWriteOptions
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? 'document.odt';
        const entries = ExtractSafeZipArchive(originalBytes);
        const origContent = this.readText(entries, 'content.xml');
        if (!origContent || HasArchivedSnapshot(entries)) {
            return this.ExportToOdtBytes(updatedMarkdown, options);
        }
        ({ Markdown: updatedMarkdown, Options: options } = ProjectOfficeDocument(updatedMarkdown, options));
        for (const [path, bytes] of entries) {
            if (!path.endsWith('.xml') || path === 'content.xml') continue;
            const original = DecodeUtf8(bytes);
            const clean = original.replace(/<(office:annotation|text:tracked-changes)\b[^>]*>[\s\S]*?<\/\1>/g, '')
                .replace(/<(?:office:annotation-end|text:change(?:-start|-end)?)\b[^>]*\/>/g, '');
            if (clean !== original) entries.set(path, EncodeUtf8(clean));
        }
        const nextTextBody = this.buildOdtBodyXml(updatedMarkdown, options);
        const nextContent = this.replaceTagInner(origContent, 'office:text', nextTextBody);
        entries.set('content.xml', EncodeUtf8(nextContent));

        const preserved = this.listPassThroughParts(entries);
        return {
            Bytes: this.buildOdfZipFromMap(ODF_MIME_ODT, entries),
            Report: {
                Format: 'odt',
                FileName: fileName,
                UsedLosslessPatch: true,
                PreservedPassThroughParts: preserved,
                HeadingsCount: (updatedMarkdown.match(/^#{1,6}\s+/gm) ?? []).length,
                TablesCount: 0,
                ItemCount: updatedMarkdown.split(/\n{2,}/).filter((s) => s.trim()).length,
                TrackedChangesCount: options?.ExportMode === 'markup' ? (options.Suggestions?.length ?? 0) : 0,
                CommentsCount: options?.ExportMode === 'markup' ? (options.Comments?.length ?? 0) : 0,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Losslessly patched ${fileName} (${preserved.length} ODF parts preserved byte-for-byte).`,
            },
        };
    }

    // -----------------------------------------------------------------------
    // .ods ↔ MJ Sheets (OpenFormula of:=... ↔ Excel =...)
    // -----------------------------------------------------------------------

    public ImportFromOdsBytes(bytes: Uint8Array | ArrayBuffer, options?: { FileName?: string }): OdsImportResult {
        const fileName = options?.FileName ?? 'workbook.ods';
        const entries = ExtractSafeZipArchive(bytes);
        const contentXml = this.readText(entries, 'content.xml');
        if (!contentXml) {
            throw new Error(`Invalid .ods archive '${fileName}': missing content.xml.`);
        }
        const body = this.extractTagInner(contentXml, 'office:spreadsheet') ?? contentXml;
        const tables = this.extractAllFullTags(body, 'table:table');
        const worksheets: WorksheetSpec[] = [];
        const allComments: OfficeAnchoredCommentItem[] = [];

        tables.forEach((tblXml, sIdx) => {
            const openEnd = tblXml.indexOf('>');
            const sheetName = ReadOfficeXmlAttr(tblXml.slice(0, openEnd + 1), 'table:name') || `Sheet ${sIdx + 1}`;
            const rows = this.extractAllFullTags(tblXml, 'table:table-row');
            const cells: Record<string, SpreadsheetCellSpec> = {};
            let maxRow = 1;
            let maxCol = 1;

            let rowNum = 1;
            for (const rowXml of rows) {
                const rowOpenEnd = rowXml.indexOf('>');
                const rowRepeat = Number.parseInt(
                    ReadOfficeXmlAttr(rowXml.slice(0, rowOpenEnd + 1), 'table:number-rows-repeated') || '1',
                    10
                );
                const cellTags = this.extractAllFullTags(rowXml, 'table:table-cell');
                let colNum = 1;
                for (const cellXml of cellTags) {
                    const cOpenEnd = cellXml.indexOf('>');
                    const cOpen = cellXml.slice(0, cOpenEnd + 1);
                    const colRepeat = Number.parseInt(ReadOfficeXmlAttr(cOpen, 'table:number-columns-repeated') || '1', 10);
                    const formulaRaw = ReadOfficeXmlAttr(cOpen, 'table:formula');
                    const valueType = ReadOfficeXmlAttr(cOpen, 'office:value-type');
                    const numVal = ReadOfficeXmlAttr(cOpen, 'office:value');
                    const boolVal = ReadOfficeXmlAttr(cOpen, 'office:boolean-value');
                    const textContent = DecodeOfficeXml(StripXmlTagsLinear(this.stripAnnotations(cellXml))).trim();
                    const cellComments = this.parseOdfAnnotations(cellXml, `${sheetName}!${this.colToLetter(colNum)}${rowNum}`);

                    const hasContent = Boolean(formulaRaw || textContent || numVal || boolVal || cellComments.length > 0);
                    if (hasContent) {
                        const addr = `${this.colToLetter(colNum)}${rowNum}`;
                        const rawValue = this.coerceOdsCellValue(valueType, numVal, boolVal, textContent);
                        const formula = formulaRaw ? this.convertOpenFormulaToExcel(formulaRaw) : undefined;
                        cells[addr] = {
                            Address: addr,
                            RowID: `r${rowNum}`,
                            ColumnID: `c${colNum}`,
                            RawValue: rawValue,
                            Formula: formula,
                            Note: cellComments.length > 0 ? cellComments[0].BodyText : undefined,
                        };
                        allComments.push(...cellComments);
                        if (rowNum > maxRow) maxRow = rowNum;
                        if (colNum > maxCol) maxCol = colNum;
                    }
                    colNum += Math.min(Math.max(1, Number.isFinite(colRepeat) ? colRepeat : 1), 1024);
                }
                rowNum += hasNonEmptyCells(cellTags)
                    ? 1
                    : Math.min(Math.max(1, Number.isFinite(rowRepeat) ? rowRepeat : 1), 1024);
            }

            worksheets.push({
                SheetID: `sheet-${sIdx + 1}`,
                Name: sheetName,
                Rows: Array.from({ length: maxRow }, (_, i) => ({ RowID: `r${i + 1}`, Index: i + 1 })),
                Columns: Array.from({ length: maxCol }, (_, i) => ({
                    ColumnID: `c${i + 1}`,
                    Index: i + 1,
                    Letter: this.colToLetter(i + 1),
                })),
                Cells: cells,
                FrozenRows: 0,
                FrozenColumns: 0,
                FilterSpecs: [],
                ValidationRules: [],
                ConditionalFormats: [],
                LiveTables: [],
                Charts: [],
                EmbeddedArtifacts: [],
            });
        });

        const nowIso = new Date().toISOString();
        const wb: WorkbookSpec = {
            WorkbookID: `wb-${fileName}`,
            Title: fileName.replace(/\.ods$/i, ''),
            ActiveSheetID: worksheets[0]?.SheetID ?? 'sheet-1',
            Worksheets: worksheets,
            NamedRanges: [],
            CreatedAt: nowIso,
            UpdatedAt: nowIso,
        };
        const passThroughParts = this.listPassThroughParts(entries);

        return {
            Workbook: wb,
            Comments: allComments,
            Report: {
                Format: 'ods',
                FileName: fileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: passThroughParts,
                HeadingsCount: 0,
                TablesCount: worksheets.length,
                ItemCount: worksheets.length,
                TrackedChangesCount: 0,
                CommentsCount: allComments.length,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Imported ${fileName} (${worksheets.length} sheet(s), ${allComments.length} annotations).`,
            },
        };
    }

    public ExportToOdsBytes(
        workbook: WorkbookSpec,
        options?: OdtWriteOptions
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? `${workbook.Title || 'workbook'}.ods`;
        const spreadsheetBody = this.buildOdsSpreadsheetBodyXml(workbook, options);
        const contentXml =
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
            'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ' +
            'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
            'xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" ' +
            'xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2">' +
            `<office:body><office:spreadsheet>${spreadsheetBody}</office:spreadsheet></office:body></office:document-content>`;

        const entries = this.createBaseOdfEntries(ODF_MIME_ODS, contentXml, workbook.Title || fileName);
        return {
            Bytes: this.buildOdfZip(entries),
            Report: {
                Format: 'ods',
                FileName: fileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: [],
                HeadingsCount: 0,
                TablesCount: workbook.Worksheets.length,
                ItemCount: workbook.Worksheets.length,
                TrackedChangesCount: 0,
                CommentsCount: options?.ExportMode === 'markup' ? (options.Comments?.length ?? 0) : 0,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Exported ${fileName} (${workbook.Worksheets.length} sheet(s) with OpenFormula).`,
            },
        };
    }

    public PatchOdsBytes(
        originalBytes: Uint8Array | ArrayBuffer,
        workbook: WorkbookSpec,
        options?: OdtWriteOptions
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? `${workbook.Title || 'workbook'}.ods`;
        const entries = ExtractSafeZipArchive(originalBytes);
        const origContent = this.readText(entries, 'content.xml');
        if (!origContent) {
            return this.ExportToOdsBytes(workbook, options);
        }
        const nextBody = this.buildOdsSpreadsheetBodyXml(workbook, options);
        entries.set('content.xml', EncodeUtf8(this.replaceTagInner(origContent, 'office:spreadsheet', nextBody)));
        const preserved = this.listPassThroughParts(entries);
        return {
            Bytes: this.buildOdfZipFromMap(ODF_MIME_ODS, entries),
            Report: {
                Format: 'ods',
                FileName: fileName,
                UsedLosslessPatch: true,
                PreservedPassThroughParts: preserved,
                HeadingsCount: 0,
                TablesCount: workbook.Worksheets.length,
                ItemCount: workbook.Worksheets.length,
                TrackedChangesCount: 0,
                CommentsCount: options?.ExportMode === 'markup' ? (options.Comments?.length ?? 0) : 0,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Losslessly patched ${fileName} (${preserved.length} ODF parts preserved byte-for-byte).`,
            },
        };
    }

    // -----------------------------------------------------------------------
    // .odp ↔ MJ Slides
    // -----------------------------------------------------------------------

    public ImportFromOdpBytes(bytes: Uint8Array | ArrayBuffer, options?: { FileName?: string }): OdpImportResult {
        const fileName = options?.FileName ?? 'presentation.odp';
        const entries = ExtractSafeZipArchive(bytes);
        const contentXml = this.readText(entries, 'content.xml');
        if (!contentXml) {
            throw new Error(`Invalid .odp archive '${fileName}': missing content.xml.`);
        }
        const body = this.extractTagInner(contentXml, 'office:presentation') ?? contentXml;
        const pages = this.extractAllFullTags(body, 'draw:page');
        const allComments: OfficeAnchoredCommentItem[] = [];
        const slides: SlideSpec[] = pages.map((pageXml, idx) => {
            const openEnd = pageXml.indexOf('>');
            const pageName = ReadOfficeXmlAttr(pageXml.slice(0, openEnd + 1), 'draw:name') || `Slide ${idx + 1}`;
            const notesXml = this.extractFullTag(pageXml, 'presentation:notes') ?? '';
            const speakerNotes = notesXml
                ? DecodeOfficeXml(StripXmlTagsLinear(this.stripAnnotations(notesXml), ' ')).replace(/\s+/g, ' ').trim()
                : undefined;
            const slideComments = this.parseOdfAnnotations(pageXml, `slide:${idx + 1}`);
            allComments.push(...slideComments);

            const bodyWithoutNotes = notesXml ? pageXml.replace(notesXml, '') : pageXml;
            const frames = this.extractAllFullTags(bodyWithoutNotes, 'draw:frame');
            const texts = frames
                .map((f) => DecodeOfficeXml(StripXmlTagsLinear(this.stripAnnotations(f), ' ')).replace(/\s+/g, ' ').trim())
                .filter(Boolean);
            const title = texts[0] || pageName;
            const bodyLines = texts.slice(1);

            return {
                SlideID: `slide-${idx + 1}`,
                SlideNumber: idx + 1,
                Layout: idx === 0 ? 'Title' : 'TitleAndBody',
                Title: title,
                SpeakerNotes: speakerNotes ?? '',
                Regions: bodyLines.map((text, rIdx) => ({
                    RegionID: `region-${idx + 1}-${rIdx + 1}`,
                    Label: rIdx === 0 ? 'Primary Content' : `Content ${rIdx + 1}`,
                    Kind: 'rich-text',
                    MarkdownContent: text,
                })),
            };
        });

        const deck: SlideDeckSpec = {
            SchemaVersion: '1.0',
            DeckID: `deck-${fileName}`,
            Title: fileName.replace(/\.odp$/i, ''),
            AspectRatio: '16:9',
            Theme: { ...DEFAULT_ODP_THEME },
            Master: { ShowSlideNumbers: true, ShowDate: false },
            Slides: slides,
            UpdatedAt: new Date().toISOString(),
        };
        const passThroughParts = this.listPassThroughParts(entries);

        return {
            Deck: deck,
            Comments: allComments,
            Report: {
                Format: 'odp',
                FileName: fileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: passThroughParts,
                HeadingsCount: slides.length,
                TablesCount: 0,
                ItemCount: slides.length,
                TrackedChangesCount: 0,
                CommentsCount: allComments.length,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Imported ${fileName} (${slides.length} slide(s), ${allComments.length} annotations).`,
            },
        };
    }

    public ExportToOdpBytes(deck: SlideDeckSpec, options?: OdtWriteOptions): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? `${deck.Title || 'presentation'}.odp`;
        const presentationBody = this.buildOdpPresentationBodyXml(deck, options);
        const contentXml =
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
            'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" ' +
            'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" ' +
            'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
            'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" ' +
            'xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2">' +
            `<office:body><office:presentation>${presentationBody}</office:presentation></office:body></office:document-content>`;

        const entries = this.createBaseOdfEntries(ODF_MIME_ODP, contentXml, deck.Title || fileName);
        return {
            Bytes: this.buildOdfZip(entries),
            Report: {
                Format: 'odp',
                FileName: fileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: [],
                HeadingsCount: deck.Slides.length,
                TablesCount: 0,
                ItemCount: deck.Slides.length,
                TrackedChangesCount: 0,
                CommentsCount: options?.ExportMode === 'markup' ? (options.Comments?.length ?? 0) : 0,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Exported ${fileName} (${deck.Slides.length} slide(s) to OpenDocument Presentation).`,
            },
        };
    }

    public PatchOdpBytes(
        originalBytes: Uint8Array | ArrayBuffer,
        deck: SlideDeckSpec,
        options?: OdtWriteOptions
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? `${deck.Title || 'presentation'}.odp`;
        const entries = ExtractSafeZipArchive(originalBytes);
        const origContent = this.readText(entries, 'content.xml');
        if (!origContent) {
            return this.ExportToOdpBytes(deck, options);
        }
        const nextBody = this.buildOdpPresentationBodyXml(deck, options);
        entries.set('content.xml', EncodeUtf8(this.replaceTagInner(origContent, 'office:presentation', nextBody)));
        const preserved = this.listPassThroughParts(entries);
        return {
            Bytes: this.buildOdfZipFromMap(ODF_MIME_ODP, entries),
            Report: {
                Format: 'odp',
                FileName: fileName,
                UsedLosslessPatch: true,
                PreservedPassThroughParts: preserved,
                HeadingsCount: deck.Slides.length,
                TablesCount: 0,
                ItemCount: deck.Slides.length,
                TrackedChangesCount: 0,
                CommentsCount: options?.ExportMode === 'markup' ? (options.Comments?.length ?? 0) : 0,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Losslessly patched ${fileName} (${preserved.length} ODF parts preserved byte-for-byte).`,
            },
        };
    }

    // -----------------------------------------------------------------------
    // OpenFormula & XML Builders
    // -----------------------------------------------------------------------

    /** Converts OASIS OpenFormula syntax (`of:=SUM([.A1:.A5])`) into Excel A1 syntax (`=SUM(A1:A5)`). */
    public ConvertOpenFormulaToExcel(formula: string): string {
        return this.convertOpenFormulaToExcel(formula);
    }

    /** Converts Excel A1 syntax (`=SUM(A1:A5)`) into OASIS OpenFormula syntax (`of:=SUM([.A1:.A5])`). */
    public ConvertExcelToOpenFormula(formula: string): string {
        const trimmed = String(formula ?? '').trim();
        const body = trimmed.startsWith('=') ? trimmed.slice(1) : trimmed;
        const converted = body.replace(/\b([A-Za-z]+[0-9]+):([A-Za-z]+[0-9]+)\b/g, '[.$1:.$2]')
            .replace(/(?<!\.)\b([A-Z]{1,3}[0-9]{1,7})\b(?!\s*\()/g, '[.$1]');
        return `of:=${converted.replace(/,/g, ';')}`;
    }

    private convertOpenFormulaToExcel(formula: string): string {
        let out = String(formula ?? '').trim();
        if (/^of:/i.test(out)) {
            out = out.slice(3);
        }
        if (!out.startsWith('=')) {
            out = `=${out}`;
        }
        out = out.replace(/\[\.([A-Za-z]+[0-9]+):\.([A-Za-z]+[0-9]+)\]/g, '$1:$2');
        out = out.replace(/\[\.([A-Za-z]+[0-9]+)\]/g, '$1');
        out = out.replace(/;/g, ',');
        return out;
    }

    private buildOdtBodyXml(markdown: string, options?: OdtWriteOptions): string {
        const parts: string[] = [];
        const suggestions = options?.ExportMode === 'markup' ? (options.Suggestions ?? []) : [];
        const comments = options?.ExportMode === 'markup' ? (options.Comments ?? []) : [];

        if (suggestions.length > 0) {
            const regions = suggestions
                .map((s, idx) => {
                    const author = EscapeOfficeXml(s.Author || options?.Author || 'MemberJunction');
                    const date = EscapeOfficeXml(s.Date || new Date().toISOString());
                    const kindXml = s.DeletedText
                        ? `<text:deletion><office:change-info><dc:creator>${author}</dc:creator><dc:date>${date}</dc:date></office:change-info><text:p>${EscapeOfficeXml(s.DeletedText)}</text:p></text:deletion>`
                        : `<text:insertion><office:change-info><dc:creator>${author}</dc:creator><dc:date>${date}</dc:date></office:change-info></text:insertion>`;
                    return `<text:changed-region text:id="ct${idx + 1}">${kindXml}</text:changed-region>`;
                })
                .join('');
            parts.push(`<text:tracked-changes>${regions}</text:tracked-changes>`);
        }

        const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const hMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
            if (hMatch) {
                parts.push(`<text:h text:outline-level="${hMatch[1].length}">${EscapeOfficeXml(hMatch[2].trim())}</text:h>`);
            } else {
                parts.push(`<text:p>${EscapeOfficeXml(trimmed)}</text:p>`);
            }
        }

        for (const c of comments) {
            parts.push(this.buildAnnotationXml(c, options?.Author));
        }

        return parts.join('');
    }

    private buildOdsSpreadsheetBodyXml(workbook: WorkbookSpec, options?: OdtWriteOptions): string {
        const comments = options?.ExportMode === 'markup' ? (options.Comments ?? []) : [];
        return workbook.Worksheets.map((ws) => {
            const coords = Object.values(ws.Cells).map((c) => this.parseAddress(c.Address)).filter(Boolean) as Array<{ row: number; col: number }>;
            const maxRow = coords.reduce((m, c) => Math.max(m, c.row), 1);
            const maxCol = coords.reduce((m, c) => Math.max(m, c.col), 1);
            const rowsXml: string[] = [];
            for (let r = 1; r <= maxRow; r++) {
                const cellsXml: string[] = [];
                for (let c = 1; c <= maxCol; c++) {
                    const addr = `${this.colToLetter(c)}${r}`;
                    const cell = ws.Cells[addr];
                    if (!cell) {
                        cellsXml.push('<table:table-cell/>');
                        continue;
                    }
                    const formulaAttr = cell.Formula ? ` table:formula="${EscapeOfficeXml(this.ConvertExcelToOpenFormula(cell.Formula))}"` : '';
                    const matchingComments = comments.filter(
                        (cm) => cm.AnchorKey === `${ws.Name}!${addr}` || cm.AnchorKey === addr
                    );
                    const noteXml =
                        matchingComments.length > 0
                            ? matchingComments.map((cm) => this.buildAnnotationXml(cm, options?.Author)).join('')
                            : cell.Note
                              ? `<office:annotation><dc:creator>MemberJunction</dc:creator><text:p>${EscapeOfficeXml(cell.Note)}</text:p></office:annotation>`
                              : '';

                    if (typeof cell.RawValue === 'number') {
                        cellsXml.push(
                            `<table:table-cell office:value-type="float" office:value="${cell.RawValue}"${formulaAttr}><text:p>${cell.RawValue}</text:p>${noteXml}</table:table-cell>`
                        );
                    } else if (typeof cell.RawValue === 'boolean') {
                        cellsXml.push(
                            `<table:table-cell office:value-type="boolean" office:boolean-value="${cell.RawValue ? 'true' : 'false'}"${formulaAttr}><text:p>${cell.RawValue ? 'TRUE' : 'FALSE'}</text:p>${noteXml}</table:table-cell>`
                        );
                    } else {
                        const textVal = String(cell.RawValue ?? '');
                        cellsXml.push(
                            `<table:table-cell office:value-type="string"${formulaAttr}><text:p>${EscapeOfficeXml(textVal)}</text:p>${noteXml}</table:table-cell>`
                        );
                    }
                }
                rowsXml.push(`<table:table-row>${cellsXml.join('')}</table:table-row>`);
            }
            return `<table:table table:name="${EscapeOfficeXml(ws.Name)}">${rowsXml.join('')}</table:table>`;
        }).join('');
    }

    private buildOdpPresentationBodyXml(deck: SlideDeckSpec, options?: OdtWriteOptions): string {
        const comments = options?.ExportMode === 'markup' ? (options.Comments ?? []) : [];
        return deck.Slides.map((slide, idx) => {
            const titleFrame =
                `<draw:frame draw:name="Title" svg:x="1cm" svg:y="1cm" svg:width="23cm" svg:height="2.5cm">` +
                `<draw:text-box><text:p>${EscapeOfficeXml(slide.Title || `Slide ${idx + 1}`)}</text:p></draw:text-box></draw:frame>`;
            const bodyFrames = slide.Regions.filter((r) => typeof r.MarkdownContent === 'string' && r.MarkdownContent.trim().length > 0)
                .map(
                    (r, rIdx) =>
                        `<draw:frame draw:name="Content${rIdx + 1}" svg:x="1cm" svg:y="${4 + rIdx * 2.5}cm" svg:width="23cm" svg:height="2cm">` +
                        `<draw:text-box><text:p>${EscapeOfficeXml(r.MarkdownContent)}</text:p></draw:text-box></draw:frame>`
                )
                .join('');
            const notesXml = slide.SpeakerNotes
                ? `<presentation:notes><draw:frame><draw:text-box><text:p>${EscapeOfficeXml(slide.SpeakerNotes)}</text:p></draw:text-box></draw:frame></presentation:notes>`
                : '';
            const slideComments = comments
                .filter((c) => c.AnchorKey === `slide:${idx + 1}` || c.AnchorKey === slide.SlideID)
                .map((c) => this.buildAnnotationXml(c, options?.Author))
                .join('');
            return `<draw:page draw:name="${EscapeOfficeXml(`page${idx + 1}`)}">${titleFrame}${bodyFrames}${notesXml}${slideComments}</draw:page>`;
        }).join('');
    }

    private buildAnnotationXml(comment: OfficeAnchoredCommentItem, fallbackAuthor?: string): string {
        const author = EscapeOfficeXml(comment.Author || fallbackAuthor || 'MemberJunction');
        const date = EscapeOfficeXml(comment.Date || new Date().toISOString());
        return (
            `<office:annotation><dc:creator>${author}</dc:creator><dc:date>${date}</dc:date>` +
            `<text:p>${EscapeOfficeXml(comment.BodyText)}</text:p></office:annotation>`
        );
    }

    private parseOdtTrackedChanges(bodyXml: string): OfficeTrackedChangeItem[] {
        const regions = this.extractAllFullTags(bodyXml, 'text:changed-region');
        const items: OfficeTrackedChangeItem[] = [];
        for (const region of regions) {
            const isDeletion = region.includes('<text:deletion');
            const info = this.extractFullTag(region, 'office:change-info') ?? '';
            const author = DecodeOfficeXml(this.extractTagInner(info, 'dc:creator') ?? 'ODF Reviewer');
            const date = DecodeOfficeXml(this.extractTagInner(info, 'dc:date') ?? new Date().toISOString());
            const text = isDeletion
                ? DecodeOfficeXml(StripXmlTagsLinear(this.extractTagInner(region, 'text:p') ?? ''))
                : '';
            items.push({
                Author: author,
                Date: date,
                DeletedText: isDeletion ? text : '',
                InsertedText: isDeletion ? '' : text,
            });
        }
        return items;
    }

    private parseOdfAnnotations(xml: string, defaultAnchor: string): OfficeAnchoredCommentItem[] {
        const tags = this.extractAllFullTags(xml, 'office:annotation');
        return tags.map((tag, idx) => {
            const author = DecodeOfficeXml(this.extractTagInner(tag, 'dc:creator') ?? 'ODF Reviewer').trim();
            const date = DecodeOfficeXml(this.extractTagInner(tag, 'dc:date') ?? new Date().toISOString()).trim();
            const paras = this.extractAllFullTags(tag, 'text:p').map((p) =>
                DecodeOfficeXml(StripXmlTagsLinear(p)).trim()
            );
            return {
                CommentID: `${defaultAnchor}-ann-${idx + 1}`,
                Author: author,
                Date: date,
                BodyText: paras.join('\n').trim(),
                AnchorKey: defaultAnchor,
            };
        });
    }

    private createBaseOdfEntries(mimeType: string, contentXml: string, title: string): OfficeZipEntry[] {
        const stylesXml =
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2"/>';
        const metaXml =
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
            'xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2">' +
            `<office:meta><dc:title>${EscapeOfficeXml(title)}</dc:title></office:meta></office:document-meta>`;
        const manifestXml =
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">' +
            `<manifest:file-entry manifest:full-path="/" manifest:media-type="${mimeType}"/>` +
            '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
            '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>' +
            '<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>' +
            '</manifest:manifest>';
        return [
            { Name: 'mimetype', Data: EncodeUtf8(mimeType), StoreUncompressed: true },
            { Name: 'content.xml', Data: EncodeUtf8(contentXml) },
            { Name: 'styles.xml', Data: EncodeUtf8(stylesXml) },
            { Name: 'meta.xml', Data: EncodeUtf8(metaXml) },
            { Name: 'META-INF/manifest.xml', Data: EncodeUtf8(manifestXml) },
        ];
    }

    private buildOdfZip(entries: OfficeZipEntry[]): Uint8Array {
        return BuildSafeZipArchive(entries);
    }

    private buildOdfZipFromMap(mimeType: string, map: Map<string, Uint8Array>): Uint8Array {
        const entries: OfficeZipEntry[] = [
            { Name: 'mimetype', Data: map.get('mimetype') ?? EncodeUtf8(mimeType), StoreUncompressed: true },
        ];
        for (const [name, data] of map.entries()) {
            if (name === 'mimetype') continue;
            entries.push({ Name: name, Data: data });
        }
        return BuildSafeZipArchive(entries);
    }

    private extractOdfTableMarkdown(tblXml: string): string {
        const rows = this.extractAllFullTags(tblXml, 'table:table-row');
        const matrix = rows.map((r) =>
            this.extractAllFullTags(r, 'table:table-cell').map((c) =>
                EscapeMarkdownTableCell(DecodeOfficeXml(StripXmlTagsLinear(this.stripAnnotations(c))).trim())
            )
        );
        if (matrix.length === 0 || matrix[0].length === 0) return '';
        const header = `| ${matrix[0].join(' | ')} |`;
        const sep = `| ${matrix[0].map(() => '---').join(' | ')} |`;
        const body = matrix.slice(1).map((r) => `| ${r.join(' | ')} |`);
        return [header, sep, ...body].join('\n');
    }

    private coerceOdsCellValue(
        valueType: string,
        numVal: string,
        boolVal: string,
        textVal: string
    ): string | number | boolean | null {
        if ((valueType === 'float' || valueType === 'currency' || valueType === 'percentage') && numVal) {
            const parsed = Number(numVal);
            return Number.isFinite(parsed) ? parsed : textVal;
        }
        if (valueType === 'boolean' && boolVal) {
            return boolVal.toLowerCase() === 'true';
        }
        return textVal || null;
    }

    private colToLetter(col: number): string {
        let n = col;
        let out = '';
        while (n > 0) {
            const rem = (n - 1) % 26;
            out = String.fromCharCode(65 + rem) + out;
            n = Math.floor((n - 1) / 26);
        }
        return out;
    }

    private parseAddress(addr: string): { row: number; col: number } | null {
        const m = /^([A-Za-z]+)([0-9]+)$/.exec(addr);
        if (!m) return null;
        let col = 0;
        for (const ch of m[1].toUpperCase()) {
            col = col * 26 + (ch.charCodeAt(0) - 64);
        }
        return { row: Number.parseInt(m[2], 10), col };
    }

    private listPassThroughParts(entries: Map<string, Uint8Array>): string[] {
        const out: string[] = [];
        for (const name of entries.keys()) {
            if (name !== 'content.xml') {
                out.push(name);
            }
        }
        return out.sort();
    }

    private readText(entries: Map<string, Uint8Array>, path: string): string {
        const bytes = entries.get(path);
        return bytes ? DecodeUtf8(bytes) : '';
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

    private replaceTagInner(xml: string, tagName: string, nextInner: string): string {
        const start = this.findNextOpenTag(xml, tagName, 0);
        if (start < 0) return xml;
        const gt = xml.indexOf('>', start);
        const end = this.findMatchingCloseTag(xml, tagName, start);
        if (gt < 0 || end < 0) return xml;
        const closeTag = `</${tagName}>`;
        return xml.slice(0, gt + 1) + nextInner + closeTag + xml.slice(end);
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

    private stripAnnotations(xml: string): string {
        let out = '';
        let cursor = 0;
        while (cursor < xml.length) {
            const start = this.findNextOpenTag(xml, 'office:annotation', cursor);
            if (start < 0) {
                out += xml.slice(cursor);
                break;
            }
            out += xml.slice(cursor, start);
            const end = this.findMatchingCloseTag(xml, 'office:annotation', start);
            if (end < 0) break;
            cursor = end;
        }
        return out;
    }
}

function hasNonEmptyCells(cellTags: string[]): boolean {
    return cellTags.some((c) => !c.endsWith('/>') || c.includes('office:value') || c.includes('table:formula'));
}

let defaultOdfOpenDocumentAdapter: OdfOpenDocumentAdapter | null = null;

/** Returns a shared L0 {@link OdfOpenDocumentAdapter} instance for pure L0 callers. */
export function GetDefaultOdfOpenDocumentAdapter(): OdfOpenDocumentAdapter {
    if (!defaultOdfOpenDocumentAdapter) {
        defaultOdfOpenDocumentAdapter = new OdfOpenDocumentAdapter();
    }
    return defaultOdfOpenDocumentAdapter;
}
