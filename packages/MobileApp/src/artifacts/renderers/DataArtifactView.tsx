import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { NormalizeToTables, type DataTable } from '@memberjunction/core';
import { Chart } from '@/components/charts/Chart';
import { ParseChartSpec, type ChartDatum, type ChartSpec } from '@/components/charts/chart-spec';
import { ViewChart } from '@/components/charts/ViewChart';
import { Icons } from '@/components/Icon';
import { HighlightCode } from '@/components/markdown/highlight';
import { runQuery, type QueryRunResult } from '@/data/services/explorer';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';
import type { MobileArtifactRendererProps } from '../BaseMobileArtifactRenderer';

/**
 * @fileoverview Interactive native viewer for Data, Data Snapshot, Query Builder, and
 * Search Result Set JSON artifacts.
 *
 * Supports:
 * - Multi-table tab switching via `NormalizeToTables` from `@memberjunction/core`
 * - Interactive `Cards` | `Table` | `Chart` mode switcher (auto-derives a Chart when
 *   `chartSpec` is provided or when a table contains categorical + numeric columns)
 * - Live saved-query execution + 1-tap "Open Query" CTA when `queryId` / `savedQueryId` is present
 * - Collapsible Plan and syntax-highlighted SQL reference disclosures
 */

const INITIAL_ROWS = 12; // Number of row cards rendered before "Show all" expansion
const MAX_TABLE_COLUMNS = 12; // Caps horizontally scrollable table columns for smooth phone panning
const MAX_CHART_POINTS = 14; // Caps auto-derived chart bars so x-axis labels stay readable on mobile

type DataDisplayMode = 'cards' | 'table' | 'chart';

function columnLabel(col: unknown, fallback: string): string {
    const c = col as { displayName?: unknown; headerName?: unknown; name?: unknown } | null;
    for (const v of [c?.displayName, c?.headerName, c?.name]) {
        if (typeof v === 'string' && v.trim().length > 0) return v;
    }
    return fallback;
}

function columnField(col: unknown, index: number): string {
    const c = col as { name?: unknown; field?: unknown } | null;
    for (const v of [c?.name, c?.field]) {
        if (typeof v === 'string' && v.trim().length > 0) return v;
    }
    return String(index);
}

function cellText(value: unknown): string {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return JSON.stringify(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Sanitizes a raw JSON payload before handing it to `NormalizeToTables`, preventing
 * null entries in `tables[]` or `rows[]` from crashing table normalization or renderers,
 * and projecting native Search Result Set `{ Query, Results: [...] }` payloads into a DataTable.
 */
function extractSafeTables(parsed: Record<string, unknown>): DataTable[] {
    if (Array.isArray(parsed.Results)) {
        const resultRows = parsed.Results.filter(isPlainObject);
        if (resultRows.length > 0) {
            const candidateCols: Array<{ Field: string; Label: string }> = [
                { Field: 'Title', Label: 'Title' },
                { Field: 'EntityName', Label: 'Entity' },
                { Field: 'Score', Label: 'Score' },
                { Field: 'Snippet', Label: 'Snippet' },
                { Field: 'SourceType', Label: 'Source' },
                { Field: 'SourceProvider', Label: 'Provider' },
            ];
            const activeCols = candidateCols.filter((c) =>
                resultRows.some((r) => r[c.Field] !== undefined && r[c.Field] !== null && String(r[c.Field]).trim() !== ''),
            );
            const fallbackKeys = activeCols.length > 0 ? activeCols : Object.keys(resultRows[0]).map((k) => ({ Field: k, Label: k }));
            const queryLabel = typeof parsed.Query === 'string' && parsed.Query.trim() ? `Search: ${parsed.Query.trim()}` : 'Search Results';
            return [
                {
                    name: queryLabel,
                    columns: fallbackKeys.map((c) => ({ name: c.Field, displayName: c.Label, field: c.Field })),
                    rows: resultRows,
                } as DataTable,
            ];
        }
    }

    const sanitized: Record<string, unknown> = { ...parsed };
    if (Array.isArray(sanitized.tables)) {
        sanitized.tables = sanitized.tables
            .filter(isPlainObject)
            .map((t) => ({
                ...t,
                ...(Array.isArray(t.rows) ? { rows: t.rows.filter(isPlainObject) } : {}),
            }));
    }
    if (Array.isArray(sanitized.rows)) {
        sanitized.rows = sanitized.rows.filter(isPlainObject);
    }

    try {
        const rawTables = NormalizeToTables(sanitized);
        return rawTables
            .filter((t): t is DataTable => isPlainObject(t))
            .map((t) => ({
                ...t,
                rows: Array.isArray(t.rows) ? t.rows.filter(isPlainObject) : [],
            }));
    } catch {
        return [];
    }
}

function resolveTableColumns(table: DataTable): Array<{ Field: string; Label: string }> {
    const declared = (table.columns ?? []) as unknown[];
    if (declared.length > 0) {
        return declared.map((c, i) => ({
            Field: columnField(c, i),
            Label: columnLabel(c, columnField(c, i)),
        }));
    }
    const first = (table.rows ?? []).find(isPlainObject);
    return Object.keys(first ?? {}).map((k) => ({ Field: k, Label: k }));
}

/** Derives a ChartSpec from an explicit `chartSpec` field or from a table's first label + numeric columns. */
function deriveChartSpecForTable(
    parsed: Record<string, unknown>,
    table: DataTable | undefined,
    columns: ReadonlyArray<{ Field: string; Label: string }>,
): ChartSpec | null {
    if (parsed.chartSpec) {
        const explicit = ParseChartSpec(parsed.chartSpec);
        if (explicit) return explicit;
    }
    const rows = (table?.rows ?? []).filter(isPlainObject);
    if (rows.length < 2 || columns.length < 2) return null;

    let labelCol: { Field: string; Label: string } | null = null;
    let valueCol: { Field: string; Label: string } | null = null;

    for (const col of columns) {
        const sample = rows.slice(0, 10).map((r) => r[col.Field]).filter((v) => v !== null && v !== undefined);
        if (sample.length === 0) continue;
        const numericCount = sample.filter((v) => typeof v === 'number' && Number.isFinite(v)).length;
        const isNumeric = numericCount >= Math.ceil(sample.length * 0.7);
        if (!isNumeric && !labelCol) {
            labelCol = col;
        } else if (isNumeric && !valueCol && !/id$/i.test(col.Field)) {
            valueCol = col;
        }
    }

    if (!labelCol || !valueCol) return null;
    const points: ChartDatum[] = [];
    for (const row of rows.slice(0, MAX_CHART_POINTS)) {
        const rawVal = row[valueCol.Field];
        const num = typeof rawVal === 'number' ? rawVal : Number(rawVal);
        if (!Number.isFinite(num)) continue;
        const lbl = cellText(row[labelCol.Field]);
        points.push({ label: lbl.length > 16 ? `${lbl.slice(0, 15)}…` : lbl, value: num });
    }
    if (points.length < 2) return null;
    return {
        Kind: 'bar',
        title: `${valueCol.Label} by ${labelCol.Label}`,
        Data: points,
    };
}

function TableCardsBody({
    Table,
    Columns,
}: {
    readonly Table: DataTable;
    readonly Columns: ReadonlyArray<{ Field: string; Label: string }>;
}) {
    const styles = UseThemedStyles(createStyles);
    const [expanded, setExpanded] = useState(false);
    const rows = Table.rows ?? [];
    const shown = expanded ? rows : rows.slice(0, INITIAL_ROWS);

    if (rows.length === 0) {
        return (
            <View style={styles.empty}>
                <Text style={styles.emptyText}>This query returned no rows.</Text>
            </View>
        );
    }

    return (
        <View style={styles.tableBlock} testID="data-artifact-cards">
            {shown.map((row, idx) => (
                <View key={idx} style={styles.rowCard}>
                    {Columns.map((col) => (
                        <View key={col.Field} style={styles.cell}>
                            <Text style={styles.cellLabel} numberOfLines={1}>
                                {col.Label}
                            </Text>
                            <Text style={styles.cellValue} selectable>
                                {cellText((row as Record<string, unknown>)[col.Field])}
                            </Text>
                        </View>
                    ))}
                </View>
            ))}

            {rows.length > INITIAL_ROWS ? (
                <Pressable
                    style={styles.moreBtn}
                    accessibilityRole="button"
                    onPress={() => setExpanded((v) => !v)}
                >
                    <Text style={styles.moreText}>
                        {expanded ? 'Show fewer' : `Show all ${rows.length} rows`}
                    </Text>
                </Pressable>
            ) : null}
        </View>
    );
}

function TableGridBody({
    Table,
    Columns,
}: {
    readonly Table: DataTable;
    readonly Columns: ReadonlyArray<{ Field: string; Label: string }>;
}) {
    const styles = UseThemedStyles(createStyles);
    const rows = (Table.rows ?? []).slice(0, 100);
    const visibleCols = Columns.slice(0, MAX_TABLE_COLUMNS);

    if (rows.length === 0) {
        return (
            <View style={styles.empty}>
                <Text style={styles.emptyText}>This query returned no rows.</Text>
            </View>
        );
    }

    return (
        <ScrollView
            horizontal
            directionalLockEnabled
            nestedScrollEnabled
            showsHorizontalScrollIndicator
            style={styles.gridScroll}
            testID="data-artifact-table"
        >
            <View style={styles.gridTable}>
                <View style={[styles.gridRow, styles.gridHeaderRow]}>
                    {visibleCols.map((col) => (
                        <View key={col.Field} style={styles.gridCell}>
                            <Text style={styles.gridHeaderText} numberOfLines={1}>
                                {col.Label}
                            </Text>
                        </View>
                    ))}
                </View>
                {rows.map((row, rIdx) => (
                    <View key={rIdx} style={[styles.gridRow, rIdx % 2 === 1 && styles.gridAltRow]}>
                        {visibleCols.map((col) => (
                            <View key={col.Field} style={styles.gridCell}>
                                <Text style={styles.gridCellText} numberOfLines={2}>
                                    {cellText((row as Record<string, unknown>)[col.Field])}
                                </Text>
                            </View>
                        ))}
                    </View>
                ))}
            </View>
        </ScrollView>
    );
}

function Disclosure({ Title, children }: { Title: string; children: React.ReactNode }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [open, setOpen] = useState(false);
    return (
        <View style={styles.disclosure}>
            <Pressable
                style={styles.disclosureHead}
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                onPress={() => setOpen((v) => !v)}
            >
                <Text style={styles.disclosureTitle}>{Title}</Text>
                {open ? (
                    <Icons.ChevronUp size={16} color={Colors.ink3} strokeWidth={2} />
                ) : (
                    <Icons.ChevronDown size={16} color={Colors.ink3} strokeWidth={2} />
                )}
            </Pressable>
            {open ? <View style={styles.disclosureBody}>{children}</View> : null}
        </View>
    );
}

/**
 * Renders a Data / Query Builder / Search Result Set artifact with interactive
 * Chart / Cards / Table switching, live saved-query hydration, and SQL/plan disclosures.
 */
export function DataArtifactView({ Content, OnBeforeNavigate }: MobileArtifactRendererProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { width } = useWindowDimensions();
    const chartWidth = Math.max(240, width - 60);

    const parsed = useMemo(() => {
        try {
            const raw: unknown = JSON.parse(Content);
            return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
                ? (raw as Record<string, unknown>)
                : null;
        } catch {
            return null;
        }
    }, [Content]);

    const inlineTables = useMemo(() => (parsed ? extractSafeTables(parsed) : []), [parsed]);
    const queryId = useMemo(() => {
        if (!parsed) return null;
        for (const key of ['queryId', 'QueryID', 'savedQueryId', 'SavedQueryID']) {
            const v = parsed[key];
            if (typeof v === 'string' && v.trim().length > 0) return v.trim();
        }
        return null;
    }, [parsed]);

    const [liveResult, setLiveResult] = useState<QueryRunResult | null>(null);
    const [loadingLive, setLoadingLive] = useState(false);
    const queryEpochRef = useRef(0);

    const hasInlineRows = inlineTables.some((t) => (t.rows ?? []).length > 0);
    const executeLiveQuery = useCallback(async () => {
        if (!queryId) return;
        const epoch = ++queryEpochRef.current;
        setLoadingLive(true);
        try {
            const params =
                parsed && typeof parsed.parameters === 'object' && parsed.parameters !== null && !Array.isArray(parsed.parameters)
                    ? (parsed.parameters as Record<string, unknown>)
                    : undefined;
            const res = await runQuery(queryId, params);
            if (queryEpochRef.current !== epoch) return;
            setLiveResult(res);
        } catch (err) {
            if (queryEpochRef.current !== epoch) return;
            setLiveResult({
                Columns: [],
                Rows: [],
                RowCount: 0,
                success: false,
                errorMessage: err instanceof Error ? err.message : String(err),
            });
        } finally {
            if (queryEpochRef.current === epoch) {
                setLoadingLive(false);
            }
        }
    }, [queryId, parsed]);

    useEffect(() => {
        // Reset per-content state cleanly whenever the artifact version or payload changes.
        queryEpochRef.current += 1;
        setLiveResult(null);
        setLoadingLive(false);
        setActiveTableIdx(0);
        setDisplayMode(parsed?.chartSpec ? 'chart' : 'cards');
        if (queryId && !hasInlineRows) {
            void executeLiveQuery();
        }
    }, [Content, queryId, hasInlineRows, executeLiveQuery, parsed?.chartSpec]);

    const tables: DataTable[] = useMemo(() => {
        if (liveResult?.success && liveResult.Rows.length > 0) {
            return [
                {
                    name: typeof parsed?.savedQueryName === 'string' ? parsed.savedQueryName : 'Query Results',
                    columns: liveResult.Columns.map((c) => ({ name: c, displayName: c, field: c })),
                    rows: liveResult.Rows,
                } as DataTable,
            ];
        }
        return inlineTables;
    }, [inlineTables, liveResult, parsed]);

    const [activeTableIdx, setActiveTableIdx] = useState(0);
    const activeTable = tables[activeTableIdx] ?? tables[0];
    const activeColumns = useMemo(
        () => (activeTable ? resolveTableColumns(activeTable) : []),
        [activeTable],
    );
    const derivedChart = useMemo(
        () => (parsed ? deriveChartSpecForTable(parsed, activeTable, activeColumns) : null),
        [parsed, activeTable, activeColumns],
    );

    const [displayMode, setDisplayMode] = useState<DataDisplayMode>(
        parsed?.chartSpec ? 'chart' : 'cards',
    );
    const effectiveMode: DataDisplayMode =
        displayMode === 'chart' && !derivedChart ? 'cards' : displayMode;

    if (!parsed) {
        return (
            <View style={styles.empty}>
                <Text style={styles.emptyText}>This artifact&apos;s content is not valid JSON.</Text>
            </View>
        );
    }

    const interpretation =
        typeof parsed.interpretation === 'string' && parsed.interpretation.trim()
            ? parsed.interpretation.trim()
            : typeof parsed.Query === 'string' && parsed.Query.trim()
              ? `Search query: “${parsed.Query.trim()}”`
              : null;
    const plan = typeof parsed.plan === 'string' ? parsed.plan : null;
    const meta = (parsed.metadata ?? {}) as { sql?: unknown; rowCount?: unknown; executionTimeMs?: unknown };
    const sql = typeof meta.sql === 'string' ? meta.sql : null;

    const availableModes: Array<{ Key: DataDisplayMode; Label: string }> = [
        ...(derivedChart ? [{ Key: 'chart' as const, Label: 'Chart' }] : []),
        { Key: 'cards', Label: 'Cards' },
        { Key: 'table', Label: 'Table' },
    ];

    return (
        <View style={styles.root} testID="artifact-data-view">
            {interpretation ? <Text style={styles.interpretation}>{interpretation}</Text> : null}

            {/* Toolbar: Display mode switcher + Open Query CTA */}
            <View style={styles.toolbar}>
                <View style={styles.segmented} accessibilityRole="tablist">
                    {availableModes.map((m) => {
                        const selected = effectiveMode === m.Key;
                        return (
                            <Pressable
                                key={m.Key}
                                testID={`data-mode-${m.Key}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected }}
                                onPress={() => setDisplayMode(m.Key)}
                                style={[styles.segBtn, selected && styles.segBtnActive]}
                            >
                                <Text style={[styles.segText, selected && styles.segTextActive]}>
                                    {m.Label}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>

                {queryId ? (
                    <Pressable
                        testID="data-open-query-btn"
                        accessibilityRole="button"
                        onPress={() => {
                            OnBeforeNavigate?.();
                            router.push({ pathname: '/explorer/query/[id]', params: { id: queryId } });
                        }}
                        style={styles.queryCta}
                    >
                        <Icons.Database size={13} color={Colors.brand} />
                        <Text style={styles.queryCtaText}>Open Query</Text>
                    </Pressable>
                ) : null}
            </View>

            {/* Multi-table tabs */}
            {tables.length > 1 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tableTabs}>
                    {tables.map((t, idx) => {
                        const active = idx === activeTableIdx;
                        return (
                            <Pressable
                                key={t.name ?? `t-${idx}`}
                                testID={`data-table-tab-${idx}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                onPress={() => setActiveTableIdx(idx)}
                                style={[styles.tableTab, active && styles.tableTabActive]}
                            >
                                <Text style={[styles.tableTabText, active && styles.tableTabTextActive]}>
                                    {t.name ?? `Table ${idx + 1}`}
                                </Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
            ) : null}

            {/* Live query loading / error state */}
            {loadingLive ? (
                <View style={styles.centerBox}>
                    <ActivityIndicator color={Colors.brand} />
                    <Text style={styles.tableMeta}>Running live query…</Text>
                </View>
            ) : liveResult && !liveResult.success && !hasInlineRows ? (
                <View style={styles.errorBox}>
                    <Text style={styles.errorText}>{liveResult.errorMessage || 'Query failed.'}</Text>
                    <Pressable onPress={() => void executeLiveQuery()} style={styles.retryBtn}>
                        <Text style={styles.retryText}>Retry</Text>
                    </Pressable>
                </View>
            ) : activeTable ? (
                <View style={styles.table}>
                    <Text style={styles.tableMeta}>
                        {(activeTable.rows ?? []).length} row{(activeTable.rows ?? []).length === 1 ? '' : 's'} ·{' '}
                        {activeColumns.length} column{activeColumns.length === 1 ? '' : 's'}
                        {typeof meta.executionTimeMs === 'number' ? ` · ${meta.executionTimeMs} ms` : ''}
                    </Text>

                    {effectiveMode === 'chart' && derivedChart ? (
                        <View style={styles.chartCard} testID="data-artifact-chart">
                            {derivedChart.MultiSeries ? (
                                <ViewChart
                                    Projection={{
                                        Categories: [...derivedChart.MultiSeries.Categories],
                                        CategoryIsOverflow: derivedChart.MultiSeries.Categories.map(() => false),
                                        OverflowCategoryIndex: -1,
                                        Series: derivedChart.MultiSeries.Series.map((s) => ({
                                            Name: s.Name,
                                            Data: s.Data.map((v) => (v === null ? Number.NaN : v)),
                                            SeriesRenderType: s.Kind === 'line' ? 'line' : 'bar',
                                            AxisIndex: 0,
                                        })),
                                        AllSeriesNames: derivedChart.MultiSeries.Series.map((s) => s.Name),
                                        GrandTotal: derivedChart.MultiSeries.Series.reduce(
                                            (sum, s) =>
                                                sum +
                                                s.Data.reduce<number>(
                                                    (a, b) => (typeof b === 'number' && Number.isFinite(b) ? a + b : a),
                                                    0,
                                                ),
                                            0,
                                        ),
                                        TotalRecords: derivedChart.MultiSeries.Categories.length,
                                        RestrictedByFls: false,
                                        TruncatedCategoryCount: 0,
                                    }}
                                    Config={{
                                        ChartType: derivedChart.Kind === 'line' ? 'line' : 'bar',
                                        CategoryField: 'Category',
                                        ValueField: derivedChart.MultiSeries.Series[0]?.Name,
                                        Op: 'sum',
                                    }}
                                    Width={chartWidth}
                                    Title={derivedChart.title}
                                />
                            ) : (
                                <Chart Spec={derivedChart} Width={chartWidth} />
                            )}
                        </View>
                    ) : effectiveMode === 'table' ? (
                        <TableGridBody Table={activeTable} Columns={activeColumns} />
                    ) : (
                        <TableCardsBody Table={activeTable} Columns={activeColumns} />
                    )}
                </View>
            ) : (
                <View style={styles.empty}>
                    <Text style={styles.emptyText}>No tabular data available for this artifact.</Text>
                </View>
            )}

            {plan ? (
                <Disclosure Title="How this was built">
                    <Text style={styles.planText}>{plan}</Text>
                </Disclosure>
            ) : null}

            {sql ? (
                <Disclosure Title="SQL">
                    <ScrollView horizontal directionalLockEnabled nestedScrollEnabled showsHorizontalScrollIndicator>
                        <Text style={styles.sqlText}>
                            {HighlightCode(sql, 'sql', Colors).map((run, i) => (
                                <Text key={i} style={{ color: run.Color }}>
                                    {run.Text}
                                </Text>
                            ))}
                        </Text>
                    </ScrollView>
                </Disclosure>
            ) : null}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        root: { gap: 12 },
        interpretation: { fontSize: 15, color: Colors.ink, lineHeight: 22 },

        toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
        segmented: {
            flexDirection: 'row',
            backgroundColor: Colors.surface2,
            borderRadius: Radius.pill,
            padding: 3,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        segBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: Radius.pill },
        segBtnActive: { backgroundColor: Colors.brand },
        segText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink2 },
        segTextActive: { color: Colors.inverse },

        queryCta: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.brand,
        },
        queryCtaText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.brand },

        tableTabs: { gap: 6 },
        tableTab: {
            paddingHorizontal: 11,
            paddingVertical: 5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        tableTabActive: { backgroundColor: Colors.brand, borderColor: Colors.brand },
        tableTabText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.ink2 },
        tableTabTextActive: { color: Colors.inverse },

        table: { gap: 8 },
        tableMeta: { fontSize: 12, color: Colors.ink3 },
        tableBlock: { gap: 8 },

        chartCard: {
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            padding: 14,
            ...Shadow.card,
        },

        rowCard: {
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            padding: 12,
            gap: 8,
            ...Shadow.card,
        },
        cell: { gap: 2 },
        cellLabel: {
            fontSize: 11,
            fontWeight: '700',
            letterSpacing: 0.5,
            color: Colors.ink3,
            textTransform: 'uppercase',
        },
        cellValue: { fontSize: 14.5, color: Colors.ink, lineHeight: 20 },

        gridScroll: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            ...Shadow.card,
        },
        gridTable: { minWidth: '100%' },
        gridRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.line2 },
        gridHeaderRow: { backgroundColor: Colors.surface2 },
        gridAltRow: { backgroundColor: Colors.bg },
        gridCell: {
            width: 132,
            paddingHorizontal: 10,
            paddingVertical: 9,
            borderRightWidth: StyleSheet.hairlineWidth,
            borderRightColor: Colors.line,
        },
        gridHeaderText: { fontSize: 11.5, fontWeight: Type.bold, color: Colors.ink2 },
        gridCellText: { fontSize: 13, color: Colors.ink, lineHeight: 18 },

        moreBtn: { alignSelf: 'flex-start', paddingVertical: 8, paddingHorizontal: 2 },
        moreText: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.brand },

        centerBox: { paddingVertical: 24, alignItems: 'center', gap: 8 },
        errorBox: {
            backgroundColor: Colors.dangerSoft,
            borderRadius: Radius.lg,
            padding: 14,
            alignItems: 'center',
            gap: 8,
        },
        errorText: { fontSize: 13, color: Colors.danger, textAlign: 'center' },
        retryBtn: {
            paddingHorizontal: 14,
            paddingVertical: 6,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface,
        },
        retryText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.brand },

        empty: { paddingVertical: 20 },
        emptyText: { fontSize: 14, color: Colors.ink3 },

        disclosure: {
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            backgroundColor: Colors.surface,
            overflow: 'hidden',
        },
        disclosureHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 12 },
        disclosureTitle: { fontSize: 13, fontWeight: Type.semibold, color: Colors.ink },
        disclosureBody: { paddingHorizontal: 12, paddingBottom: 12 },
        planText: { fontSize: 13.5, color: Colors.ink2, lineHeight: 20 },
        sqlText: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 12.5, lineHeight: 19 },
    });
