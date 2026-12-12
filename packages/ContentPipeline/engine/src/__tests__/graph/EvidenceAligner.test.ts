import { describe, it, expect } from 'vitest';
import {
    AlignEvidenceQuote,
    IsEvidenceGrounded,
    MIN_FUZZY_EVIDENCE_TOKENS,
    NormalizeForEvidenceMatch,
    TokenizeForEvidenceMatch,
} from '../../graph/EvidenceAligner.js';

const SECTION = [
    '## Row-level security',
    '',
    'A role’s **read filter** applies only when *every* role the user holds on the entity is filtered.',
    'If any one role grants read without a filter, the user is exempt — row-level security fails open.',
].join('\n');

describe('AlignEvidenceQuote', () => {
    it('reports Exact with the character range when the quote occurs verbatim', () => {
        const quote = 'row-level security fails open';
        const result = AlignEvidenceQuote(quote, SECTION);
        expect(result.Status).toBe('Exact');
        expect(result.SourceText).toBe(quote);
        expect(SECTION.slice(result.StartOffset!, result.EndOffset!)).toBe(quote);
        expect(result.Coverage).toBe(1);
    });

    it('reports Normalized across case, curly quotes, dashes, markdown emphasis and whitespace', () => {
        const quote = "A role's read filter applies only when every role the user holds";
        const result = AlignEvidenceQuote(quote, SECTION);
        expect(result.Status).toBe('Normalized');
        // The returned passage is the original text, markup included, so offsets point into the stored chunk.
        expect(result.SourceText).toBe('A role’s **read filter** applies only when *every* role the user holds');
        expect(SECTION.slice(result.StartOffset!, result.EndOffset!)).toBe(result.SourceText);
    });

    it('reports Fuzzy when most words appear in order with light paraphrase', () => {
        const quote = 'if any role grants read access without a filter the user is exempt';
        const result = AlignEvidenceQuote(quote, SECTION);
        expect(result.Status).toBe('Fuzzy');
        expect(result.Coverage).toBeGreaterThanOrEqual(0.75);
        expect(result.SourceText).toContain('grants read without a filter');
        expect(SECTION.slice(result.StartOffset!, result.EndOffset!)).toBe(result.SourceText);
    });

    it('reports NotFound for a quote the section does not contain', () => {
        const result = AlignEvidenceQuote('Field-level security is enforced by the database engine itself', SECTION);
        expect(result.Status).toBe('NotFound');
        expect(result.Quote).toBe('Field-level security is enforced by the database engine itself');
        expect(result.SourceText).toBeNull();
        expect(result.StartOffset).toBeNull();
        expect(IsEvidenceGrounded(result)).toBe(false);
    });

    it('does not accept a fuzzy match whose matched words are scattered across the section', () => {
        // Every word occurs somewhere, but not in one compact span.
        const result = AlignEvidenceQuote('open grants entity filter role user security', SECTION);
        expect(result.Status).toBe('NotFound');
    });

    it('never fuzzy-matches a quote shorter than the minimum word count', () => {
        const short = 'role grants exempt';
        expect(TokenizeForEvidenceMatch(short).length).toBeLessThan(MIN_FUZZY_EVIDENCE_TOKENS);
        expect(AlignEvidenceQuote(short, SECTION).Status).toBe('NotFound');
    });

    it('reports NotProvided for a missing or trivially short quote', () => {
        expect(AlignEvidenceQuote(undefined, SECTION).Status).toBe('NotProvided');
        expect(AlignEvidenceQuote('   ', SECTION).Status).toBe('NotProvided');
        expect(AlignEvidenceQuote('a', SECTION).Status).toBe('NotProvided');
    });

    it('reports NotApplicable when there is no section text to check against', () => {
        const result = AlignEvidenceQuote('anything at all', '   ');
        expect(result.Status).toBe('NotApplicable');
        expect(result.Quote).toBe('anything at all');
    });

    it('returns the passage but no offsets when the text is not a single chunk', () => {
        const result = AlignEvidenceQuote('row-level security fails open', SECTION, false);
        expect(result.Status).toBe('Exact');
        expect(result.SourceText).toBe('row-level security fails open');
        expect(result.StartOffset).toBeNull();
        expect(result.EndOffset).toBeNull();
    });

    it('is deterministic', () => {
        const quote = 'if any role grants read access without a filter the user is exempt';
        expect(AlignEvidenceQuote(quote, SECTION)).toEqual(AlignEvidenceQuote(quote, SECTION));
    });

    it('stays fast on a long section with a long quote', () => {
        const longSection = Array.from({ length: 400 }, (_, i) => `sentence ${i} mentions governance policy rule ${i % 7}.`).join(' ');
        const quote = Array.from({ length: 60 }, (_, i) => `policy rule ${i % 7}`).join(' ');
        const started = Date.now();
        AlignEvidenceQuote(quote, longSection);
        expect(Date.now() - started).toBeLessThan(2000);
    });
});

describe('NormalizeForEvidenceMatch', () => {
    it('maps every normalized character back to an index in the original text', () => {
        const original = '  He said “Don’t” — **twice**.  ';
        const normalized = NormalizeForEvidenceMatch(original);
        expect(normalized.Text).toBe('he said "don\'t" - twice.');
        expect(normalized.OriginalIndex).toHaveLength(normalized.Text.length);
        expect(original[normalized.OriginalIndex[0]]).toBe('H');
    });
});
