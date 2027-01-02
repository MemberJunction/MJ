/**
 * @fileoverview Reusable live Mobile View Viewer rendering `MJ: User Views` in
 * Chart (bar, line, area, pie/donut, dual-axis combo), Cards, and Table modes.
 *
 * Shared between:
 * - Data Explorer → Views → View Detail (`/explorer/view/[id]`)
 * - Chat → User View Artifact Viewer (with 1-tap "Open in Data Explorer" button)
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import { router } from 'expo-router';
import { Metadata } from '@memberjunction/core';
import { Icons } from '@/components/Icon';
import { ViewChart } from '@/components/charts/ViewChart';
import {
    BuildChartCategoryDrilldownFilter,
    LoadSavedViewExecution,
    type LoadedSavedViewExecution,
    type MobileViewDisplayMode,
    type SavedViewExecutionResult,
    type SavedViewExecutionTarget,
} from '@/data/services/views';
import {
    ComputeChartCanvasWidth,
    ComputeHorizontalSafePadding,
    ComputeLandscapeChartHeight,
    LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { useMJ } from '@/providers/mj-provider';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link MobileUserViewViewer}. */
export interface MobileUserViewViewerProps {
    /** Target saved view ID or live entity view configuration. */
    readonly Target: SavedViewExecutionTarget;
    /** When true, shows a 1-tap "Open in Data Explorer" button (used inside Chat artifact viewer). */
    readonly ShowOpenInExplorer?: boolean;
    /** Optional back handler; in landscape collapses Back + Title + Mode Switcher + Refresh into one 44px top toolbar. */
    readonly OnBack?: () => void;
    /** Fallback header title while loading when using unified landscape toolbar. */
    readonly HeaderTitle?: string;
    /** Optional callback invoked before navigating out (e.g. to close an enclosing modal). */
    readonly OnBeforeNavigate?: () => void;
    /** Optional callback notified whenever the loaded view title/subtitle updates. */
    readonly OnHeaderMetaChange?: (meta: { Title: string; Subtitle: string }) => void;
}

const MODE_OPTIONS: ReadonlyArray<{ readonly Key: MobileViewDisplayMode; readonly Label: string }> = [
    { Key: 'chart', Label: 'Chart' },
    { Key: 'cards', Label: 'Cards' },
    { Key: 'table', Label: 'Table' },
];

/**
 * Pure presentational body for {@link MobileUserViewViewer}, exported for unit testing
 * without requiring live provider hooks.
 */
export function MobileUserViewViewerBody({
    Result,
    Loading,
    LoadingMore,
    ActiveMode,
    ShowOpenInExplorer,
    HeaderTitle,
    OnBack,
    DrilldownLabel,
    OnClearDrilldown,
    OnDrillDownCategory,
    OnSwitchMode,
    OnRefresh,
    OnLoadMore,
    OnOpenRecord,
    OnOpenInExplorer,
}: {
    readonly Result: SavedViewExecutionResult | null;
    readonly Loading: boolean;
    readonly LoadingMore: boolean;
    readonly ActiveMode: MobileViewDisplayMode;
    readonly ShowOpenInExplorer?: boolean;
    readonly HeaderTitle?: string;
    readonly OnBack?: () => void;
    readonly DrilldownLabel?: string | null;
    readonly OnClearDrilldown?: () => void;
    readonly OnDrillDownCategory?: (category: string, isOverflow?: boolean) => void;
    readonly OnSwitchMode: (mode: MobileViewDisplayMode) => void;
    readonly OnRefresh: () => void;
    readonly OnLoadMore?: () => void;
    readonly OnOpenRecord: (entityName: string, recordId: string) => void;
    readonly OnOpenInExplorer?: (loaded: LoadedSavedViewExecution) => void;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const isLandscape = viewport.IsLandscape;
    const isStandaloneLandscape = isLandscape && Boolean(OnBack);
    const isStandalonePortrait = !isLandscape && Boolean(OnBack);
    const [chartCalloutVisible, setChartCalloutVisible] = useState(false);
    const resultViewKey = Result?.Status === 'ok' ? `${Result.ViewID ?? ''}:${Result.EntityName}` : '';

    useEffect(() => {
        if (ActiveMode !== 'chart') {
            setChartCalloutVisible(false);
        }
    }, [ActiveMode, resultViewKey]);

    const horizPad = ComputeHorizontalSafePadding(viewport.Insets, isStandaloneLandscape ? 12 : 0);
    const portraitHorizPad = ComputeHorizontalSafePadding(viewport.Insets, 16);
    const chartWidth = ComputeChartCanvasWidth({
        ViewportWidth: viewport.Width,
        LeftInset: viewport.Insets.left,
        RightInset: viewport.Insets.right,
        HorizontalPadding: isLandscape ? 48 : 60,
    });

    const resolvedTitle =
        Result?.Status === 'ok' ? Result.ViewName : (HeaderTitle?.trim() || 'View');

    const renderModeSegmented = () => (
        <View style={styles.segmented} accessibilityRole="tablist">
            {MODE_OPTIONS.map((opt) => {
                const selected = ActiveMode === opt.Key;
                return (
                    <Pressable
                        key={opt.Key}
                        testID={`view-mode-${opt.Key}`}
                        accessibilityRole="tab"
                        accessibilityState={{ selected }}
                        style={[
                            styles.segBtn,
                            isLandscape && styles.segBtnCompact,
                            selected && styles.segBtnActive,
                        ]}
                        onPress={() => OnSwitchMode(opt.Key)}
                    >
                        <Text style={[styles.segText, selected && styles.segTextActive]}>
                            {opt.Label}
                        </Text>
                    </Pressable>
                );
            })}
        </View>
    );

    const renderRefreshButton = () => (
        <Pressable
            testID="view-refresh-btn"
            style={({ pressed }) => [
                styles.refreshBtn,
                isLandscape && styles.refreshBtnCompact,
                pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Refresh view"
            onPress={OnRefresh}
        >
            {Loading ? (
                <ActivityIndicator size="small" color={Colors.brand} />
            ) : (
                <Text style={styles.refreshText}>Refresh</Text>
            )}
        </Pressable>
    );

    const renderStandaloneLandscapeBar = (subtitleCount?: string | null) => (
        <View
            testID="view-landscape-toolbar"
            style={[styles.landscapeTopBar, ComputeHorizontalSafePadding(viewport.Insets, 10)]}
        >
            {OnBack ? (
                <Pressable
                    hitSlop={8}
                    style={styles.landscapeBackBtn}
                    accessibilityRole="button"
                    accessibilityLabel="Back"
                    onPress={OnBack}
                >
                    <Icons.ChevronLeft size={21} color={Colors.ink} strokeWidth={2.2} />
                </Pressable>
            ) : null}
            <View style={styles.landscapeTitleWrap}>
                <Text style={styles.landscapeTitle} numberOfLines={1}>
                    {resolvedTitle}
                </Text>
                {subtitleCount ? (
                    <Text style={styles.landscapeCount} numberOfLines={1}>
                        {subtitleCount}
                    </Text>
                ) : null}
            </View>
            {renderModeSegmented()}
            {renderRefreshButton()}
        </View>
    );

    if (Loading && !Result) {
        return (
            <View style={isStandaloneLandscape ? styles.landscapeRoot : undefined}>
                {isStandaloneLandscape ? renderStandaloneLandscapeBar(null) : null}
                <View style={styles.centerBox} testID="view-viewer-loading">
                    <ActivityIndicator color={Colors.brand} />
                    <Text style={styles.statusMuted}>Loading view…</Text>
                </View>
            </View>
        );
    }

    if (!Result) {
        return (
            <View style={isStandaloneLandscape ? styles.landscapeRoot : undefined}>
                {isStandaloneLandscape ? renderStandaloneLandscapeBar(null) : null}
                <View style={styles.centerBox}>
                    <Text style={styles.statusMuted}>No view selected.</Text>
                </View>
            </View>
        );
    }

    if (Result.Status === 'permission-denied') {
        return (
            <View style={isStandaloneLandscape ? styles.landscapeRoot : undefined}>
                {isStandaloneLandscape ? renderStandaloneLandscapeBar(null) : null}
                <View style={[styles.alertBox, isStandaloneLandscape && styles.landscapeInsetBox]} accessibilityRole="alert">
                    <Text style={styles.alertWarn}>{Result.Message}</Text>
                </View>
            </View>
        );
    }

    if (Result.Status === 'not-found' || Result.Status === 'error') {
        return (
            <View style={isStandaloneLandscape ? styles.landscapeRoot : undefined}>
                {isStandaloneLandscape ? renderStandaloneLandscapeBar(null) : null}
                <View style={[styles.errorBox, isStandaloneLandscape && styles.landscapeInsetBox]} accessibilityRole="alert">
                    <Text style={styles.alertError}>{Result.Message}</Text>
                    <Pressable style={styles.retryBtn} onPress={OnRefresh} accessibilityRole="button">
                        <Text style={styles.retryText}>Retry</Text>
                    </Pressable>
                </View>
            </View>
        );
    }

    const hasNoticeBanner =
        ActiveMode === 'chart' &&
        (Result.Truncated ||
            Boolean(
                Result.ChartProjection &&
                    Result.ChartProjection.TruncatedCategoryCount > 0 &&
                    Result.ChartProjection.OverflowCategoryIndex < 0,
            ));
    const hasSecondaryAxis = Boolean(
        Result.ChartProjection?.Series.some((s) => s.AxisIndex === 1),
    );
    const hasAxisHeader = Boolean(
        Result.PrimaryValueLabel || (hasSecondaryAxis && Result.SecondaryValueLabel),
    );
    const chartHeightLandscape = isLandscape
        ? ComputeLandscapeChartHeight({
              ViewportHeight: viewport.Height,
              TopInset: viewport.Insets.top,
              BottomInset: viewport.Insets.bottom,
              ToolbarHeight: LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
              HasAxisHeader: hasAxisHeader,
              HasLegend: Result.ShowLegend !== false && (Result.ChartProjection?.Series.length ?? 0) > 0,
              HasNoticeBanner: hasNoticeBanner,
              HasDrilldownBanner: Boolean(DrilldownLabel && OnClearDrilldown),
              HasExplorerCta: Boolean(ShowOpenInExplorer && OnOpenInExplorer),
              HasCallout: chartCalloutVisible,
          })
        : undefined;

    const landscapeCountLabel =
        Result.TotalRowCount !== null
            ? `${Result.TotalRowCount.toLocaleString()} rec${Result.TotalRowCount === 1 ? '' : 's'}`
            : Result.EntityDisplayName;

    const bannersAndActions = (
        <>
            {/* Active chart drill-down filter chip */}
            {DrilldownLabel && OnClearDrilldown ? (
                <View style={styles.drilldownBanner} testID="view-drilldown-filter-banner">
                    <Text style={styles.drilldownBannerText} numberOfLines={1}>
                        Filtered: {DrilldownLabel}
                    </Text>
                    <Pressable
                        testID="view-drilldown-clear-btn"
                        accessibilityRole="button"
                        accessibilityLabel="Clear chart filter"
                        onPress={OnClearDrilldown}
                        style={styles.drilldownClearBtn}
                    >
                        <Icons.X size={13} color={Colors.brand} />
                        <Text style={styles.drilldownClearText}>Clear</Text>
                    </Pressable>
                </View>
            ) : null}

            {/* 1-tap Open in Data Explorer CTA (shown inside Chat User View artifacts) */}
            {ShowOpenInExplorer && OnOpenInExplorer ? (
                <Pressable
                    testID="open-in-data-explorer-btn"
                    style={({ pressed }) => [styles.explorerCta, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityLabel="Open in Data Explorer"
                    onPress={() => OnOpenInExplorer(Result)}
                >
                    <Icons.Grid size={15} color={Colors.inverse} strokeWidth={2.2} />
                    <Text style={styles.explorerCtaText}>Open in Data Explorer</Text>
                    <Icons.ChevronRight size={15} color={Colors.inverse} strokeWidth={2.4} />
                </Pressable>
            ) : null}

            {/* Chart sampling cap notice when matching rows exceed MAX_CHART_AGGREGATION_ROWS */}
            {ActiveMode === 'chart' && Result.Truncated ? (
                <View style={styles.alertBox} testID="view-chart-truncated-banner" accessibilityRole="alert">
                    <Text style={styles.alertWarn}>
                        Showing first {Result.LoadedRowCount.toLocaleString()} of{' '}
                        {(Result.TotalRowCount ?? Result.LoadedRowCount).toLocaleString()} matching records
                        (chart sampling limit). Switch to Table or Cards to browse all rows.
                    </Text>
                </View>
            ) : null}

            {/* Category truncation notice when ChartProjection omitted categories (TruncatedCategoryCount > 0) */}
            {ActiveMode === 'chart' &&
            Result.ChartProjection &&
            Result.ChartProjection.TruncatedCategoryCount > 0 &&
            Result.ChartProjection.OverflowCategoryIndex < 0 ? (
                <View
                    style={styles.alertBox}
                    testID="view-chart-truncated-categories-banner"
                    accessibilityRole="alert"
                >
                    <Text style={styles.alertWarn}>
                        Showing {Result.ChartProjection.Categories.length.toLocaleString()} of{' '}
                        {(
                            Result.ChartProjection.Categories.length +
                            Result.ChartProjection.TruncatedCategoryCount
                        ).toLocaleString()}{' '}
                        categories ({Result.ChartProjection.TruncatedCategoryCount.toLocaleString()}{' '}
                        omitted). Switch to Table or Cards to view all data.
                    </Text>
                </View>
            ) : null}
        </>
    );

    const activeViewBody =
        Loading && Result.ActiveMode !== ActiveMode ? (
            <View style={styles.centerBox} testID="view-mode-switching">
                <ActivityIndicator color={Colors.brand} />
                <Text style={styles.statusMuted}>Loading {ActiveMode} view…</Text>
            </View>
        ) : ActiveMode === 'chart' ? (
            <View style={[styles.chartCard, isLandscape && styles.chartCardLandscape]}>
                {Result.ChartProjection && Result.ChartConfig ? (
                    <ViewChart
                        Projection={Result.ChartProjection}
                        Config={Result.ChartConfig}
                        Width={chartWidth}
                        Height={chartHeightLandscape}
                        CompactLandscape={isLandscape}
                        Title={Result.ChartTitle}
                        ShowDataLabels={Result.ShowDataLabels}
                        ShowLegend={Result.ShowLegend}
                        PrimaryAxisLabel={Result.PrimaryValueLabel}
                        SecondaryAxisLabel={Result.SecondaryValueLabel}
                        OnDrillDownCategory={OnDrillDownCategory}
                        OnCalloutVisibilityChange={setChartCalloutVisible}
                    />
                ) : (
                    <Text style={styles.statusMuted}>Loading chart…</Text>
                )}
            </View>
        ) : Result.Rows.length === 0 ? (
            <View style={styles.centerBox}>
                <Text style={styles.statusMuted}>No records match this view.</Text>
            </View>
        ) : ActiveMode === 'cards' ? (
            <View style={styles.cardsList} testID="view-cards-list">
                {Result.Rows.map((row, idx) => (
                    <Pressable
                        key={row.RecordId || `card-${idx}`}
                        testID={`view-card-row-${idx}`}
                        style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                        accessibilityRole="button"
                        accessibilityLabel={`Open ${row.Title}`}
                        disabled={!row.RecordId}
                        onPress={() => row.RecordId && OnOpenRecord(Result.EntityName, row.RecordId)}
                    >
                        <View style={styles.cardHeader}>
                            <Text style={styles.cardTitle} numberOfLines={1}>
                                {row.Title}
                            </Text>
                            <Icons.ChevronRight size={15} color={Colors.ink3} strokeWidth={2} />
                        </View>
                        {row.Fields.slice(0, 4).map((f) => (
                            <View key={f.Key} style={styles.cardFieldRow}>
                                <Text style={styles.cardFieldLabel} numberOfLines={1}>
                                    {f.Label}
                                </Text>
                                <Text style={styles.cardFieldValue} numberOfLines={2}>
                                    {f.Value}
                                </Text>
                            </View>
                        ))}
                    </Pressable>
                ))}
            </View>
        ) : (
            <ScrollView
                horizontal
                directionalLockEnabled
                nestedScrollEnabled
                showsHorizontalScrollIndicator
                style={styles.tableScroll}
                testID="view-table-list"
            >
                <View style={styles.table}>
                    <View style={[styles.tableRow, styles.tableHeaderRow]}>
                        {Result.Columns.map((col) => (
                            <View key={col.Key} style={styles.tableCell}>
                                <Text style={styles.tableHeaderText} numberOfLines={1}>
                                    {col.Label}
                                </Text>
                            </View>
                        ))}
                    </View>
                    {Result.Rows.map((row, rIdx) => (
                        <Pressable
                            key={row.RecordId || `tr-${rIdx}`}
                            testID={`view-table-row-${rIdx}`}
                            style={({ pressed }) => [
                                styles.tableRow,
                                rIdx % 2 === 1 && styles.tableAltRow,
                                pressed && styles.tableRowPressed,
                            ]}
                            disabled={!row.RecordId}
                            accessibilityRole="button"
                            onPress={() => row.RecordId && OnOpenRecord(Result.EntityName, row.RecordId)}
                        >
                            {Result.Columns.map((col) => (
                                <View key={col.Key} style={styles.tableCell}>
                                    <Text style={styles.tableCellText} numberOfLines={2}>
                                        {row.Cells[col.Key] ?? '—'}
                                    </Text>
                                </View>
                            ))}
                        </Pressable>
                    ))}
                </View>
            </ScrollView>
        );

    const paginationFooter =
        ActiveMode !== 'chart' && Result.HasMore && OnLoadMore ? (
            <Pressable
                testID="view-load-more-btn"
                style={({ pressed }) => [styles.loadMoreBtn, pressed && styles.pressed]}
                disabled={LoadingMore}
                accessibilityRole="button"
                onPress={OnLoadMore}
            >
                {LoadingMore ? (
                    <ActivityIndicator size="small" color={Colors.brand} />
                ) : (
                    <Text style={styles.loadMoreText}>Load more records</Text>
                )}
            </Pressable>
        ) : null;

    // Full-screen landscape mode on ExplorerViewDetailScreen: single 44px top toolbar +
    // full-bleed Chart canvas (100% remaining height; enables safe vertical scroll when a
    // category inspection callout or truncation notice is visible so nothing clips on 393pt viewports)
    // or scrollable Cards/Table.
    if (isStandaloneLandscape) {
        const bottomClearance = Math.max(viewport.Insets.bottom, 6);
        const allowChartScroll = chartCalloutVisible || hasNoticeBanner;
        return (
            <View style={styles.landscapeRoot} testID="mobile-user-view-viewer">
                {renderStandaloneLandscapeBar(landscapeCountLabel)}
                {ActiveMode === 'chart' ? (
                    <View
                        testID="view-landscape-chart-canvas"
                        style={[
                            styles.landscapeChartStage,
                            horizPad,
                            { paddingBottom: bottomClearance },
                        ]}
                    >
                        <ScrollView
                            testID="view-landscape-chart-scroll"
                            style={styles.landscapeScroll}
                            contentContainerStyle={styles.landscapeChartScrollContent}
                            scrollEnabled={allowChartScroll}
                            showsVerticalScrollIndicator={false}
                        >
                            {bannersAndActions}
                            {activeViewBody}
                        </ScrollView>
                    </View>
                ) : (
                    <ScrollView
                        style={styles.landscapeScroll}
                        contentContainerStyle={[
                            styles.landscapeScrollContent,
                            horizPad,
                            { paddingBottom: Math.max(viewport.Insets.bottom, 20) },
                        ]}
                    >
                        {bannersAndActions}
                        {activeViewBody}
                        {paginationFooter}
                    </ScrollView>
                )}
            </View>
        );
    }

    const portraitOrInlineContent = (
        <View style={styles.root} testID="mobile-user-view-viewer">
            {isLandscape ? (
                <View testID="view-landscape-toolbar" style={styles.landscapeInlineToolbar}>
                    <Text style={styles.landscapeTitle} numberOfLines={1}>
                        {resolvedTitle}
                    </Text>
                    {renderModeSegmented()}
                    {renderRefreshButton()}
                </View>
            ) : (
                <>
                    {/* Portrait Toolbar: Mode Switcher (Chart | Cards | Table) + Refresh */}
                    <View style={styles.toolbar}>
                        {renderModeSegmented()}
                        {renderRefreshButton()}
                    </View>

                    {/* Portrait Metadata strip */}
                    <View style={styles.metaStrip}>
                        <View style={styles.entityPill}>
                            <Icons.Database size={12} color={Colors.brand} strokeWidth={2.2} />
                            <Text style={styles.entityPillText} numberOfLines={1}>
                                {Result.EntityDisplayName}
                            </Text>
                        </View>
                        {Result.TotalRowCount !== null ? (
                            <Text style={styles.metaCount}>
                                {Result.TotalRowCount.toLocaleString()} record{Result.TotalRowCount === 1 ? '' : 's'}
                            </Text>
                        ) : null}
                        {Result.ActiveMode === 'chart' && Result.ChartConfig ? (
                            <View style={styles.typePill}>
                                <Text style={styles.typePillText}>
                                    {Result.ChartConfig.ChartType.toUpperCase()}
                                </Text>
                            </View>
                        ) : null}
                    </View>
                </>
            )}

            {bannersAndActions}
            {activeViewBody}
            {paginationFooter}
        </View>
    );

    if (isStandalonePortrait) {
        return (
            <ScrollView
                style={styles.portraitScroll}
                contentContainerStyle={[
                    styles.portraitScrollContent,
                    portraitHorizPad,
                    { paddingBottom: Math.max(viewport.Insets.bottom + 24, 48) },
                ]}
            >
                {portraitOrInlineContent}
            </ScrollView>
        );
    }

    return portraitOrInlineContent;
}

/**
 * Stateful live Mobile View Viewer with race-safe epoch guards, mode switching,
 * Refresh, Load More pagination, and tap-to-open record navigation.
 */
export function MobileUserViewViewer({
    Target,
    ShowOpenInExplorer = false,
    OnBack,
    HeaderTitle,
    OnBeforeNavigate,
    OnHeaderMetaChange,
}: MobileUserViewViewerProps) {
    const { status } = useMJ();
    const [modeOverride, setModeOverride] = useState<MobileViewDisplayMode | undefined>(undefined);
    const [drilldown, setDrilldown] = useState<{ Label: string; Filter: string } | null>(null);
    const [result, setResult] = useState<SavedViewExecutionResult | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const requestEpochRef = useRef(0);

    const viewId = Target.ViewID;
    const entityName = Target.EntityName;
    const extraFilter = Target.ExtraFilter;
    const viewTypeOverride = Target.ViewTypeOverride;
    const titleOverride = Target.TitleOverride;

    const combineFilters = useCallback(
        (drillFilter: string | null | undefined): string | undefined => {
            const parts = [extraFilter?.trim(), drillFilter?.trim()].filter((p): p is string => Boolean(p));
            if (parts.length === 0) return undefined;
            if (parts.length === 1) return parts[0];
            return `(${parts[0]}) AND (${parts[1]})`;
        },
        [extraFilter],
    );

    const load = useCallback(
        async (
            requestedMode?: MobileViewDisplayMode,
            forceRefresh = false,
            drillFilterOverride?: string | null,
        ) => {
            if (status !== 'ready') return;
            const epoch = ++requestEpochRef.current;
            setLoading(true);
            setLoadingMore(false);
            try {
                const res = await LoadSavedViewExecution(
                    {
                        ViewID: viewId,
                        EntityName: entityName,
                        ExtraFilter: combineFilters(drillFilterOverride),
                        ViewTypeOverride: viewTypeOverride,
                        TitleOverride: titleOverride,
                    },
                    {
                        ModeOverride: requestedMode,
                        StartRow: 0,
                        ForceRefreshView: forceRefresh,
                    },
                );
                if (requestEpochRef.current !== epoch) return;
                setResult(res);
                if (res.Status === 'ok') {
                    OnHeaderMetaChange?.({
                        Title: res.ViewName,
                        Subtitle: `${res.EntityDisplayName} · ${res.ViewTypeLabel}`,
                    });
                }
            } finally {
                if (requestEpochRef.current === epoch) {
                    setLoading(false);
                }
            }
        },
        [status, viewId, entityName, combineFilters, viewTypeOverride, titleOverride, OnHeaderMetaChange],
    );

    useEffect(() => {
        setModeOverride(undefined);
        setDrilldown(null);
        void load(undefined, false, null);
    }, [load]);

    const activeMode: MobileViewDisplayMode =
        modeOverride ?? (result?.Status === 'ok' ? result.ActiveMode : 'table');

    const handleSwitchMode = useCallback(
        (nextMode: MobileViewDisplayMode) => {
            if (nextMode === activeMode && result?.Status === 'ok') return;
            setModeOverride(nextMode);
            const activeDrill = nextMode === 'chart' ? null : drilldown?.Filter ?? null;
            if (nextMode === 'chart' && drilldown) {
                setDrilldown(null);
            }
            void load(nextMode, false, activeDrill);
        },
        [activeMode, result, load, drilldown],
    );

    const handleDrillDownCategory = useCallback(
        (category: string, isOverflow?: boolean) => {
            if (!result || result.Status !== 'ok' || !result.ChartConfig) return;
            const md = new Metadata(); // global-provider-ok: single-provider mobile client
            const entityInfo = md.EntityByName(result.EntityName) ?? null;
            const predicate = BuildChartCategoryDrilldownFilter(result.ChartConfig, category, {
                Entity: entityInfo,
                CategoryFieldSqlType: result.CategoryFieldSqlType ?? null,
                IsOverflow: isOverflow,
            });
            if (!predicate) return;
            setDrilldown({ Label: category, Filter: predicate });
            setModeOverride('cards');
            void load('cards', false, predicate);
        },
        [result, load],
    );

    const handleClearDrilldown = useCallback(() => {
        setDrilldown(null);
        void load(modeOverride, false, null);
    }, [load, modeOverride]);

    const handleRefresh = useCallback(() => {
        void load(modeOverride, true, activeMode === 'chart' ? null : drilldown?.Filter ?? null);
    }, [load, modeOverride, activeMode, drilldown]);

    const handleLoadMore = useCallback(async () => {
        if (
            status !== 'ready' ||
            loading ||
            loadingMore ||
            !result ||
            result.Status !== 'ok' ||
            !result.HasMore ||
            result.ActiveMode === 'chart'
        ) {
            return;
        }
        const epoch = requestEpochRef.current;
        setLoadingMore(true);
        try {
            const nextPage = await LoadSavedViewExecution(
                {
                    ViewID: viewId,
                    EntityName: entityName,
                    ExtraFilter: combineFilters(drilldown?.Filter ?? null),
                    ViewTypeOverride: viewTypeOverride,
                    TitleOverride: titleOverride,
                },
                {
                    ModeOverride: result.ActiveMode,
                    StartRow: result.NextStartRow,
                },
            );
            if (requestEpochRef.current !== epoch) return;
            if (nextPage.Status === 'ok') {
                setResult((prev) => {
                    if (!prev || prev.Status !== 'ok') return nextPage;
                    const seen = new Set(prev.Rows.map((r) => r.RecordId));
                    const merged = [...prev.Rows, ...nextPage.Rows.filter((r) => !seen.has(r.RecordId))];
                    return {
                        ...nextPage,
                        Rows: merged,
                    };
                });
            }
        } finally {
            if (requestEpochRef.current === epoch) {
                setLoadingMore(false);
            }
        }
    }, [status, loading, loadingMore, result, viewId, entityName, combineFilters, drilldown, viewTypeOverride, titleOverride]);

    const handleOpenRecord = useCallback(
        (targetEntityName: string, recordId: string) => {
            OnBeforeNavigate?.();
            router.push({ pathname: '/explorer/record/[id]', params: { id: recordId, entity: targetEntityName } });
        },
        [OnBeforeNavigate],
    );

    const handleOpenInExplorer = useCallback(
        (loaded: LoadedSavedViewExecution) => {
            OnBeforeNavigate?.();
            const activeFilter = combineFilters(drilldown?.Filter ?? null);
            if (loaded.ViewID) {
                router.push({
                    pathname: '/explorer/view/[id]',
                    params: {
                        id: loaded.ViewID,
                        ...(loaded.EntityName ? { entity: loaded.EntityName } : {}),
                        ...(activeFilter ? { extraFilter: activeFilter } : {}),
                    },
                });
            } else if (activeFilter) {
                router.push({
                    pathname: '/explorer/view/[id]',
                    params: {
                        id: 'entity',
                        entity: loaded.EntityName,
                        extraFilter: activeFilter,
                    },
                });
            } else {
                router.push({
                    pathname: '/explorer/entity/[name]',
                    params: { name: loaded.EntityName },
                });
            }
        },
        [OnBeforeNavigate, combineFilters, drilldown?.Filter],
    );

    return (
        <MobileUserViewViewerBody
            Result={result}
            Loading={loading}
            LoadingMore={loadingMore}
            ActiveMode={activeMode}
            ShowOpenInExplorer={ShowOpenInExplorer}
            HeaderTitle={HeaderTitle}
            OnBack={OnBack}
            DrilldownLabel={drilldown?.Label ?? null}
            OnClearDrilldown={handleClearDrilldown}
            OnDrillDownCategory={handleDrillDownCategory}
            OnSwitchMode={handleSwitchMode}
            OnRefresh={handleRefresh}
            OnLoadMore={handleLoadMore}
            OnOpenRecord={handleOpenRecord}
            OnOpenInExplorer={handleOpenInExplorer}
        />
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        root: { gap: 12 },
        landscapeRoot: { flex: 1, backgroundColor: Colors.bg },
        landscapeTopBar: {
            height: LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            backgroundColor: Colors.surface,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        landscapeInlineToolbar: {
            minHeight: LANDSCAPE_CHART_TOOLBAR_HEIGHT_PX,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
        },
        landscapeBackBtn: {
            width: 34,
            height: 34,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: Radius.md,
            flexShrink: 0,
        },
        landscapeTitleWrap: {
            flex: 1,
            flexDirection: 'row',
            alignItems: 'baseline',
            gap: 6,
            minWidth: 0,
        },
        landscapeTitle: {
            fontSize: 14.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
            flexShrink: 1,
        },
        landscapeCount: {
            fontSize: 11.5,
            fontWeight: Type.medium,
            color: Colors.ink3,
            flexShrink: 0,
        },
        landscapeChartStage: {
            flex: 1,
            paddingTop: 6,
            gap: 6,
        },
        landscapeInsetBox: {
            margin: 12,
        },
        landscapeScroll: {
            flex: 1,
        },
        landscapeChartScrollContent: {
            flexGrow: 1,
            gap: 6,
        },
        landscapeScrollContent: {
            paddingTop: 10,
            gap: 10,
        },
        portraitScroll: {
            flex: 1,
        },
        portraitScrollContent: {
            paddingTop: 16,
        },
        centerBox: { paddingVertical: 36, alignItems: 'center', gap: 10 },
        statusMuted: { fontSize: 13.5, color: Colors.ink3, textAlign: 'center' },
        alertBox: {
            backgroundColor: Colors.warnSoft,
            borderRadius: Radius.lg,
            padding: 14,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.warn,
        },
        alertWarn: { fontSize: 13, color: Colors.warn, lineHeight: 19 },
        errorBox: {
            backgroundColor: Colors.dangerSoft,
            borderRadius: Radius.lg,
            padding: 14,
            gap: 10,
            alignItems: 'center',
        },
        alertError: { fontSize: 13, color: Colors.danger, textAlign: 'center', lineHeight: 19 },
        retryBtn: {
            paddingHorizontal: 16,
            paddingVertical: 8,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface,
        },
        retryText: { fontSize: 13, fontWeight: Type.semibold, color: Colors.brand },

        toolbar: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
        },
        segmented: {
            flexDirection: 'row',
            backgroundColor: Colors.surface2,
            borderRadius: Radius.pill,
            padding: 3,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        segBtn: {
            paddingHorizontal: 13,
            paddingVertical: 6,
            borderRadius: Radius.pill,
        },
        segBtnCompact: {
            paddingHorizontal: 10,
            paddingVertical: 4,
        },
        segBtnActive: {
            backgroundColor: Colors.brand,
        },
        segText: {
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.ink2,
        },
        segTextActive: {
            color: Colors.inverse,
        },
        refreshBtn: {
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            minWidth: 68,
            alignItems: 'center',
        },
        refreshBtnCompact: {
            paddingHorizontal: 10,
            paddingVertical: 5,
            minWidth: 58,
        },
        refreshText: {
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.brand,
        },
        pressed: { opacity: 0.78 },

        metaStrip: {
            flexDirection: 'row',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
        },
        entityPill: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            backgroundColor: Colors.brandSoft,
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: Radius.pill,
        },
        entityPillText: {
            fontSize: 11.5,
            fontWeight: Type.semibold,
            color: Colors.brand,
        },
        metaCount: {
            fontSize: 12,
            color: Colors.ink3,
            fontWeight: Type.medium,
        },
        typePill: {
            backgroundColor: Colors.surface2,
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        typePillText: {
            fontSize: 10.5,
            fontWeight: Type.bold,
            color: Colors.ink2,
            letterSpacing: 0.4,
        },

        explorerCta: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            backgroundColor: Colors.brand,
            paddingVertical: 11,
            paddingHorizontal: 16,
            borderRadius: Radius.lg,
            ...Shadow.card,
        },
        drilldownBanner: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            backgroundColor: Colors.brandSoft,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.brand,
            paddingHorizontal: 12,
            paddingVertical: 8,
        },
        drilldownBannerText: {
            flex: 1,
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.brand,
        },
        drilldownClearBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
        },
        drilldownClearText: {
            fontSize: 11.5,
            fontWeight: Type.semibold,
            color: Colors.brand,
        },
        explorerCtaText: {
            fontSize: 14,
            fontWeight: Type.semibold,
            color: Colors.inverse,
        },

        chartCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            ...Shadow.card,
        },
        chartCardLandscape: {
            flex: 1,
            paddingHorizontal: 10,
            paddingVertical: 6,
            justifyContent: 'center',
        },

        cardsList: { gap: 8 },
        card: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 13,
            gap: 6,
            ...Shadow.card,
        },
        cardHeader: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            marginBottom: 2,
        },
        cardTitle: {
            flex: 1,
            fontSize: 14.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
        },
        cardFieldRow: {
            flexDirection: 'row',
            justifyContent: 'space-between',
            gap: 10,
        },
        cardFieldLabel: {
            fontSize: 12,
            color: Colors.ink3,
            maxWidth: '44%',
        },
        cardFieldValue: {
            flex: 1,
            fontSize: 12.5,
            color: Colors.ink,
            fontWeight: Type.medium,
            textAlign: 'right',
        },

        tableScroll: {
            borderRadius: Radius.lg,
        },
        table: {
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            overflow: 'hidden',
        },
        tableRow: {
            flexDirection: 'row',
        },
        tableHeaderRow: {
            backgroundColor: Colors.surface2,
        },
        tableAltRow: {
            backgroundColor: Colors.bg,
        },
        tableRowPressed: {
            backgroundColor: Colors.brandSoft,
        },
        tableCell: {
            width: 132,
            paddingHorizontal: 10,
            paddingVertical: 9,
            borderRightWidth: StyleSheet.hairlineWidth,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            justifyContent: 'center',
        },
        tableHeaderText: {
            fontSize: 11.5,
            fontWeight: Type.bold,
            color: Colors.ink2,
        },
        tableCellText: {
            fontSize: 12.5,
            color: Colors.ink,
        },

        loadMoreBtn: {
            alignSelf: 'center',
            paddingHorizontal: 20,
            paddingVertical: 10,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            marginTop: 4,
        },
        loadMoreText: {
            fontSize: 13,
            fontWeight: Type.semibold,
            color: Colors.brand,
        },
    });
