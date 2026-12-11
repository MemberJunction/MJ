/**
 * @fileoverview Turns document bytes into text, for the Core Actions and the content pipeline.
 * Free of MJ dependencies, so it needs no provider or database.
 *
 * @module @memberjunction/document-parsing
 */

import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import { IsOle2Document, ParseLegacyDocBytes, ParsePresentationBytes } from './officeLegacy.js';

/** Text extracted from a document, with whatever the format could say about itself. */
export interface ParsedDocument {
    /** The text, trimmed. Empty when the document genuinely yielded none. */
    Text: string;
    /** A title the format carried in its own metadata. */
    Title?: string;
    /** How many pages, for formats that have them. */
    Pages?: number;
    /** The format's own metadata dictionary, passed through as stored. */
    Info?: Record<string, unknown>;
    /** The format version the parser reported. */
    Version?: string;
}

/** A document converted to HTML, with whatever the converter could not represent. */
export interface ParsedHtml {
    /** The HTML. */
    Html: string;
    /** Warnings the converter raised — an unsupported style, a dropped element. */
    Messages: readonly unknown[];
}

/** One worksheet of a spreadsheet. */
export interface ParsedSheet {
    /** The worksheet's name. */
    Name: string;
    /** Its rows, each a list of cell values in column order. */
    Rows: unknown[][];
}

/**
 * The bytes in the one shape pdf-parse 1.1.4 reads correctly everywhere: a plain `Uint8Array` that
 * owns its whole `ArrayBuffer`.
 *
 * pdf-parse hands its input to pdf.js 1.10, which copies it with `new input.constructor(input)` and
 * later reads the copy's entire underlying `ArrayBuffer`, ignoring its `byteOffset`. Copying a Node
 * `Buffer` can land in Node's shared allocation pool at a nonzero offset, so a `Buffer` input
 * misparses ("bad XRef entry", "Command token too long") depending on the PDF's size and the Node
 * version. A plain `Uint8Array` copies into its own buffer at offset 0.
 */
function toPdfParseInput(bytes: Uint8Array | Buffer): Buffer {
    const owned = new Uint8Array(bytes.byteLength);
    owned.set(bytes);
    return owned as Buffer;
}

/** Extract the text of a PDF. A scanned PDF returns empty text rather than throwing. */
export async function ParsePdf(bytes: Uint8Array | Buffer): Promise<ParsedDocument> {
    const parsed = await pdfParse(toPdfParseInput(bytes));
    const title = typeof parsed.info?.Title === 'string' ? parsed.info.Title.trim() : '';
    return {
        Text: parsed.text?.trim() ?? '',
        ...(title ? { Title: title } : {}),
        ...(typeof parsed.numpages === 'number' ? { Pages: parsed.numpages } : {}),
        ...(parsed.info ? { Info: parsed.info as Record<string, unknown> } : {}),
        ...(typeof parsed.version === 'string' ? { Version: parsed.version } : {}),
    };
}

/** Extract the raw text of a Word document (`.docx` via mammoth, or legacy binary `.doc` via OLE2 piece table). */
export async function ParseWord(bytes: Uint8Array | Buffer): Promise<ParsedDocument> {
    const buf = toBuffer(bytes);
    if (IsOle2Document(buf)) {
        return { Text: ParseLegacyDocBytes(buf) };
    }
    const result = await mammoth.extractRawText({ buffer: buf });
    return { Text: result.value?.trim() ?? '' };
}

/** Extract text (and slide count when available) from a PowerPoint presentation (`.pptx` or legacy `.ppt`). */
export async function ParsePresentation(bytes: Uint8Array | Buffer): Promise<ParsedDocument> {
    const parsed = ParsePresentationBytes(toBuffer(bytes));
    return {
        Text: parsed.Text,
        ...(parsed.Pages > 0 ? { Pages: parsed.Pages } : {}),
    };
}

/** Convert a Word document to HTML, keeping its structure. */
export async function ParseWordToHtml(bytes: Uint8Array | Buffer): Promise<ParsedHtml> {
    const result = await mammoth.convertToHtml({ buffer: toBuffer(bytes) });
    return { Html: result.value ?? '', Messages: result.messages ?? [] };
}

/** Read a spreadsheet as worksheets of rows. Use {@link SheetsToText} for flat text. */
export async function ParseSpreadsheet(bytes: Uint8Array | Buffer): Promise<ParsedSheet[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(toBuffer(bytes) as unknown as ExcelJS.Buffer);

    const sheets: ParsedSheet[] = [];
    workbook.eachSheet((worksheet) => {
        const rows: unknown[][] = [];
        worksheet.eachRow((row) => {
            const cells: unknown[] = [];
            row.eachCell((cell) => {
                cells.push(cell.value);
            });
            rows.push(cells);
        });
        sheets.push({ Name: worksheet.name, Rows: rows });
    });
    return sheets;
}

/** Render parsed sheets as tab-separated text, dropping empty cells and rows. */
export function SheetsToText(sheets: readonly ParsedSheet[]): string {
    return sheets
        .map((sheet) =>
            sheet.Rows.map((row) => row.map(cellToText).filter((c) => c.length > 0).join('\t'))
                .filter((line) => line.length > 0)
                .join('\n'),
        )
        .filter((text) => text.length > 0)
        .join('\n\n');
}

/** One cell as text, flattening the shapes ExcelJS uses for formulas and rich text. */
function cellToText(value: unknown): string {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'object') {
        const cell = value as { result?: unknown; text?: unknown; richText?: { text?: string }[] };
        // A formula cell carries its computed result; rich text carries its runs.
        if (cell.result !== undefined) {
            return cellToText(cell.result);
        }
        if (typeof cell.text === 'string') {
            return cell.text.trim();
        }
        if (Array.isArray(cell.richText)) {
            return cell.richText.map((r) => r.text ?? '').join('').trim();
        }
        if (value instanceof Date) {
            return value.toISOString();
        }
        return '';
    }
    return String(value).trim();
}

/**
 * The bytes as a Buffer that owns its memory. Not `Buffer.from(bytes)`: pdf.js reads the whole
 * underlying ArrayBuffer, so a slice of Node's shared pool fails with "bad XRef entry".
 */
function toBuffer(bytes: Uint8Array | Buffer): Buffer {
    if (Buffer.isBuffer(bytes) && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
        return bytes;
    }
    const owned = new Uint8Array(bytes.byteLength);
    owned.set(bytes);
    return Buffer.from(owned.buffer);
}
