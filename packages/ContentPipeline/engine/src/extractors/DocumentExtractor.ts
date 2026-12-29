/**
 * @fileoverview PDF, Word, presentation and spreadsheet extractors: thin adapters over `@memberjunction/document-parsing`.
 *
 * @module @memberjunction/content-pipeline
 */

import { RegisterClass } from '@memberjunction/global';
import {
    BuildStructuredPdfText,
    ParsePdf,
    ParsePdfPages,
    ParsePresentation,
    ParseSpreadsheet,
    ParseWord,
    ParseWordToStructuredText,
    SheetsToText,
} from '@memberjunction/document-parsing';
import {
    BaseContentExtractor,
    ContentBlock,
    ExtractRequest,
    ExtractResult,
    TransientStageError,
} from '@memberjunction/content-pipeline-base';

/** The registered keys. */
export const PDF_EXTRACTOR = 'Pdf';
export const WORD_EXTRACTOR = 'Word';
export const PRESENTATION_EXTRACTOR = 'Presentation';
export const SPREADSHEET_EXTRACTOR = 'Spreadsheet';

/**
 * True unless this extractor's options set `PreserveStructure: false`
 * (`ExtractorOptions.Pdf.PreserveStructure` / `ExtractorOptions.Word.PreserveStructure`).
 */
function preserveStructure(request: ExtractRequest): boolean {
    return request.Options?.PreserveStructure !== false;
}

/**
 * Reads text out of a PDF, page by page.
 *
 * The stored text keeps the document's structure for Segment to use: pages are separated by a form
 * feed (`\f`) on its own line, and each bookmark in a trustworthy outline becomes a Markdown heading on
 * the page it points at. Segment then splits by section and never lets a chunk cross a page, so every
 * chunk records its page. Set `ExtractorOptions.Pdf.PreserveStructure: false` for the old flat text.
 */
@RegisterClass(BaseContentExtractor, PDF_EXTRACTOR)
export class PdfExtractor extends BaseContentExtractor {
    public readonly Key = PDF_EXTRACTOR;
    public readonly SupportedFileTypes = ['pdf'];

    public async Extract(request: ExtractRequest): Promise<ExtractResult> {
        if (!preserveStructure(request)) {
            const flat = await ParsePdf(request.Content);
            return flat.Text.length === 0 ? { Blocks: [] } : { Blocks: [{ Text: flat.Text, ...(flat.Title ? { Title: flat.Title } : {}) }] };
        }
        const parsed = await ParsePdfPages(request.Content);
        const structured = BuildStructuredPdfText(parsed);
        if (structured.Text.length === 0) {
            // A scanned PDF has no text; an empty block would read as a successful extraction.
            return { Blocks: [] };
        }
        request.ReportProgress(
            `${structured.PageCount} page(s); outline ${structured.OutlineVerdict.toLowerCase()}, ${structured.HeadingCount} heading(s)`,
        );
        return { Blocks: [{ Text: structured.Text, ...(parsed.Title ? { Title: parsed.Title } : {}) }] };
    }
}

/**
 * Reads text out of a Word document (`.docx` via mammoth, binary `.doc` via OLE2 piece table).
 *
 * For `.docx`, Word's heading styles become Markdown headings so Segment can split by section.
 * Set `ExtractorOptions.Word.PreserveStructure: false` for raw text without headings.
 */
@RegisterClass(BaseContentExtractor, WORD_EXTRACTOR)
export class WordExtractor extends BaseContentExtractor {
    public readonly Key = WORD_EXTRACTOR;
    public readonly SupportedFileTypes = ['docx', 'doc'];

    public async Extract(request: ExtractRequest): Promise<ExtractResult> {
        const parsed = preserveStructure(request) ? await ParseWordToStructuredText(request.Content) : await ParseWord(request.Content);
        return { Blocks: parsed.Text.length > 0 ? [{ Text: parsed.Text }] : [] };
    }
}

/** Reads text out of a PowerPoint presentation (`.pptx` slides/notes and binary `.ppt`). */
@RegisterClass(BaseContentExtractor, PRESENTATION_EXTRACTOR)
export class PresentationExtractor extends BaseContentExtractor {
    public readonly Key = PRESENTATION_EXTRACTOR;
    public readonly SupportedFileTypes = ['pptx', 'ppt'];

    public async Extract(request: ExtractRequest): Promise<ExtractResult> {
        const parsed = await ParsePresentation(request.Content);
        return { Blocks: parsed.Text.length > 0 ? [{ Text: parsed.Text }] : [] };
    }
}

/** Reads a spreadsheet, one block per worksheet, since sheets are usually separate subjects. */
@RegisterClass(BaseContentExtractor, SPREADSHEET_EXTRACTOR)
export class SpreadsheetExtractor extends BaseContentExtractor {
    public readonly Key = SPREADSHEET_EXTRACTOR;
    // Not csv: ExcelJS's .xlsx reader rejects a CSV as "not a zip".
    public readonly SupportedFileTypes = ['xlsx', 'xlsm'];

    public async Extract(request: ExtractRequest): Promise<ExtractResult> {
        const blocks: ContentBlock[] = [];
        for (const sheet of await ParseSpreadsheet(request.Content)) {
            if (request.Signal.aborted) {
                throw new TransientStageError('spreadsheet extraction stopped before reading all worksheets');
            }
            const text = SheetsToText([sheet]);
            if (text.length === 0) {
                continue;
            }
            blocks.push({
                Text: text,
                // Sheet name as key, so a re-extraction matches each sheet to its existing record.
                Key: sheet.Name,
                Title: sheet.Name,
            });
        }
        return { Blocks: blocks };
    }
}
