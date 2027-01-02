/**
 * @fileoverview Native React Native renderers for:
 * - Rich text JSON documents (ProseMirror / TipTap `{ type: 'doc', content }`, EditorJS `{ blocks }`)
 * - Narrative JSON reports (`Research Content`, `Marketing Content`, `ML Experiment Results`)
 * - Media Production briefs & storyboards (`Video Production`, `Audio Production`, `Image Production`)
 * - MJ Markdown Documents with YAML frontmatter badges and interactive `:::mj-block` cards
 */

import { useCallback, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { HtmlRenderer } from '@/components/artifacts/html-renderer';
import { Icons } from '@/components/Icon';
import { HighlightCode } from '@/components/markdown/highlight';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { HtmlWebViewRenderer, ShouldUseHtmlWebView } from '@/artifacts/HtmlWebViewRenderer';
import { IsSafeImageUri, OpenSafeExternalUrl } from '@/artifacts/safe-url';
import {
    ParseMarkdownDocumentContent,
    type ParsedRichDocument,
    type RichDocBlock,
    type RichDocCalloutTone,
    type RichDocInlineSpan,
} from '@/artifacts/parsers/rich-document-parser';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link RichDocumentArtifactView}. */
export interface RichDocumentArtifactViewProps {
    readonly Document: ParsedRichDocument;
    readonly OnBeforeNavigate?: () => void;
}

/** Props for {@link MarkdownDocumentView}. */
export interface MarkdownDocumentViewProps {
    readonly Content: string;
    readonly OnBeforeNavigate?: () => void;
}

function calloutAccent(
    tone: RichDocCalloutTone,
    Colors: MobileColorPalette,
): { Bg: string; Border: string; Text: string; Label: string } {
    switch (tone) {
        case 'tip':
            return { Bg: Colors.positiveSoft, Border: Colors.positive, Text: Colors.positive, Label: 'TIP' };
        case 'warning':
            return { Bg: Colors.warnSoft, Border: Colors.warn, Text: Colors.warn, Label: 'WARNING' };
        case 'caution':
            return { Bg: Colors.dangerSoft, Border: Colors.danger, Text: Colors.danger, Label: 'CAUTION' };
        case 'important':
            return { Bg: Colors.brandSoft, Border: Colors.agentResearch, Text: Colors.agentResearch, Label: 'IMPORTANT' };
        case 'note':
        default:
            return { Bg: Colors.brandSoft, Border: Colors.brand, Text: Colors.brand, Label: 'NOTE' };
    }
}

function renderInlineSpans(
    spans: readonly RichDocInlineSpan[],
    keyPrefix: string,
    styles: ReturnType<typeof createStyles>,
) {
    return spans.map((span, idx) => {
        const key = `${keyPrefix}-s${idx}`;
        const textStyle = [
            span.Bold && styles.bold,
            span.Italic && styles.italic,
            span.Underline && styles.underline,
            span.Strike && styles.strike,
            span.Code && styles.codespan,
            span.Href ? styles.link : null,
        ];
        if (span.Href) {
            const href = span.Href;
            return (
                <Text
                    key={key}
                    style={textStyle}
                    onPress={() => OpenSafeExternalUrl(href)}
                >
                    {span.Text}
                </Text>
            );
        }
        return (
            <Text key={key} style={textStyle}>
                {span.Text}
            </Text>
        );
    });
}

function RichCodeBlock({ code, language }: { readonly code: string; readonly language?: string }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [copied, setCopied] = useState(false);

    const onCopy = useCallback(async () => {
        try {
            await Clipboard.setStringAsync(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            // Non-fatal clipboard failure.
        }
    }, [code]);

    return (
        <View style={styles.codeCard}>
            <View style={styles.codeHeader}>
                <Text style={styles.codeLang}>{(language || 'code').toUpperCase()}</Text>
                <Pressable onPress={() => void onCopy()} hitSlop={8} style={styles.copyBtn} accessibilityRole="button">
                    {copied ? (
                        <Icons.Check size={12} color={Colors.positive} strokeWidth={2.4} />
                    ) : (
                        <Icons.Copy size={12} color={Colors.ink3} strokeWidth={2} />
                    )}
                    <Text style={[styles.copyText, copied && { color: Colors.positive }]}>
                        {copied ? 'Copied' : 'Copy'}
                    </Text>
                </Pressable>
            </View>
            <ScrollView horizontal directionalLockEnabled nestedScrollEnabled showsHorizontalScrollIndicator={false}>
                <Text style={styles.codeText} selectable>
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

function EmbeddedImageBlock({ Url, Alt }: { readonly Url?: string; readonly Alt: string }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [failed, setFailed] = useState(false);
    const canRenderImage = Boolean(Url && IsSafeImageUri(Url) && !failed);

    if (canRenderImage && Url) {
        return (
            <View style={styles.imageFrame} testID="artifact-rich-doc-image">
                <Image
                    source={{ uri: Url.trim() }}
                    accessibilityLabel={Alt}
                    style={styles.embeddedImage}
                    resizeMode="contain"
                    onError={() => setFailed(true)}
                />
                {Alt && Alt !== 'Image' ? (
                    <Text style={styles.imageCaptionBelow} numberOfLines={2}>
                        {Alt}
                    </Text>
                ) : null}
            </View>
        );
    }

    return (
        <View style={styles.imageCard}>
            <Icons.Image size={18} color={Colors.ink3} />
            <Text style={styles.imageCaption} numberOfLines={2}>
                {Alt}
            </Text>
        </View>
    );
}

function EmbeddedMjBlockCard({
    Title,
    BlockType,
    Subtitle,
    ViewID,
    QueryID,
    DashboardID,
    EntityName,
    ExtraFilter,
    Parameters,
    ArtifactID,
    VersionID,
    OnBeforeNavigate,
}: {
    readonly Title: string;
    readonly BlockType: string;
    readonly Subtitle?: string;
    readonly ViewID?: string;
    readonly QueryID?: string;
    readonly DashboardID?: string;
    readonly EntityName?: string;
    readonly ExtraFilter?: string;
    readonly Parameters?: Record<string, unknown>;
    readonly ArtifactID?: string;
    readonly VersionID?: string;
    readonly OnBeforeNavigate?: () => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const canOpen = Boolean(ViewID || QueryID || DashboardID || EntityName || ArtifactID);

    const handleOpen = useCallback(() => {
        if (!canOpen) return;
        OnBeforeNavigate?.();
        if (ArtifactID) {
            router.push({
                pathname: '/artifact/[id]',
                params: {
                    id: ArtifactID,
                    source: 'artifact',
                    ...(VersionID ? { versionId: VersionID } : {}),
                },
            });
        } else if (DashboardID) {
            router.push({ pathname: '/explorer/dashboard/[id]', params: { id: DashboardID } });
        } else if (ViewID) {
            router.push({
                pathname: '/explorer/view/[id]',
                params: {
                    id: ViewID,
                    ...(EntityName ? { entity: EntityName } : {}),
                    ...(ExtraFilter ? { extraFilter: ExtraFilter } : {}),
                },
            });
        } else if (QueryID) {
            router.push({
                pathname: '/explorer/query/[id]',
                params: {
                    id: QueryID,
                    ...(Parameters ? { parameters: JSON.stringify(Parameters) } : {}),
                },
            });
        } else if (EntityName) {
            if (ExtraFilter) {
                router.push({
                    pathname: '/explorer/view/[id]',
                    params: { id: 'entity', entity: EntityName, extraFilter: ExtraFilter },
                });
            } else {
                router.push({ pathname: '/explorer/entity/[name]', params: { name: EntityName } });
            }
        }
    }, [canOpen, OnBeforeNavigate, ArtifactID, VersionID, DashboardID, ViewID, QueryID, EntityName, ExtraFilter, Parameters]);

    return (
        <Pressable
            disabled={!canOpen}
            onPress={handleOpen}
            accessibilityRole={canOpen ? 'button' : 'summary'}
            style={({ pressed }) => [styles.mjBlockCard, pressed && canOpen && styles.pressed]}
            testID="artifact-mj-block-card"
        >
            <View style={styles.mjBlockIcon}>
                <Icons.Database size={16} color={Colors.brand} strokeWidth={2.1} />
            </View>
            <View style={styles.mjBlockBody}>
                <Text style={styles.mjBlockTitle} numberOfLines={1}>
                    {Title}
                </Text>
                <Text style={styles.mjBlockSub} numberOfLines={1}>
                    {Subtitle || BlockType}
                </Text>
            </View>
            {canOpen ? <Icons.ChevronRight size={16} color={Colors.ink3} /> : null}
        </Pressable>
    );
}

function RichDocBlockView({
    Block,
    KeyPrefix,
    OnBeforeNavigate,
}: {
    readonly Block: RichDocBlock;
    readonly KeyPrefix: string;
    readonly OnBeforeNavigate?: () => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    switch (Block.Kind) {
        case 'heading': {
            const hStyle =
                Block.Level === 1
                    ? styles.h1
                    : Block.Level === 2
                      ? styles.h2
                      : Block.Level === 3
                        ? styles.h3
                        : styles.h4;
            return (
                <Text style={[styles.heading, hStyle]} selectable>
                    {renderInlineSpans(Block.Spans, KeyPrefix, styles)}
                </Text>
            );
        }
        case 'paragraph':
            return (
                <Text style={styles.paragraph} selectable>
                    {renderInlineSpans(Block.Spans, KeyPrefix, styles)}
                </Text>
            );
        case 'list':
            return (
                <View style={styles.list}>
                    {Block.Items.map((item, idx) => {
                        const marker =
                            item.Checked !== undefined
                                ? item.Checked
                                    ? '☑'
                                    : '☐'
                                : Block.Ordered
                                  ? `${idx + 1}.`
                                  : '•';
                        return (
                            <View key={`${KeyPrefix}-li${idx}`} style={styles.listItem}>
                                <Text style={styles.listMarker}>{marker}</Text>
                                <View style={styles.listItemBody}>
                                    {item.Spans.length > 0 ? (
                                        <Text style={styles.listText} selectable>
                                            {renderInlineSpans(item.Spans, `${KeyPrefix}-li${idx}`, styles)}
                                        </Text>
                                    ) : null}
                                    {item.Children?.map((child, cIdx) => (
                                        <RichDocBlockView
                                            key={`${KeyPrefix}-li${idx}-c${cIdx}`}
                                            Block={child}
                                            KeyPrefix={`${KeyPrefix}-li${idx}-c${cIdx}`}
                                            OnBeforeNavigate={OnBeforeNavigate}
                                        />
                                    ))}
                                </View>
                            </View>
                        );
                    })}
                </View>
            );
        case 'blockquote':
            return (
                <View style={styles.blockquote}>
                    {Block.Blocks.map((child, idx) => (
                        <RichDocBlockView
                            key={`${KeyPrefix}-bq${idx}`}
                            Block={child}
                            KeyPrefix={`${KeyPrefix}-bq${idx}`}
                            OnBeforeNavigate={OnBeforeNavigate}
                        />
                    ))}
                </View>
            );
        case 'callout': {
            const accent = calloutAccent(Block.Tone, Colors);
            return (
                <View style={[styles.callout, { backgroundColor: accent.Bg, borderLeftColor: accent.Border }]}>
                    <Text style={[styles.calloutLabel, { color: accent.Text }]}>
                        {Block.Title || accent.Label}
                    </Text>
                    {Block.Blocks.map((child, idx) => (
                        <RichDocBlockView
                            key={`${KeyPrefix}-co${idx}`}
                            Block={child}
                            KeyPrefix={`${KeyPrefix}-co${idx}`}
                            OnBeforeNavigate={OnBeforeNavigate}
                        />
                    ))}
                </View>
            );
        }
        case 'code':
            return <RichCodeBlock code={Block.Code} language={Block.Language} />;
        case 'table':
            return (
                <ScrollView
                    horizontal
                    directionalLockEnabled
                    nestedScrollEnabled
                    showsHorizontalScrollIndicator
                    style={styles.tableScroll}
                    contentContainerStyle={styles.tableScrollContent}
                >
                    <View style={styles.table}>
                        <View style={[styles.tableRow, styles.tableHeaderRow]}>
                            {Block.Headers.map((h, hIdx) => (
                                <View
                                    key={`${KeyPrefix}-th${hIdx}`}
                                    style={[
                                        styles.tableCell,
                                        hIdx === Block.Headers.length - 1 && styles.tableCellLastCol,
                                        Block.Rows.length === 0 && styles.tableCellLastRow,
                                    ]}
                                >
                                    <Text style={styles.tableHeaderText}>{h}</Text>
                                </View>
                            ))}
                        </View>
                        {Block.Rows.map((row, rIdx) => (
                            <View key={`${KeyPrefix}-tr${rIdx}`} style={[styles.tableRow, rIdx % 2 === 1 && styles.tableAltRow]}>
                                {Block.Headers.map((_, cIdx) => (
                                    <View
                                        key={`${KeyPrefix}-td${rIdx}-${cIdx}`}
                                        style={[
                                            styles.tableCell,
                                            cIdx === Block.Headers.length - 1 && styles.tableCellLastCol,
                                            rIdx === Block.Rows.length - 1 && styles.tableCellLastRow,
                                        ]}
                                    >
                                        <Text style={styles.tableCellText}>{row[cIdx] ?? '—'}</Text>
                                    </View>
                                ))}
                            </View>
                        ))}
                    </View>
                </ScrollView>
            );
        case 'divider':
            return <View style={styles.hr} />;
        case 'image':
            return <EmbeddedImageBlock Url={Block.Url} Alt={Block.Alt} />;
        case 'mj-block':
            return (
                <EmbeddedMjBlockCard
                    Title={Block.Title}
                    BlockType={Block.BlockType}
                    Subtitle={Block.Subtitle}
                    ViewID={Block.ViewID}
                    QueryID={Block.QueryID}
                    DashboardID={Block.DashboardID}
                    EntityName={Block.EntityName}
                    ExtraFilter={Block.ExtraFilter}
                    Parameters={Block.Parameters}
                    ArtifactID={Block.ArtifactID}
                    VersionID={Block.VersionID}
                    OnBeforeNavigate={OnBeforeNavigate}
                />
            );
    }
}

/**
 * Renders rich document JSON artifacts (ProseMirror/TipTap, EditorJS, Research/Marketing reports,
 * ML Experiment Results, and Media Production briefs) natively — NEVER raw JSON.
 */
export function RichDocumentArtifactView({ Document, OnBeforeNavigate }: RichDocumentArtifactViewProps) {
    const styles = UseThemedStyles(createStyles);
    const hasBothHtmlAndMd = Boolean(Document.Html && Document.Markdown);
    const [activeFormat, setActiveFormat] = useState<'html' | 'markdown'>(
        Document.Html ? 'html' : 'markdown',
    );

    return (
        <View style={styles.root} testID="artifact-rich-doc-view">
            {Document.Title || Document.Subtitle || (Document.Badges && Document.Badges.length > 0) ? (
                <View style={styles.heroCard}>
                    {Document.Title ? <Text style={styles.heroTitle}>{Document.Title}</Text> : null}
                    {Document.Subtitle ? <Text style={styles.heroSubtitle}>{Document.Subtitle}</Text> : null}
                    {Document.Summary && !Document.Markdown && !Document.Blocks ? (
                        <Text style={styles.heroSummary}>{Document.Summary}</Text>
                    ) : null}
                    {Document.Badges && Document.Badges.length > 0 ? (
                        <View style={styles.badgeRow}>
                            {Document.Badges.map((b, idx) => (
                                <View key={`${b.Label}-${idx}`} style={styles.metaPill}>
                                    <Text style={styles.metaPillLabel}>{b.Label}:</Text>
                                    <Text style={styles.metaPillVal}>{b.Value}</Text>
                                </View>
                            ))}
                        </View>
                    ) : null}
                </View>
            ) : null}

            {/* ML Experiment Leaderboard */}
            {Document.Leaderboard && Document.Leaderboard.length > 0 ? (
                <View style={styles.sectionCard} testID="artifact-ml-leaderboard">
                    <Text style={styles.sectionLabel}>MODEL LEADERBOARD</Text>
                    {Document.Leaderboard.map((row) => (
                        <View key={`${row.Rank}-${row.Label}`} style={[styles.leaderRow, row.IsWinner && styles.leaderWinner]}>
                            <View style={[styles.rankBadge, row.IsWinner && styles.rankBadgeWinner]}>
                                <Text style={[styles.rankText, row.IsWinner && styles.rankTextWinner]}>#{row.Rank}</Text>
                            </View>
                            <View style={styles.leaderBody}>
                                <Text style={styles.leaderName} numberOfLines={1}>
                                    {row.Label}
                                </Text>
                                <Text style={styles.leaderMetric}>{row.MetricName}</Text>
                            </View>
                            <Text style={[styles.leaderScore, row.IsWinner && styles.leaderScoreWinner]}>
                                {row.Score}
                            </Text>
                        </View>
                    ))}
                </View>
            ) : null}

            {/* ML Feature Importance Bars */}
            {Document.FeatureImportance && Document.FeatureImportance.length > 0 ? (
                <View style={styles.sectionCard} testID="artifact-ml-features">
                    <Text style={styles.sectionLabel}>TOP FEATURES</Text>
                    {Document.FeatureImportance.map((f) => (
                        <View key={f.Feature} style={styles.featureRow}>
                            <View style={styles.featureHeader}>
                                <Text style={styles.featureName} numberOfLines={1}>
                                    {f.Feature}
                                </Text>
                                <Text style={styles.featureVal}>{f.Importance.toFixed(3)}</Text>
                            </View>
                            <View style={styles.featureTrack}>
                                <View style={[styles.featureFill, { width: `${f.WidthPercent}%` }]} />
                            </View>
                        </View>
                    ))}
                </View>
            ) : null}

            {/* Media Production Storyboard / Beats */}
            {Document.MediaBeats && Document.MediaBeats.length > 0 ? (
                <View style={styles.sectionCard} testID="artifact-media-beats">
                    <Text style={styles.sectionLabel}>STORYBOARD &amp; BEATS</Text>
                    {Document.MediaBeats.map((beat, idx) => (
                        <View key={`beat-${idx}`} style={styles.beatCard}>
                            <View style={styles.beatHeader}>
                                <Text style={styles.beatTitle} numberOfLines={1}>
                                    {idx + 1}. {beat.Title}
                                </Text>
                                {beat.DurationLabel ? (
                                    <View style={styles.durationPill}>
                                        <Text style={styles.durationPillText}>{beat.DurationLabel}</Text>
                                    </View>
                                ) : null}
                            </View>
                            {beat.Summary ? <Text style={styles.beatBody}>{beat.Summary}</Text> : null}
                        </View>
                    ))}
                </View>
            ) : null}

            {/* Rich Block AST (ProseMirror / TipTap / EditorJS) */}
            {Document.Blocks && Document.Blocks.length > 0 ? (
                <View style={styles.docSurface} testID="artifact-rich-doc-blocks">
                    {Document.Blocks.map((block, idx) => (
                        <RichDocBlockView
                            key={`doc-b-${idx}`}
                            Block={block}
                            KeyPrefix={`doc-b-${idx}`}
                            OnBeforeNavigate={OnBeforeNavigate}
                        />
                    ))}
                </View>
            ) : (Document.SourceKind === 'prosemirror' || Document.SourceKind === 'editor-blocks') ? (
                <View style={styles.docSurface} testID="artifact-rich-doc-empty">
                    <Text style={styles.heroSubtitle}>This document is empty.</Text>
                </View>
            ) : null}

            {/* Dual HTML + Markdown toggle (matching Explorer JsonArtifactViewerPlugin) */}
            {hasBothHtmlAndMd ? (
                <View style={styles.modeToggle} accessibilityRole="tablist">
                    <Pressable
                        testID="rich-doc-mode-html"
                        accessibilityRole="tab"
                        accessibilityState={{ selected: activeFormat === 'html' }}
                        onPress={() => setActiveFormat('html')}
                        style={[styles.modeBtn, activeFormat === 'html' && styles.modeBtnActive]}
                    >
                        <Text style={[styles.modeBtnText, activeFormat === 'html' && styles.modeBtnTextActive]}>
                            Interactive View
                        </Text>
                    </Pressable>
                    <Pressable
                        testID="rich-doc-mode-markdown"
                        accessibilityRole="tab"
                        accessibilityState={{ selected: activeFormat === 'markdown' }}
                        onPress={() => setActiveFormat('markdown')}
                        style={[styles.modeBtn, activeFormat === 'markdown' && styles.modeBtnActive]}
                    >
                        <Text style={[styles.modeBtnText, activeFormat === 'markdown' && styles.modeBtnTextActive]}>
                            Document
                        </Text>
                    </Pressable>
                </View>
            ) : null}

            {Document.Html && (!hasBothHtmlAndMd || activeFormat === 'html') ? (
                ShouldUseHtmlWebView(Document.Html) ? (
                    <HtmlWebViewRenderer Html={Document.Html} />
                ) : (
                    <View style={styles.docSurface}>
                        <HtmlRenderer html={Document.Html} />
                    </View>
                )
            ) : Document.Markdown ? (
                <View style={styles.docSurface}>
                    <MarkdownDocumentView Content={Document.Markdown} OnBeforeNavigate={OnBeforeNavigate} />
                </View>
            ) : null}
        </View>
    );
}

/**
 * Renders MJ Markdown Documents cleanly, turning YAML frontmatter into subtle metadata pills
 * and `:::mj-block` directives into interactive native block cards instead of raw directive text.
 */
export function MarkdownDocumentView({ Content, OnBeforeNavigate }: MarkdownDocumentViewProps) {
    const styles = UseThemedStyles(createStyles);
    const parsed = ParseMarkdownDocumentContent(Content);

    return (
        <View style={styles.mdRoot} testID="artifact-markdown-doc-view">
            {parsed.Metadata.length > 0 ? (
                <View style={styles.badgeRow}>
                    {parsed.Metadata.map((m, idx) => (
                        <View key={`${m.Key}-${idx}`} style={styles.metaPill}>
                            <Text style={styles.metaPillLabel}>{m.Key}:</Text>
                            <Text style={styles.metaPillVal}>{m.Value}</Text>
                        </View>
                    ))}
                </View>
            ) : null}
            {parsed.Segments.map((seg, idx) =>
                seg.Kind === 'markdown' ? (
                    <MarkdownView key={`md-seg-${idx}`} value={seg.Content} />
                ) : (
                    <EmbeddedMjBlockCard
                        key={`md-blk-${idx}`}
                        Title={seg.Title}
                        BlockType={seg.BlockType}
                        Subtitle={seg.Subtitle}
                        ViewID={seg.ViewID}
                        QueryID={seg.QueryID}
                        DashboardID={seg.DashboardID}
                        EntityName={seg.EntityName}
                        ExtraFilter={seg.ExtraFilter}
                        Parameters={seg.Parameters}
                        ArtifactID={seg.ArtifactID}
                        VersionID={seg.VersionID}
                        OnBeforeNavigate={OnBeforeNavigate}
                    />
                ),
            )}
        </View>
    );
}

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        root: { gap: 12 },
        mdRoot: { gap: 8 },
        heroCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 6,
            ...Shadow.card,
        },
        heroTitle: { fontSize: 18, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.3 },
        heroSubtitle: { fontSize: 13.5, color: Colors.ink2, lineHeight: 20 },
        heroSummary: { fontSize: 14, color: Colors.ink, lineHeight: 21, marginTop: 2 },
        badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
        metaPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        metaPillLabel: { fontSize: 11, fontWeight: Type.semibold, color: Colors.ink3 },
        metaPillVal: { fontSize: 11, fontWeight: Type.semibold, color: Colors.ink },

        docSurface: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 16,
            gap: 4,
            ...Shadow.card,
        },
        sectionCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 8,
            ...Shadow.card,
        },
        sectionLabel: {
            fontSize: 11,
            fontWeight: Type.bold,
            letterSpacing: 0.9,
            color: Colors.ink3,
        },

        heading: { color: Colors.ink, fontWeight: Type.bold, letterSpacing: -0.3, marginTop: Spacing.md, marginBottom: Spacing.xs },
        h1: { fontSize: 21, lineHeight: 28 },
        h2: { fontSize: 18, lineHeight: 25 },
        h3: { fontSize: 16, lineHeight: 22, fontWeight: Type.semibold },
        h4: { fontSize: 15, lineHeight: 21, fontWeight: Type.semibold },
        paragraph: { color: Colors.ink, fontSize: 15, lineHeight: 23, marginBottom: 8 },
        bold: { fontWeight: Type.bold, color: Colors.ink },
        italic: { fontStyle: 'italic' },
        underline: { textDecorationLine: 'underline' },
        strike: { textDecorationLine: 'line-through', color: Colors.ink3 },
        codespan: { fontFamily: MONO_FONT, fontSize: 13, color: Colors.brand, backgroundColor: Colors.surface2 },
        link: { color: Colors.brand, textDecorationLine: 'underline', fontWeight: Type.medium },

        list: { marginBottom: 8, gap: 4 },
        listItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
        listMarker: { width: 22, fontSize: 15, lineHeight: 22, fontWeight: Type.semibold, color: Colors.ink3 },
        listItemBody: { flex: 1 },
        listText: { color: Colors.ink, fontSize: 15, lineHeight: 22 },

        blockquote: {
            borderLeftWidth: 3,
            borderLeftColor: Colors.brand,
            backgroundColor: Colors.surface2,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderTopRightRadius: Radius.sm,
            borderBottomRightRadius: Radius.sm,
            marginBottom: 8,
        },
        callout: {
            borderLeftWidth: 3.5,
            borderRadius: Radius.md,
            paddingHorizontal: 12,
            paddingVertical: 10,
            marginBottom: 8,
            gap: 4,
        },
        calloutLabel: { fontSize: 11.5, fontWeight: Type.bold, letterSpacing: 0.5 },

        codeCard: {
            backgroundColor: Colors.surface2,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
            marginBottom: 10,
        },
        codeHeader: {
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        codeLang: { fontSize: 10.5, fontWeight: Type.bold, color: Colors.ink3, letterSpacing: 0.5 },
        copyBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
        copyText: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.ink2 },
        codeText: { fontFamily: MONO_FONT, fontSize: 12.5, lineHeight: 19, color: Colors.ink, padding: 12 },

        tableScroll: { marginBottom: 10 },
        tableScrollContent: { flexGrow: 1 },
        table: {
            flexGrow: 1,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.md,
            overflow: 'hidden',
        },
        tableRow: { flexDirection: 'row' },
        tableHeaderRow: { backgroundColor: Colors.surface2 },
        tableAltRow: { backgroundColor: Colors.bg },
        tableCell: {
            flex: 1,
            minWidth: 96,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRightWidth: StyleSheet.hairlineWidth,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        tableCellLastCol: { borderRightWidth: 0 },
        tableCellLastRow: { borderBottomWidth: 0 },
        tableHeaderText: { fontSize: 12.5, fontWeight: Type.bold, color: Colors.ink },
        tableCellText: { fontSize: 13, color: Colors.ink, lineHeight: 18 },
        hr: { height: StyleSheet.hairlineWidth, backgroundColor: Colors.line2, marginVertical: 12 },
        imageFrame: {
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
            marginBottom: 8,
        },
        embeddedImage: {
            width: '100%',
            height: 220,
            backgroundColor: Colors.surface2,
        },
        imageCaptionBelow: {
            fontSize: 12,
            color: Colors.ink3,
            paddingHorizontal: 10,
            paddingVertical: 7,
        },
        imageCard: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            padding: 12,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            marginBottom: 8,
        },
        imageCaption: { flex: 1, fontSize: 13, color: Colors.ink2 },

        mjBlockCard: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            padding: 12,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            marginVertical: 4,
        },
        pressed: { opacity: 0.8 },
        mjBlockIcon: {
            width: 34,
            height: 34,
            borderRadius: Radius.md,
            backgroundColor: Colors.brandSoft,
            alignItems: 'center',
            justifyContent: 'center',
        },
        mjBlockBody: { flex: 1, minWidth: 0 },
        mjBlockTitle: { fontSize: 14, fontWeight: Type.semibold, color: Colors.ink },
        mjBlockSub: { fontSize: 12, color: Colors.ink3, marginTop: 1 },

        leaderRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            padding: 10,
            borderRadius: Radius.md,
            backgroundColor: Colors.bg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        leaderWinner: { backgroundColor: Colors.positiveSoft, borderColor: Colors.positive },
        rankBadge: {
            minWidth: 28,
            height: 24,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 6,
        },
        rankBadgeWinner: { backgroundColor: Colors.positive },
        rankText: { fontSize: 11.5, fontWeight: Type.bold, color: Colors.ink2 },
        rankTextWinner: { color: Colors.inverse },
        leaderBody: { flex: 1, minWidth: 0 },
        leaderName: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        leaderMetric: { fontSize: 11.5, color: Colors.ink3 },
        leaderScore: { fontSize: 14, fontWeight: Type.bold, color: Colors.ink },
        leaderScoreWinner: { color: Colors.positive },

        featureRow: { gap: 4 },
        featureHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
        featureName: { flex: 1, fontSize: 13, fontWeight: Type.medium, color: Colors.ink },
        featureVal: { fontSize: 12, fontWeight: Type.semibold, color: Colors.ink3 },
        featureTrack: { height: 7, borderRadius: Radius.pill, backgroundColor: Colors.surface2, overflow: 'hidden' },
        featureFill: { height: '100%', borderRadius: Radius.pill, backgroundColor: Colors.brand },

        beatCard: {
            backgroundColor: Colors.bg,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 11,
            gap: 4,
        },
        beatHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
        beatTitle: { flex: 1, fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        durationPill: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        durationPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
        beatBody: { fontSize: 13, color: Colors.ink2, lineHeight: 19 },

        modeToggle: {
            flexDirection: 'row',
            backgroundColor: Colors.surface2,
            borderRadius: Radius.pill,
            padding: 3,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            alignSelf: 'flex-start',
        },
        modeBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: Radius.pill },
        modeBtnActive: { backgroundColor: Colors.brand },
        modeBtnText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink2 },
        modeBtnTextActive: { color: Colors.inverse },
    });
