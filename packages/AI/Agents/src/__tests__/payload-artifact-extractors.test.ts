import { describe, expect, it } from 'vitest';
import { CHART_ARTIFACT_TYPE_ID, ExtractPayloadEChartsSpec, ResolvePayloadArtifactTypeID } from '../payload-artifact-extractors';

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
