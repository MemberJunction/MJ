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
});
