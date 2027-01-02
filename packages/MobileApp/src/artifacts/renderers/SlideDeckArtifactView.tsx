/**
 * @fileoverview Native Slide Deck viewer for MJ Slides (`Presentation` / `SlideDeckSpec` JSON)
 * and generic presentation JSON payloads.
 *
 * Supports:
 * - Single-slide stage mode (Prev / Next controls + horizontal slide filmstrip jumper)
 * - Continuous "All Slides" vertical card stack mode
 * - Rich native rendering for Title, SectionHeader, BigNumber KPI tiles, Pull Quotes,
 *   Semantic Callouts, Markdown bullets/tables, Image cards, and embedded MJ Block cards
 * - Collapsible Speaker Notes drawer
 */

import { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { IsSafeImageUri } from '@/artifacts/safe-url';
import { Icons } from '@/components/Icon';
import { MarkdownDocumentView } from '@/artifacts/renderers/RichDocumentArtifactView';
import type { ParsedSlide, ParsedSlideDeck, ParsedSlideRegion } from '@/artifacts/parsers/slide-deck-parser';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link SlideDeckArtifactView}. */
export interface SlideDeckArtifactViewProps {
    readonly Deck: ParsedSlideDeck;
    readonly OnBeforeNavigate?: () => void;
}

function SlideRegionView({
    Region,
    OnBeforeNavigate,
}: {
    readonly Region: ParsedSlideRegion;
    readonly OnBeforeNavigate?: () => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [imageFailed, setImageFailed] = useState(false);

    useEffect(() => {
        setImageFailed(false);
    }, [Region.ImageUrl]);

    if (Region.Kind === 'big-number') {
        const isNegativeDelta = (Region.BigNumberDelta ?? '').trim().startsWith('-');
        return (
            <View style={styles.kpiTile} testID={`slide-kpi-${Region.RegionID}`}>
                <Text style={styles.kpiValue}>{Region.BigNumberValue || '—'}</Text>
                {Region.BigNumberLabel ? <Text style={styles.kpiLabel}>{Region.BigNumberLabel}</Text> : null}
                {Region.BigNumberDelta ? (
                    <View style={[styles.deltaPill, isNegativeDelta ? styles.deltaNegative : styles.deltaPositive]}>
                        <Text style={[styles.deltaText, isNegativeDelta ? styles.deltaTextNeg : styles.deltaTextPos]}>
                            {Region.BigNumberDelta}
                        </Text>
                    </View>
                ) : null}
            </View>
        );
    }

    if (Region.Kind === 'quote') {
        return (
            <View style={styles.quoteBox}>
                <Text style={styles.quoteText}>“{Region.MarkdownContent}”</Text>
                {Region.QuoteAttribution ? (
                    <Text style={styles.quoteAuthor}>— {Region.QuoteAttribution}</Text>
                ) : null}
            </View>
        );
    }

    if (Region.Kind === 'callout') {
        const tone = Region.CalloutTone ?? 'NOTE';
        const isWarn = tone === 'WARNING' || tone === 'CAUTION';
        const isTip = tone === 'TIP';
        return (
            <View
                style={[
                    styles.calloutBox,
                    {
                        backgroundColor: isWarn ? Colors.warnSoft : isTip ? Colors.positiveSoft : Colors.brandSoft,
                        borderLeftColor: isWarn ? Colors.warn : isTip ? Colors.positive : Colors.brand,
                    },
                ]}
            >
                <Text
                    style={[
                        styles.calloutTone,
                        { color: isWarn ? Colors.warn : isTip ? Colors.positive : Colors.brand },
                    ]}
                >
                    {tone}
                </Text>
                {Region.MarkdownContent ? (
                    <MarkdownDocumentView Content={Region.MarkdownContent} OnBeforeNavigate={OnBeforeNavigate} />
                ) : null}
            </View>
        );
    }

    if (Region.Kind === 'image') {
        const uri = Region.ImageUrl?.trim();
        const canRenderImage = Boolean(uri && IsSafeImageUri(uri) && !imageFailed);
        if (canRenderImage && uri) {
            return (
                <View style={styles.imageFrame} testID={`slide-image-${Region.RegionID}`}>
                    <Image
                        source={{ uri }}
                        accessibilityLabel={Region.ImageAlt || Region.Label || 'Slide visual'}
                        style={styles.slideImage}
                        resizeMode="contain"
                        onError={() => setImageFailed(true)}
                    />
                    {Region.ImageAlt ? (
                        <Text style={styles.imageCaptionBelow} numberOfLines={2}>
                            {Region.ImageAlt}
                        </Text>
                    ) : null}
                </View>
            );
        }
        return (
            <View style={styles.imagePlaceholder}>
                <Icons.Image size={20} color={Colors.ink3} />
                <Text style={styles.imageAlt} numberOfLines={2}>
                    {Region.ImageAlt || Region.Label || 'Slide visual'}
                </Text>
            </View>
        );
    }

    if (Region.Kind === 'mj-block') {
        const canOpen = Boolean(
            Region.ArtifactID || Region.DashboardID || Region.ViewID || Region.QueryID || Region.EntityName,
        );
        return (
            <Pressable
                disabled={!canOpen}
                accessibilityRole={canOpen ? 'button' : 'summary'}
                onPress={() => {
                    OnBeforeNavigate?.();
                    if (Region.ArtifactID) {
                        router.push({
                            pathname: '/artifact/[id]',
                            params: {
                                id: Region.ArtifactID,
                                source: 'artifact',
                                ...(Region.VersionID ? { versionId: Region.VersionID } : {}),
                            },
                        });
                    } else if (Region.DashboardID) {
                        router.push({ pathname: '/explorer/dashboard/[id]', params: { id: Region.DashboardID } });
                    } else if (Region.ViewID) {
                        router.push({
                            pathname: '/explorer/view/[id]',
                            params: {
                                id: Region.ViewID,
                                ...(Region.EntityName ? { entity: Region.EntityName } : {}),
                                ...(Region.ExtraFilter ? { extraFilter: Region.ExtraFilter } : {}),
                            },
                        });
                    } else if (Region.QueryID) {
                        router.push({
                            pathname: '/explorer/query/[id]',
                            params: {
                                id: Region.QueryID,
                                ...(Region.Parameters ? { parameters: JSON.stringify(Region.Parameters) } : {}),
                            },
                        });
                    } else if (Region.EntityName) {
                        if (Region.ExtraFilter) {
                            router.push({
                                pathname: '/explorer/view/[id]',
                                params: { id: 'entity', entity: Region.EntityName, extraFilter: Region.ExtraFilter },
                            });
                        } else {
                            router.push({ pathname: '/explorer/entity/[name]', params: { name: Region.EntityName } });
                        }
                    }
                }}
                style={({ pressed }) => [styles.blockBadge, pressed && canOpen && styles.pressed]}
            >
                <Icons.Database size={16} color={Colors.brand} />
                <View style={styles.blockBadgeText}>
                    <Text style={styles.blockBadgeTitle} numberOfLines={1}>
                        {Region.BlockTitle || Region.Label}
                    </Text>
                    <Text style={styles.blockBadgeSub} numberOfLines={1}>
                        {Region.BlockType || 'Live MJ Block'}
                        {Region.EntityName ? ` · ${Region.EntityName}` : ''}
                    </Text>
                </View>
                {canOpen ? <Icons.ChevronRight size={15} color={Colors.ink3} /> : null}
            </Pressable>
        );
    }

    if (!Region.MarkdownContent) return null;
    return <MarkdownDocumentView Content={Region.MarkdownContent} OnBeforeNavigate={OnBeforeNavigate} />;
}

function SlideStageCard({
    Slide,
    TotalSlides,
    OnBeforeNavigate,
}: {
    readonly Slide: ParsedSlide;
    readonly TotalSlides: number;
    readonly OnBeforeNavigate?: () => void;
}) {
    const styles = UseThemedStyles(createStyles);
    const isCover =
        Slide.Layout.toLowerCase() === 'title' || Slide.Layout.toLowerCase() === 'sectionheader';

    return (
        <View style={[styles.slideCard, isCover && styles.slideCardCover]} testID={`slide-card-${Slide.SlideNumber}`}>
            <View style={styles.slideAccentBar} />
            <View style={styles.slideCardInner}>
                <View style={styles.slideMetaRow}>
                    <View style={styles.slideNumPill}>
                        <Text style={styles.slideNumText}>
                            Slide {Slide.SlideNumber} of {TotalSlides}
                        </Text>
                    </View>
                    <View style={styles.layoutPill}>
                        <Text style={styles.layoutPillText}>{Slide.Layout}</Text>
                    </View>
                    {Slide.Hidden ? (
                        <View style={styles.hiddenPill}>
                            <Text style={styles.hiddenPillText}>Hidden</Text>
                        </View>
                    ) : null}
                </View>

                <Text style={[styles.slideTitle, isCover && styles.slideTitleCover]}>{Slide.Title}</Text>
                {Slide.Subtitle ? <Text style={styles.slideSubtitle}>{Slide.Subtitle}</Text> : null}

                {Slide.Regions.length > 0 ? (
                    <View style={styles.regionsStack}>
                        {Slide.Regions.map((region) => (
                            <SlideRegionView
                                key={`${Slide.SlideID}:${region.RegionID}`}
                                Region={region}
                                OnBeforeNavigate={OnBeforeNavigate}
                            />
                        ))}
                    </View>
                ) : null}
            </View>
        </View>
    );
}

/**
 * Renders a {@link ParsedSlideDeck} as an interactive native slide deck with
 * slide-by-slide navigation, filmstrip switcher, All Slides view, and speaker notes.
 */
export function SlideDeckArtifactView({ Deck, OnBeforeNavigate }: SlideDeckArtifactViewProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [activeIndex, setActiveIndex] = useState(0);
    const [viewMode, setViewMode] = useState<'deck' | 'all'>('deck');
    const [showNotes, setShowNotes] = useState(false);

    const total = Deck.Slides.length;
    const clampedIndex = Math.min(Math.max(0, activeIndex), Math.max(0, total - 1));
    const currentSlide = Deck.Slides[clampedIndex] ?? null;

    if (!currentSlide) {
        return (
            <View style={styles.emptyCard} testID="artifact-slide-deck-empty">
                <Text style={styles.emptyText}>This presentation has no slides.</Text>
            </View>
        );
    }

    return (
        <View style={styles.root} testID="artifact-slide-deck-view">
            {/* Top deck toolbar */}
            <View style={styles.toolbar}>
                <View style={styles.segmented} accessibilityRole="tablist">
                    <Pressable
                        testID="slides-mode-deck"
                        accessibilityRole="tab"
                        accessibilityState={{ selected: viewMode === 'deck' }}
                        onPress={() => setViewMode('deck')}
                        style={[styles.segBtn, viewMode === 'deck' && styles.segBtnActive]}
                    >
                        <Text style={[styles.segText, viewMode === 'deck' && styles.segTextActive]}>Deck</Text>
                    </Pressable>
                    <Pressable
                        testID="slides-mode-all"
                        accessibilityRole="tab"
                        accessibilityState={{ selected: viewMode === 'all' }}
                        onPress={() => setViewMode('all')}
                        style={[styles.segBtn, viewMode === 'all' && styles.segBtnActive]}
                    >
                        <Text style={[styles.segText, viewMode === 'all' && styles.segTextActive]}>
                            All ({total})
                        </Text>
                    </Pressable>
                </View>

                <View style={styles.deckMeta}>
                    <Text style={styles.deckMetaText}>
                        {Deck.AspectRatio}
                        {Deck.ThemeName ? ` · ${Deck.ThemeName}` : ''}
                    </Text>
                </View>
            </View>

            {viewMode === 'deck' ? (
                <>
                    <SlideStageCard Slide={currentSlide} TotalSlides={total} OnBeforeNavigate={OnBeforeNavigate} />

                    {/* Prev / Next pager */}
                    {total > 1 ? (
                        <View style={styles.pagerRow}>
                            <Pressable
                                testID="slide-prev-btn"
                                accessibilityRole="button"
                                accessibilityLabel="Previous slide"
                                disabled={clampedIndex === 0}
                                onPress={() => setActiveIndex((i) => Math.max(0, i - 1))}
                                style={[styles.pagerBtn, clampedIndex === 0 && styles.pagerBtnDisabled]}
                            >
                                <Icons.ChevronLeft size={16} color={clampedIndex === 0 ? Colors.ink3 : Colors.brand} />
                                <Text style={[styles.pagerBtnText, clampedIndex === 0 && styles.pagerBtnTextDisabled]}>
                                    Previous
                                </Text>
                            </Pressable>
                            <Text style={styles.pagerCounter}>
                                {clampedIndex + 1} / {total}
                            </Text>
                            <Pressable
                                testID="slide-next-btn"
                                accessibilityRole="button"
                                accessibilityLabel="Next slide"
                                disabled={clampedIndex >= total - 1}
                                onPress={() => setActiveIndex((i) => Math.min(total - 1, i + 1))}
                                style={[styles.pagerBtn, clampedIndex >= total - 1 && styles.pagerBtnDisabled]}
                            >
                                <Text
                                    style={[
                                        styles.pagerBtnText,
                                        clampedIndex >= total - 1 && styles.pagerBtnTextDisabled,
                                    ]}
                                >
                                    Next
                                </Text>
                                <Icons.ChevronRight
                                    size={16}
                                    color={clampedIndex >= total - 1 ? Colors.ink3 : Colors.brand}
                                />
                            </Pressable>
                        </View>
                    ) : null}

                    {/* Filmstrip jump bar */}
                    {total > 1 ? (
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filmstrip}>
                            {Deck.Slides.map((s, idx) => {
                                const selected = idx === clampedIndex;
                                return (
                                    <Pressable
                                        key={s.SlideID}
                                        testID={`slide-thumb-${s.SlideNumber}`}
                                        accessibilityRole="tab"
                                        accessibilityState={{ selected }}
                                        onPress={() => setActiveIndex(idx)}
                                        style={[styles.thumbChip, selected && styles.thumbChipActive]}
                                    >
                                        <Text style={[styles.thumbNum, selected && styles.thumbNumActive]}>
                                            {s.SlideNumber}
                                        </Text>
                                        <Text
                                            style={[styles.thumbTitle, selected && styles.thumbTitleActive]}
                                            numberOfLines={1}
                                        >
                                            {s.Title}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </ScrollView>
                    ) : null}

                    {/* Collapsible Speaker Notes */}
                    {currentSlide.SpeakerNotes ? (
                        <View style={styles.notesCard} testID="slide-speaker-notes">
                            <Pressable
                                testID="slide-speaker-notes-toggle"
                                accessibilityRole="button"
                                accessibilityState={{ expanded: showNotes }}
                                onPress={() => setShowNotes((v) => !v)}
                                style={styles.notesHeader}
                            >
                                <Text style={styles.notesHeaderText}>Speaker Notes</Text>
                                {showNotes ? (
                                    <Icons.ChevronUp size={16} color={Colors.ink3} />
                                ) : (
                                    <Icons.ChevronDown size={16} color={Colors.ink3} />
                                )}
                            </Pressable>
                            {showNotes ? (
                                <Text style={styles.notesBody} selectable>
                                    {currentSlide.SpeakerNotes}
                                </Text>
                            ) : null}
                        </View>
                    ) : null}
                </>
            ) : (
                <View style={styles.allSlidesStack}>
                    {Deck.Slides.map((slide) => (
                        <View key={slide.SlideID} style={styles.allSlideItem}>
                            <SlideStageCard Slide={slide} TotalSlides={total} OnBeforeNavigate={OnBeforeNavigate} />
                            {slide.SpeakerNotes ? (
                                <View style={styles.inlineNotes}>
                                    <Text style={styles.inlineNotesLabel}>Notes:</Text>
                                    <Text style={styles.inlineNotesText}>{slide.SpeakerNotes}</Text>
                                </View>
                            ) : null}
                        </View>
                    ))}
                </View>
            )}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        root: { gap: 12 },
        toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
        segmented: {
            flexDirection: 'row',
            backgroundColor: Colors.surface2,
            borderRadius: Radius.pill,
            padding: 3,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        segBtn: { paddingHorizontal: 13, paddingVertical: 6, borderRadius: Radius.pill },
        segBtnActive: { backgroundColor: Colors.brand },
        segText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink2 },
        segTextActive: { color: Colors.inverse },
        deckMeta: {
            paddingHorizontal: 9,
            paddingVertical: 4,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
        },
        deckMetaText: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink3 },

        slideCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.xl,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
            ...Shadow.cardLarge,
        },
        slideCardCover: { backgroundColor: Colors.surface },
        slideAccentBar: { height: 5, backgroundColor: Colors.brand },
        slideCardInner: { padding: 18, gap: 10 },
        slideMetaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
        slideNumPill: {
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        slideNumText: { fontSize: 11, fontWeight: Type.bold, color: Colors.brand },
        layoutPill: {
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
        },
        layoutPillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink3 },
        hiddenPill: {
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.warnSoft,
        },
        hiddenPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.warn },

        slideTitle: { fontSize: 19, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.3, lineHeight: 25 },
        slideTitleCover: { fontSize: 22, lineHeight: 29 },
        slideSubtitle: { fontSize: 14, color: Colors.ink2, lineHeight: 20 },
        regionsStack: { gap: 12, marginTop: 4 },

        kpiTile: {
            backgroundColor: Colors.bg,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            alignItems: 'flex-start',
            gap: 4,
        },
        kpiValue: { fontSize: 28, fontWeight: Type.bold, color: Colors.brand, letterSpacing: -0.6 },
        kpiLabel: { fontSize: 13, fontWeight: Type.semibold, color: Colors.ink2 },
        deltaPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: Radius.pill, marginTop: 2 },
        deltaPositive: { backgroundColor: Colors.positiveSoft },
        deltaNegative: { backgroundColor: Colors.dangerSoft },
        deltaText: { fontSize: 11.5, fontWeight: Type.bold },
        deltaTextPos: { color: Colors.positive },
        deltaTextNeg: { color: Colors.danger },

        quoteBox: {
            borderLeftWidth: 3.5,
            borderLeftColor: Colors.brand,
            backgroundColor: Colors.surface2,
            borderTopRightRadius: Radius.md,
            borderBottomRightRadius: Radius.md,
            padding: 14,
            gap: 6,
        },
        quoteText: { fontSize: 15.5, fontStyle: 'italic', color: Colors.ink, lineHeight: 23 },
        quoteAuthor: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink3 },

        calloutBox: {
            borderLeftWidth: 3.5,
            borderRadius: Radius.md,
            padding: 12,
            gap: 4,
        },
        calloutTone: { fontSize: 11, fontWeight: Type.bold, letterSpacing: 0.6 },

        imageFrame: {
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
        },
        slideImage: {
            width: '100%',
            height: 200,
            backgroundColor: Colors.surface2,
        },
        imageCaptionBelow: {
            fontSize: 12,
            color: Colors.ink3,
            paddingHorizontal: 10,
            paddingVertical: 7,
        },
        imagePlaceholder: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            padding: 14,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
        },
        imageAlt: { flex: 1, fontSize: 13, color: Colors.ink2 },

        blockBadge: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            padding: 12,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        pressed: { opacity: 0.8 },
        blockBadgeText: { flex: 1, minWidth: 0 },
        blockBadgeTitle: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        blockBadgeSub: { fontSize: 11.5, color: Colors.ink3 },

        pagerRow: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
        },
        pagerBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 13,
            paddingVertical: 8,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        pagerBtnDisabled: { opacity: 0.45 },
        pagerBtnText: { fontSize: 13, fontWeight: Type.semibold, color: Colors.brand },
        pagerBtnTextDisabled: { color: Colors.ink3 },
        pagerCounter: { fontSize: 13, fontWeight: Type.semibold, color: Colors.ink2 },

        filmstrip: { gap: 8, paddingVertical: 2 },
        thumbChip: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            maxWidth: 168,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        thumbChipActive: { backgroundColor: Colors.brandSoft, borderColor: Colors.brand },
        thumbNum: { fontSize: 11.5, fontWeight: Type.bold, color: Colors.ink3 },
        thumbNumActive: { color: Colors.brand },
        thumbTitle: { fontSize: 12, fontWeight: Type.medium, color: Colors.ink2, flexShrink: 1 },
        thumbTitleActive: { color: Colors.ink, fontWeight: Type.semibold },

        notesCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
        },
        notesHeader: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: 12,
        },
        notesHeaderText: { fontSize: 13, fontWeight: Type.semibold, color: Colors.ink },
        notesBody: { paddingHorizontal: 12, paddingBottom: 12, fontSize: 13.5, color: Colors.ink2, lineHeight: 20 },

        allSlidesStack: { gap: 16 },
        allSlideItem: { gap: 6 },
        inlineNotes: {
            backgroundColor: Colors.surface2,
            borderRadius: Radius.md,
            padding: 10,
            gap: 2,
        },
        inlineNotesLabel: { fontSize: 11, fontWeight: Type.bold, color: Colors.ink3 },
        inlineNotesText: { fontSize: 12.5, color: Colors.ink2, lineHeight: 18 },

        emptyCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 24,
            alignItems: 'center',
        },
        emptyText: { fontSize: 13.5, color: Colors.ink3 },
    });
