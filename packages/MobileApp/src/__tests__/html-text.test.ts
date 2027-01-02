import { describe, expect, it } from 'vitest';
import { ExtractHumanReadablePreview } from '../artifacts/parsers/artifact-preview';
import { LooksLikeMermaidDiagram, ParseMermaidText } from '../artifacts/parsers/diagram-parser';
import { ParseRichDocumentArtifact } from '../artifacts/parsers/rich-document-parser';

describe('native artifact text extraction', () => {
    it('decodes exactly one layer of entities in previews and rich documents', () => {
        const html = '<p>&amp;lt; &amp;gt; &amp;#39; &amp;quot; &LT;x&gt;&nbsp;&quot;&#39;&#x27; &other;</p>';
        const expected = `&lt; &gt; &#39; &quot; <x> "'' &other;`;
        expect(ExtractHumanReadablePreview(html)).toBe(expected);
        expect(ParseRichDocumentArtifact({ report: { html } })?.PlainText).toBe(expected);
    });

    it('skips raw text and quoted attributes while preserving each format’s separators', () => {
        const html = '<div title="a > b">One<b>two</b><br/>Three</div><SCRIPT>if (a < b) f()</script >' +
            '<style media="screen">hidden</STYLE><p>Four</p>';
        expect(ExtractHumanReadablePreview(html)).toBe('One two · Three · Four');
        expect(ParseRichDocumentArtifact({ report: { html } })?.PlainText).toBe('Onetwo\nThreeFour');
    });

    it('keeps Mermaid arrows and labels outside both kinds of comment', () => {
        const source = '<!-- hidden\nX -->\nflowchart LR\nA -- Yes --> B <!-- ignore --!> -.->|No| C --- D';
        expect(LooksLikeMermaidDiagram(source)).toBe(true);
        const diagram = ParseMermaidText(source);
        expect(diagram?.Nodes.map(node => node.ID)).toEqual(['A', 'B', 'C', 'D']);
        expect(diagram?.Edges).toMatchObject([
            { Label: 'Yes', Directed: true },
            { Label: 'No', Dashed: true },
            { Directed: false },
        ]);
    });

    it('ignores unterminated comments and script bodies', () => {
        expect(ExtractHumanReadablePreview('<p>Start</p><script>hidden')).toBe('Start');
        expect(ParseMermaidText('graph TD\nA --> B\n<!-- C ==> D')?.Edges).toHaveLength(1);
    });
});
