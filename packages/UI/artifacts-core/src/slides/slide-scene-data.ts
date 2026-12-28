import { EscapeHtml } from '@memberjunction/markdown-core';
import { DocumentBlockColumnLabel, ResolveDocumentBlockTitle, type DocumentBlockSpec, type FrozenBlockSnapshot } from '../docs/document-blocks.js';
import { VerifyAndProjectFrozenBlockForExport, type SlideRegionSpec } from './slide-deck-engine.js';
import { SlideBlockOccurrenceKey } from './slide-block-occurrences.js';
import { HasSlideChartConfiguration, BuildSlideChartModel, type ExtractedBlockChartData } from './slide-chart-model.js';
import { RenderSlideMarkdownHtml, type SlideMarkdownRun } from './slide-markdown.js';
import type { SlideRenderPlan } from './slide-scene-renderer.js';
import { ResolveSlideImage } from './slide-visual-tokens.js';

function renderTable(snapshot: FrozenBlockSnapshot, region: SlideRegionSpec) {
    const cell = (value: string): SlideMarkdownRun[] => [{ Text: value }];
    return RenderSlideMarkdownHtml([{
        Type: 'table',
        Header: snapshot.Columns.map(col => cell(DocumentBlockColumnLabel(col))),
        Rows: snapshot.Rows.map(row => snapshot.Columns.map(col => cell(String(row[col.Name] ?? ''))))
    }], { NumericColumns: region.Visual?.NumericColumns }).replaceAll('<br>', '<br/>');
}

function renderSeries(chart: ExtractedBlockChartData, colors: readonly string[], y: (value: number) => number) {
    const slot = 560 / chart.Categories.length;
    const bar = slot * 0.72 / chart.Series.length;
    return chart.Series.map((series, index) => {
        const fill = colors[index % colors.length];
        return series.Values.map((value, i) => {
            if (value == null) return '';
            const middle = 64 + slot * (i + 0.5);
            const title = `<title>${EscapeHtml(series.Name)} · ${EscapeHtml(chart.Categories[i])} · ${value}</title>`;
            if (chart.ChartType === 'line' || chart.ChartType === 'area') {
                const prior = series.Values[i-1];
                const path = prior == null ? '' : `<line x1="${middle-slot}" y1="${y(prior)}" x2="${middle}" y2="${y(value)}" stroke="${fill}" stroke-width="3"/>`;
                const area = chart.ChartType === 'area' && prior != null
                    ? `<polygon points="${middle-slot},${y(0)} ${middle-slot},${y(prior)} ${middle},${y(value)} ${middle},${y(0)}" fill="${fill}" opacity="0.24"/>` : '';
                return area + path + `<circle cx="${middle}" cy="${y(value)}" r="5" fill="${fill}">${title}</circle>`;
            }
            const x = middle - slot * 0.36 + index * bar;
            return `<rect x="${x}" width="${bar * 0.92}" y="${Math.min(y(0), y(value))}" height="${Math.abs(y(0)-y(value))}" rx="3" fill="${fill}" data-value="${value}">${title}</rect>`;
        }).join('');
    }).join('');
}

function renderSlices(chart: ExtractedBlockChartData, colors: readonly string[]) {
    const values = chart.Series[0].Values;
    const total = values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
    let angle = -Math.PI / 2;
    const point = (a: number) => `${320 + 130*Math.cos(a)} ${150 + 130*Math.sin(a)}`;
    return values.map((value, index) => {
        if (!value) return '';
        const title = `<title>${EscapeHtml(chart.Categories[index])} · ${value}</title>`;
        const fill = colors[index % colors.length];
        if (value === total) return `<circle cx="320" cy="150" r="130" fill="${fill}">${title}</circle>`;
        const start = point(angle);
        angle += 2*Math.PI*value/total;
        return `<path d="M320 150 L${start} A130 130 0 ${value > total/2 ? 1 : 0} 1 ${point(angle)} Z" fill="${fill}">${title}</path>`;
    }).join('');
}

export function RenderSlideChartHtml(chart: NonNullable<ReturnType<typeof BuildSlideChartModel>>, colors: readonly string[]) {
    // Only resolved, opaque palette colors may enter SVG attributes or legend styles.
    colors = colors.map(color => /^#[a-f0-9]{6}$/i.test(color) ? color : 'currentColor');
    const { Minimum: min, Maximum: max, Y: y } = chart;
    const axes = [...new Set([min, 0, max])].map(value =>
        `<line x1="64" x2="624" y1="${y(value)}" y2="${y(value)}" stroke="currentColor" opacity="${value ? 0.18 : 0.7}"/>` +
        `<text x="57" y="${y(value)+4}" text-anchor="end">${Number(value.toPrecision(4))}</text>`).join('');
    const slot = 560 / chart.Categories.length;
    // Use a numbered key when labels cannot fit an individual plot slot. Keep every
    // category in the wrapping legend and every value in the accessible point titles.
    const keyed = chart.Categories.some(name => (Array.from(name).length + 1) * 8 > slot);
    const labels = chart.Categories.map((name,i) =>
        `<text x="${64+slot*(i+0.5)}" y="286" text-anchor="middle">${keyed ? i + 1 : EscapeHtml(name)}</text>`).join('');
    const pie = chart.ChartType === 'pie';
    const names = pie ? chart.Categories : chart.Series.map(s => s.Name);
    const legend = names.map((name,i) => pie && chart.Series[0].Values[i] == null ? '' :
        `<span style="border-color:${colors[i % colors.length]}">${EscapeHtml(name)}</span>`).join('');
    const key = !pie && keyed ? chart.Categories.map((name, i) =>
        `<span>${i + 1}. ${EscapeHtml(name)}</span>`).join('') : '';
    const plot = pie ? renderSlices(chart, colors) : axes + renderSeries(chart, colors, y) + labels;
    return `<div class="mj-chart-legend" data-fit-box="chart-legend">${legend}${key}</div><svg class="mj-slide-chart-svg" role="img" aria-label="${EscapeHtml(chart.Title)}" viewBox="0 0 640 300" fill="currentColor" font-size="14">${plot}</svg>`;
}

/** This is the only route from a block to scene markup, including inline Markdown directives. */
export function RenderSlideBlock(plan: SlideRenderPlan, region: SlideRegionSpec, block: DocumentBlockSpec): string {
    const { Options: options, Slide: slide } = plan;
    const check = VerifyAndProjectFrozenBlockForExport(slide, region, block, options);
    const title = EscapeHtml(ResolveDocumentBlockTitle(block, region.Label));
    const start = `<div class="deck-block" data-block-id="${EscapeHtml(String(block.BlockID))}"`;
    if (check.HasSnapshot && (!check.Verified || !check.FlsAllowed)) {
        const status = check.Verified ? 'restricted' : 'unverified';
        return `${start} data-block-status="${status}">${title} · Frozen snapshot ${status}</div>`;
    }
    const header = `${start}><h3>${title}</h3>`;
    const raster = (key: string) => {
        const map = options.RasterizedBlockDataUris;
        if (!map) return undefined;
        const value = map instanceof Map ? map.get(key) : (map as Record<string,string>)[key];
        return ResolveSlideImage(value, { StrictOffline: true });
    };
    const occurrence = SlideBlockOccurrenceKey(slide, region, block);
    const directLive = block.Mode === 'Live' && !check.HasSnapshot && !options.HostArtifactID &&
        !options.VerifiedSnapshotKeys && !options.VerifiedBlockIds && !options.DeniedBlockIds && !options.RestrictedBlockIds;
    const eligible = directLive || (check.Verified && check.FlsAllowed && !check.FlsScrubbedColumns);
    const legacy = directLive && plan.RasterOccurrences?.get(block.BlockID) === 1;
    const src = eligible && plan.RasterOccurrences?.get(occurrence) === 1 &&
        (raster(occurrence) ?? (legacy ? raster(block.BlockID) : undefined));
    const visualHeader = `${start} data-block-visual="true"><h3>${title}</h3>`;
    if (src) return `${visualHeader}<img class="deck-block-raster" src="${EscapeHtml(src)}" alt="${title}"/></div>`;
    const snapshot = check.Snapshot;
    if (!snapshot?.Columns.length) return `${header}${EscapeHtml(block.Kind)} (${EscapeHtml(block.Mode)})</div>`;
    const projected = { ...block, FrozenSnapshot: snapshot };
    const chart = BuildSlideChartModel(projected, region.Label);
    if (!chart && HasSlideChartConfiguration(projected)) return header + 'No visible chart series</div>';
    if (chart) return visualHeader + RenderSlideChartHtml(chart, plan.Tokens.ChartPalette) + '</div>';
    return header + renderTable(snapshot, region) + '</div>';
}
