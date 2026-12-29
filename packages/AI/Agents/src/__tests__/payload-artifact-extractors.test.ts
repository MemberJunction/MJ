import { describe, expect, it } from 'vitest';
import {
    CHART_ARTIFACT_TYPE_ID,
    ExtractPayloadEChartsSpec,
    ExtractPayloadSvg,
    ResolvePayloadArtifactTypeID,
    SVG_IMAGE_ARTIFACT_TYPE_ID,
    SerializePayloadForArtifactType,
} from '../payload-artifact-extractors';

const RESEARCH_TYPE_ID = 'research-type';
const JSON_TYPE_ID = 'json-type';
const AGENT_DEFAULT_TYPE_ID = 'agent-default-type';

const BAR_OPTION = { xAxis: { type: 'category', data: ['A'] }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: [1] }] };

function resolve(payload: Record<string, unknown>, options: { agentDefault?: string; hasReportHtml?: boolean } = {}): string {
    return ResolvePayloadArtifactTypeID(payload, undefined, options.agentDefault, options.hasReportHtml ?? false, RESEARCH_TYPE_ID, JSON_TYPE_ID);
}

describe('payload chart detection', () => {
    it.each([
        ['a text series', { title: 'TV catalogue', series: 'Breaking Bad' }],
        ['a list of numbers', { title: 'Q4', metrics: { series: [1, 2, 3] } }],
        ['records whose type is not a chart type', { series: [{ type: 'drama', name: 'Breaking Bad' }] }],
    ])('does not read %s as a chart', (_label, payload) => {
        expect(ExtractPayloadEChartsSpec(payload)).toBeNull();
        expect(resolve(payload)).toBe(JSON_TYPE_ID);
    });

    it('keeps a research report that also holds a chart', () => {
        const payload = { report: { html: '<h1>Long report</h1>' }, chart: { engine: 'echarts', option: BAR_OPTION } };

        expect(resolve(payload, { hasReportHtml: true })).toBe(RESEARCH_TYPE_ID);
    });

    it("keeps the agent's default type when a chart is one part of its payload", () => {
        const payload = { findings: [{ text: 'Sales rose' }], visuals: { chartOption: BAR_OPTION } };

        expect(resolve(payload, { agentDefault: AGENT_DEFAULT_TYPE_ID })).toBe(AGENT_DEFAULT_TYPE_ID);
    });

    it('stores a payload with other content next to the chart as JSON when the agent has no default type', () => {
        const type = resolve({ findings: [{ text: 'Sales rose' }], chart: { engine: 'echarts', option: BAR_OPTION } });

        expect(type).toBe(JSON_TYPE_ID);
        expect(type).not.toBe(CHART_ARTIFACT_TYPE_ID);
    });
});

describe('payload SVG detection', () => {
    it.each([
        [
            'other report fields alongside a chartSvg field',
            { findings: [{ text: 'Sales rose' }], recommendation: 'Expand Q4 budget', chartSvg: '<svg width="100" height="100"></svg>' },
        ],
        [
            'an HTML document containing an inline SVG',
            { title: 'Weekly Digest', subject: 'Metrics', html: '<html><body><h1>Digest</h1><svg width="10" height="10"></svg></body></html>' },
        ],
        [
            'prose text mentioning an SVG snippet alongside steps',
            { answer: 'To draw one, use <svg width="1"></svg> inside your markup.', steps: ['Open editor', 'Paste tag'] },
        ],
    ])('keeps %s as JSON instead of dropping content into SVG Image', (_label, payload) => {
        const type = resolve(payload);
        expect(type).toBe(JSON_TYPE_ID);
        expect(type).not.toBe(SVG_IMAGE_ARTIFACT_TYPE_ID);
        const serialized = SerializePayloadForArtifactType(payload, type);
        expect(JSON.parse(serialized.SerializedContent)).toEqual(payload);
    });

    it('rejects strings that embed SVG inside HTML or prose when extracting SVG', () => {
        expect(ExtractPayloadSvg({ html: '<html><body><svg></svg></body></html>' })).toBeNull();
        expect(ExtractPayloadSvg({ answer: 'Example: <svg width="1"></svg> in HTML' })).toBeNull();
    });

    it('accepts standalone SVG documents with or without an XML prolog and stores pure SVG payloads as SVG Image', () => {
        const svgDoc = '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>';
        const payload = {
            title: 'Architecture Flow',
            infographic: {
                svg: svgDoc,
                metadata: { panelCount: 1, totalWidth: 800, totalHeight: 600 },
            },
        };

        expect(ExtractPayloadSvg(payload)).toBe(svgDoc);
        expect(resolve(payload)).toBe(SVG_IMAGE_ARTIFACT_TYPE_ID);
        expect(SerializePayloadForArtifactType(payload, SVG_IMAGE_ARTIFACT_TYPE_ID).SerializedContent).toBe(svgDoc);
    });

    it('accepts standalone SVG documents with a DOCTYPE declaration and trailing comments', () => {
        const svgDoc =
            '<?xml version="1.0" encoding="UTF-8"?>\n' +
            '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' +
            '<!-- generated --><svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg><!-- end -->';

        expect(ExtractPayloadSvg({ svg: svgDoc })).toBe(svgDoc);
        expect(resolve({ svg: svgDoc })).toBe(SVG_IMAGE_ARTIFACT_TYPE_ID);
    });

    it('finishes in linear time on strings with 20,000 repeated leading/trailing comments or XML prologs', () => {
        const manyLeadingComments = '<!--a-->'.repeat(20_000) + 'not-an-svg';
        const manyTrailingComments = '<svg></svg>' + '<!--a-->'.repeat(20_000) + '!';
        const manyXmlPrologs = '<?xml?>'.repeat(20_000) + 'not-an-svg';
        const validWithManyComments = '<!--a-->'.repeat(20_000) + '<svg></svg>' + '<!--b-->'.repeat(20_000);

        const start = performance.now();
        expect(ExtractPayloadSvg({ text: manyLeadingComments })).toBeNull();
        expect(ExtractPayloadSvg({ text: manyTrailingComments })).toBeNull();
        expect(ExtractPayloadSvg({ text: manyXmlPrologs })).toBeNull();
        expect(ExtractPayloadSvg({ svg: validWithManyComments })).toBe(validWithManyComments);
        expect(ExtractPayloadSvg({ svg: '<!--><svg></svg>' })).toBeNull();
        expect(ExtractPayloadSvg({ svg: '<svg></svg><!-->' })).toBeNull();
        const elapsedMs = performance.now() - start;

        expect(elapsedMs).toBeLessThan(500);
    });
});
