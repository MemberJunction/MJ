import { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import { HtmlRenderer } from '@/components/artifacts/html-renderer';
import { Chart } from '@/components/charts/Chart';
import { Icons } from '@/components/Icon';
import { HighlightCode } from '@/components/markdown/highlight';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import type { LoadedArtifact } from '@/data/services/artifacts';
import { DesktopFallback } from '@/interactive/InteractiveComponentRenderer';
import { ComponentRenderer } from '@/interactive/ComponentRenderer';
import { ResolveMobileArtifactRenderer } from '@/artifacts/BaseMobileArtifactRenderer';
import { HtmlWebViewRenderer, ShouldUseHtmlWebView } from '@/artifacts/HtmlWebViewRenderer';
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
 * Mobile Artifact Viewer modal, `/artifact/[id]` route, or dashboard panels).
 *
 * Supports:
 * - **User View artifacts**: live {@link MobileUserViewViewer} (Chart/Combo Chart, Cards, Table)
 *   + 1-tap "Open in Data Explorer"
 * - **Registered renderers** (e.g. `Data` query artifacts via `DataArtifactRenderer`)
 * - **Markdown / Report / Document artifacts**: full `@memberjunction/markdown-core` {@link MarkdownView}
 * - **JSON / Code / SQL artifacts**: scrollable syntax-highlighted monospaced viewer with 1-click Copy
 * - **HTML / SVG / Interactive Chart / Component artifacts**: safe sandboxed WebView (`HtmlWebViewRenderer` /
 *   `ComponentRenderer`) or native `SvgXml` / `HtmlRenderer` / `Chart`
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
 * Dispatches a loaded artifact to its renderer.
 */
export function ArtifactContentView({
    artifact,
    OnBeforeNavigate,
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
    if (Registered) {
        return (
            <Registered
                TypeName={artifact.TypeName}
                ContentType={artifact.ContentType}
                Content={artifact.content}
                Name={artifact.name}
            />
        );
    }

    switch (artifact.kind) {
        case 'json-table':
            return (
                <View style={styles.cards}>
                    {(artifact.Rows ?? []).slice(0, 100).map((row, idx) => {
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
        case 'json':
            return <CodeView code={JSON.stringify(artifact.Json, null, 2)} language="json" />;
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
                    <Chart Spec={artifact.chart} Width={chartCanvasWidth} />
                </View>
            ) : (
                <CodeView code={JSON.stringify(artifact.Json ?? artifact.content, null, 2)} language="json" />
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
            return <MarkdownView value={artifact.content} />;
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
 * for JSON, SQL, and Code artifacts.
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
