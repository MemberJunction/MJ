import { describe, expect, it } from 'vitest';
import { HtmlToStructuredText } from '../index.js';

describe('HtmlToStructuredText', () => {
    it('turns headings into Markdown lines and paragraphs into blank-line separated text', () => {
        const result = HtmlToStructuredText('<h1>Intake</h1><p>Every animal is weighed.</p><h2>Triage</h2><p>Stabilize first.</p>');
        expect(result.HeadingCount).toBe(2);
        expect(result.Text).toBe('# Intake\n\nEvery animal is weighed.\n\n## Triage\n\nStabilize first.');
    });

    it('renders list items as dash lines and strips inline formatting', () => {
        const result = HtmlToStructuredText('<ul><li><strong>Gloves</strong> on</li><li>Mask</li></ul>');
        expect(result.Text).toBe('- Gloves on\n- Mask');
    });

    it('decodes named and numeric entities', () => {
        expect(HtmlToStructuredText('<p>Fish &amp; chips &#8212; &lt;fresh&gt; &#x2019;</p>').Text).toBe('Fish & chips — <fresh> ’');
    });

    it('keeps inline formatting inside a heading out of the heading text', () => {
        expect(HtmlToStructuredText('<h3>Release <em>criteria</em></h3>').Text).toBe('### Release criteria');
    });

    it('escapes paragraph text that begins with # so it is not read as a heading', () => {
        expect(HtmlToStructuredText('<p>#1 priority is safety</p>').Text).toBe('\\#1 priority is safety');
    });

    it('separates table cells with tabs and rows with blank lines', () => {
        expect(HtmlToStructuredText('<table><tr><td>Species</td><td>Days</td></tr><tr><td>Otter</td><td>30</td></tr></table>').Text)
            .toBe('Species\tDays\n\nOtter\t30');
    });

    it('drops script and style blocks completely', () => {
        const result = HtmlToStructuredText('<style>p { color: red; }</style><p>Keep</p><script>alert("x")</script><p>This</p>');
        expect(result.Text).toBe('Keep\n\nThis');
    });

    it('handles repeated style fragments in linear time without backtracking', () => {
        const unclosed = '<style'.repeat(10_000) + 'unclosed';
        expect(HtmlToStructuredText(unclosed).Text).toBe('');
        const closed = '<style'.repeat(10_000) + '></style><p>Safe text</p>';
        expect(HtmlToStructuredText(closed).Text).toBe('Safe text');
    });

    it('does not reconstruct a script tag from nested tag fragments', () => {
        const result = HtmlToStructuredText('<scr<script>alert(1)</script>ipt>');
        expect(result.Text.toLowerCase()).not.toContain('<script');
    });
});
