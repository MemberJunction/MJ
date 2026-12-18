/**
 * @fileoverview Pure wire-format parsing helpers shared by document layout parser drivers.
 *
 * Handles:
 * - NVIDIA Nemotron Parse control-token prompts and raw token streams
 *   (`<x_...><y_...>text<x_...><y_...><class_...>`, v1.1/v1.2/2.0/3.5)
 * - NVIDIA NIM structured JSON block arrays (`[{ bbox: { xmin, ymin, xmax, ymax }, text, type }]`)
 * - Simple LaTeX tabular environments converted to Markdown tables
 * - Plain Markdown fallback splitting (headings / tables / lists / paragraphs)
 *
 * All scanners are strictly linear-time (`indexOf` / single-pass line walks) to avoid
 * polynomial backtracking (CodeQL `js/polynomial-redos`) on large OCR responses.
 *
 * @module @memberjunction/ai
 */

import {
    BoundingBoxFromCorners,
    DocumentBoundingBox,
    NormalizeDocumentElementClass,
    ParsedLayoutElement,
    ParsePageOptions,
} from './documentParser.types';

/**
 * Builds the NVIDIA Nemotron Parse 2.0 / 3.5 control-token prompt for vLLM / Transformers servers.
 */
export function BuildNemotronControlPrompt(options?: ParsePageOptions): string {
    const tokens: string[] = ['</s><s>'];
    if (options?.IncludeBoundingBoxes !== false) {
        tokens.push('<predict_bbox>');
    }
    if (options?.IncludeClasses !== false) {
        tokens.push('<predict_classes>');
    }
    tokens.push('<output_markdown>');
    tokens.push(options?.IncludeTextInPictures === true ? '<predict_text_in_pic>' : '<predict_no_text_in_pic>');
    return tokens.join('');
}

/**
 * Parses a Nemotron Parse raw token string such as:
 * `<x_0.1152><y_0.2586># Heading<x_0.8799><y_0.2797><class_Title>`
 *
 * Uses linear `indexOf` scanning (O(n)) so arbitrarily large page outputs parse deterministically.
 * Returns an empty array when the input does not contain Nemotron spatial/class tags.
 */
export function ParseNemotronTokenOutput(rawText: string): ParsedLayoutElement[] {
    if (!rawText || typeof rawText !== 'string') {
        return [];
    }
    const stripped = stripLeadingControlTokens(rawText);
    if (!stripped.includes('<x_') && !stripped.includes('<class_')) {
        return [];
    }

    const elements: ParsedLayoutElement[] = [];
    let cursor = 0;
    const len = stripped.length;

    while (cursor < len) {
        const startX = findCoordTag(stripped, cursor, '<x_');
        if (!startX) {
            break;
        }
        const startY = findCoordTag(stripped, startX.NextIndex, '<y_');
        if (!startY || startY.StartIndex - startX.NextIndex > 4) {
            cursor = startX.NextIndex;
            continue;
        }

        const contentStart = startY.NextIndex;
        const endX = findCoordTag(stripped, contentStart, '<x_');
        if (!endX) {
            break;
        }
        const endY = findCoordTag(stripped, endX.NextIndex, '<y_');
        if (!endY || endY.StartIndex - endX.NextIndex > 4) {
            cursor = endX.NextIndex;
            continue;
        }

        const rawContent = stripped.slice(contentStart, endX.StartIndex).trim();
        const classTag = findClassTagImmediatelyAfter(stripped, endY.NextIndex);
        const vendorClass = classTag ? classTag.Label : 'Text';
        const normalizedClass = NormalizeDocumentElementClass(vendorClass);
        const box = BoundingBoxFromCorners(startX.Value, startY.Value, endX.Value, endY.Value);

        const text = normalizedClass === 'Table'
            ? normalizeTableText(rawContent)
            : rawContent;

        elements.push({
            Class: normalizedClass,
            VendorClass: vendorClass,
            Text: text,
            ...(box ? { BoundingBox: box } : {}),
        });

        cursor = classTag ? classTag.NextIndex : endY.NextIndex;
    }

    return elements;
}

/**
 * Parses NIM structured JSON payloads into normalized {@link ParsedLayoutElement}s.
 *
 * Accepts:
 * - A top-level array of element objects: `[{ bbox, text, type }]`
 * - A nested envelope object containing `elements`, `blocks`, `data`, or `pages[0].elements`
 * - A JSON-encoded string representing any of the above (e.g. `tool_calls[0].function.arguments`)
 */
export function ParseNimJsonElements(payload: unknown): ParsedLayoutElement[] {
    const unwrapped = unwrapJsonPayload(payload);
    if (!unwrapped) {
        return [];
    }

    const rawItems = extractElementArray(unwrapped);
    if (!rawItems) {
        return [];
    }

    const elements: ParsedLayoutElement[] = [];
    for (const item of rawItems) {
        if (!isPlainObject(item)) {
            continue;
        }
        const vendorClass = readString(item['type']) ?? readString(item['class']) ?? readString(item['label']) ?? 'Text';
        const normalizedClass = NormalizeDocumentElementClass(vendorClass);
        const rawText = readString(item['text']) ?? readString(item['markdown']) ?? readString(item['content']) ?? '';
        const text = normalizedClass === 'Table' ? normalizeTableText(rawText) : rawText.trim();
        const box = extractBoundingBox(item['bbox'] ?? item['bounding_box'] ?? item['box']);

        elements.push({
            Class: normalizedClass,
            VendorClass: vendorClass,
            Text: text,
            ...(box ? { BoundingBox: box } : {}),
        });
    }

    return elements;
}

/**
 * Parses plain Markdown text (from vision LLMs or `markdown_no_bbox` mode) into coarse
 * {@link ParsedLayoutElement}s without bounding boxes so downstream section splitting and table
 * preservation still work uniformly across local and hosted drivers.
 */
export function ParseMarkdownToLayoutElements(markdown: string, vendorClassLabel = 'Markdown'): ParsedLayoutElement[] {
    if (!markdown || typeof markdown !== 'string') {
        return [];
    }
    const cleaned = stripMarkdownCodeFence(markdown).trim();
    if (cleaned.length === 0) {
        return [];
    }

    const lines = cleaned.split(/\r?\n/);
    const elements: ParsedLayoutElement[] = [];
    let sawHeading = false;
    let i = 0;

    while (i < lines.length) {
        const trimmed = lines[i].trim();
        if (trimmed.length === 0) {
            i++;
            continue;
        }

        // Heading line (`# ...` .. `###### ...`)
        const headingLevel = countLeadingHashes(trimmed);
        if (headingLevel > 0) {
            const cls = headingLevel === 1 && !sawHeading ? 'Title' : 'SectionHeader';
            sawHeading = true;
            elements.push({ Class: cls, VendorClass: vendorClassLabel, Text: trimmed });
            i++;
            continue;
        }

        // Markdown table block (consecutive pipe-delimited lines with separator row)
        if (trimmed.startsWith('|') && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1].trim())) {
            const tableLines: string[] = [];
            while (i < lines.length && lines[i].trim().startsWith('|')) {
                tableLines.push(lines[i].trim());
                i++;
            }
            elements.push({ Class: 'Table', VendorClass: vendorClassLabel, Text: tableLines.join('\n') });
            continue;
        }

        // List item(s)
        if (isListLine(trimmed)) {
            const listLines: string[] = [];
            while (i < lines.length && isListLine(lines[i].trim())) {
                listLines.push(lines[i].trim());
                i++;
            }
            elements.push({ Class: 'ListItem', VendorClass: vendorClassLabel, Text: listLines.join('\n') });
            continue;
        }

        // Paragraph lines until blank line or next structural block
        const paraLines: string[] = [];
        while (i < lines.length) {
            const current = lines[i].trim();
            if (current.length === 0 || countLeadingHashes(current) > 0 || isListLine(current)) {
                break;
            }
            if (current.startsWith('|') && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1].trim())) {
                break;
            }
            paraLines.push(lines[i]);
            i++;
        }
        const paraText = paraLines.join('\n').trim();
        if (paraText.length > 0) {
            elements.push({ Class: 'Text', VendorClass: vendorClassLabel, Text: paraText });
        }
    }

    return elements;
}

/**
 * Converts a simple LaTeX `\begin{tabular}...\end{tabular}` block (emitted by Nemotron Parse v1.x
 * and some NIM configurations) into a GFM Markdown table. Returns the original string unchanged if
 * it contains complex spans (`\multicolumn`, `\multirow`) or cannot be parsed cleanly.
 */
export function ConvertSimpleLatexTableToMarkdown(text: string): string {
    const startToken = '\\begin{tabular}';
    const endToken = '\\end{tabular}';
    const startIdx = text.indexOf(startToken);
    const endIdx = text.indexOf(endToken);
    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
        return text.trim();
    }
    if (text.includes('\\multicolumn') || text.includes('\\multirow')) {
        return text.trim();
    }

    // Skip the column-spec `{...}` argument right after `\begin{tabular}`, respecting nested braces like `p{2cm}`.
    let bodyStart = startIdx + startToken.length;
    while (bodyStart < endIdx && (text[bodyStart] === ' ' || text[bodyStart] === '\t')) {
        bodyStart++;
    }
    if (text[bodyStart] === '{') {
        let depth = 0;
        let pos = bodyStart;
        let closed = false;
        while (pos < endIdx) {
            if (text[pos] === '{') {
                depth++;
            } else if (text[pos] === '}') {
                depth--;
                if (depth === 0) {
                    bodyStart = pos + 1;
                    closed = true;
                    break;
                }
            }
            pos++;
        }
        if (!closed) {
            return text.trim();
        }
    }

    const body = text.slice(bodyStart, endIdx);
    const rawRows = body.split('\\\\');
    const rows: string[][] = [];

    for (const rawRow of rawRows) {
        const cleanedRow = rawRow
            .replace(/\\hline/g, '')
            .replace(/\\toprule/g, '')
            .replace(/\\midrule/g, '')
            .replace(/\\bottomrule/g, '')
            .trim();
        if (cleanedRow.length === 0) {
            continue;
        }
        const cells = cleanedRow.split('&').map((cell) => cleanLatexCell(cell));
        if (cells.some((c) => c.length > 0)) {
            rows.push(cells);
        }
    }

    if (rows.length === 0) {
        return text.trim();
    }

    const colCount = Math.max(...rows.map((r) => r.length));
    const padRow = (cells: string[]): string => {
        const padded = Array.from({ length: colCount }, (_, idx) => (cells[idx] ?? '').replace(/\|/g, '\\|'));
        return `| ${padded.join(' | ')} |`;
    };

    const header = padRow(rows[0]);
    const separator = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
    const bodyRows = rows.slice(1).map(padRow);
    const tableMarkdown = [header, separator, ...bodyRows].join('\n');

    const before = text.slice(0, startIdx).trim();
    const after = text.slice(endIdx + endToken.length).trim();
    return [before, tableMarkdown, after].filter((part) => part.length > 0).join('\n\n');
}

function normalizeTableText(raw: string): string {
    const trimmed = raw.trim();
    if (trimmed.includes('\\begin{tabular}')) {
        return ConvertSimpleLatexTableToMarkdown(trimmed);
    }
    return trimmed;
}

function cleanLatexCell(cell: string): string {
    return cell
        .replace(/\\textbf\{([^}]*)\}/g, '**$1**')
        .replace(/\\textit\{([^}]*)\}/g, '*$1*')
        .replace(/\\\$/g, '$')
        .replace(/\\%/g, '%')
        .replace(/\\&/g, '&')
        .replace(/\\_/g, '_')
        .trim();
}

function stripLeadingControlTokens(text: string): string {
    let result = text;
    const controlPrefixes = [
        '</s>',
        '<s>',
        '<predict_bbox>',
        '<predict_classes>',
        '<output_markdown>',
        '<output_no_text>',
        '<predict_text_in_pic>',
        '<predict_no_text_in_pic>',
    ];
    let changed = true;
    while (changed) {
        changed = false;
        result = result.trimStart();
        for (const prefix of controlPrefixes) {
            if (result.startsWith(prefix)) {
                result = result.slice(prefix.length);
                changed = true;
            }
        }
    }
    return result;
}

interface CoordTagMatch {
    StartIndex: number;
    NextIndex: number;
    Value: number;
}

function findCoordTag(text: string, from: number, prefix: '<x_' | '<y_'): CoordTagMatch | null {
    let pos = from;
    while (pos < text.length) {
        const start = text.indexOf(prefix, pos);
        if (start === -1) {
            return null;
        }
        const close = text.indexOf('>', start + prefix.length);
        if (close === -1) {
            return null;
        }
        const numStr = text.slice(start + prefix.length, close).trim();
        const num = Number(numStr);
        if (numStr.length > 0 && Number.isFinite(num)) {
            return { StartIndex: start, NextIndex: close + 1, Value: num };
        }
        pos = start + prefix.length;
    }
    return null;
}

function findClassTagImmediatelyAfter(text: string, from: number): { Label: string; NextIndex: number } | null {
    let pos = from;
    while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t' || text[pos] === '\n' || text[pos] === '\r')) {
        pos++;
    }
    if (!text.startsWith('<class_', pos)) {
        return null;
    }
    const close = text.indexOf('>', pos + '<class_'.length);
    if (close === -1) {
        return null;
    }
    const label = text.slice(pos + '<class_'.length, close).trim();
    return { Label: label || 'Text', NextIndex: close + 1 };
}

function unwrapJsonPayload(payload: unknown): unknown {
    if (typeof payload === 'string') {
        const trimmed = payload.trim();
        if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
            return null;
        }
        try {
            return JSON.parse(trimmed);
        } catch {
            return null;
        }
    }
    return payload;
}

function extractElementArray(value: unknown): unknown[] | null {
    if (Array.isArray(value)) {
        // NIM sometimes wraps single-page tool output as `[[{ bbox, text, type }, ...]]`
        if (value.length > 0 && Array.isArray(value[0])) {
            return value.flat();
        }
        return value;
    }
    if (!isPlainObject(value)) {
        return null;
    }
    for (const key of ['elements', 'blocks', 'items', 'data', 'results']) {
        const candidate = value[key];
        if (Array.isArray(candidate)) {
            return extractElementArray(candidate);
        }
    }
    if (Array.isArray(value['pages']) && value['pages'].length > 0) {
        const firstPage = value['pages'][0];
        if (isPlainObject(firstPage)) {
            return extractElementArray(firstPage);
        }
    }
    return null;
}

function extractBoundingBox(raw: unknown): DocumentBoundingBox | undefined {
    if (Array.isArray(raw) && raw.length === 4 && raw.every((n) => typeof n === 'number')) {
        return BoundingBoxFromCorners(raw[0], raw[1], raw[2], raw[3]);
    }
    if (!isPlainObject(raw)) {
        return undefined;
    }
    const xmin = readNumber(raw['xmin']) ?? readNumber(raw['x1']) ?? readNumber(raw['left']);
    const ymin = readNumber(raw['ymin']) ?? readNumber(raw['y1']) ?? readNumber(raw['top']);
    const xmax = readNumber(raw['xmax']) ?? readNumber(raw['x2']) ?? readNumber(raw['right']);
    const ymax = readNumber(raw['ymax']) ?? readNumber(raw['y2']) ?? readNumber(raw['bottom']);
    if (xmin !== undefined && ymin !== undefined && xmax !== undefined && ymax !== undefined) {
        return BoundingBoxFromCorners(xmin, ymin, xmax, ymax);
    }
    const x = readNumber(raw['x']) ?? readNumber(raw['X']);
    const y = readNumber(raw['y']) ?? readNumber(raw['Y']);
    const w = readNumber(raw['width']) ?? readNumber(raw['Width']);
    const h = readNumber(raw['height']) ?? readNumber(raw['Height']);
    if (x !== undefined && y !== undefined && w !== undefined && h !== undefined) {
        return BoundingBoxFromCorners(x, y, x + w, y + h);
    }
    return undefined;
}

function stripMarkdownCodeFence(text: string): string {
    const trimmed = text.trim();
    if (!trimmed.startsWith('```')) {
        return trimmed;
    }
    const lines = trimmed.split(/\r?\n/);
    if (lines.length < 2) {
        return trimmed;
    }
    // Only unwrap when the entire response is a single outer fenced block:
    // final line must be a standalone closing ``` fence and no interior line may contain a fence.
    if (lines[lines.length - 1].trim() !== '```') {
        return trimmed;
    }
    for (let i = 1; i < lines.length - 1; i++) {
        if (lines[i].trim().startsWith('```')) {
            return trimmed;
        }
    }
    return lines.slice(1, -1).join('\n').trim();
}

function countLeadingHashes(line: string): number {
    let count = 0;
    while (count < line.length && count < 6 && line[count] === '#') {
        count++;
    }
    if (count > 0 && count < line.length && line[count] === ' ') {
        return count;
    }
    return 0;
}

function isMarkdownTableSeparator(line: string): boolean {
    if (!line.startsWith('|')) {
        return false;
    }
    const inner = line.replace(/[|\s:-]/g, '');
    return inner.length === 0 && line.includes('-');
}

function isListLine(line: string): boolean {
    if (line.startsWith('- ') || line.startsWith('* ') || line.startsWith('+ ')) {
        return true;
    }
    let idx = 0;
    while (idx < line.length && line[idx] >= '0' && line[idx] <= '9') {
        idx++;
    }
    return idx > 0 && idx + 1 < line.length && (line[idx] === '.' || line[idx] === ')') && line[idx + 1] === ' ';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
