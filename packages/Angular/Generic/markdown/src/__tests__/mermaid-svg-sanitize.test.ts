import { describe, it, expect, vi, afterEach } from 'vitest';

const mermaidMock = vi.hoisted(() => ({
    initialize: vi.fn(),
    render: vi.fn(),
}));

vi.mock('mermaid', () => ({ default: mermaidMock }));

import { MarkdownService } from '../lib/services/markdown.service';

describe('MarkdownService.renderMermaid — strict config and SVG sanitization', () => {
    afterEach(() => {
        document.body.innerHTML = '';
        vi.clearAllMocks();
    });

    it('configures mermaid strictly, keeps SVG text labels, and strips active content from the SVG', async () => {
        mermaidMock.render.mockResolvedValue({
            svg:
                '<svg viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg">' +
                '<g class="node"><rect width="80" height="30" onload="alert(1)"/>' +
                '<text x="40" y="20">Quarterly Revenue</text></g>' +
                '<a href="javascript:alert(4)"><text>Link</text></a>' +
                '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><script>alert(2)</script>UnsafeHtml</div></foreignObject>' +
                '<script>alert(3)</script>' +
                '</svg>',
        });
        const service = new MarkdownService();
        const container = document.createElement('div');
        container.innerHTML = '<pre><code class="language-mermaid">flowchart TD\nA[Start] --> B[End]</code></pre>';
        document.body.appendChild(container);

        const rendered = await service.renderMermaid(container);

        expect(rendered).toBe(true);
        expect(mermaidMock.initialize).toHaveBeenCalledWith(
            expect.objectContaining({
                securityLevel: 'strict',
                htmlLabels: false,
                flowchart: { htmlLabels: false },
            }),
        );
        const renderedSvg = container.querySelector('.mermaid-diagram svg');
        expect(renderedSvg).not.toBeNull();
        expect(renderedSvg?.textContent).toContain('Quarterly Revenue');
        expect(container.querySelector('script')).toBeNull();
        expect(container.querySelector('foreignObject')).toBeNull();
        expect(renderedSvg?.querySelector('rect')?.hasAttribute('onload')).toBe(false);
        expect(container.innerHTML).not.toContain('javascript:');
    });
});
