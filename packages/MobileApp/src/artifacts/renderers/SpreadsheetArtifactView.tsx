/**
 * @fileoverview Native scrollable spreadsheet viewer for MJ Sheets (`WorkbookSpec` JSON),
 * generic workbook JSON, and CSV artifacts.
 *
 * Features:
 * - Worksheet tab switcher for multi-sheet workbooks
 * - Workbook metadata bar (dimensions, formula count, bound live tables)
 * - Tap-any-cell formula / value inspector bar (`B4 =SUM(B2:B3)`)
 * - Horizontally scrollable grid with Excel column letters, row numbers, number alignment,
 *   header row styling, alternating row stripes, and safe display of restricted/error cells
 */

import { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import {
    GetSheetRowCell,
    type ParsedSheetCell,
    type ParsedWorkbook,
} from '@/artifacts/parsers/spreadsheet-parser';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link SpreadsheetArtifactView}. */
export interface SpreadsheetArtifactViewProps {
    readonly Workbook: ParsedWorkbook;
    /** Optional callback fired whenever the user selects a worksheet tab (keeps Copy/Share in sync). */
    readonly OnActiveSheetChange?: (sheetIndex: number) => void;
}

const CELL_WIDTH = 116; // Balanced grid cell width so 3+ columns fit comfortably on a 390px viewport
const ROW_NUM_WIDTH = 42; // Sticky-feel left row-number gutter width
const ROWS_PER_PAGE = 50; // Paginates large sheets cleanly without discarding cells past row 200
const COLS_PER_PAGE = 20; // Windows wide sheets cleanly without discarding columns past column Z/AE

/**
 * Renders a {@link ParsedWorkbook} as a crisp, scrollable native spreadsheet grid with
 * sheet tabs, row/column pagination for large workbooks, and an interactive cell/formula inspector bar.
 */
export function SpreadsheetArtifactView({ Workbook, OnActiveSheetChange }: SpreadsheetArtifactViewProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [sheetIndex, setSheetIndex] = useState<number>(Workbook.ActiveSheetIndex);
    const [selectedCell, setSelectedCell] = useState<ParsedSheetCell | null>(null);
    const [rowPage, setRowPage] = useState<number>(0);
    const [colPage, setColPage] = useState<number>(0);

    useEffect(() => {
        setSheetIndex(Workbook.ActiveSheetIndex);
        setSelectedCell(null);
        setRowPage(0);
        setColPage(0);
        OnActiveSheetChange?.(Workbook.ActiveSheetIndex);
    }, [Workbook, OnActiveSheetChange]);

    const activeSheet = useMemo(
        () => Workbook.Sheets[sheetIndex] ?? Workbook.Sheets[0] ?? null,
        [Workbook.Sheets, sheetIndex],
    );

    const handleSelectSheet = (idx: number) => {
        setSheetIndex(idx);
        setSelectedCell(null);
        setRowPage(0);
        setColPage(0);
        OnActiveSheetChange?.(idx);
    };

    if (!activeSheet) {
        return (
            <View style={styles.emptyCard} testID="artifact-spreadsheet-empty">
                <Icons.Grid size={22} color={Colors.ink3} />
                <Text style={styles.emptyText}>This workbook has no worksheets.</Text>
            </View>
        );
    }

    const totalRowPages = Math.max(1, Math.ceil(activeSheet.Rows.length / ROWS_PER_PAGE));
    const safeRowPage = Math.min(rowPage, totalRowPages - 1);
    const rowStartIdx = safeRowPage * ROWS_PER_PAGE;
    const visibleRows = activeSheet.Rows.slice(rowStartIdx, rowStartIdx + ROWS_PER_PAGE);

    const totalColPages = Math.max(1, Math.ceil(activeSheet.Columns.length / COLS_PER_PAGE));
    const safeColPage = Math.min(colPage, totalColPages - 1);
    const colStartIdx = safeColPage * COLS_PER_PAGE;
    const visibleColumns = activeSheet.Columns.slice(colStartIdx, colStartIdx + COLS_PER_PAGE);

    const dimRows = activeSheet.TotalRowCount || activeSheet.Rows.length;
    const dimCols = activeSheet.TotalColumnCount || activeSheet.Columns.length;

    return (
        <View style={styles.root} testID="artifact-spreadsheet-view">
            {/* Summary strip */}
            <View style={styles.summaryStrip}>
                <View style={styles.pillBrand}>
                    <Icons.Grid size={12} color={Colors.brand} strokeWidth={2.2} />
                    <Text style={styles.pillBrandText}>
                        {Workbook.IsCsv ? 'CSV Table' : `${Workbook.Sheets.length} Sheet${Workbook.Sheets.length === 1 ? '' : 's'}`}
                    </Text>
                </View>
                <View style={styles.pill} testID="spreadsheet-dimensions-pill">
                    <Text style={styles.pillText}>
                        {dimRows} × {dimCols}
                    </Text>
                </View>
                {activeSheet.FormulaCount > 0 ? (
                    <View style={styles.pill}>
                        <Text style={styles.pillText}>
                            {activeSheet.FormulaCount} formula{activeSheet.FormulaCount === 1 ? '' : 's'}
                        </Text>
                    </View>
                ) : null}
                {activeSheet.LiveTables.length > 0 ? (
                    <View style={styles.pillPositive}>
                        <Text style={styles.pillPositiveText}>
                            {activeSheet.LiveTables.length} live table{activeSheet.LiveTables.length === 1 ? '' : 's'}
                        </Text>
                    </View>
                ) : null}
            </View>

            {/* Explicit disclosure if an extreme memory safety cap truncated a giant matrix/CSV */}
            {activeSheet.IsTruncated ? (
                <View style={styles.truncatedBanner} testID="spreadsheet-truncated-note">
                    <Text style={styles.truncatedText}>
                        Large workbook preview: showing {activeSheet.Rows.length.toLocaleString()} of{' '}
                        {dimRows.toLocaleString()} rows ({dimCols.toLocaleString()} columns total).
                    </Text>
                </View>
            ) : null}

            {/* Pagination disclosure when sheet exceeds single mobile viewport window */}
            {totalRowPages > 1 || totalColPages > 1 ? (
                <View style={styles.pagerBar} testID="spreadsheet-pager">
                    {totalRowPages > 1 ? (
                        <View style={styles.pagerGroup}>
                            <Pressable
                                testID="spreadsheet-row-prev"
                                accessibilityRole="button"
                                disabled={safeRowPage === 0}
                                onPress={() => setRowPage((p) => Math.max(0, p - 1))}
                                style={[styles.pagerBtn, safeRowPage === 0 && styles.pagerBtnDisabled]}
                            >
                                <Icons.ChevronLeft size={14} color={safeRowPage === 0 ? Colors.ink3 : Colors.brand} />
                            </Pressable>
                            <Text style={styles.pagerText}>
                                Rows {visibleRows[0]?.RowNumber ?? 1}–{visibleRows[visibleRows.length - 1]?.RowNumber ?? dimRows} of {dimRows}
                            </Text>
                            <Pressable
                                testID="spreadsheet-row-next"
                                accessibilityRole="button"
                                disabled={safeRowPage >= totalRowPages - 1}
                                onPress={() => setRowPage((p) => Math.min(totalRowPages - 1, p + 1))}
                                style={[styles.pagerBtn, safeRowPage >= totalRowPages - 1 && styles.pagerBtnDisabled]}
                            >
                                <Icons.ChevronRight size={14} color={safeRowPage >= totalRowPages - 1 ? Colors.ink3 : Colors.brand} />
                            </Pressable>
                        </View>
                    ) : null}
                    {totalColPages > 1 ? (
                        <View style={styles.pagerGroup}>
                            <Pressable
                                testID="spreadsheet-col-prev"
                                accessibilityRole="button"
                                disabled={safeColPage === 0}
                                onPress={() => setColPage((p) => Math.max(0, p - 1))}
                                style={[styles.pagerBtn, safeColPage === 0 && styles.pagerBtnDisabled]}
                            >
                                <Icons.ChevronLeft size={14} color={safeColPage === 0 ? Colors.ink3 : Colors.brand} />
                            </Pressable>
                            <Text style={styles.pagerText}>
                                Cols {visibleColumns[0]?.Letter ?? 'A'}–{visibleColumns[visibleColumns.length - 1]?.Letter ?? 'A'} of {activeSheet.Columns[activeSheet.Columns.length - 1]?.Letter ?? 'A'}
                            </Text>
                            <Pressable
                                testID="spreadsheet-col-next"
                                accessibilityRole="button"
                                disabled={safeColPage >= totalColPages - 1}
                                onPress={() => setColPage((p) => Math.min(totalColPages - 1, p + 1))}
                                style={[styles.pagerBtn, safeColPage >= totalColPages - 1 && styles.pagerBtnDisabled]}
                            >
                                <Icons.ChevronRight size={14} color={safeColPage >= totalColPages - 1 ? Colors.ink3 : Colors.brand} />
                            </Pressable>
                        </View>
                    ) : null}
                </View>
            ) : null}

            {/* Sheet tabs */}
            {Workbook.Sheets.length > 1 ? (
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.sheetTabsScroll}
                    contentContainerStyle={styles.sheetTabs}
                    accessibilityRole="tablist"
                >
                    {Workbook.Sheets.map((sheet, idx) => {
                        const active = idx === sheetIndex;
                        return (
                            <Pressable
                                key={sheet.ID || `sheet-${idx}`}
                                testID={`spreadsheet-tab-${idx}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                onPress={() => handleSelectSheet(idx)}
                                style={[styles.sheetTab, active && styles.sheetTabActive]}
                            >
                                <Text style={[styles.sheetTabText, active && styles.sheetTabTextActive]}>
                                    {sheet.Name}
                                </Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
            ) : null}

            {/* Interactive cell / formula inspector bar */}
            {selectedCell ? (
                <View style={styles.formulaBar} testID="spreadsheet-formula-bar">
                    <View style={styles.addrChip}>
                        <Text style={styles.addrChipText}>{selectedCell.Address}</Text>
                    </View>
                    <View style={styles.formulaContent}>
                        <Text style={styles.formulaValue} selectable>
                            {selectedCell.Formula || selectedCell.DisplayValue || '—'}
                        </Text>
                        {selectedCell.Formula && selectedCell.DisplayValue ? (
                            <Text style={styles.formulaResult}>Value: {selectedCell.DisplayValue}</Text>
                        ) : null}
                        {selectedCell.Note ? <Text style={styles.formulaNote}>Note: {selectedCell.Note}</Text> : null}
                    </View>
                </View>
            ) : null}

            {/* Grid body */}
            {activeSheet.Rows.length === 0 ? (
                <View style={styles.emptyCard}>
                    <Text style={styles.emptyText}>Sheet “{activeSheet.Name}” is currently empty.</Text>
                </View>
            ) : (
                <View style={styles.gridFrame}>
                    <ScrollView horizontal directionalLockEnabled nestedScrollEnabled showsHorizontalScrollIndicator>
                        <View>
                            {/* Column letter header row */}
                            <View style={[styles.gridRow, styles.colHeaderRow]}>
                                <View style={[styles.rowNumCell, styles.colHeaderCell]}>
                                    <Text style={styles.colHeaderText}>#</Text>
                                </View>
                                {visibleColumns.map((col) => (
                                    <View key={col.Letter} style={[styles.dataCell, styles.colHeaderCell]}>
                                        <Text style={styles.colHeaderText} numberOfLines={1}>
                                            {col.Header}
                                        </Text>
                                    </View>
                                ))}
                            </View>

                            {/* Data rows */}
                            {visibleRows.map((row, rIdx) => (
                                <View
                                    key={`r-${row.RowNumber}`}
                                    style={[
                                        styles.gridRow,
                                        row.IsHeaderRow
                                            ? styles.headerDataRow
                                            : rIdx % 2 === 1
                                              ? styles.altRow
                                              : styles.evenRow,
                                    ]}
                                >
                                    <View style={styles.rowNumCell}>
                                        <Text style={styles.rowNumText}>{row.RowNumber}</Text>
                                    </View>
                                    {visibleColumns.map((col) => {
                                        const cell = GetSheetRowCell(row, col.Index, col.Letter);
                                        const isSelected = selectedCell?.Address === cell.Address;
                                        return (
                                            <Pressable
                                                key={cell.Address}
                                                testID={`sheet-cell-${cell.Address}`}
                                                onPress={() => setSelectedCell(cell)}
                                                style={[
                                                    styles.dataCell,
                                                    isSelected && styles.cellSelected,
                                                    cell.HasError && styles.cellError,
                                                ]}
                                            >
                                                <Text
                                                    numberOfLines={2}
                                                    style={[
                                                        styles.cellText,
                                                        (cell.Bold || row.IsHeaderRow) && styles.cellBold,
                                                        cell.Italic && styles.cellItalic,
                                                        cell.Align === 'right' && styles.alignRight,
                                                        cell.Align === 'center' && styles.alignCenter,
                                                        cell.HasError && styles.cellErrorText,
                                                    ]}
                                                >
                                                    {cell.DisplayValue || ''}
                                                </Text>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            ))}
                        </View>
                    </ScrollView>
                </View>
            )}

            {/* Bound Live Tables summary */}
            {activeSheet.LiveTables.length > 0 ? (
                <View style={styles.liveTablesCard}>
                    <Text style={styles.liveTablesTitle}>BOUND LIVE TABLES</Text>
                    {activeSheet.LiveTables.map((lt, idx) => (
                        <View key={`${lt.Title}-${idx}`} style={styles.liveTableRow}>
                            <Icons.Database size={14} color={Colors.brand} />
                            <Text style={styles.liveTableName} numberOfLines={1}>
                                {lt.Title}
                            </Text>
                            <Text style={styles.liveTableMeta}>{lt.TargetName || lt.SourceType}</Text>
                        </View>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        root: { gap: 10 },
        summaryStrip: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
        pillBrand: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        pillBrandText: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.brand },
        pill: {
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        pillText: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink2 },
        pillPositive: {
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.positiveSoft,
        },
        pillPositiveText: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.positive },

        pagerBar: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        pagerGroup: { flexDirection: 'row', alignItems: 'center', gap: 6 },
        pagerBtn: {
            width: 26,
            height: 26,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        pagerBtnDisabled: { opacity: 0.45 },
        pagerText: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.ink2 },
        truncatedBanner: {
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: Radius.md,
            backgroundColor: Colors.warnSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.warn,
        },
        truncatedText: { fontSize: 12, fontWeight: Type.medium, color: Colors.warn },

        sheetTabsScroll: { flexGrow: 0 },
        sheetTabs: { gap: 6, paddingVertical: 2 },
        sheetTab: {
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        sheetTabActive: { backgroundColor: Colors.brand, borderColor: Colors.brand },
        sheetTabText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink2 },
        sheetTabTextActive: { color: Colors.inverse },

        formulaBar: {
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: 8,
            backgroundColor: Colors.surface,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.brand,
            padding: 10,
        },
        addrChip: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.sm,
            backgroundColor: Colors.brandSoft,
        },
        addrChipText: { fontFamily: MONO_FONT, fontSize: 11.5, fontWeight: Type.bold, color: Colors.brand },
        formulaContent: { flex: 1, gap: 2 },
        formulaValue: { fontFamily: MONO_FONT, fontSize: 12.5, color: Colors.ink },
        formulaResult: { fontSize: 11.5, color: Colors.ink3 },
        formulaNote: { fontSize: 11.5, color: Colors.ink2, fontStyle: 'italic' },

        gridFrame: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
            ...Shadow.card,
        },
        gridRow: { flexDirection: 'row', alignItems: 'stretch' },
        colHeaderRow: { backgroundColor: Colors.surface2 },
        colHeaderCell: {
            backgroundColor: Colors.surface2,
            borderBottomWidth: 1,
            borderBottomColor: Colors.line3,
            alignItems: 'center',
            justifyContent: 'center',
        },
        colHeaderText: { fontSize: 11.5, fontWeight: Type.bold, color: Colors.ink3, letterSpacing: 0.4 },
        headerDataRow: { backgroundColor: Colors.brandSoft },
        evenRow: { backgroundColor: Colors.surface },
        altRow: { backgroundColor: Colors.bg },
        rowNumCell: {
            width: ROW_NUM_WIDTH,
            paddingVertical: 8,
            paddingHorizontal: 6,
            borderRightWidth: StyleSheet.hairlineWidth,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        rowNumText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.ink3 },
        dataCell: {
            width: CELL_WIDTH,
            minHeight: 36,
            paddingHorizontal: 9,
            paddingVertical: 8,
            borderRightWidth: StyleSheet.hairlineWidth,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            justifyContent: 'center',
        },
        cellSelected: {
            backgroundColor: Colors.brandSoft,
            borderColor: Colors.brand,
            borderWidth: 1,
        },
        cellError: { backgroundColor: Colors.dangerSoft },
        cellText: { fontSize: 13, color: Colors.ink, lineHeight: 17 },
        cellBold: { fontWeight: Type.bold },
        cellItalic: { fontStyle: 'italic' },
        cellErrorText: { color: Colors.danger, fontWeight: Type.semibold },
        alignRight: { textAlign: 'right' },
        alignCenter: { textAlign: 'center' },

        emptyCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 24,
            alignItems: 'center',
            gap: 8,
        },
        emptyText: { fontSize: 13.5, color: Colors.ink3, textAlign: 'center' },

        liveTablesCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 12,
            gap: 6,
        },
        liveTablesTitle: { fontSize: 10.5, fontWeight: Type.bold, letterSpacing: 0.8, color: Colors.ink3 },
        liveTableRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
        liveTableName: { flex: 1, fontSize: 13, fontWeight: Type.semibold, color: Colors.ink },
        liveTableMeta: { fontSize: 11.5, color: Colors.ink3 },
    });
