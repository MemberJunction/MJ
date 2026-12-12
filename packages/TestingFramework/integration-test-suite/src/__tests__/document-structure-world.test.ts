/**
 * The CWRS world's document-structure fixtures stay consistent: the committed handbook PDF is exactly
 * what its spec builds, the outline is well formed, and every question points at a section the spec
 * has, on pages it covers, with the answer phrase printed there. No database: the live checks
 * (`document-structure.DS1`–`DS6`, IT237) run the same handbook through the real pipeline.
 */
import { describe, expect, it } from 'vitest';
import {
    BuildCwrsHandbookPdf,
    LoadCwrsHandbookSpec,
    LoadDocumentStructureQuestions,
    ReadCommittedCwrsHandbookPdf,
} from '../checks/document-structure-world';

const spec = LoadCwrsHandbookSpec();
const questions = LoadDocumentStructureQuestions();

/** Each outline entry's heading path, from the bookmark depths. */
function headingPaths(): Map<string, { Pages: number[] }> {
    const paths = new Map<string, { Pages: number[] }>();
    const stack: string[] = [];
    spec.Outline.forEach((entry, i) => {
        stack.length = entry.Depth - 1;
        stack.push(entry.Title);
        const next = spec.Outline.slice(i + 1).find((e) => e.Depth <= entry.Depth);
        const last = (next?.PageNumber ?? spec.Pages.length) - (next && next.PageNumber > entry.PageNumber ? 1 : 0);
        const pages = Array.from({ length: Math.max(last, entry.PageNumber) - entry.PageNumber + 1 }, (_, p) => entry.PageNumber + p);
        paths.set(stack.join(' > '), { Pages: pages });
    });
    return paths;
}

describe('CWRS handbook', () => {
    it('the committed PDF is exactly what the spec builds (regenerate it after editing the spec)', () => {
        const built = BuildCwrsHandbookPdf(spec);
        const committed = ReadCommittedCwrsHandbookPdf();
        expect(Buffer.from(committed).equals(Buffer.from(built))).toBe(true);
    });

    it('has a well-formed outline: pages in range, in order, nesting one level at a time', () => {
        let previous = { PageNumber: 1, Depth: 1 };
        for (const entry of spec.Outline) {
            expect(entry.PageNumber).toBeGreaterThanOrEqual(previous.PageNumber);
            expect(entry.PageNumber).toBeLessThanOrEqual(spec.Pages.length);
            expect(entry.Depth).toBeLessThanOrEqual(previous.Depth + 1);
            previous = entry;
        }
    });

    it('prints only ASCII, which the fixture PDF writer supports', () => {
        expect(spec.Pages.flat().every((line) => /^[\x20-\x7e]*$/.test(line))).toBe(true);
    });
});

describe('CWRS document-structure questions', () => {
    const paths = headingPaths();

    it.each(questions.Questions.map((q) => [q.ID, q] as const))('%s points at a real section, on its pages, holding the answer', (_id, q) => {
        const section = paths.get(q.ExpectedSectionPath);
        expect(section, `section '${q.ExpectedSectionPath}'`).toBeDefined();
        expect(q.ExpectedPages.every((p) => section!.Pages.includes(p))).toBe(true);
        const printed = q.ExpectedPages.map((p) => spec.Pages[p - 1].join(' ')).join(' ');
        expect(printed).toContain(q.AnswerContains);
    });

    it('has unique question IDs', () => {
        const ids = questions.Questions.map((q) => q.ID);
        expect(new Set(ids).size).toBe(ids.length);
    });
});
