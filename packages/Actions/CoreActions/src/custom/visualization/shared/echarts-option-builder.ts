import type { EChartsOption } from 'echarts';
import { Branding } from './svg-types';
import { GetPalette, GetColorForIndex } from './svg-theming';

export interface ChartDataPoint {
    Label?: string;
    X?: number | string;
    Y?: number;
    Value?: number;
    Color?: string;
}

export interface BuildEChartsOptionParams {
    ChartType: 'bar' | 'line' | 'pie' | 'scatter' | 'area';
    Data: ChartDataPoint[];
    Branding: Branding;
    Title: string;
    XAxisLabel: string;
    YAxisLabel: string;
    ShowGrid: boolean;
    ShowLegend: boolean;
    /** When true, omits hardcoded background/text colors and enables interactive hover tooltips for browser rendering. */
    Interactive: boolean;
}

/** Unquoted font stack so serialized SVG/JSON attributes never contain HTML-escaped quotes. */
export const CLEAN_CHART_FONT = 'Inter, -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif';

/**
 * Normalizes raw data rows using explicit XField/YField/ThetaField/ColorField mappings
 * or automatic fallback to standard (`label`/`x`, `value`/`y`) and inferred keys.
 * Non-CSS ColorField values (such as category or status names) are mapped deterministically
 * to colors from the selected palette so charts never fall back to black.
 */
export function NormalizeChartData(
    rawData: Record<string, unknown>[],
    chartType: string,
    branding: Branding,
    xField?: string,
    yField?: string,
    thetaField?: string,
    colorField?: string
): ChartDataPoint[] {
    const readKey = (row: Record<string, unknown>, field?: string): unknown => {
        if (!field) return undefined;
        if (field in row) return row[field];
        const lower = field.toLowerCase();
        const matched = Object.keys(row).find((k) => k.toLowerCase() === lower);
        return matched ? row[matched] : undefined;
    };

    const toNumber = (val: unknown): number | undefined => {
        if (typeof val === 'number' && Number.isFinite(val)) return val;
        if (typeof val === 'string' && val.trim() !== '') {
            const parsed = Number(val);
            if (Number.isFinite(parsed)) return parsed;
        }
        return undefined;
    };

    const isCssColor = (val: string): boolean =>
        /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(val) ||
        /^(rgb|hsl)a?\([^)]+\)$/i.test(val);

    const categoryColorMap = new Map<string, string>();
    const resolveColor = (rawColor: unknown): string | undefined => {
        if (typeof rawColor !== 'string') return undefined;
        const trimmed = rawColor.trim();
        if (!trimmed) return undefined;
        if (isCssColor(trimmed)) return trimmed;
        let mapped = categoryColorMap.get(trimmed);
        if (!mapped) {
            mapped = GetColorForIndex(categoryColorMap.size, branding.palette);
            categoryColorMap.set(trimmed, mapped);
        }
        return mapped;
    };

    const sample = rawData.find((r) => r && typeof r === 'object') ?? {};
    const sampleKeys = Object.keys(sample);

    const defaultXKeys = ['label', 'x', 'name', 'category', 'metric', 'schema', 'title', 'date', 'period'];
    const defaultYKeys = ['value', 'y', 'count', 'total', 'amount', 'score', 'avg', 'average'];

    const pickKey = (
        explicit: string | undefined,
        defaults: string[],
        predicate: (v: unknown) => boolean,
        excludeKey?: string
    ): string | undefined => {
        if (explicit) return explicit;
        for (const cand of defaults) {
            const match = sampleKeys.find((k) => k.toLowerCase() === cand && k !== excludeKey);
            if (match && predicate(sample[match])) return match;
        }
        return sampleKeys.find((k) => k !== excludeKey && predicate(sample[k]));
    };

    const resolvedXKey = pickKey(
        xField,
        defaultXKeys,
        (v) => typeof v === 'string' || typeof v === 'number'
    );
    const explicitY = chartType === 'pie' ? (thetaField || yField) : yField;
    const resolvedYKey = pickKey(
        explicitY,
        defaultYKeys,
        (v) => toNumber(v) !== undefined,
        resolvedXKey
    );

    return rawData.map((row) => {
        const rawX = readKey(row, resolvedXKey) ?? row['label'] ?? row['x'] ?? '';
        const rawY = readKey(row, resolvedYKey) ?? row['value'] ?? row['y'] ?? 0;
        const numY = toNumber(rawY) ?? 0;
        const rawColor = colorField ? readKey(row, colorField) : row['color'];
        const resolvedColor = resolveColor(rawColor);
        const xVal = typeof rawX === 'number' ? rawX : String(rawX ?? '');
        return {
            Label: String(rawX ?? ''),
            X: xVal,
            Y: numY,
            Value: numY,
            ...(resolvedColor ? { Color: resolvedColor } : {}),
        };
    });
}

/**
 * Builds a clean ECharts option suitable for either server-side static SVG rendering
 * (`interactive: false`) or browser interactive rendering with live dark/light theme adaptation
 * (`interactive: true`).
 */
export function BuildEChartsOption(params: BuildEChartsOptionParams): EChartsOption {
    const {
        ChartType: chartType,
        Data: data,
        Branding: branding,
        Title: title,
        XAxisLabel: xAxisLabel,
        YAxisLabel: yAxisLabel,
        ShowGrid: showGrid,
        ShowLegend: showLegend,
        Interactive: interactive,
    } = params;
    const palette = GetPalette(branding.palette);
    const colors = palette.categorical;
    const axisTextColor = interactive ? undefined : '#374151';
    const axisLineColor = interactive ? undefined : '#D1D5DB';
    const splitLineColor = interactive ? undefined : '#E5E7EB';

    const baseOption: EChartsOption = {
        animation: interactive,
        backgroundColor: interactive ? 'transparent' : palette.background,
        color: colors,
        textStyle: {
            fontFamily: CLEAN_CHART_FONT,
            ...(interactive ? {} : { color: palette.foreground }),
        },
        ...(interactive
            ? {
                  tooltip: {
                      trigger: chartType === 'pie' || chartType === 'scatter' ? 'item' : 'axis',
                      confine: true,
                      ...(chartType === 'bar' ? { axisPointer: { type: 'shadow' } } : {}),
                  },
              }
            : {}),
        ...(title
            ? {
                  title: {
                      text: title,
                      left: 'center',
                      top: 12,
                      textStyle: {
                          fontFamily: CLEAN_CHART_FONT,
                          fontSize: 15,
                          fontWeight: 600,
                          ...(interactive ? {} : { color: palette.foreground }),
                      },
                  },
              }
            : {}),
    };

    if (chartType === 'pie') {
        return buildPieOption(baseOption, data, branding, palette, title, showLegend, interactive);
    }

    if (chartType === 'scatter') {
        return buildScatterOption(
            baseOption,
            data,
            branding,
            title,
            xAxisLabel,
            yAxisLabel,
            showGrid,
            axisTextColor,
            axisLineColor,
            splitLineColor
        );
    }

    return buildCartesianOption(
        baseOption,
        chartType,
        data,
        branding,
        title,
        xAxisLabel,
        yAxisLabel,
        showGrid,
        interactive,
        axisTextColor,
        axisLineColor,
        splitLineColor
    );
}

function buildCartesianOption(
    baseOption: EChartsOption,
    chartType: 'bar' | 'line' | 'area',
    data: ChartDataPoint[],
    branding: Branding,
    title: string,
    xAxisLabel: string,
    yAxisLabel: string,
    showGrid: boolean,
    interactive: boolean,
    axisTextColor?: string,
    axisLineColor?: string,
    splitLineColor?: string
): EChartsOption {
    const isNumericX =
        chartType !== 'bar' &&
        data.every(
            (d) => typeof d.X === 'number' || (typeof d.X === 'string' && d.X.trim() !== '' && !Number.isNaN(Number(d.X)))
        );

    const labels = data.map((d, i) => d.Label || String(d.X ?? i + 1));
    const rotateLabels = !isNumericX && (labels.length > 5 || labels.some((l) => l.length > 10));

    const gridTop = title ? 52 : 24;
    const gridBottom = xAxisLabel ? 42 : 16;

    const xAxis: EChartsOption['xAxis'] = isNumericX
        ? {
              type: 'value',
              name: xAxisLabel || undefined,
              nameLocation: 'middle',
              nameGap: 28,
              nameTextStyle: { fontSize: 12, fontWeight: 600, ...(axisTextColor ? { color: axisTextColor } : {}) },
              axisLine: axisLineColor ? { lineStyle: { color: axisLineColor } } : undefined,
              axisLabel: { fontSize: 11, ...(axisTextColor ? { color: axisTextColor } : {}) },
              splitLine: { show: showGrid, lineStyle: { type: 'dashed', ...(splitLineColor ? { color: splitLineColor } : {}) } },
          }
        : {
              type: 'category',
              data: labels,
              boundaryGap: chartType === 'bar',
              name: xAxisLabel || undefined,
              nameLocation: 'middle',
              nameGap: rotateLabels ? 62 : 28,
              nameTextStyle: { fontSize: 12, fontWeight: 600, ...(axisTextColor ? { color: axisTextColor } : {}) },
              axisLine: axisLineColor ? { lineStyle: { color: axisLineColor } } : undefined,
              axisTick: { alignWithLabel: true, ...(axisLineColor ? { lineStyle: { color: axisLineColor } } : {}) },
              axisLabel: {
                  fontSize: 11,
                  interval: 0,
                  rotate: rotateLabels ? 30 : 0,
                  ...(axisTextColor ? { color: axisTextColor } : {}),
                  ...(interactive
                      ? { width: 120, overflow: 'truncate' }
                      : { formatter: (val: string) => (val.length > 22 ? `${val.slice(0, 21)}…` : val) }),
              },
              splitLine: { show: showGrid, lineStyle: { type: 'dashed', ...(splitLineColor ? { color: splitLineColor } : {}) } },
          };

    const yAxis: EChartsOption['yAxis'] = {
        type: 'value',
        name: yAxisLabel || undefined,
        nameLocation: 'middle',
        nameGap: 44,
        nameTextStyle: { fontSize: 12, fontWeight: 600, ...(axisTextColor ? { color: axisTextColor } : {}) },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { fontSize: 11, ...(axisTextColor ? { color: axisTextColor } : {}) },
        splitLine: { show: showGrid, lineStyle: { type: 'dashed', ...(splitLineColor ? { color: splitLineColor } : {}) } },
    };

    const formatNumber = (val: number): string => {
        const rounded = Math.round(val * 100) / 100;
        return Number.isInteger(rounded) ? rounded.toLocaleString('en-US') : String(rounded);
    };

    let series: EChartsOption['series'];
    if (chartType === 'bar') {
        series = [
            {
                type: 'bar',
                barMaxWidth: 52,
                barCategoryGap: '28%',
                data: data.map((d, i) => ({
                    value: d.Value ?? d.Y ?? 0,
                    itemStyle: {
                        color: d.Color || GetColorForIndex(i, branding.palette),
                        borderRadius: [5, 5, 0, 0],
                    },
                })),
                label: {
                    show: true,
                    position: 'top',
                    distance: 6,
                    fontSize: 11,
                    fontWeight: 600,
                    ...(axisTextColor ? { color: axisTextColor } : {}),
                    ...(interactive
                        ? {}
                        : {
                              formatter: (p: unknown) => {
                                  const obj = p as { value?: number };
                                  return typeof obj.value === 'number' ? formatNumber(obj.value) : '';
                              },
                          }),
                },
            },
        ];
    } else {
        const primaryColor = GetColorForIndex(0, branding.palette);
        const seriesData = isNumericX
            ? data.map((d) => [typeof d.X === 'number' ? d.X : Number(d.X), d.Y ?? d.Value ?? 0])
            : data.map((d) => d.Y ?? d.Value ?? 0);

        series = [
            {
                type: 'line',
                smooth: false,
                symbol: 'circle',
                symbolSize: 7,
                data: seriesData,
                itemStyle: { color: primaryColor },
                lineStyle: { color: primaryColor, width: 2.5 },
                ...(chartType === 'area'
                    ? {
                          areaStyle: {
                              color: primaryColor,
                              opacity: 0.2,
                          },
                      }
                    : {}),
            },
        ];
    }

    return {
        ...baseOption,
        grid: {
            left: 20,
            right: 20,
            top: gridTop,
            bottom: gridBottom,
            containLabel: true,
        },
        xAxis,
        yAxis,
        series,
    };
}

function buildScatterOption(
    baseOption: EChartsOption,
    data: ChartDataPoint[],
    branding: Branding,
    title: string,
    xAxisLabel: string,
    yAxisLabel: string,
    showGrid: boolean,
    axisTextColor?: string,
    axisLineColor?: string,
    splitLineColor?: string
): EChartsOption {
    const points = data.map((d, i) => {
        const xNum = typeof d.X === 'number' ? d.X : Number(d.X);
        const yNum = d.Y ?? d.Value ?? 0;
        return {
            value: [Number.isFinite(xNum) ? xNum : i, yNum],
            itemStyle: {
                color: d.Color || GetColorForIndex(0, branding.palette),
                opacity: 0.78,
            },
        };
    });

    return {
        ...baseOption,
        grid: {
            left: 20,
            right: 20,
            top: title ? 52 : 24,
            bottom: xAxisLabel ? 42 : 16,
            containLabel: true,
        },
        xAxis: {
            type: 'value',
            name: xAxisLabel || undefined,
            nameLocation: 'middle',
            nameGap: 28,
            nameTextStyle: { fontSize: 12, fontWeight: 600, ...(axisTextColor ? { color: axisTextColor } : {}) },
            axisLine: axisLineColor ? { lineStyle: { color: axisLineColor } } : undefined,
            axisLabel: { fontSize: 11, ...(axisTextColor ? { color: axisTextColor } : {}) },
            splitLine: { show: showGrid, lineStyle: { type: 'dashed', ...(splitLineColor ? { color: splitLineColor } : {}) } },
        },
        yAxis: {
            type: 'value',
            name: yAxisLabel || undefined,
            nameLocation: 'middle',
            nameGap: 44,
            nameTextStyle: { fontSize: 12, fontWeight: 600, ...(axisTextColor ? { color: axisTextColor } : {}) },
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: { fontSize: 11, ...(axisTextColor ? { color: axisTextColor } : {}) },
            splitLine: { show: showGrid, lineStyle: { type: 'dashed', ...(splitLineColor ? { color: splitLineColor } : {}) } },
        },
        series: [
            {
                type: 'scatter',
                symbolSize: 11,
                data: points,
            },
        ],
    };
}

function buildPieOption(
    baseOption: EChartsOption,
    data: ChartDataPoint[],
    branding: Branding,
    palette: ReturnType<typeof GetPalette>,
    title: string,
    showLegend: boolean,
    interactive: boolean
): EChartsOption {
    const total = data.reduce((sum, d) => sum + Math.max(0, d.Value ?? d.Y ?? 0), 0);
    const pieData = data.map((d, i) => ({
        name: d.Label || String(d.X ?? `Item ${i + 1}`),
        value: Math.max(0, d.Value ?? d.Y ?? 0),
        itemStyle: {
            color: d.Color || GetColorForIndex(i, branding.palette),
            ...(interactive ? {} : { borderColor: palette.background }),
            borderWidth: 2,
            borderRadius: 4,
        },
    }));

    return {
        ...baseOption,
        ...(showLegend
            ? {
                  legend: {
                      orient: 'vertical',
                      right: 12,
                      top: 'middle',
                      textStyle: {
                          fontFamily: CLEAN_CHART_FONT,
                          fontSize: 12,
                          ...(interactive ? {} : { color: palette.foreground }),
                      },
                  },
              }
            : {}),
        series: [
            {
                type: 'pie',
                radius: showLegend ? ['36%', '68%'] : ['34%', '70%'],
                center: showLegend ? ['38%', title ? '55%' : '50%'] : ['50%', title ? '55%' : '50%'],
                avoidLabelOverlap: true,
                data: pieData,
                label: {
                    show: total > 0,
                    fontFamily: CLEAN_CHART_FONT,
                    fontSize: 12,
                    ...(interactive ? {} : { color: palette.foreground }),
                    ...(interactive
                        ? { formatter: '{b}: {d}%' }
                        : {
                              formatter: (p: unknown) => {
                                  const obj = p as { name?: string; value?: number };
                                  const pct = total > 0 ? Math.round(((obj.value ?? 0) / total) * 100) : 0;
                                  return `${obj.name ?? ''}: ${pct}%`;
                              },
                          }),
                },
                labelLine: {
                    show: total > 0,
                    length: 12,
                    length2: 10,
                },
            },
        ],
    };
}
