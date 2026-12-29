/**
 * @fileoverview A tiny, dependency-free PDF writer for test fixtures: text pages and, optionally, a
 * bookmark outline. The output is a valid PDF 1.4 file with a correct cross-reference table, small
 * enough to build inside a test, so no binary fixture has to be committed.
 *
 * Text is drawn in Helvetica, one line per baseline, so a text extractor returns each line on its
 * own line. Only printable ASCII is supported; anything else is replaced with `?`.
 */

/** One bookmark in a fixture PDF's outline. */
export interface FixturePdfBookmark {
    /** The bookmark's title. */
    Title: string;
    /** The one-based page it points at. */
    PageNumber: number;
    /** One-based nesting depth. Each entry's depth may be at most one deeper than the entry before it. */
    Depth: number;
}

/** What to put in a fixture PDF. */
export interface FixturePdfSpec {
    /** Each page as its lines of text, top to bottom. An empty array is a blank page. */
    Pages: ReadonlyArray<ReadonlyArray<string>>;
    /** The bookmark outline, in document order. Omit for a PDF with no outline. */
    Outline?: ReadonlyArray<FixturePdfBookmark>;
    /** A title for the document's info dictionary. */
    Title?: string;
}

/** Page height in points (US Letter). */
const PAGE_HEIGHT = 792; // US Letter height, 11in × 72pt
/** Baseline of the first text line, in points from the bottom. */
const FIRST_BASELINE = 740; // One inch-ish below the top edge
/** Distance between baselines, in points. */
const LINE_HEIGHT = 16; // 12pt text with leading

/** Build a fixture PDF. Object numbers are assigned in order, so the output is deterministic. */
export function BuildFixturePdf(spec: FixturePdfSpec): Uint8Array {
    const objects: string[] = [];
    const add = (body: string): number => {
        objects.push(body);
        return objects.length;
    };
    const reserve = (): number => add('');

    const catalogId = reserve();
    const pagesId = reserve();
    const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    const pageIds = spec.Pages.map((lines) => addPage(add, reserve, objects, lines, pagesId, fontId));
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

    const outlinesId = spec.Outline && spec.Outline.length > 0 ? addOutline(add, reserve, objects, spec.Outline, pageIds) : null;
    objects[catalogId - 1] = outlinesId
        ? `<< /Type /Catalog /Pages ${pagesId} 0 R /Outlines ${outlinesId} 0 R /PageMode /UseOutlines >>`
        : `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    const infoId = spec.Title ? add(`<< /Title (${pdfString(spec.Title)}) >>`) : null;
    return serialize(objects, catalogId, infoId);
}

/** Add one page and its content stream; returns the page's object number. */
function addPage(
    add: (body: string) => number,
    reserve: () => number,
    objects: string[],
    lines: ReadonlyArray<string>,
    pagesId: number,
    fontId: number,
): number {
    const pageId = reserve();
    const stream = lines
        .map((line, i) => `BT /F1 12 Tf 72 ${FIRST_BASELINE - i * LINE_HEIGHT} Td (${pdfString(line)}) Tj ET`)
        .join('\n');
    const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objects[pageId - 1] =
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 ${PAGE_HEIGHT}] ` +
        `/Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    return pageId;
}

/** A node of the outline tree while it is being built. */
interface OutlineNode {
    Bookmark: FixturePdfBookmark | null;
    Id: number;
    Children: OutlineNode[];
    Parent: OutlineNode | null;
}

/** Add the outline tree; returns the root `/Outlines` object number. */
function addOutline(
    add: (body: string) => number,
    reserve: () => number,
    objects: string[],
    outline: ReadonlyArray<FixturePdfBookmark>,
    pageIds: readonly number[],
): number {
    const root: OutlineNode = { Bookmark: null, Id: reserve(), Children: [], Parent: null };
    const stack: OutlineNode[] = [root];
    for (const bookmark of outline) {
        while (stack.length > bookmark.Depth) {
            stack.pop();
        }
        const parent = stack[stack.length - 1];
        const node: OutlineNode = { Bookmark: bookmark, Id: reserve(), Children: [], Parent: parent };
        parent.Children.push(node);
        stack.push(node);
    }
    writeOutlineNode(objects, root, pageIds);
    return root.Id;
}

/** Write one outline node (and, recursively, its children) into its reserved object slot. */
function writeOutlineNode(objects: string[], node: OutlineNode, pageIds: readonly number[]): void {
    const parts: string[] = [];
    if (node.Bookmark) {
        const pageId = pageIds[node.Bookmark.PageNumber - 1];
        parts.push(`/Title (${pdfString(node.Bookmark.Title)})`, `/Parent ${node.Parent?.Id ?? 0} 0 R`);
        parts.push(`/Dest [${pageId} 0 R /XYZ 0 ${PAGE_HEIGHT} 0]`);
        const siblings = node.Parent?.Children ?? [];
        const index = siblings.indexOf(node);
        if (index > 0) parts.push(`/Prev ${siblings[index - 1].Id} 0 R`);
        if (index < siblings.length - 1) parts.push(`/Next ${siblings[index + 1].Id} 0 R`);
    } else {
        parts.push('/Type /Outlines');
    }
    if (node.Children.length > 0) {
        parts.push(`/First ${node.Children[0].Id} 0 R`, `/Last ${node.Children[node.Children.length - 1].Id} 0 R`);
        parts.push(`/Count ${node.Children.length}`);
    }
    objects[node.Id - 1] = `<< ${parts.join(' ')} >>`;
    for (const child of node.Children) {
        writeOutlineNode(objects, child, pageIds);
    }
}

/** Serialize the objects with a cross-reference table and trailer. */
function serialize(objects: readonly string[], rootId: number, infoId: number | null): Uint8Array {
    let body = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((obj, i) => {
        offsets.push(body.length);
        body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    });
    const xrefAt = body.length;
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    const info = infoId ? ` /Info ${infoId} 0 R` : '';
    body += `trailer\n<< /Size ${objects.length + 1} /Root ${rootId} 0 R${info} >>\nstartxref\n${xrefAt}\n%%EOF\n`;
    return new TextEncoder().encode(body);
}

/** Escape text for a PDF literal string; non-ASCII becomes `?` so byte offsets stay correct. */
function pdfString(text: string): string {
    return text.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
}
