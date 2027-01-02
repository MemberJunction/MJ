import { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import { HtmlRenderer } from '@/components/artifacts/html-renderer';
import { Chart } from '@/components/charts/Chart';
import { ViewChart } from '@/components/charts/ViewChart';
import { Icons } from '@/components/Icon';
import { HighlightCode } from '@/components/markdown/highlight';
import type { LoadedArtifact } from '@/data/services/artifacts';
import { DesktopFallback } from '@/interactive/InteractiveComponentRenderer';
import { ComponentRenderer } from '@/interactive/ComponentRenderer';
import { ResolveMobileArtifactRenderer } from '@/artifacts/BaseMobileArtifactRenderer';
import { HtmlWebViewRenderer, ShouldUseHtmlWebView } from '@/artifacts/HtmlWebViewRenderer';
import { IsDataArtifact } from '@/artifacts/renderers/data-artifact-match';
import { DataArtifactView } from '@/artifacts/renderers/DataArtifactView';
import { DiagramArtifactView } from '@/artifacts/renderers/DiagramArtifactView';
import { JsonInspectorView } from '@/artifacts/renderers/JsonInspectorView';
import {
    MarkdownDocumentView,
    RichDocumentArtifactView,
} from '@/artifacts/renderers/RichDocumentArtifactView';
import { SlideDeckArtifactView } from '@/artifacts/renderers/SlideDeckArtifactView';
import { SpreadsheetArtifactView } from '@/artifacts/renderers/SpreadsheetArtifactView';
import { MobileUserViewViewer } from '@/explorer/MobileUserViewViewer';
import {
    ComputeChartCanvasWidth,
    MIN_CHART_CANVAS_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * @fileoverview Rendering an artifact's CONTENT, wherever it is being shown (full-screen
 * Mobile Artifact Viewer modal, Library drill-down, Chat sheet, `/artifact/[id]` route,
 * or dashboard panels).
 *
 * Dispatches every MJ artifact kind to its real native viewer — NEVER dumping raw JSON
 * for Docs, Sheets, Slides, Diagrams, Workflows, Whiteboards, ECharts Charts, Data/Queries,
 * User Views, HTML, or Reports:
 * - **User View**: live {@link MobileUserViewViewer} (Chart / Cards / Table + Open in Data Explorer)
 * - **MJ Docs / Rich Text / Narrative Reports / ML Results / Media Briefs**: {@link RichDocumentArtifactView}
 * - **MJ Sheets / Workbooks / CSV**: {@link SpreadsheetArtifactView}
 * - **MJ Slides / Presentations**: {@link SlideDeckArtifactView}
 * - **MJ Diagrams / Workflows / Whiteboards / Mermaid**: {@link DiagramArtifactView}
 * - **Data / Query Builder / Search Result Set**: {@link DataArtifactView} (Chart / Cards / Table + Open Query)
 * - **Charts (Chart.js / ECharts / multi-series)**: {@link ViewChart} / {@link Chart}
 * - **HTML / Interactive Web / Components**: sandboxed {@link HtmlWebViewRenderer} / {@link ComponentRenderer}
 * - **Markdown Documents**: {@link MarkdownDocumentView} (frontmatter + live `:::mj-block` cards + MarkdownView)
 * - **Genuine arbitrary JSON**: structured collapsible {@link JsonInspectorView} with `Raw JSON` toggle
 */

/** Horizontal padding a host applies around this content, used to size charts. */
const BODY_PADDING = 16; // Matches screen horizontal scroll padding
/** Combined left + right inner padding of `styles.chartCard` (14px * 2). */
const CHART_CARD_HORIZONTAL_PADDING_PX = 28; // Subtracted from card outer width to derive SVG canvas width

/** Props for {@link ArtifactContentView}. */
export interface ArtifactContentViewProps {
    readonly artifact: LoadedArtifact; // case-violation-ok-legacy-back-compat: existing prop name consumed by dashboard panels and routes
    /** Optional callback invoked before navigating out (e.g. to dismiss a modal sheet). */
    readonly OnBeforeNavigate?: () => void;
    /** Optional callback invoked when the user switches worksheet tabs inside a spreadsheet artifact. */
    readonly OnActiveSheetChange?: (sheetIndex: number) => void;
    /** Whether User View artifacts show the 1-tap "Open in Data Explorer" button (default true). */
    readonly ShowOpenInExplorer?: boolean;
    /**
     * Optional outer container width cap (px) when rendered inside a width-constrained column
     * (such as the 760pt landscape tablet reading column in `MobileArtifactViewer`) so native
     * SVG charts size to the actual container instead of overflowing the right edge.
     */
    readonly ContainerWidth?: number;
}

/**
 * Dispatches a loaded artifact to its native renderer.
 */
export function ArtifactContentView({
    artifact,
    OnBeforeNavigate,
    OnActiveSheetChange,
    ShowOpenInExplorer = true,
    ContainerWidth,
}: ArtifactContentViewProps) {
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const [measuredChartCardWidth, setMeasuredChartCardWidth] = useState<number | null>(null);

    useEffect(() => {
        setMeasuredChartCardWidth(null);
    }, [viewport.Width, viewport.Height, ContainerWidth]);

    const contentWidth = ComputeChartCanvasWidth({
        ViewportWidth: viewport.Width,
        LeftInset: viewport.Insets.left,
        RightInset: viewport.Insets.right,
        HorizontalPadding: BODY_PADDING * 2,
        MaxWidth: ContainerWidth,
    });
    const effectiveChartCardWidth =
        measuredChartCardWidth !== null && measuredChartCardWidth > 0
            ? Math.min(measuredChartCardWidth, contentWidth)
            : contentWidth;
    const chartCanvasWidth = Math.max(
        MIN_CHART_CANVAS_WIDTH_PX,
        effectiveChartCardWidth - CHART_CARD_HORIZONTAL_PADDING_PX,
    );

    if (artifact.kind === 'desktop-fallback') {
        return (
            <DesktopFallback
                reason={artifact.FallbackReason ?? 'This artifact is best viewed on desktop.'}
            />
        );
    }

    // Live User View artifacts (both explicit `User View` type and `Data` artifacts carrying
    // `userViewId` / `source: 'view'`) render directly with MobileUserViewViewer.
    if (artifact.kind === 'user-view' && artifact.UserViewRef) {
        return (
            <MobileUserViewViewer
                Target={{
                    ViewID: artifact.UserViewRef.ViewID,
                    EntityName: artifact.UserViewRef.EntityName,
                    ExtraFilter: artifact.UserViewRef.ExtraFilter,
                    ViewTypeOverride: artifact.UserViewRef.ViewType,
                    TitleOverride: artifact.UserViewRef.Title ?? artifact.name,
                }}
                ShowOpenInExplorer={ShowOpenInExplorer}
                OnBeforeNavigate={OnBeforeNavigate}
            />
        );
    }

    const Registered = ResolveMobileArtifactRenderer(artifact.TypeName, artifact.ContentType);
    const hasSpecializedKindOverData =
        IsDataArtifact(artifact.TypeName, artifact.ContentType) &&
        (artifact.kind === 'chart' ||
            artifact.kind === 'spreadsheet' ||
            artifact.kind === 'slide-deck' ||
            artifact.kind === 'diagram' ||
            artifact.kind === 'rich-doc');
    if (Registered && !hasSpecializedKindOverData) {
        return (
            <Registered
                TypeName={artifact.TypeName}
                ContentType={artifact.ContentType}
                Content={artifact.content}
                Name={artifact.name}
                OnBeforeNavigate={OnBeforeNavigate}
            />
        );
    }

    switch (artifact.kind) {
        case 'spreadsheet':
            return artifact.Workbook ? (
                <SpreadsheetArtifactView Workbook={artifact.Workbook} OnActiveSheetChange={OnActiveSheetChange} />
            ) : (
                <JsonInspectorView Value={artifact.Json} RawJson={artifact.content} />
            );
        case 'slide-deck':
            return artifact.SlideDeck ? (
                <SlideDeckArtifactView Deck={artifact.SlideDeck} OnBeforeNavigate={OnBeforeNavigate} />
            ) : (
                <JsonInspectorView Value={artifact.Json} RawJson={artifact.content} />
            );
        case 'diagram':
            return artifact.Diagram ? (
                <DiagramArtifactView Diagram={artifact.Diagram} />
            ) : (
                <JsonInspectorView Value={artifact.Json} RawJson={artifact.content} />
            );
        case 'rich-doc':
            return artifact.RichDoc ? (
                <RichDocumentArtifactView Document={artifact.RichDoc} OnBeforeNavigate={OnBeforeNavigate} />
            ) : (
                <JsonInspectorView Value={artifact.Json} RawJson={artifact.content} />
            );
        case 'data':
            return (
                <DataArtifactView
                    TypeName={artifact.TypeName}
                    ContentType={artifact.ContentType}
                    Content={artifact.content}
                    Name={artifact.name}
                    OnBeforeNavigate={OnBeforeNavigate}
                />
            );
        case 'json-table': {
            const safeRows = (artifact.Rows ?? []).filter(
                (r): r is Record<string, unknown> => typeof r === 'object' && r !== null && !Array.isArray(r),
            );
            if (safeRows.length === 0) {
                return <JsonInspectorView Value={artifact.Json ?? artifact.Rows} RawJson={artifact.content} />;
            }
            return (
                <View style={styles.cards} testID="artifact-json-table">
                    {safeRows.slice(0, 100).map((row, idx) => {
                        const keys = Object.keys(row).slice(0, 6);
                        return (
                            <View key={idx} style={styles.recordCard}>
                                {keys.map((k) => (
                                    <View key={k} style={styles.cell}>
                                        <Text style={styles.cellKey}>{k}</Text>
                                        <Text style={styles.cellVal} numberOfLines={2}>
                                            {row[k] === null || row[k] === undefined ? '—' : String(row[k])}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                        );
                    })}
                </View>
            );
        }
        case 'json':
            return <JsonInspectorView Value={artifact.Json} RawJson={artifact.content} />;
        case 'chart':
            return artifact.chart ? (
                <View
                    style={styles.chartCard}
                    testID="artifact-chart-card"
                    onLayout={(event) => {
                        const width = Math.floor(event.nativeEvent.layout.width);
                        if (width > 0) {
                            setMeasuredChartCardWidth((prev) => (prev === width ? prev : width));
                        }
                    }}
                >
                    <View testID="artifact-chart-view">
                        {artifact.chart.MultiSeries ? (
                            <ViewChart
                                Projection={{
                                    Categories: [...artifact.chart.MultiSeries.Categories],
                                    CategoryIsOverflow: artifact.chart.MultiSeries.Categories.map(() => false),
                                    OverflowCategoryIndex: -1,
                                    Series: artifact.chart.MultiSeries.Series.map((s) => ({
                                        Name: s.Name,
                                        // Preserve missing points as NaN so ViewChart omits them rather than plotting false zeroes.
                                        Data: s.Data.map((v) => (v === null ? Number.NaN : v)),
                                        SeriesRenderType:
                                            (s.Kind ?? artifact.chart?.Kind) === 'line' ? 'line' : 'bar',
                                        AxisIndex: 0,
                                    })),
                                    AllSeriesNames: artifact.chart.MultiSeries.Series.map((s) => s.Name),
                                    GrandTotal: artifact.chart.MultiSeries.Series.reduce(
                                        (sum, s) =>
                                            sum +
                                            s.Data.reduce<number>(
                                                (a, b) => (typeof b === 'number' && Number.isFinite(b) ? a + b : a),
                                                0,
                                            ),
                                        0,
                                    ),
                                    TotalRecords: artifact.chart.MultiSeries.Categories.length,
                                    RestrictedByFls: false,
                                    TruncatedCategoryCount: 0,
                                }}
                                Config={{
                                    ChartType: artifact.chart.Kind === 'line' ? 'line' : 'bar',
                                    CategoryField: 'Category',
                                    ValueField: artifact.chart.MultiSeries.Series[0]?.Name,
                                    Op: 'sum',
                                }}
                                Width={chartCanvasWidth}
                                Title={artifact.chart.title}
                            />
                        ) : (
                            <Chart Spec={artifact.chart} Width={chartCanvasWidth} />
                        )}
                    </View>
                </View>
            ) : (
                <JsonInspectorView Value={artifact.Json} RawJson={artifact.content} />
            );
        case 'interactive':
            return <InteractiveArtifact artifact={artifact} />;
        case 'svg':
            return (
                <View style={styles.svgCard} testID="artifact-svg-view">
                    <SvgXml xml={artifact.content} width="100%" />
                </View>
            );
        case 'html':
            return ShouldUseHtmlWebView(artifact.content) ? (
                <HtmlWebViewRenderer Html={artifact.content} />
            ) : (
                <HtmlRenderer html={artifact.content} />
            );
        case 'code':
            return <CodeView code={artifact.content} language={artifact.Language} />;
        case 'markdown':
            return <MarkdownDocumentView Content={artifact.content} OnBeforeNavigate={OnBeforeNavigate} />;
        case 'text':
        default:
            return (
                <Text style={styles.text} selectable>
                    {artifact.content}
                </Text>
            );
    }
}

/**
 * Interactive artifact dispatcher.
 */
function InteractiveArtifact({ artifact }: { artifact: LoadedArtifact }) {
    if (!artifact.Spec) {
        return <DesktopFallback reason="This artifact does not contain a renderable component." />;
    }
    return <ComponentRenderer spec={artifact.Spec} />;
}

/**
 * Syntax-highlighted, horizontally-scrollable monospaced viewer with 1-click Copy
 * for SQL and Code artifacts.
 */
function CodeView({ code, language }: { code: string; language?: string }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [copied, setCopied] = useState(false);

    const handleCopy = useCallback(async () => {
        try {
            await Clipboard.setStringAsync(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch {
            // Non-fatal clipboard failure.
        }
    }, [code]);

    const label = language ? language.toUpperCase() : 'CODE';

    return (
        <View style={styles.codeCard} testID="artifact-code-view">
            <View style={styles.codeHeader}>
                <Text style={styles.codeLang}>{label}</Text>
                <Pressable
                    testID="artifact-code-copy-btn"
                    hitSlop={8}
                    style={styles.copyBtn}
                    accessibilityRole="button"
                    accessibilityLabel={copied ? 'Copied' : 'Copy code'}
                    onPress={() => void handleCopy()}
                >
                    {copied ? (
                        <Icons.Check size={13} color={Colors.positive} strokeWidth={2.5} />
                    ) : (
                        <Icons.Copy size={13} color={Colors.ink3} strokeWidth={2} />
                    )}
                    <Text style={[styles.copyText, copied && { color: Colors.positive }]}>
                        {copied ? 'Copied' : 'Copy'}
                    </Text>
                </Pressable>
            </View>
            <ScrollView
                horizontal
                directionalLockEnabled
                nestedScrollEnabled
                showsHorizontalScrollIndicator
                style={styles.codeScroll}
            >
                <Text style={styles.code} selectable>
                    {HighlightCode(code, language, Colors).map((run, i) => (
                        <Text key={i} style={{ color: run.Color }}>
                            {run.Text}
                        </Text>
                    ))}
                </Text>
            </ScrollView>
        </View>
    );
}

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        cards: { gap: 6 },
        recordCard: {
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            padding: 14,
            marginBottom: 6,
            ...Shadow.card,
        },
        cell: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 3 },
        cellKey: { fontSize: 12, color: Colors.ink3, flexShrink: 0, maxWidth: '45%' },
        cellVal: { fontSize: 13, color: Colors.ink, fontWeight: Type.medium, textAlign: 'right', flex: 1 },

        codeCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
        },
        codeHeader: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: 14,
            paddingVertical: 9,
            backgroundColor: Colors.surface2,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        codeLang: {
            fontSize: 11,
            fontWeight: Type.bold,
            color: Colors.ink2,
            letterSpacing: 0.6,
        },
        copyBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        copyText: {
            fontSize: 12,
            fontWeight: Type.semibold,
            color: Colors.ink2,
        },
        codeScroll: { backgroundColor: Colors.surface },
        code: {
            fontFamily: MONO_FONT,
            fontSize: 12.5,
            color: Colors.ink,
            padding: 14,
            lineHeight: 19,
        },
        chartCard: {
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            padding: 14,
            ...Shadow.card,
        },
        svgCard: {
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            padding: 12,
            alignItems: 'center',
            ...Shadow.card,
        },
        text: { fontSize: 15, color: Colors.ink, lineHeight: 23 },
    });
