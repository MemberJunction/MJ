import { describe, it, expect } from 'vitest';
import { RunActionParams, ActionParam } from '@memberjunction/actions-base';
import { CreateSVGChartAction } from '../custom/visualization/create-svg-chart.action';
import { CreateInteractiveChartAction } from '../custom/visualization/create-interactive-chart.action';

function makeParams(values: Record<string, unknown>): RunActionParams {
    const params: ActionParam[] = Object.entries(values).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input',
    }));
    return {
        Action: { Name: 'Create SVG Chart' } as RunActionParams['Action'],
        Params: params,
        ContextUser: { ID: 'user-1', Name: 'Test', Email: 'test@example.com' } as RunActionParams['ContextUser'],
        Filters: [],
    };
}

describe('CreateSVGChartAction field mapping and categorical charts', () => {
    it('renders non-zero bars and real labels when XField and YField map custom object keys', async () => {
        const action = new CreateSVGChartAction();
        const result = await action.Run(
            makeParams({
                ChartType: 'bar',
                Title: 'MJ: Entities by Schema & API Capabilities',
                XField: 'Metric',
                YField: 'Count',
                Data: [
                    { Metric: 'Total Entities', Count: 567 },
                    { Metric: 'Track Changes', Count: 448 },
                    { Metric: 'Allow Create API', Count: 550 },
                ],
                Width: 800,
                Height: 400,
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const svg = result.Message ?? '';
        expect(svg).toContain('Total Entities');
        expect(svg).toContain('Track Changes');
        expect(svg).toContain('567');
        expect(svg).toContain('448');
        expect(svg).not.toContain('height="0"');
        expect(svg).not.toContain('NaN');
    });

    it('renders valid pie slices and percentages using XField and ThetaField', async () => {
        const action = new CreateSVGChartAction();
        const result = await action.Run(
            makeParams({
                ChartType: 'pie',
                Title: 'Actions by Status',
                XField: 'Status',
                ThetaField: 'ActionCount',
                ShowLegend: 'true',
                Data: [
                    { Status: 'Active', ActionCount: 600 },
                    { Status: 'Disabled', ActionCount: 47 },
                ],
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const svg = result.Message ?? '';
        expect(svg).toContain('93%');
        expect(svg).toContain('7%');
        expect(svg).toContain('Active');
        expect(svg).not.toContain('NaN');
    });

    it('renders line charts with categorical string XField values without NaN coordinates', async () => {
        const action = new CreateSVGChartAction();
        const result = await action.Run(
            makeParams({
                ChartType: 'line',
                Title: 'Average Params by Category',
                XField: 'CategoryName',
                YField: 'AvgParamsPerAction',
                Data: [
                    { CategoryName: 'Data', AvgParamsPerAction: 9.63 },
                    { CategoryName: 'QuickBooks', AvgParamsPerAction: 8.05 },
                    { CategoryName: 'System', AvgParamsPerAction: 6.96 },
                ],
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const svg = result.Message ?? '';
        expect(svg).toContain('Data');
        expect(svg).toContain('QuickBooks');
        expect(svg).toContain('System');
        expect(svg).not.toContain('NaN');
    });

    it('infers label and value fields automatically when XField and YField are omitted on custom keys', async () => {
        const action = new CreateSVGChartAction();
        const result = await action.Run(
            makeParams({
                ChartType: 'bar',
                Data: [
                    { category: 'Core', total: 42 },
                    { category: 'AI', total: 18 },
                ],
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const svg = result.Message ?? '';
        expect(svg).toContain('Core');
        expect(svg).toContain('42');
        expect(svg).not.toContain('height="0"');
    });

    it('renders clean ECharts SSR SVG without HTML-entity quotes in font attributes and includes a background rect', async () => {
        const action = new CreateSVGChartAction();
        const result = await action.Run(
            makeParams({
                ChartType: 'bar',
                Title: 'Actions by Category',
                XField: 'CategoryName',
                YField: 'ActionCount',
                Data: [
                    { CategoryName: 'Data', ActionCount: 65 },
                    { CategoryName: 'QuickBooks', ActionCount: 64 },
                    { CategoryName: 'Agent Management', ActionCount: 32 },
                    { CategoryName: 'YourMembership', ActionCount: 27 },
                    { CategoryName: 'Salesforce', ActionCount: 40 },
                    { CategoryName: 'HubSpot', ActionCount: 40 },
                ],
                Width: 800,
                Height: 420,
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const svg = result.Message ?? '';
        expect(svg).toContain('viewBox="0 0 800 420"');
        expect(svg).toContain('<rect');
        expect(svg).not.toContain('&quot;');
        expect(svg).not.toContain('id="bar-chart-root"');
    });

    it('renders area, scatter, and zero-total pie charts cleanly via ECharts SSR', async () => {
        const action = new CreateSVGChartAction();

        const areaRes = await action.Run(
            makeParams({
                ChartType: 'area',
                Title: 'Monthly Growth',
                Data: [
                    { month: 'Jan', revenue: 120 },
                    { month: 'Feb', revenue: 180 },
                    { month: 'Mar', revenue: 240 },
                ],
                Width: 700,
                Height: 380,
            })
        );
        expect(areaRes.Success, areaRes.Message).toBe(true);
        expect(areaRes.Message).toContain('Monthly Growth');
        expect(areaRes.Message).toContain('Feb');
        expect(areaRes.Message).not.toContain('NaN');

        const scatterRes = await action.Run(
            makeParams({
                ChartType: 'scatter',
                Title: 'Cost vs Latency',
                Data: [
                    { x: 10, y: 20 },
                    { x: 30, y: 45 },
                    { x: 50, y: 35 },
                ],
            })
        );
        expect(scatterRes.Success, scatterRes.Message).toBe(true);
        expect(scatterRes.Message).toContain('Cost vs Latency');
        expect(scatterRes.Message).not.toContain('NaN');

        const zeroPieRes = await action.Run(
            makeParams({
                ChartType: 'pie',
                Title: 'Empty Distribution',
                Data: [
                    { label: 'A', value: 0 },
                    { label: 'B', value: 0 },
                ],
            })
        );
        expect(zeroPieRes.Success, zeroPieRes.Message).toBe(true);
        expect(zeroPieRes.Message).not.toContain('NaN');
    });

    it('maps categorical ColorField values like Status to palette colors instead of invalid SVG color names', async () => {
        const action = new CreateSVGChartAction();
        const result = await action.Run(
            makeParams({
                ChartType: 'bar',
                Title: 'Actions by Category & Status',
                XField: 'Category',
                YField: 'Count',
                ColorField: 'Status',
                Data: [
                    { Category: 'Data', Status: 'Active', Count: 65 },
                    { Category: 'System', Status: 'Disabled', Count: 1 },
                    { Category: 'QuickBooks', Status: 'Active', Count: 64 },
                ],
                Width: 800,
                Height: 420,
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const svg = result.Message ?? '';
        expect(svg).not.toContain('fill="Active"');
        expect(svg).not.toContain('fill="Disabled"');
        expect(svg).toContain('#2E7D32');
        expect(svg).toContain('#1976D2');
    });
});

describe('CreateInteractiveChartAction', () => {
    it('generates a theme-neutral interactive ECharts spec with tooltips enabled and categorical ColorField mapped', async () => {
        const action = new CreateInteractiveChartAction();
        const params = makeParams({
            ChartType: 'bar',
            Title: 'Actions by Category',
            XField: 'Category',
            YField: 'Count',
            ColorField: 'Status',
            Data: [
                { Category: 'Data', Status: 'Active', Count: 65 },
                { Category: 'System', Status: 'Disabled', Count: 1 },
            ],
        });
        const result = await action.Run(params);

        expect(result.Success, result.Message).toBe(true);
        const spec = JSON.parse(result.Message ?? '{}') as {
            engine: string;
            title: string;
            option: {
                backgroundColor: string;
                tooltip: { trigger: string };
                series: Array<{ data: Array<{ value: number; itemStyle: { color: string } }> }>;
            };
        };
        expect(spec.engine).toBe('echarts');
        expect(spec.title).toBe('Actions by Category');
        expect(spec.option.backgroundColor).toBe('transparent');
        expect(spec.option.tooltip.trigger).toBe('axis');
        expect(spec.option.series[0].data[0].itemStyle.color).toBe('#2E7D32');
        expect(spec.option.series[0].data[1].itemStyle.color).toBe('#1976D2');
    });

    it('accepts a full custom ECharts Option JSON object directly', async () => {
        const action = new CreateInteractiveChartAction();
        const result = await action.Run(
            makeParams({
                Title: 'API Readiness Gauge',
                Option: {
                    series: [{ type: 'gauge', data: [{ value: 94, name: 'API Coverage' }] }],
                },
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const spec = JSON.parse(result.Message ?? '{}') as {
            engine: string;
            option: { series: Array<{ type: string }> };
        };
        expect(spec.engine).toBe('echarts');
        expect(spec.option.series[0].type).toBe('gauge');
    });
});
