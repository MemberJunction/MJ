/**
 * @fileoverview Full-screen Mobile Artifact Viewer & Sheet Modal.
 *
 * Shared between:
 * - Library & Collection drill-down (`MobileLibraryScreen`)
 * - In-chat sheet modal (`MobileArtifactViewerModal`) opened by tapping an `ArtifactMessageCard`
 *   in `ChatThreadScreen` (preserves scroll position in chat)
 * - Standalone route `/artifact/[id]` (`app/(tabs)/(home)/artifact/[id].tsx`)
 *
 * Supports:
 * - Version switcher bar when the artifact has multiple `ArtifactVersion` rows
 * - Clean human-readable Copy + Share actions (never dumps raw JSON for Docs/Slides/Sheets)
 * - Retryable error state & non-destructive version-switch error banner
 * - Portrait + landscape SafeArea layout
 * - Full native viewers: Docs, Sheets, Slides, Diagrams, Workflows, Whiteboards, Live User Views,
 *   Interactive Data/Queries, Charts, Sandboxed HTML/SVG, Markdown, and Structured JSON Inspector
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Pressable,
    ScrollView,
    Share,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { LockAwareModal } from '@/auth/LockAwareModal';
import { Icons } from '@/components/Icon';
import {
    ExtractCopyableArtifactText,
    ExtractHumanReadablePreview,
    HasCopyableStructuredData,
    LooksLikeRawJsonText,
} from '@/artifacts/parsers/artifact-preview';
import {
    LoadArtifactVersionContent,
    SelectArtifactVersion,
    type ArtifactSource,
    type LoadedArtifact,
} from '@/data/services/artifacts';
import { UseArtifact } from '@/hooks/useConversations';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    LANDSCAPE_MAX_CONTENT_WIDTH_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';
import { ArtifactContentView } from './ArtifactContentView';

/** Props for the pure presentational {@link MobileArtifactViewerBody}. */
export interface MobileArtifactViewerBodyProps {
    readonly Artifact: LoadedArtifact | null;
    readonly Loading: boolean;
    readonly LoadingVersion?: boolean;
    readonly ErrorMessage: string | null;
    readonly VersionErrorMessage?: string | null;
    readonly SelectedVersionNumber: number | null;
    readonly OnSelectVersion: (versionNumber: number) => void;
    readonly OnRetry?: () => void;
    readonly OnDismissVersionError?: () => void;
    readonly OnClose: () => void;
    readonly CloseStyle?: 'back' | 'close';
    readonly OnBeforeNavigate?: () => void;
    /** When true (standalone route), renders the bottom "Back" + voice mic bar. */
    readonly ShowBottomBar?: boolean;
    readonly BottomBarBackLabel?: string;
}

/**
 * Pure presentational body for the Mobile Artifact Viewer (header, version switcher,
 * copy & share actions, retryable error states, and content area). Exported for unit testing.
 */
export function MobileArtifactViewerBody({
    Artifact,
    Loading,
    LoadingVersion = false,
    ErrorMessage,
    VersionErrorMessage = null,
    SelectedVersionNumber,
    OnSelectVersion,
    OnRetry,
    OnDismissVersionError,
    OnClose,
    CloseStyle = 'close',
    OnBeforeNavigate,
    ShowBottomBar = false,
    BottomBarBackLabel = 'Back to conversation',
}: MobileArtifactViewerBodyProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const headerHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 14);
    const bodyHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);
    const [measuredContentWidth, setMeasuredContentWidth] = useState<number | null>(null);
    const [copied, setCopied] = useState(false);
    const [activeSheetIndex, setActiveSheetIndex] = useState<number | undefined>(undefined);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current !== null) {
                clearTimeout(copyTimerRef.current);
                copyTimerRef.current = null;
            }
        };
    }, []);

    const activeArtifact = useMemo(() => {
        if (!Artifact) return null;
        if (SelectedVersionNumber !== null && SelectedVersionNumber !== Artifact.Version) {
            return SelectArtifactVersion(Artifact, SelectedVersionNumber);
        }
        return Artifact;
    }, [Artifact, SelectedVersionNumber]);

    const contentInstanceKey = activeArtifact
        ? `${activeArtifact.id}:${activeArtifact.VersionID ?? activeArtifact.Version}`
        : 'none';

    useEffect(() => {
        setActiveSheetIndex(activeArtifact?.Workbook?.ActiveSheetIndex);
    }, [contentInstanceKey, activeArtifact?.Workbook?.ActiveSheetIndex]);

    const versions = activeArtifact?.Versions ?? [];
    const hasMultipleVersions = versions.length > 1;
    const isWidthCapped = viewport.IsLandscape && activeArtifact?.kind !== 'user-view';
    const bodyPadLeft = typeof bodyHorizPad.paddingLeft === 'number' ? bodyHorizPad.paddingLeft : 16;
    const bodyPadRight = typeof bodyHorizPad.paddingRight === 'number' ? bodyHorizPad.paddingRight : 16;
    const availableBodyWidth = Math.max(0, Math.floor(viewport.Width - bodyPadLeft - bodyPadRight));
    const cappedBodyWidth = isWidthCapped
        ? Math.min(availableBodyWidth, LANDSCAPE_MAX_CONTENT_WIDTH_PX)
        : availableBodyWidth;
    const containerWidthForArtifact =
        measuredContentWidth !== null && measuredContentWidth > 0
            ? Math.min(measuredContentWidth, cappedBodyWidth > 0 ? cappedBodyWidth : measuredContentWidth)
            : cappedBodyWidth > 0
              ? cappedBodyWidth
              : undefined;

    useEffect(() => {
        setMeasuredContentWidth(null);
    }, [viewport.Width, viewport.Height, isWidthCapped]);

    // Compute copy/share eligibility cheaply without eagerly serializing large workbooks during render.
    const canCopyOrShare = useMemo(() => {
        if (
            !activeArtifact ||
            activeArtifact.kind === 'desktop-fallback' ||
            activeArtifact.kind === 'user-view'
        ) {
            return false;
        }
        if (activeArtifact.kind === 'spreadsheet') {
            const wb = activeArtifact.Workbook;
            if (!wb) return false;
            const sheet = wb.Sheets[activeSheetIndex ?? wb.ActiveSheetIndex] ?? wb.Sheets[0];
            return Boolean(sheet && sheet.PopulatedCellCount > 0);
        }
        if (activeArtifact.kind === 'rich-doc') {
            return Boolean(activeArtifact.RichDoc && activeArtifact.RichDoc.PlainText.trim().length > 0);
        }
        if (activeArtifact.kind === 'slide-deck') {
            return Boolean(activeArtifact.SlideDeck && activeArtifact.SlideDeck.Slides.length > 0);
        }
        if (activeArtifact.kind === 'diagram') {
            return Boolean(
                activeArtifact.Diagram &&
                    (activeArtifact.Diagram.MermaidSource?.trim() ||
                        activeArtifact.Diagram.Nodes.length > 0 ||
                        activeArtifact.Diagram.Title.trim().length > 0),
            );
        }
        if (activeArtifact.kind === 'data') {
            return HasCopyableStructuredData(activeArtifact.Json);
        }
        return activeArtifact.content.trim().length > 0;
    }, [activeArtifact, activeSheetIndex]);

    const resolveCopyableText = useCallback((): string => {
        if (!activeArtifact) return '';
        return ExtractCopyableArtifactText({
            Name: activeArtifact.name,
            TypeName: activeArtifact.TypeName,
            Kind: activeArtifact.kind,
            Content: activeArtifact.content,
            ActiveSheetIndex: activeSheetIndex,
        });
    }, [activeArtifact, activeSheetIndex]);

    const cleanDescription = useMemo(() => {
        if (!activeArtifact?.description) return '';
        // When a rich document's description stores raw JSON (often mirroring the document body),
        // avoid repeating the opening paragraph directly above the rendered document.
        if (activeArtifact.kind === 'rich-doc' && LooksLikeRawJsonText(activeArtifact.description)) {
            return '';
        }
        return ExtractHumanReadablePreview(activeArtifact.description, undefined, activeArtifact.TypeName);
    }, [activeArtifact]);

    const handleCopy = useCallback(async () => {
        const copyableText = resolveCopyableText();
        if (!copyableText) return;
        try {
            await Clipboard.setStringAsync(copyableText);
            setCopied(true);
            if (copyTimerRef.current !== null) {
                clearTimeout(copyTimerRef.current);
            }
            copyTimerRef.current = setTimeout(() => {
                copyTimerRef.current = null;
                setCopied(false);
            }, 1600);
        } catch {
            // Non-fatal clipboard failure.
        }
    }, [resolveCopyableText]);

    const handleShare = useCallback(async () => {
        const copyableText = resolveCopyableText();
        if (!activeArtifact || !copyableText) return;
        try {
            await Share.share({
                title: activeArtifact.name,
                message: `${activeArtifact.name}\n\n${copyableText}`,
            });
        } catch {
            // User dismissed share sheet or platform unsupported.
        }
    }, [activeArtifact, resolveCopyableText]);

    return (
        <SafeAreaView
            style={styles.safe}
            edges={ShowBottomBar ? ['top', 'left', 'right'] : ['top', 'left', 'right', 'bottom']}
            testID="mobile-artifact-viewer"
        >
            {/* Header */}
            <View
                testID="artifact-viewer-header"
                style={[
                    styles.header,
                    viewport.IsLandscape && styles.headerLandscape,
                    headerHorizPad,
                ]}
            >
                <Pressable
                    testID="artifact-viewer-close-btn"
                    hitSlop={8}
                    style={styles.iconBtn}
                    accessibilityRole="button"
                    accessibilityLabel={CloseStyle === 'back' ? 'Back' : 'Close artifact viewer'}
                    onPress={OnClose}
                >
                    {CloseStyle === 'back' ? (
                        <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                    ) : (
                        <Icons.X size={20} color={Colors.ink} strokeWidth={2.2} />
                    )}
                </Pressable>

                <View style={[styles.headerCenter, viewport.IsLandscape && styles.headerCenterLandscape]}>
                    <Text
                        numberOfLines={1}
                        style={[styles.headerTitle, viewport.IsLandscape && styles.headerTitleLandscape]}
                    >
                        {activeArtifact?.name ?? 'Artifact'}
                    </Text>
                    <Text style={styles.headerSub} numberOfLines={1}>
                        {activeArtifact
                            ? `${activeArtifact.TypeName} · v${activeArtifact.Version}${
                                  activeArtifact.VersionCount > 1 ? ` of ${activeArtifact.VersionCount}` : ''
                              }`
                            : ErrorMessage
                              ? 'Unavailable'
                              : 'Loading…'}
                    </Text>
                </View>

                {canCopyOrShare ? (
                    <View style={styles.headerActions}>
                        <Pressable
                            testID="artifact-viewer-copy-btn"
                            hitSlop={8}
                            style={styles.iconBtn}
                            accessibilityRole="button"
                            accessibilityLabel={copied ? 'Copied' : 'Copy artifact content'}
                            onPress={() => void handleCopy()}
                        >
                            {copied ? (
                                <Icons.Check size={18} color={Colors.positive} strokeWidth={2.4} />
                            ) : (
                                <Icons.Copy size={18} color={Colors.ink2} strokeWidth={2} />
                            )}
                        </Pressable>
                        <Pressable
                            testID="artifact-viewer-share-btn"
                            hitSlop={8}
                            style={styles.iconBtn}
                            accessibilityRole="button"
                            accessibilityLabel="Share artifact"
                            onPress={() => void handleShare()}
                        >
                            <Icons.ExternalLink size={17} color={Colors.ink2} strokeWidth={2} />
                        </Pressable>
                    </View>
                ) : (
                    <View style={styles.iconBtn} />
                )}
            </View>

            {/* Version Switcher Bar (shown when artifact has multiple ArtifactVersion rows) */}
            {hasMultipleVersions && activeArtifact ? (
                <View style={styles.versionBar} testID="artifact-version-switcher">
                    <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={[styles.versionRow, bodyHorizPad]}
                    >
                        <Text style={styles.versionLabel}>Versions:</Text>
                        {versions.map((ver, idx) => {
                            const active = ver.VersionNumber === activeArtifact.Version;
                            const isLatest = idx === 0;
                            return (
                                <Pressable
                                    key={ver.ID || `v-${ver.VersionNumber}`}
                                    testID={`artifact-version-pill-${ver.VersionNumber}`}
                                    accessibilityRole="tab"
                                    accessibilityState={{ selected: active }}
                                    style={[styles.versionPill, active && styles.versionPillActive]}
                                    onPress={() => OnSelectVersion(ver.VersionNumber)}
                                >
                                    <Text
                                        style={[
                                            styles.versionPillText,
                                            active && styles.versionPillTextActive,
                                        ]}
                                    >
                                        v{ver.VersionNumber}
                                        {isLatest ? ' (Latest)' : ''}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </ScrollView>
                </View>
            ) : null}

            {/* Non-destructive version-switch error banner */}
            {VersionErrorMessage ? (
                <View style={styles.versionErrorBanner} testID="artifact-version-error" accessibilityRole="alert">
                    <Text style={styles.versionErrorText} numberOfLines={2}>
                        {VersionErrorMessage}
                    </Text>
                    {OnDismissVersionError ? (
                        <Pressable onPress={OnDismissVersionError} hitSlop={8} accessibilityRole="button">
                            <Icons.X size={15} color={Colors.danger} />
                        </Pressable>
                    ) : null}
                </View>
            ) : null}

            {/* Body */}
            {Loading && !activeArtifact ? (
                <View style={styles.loadingBlock} testID="artifact-viewer-loading">
                    <ActivityIndicator color={Colors.brand} />
                    <Text style={styles.loadingText}>Loading artifact…</Text>
                </View>
            ) : ErrorMessage ? (
                <View style={styles.loadingBlock} testID="artifact-viewer-error" accessibilityRole="alert">
                    <Text style={styles.errorText}>{ErrorMessage}</Text>
                    {OnRetry ? (
                        <Pressable
                            testID="artifact-viewer-retry-btn"
                            accessibilityRole="button"
                            onPress={OnRetry}
                            style={styles.retryBtn}
                        >
                            <Text style={styles.retryBtnText}>Retry</Text>
                        </Pressable>
                    ) : null}
                </View>
            ) : LoadingVersion ? (
                <View style={styles.loadingBlock}>
                    <ActivityIndicator color={Colors.brand} />
                    <Text style={styles.loadingText}>Loading version…</Text>
                </View>
            ) : !activeArtifact ? (
                <View style={styles.loadingBlock} testID="artifact-viewer-empty">
                    <Text style={styles.errorText}>Artifact not found.</Text>
                </View>
            ) : (
                <ScrollView
                    contentContainerStyle={[
                        styles.body,
                        bodyHorizPad,
                        ShowBottomBar
                            ? { paddingBottom: Math.max(viewport.Insets.bottom + 80, 100) }
                            : { paddingBottom: Math.max(viewport.Insets.bottom + 24, 48) },
                    ]}
                >
                    <View
                        testID="artifact-viewer-content-column"
                        style={isWidthCapped ? styles.landscapeContent : undefined}
                        onLayout={(event) => {
                            const width = Math.floor(event.nativeEvent.layout.width);
                            if (width > 0) {
                                setMeasuredContentWidth((prev) => (prev === width ? prev : width));
                            }
                        }}
                    >
                        {cleanDescription ? (
                            <Text style={styles.description}>{cleanDescription}</Text>
                        ) : null}
                        <ArtifactContentView
                            key={contentInstanceKey}
                            artifact={activeArtifact}
                            OnActiveSheetChange={setActiveSheetIndex}
                            ContainerWidth={containerWidthForArtifact}
                            OnBeforeNavigate={OnBeforeNavigate ?? (CloseStyle === 'close' ? OnClose : undefined)}
                        />
                    </View>
                </ScrollView>
            )}

            {ShowBottomBar && activeArtifact ? (
                <View
                    style={[
                        styles.bottomBar,
                        bodyHorizPad,
                        { paddingBottom: Math.max(viewport.Insets.bottom, 14) },
                    ]}
                >
                    <Pressable style={styles.backBtn} onPress={OnClose} accessibilityRole="button">
                        <Icons.ChevronLeft size={16} color={Colors.inverse} strokeWidth={2.2} />
                        <Text style={styles.backBtnText}>{BottomBarBackLabel}</Text>
                    </Pressable>
                    <Pressable
                        style={styles.micBtn}
                        onPress={() => router.push('/voice-mode')}
                        accessibilityRole="button"
                        accessibilityLabel="Open voice mode"
                    >
                        <Icons.Mic size={18} color={Colors.inverse} strokeWidth={2.2} />
                    </Pressable>
                </View>
            ) : null}
        </SafeAreaView>
    );
}

/** Props for {@link MobileArtifactViewer}. */
export interface MobileArtifactViewerProps {
    readonly ArtifactID: string | undefined;
    readonly Source?: ArtifactSource;
    readonly VersionID?: string | null;
    readonly OnClose: () => void;
    readonly CloseStyle?: 'back' | 'close';
    readonly ShowBottomBar?: boolean;
    readonly BottomBarBackLabel?: string;
}

/**
 * Stateful full-screen artifact viewer loading via `UseArtifact`, with lazy
 * per-version content hydration when switching to older versions.
 */
export function MobileArtifactViewer({
    ArtifactID,
    Source,
    VersionID,
    OnClose,
    CloseStyle = 'back',
    ShowBottomBar = false,
    BottomBarBackLabel,
}: MobileArtifactViewerProps) {
    const { artifact, loading, error, refresh } = UseArtifact(ArtifactID, Source, VersionID);
    const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
    const [hydratedArtifact, setHydratedArtifact] = useState<LoadedArtifact | null>(null);
    const [loadingVersion, setLoadingVersion] = useState(false);
    const [versionError, setVersionError] = useState<string | null>(null);
    const versionEpochRef = useRef(0);

    useEffect(() => {
        versionEpochRef.current += 1;
        setSelectedVersion(null);
        setHydratedArtifact(artifact);
        setLoadingVersion(false);
        setVersionError(null);
    }, [artifact, ArtifactID, VersionID]);

    const handleSelectVersion = useCallback(
        async (versionNumber: number) => {
            const current = hydratedArtifact ?? artifact;
            // Always bump the request epoch so selecting an already-loaded version immediately
            // invalidates any older in-flight lazy version fetch.
            const epoch = ++versionEpochRef.current;
            setVersionError(null);
            if (!current?.Versions) {
                setLoadingVersion(false);
                setSelectedVersion(versionNumber);
                return;
            }

            const target = current.Versions.find((v) => v.VersionNumber === versionNumber);
            if (!target || target.ContentLoaded !== false || target.ContentMode === 'File') {
                setLoadingVersion(false);
                setSelectedVersion(versionNumber);
                return;
            }

            setLoadingVersion(true);
            try {
                const content = await LoadArtifactVersionContent(target.ID, current.Source ?? 'artifact');
                if (versionEpochRef.current !== epoch) return;
                setHydratedArtifact((prev) => {
                    const base = prev ?? current;
                    if (!base.Versions) return base;
                    return {
                        ...base,
                        Versions: base.Versions.map((v) =>
                            v.VersionNumber === versionNumber
                                ? { ...v, Content: content, ContentLoaded: true }
                                : v,
                        ),
                    };
                });
                setSelectedVersion(versionNumber);
            } catch (err) {
                if (versionEpochRef.current === epoch) {
                    setVersionError(err instanceof Error ? err.message : String(err));
                }
            } finally {
                if (versionEpochRef.current === epoch) {
                    setLoadingVersion(false);
                }
            }
        },
        [hydratedArtifact, artifact],
    );

    return (
        <MobileArtifactViewerBody
            Artifact={hydratedArtifact ?? artifact}
            Loading={loading}
            LoadingVersion={loadingVersion}
            ErrorMessage={error?.message ?? null}
            VersionErrorMessage={versionError}
            SelectedVersionNumber={selectedVersion}
            OnSelectVersion={(n) => void handleSelectVersion(n)}
            OnRetry={refresh}
            OnDismissVersionError={() => setVersionError(null)}
            OnClose={OnClose}
            CloseStyle={CloseStyle}
            ShowBottomBar={ShowBottomBar}
            BottomBarBackLabel={BottomBarBackLabel}
        />
    );
}

/** Selection state for opening {@link MobileArtifactViewerModal} from Chat or Library. */
export interface ActiveArtifactSheetRequest {
    readonly ArtifactID: string;
    readonly ArtifactVersionID?: string | null;
    readonly Source?: ArtifactSource;
}

/**
 * Full-screen sheet modal wrapping {@link MobileArtifactViewer} for instant tap-to-open
 * artifact inspection inside Mobile Chat and Library without losing scroll position.
 */
export function MobileArtifactViewerModal({
    Request,
    OnClose,
}: {
    readonly Request: ActiveArtifactSheetRequest | null;
    readonly OnClose: () => void;
}) {
    if (!Request) {
        return null;
    }
    return (
        <LockAwareModal
            visible
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={OnClose}
        >
            <MobileArtifactViewer
                ArtifactID={Request.ArtifactID}
                Source={Request.Source}
                VersionID={Request.ArtifactVersionID}
                OnClose={OnClose}
                CloseStyle="close"
            />
        </LockAwareModal>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        safe: { flex: 1, backgroundColor: Colors.bg },
        header: {
            height: 56,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            backgroundColor: Colors.surface,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        headerLandscape: {
            height: COMPACT_HEADER_HEIGHT_PX,
        },
        iconBtn: {
            width: 36,
            height: 36,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: Radius.md,
        },
        headerActions: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
        },
        headerCenter: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: 4 },
        headerCenterLandscape: {
            flexDirection: 'row',
            alignItems: 'baseline',
            justifyContent: 'center',
            gap: 8,
        },
        headerTitle: {
            fontSize: 15.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
            width: '100%',
            textAlign: 'center',
        },
        headerTitleLandscape: {
            maxWidth: 360,
            flexShrink: 1,
        },
        landscapeContent: {
            width: '100%',
            maxWidth: LANDSCAPE_MAX_CONTENT_WIDTH_PX,
            alignSelf: 'center',
        },
        headerSub: { fontSize: 11.5, color: Colors.ink3, marginTop: 1 },

        versionBar: {
            backgroundColor: Colors.surface,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
            paddingVertical: 8,
        },
        versionRow: {
            paddingHorizontal: 16,
            gap: 7,
            alignItems: 'center',
        },
        versionLabel: {
            fontSize: 12,
            fontWeight: Type.semibold,
            color: Colors.ink3,
            marginRight: 2,
        },
        versionPill: {
            paddingHorizontal: 11,
            paddingVertical: 5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        versionPillActive: {
            backgroundColor: Colors.brand,
            borderColor: Colors.brand,
        },
        versionPillText: {
            fontSize: 12,
            fontWeight: Type.semibold,
            color: Colors.ink2,
        },
        versionPillTextActive: {
            color: Colors.inverse,
        },
        versionErrorBanner: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingHorizontal: 14,
            paddingVertical: 9,
            backgroundColor: Colors.dangerSoft,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.danger,
        },
        versionErrorText: { flex: 1, fontSize: 12.5, color: Colors.danger },

        loadingBlock: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            padding: 32,
            gap: 10,
        },
        loadingText: { fontSize: 13.5, color: Colors.ink3 },
        errorText: { fontSize: 13, color: Colors.danger, textAlign: 'center' },
        retryBtn: {
            marginTop: 4,
            paddingHorizontal: 16,
            paddingVertical: 8,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        retryBtnText: { fontSize: 13, fontWeight: Type.semibold, color: Colors.brand },
        body: { padding: 16, paddingBottom: 48 },
        bodyWithBottomBar: { paddingBottom: 100 },
        description: { fontSize: 14, color: Colors.ink2, lineHeight: 21, marginBottom: 14 },
        bottomBar: {
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            flexDirection: 'row',
            gap: 8,
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: 28,
            backgroundColor: Colors.bg,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        backBtn: {
            flex: 1,
            height: 50,
            borderRadius: Radius.lg,
            backgroundColor: Colors.ink,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
        },
        backBtnText: { color: Colors.inverse, fontSize: 14.5, fontWeight: Type.semibold },
        micBtn: {
            width: 50,
            height: 50,
            borderRadius: Radius.lg,
            backgroundColor: Colors.brand,
            alignItems: 'center',
            justifyContent: 'center',
            ...Shadow.cardLarge,
        },
    });
