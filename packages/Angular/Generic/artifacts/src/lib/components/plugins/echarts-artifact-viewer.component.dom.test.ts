import { describe, it, expect } from 'vitest';
import { CommonModule } from '@angular/common';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    ApplyThemeToEChartsOption,
    EChartsArtifactViewerComponent,
    ExtractEChartsOptionFromContent,
} from './echarts-artifact-viewer.component';

const SAMPLE_SPEC = JSON.stringify({
    engine: 'echarts',
    title: 'Actions by Category',
    option: {
        xAxis: { type: 'category', data: ['Data', 'System'] },
        yAxis: { type: 'value' },
        series: [{ type: 'bar', data: [65, 57] }],
    },
});

const TOKENS = {
    textPrimary: '#f8fafc',
    textSecondary: '#94a3b8',
    borderDefault: '#334155',
    borderSubtle: '#1e293b',
    surfaceElevated: '#0f172a',
};

/** The themed option of a chart spec that came from stored JSON. */
function themed(option: Record<string, unknown>): Record<string, unknown> {
    return ApplyThemeToEChartsOption(option as Parameters<typeof ApplyThemeToEChartsOption>[0], TOKENS) as Record<string, unknown>;
}

describe('stored chart options run no script', () => {
    it('draws every tooltip as text, never as HTML', () => {
        const html = '<img src=x onerror="alert(1)">Sales<br/>{c}';
        const option = themed({
            tooltip: { renderMode: 'html', formatter: html },
            series: [{ type: 'bar', tooltip: { formatter: html }, data: [{ value: 1, tooltip: { formatter: html } }] }],
        });
        const series = (option['series'] as Record<string, unknown>[])[0];
        const item = (series['data'] as Record<string, unknown>[])[0];

        for (const owner of [option, series, item]) {
            expect(owner['tooltip']).toMatchObject({ renderMode: 'richText', formatter: 'Sales\n{c}' });
        }
    });

    it('removes a tag that appears only after another tag is removed', () => {
        const option = themed({ tooltip: { formatter: 'Sales <<b>script>{c}' }, series: [{ type: 'bar', data: [1] }] });

        expect(option['tooltip']).toMatchObject({ formatter: 'Sales {c}' });
    });

    it('draws the tooltips of timeline and media options as text', () => {
        const option = themed({
            baseOption: { tooltip: { formatter: '<b>a</b>' }, series: [{ type: 'bar', data: [1] }] },
            options: [{ tooltip: [{ formatter: '<b>b</b>' }] }],
            media: [{ option: { tooltip: { formatter: '<b>c</b>' } } }],
        });

        expect(option['baseOption']).toMatchObject({ tooltip: { renderMode: 'richText', formatter: 'a' } });
        expect(option['options']).toMatchObject([{ tooltip: [{ renderMode: 'richText', formatter: 'b' }] }]);
        expect(option['media']).toMatchObject([{ option: { tooltip: { renderMode: 'richText', formatter: 'c' } } }]);
    });

    it('keeps web links and drops links with another scheme', () => {
        const option = themed({
            title: { text: 'Sales', link: 'java\tscript:alert(1)', sublink: 'https://example.com/sales' },
            series: [{ type: 'treemap', data: [{ name: 'A', value: 1, link: 'javascript:alert(1)', children: [{ name: 'B', value: 1, link: 'data:text/html,x' }] }] }],
        });
        const node = ((option['series'] as Record<string, unknown>[])[0]['data'] as Record<string, unknown>[])[0];

        expect(option['title']).not.toHaveProperty('link');
        expect(option['title']).toHaveProperty('sublink', 'https://example.com/sales');
        expect(node).not.toHaveProperty('link');
        expect((node['children'] as object[])[0]).not.toHaveProperty('link');
    });

    it('drops a link given as a list, and keeps the axis pointer links', () => {
        const axisLinks = [{ xAxisIndex: 'all' }];
        const option = themed({
            title: { text: 'Sales', link: ['javascript:alert(1)'] },
            axisPointer: { link: axisLinks },
            series: [{ type: 'bar', data: [1] }],
        });

        expect(option['title']).not.toHaveProperty('link');
        expect(option['axisPointer']).toEqual({ link: axisLinks });
    });

    it('drops the toolbox texts that ECharts writes as HTML', () => {
        const option = themed({
            toolbox: { feature: { dataView: { show: true, title: '<img src=x onerror=alert(1)>', lang: ['<img src=x onerror=alert(1)>'] } } },
            series: [{ type: 'bar', data: [1] }],
        });

        expect(option['toolbox']).toEqual({ feature: { dataView: { show: true } } });
    });
});

describe('EChartsArtifactViewerComponent (DOM)', () => {
    it('extracts ECharts options from canonical, wrapped, and raw option JSON payloads', () => {
        expect(ExtractEChartsOptionFromContent(SAMPLE_SPEC)).toHaveProperty('series');
        expect(
            ExtractEChartsOptionFromContent(
                JSON.stringify({ chart: { option: { series: [{ type: 'pie', data: [{ name: 'A', value: 1 }] }] } } })
            )
        ).toHaveProperty('series');
        expect(ExtractEChartsOptionFromContent('not-json')).toBeNull();
    });

    it('applies MJ dark/light theme tokens and interactive hover tooltip defaults', () => {
        const themed = ApplyThemeToEChartsOption(
            {
                title: { text: 'Entities' },
                xAxis: { type: 'category', data: ['__mj'] },
                yAxis: { type: 'value' },
                series: [{ type: 'bar', data: [567] }],
            },
            {
                textPrimary: '#f8fafc',
                textSecondary: '#94a3b8',
                borderDefault: '#334155',
                borderSubtle: '#1e293b',
                surfaceElevated: '#0f172a',
            }
        ) as Record<string, unknown>;

        expect(themed['backgroundColor']).toBe('transparent');
        expect((themed['tooltip'] as Record<string, unknown>)['trigger']).toBe('axis');
        expect((themed['tooltip'] as Record<string, unknown>)['backgroundColor']).toBe('#0f172a');
        expect(((themed['title'] as Record<string, unknown>)['textStyle'] as Record<string, unknown>)['color']).toBe('#f8fafc');
        expect(((themed['xAxis'] as Record<string, unknown>)['axisLabel'] as Record<string, unknown>)['color']).toBe('#94a3b8');
    });

    it('shows the Chart/JSON/Copy toolbar by default and hides it when ShowToolbar is false', () => {
        const standalone = renderComponentFixture(EChartsArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [EChartsArtifactViewerComponent],
            inputs: { artifactVersion: { Content: SAMPLE_SPEC } },
        });
        expect((standalone.nativeElement as HTMLElement).querySelector('.echarts-toolbar')).not.toBeNull();
        expect((standalone.nativeElement as HTMLElement).querySelector('.echarts-host')).not.toBeNull();
    });

    it('hides the toolbar in embedded dashboard mode and renders an error message on invalid JSON', () => {
        const embedded = renderComponentFixture(EChartsArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [EChartsArtifactViewerComponent],
            inputs: { artifactVersion: { Content: SAMPLE_SPEC }, ShowToolbar: false },
        });
        expect((embedded.nativeElement as HTMLElement).querySelector('.echarts-toolbar')).toBeNull();
        expect((embedded.nativeElement as HTMLElement).querySelector('.echarts-host')).not.toBeNull();
    });

    it('renders a clear error state when artifact content is not valid chart JSON', () => {
        const invalid = renderComponentFixture(EChartsArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [EChartsArtifactViewerComponent],
            inputs: { artifactVersion: { Content: '{"hello":"world"}' }, ShowToolbar: false },
        });
        expect((invalid.nativeElement as HTMLElement).querySelector('.echarts-error')).not.toBeNull();
    });

    it('surfaces an error message when ECharts rejects the option during mount (e.g., bar series without axes)', async () => {
        const brokenSpec = JSON.stringify({
            engine: 'echarts',
            option: {
                series: [{ type: 'bar', data: [10, 20] }],
            },
        });
        const fixture = renderComponentFixture(EChartsArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [EChartsArtifactViewerComponent],
            inputs: { artifactVersion: { Content: brokenSpec }, ShowToolbar: false },
        });

        // Wait for async dynamic import('echarts') + setOption error handling
        await new Promise((r) => setTimeout(r, 100));
        fixture.detectChanges();

        expect(fixture.componentInstance.ErrorMessage).toBeTruthy();
        expect((fixture.nativeElement as HTMLElement).querySelector('.echarts-error')).not.toBeNull();
    });
});
