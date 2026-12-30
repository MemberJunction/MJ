import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RenderDiagramSvg, ValidateDiagramSpec, type MJDiagramCard, type MJDiagramEdge, type MJDiagramNode } from '../index.js';

interface DiagramFixture {
    nodes?: MJDiagramNode[];
    participants?: MJDiagramNode[];
    edges?: MJDiagramEdge[];
    messages?: MJDiagramEdge[];
    flows?: MJDiagramEdge[];
    cards: MJDiagramCard[];
}

// Exercise the shipped synthetic examples with XML-sensitive Claire/ICF copy.
// Pin the complete normalized result too, including fields invisible in SVG.
describe.each([
    ['workflow', 'renewal', '2a22d4a45fe70cf1db02f1138c0172b046b72b8e5c823635e79d51a20d480214'],
    ['lifecycle', 'dues', '84a447d12fa6fe510cbdf302039cb0113c39faa130d7fae4897fbbd3397290d7'],
    ['sequence', 'abstract', '01b5ca733b996557512795daf6f01e315809d1f8b456337171a714ffed126947'],
    ['dataflow', 'credits', '83de9a7a975f135f87993d5101b35920770343a9f750025467753a0396756d8b'],
])('%s headless compatibility', (kind, fixture, digest) => {
    const source = new URL(`./fixtures/${fixture}.${kind}.json`, import.meta.url);
    const input: DiagramFixture = JSON.parse(readFileSync(source, 'utf8'));
    const field = kind === 'sequence' ? 'messages' : kind === 'dataflow' ? 'flows' : 'edges';
    const nodes = input.participants ?? input.nodes!;
    nodes[0]!.label = 'ICF "Bar" & <Cafe>';
    input[field]![0]!.label = 'Order "A" & <B>';
    input.cards[0]!.title = 'Check "ID" & <Pass>';
    const result = ValidateDiagramSpec({
        ...input,
        title: 'Claire "ICF" & <Coffee>',
        subtitle: 'Claire Dubois & ICF <Coffee> “2026”',
    });

    it('escapes quoted text in SVG attributes', () => {
        if (result.Valid === false) throw new Error(JSON.stringify(result.Diagnostics));
        const svg = RenderDiagramSvg(result.Spec);
        expect(svg).toContain('aria-label="Claire &quot;ICF&quot; &amp; &lt;Coffee&gt;"');
        expect(svg).toContain('data-label="ICF &quot;Bar&quot; &amp; &lt;Cafe&gt;"');
        expect(svg).toContain('Order &quot;A&quot; &amp; &lt;B&gt;"');
        expect(svg).toContain('aria-label="Check &quot;ID&quot; &amp; &lt;Pass&gt;"');
    });

    it('preserves normalization and diagnostics', () => {
        expect(result).toMatchObject({ Valid: true, Spec: { kind }, Warnings: [] });
        expect(createHash('sha256').update(JSON.stringify(result)).digest('hex')).toBe(digest);
    });

    it('reports dangling destinations using the original wire field', () => {
        const edges = structuredClone(input[field]!);
        edges[0]!.to = 'missing';
        const invalid = ValidateDiagramSpec({ ...input, [field]: edges });
        expect(invalid).toMatchObject({
            Valid: false,
            Diagnostics: [{ Code: 'UNKNOWN_EDGE_TO', Severity: 'error', Path: field + '[0].to' }],
        });
    });

    it.each(['default', 'custom'])('preserves every UTF-8 byte with the %s prefix', variant => {
        if (result.Valid === false) throw new Error(JSON.stringify(result.Diagnostics));
        const svg = variant === 'default' ? RenderDiagramSvg(result.Spec) : RenderDiagramSvg(result.Spec, 'icf-claire');
        const golden = new URL(`./goldens/diagram-${kind}-${variant}.svg`, import.meta.url);
        expect(Buffer.from(svg, 'utf8').equals(readFileSync(golden))).toBe(true);
    });
});
