import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RenderDiagramSvg, ValidateDiagramSpec, type MJDiagramEdge } from '../index.js';

// Exercise the shipped synthetic examples with XML-sensitive Claire/ICF copy.
// Pin the complete normalized result too, including fields invisible in SVG.
describe.each([
    ['workflow', 'renewal', 'a6d88f494a645f7233883868748124b4eea9881cf1cc33f8c6fcbc3117780ebc'],
    ['lifecycle', 'dues', 'd69ce4768fa710979fd4caa52daaee06569aa720c020becf7458655d9b093306'],
    ['sequence', 'abstract', 'f78149913d583cdc83b5ab8ecc7b161cbb302abfed506e947a5bb21d4ad5bf9a'],
    ['dataflow', 'credits', '65e620b00d6989f2ab99f6ca5daeb4462f35b62eab9dd9cadebf270e613a32ea'],
])('%s headless compatibility', (kind, fixture, digest) => {
    const source = new URL(`./fixtures/${fixture}.${kind}.json`, import.meta.url);
    const input: Partial<Record<'edges' | 'flows' | 'messages', MJDiagramEdge[]>> = JSON.parse(readFileSync(source, 'utf8'));
    const result = ValidateDiagramSpec({ ...input, subtitle: 'Claire Dubois & ICF <Coffee> “2026”' });

    it('preserves normalization and diagnostics', () => {
        expect(result).toMatchObject({ Valid: true, Spec: { kind }, Warnings: [] });
        expect(createHash('sha256').update(JSON.stringify(result)).digest('hex')).toBe(digest);
    });

    it('reports dangling destinations using the original wire field', () => {
        const field = kind === 'sequence' ? 'messages' : kind === 'dataflow' ? 'flows' : 'edges';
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
