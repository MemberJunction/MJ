/**
 * @fileoverview Rich pure-SVG mobile chart renderer consuming L0 `@memberjunction/viewing-core`
 * `ChartProjection` + `ChartSeriesConfig`.
 *
 * Supports:
 * - Bar charts (single & multi-series grouped vertical bars with value labels)
 * - Line & Area charts (multi-series polylines, translucent area fill, point markers)
 * - Pie & Donut charts (proportional arcs with percentage + formatted legend)
 * - Dual-axis Combo charts (left Y-axis bars + right Y-axis line/markers + dual axis ticks + legend)
 * - Scatter plots (XY dots + optional linear trendline)
 * - Interactive tap-to-inspect callout showing exact category + series values
 */

import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import type { ChartDataSeries, ChartProjection, ChartSeriesConfig } from '@memberjunction/viewing-core';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';
import {
    DEFAULT_PORTRAIT_CHART_HEIGHT_PX,
    LANDSCAPE_CHART_CALLOUT_PX,
    MIN_CHART_CANVAS_HEIGHT_PX,
    MIN_CHART_CANVAS_HEIGHT_WITH_CALLOUT_PX,
} from '@/navigation/chrome-layout';
import { ChartColorAt } from './chart-spec';

/** Props for {@link ViewChart}. */
export interface ViewChartProps {
    readonly Projection: ChartProjection;
    readonly Config: ChartSeriesConfig;
    readonly Width: number;
    /** Optional dynamic SVG height (px); used in landscape to fill 100% of remaining viewport. */
    readonly Height?: number;
    /** Compact landscape layout: tighter SVG padding, inline legend, no duplicate title. */
    readonly CompactLandscape?: boolean;
    readonly Title?: string | null;
    readonly ShowDataLabels?: boolean;
    readonly ShowLegend?: boolean;
    readonly PrimaryAxisLabel?: string | null;
    readonly SecondaryAxisLabel?: string | null;
    /** Optional drill-down callback invoked when the user taps "View records" on an inspected category. */
    readonly OnDrillDownCategory?: (category: string, isOverflow?: boolean) => void;
    /** Notified when the tap-to-inspect category callout opens or closes so landscape hosts can reserve height. */
    readonly OnCalloutVisibilityChange?: (visible: boolean) => void;
}

const CHART_HEIGHT = DEFAULT_PORTRAIT_CHART_HEIGHT_PX; // Default portrait height for dual Y-axes, angled X labels, and bar annotations
const PAD_TOP = 22; // Room above tallest bar/point for data labels
const PAD_TOP_LANDSCAPE = 16; // Compact top margin in full-bleed landscape canvas
const PAD_BOTTOM = 44; // Room for X-axis category labels
const PAD_BOTTOM_LANDSCAPE = 28; // Tighter X-axis margin in full-bleed landscape canvas
const PAD_LEFT = 42; // Room for primary Y-axis ticks on 390px screens
const PAD_RIGHT_SINGLE = 14; // Right margin for single-axis charts
const PAD_RIGHT_DUAL = 40; // Room for secondary Y-axis ticks in combo charts
const MIN_CATEGORY_SLOT_PX = 18; // Fits full 12-month dual-axis combo charts inside 390px viewports with both Y-axes visible
const SCROLLABLE_CATEGORY_SLOT_PX = 28; // Comfortable horizontal scroll width when > 12 periods/categories are plotted
const COMPACT_CATEGORY_FIT_LIMIT = 12; // Up to 12 categories fit cleanly inside 390px without horizontal scrolling
const COMPACT_LABEL_SLOT_THRESHOLD_PX = 28; // Thin out bar data labels when slots are narrow so labels never collide
const PIE_DIAMETER = 152; // Outer donut diameter on mobile portrait
const MAX_LANDSCAPE_PIE_DIAMETER = 220; // Upper cap for landscape donut diameter so legend stays balanced
const MIN_LANDSCAPE_PIE_DIAMETER = 132; // Minimum donut diameter on short landscape screens
const MIN_LANDSCAPE_PIE_DIAMETER_WITH_CALLOUT = 104; // Reduced minimum donut diameter when inspection callout is open
const PIE_INNER_RATIO = 0.56; // Donut hole ratio for donut charts

/** Compact numeric formatter for axes and bar data labels. */
export function FormatCompactChartValue(value: number): string {
    if (!Number.isFinite(value)) return '0';
    const abs = Math.abs(value);
    if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
    if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
    if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
    if (abs >= 1_000) return `${(value / 1_000).toFixed(2).replace(/\.00$/, '')}K`;
    if (Number.isInteger(value)) return String(value);
    return value.toFixed(1);
}

/** Exact formatted number for the tap-to-inspect callout. */
function formatExactValue(value: number): string {
    if (!Number.isFinite(value)) return '—';
    return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function truncateLabel(text: string, maxChars: number): string {
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function computeAxisBounds(seriesList: readonly ChartDataSeries[]): { Min: number; Max: number } {
    let min = 0;
    let max = 0;
    for (const s of seriesList) {
        for (const v of s.Data) {
            if (typeof v === 'number' && Number.isFinite(v)) {
                if (v < min) min = v;
                if (v > max) max = v;
            }
        }
    }
    if (max === min) {
        return { Min: min, Max: min + 1 };
    }
    const paddedMin = min < 0 ? min * 1.08 : min;
    const paddedMax = max > 0 ? max * 1.08 : max;
    return { Min: paddedMin, Max: paddedMax };
}

/**
 * Aligns primary and secondary axis zero lines on dual-axis charts when either axis
 * crosses zero so bars and lines share a single coherent baseline.
 */
function alignDualAxisBounds(
    primary: { Min: number; Max: number },
    secondary: { Min: number; Max: number },
): { Primary: { Min: number; Max: number }; Secondary: { Min: number; Max: number } } {
    const pHasNeg = primary.Min < 0;
    const sHasNeg = secondary.Min < 0;
    if (!pHasNeg && !sHasNeg) {
        return { Primary: primary, Secondary: secondary };
    }
    const pRange = primary.Max - primary.Min || 1;
    const sRange = secondary.Max - secondary.Min || 1;
    const pNegFrac = Math.max(0, -primary.Min) / pRange;
    const sNegFrac = Math.max(0, -secondary.Min) / sRange;
    const targetNegFrac = Math.min(0.85, Math.max(pNegFrac, sNegFrac));

    const adjust = (b: { Min: number; Max: number }): { Min: number; Max: number } => {
        if (targetNegFrac <= 0) return b;
        const posSpan = Math.max(0, b.Max);
        const negSpan = Math.max(0, -b.Min);
        const requiredNeg = posSpan > 0 ? (posSpan * targetNegFrac) / (1 - targetNegFrac) : negSpan;
        const requiredPos = negSpan > 0 ? (negSpan * (1 - targetNegFrac)) / targetNegFrac : posSpan;
        return {
            Min: -Math.max(negSpan, requiredNeg),
            Max: Math.max(posSpan, requiredPos) || 1,
        };
    };

    return { Primary: adjust(primary), Secondary: adjust(secondary) };
}

/**
 * Renders an L0 {@link ChartProjection} as a crisp mobile SVG visualization with
 * legend, dual-axis combo support, data labels, and tap-to-inspect callout.
 */
export function ViewChart({
    Projection,
    Config,
    Width,
    Height,
    CompactLandscape = false,
    Title,
    ShowDataLabels = true,
    ShowLegend = true,
    PrimaryAxisLabel,
    SecondaryAxisLabel,
    OnDrillDownCategory,
    OnCalloutVisibilityChange,
}: ViewChartProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
    const hasActiveCallout =
        selectedIdx !== null && selectedIdx >= 0 && selectedIdx < Projection.Categories.length;

    useEffect(() => {
        OnCalloutVisibilityChange?.(hasActiveCallout);
    }, [hasActiveCallout, OnCalloutVisibilityChange]);

    const minCanvasHeight =
        CompactLandscape && hasActiveCallout
            ? MIN_CHART_CANVAS_HEIGHT_WITH_CALLOUT_PX
            : MIN_CHART_CANVAS_HEIGHT_PX;
    const rawSvgHeight =
        Height !== undefined && Number.isFinite(Height)
            ? Height -
              (CompactLandscape && hasActiveCallout && !OnCalloutVisibilityChange
                  ? LANDSCAPE_CHART_CALLOUT_PX
                  : 0)
            : CHART_HEIGHT;
    const svgHeight = Math.max(minCanvasHeight, Math.round(rawSvgHeight));
    const padTop = CompactLandscape ? PAD_TOP_LANDSCAPE : PAD_TOP;
    const padBottom = CompactLandscape ? PAD_BOTTOM_LANDSCAPE : PAD_BOTTOM;

    if (Projection.RestrictedByFls) {
        return (
            <View style={styles.emptyBox} testID="view-chart-fls">
                <Text style={styles.emptyTitle}>Restricted chart field</Text>
                <Text style={styles.emptyText}>
                    One or more fields used by this chart are restricted by field-level security.
                </Text>
            </View>
        );
    }

    if (Config.ChartType === 'scatter') {
        return (
            <ScatterChartView
                Projection={Projection}
                Width={Width}
                Height={svgHeight}
                CompactLandscape={CompactLandscape}
                Title={CompactLandscape ? null : Title}
                ShowLegend={ShowLegend}
            />
        );
    }

    if (Projection.Categories.length === 0 || Projection.Series.length === 0) {
        return (
            <View style={styles.emptyBox} testID="view-chart-empty">
                <Text style={styles.emptyTitle}>No chart data</Text>
                <Text style={styles.emptyText}>No records matched this view to plot.</Text>
            </View>
        );
    }

    if (Config.ChartType === 'pie' || Config.ChartType === 'donut') {
        const minPieDiameter = hasActiveCallout
            ? MIN_LANDSCAPE_PIE_DIAMETER_WITH_CALLOUT
            : MIN_LANDSCAPE_PIE_DIAMETER;
        const pieDiameter = CompactLandscape
            ? Math.min(MAX_LANDSCAPE_PIE_DIAMETER, Math.max(minPieDiameter, svgHeight - 24))
            : PIE_DIAMETER;
        return (
            <PieOrDonutChartView
                Projection={Projection}
                IsDonut={Config.ChartType === 'donut'}
                Diameter={pieDiameter}
                Title={CompactLandscape ? null : Title}
                ShowLegend={ShowLegend}
                SelectedIdx={selectedIdx}
                OnSelect={setSelectedIdx}
                OnDrillDownCategory={OnDrillDownCategory}
            />
        );
    }

    // Cartesian charts: bar, line, area, dual-axis combo
    const firstSecondaryIdx = Projection.Series.findIndex((s) => s.AxisIndex === 1);
    const hasSecondaryAxis = firstSecondaryIdx >= 0;
    const secondaryAxisColor = ChartColorAt(hasSecondaryAxis ? firstSecondaryIdx : 1, Colors);
    const primarySeries = Projection.Series.filter((s) => (s.AxisIndex ?? 0) === 0);
    const secondarySeries = Projection.Series.filter((s) => s.AxisIndex === 1);
    const rawPrimaryBounds = computeAxisBounds(primarySeries.length > 0 ? primarySeries : Projection.Series);
    const rawSecondaryBounds = hasSecondaryAxis ? computeAxisBounds(secondarySeries) : rawPrimaryBounds;
    const aligned = hasSecondaryAxis
        ? alignDualAxisBounds(rawPrimaryBounds, rawSecondaryBounds)
        : { Primary: rawPrimaryBounds, Secondary: rawSecondaryBounds };
    const primaryBounds = aligned.Primary;
    const secondaryBounds = aligned.Secondary;

    const padRight = hasSecondaryAxis ? PAD_RIGHT_DUAL : PAD_RIGHT_SINGLE;
    const slotFloorPx =
        Projection.Categories.length > COMPACT_CATEGORY_FIT_LIMIT
            ? SCROLLABLE_CATEGORY_SLOT_PX
            : MIN_CATEGORY_SLOT_PX;
    const minSvgWidth = Math.max(Width, PAD_LEFT + padRight + Projection.Categories.length * slotFloorPx);
    const plotW = Math.max(1, minSvgWidth - PAD_LEFT - padRight);
    const plotH = Math.max(1, svgHeight - padTop - padBottom);
    const baselineY = padTop + plotH;
    const categoryCount = Projection.Categories.length;
    const slotW = plotW / Math.max(1, categoryCount);

    const yFor = (val: number, axisIndex: 0 | 1): number => {
        const bounds = axisIndex === 1 ? secondaryBounds : primaryBounds;
        const range = bounds.Max - bounds.Min || 1;
        return padTop + plotH * (1 - (val - bounds.Min) / range);
    };

    const barSeriesList = Projection.Series.map((s, originalIdx) => ({ Series: s, ColorIdx: originalIdx })).filter(
        ({ Series }) =>
            Series.SeriesRenderType === 'bar' ||
            (!Series.SeriesRenderType && Config.ChartType === 'bar'),
    );
    const lineOrAreaSeriesList = Projection.Series.map((s, originalIdx) => ({ Series: s, ColorIdx: originalIdx })).filter(
        ({ Series }) =>
            Series.SeriesRenderType === 'line' ||
            Series.SeriesRenderType === 'area' ||
            (!Series.SeriesRenderType && (Config.ChartType === 'line' || Config.ChartType === 'area')),
    );

    const yTickFractions = [0, 0.5, 1];
    const shouldDrawDataLabels = ShowDataLabels && categoryCount <= 14;

    return (
        <View
            style={[styles.container, CompactLandscape && styles.containerLandscape]}
            testID={`view-chart-${Config.ChartType}`}
        >
            {Title && !CompactLandscape ? <Text style={styles.title}>{Title}</Text> : null}

            {(PrimaryAxisLabel || (hasSecondaryAxis && SecondaryAxisLabel)) ? (
                <View style={styles.axisHeaderRow}>
                    <Text style={styles.axisHeaderText} numberOfLines={1}>
                        {PrimaryAxisLabel ?? primarySeries[0]?.Name ?? ''}
                    </Text>
                    {hasSecondaryAxis ? (
                        <Text style={[styles.axisHeaderText, { color: secondaryAxisColor }]} numberOfLines={1}>
                            {SecondaryAxisLabel ?? secondarySeries[0]?.Name ?? ''}
                        </Text>
                    ) : null}
                </View>
            ) : null}

            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={minSvgWidth > Width}
                contentContainerStyle={styles.scrollContent}
            >
                <Svg width={minSvgWidth} height={svgHeight}>
                    {/* Horizontal gridlines + Primary & Secondary Y-axis ticks */}
                    {yTickFractions.map((frac, idx) => {
                        const y = padTop + plotH * (1 - frac);
                        const primaryVal = primaryBounds.Min + (primaryBounds.Max - primaryBounds.Min) * frac;
                        const secondaryVal = secondaryBounds.Min + (secondaryBounds.Max - secondaryBounds.Min) * frac;
                        return (
                            <G key={`grid-${idx}`}>
                                <Line
                                    x1={PAD_LEFT}
                                    y1={y}
                                    x2={minSvgWidth - padRight}
                                    y2={y}
                                    stroke={Colors.line2}
                                    strokeWidth={idx === 0 ? 1 : 0.7}
                                    strokeDasharray={idx === 0 ? undefined : '3,3'}
                                />
                                <SvgText
                                    x={PAD_LEFT - 6}
                                    y={y + 3}
                                    fill={Colors.ink3}
                                    fontSize={10}
                                    textAnchor="end"
                                >
                                    {FormatCompactChartValue(primaryVal)}
                                </SvgText>
                                {hasSecondaryAxis ? (
                                    <SvgText
                                        x={minSvgWidth - padRight + 6}
                                        y={y + 3}
                                        fill={secondaryAxisColor}
                                        fontSize={10}
                                        textAnchor="start"
                                    >
                                        {FormatCompactChartValue(secondaryVal)}
                                    </SvgText>
                                ) : null}
                            </G>
                        );
                    })}

                    {/* Selected category vertical highlight */}
                    {selectedIdx !== null && selectedIdx >= 0 && selectedIdx < categoryCount ? (
                        <Rect
                            x={PAD_LEFT + selectedIdx * slotW}
                            y={padTop}
                            width={slotW}
                            height={plotH}
                            fill={Colors.brandSoft}
                            opacity={0.45}
                            rx={4}
                        />
                    ) : null}

                    {/* Bar series (primary or grouped) */}
                    {barSeriesList.map(({ Series, ColorIdx }, barGroupIdx) => {
                        const axisIndex: 0 | 1 = Series.AxisIndex ?? 0;
                        const groupWidth = Math.min(slotW * 0.68, 44);
                        const singleBarW = Math.max(6, groupWidth / Math.max(1, barSeriesList.length) - 2);
                        const color = ChartColorAt(ColorIdx, Colors);
                        const barDataNumbers = Series.Data.map((v) =>
                            typeof v === 'number' && Number.isFinite(v) ? v : null,
                        );
                        let peakIdx = -1;
                        let peakVal = -Infinity;
                        barDataNumbers.forEach((v, i) => {
                            if (v !== null && v > peakVal) {
                                peakVal = v;
                                peakIdx = i;
                            }
                        });
                        const labelStep = slotW < COMPACT_LABEL_SLOT_THRESHOLD_PX ? 2 : 1;
                        return (
                            <G key={`bars-${Series.Name}-${ColorIdx}`}>
                                {Series.Data.map((val, catIdx) => {
                                    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
                                    const centerX = PAD_LEFT + catIdx * slotW + slotW / 2;
                                    const barX =
                                        centerX -
                                        groupWidth / 2 +
                                        barGroupIdx * (groupWidth / Math.max(1, barSeriesList.length)) +
                                        1;
                                    const valY = yFor(val, axisIndex);
                                    const zeroY = yFor(0, axisIndex);
                                    const rectY = Math.min(valY, zeroY);
                                    const barH = Math.max(2, Math.abs(zeroY - valY));
                                    const labelY =
                                        val < 0
                                            ? Math.min(baselineY - 2, rectY + barH + 11)
                                            : Math.max(12, rectY - 4);
                                    const showBarLabel =
                                        shouldDrawDataLabels &&
                                        barSeriesList.length === 1 &&
                                        (labelStep === 1 || catIdx === peakIdx || catIdx % labelStep === 0);
                                    return (
                                        <G key={`bar-${catIdx}`}>
                                            <Rect
                                                x={barX}
                                                y={rectY}
                                                width={singleBarW}
                                                height={barH}
                                                rx={4}
                                                fill={color}
                                                opacity={selectedIdx === null || selectedIdx === catIdx ? 0.92 : 0.45}
                                            />
                                            {showBarLabel ? (
                                                <SvgText
                                                    x={barX + singleBarW / 2}
                                                    y={labelY}
                                                    fill={Colors.ink2}
                                                    fontSize={labelStep === 1 ? 9.5 : 8.5}
                                                    fontWeight="600"
                                                    textAnchor="middle"
                                                >
                                                    {FormatCompactChartValue(val)}
                                                </SvgText>
                                            ) : null}
                                        </G>
                                    );
                                })}
                            </G>
                        );
                    })}

                    {/* Line / Area series (including secondary combo line) */}
                    {lineOrAreaSeriesList.map(({ Series, ColorIdx }) => {
                        const axisIndex: 0 | 1 = Series.AxisIndex ?? 0;
                        const isArea = Series.SeriesRenderType === 'area' || Config.ChartType === 'area';
                        const color = ChartColorAt(ColorIdx, Colors);
                        const points: Array<{ x: number; y: number; val: number; catIdx: number }> = [];
                        Series.Data.forEach((val, catIdx) => {
                            if (typeof val !== 'number' || !Number.isFinite(val)) return;
                            const x = PAD_LEFT + catIdx * slotW + slotW / 2;
                            const y = yFor(val, axisIndex);
                            points.push({ x, y, val, catIdx });
                        });
                        if (points.length === 0) return null;

                        const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
                        const areaBaseY = Math.max(padTop, Math.min(baselineY, yFor(0, axisIndex)));
                        const areaPath =
                            isArea && points.length > 1
                                ? `${linePath} L${points[points.length - 1].x},${areaBaseY} L${points[0].x},${areaBaseY} Z`
                                : '';

                        return (
                            <G key={`line-${Series.Name}-${ColorIdx}`}>
                                {areaPath ? <Path d={areaPath} fill={color} opacity={0.14} /> : null}
                                {points.length > 1 ? (
                                    <Path d={linePath} fill="none" stroke={color} strokeWidth={2.4} />
                                ) : null}
                                {points.map((p) => (
                                    <G key={`pt-${p.catIdx}`}>
                                        <Circle
                                            cx={p.x}
                                            cy={p.y}
                                            r={selectedIdx === p.catIdx ? 4.8 : 3.4}
                                            fill={Colors.surface}
                                            stroke={color}
                                            strokeWidth={2.2}
                                        />
                                        {shouldDrawDataLabels && barSeriesList.length === 0 && lineOrAreaSeriesList.length === 1 ? (
                                            <SvgText
                                                x={p.x}
                                                y={Math.max(12, p.y - 7)}
                                                fill={color}
                                                fontSize={9.5}
                                                fontWeight="600"
                                                textAnchor="middle"
                                            >
                                                {FormatCompactChartValue(p.val)}
                                            </SvgText>
                                        ) : null}
                                    </G>
                                ))}
                            </G>
                        );
                    })}

                    {/* X-axis category labels + transparent hit zones */}
                    {Projection.Categories.map((cat, idx) => {
                        const centerX = PAD_LEFT + idx * slotW + slotW / 2;
                        const maxTicks = Math.max(3, Math.floor(plotW / 54));
                        const step = categoryCount > maxTicks ? Math.ceil(categoryCount / maxTicks) : 1;
                        const isLast = idx === categoryCount - 1;
                        const isTooCloseBeforeLast = !isLast && step > 1 && idx >= categoryCount - 2;
                        const showTick = isLast || (idx % step === 0 && !isTooCloseBeforeLast);
                        return (
                            <G key={`x-${idx}`}>
                                {showTick ? (
                                    <SvgText
                                        x={centerX}
                                        y={baselineY + 15}
                                        fill={selectedIdx === idx ? Colors.brand : Colors.ink3}
                                        fontSize={9.5}
                                        fontWeight={selectedIdx === idx ? '700' : '400'}
                                        textAnchor="middle"
                                    >
                                        {truncateLabel(cat, 8)}
                                    </SvgText>
                                ) : null}
                                <Rect
                                    x={PAD_LEFT + idx * slotW}
                                    y={padTop}
                                    width={slotW}
                                    height={plotH + padBottom}
                                    fill="transparent"
                                    onPress={() => setSelectedIdx((prev) => (prev === idx ? null : idx))}
                                />
                            </G>
                        );
                    })}
                </Svg>
            </ScrollView>

            {/* Interactive category detail callout */}
            {selectedIdx !== null && Projection.Categories[selectedIdx] ? (
                <View style={styles.callout} testID="view-chart-callout">
                    <View style={styles.calloutHeader}>
                        <Text style={styles.calloutTitle}>{Projection.Categories[selectedIdx]}</Text>
                        {OnDrillDownCategory && Projection.CategoryIsOverflow[selectedIdx] !== true ? (
                            <Pressable
                                testID="view-chart-drilldown-btn"
                                accessibilityRole="button"
                                accessibilityLabel={`View records for ${Projection.Categories[selectedIdx]}`}
                                style={styles.drilldownBtn}
                                onPress={() =>
                                    OnDrillDownCategory(
                                        Projection.Categories[selectedIdx],
                                        Projection.CategoryIsOverflow[selectedIdx] === true,
                                    )
                                }
                            >
                                <Text style={styles.drilldownBtnText}>View records</Text>
                            </Pressable>
                        ) : null}
                    </View>
                    <View style={styles.calloutRow}>
                        {Projection.Series.map((s, sIdx) => {
                            const v = s.Data[selectedIdx];
                            return (
                                <View key={`${s.Name}-${sIdx}`} style={styles.calloutMetric}>
                                    <View style={[styles.swatch, { backgroundColor: ChartColorAt(sIdx, Colors) }]} />
                                    <Text style={styles.calloutLabel}>{s.Name}:</Text>
                                    <Text style={styles.calloutValue}>
                                        {typeof v === 'number' ? formatExactValue(v) : '—'}
                                    </Text>
                                </View>
                            );
                        })}
                    </View>
                </View>
            ) : null}

            {/* Legend */}
            {ShowLegend && Projection.Series.length > 0 ? (
                <View style={styles.legendWrap} testID="view-chart-legend">
                    {Projection.Series.map((s, idx) => {
                        const isLine =
                            s.SeriesRenderType === 'line' ||
                            (!s.SeriesRenderType && Config.ChartType === 'line');
                        const color = ChartColorAt(idx, Colors);
                        return (
                            <View key={`legend-${s.Name}-${idx}`} style={styles.legendItem}>
                                {isLine ? (
                                    <View style={[styles.legendLine, { backgroundColor: color }]} />
                                ) : (
                                    <View style={[styles.swatch, { backgroundColor: color }]} />
                                )}
                                <Text style={styles.legendText} numberOfLines={1}>
                                    {s.Name}
                                    {hasSecondaryAxis ? (s.AxisIndex === 1 ? ' (Right)' : ' (Left)') : ''}
                                </Text>
                            </View>
                        );
                    })}
                </View>
            ) : null}
        </View>
    );
}

// ---------------------------------------------------------------------------
// Pie / Donut chart sub-renderer
// ---------------------------------------------------------------------------

const MAX_PIE_SLICES = 10; // Keeps mobile pie/donut slices and legend 1-to-1 readable

function PieOrDonutChartView({
    Projection,
    IsDonut,
    Diameter,
    Title,
    ShowLegend,
    SelectedIdx,
    OnSelect,
    OnDrillDownCategory,
}: {
    Projection: ChartProjection;
    IsDonut: boolean;
    Diameter: number;
    Title?: string | null;
    ShowLegend: boolean;
    SelectedIdx: number | null;
    OnSelect: (idx: number | null) => void;
    OnDrillDownCategory?: (category: string, isOverflow?: boolean) => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const values = Projection.Series[0]?.Data ?? [];
    const positiveItems: Array<{ Label: string; Value: number; IsOverflow: boolean }> = [];
    for (let idx = 0; idx < Projection.Categories.length; idx++) {
        const raw = values[idx];
        if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
            positiveItems.push({
                Label: Projection.Categories[idx],
                Value: raw,
                IsOverflow: Projection.CategoryIsOverflow[idx] === true,
            });
        }
    }
    const total = positiveItems.reduce((sum, item) => sum + item.Value, 0);
    if (positiveItems.length === 0 || total <= 0) {
        return (
            <View style={styles.emptyBox} testID="view-chart-empty">
                <Text style={styles.emptyTitle}>No positive values to chart</Text>
                <Text style={styles.emptyText}>
                    Pie and donut charts require at least one positive value.
                </Text>
            </View>
        );
    }

    // Group trailing slices past MAX_PIE_SLICES into synthetic overflow "Other" so slices and legend match 1-to-1.
    const items =
        positiveItems.length > MAX_PIE_SLICES
            ? [
                  ...positiveItems.slice(0, MAX_PIE_SLICES - 1),
                  {
                      Label: 'Other',
                      Value: positiveItems
                          .slice(MAX_PIE_SLICES - 1)
                          .reduce((acc, item) => acc + item.Value, 0),
                      IsOverflow: true,
                  },
              ]
            : positiveItems;

    const radius = Diameter / 2;
    const inner = IsDonut ? radius * PIE_INNER_RATIO : 0;

    let cursor = -90;
    const slices = items.map((item, idx) => {
        const fraction = item.Value / total;
        const sweep = fraction >= 0.9999 ? 359.9 : fraction * 360;
        const start = cursor;
        const end = cursor + sweep;
        cursor = end;
        return { item, idx, fraction, path: slicePath(radius, radius, inner, start, end) };
    });

    return (
        <View style={styles.container} testID={`view-chart-${IsDonut ? 'donut' : 'pie'}`}>
            {Title ? <Text style={styles.title}>{Title}</Text> : null}
            <View style={styles.pieRow}>
                <Svg width={Diameter} height={Diameter}>
                    {slices.map((s) => (
                        <Path
                            key={`slice-${s.idx}`}
                            d={s.path}
                            fill={ChartColorAt(s.idx, Colors)}
                            opacity={SelectedIdx === null || SelectedIdx === s.idx ? 1 : 0.45}
                            onPress={() => OnSelect(SelectedIdx === s.idx ? null : s.idx)}
                        />
                    ))}
                </Svg>
                {ShowLegend ? (
                    <View style={styles.pieLegend}>
                        {items.map((item, idx) => (
                            <Pressable
                                key={`pie-leg-${idx}`}
                                style={styles.pieLegendRow}
                                onPress={() => OnSelect(SelectedIdx === idx ? null : idx)}
                            >
                                <View style={[styles.swatch, { backgroundColor: ChartColorAt(idx, Colors) }]} />
                                <Text style={styles.pieLegendLabel} numberOfLines={1}>
                                    {item.Label}
                                </Text>
                                <Text style={styles.pieLegendVal}>
                                    {FormatCompactChartValue(item.Value)} ({Math.round((item.Value / total) * 100)}%)
                                </Text>
                            </Pressable>
                        ))}
                    </View>
                ) : null}
            </View>
            {SelectedIdx !== null && items[SelectedIdx] ? (
                <View style={styles.callout} testID="view-chart-callout">
                    <View style={styles.calloutHeader}>
                        <Text style={styles.calloutTitle}>{items[SelectedIdx].Label}</Text>
                        {OnDrillDownCategory && !items[SelectedIdx].IsOverflow ? (
                            <Pressable
                                testID="view-chart-drilldown-btn"
                                accessibilityRole="button"
                                accessibilityLabel={`View records for ${items[SelectedIdx].Label}`}
                                style={styles.drilldownBtn}
                                onPress={() =>
                                    OnDrillDownCategory(items[SelectedIdx].Label, items[SelectedIdx].IsOverflow)
                                }
                            >
                                <Text style={styles.drilldownBtnText}>View records</Text>
                            </Pressable>
                        ) : null}
                    </View>
                    <Text style={styles.calloutValue}>
                        {formatExactValue(items[SelectedIdx].Value)} ({Math.round((items[SelectedIdx].Value / total) * 100)}%)
                    </Text>
                </View>
            ) : null}
        </View>
    );
}

function slicePath(center: number, radius: number, inner: number, startDeg: number, endDeg: number): string {
    const largeArc = endDeg - startDeg > 180 ? 1 : 0;
    const o0 = polar(center, radius, startDeg);
    const o1 = polar(center, radius, endDeg);
    if (inner <= 0) {
        return `M${center},${center} L${o0.x},${o0.y} A${radius},${radius} 0 ${largeArc} 1 ${o1.x},${o1.y} Z`;
    }
    const i1 = polar(center, inner, endDeg);
    const i0 = polar(center, inner, startDeg);
    return [
        `M${o0.x},${o0.y}`,
        `A${radius},${radius} 0 ${largeArc} 1 ${o1.x},${o1.y}`,
        `L${i1.x},${i1.y}`,
        `A${inner},${inner} 0 ${largeArc} 0 ${i0.x},${i0.y}`,
        'Z',
    ].join(' ');
}

function polar(center: number, radius: number, degrees: number): { x: number; y: number } {
    const rad = (degrees * Math.PI) / 180;
    return { x: center + radius * Math.cos(rad), y: center + radius * Math.sin(rad) };
}

// ---------------------------------------------------------------------------
// Scatter chart sub-renderer
// ---------------------------------------------------------------------------

function ScatterChartView({
    Projection,
    Width,
    Height,
    CompactLandscape,
    Title,
    ShowLegend,
}: {
    Projection: ChartProjection;
    Width: number;
    Height: number;
    CompactLandscape: boolean;
    Title?: string | null;
    ShowLegend: boolean;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const rawPoints = Projection.ScatterPoints ?? [];
    const points = rawPoints.filter((p) => Number.isFinite(p.X) && Number.isFinite(p.Y));
    if (points.length === 0) {
        return (
            <View style={styles.emptyBox} testID="view-chart-empty">
                <Text style={styles.emptyTitle}>No scatter points</Text>
                <Text style={styles.emptyText}>No numeric XY records matched this view.</Text>
            </View>
        );
    }

    // Iterative min/max scan avoids Math.min(...xs) call-stack RangeError on Hermes for large datasets.
    let minX = points[0].X;
    let maxX = points[0].X;
    let minY = points[0].Y;
    let maxY = points[0].Y;
    for (let i = 1; i < points.length; i++) {
        const pt = points[i];
        if (pt.X < minX) minX = pt.X;
        if (pt.X > maxX) maxX = pt.X;
        if (pt.Y < minY) minY = pt.Y;
        if (pt.Y > maxY) maxY = pt.Y;
    }
    const padTop = CompactLandscape ? PAD_TOP_LANDSCAPE : PAD_TOP;
    const padBottom = CompactLandscape ? PAD_BOTTOM_LANDSCAPE : PAD_BOTTOM;
    const rangeX = maxX - minX || 1;
    const rangeY = maxY - minY || 1;
    const plotW = Math.max(1, Width - PAD_LEFT - PAD_RIGHT_SINGLE);
    const plotH = Math.max(1, Height - padTop - padBottom);

    const toSvgX = (x: number): number => PAD_LEFT + ((x - minX) / rangeX) * plotW;
    const toSvgY = (y: number): number => padTop + plotH * (1 - (y - minY) / rangeY);
    const seriesNames = Array.from(new Set(points.map((p) => p.Series)));

    return (
        <View
            style={[styles.container, CompactLandscape && styles.containerLandscape]}
            testID="view-chart-scatter"
        >
            {Title ? <Text style={styles.title}>{Title}</Text> : null}
            <Svg width={Width} height={Height}>
                <Line
                    x1={PAD_LEFT}
                    y1={padTop + plotH}
                    x2={Width - PAD_RIGHT_SINGLE}
                    y2={padTop + plotH}
                    stroke={Colors.line2}
                    strokeWidth={1}
                />
                <SvgText x={PAD_LEFT - 6} y={padTop + 6} fill={Colors.ink3} fontSize={10} textAnchor="end">
                    {FormatCompactChartValue(maxY)}
                </SvgText>
                <SvgText x={PAD_LEFT - 6} y={padTop + plotH} fill={Colors.ink3} fontSize={10} textAnchor="end">
                    {FormatCompactChartValue(minY)}
                </SvgText>
                {points.slice(0, 300).map((pt, idx) => {
                    const sIdx = Math.max(0, seriesNames.indexOf(pt.Series));
                    return (
                        <Circle
                            key={`sc-${idx}`}
                            cx={toSvgX(pt.X)}
                            cy={toSvgY(pt.Y)}
                            r={3.5}
                            fill={ChartColorAt(sIdx, Colors)}
                            opacity={0.78}
                        />
                    );
                })}
                {Projection.Trendline ? (
                    <Line
                        x1={toSvgX(Projection.Trendline.StartX)}
                        y1={toSvgY(Projection.Trendline.StartY)}
                        x2={toSvgX(Projection.Trendline.EndX)}
                        y2={toSvgY(Projection.Trendline.EndY)}
                        stroke={Colors.ink2}
                        strokeWidth={1.6}
                        strokeDasharray="4,3"
                    />
                ) : null}
            </Svg>
            {ShowLegend && seriesNames.length > 1 ? (
                <View style={styles.legendWrap}>
                    {seriesNames.map((name, idx) => (
                        <View key={name} style={styles.legendItem}>
                            <View style={[styles.swatch, { backgroundColor: ChartColorAt(idx, Colors) }]} />
                            <Text style={styles.legendText}>{name}</Text>
                        </View>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        container: {
            gap: 8,
        },
        containerLandscape: {
            gap: 4,
        },
        title: {
            fontSize: Type.body,
            fontWeight: Type.semibold,
            color: Colors.ink,
        },
        axisHeaderRow: {
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
        },
        axisHeaderText: {
            fontSize: 11,
            fontWeight: Type.semibold,
            color: Colors.ink3,
        },
        scrollContent: {
            paddingRight: 4,
        },
        callout: {
            backgroundColor: Colors.surface2,
            borderRadius: Radius.md,
            paddingHorizontal: 11,
            paddingVertical: 8,
            gap: 4,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        calloutHeader: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
        },
        calloutTitle: {
            flex: 1,
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
        },
        drilldownBtn: {
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brand,
        },
        drilldownBtnText: {
            fontSize: 11.5,
            fontWeight: Type.semibold,
            color: Colors.inverse,
        },
        calloutRow: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 10,
        },
        calloutMetric: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
        },
        calloutLabel: {
            fontSize: 12,
            color: Colors.ink3,
        },
        calloutValue: {
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
        },
        legendWrap: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 12,
            paddingTop: 2,
        },
        legendItem: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            maxWidth: '48%',
        },
        legendLine: {
            width: 14,
            height: 3,
            borderRadius: 2,
        },
        legendText: {
            fontSize: 12,
            color: Colors.ink2,
            flexShrink: 1,
        },
        swatch: {
            width: 10,
            height: 10,
            borderRadius: 3,
        },
        pieRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: Spacing.md,
        },
        pieLegend: {
            flex: 1,
            gap: 6,
        },
        pieLegendRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
        },
        pieLegendLabel: {
            flex: 1,
            fontSize: 12,
            color: Colors.ink2,
        },
        pieLegendVal: {
            fontSize: 11.5,
            fontWeight: Type.semibold,
            color: Colors.ink3,
        },
        emptyBox: {
            paddingVertical: 28,
            paddingHorizontal: 16,
            alignItems: 'center',
            gap: 4,
        },
        emptyTitle: {
            fontSize: 14.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
        },
        emptyText: {
            fontSize: 12.5,
            color: Colors.ink3,
            textAlign: 'center',
        },
    });
