import {
    AddDays,
    CalendarDayDelta,
    FormatIsoDateLocal,
    IsWorkingDay,
    SafeCssColor,
    StartOfDay,
    type GanttDependencyType,
    type GanttViewportScale,
    type GanttWorkingCalendar,
    type GanttZoomLevel,
} from '@memberjunction/display-core';
import type { GanttComputedLink, GanttComputedRow } from './gantt.models';

/** Single tick cell in the timeline scale header (top or bottom tier). */
export interface GanttScaleTick {
    Key: string;
    Label: string;
    X: number;
    Width: number;
    IsCurrent?: boolean;
}

/** Two-tier scale header rendered above the SVG Gantt canvas. */
export interface GanttScaleHeader {
    TopTicks: GanttScaleTick[];
    BottomTicks: GanttScaleTick[];
}

/** Shaded vertical weekend or holiday band inside the timeline canvas. */
export interface GanttNonWorkingBand {
    Key: string;
    X: number;
    Width: number;
    Kind: 'weekend' | 'holiday';
    Label: string;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const WEEKDAY_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;
const MAX_RENDERED_BANDS = 1_500; // Safety bound for multi-year daily shading bands
const MAX_HOUR_TICKS = 400; // Prevent excessive DOM header nodes when zoomed to hour across huge spans
const LINK_ELBOW_PX = 18; // Horizontal Bezier exit/entry offset for clean arrow routing
const WRAP_CLEARANCE_PX = 14; // Vertical clearance when routing backward links between rows

/** Maps a calendar date to an X coordinate in pixels relative to `scale.WindowStart`. */
export function DateToGanttX(date: Date, scale: GanttViewportScale): number {
    const startDay = StartOfDay(scale.WindowStart);
    const targetDay = StartOfDay(date);
    const deltaDays = CalendarDayDelta(startDay, targetDay);
    return Number((deltaDays * scale.PixelsPerDay).toFixed(2));
}

/** Converts a horizontal pixel drag delta to signed integer calendar days. */
export function GanttDeltaXToDays(deltaX: number, scale: GanttViewportScale): number {
    if (!Number.isFinite(deltaX) || scale.PixelsPerDay <= 0) {
        return 0;
    }
    return Math.round(deltaX / scale.PixelsPerDay);
}

/** Builds a smooth cubic Bezier SVG path connecting predecessor and successor task bars. */
export function BuildDependencyBezierPath(params: {
    Type: GanttDependencyType;
    SourceRow: GanttComputedRow;
    TargetRow: GanttComputedRow;
    RowHeight: number;
}): { PathD: string; LabelX: number; LabelY: number } {
    const { Type, SourceRow, TargetRow, RowHeight } = params;
    const sourceLeft = SourceRow.IsMilestone ? (SourceRow.DiamondX ?? SourceRow.BarX) - 9 : SourceRow.BarX;
    const sourceRight = SourceRow.IsMilestone ? (SourceRow.DiamondX ?? SourceRow.BarX) + 9 : SourceRow.BarX + SourceRow.BarWidth;
    const targetLeft = TargetRow.IsMilestone ? (TargetRow.DiamondX ?? TargetRow.BarX) - 9 : TargetRow.BarX;
    const targetRight = TargetRow.IsMilestone ? (TargetRow.DiamondX ?? TargetRow.BarX) + 9 : TargetRow.BarX + TargetRow.BarWidth;

    const startX = Type === 'FS' || Type === 'FF' ? sourceRight : sourceLeft;
    const endX = Type === 'FS' || Type === 'SS' ? targetLeft : targetRight;
    const startDir = Type === 'FS' || Type === 'FF' ? 1 : -1;
    const endDir = Type === 'FS' || Type === 'SS' ? -1 : 1;

    const startY = SourceRow.RowIndex * RowHeight + RowHeight / 2;
    const endY = TargetRow.RowIndex * RowHeight + RowHeight / 2;

    const forwardGap = (endX - startX) * startDir;
    const shouldWrap =
        (Type === 'FS' && endX <= startX + 8) ||
        (Type === 'SF' && endX >= startX - 8) ||
        (startDir === 1 && endDir === -1 && forwardGap < 10);

    if (!shouldWrap) {
        const handle = Math.max(LINK_ELBOW_PX, Math.min(48, Math.abs(endX - startX) * 0.45 + 14));
        const cp1x = startX + startDir * handle;
        const cp2x = endX + endDir * handle;
        const pathD = `M ${startX} ${startY} C ${cp1x} ${startY}, ${cp2x} ${endY}, ${endX} ${endY}`;
        return {
            PathD: pathD,
            LabelX: (startX + endX) / 2,
            LabelY: (startY + endY) / 2 - 4,
        };
    }

    const exitX = startX + startDir * LINK_ELBOW_PX;
    const entryX = endX + endDir * LINK_ELBOW_PX;
    const midY = startY + (endY >= startY ? RowHeight / 2 + 2 : -RowHeight / 2 - 2);
    const detourY = Math.abs(endY - startY) < RowHeight ? startY - RowHeight / 2 + WRAP_CLEARANCE_PX : midY;
    const pathD = [
        `M ${startX} ${startY}`,
        `L ${exitX} ${startY}`,
        `L ${exitX} ${detourY}`,
        `L ${entryX} ${detourY}`,
        `L ${entryX} ${endY}`,
        `L ${endX} ${endY}`,
    ].join(' ');
    return {
        PathD: pathD,
        LabelX: (exitX + entryX) / 2,
        LabelY: detourY - 4,
    };
}

/** Builds weekend & holiday shading bands (skipped at quarter/year zoom to keep canvas crisp). */
export function BuildNonWorkingBands(
    scale: GanttViewportScale,
    calendar?: GanttWorkingCalendar | null,
): GanttNonWorkingBand[] {
    if (scale.PixelsPerDay < 7) {
        return [];
    }
    const holidaySet = new Set((calendar?.Holidays ?? []).map((h) => h.trim()).filter(Boolean));
    const bands: GanttNonWorkingBand[] = [];
    const totalDays = Math.min(
        MAX_RENDERED_BANDS,
        Math.max(1, CalendarDayDelta(scale.WindowStart, scale.WindowEnd)),
    );

    let cursor = StartOfDay(scale.WindowStart);
    for (let i = 0; i < totalDays; i++) {
        const iso = FormatIsoDateLocal(cursor);
        const isHoliday = holidaySet.has(iso);
        const isNonWorking = isHoliday || !IsWorkingDay(cursor, calendar);
        if (isNonWorking) {
            bands.push({
                Key: `${iso}-${isHoliday ? 'h' : 'w'}`,
                X: Number((i * scale.PixelsPerDay).toFixed(2)),
                Width: Math.max(1, Number(scale.PixelsPerDay.toFixed(2))),
                Kind: isHoliday ? 'holiday' : 'weekend',
                Label: isHoliday ? `Holiday (${iso})` : `Non-working (${iso})`,
            });
        }
        cursor = AddDays(cursor, 1);
    }
    return bands;
}

/** Builds two-tier timeline header ticks matching the active zoom level. */
export function BuildScaleHeaderTicks(scale: GanttViewportScale, today: Date = new Date()): GanttScaleHeader {
    const start = StartOfDay(scale.WindowStart);
    const end = StartOfDay(scale.WindowEnd);
    const todayIso = FormatIsoDateLocal(StartOfDay(today));
    const zoom: GanttZoomLevel = scale.ZoomLevel;

    if (zoom === 'hour') {
        return buildHourHeader(start, end, scale, todayIso);
    }
    if (zoom === 'day') {
        return buildDayHeader(start, end, scale, todayIso);
    }
    if (zoom === 'week') {
        return buildWeekHeader(start, end, scale, todayIso);
    }
    if (zoom === 'month') {
        return buildMonthHeader(start, end, scale);
    }
    if (zoom === 'quarter') {
        return buildQuarterHeader(start, end, scale);
    }
    if (zoom === 'year') {
        return buildYearHeader(start, end, scale);
    }
    // fit_all selects cleanest readable tier from effective PixelsPerDay
    if (scale.PixelsPerDay >= 24) return buildDayHeader(start, end, scale, todayIso);
    if (scale.PixelsPerDay >= 10) return buildWeekHeader(start, end, scale, todayIso);
    if (scale.PixelsPerDay >= 4) return buildMonthHeader(start, end, scale);
    return buildQuarterHeader(start, end, scale);
}

function buildHourHeader(
    start: Date,
    end: Date,
    scale: GanttViewportScale,
    todayIso: string,
): GanttScaleHeader {
    const topTicks: GanttScaleTick[] = [];
    const bottomTicks: GanttScaleTick[] = [];
    const totalDays = Math.min(Math.floor(MAX_HOUR_TICKS / 24) + 1, Math.max(1, CalendarDayDelta(start, end)));
    const hourWidth = scale.PixelsPerDay / 24;

    for (let d = 0; d < totalDays; d++) {
        const day = AddDays(start, d);
        const dayIso = FormatIsoDateLocal(day);
        const x = d * scale.PixelsPerDay;
        topTicks.push({
            Key: `d-${dayIso}`,
            Label: `${MONTH_SHORT[day.getMonth()]} ${day.getDate()}`,
            X: x,
            Width: scale.PixelsPerDay,
            IsCurrent: dayIso === todayIso,
        });
        for (let h = 0; h < 24; h += 2) {
            bottomTicks.push({
                Key: `h-${dayIso}-${h}`,
                Label: `${String(h).padStart(2, '0')}:00`,
                X: x + h * hourWidth,
                Width: hourWidth * 2,
            });
        }
    }
    return { TopTicks: topTicks, BottomTicks: bottomTicks };
}

function buildDayHeader(
    start: Date,
    end: Date,
    scale: GanttViewportScale,
    todayIso: string,
): GanttScaleHeader {
    const topTicks = buildMonthSpans(start, end, scale);
    const bottomTicks: GanttScaleTick[] = [];
    const totalDays = Math.min(MAX_RENDERED_BANDS, Math.max(1, CalendarDayDelta(start, end)));
    let cursor = start;
    for (let i = 0; i < totalDays; i++) {
        const iso = FormatIsoDateLocal(cursor);
        bottomTicks.push({
            Key: `day-${iso}`,
            Label: `${WEEKDAY_SHORT[cursor.getDay()]} ${cursor.getDate()}`,
            X: i * scale.PixelsPerDay,
            Width: scale.PixelsPerDay,
            IsCurrent: iso === todayIso,
        });
        cursor = AddDays(cursor, 1);
    }
    return { TopTicks: topTicks, BottomTicks: bottomTicks };
}

function buildWeekHeader(
    start: Date,
    end: Date,
    scale: GanttViewportScale,
    todayIso: string,
): GanttScaleHeader {
    const topTicks = buildMonthSpans(start, end, scale);
    const bottomTicks: GanttScaleTick[] = [];
    const totalDays = Math.max(1, CalendarDayDelta(start, end));
    const offsetToMonday = (8 - start.getDay()) % 7;
    let cursor = start;
    let idx = 0;
    while (cursor < end && idx < MAX_RENDERED_BANDS) {
        const step = idx === 0 && offsetToMonday > 0 ? Math.min(offsetToMonday, totalDays) : 7;
        const next = AddDays(cursor, step);
        const clampedNext = next > end ? end : next;
        const spanDays = Math.max(1, CalendarDayDelta(cursor, clampedNext));
        const x = DateToGanttX(cursor, scale);
        const isCurrent = todayIso >= FormatIsoDateLocal(cursor) && todayIso < FormatIsoDateLocal(clampedNext);
        bottomTicks.push({
            Key: `wk-${FormatIsoDateLocal(cursor)}`,
            Label: `${MONTH_SHORT[cursor.getMonth()]} ${cursor.getDate()}`,
            X: x,
            Width: spanDays * scale.PixelsPerDay,
            IsCurrent: isCurrent,
        });
        cursor = clampedNext;
        idx++;
    }
    return { TopTicks: topTicks, BottomTicks: bottomTicks };
}

function buildMonthHeader(start: Date, end: Date, scale: GanttViewportScale): GanttScaleHeader {
    return {
        TopTicks: buildYearSpans(start, end, scale),
        BottomTicks: buildMonthSpans(start, end, scale, false),
    };
}

function buildQuarterHeader(start: Date, end: Date, scale: GanttViewportScale): GanttScaleHeader {
    const bottomTicks: GanttScaleTick[] = [];
    let cursor = new Date(start.getFullYear(), Math.floor(start.getMonth() / 3) * 3, 1);
    while (cursor < end) {
        const next = new Date(cursor.getFullYear(), cursor.getMonth() + 3, 1);
        const segStart = cursor < start ? start : cursor;
        const segEnd = next > end ? end : next;
        const span = Math.max(0, CalendarDayDelta(segStart, segEnd));
        if (span > 0) {
            const quarter = Math.floor(cursor.getMonth() / 3) + 1;
            bottomTicks.push({
                Key: `q-${cursor.getFullYear()}-${quarter}`,
                Label: `Q${quarter}`,
                X: DateToGanttX(segStart, scale),
                Width: span * scale.PixelsPerDay,
            });
        }
        cursor = next;
    }
    return { TopTicks: buildYearSpans(start, end, scale), BottomTicks: bottomTicks };
}

function buildYearHeader(start: Date, end: Date, scale: GanttViewportScale): GanttScaleHeader {
    const years = buildYearSpans(start, end, scale);
    return { TopTicks: years, BottomTicks: years };
}

function buildMonthSpans(
    start: Date,
    end: Date,
    scale: GanttViewportScale,
    includeYear: boolean = true,
): GanttScaleTick[] {
    const ticks: GanttScaleTick[] = [];
    let cursor = new Date(start.getFullYear(), start.getMonth(), 1);
    while (cursor < end) {
        const next = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
        const segStart = cursor < start ? start : cursor;
        const segEnd = next > end ? end : next;
        const span = Math.max(0, CalendarDayDelta(segStart, segEnd));
        if (span > 0) {
            const label = includeYear
                ? `${MONTH_SHORT[cursor.getMonth()]} ${cursor.getFullYear()}`
                : MONTH_SHORT[cursor.getMonth()];
            ticks.push({
                Key: `mo-${cursor.getFullYear()}-${cursor.getMonth()}`,
                Label: label,
                X: DateToGanttX(segStart, scale),
                Width: span * scale.PixelsPerDay,
            });
        }
        cursor = next;
    }
    return ticks;
}

function buildYearSpans(start: Date, end: Date, scale: GanttViewportScale): GanttScaleTick[] {
    const ticks: GanttScaleTick[] = [];
    for (let y = start.getFullYear(); y <= end.getFullYear(); y++) {
        const yearStart = new Date(y, 0, 1);
        const yearEnd = new Date(y + 1, 0, 1);
        const segStart = yearStart < start ? start : yearStart;
        const segEnd = yearEnd > end ? end : yearEnd;
        const span = Math.max(0, CalendarDayDelta(segStart, segEnd));
        if (span > 0) {
            ticks.push({
                Key: `yr-${y}`,
                Label: String(y),
                X: DateToGanttX(segStart, scale),
                Width: span * scale.PixelsPerDay,
            });
        }
    }
    return ticks;
}

/**
 * Generates a self-contained SVG document representing the current Gantt canvas
 * (header, rows, bands, baselines, bars, summaries, milestones, arrows, Today line).
 */
export function BuildExportSvg(params: {
    Rows: readonly GanttComputedRow[];
    Links: readonly GanttComputedLink[];
    Scale: GanttViewportScale;
    Header: GanttScaleHeader;
    Bands: readonly GanttNonWorkingBand[];
    RowHeight: number;
    ShowCriticalPath: boolean;
    ShowBaselines: boolean;
    ShowDependencies: boolean;
    ShowTodayMarker: boolean;
    LabelColumnWidth?: number;
}): string {
    const labelCol = params.LabelColumnWidth ?? 240;
    const headerHeight = 52;
    const bodyHeight = Math.max(params.RowHeight * Math.max(1, params.Rows.length), 120);
    const totalWidth = labelCol + params.Scale.TotalWidthPx;
    const totalHeight = headerHeight + bodyHeight;
    const esc = (s: string): string =>
        s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}" viewBox="0 0 ${totalWidth} ${totalHeight}" font-family="system-ui,-apple-system,sans-serif" font-size="12">`,
        `<defs><marker id="mj-export-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor"/></marker></defs>`,
        `<rect width="${totalWidth}" height="${totalHeight}" fill="var(--mj-bg-surface, white)"/>`,
        `<rect width="${totalWidth}" height="${headerHeight}" fill="var(--mj-bg-surface-sunken, canvas)"/>`,
        `<text x="12" y="32" font-weight="600" fill="var(--mj-text-primary, canvastext)">WBS Task</text>`,
        `<line x1="${labelCol}" y1="0" x2="${labelCol}" y2="${totalHeight}" stroke="var(--mj-border-default, gray)" stroke-width="1"/>`,
    ];

    for (const tick of params.Header.TopTicks) {
        parts.push(`<rect x="${labelCol + tick.X}" y="0" width="${tick.Width}" height="24" fill="none" stroke="var(--mj-border-subtle, gray)" stroke-opacity="0.35"/>`);
        parts.push(`<text x="${labelCol + tick.X + 6}" y="16" font-size="11" font-weight="600" fill="var(--mj-text-secondary, canvastext)">${esc(tick.Label)}</text>`);
    }
    for (const tick of params.Header.BottomTicks) {
        parts.push(`<rect x="${labelCol + tick.X}" y="24" width="${tick.Width}" height="28" fill="none" stroke="var(--mj-border-subtle, gray)" stroke-opacity="0.35"/>`);
        parts.push(`<text x="${labelCol + tick.X + 4}" y="42" font-size="10" fill="var(--mj-text-muted, graytext)">${esc(tick.Label)}</text>`);
    }

    for (const band of params.Bands) {
        parts.push(`<rect x="${labelCol + band.X}" y="${headerHeight}" width="${band.Width}" height="${bodyHeight}" fill="var(--mj-border-subtle, gray)" fill-opacity="${band.Kind === 'holiday' ? '0.25' : '0.12'}"/>`);
    }

    for (const row of params.Rows) {
        const y = headerHeight + row.RowIndex * params.RowHeight;
        const midY = y + params.RowHeight / 2;
        parts.push(`<line x1="0" y1="${y + params.RowHeight}" x2="${totalWidth}" y2="${y + params.RowHeight}" stroke="var(--mj-border-subtle, gray)" stroke-opacity="0.3"/>`);
        parts.push(`<text x="${12 + row.Depth * 14}" y="${midY + 4}" font-weight="${row.IsSummary ? '600' : '400'}" fill="var(--mj-text-primary, canvastext)">${esc(row.Name)}</text>`);

        if (params.ShowBaselines && row.BaselineX !== null && row.BaselineWidth !== null) {
            parts.push(`<rect x="${labelCol + row.BaselineX}" y="${y + params.RowHeight - 9}" width="${row.BaselineWidth}" height="5" rx="2.5" fill="var(--mj-text-muted, gray)" fill-opacity="0.4"/>`);
        }

        const isCrit = params.ShowCriticalPath && row.IsCritical;
        if (row.IsMilestone) {
            const cx = labelCol + (row.DiamondX ?? row.BarX);
            const fill = isCrit ? 'var(--mj-status-error, crimson)' : (SafeCssColor(row.Color) ?? 'var(--mj-status-warning, darkorange)');
            parts.push(`<polygon points="${cx},${midY - 8} ${cx + 8},${midY} ${cx},${midY + 8} ${cx - 8},${midY}" fill="${fill}"/>`);
        } else if (row.IsSummary) {
            const bx = labelCol + row.BarX;
            const bw = Math.max(8, row.BarWidth);
            parts.push(`<rect x="${bx}" y="${y + 10}" width="${bw}" height="8" rx="2" fill="var(--mj-text-secondary, dimgray)"/>`);
            parts.push(`<rect x="${bx}" y="${y + 10}" width="${(bw * row.ProgressPct) / 100}" height="8" rx="2" fill="${isCrit ? 'var(--mj-status-error, crimson)' : 'var(--mj-brand-primary, royalblue)'}"/>`);
        } else {
            const bx = labelCol + row.BarX;
            const bw = Math.max(8, row.BarWidth);
            const barY = y + 7;
            const barH = params.RowHeight - 16;
            const fill = isCrit ? 'var(--mj-status-error, crimson)' : (SafeCssColor(row.Color) ?? 'var(--mj-brand-primary, royalblue)');
            parts.push(`<rect x="${bx}" y="${barY}" width="${bw}" height="${barH}" rx="4" fill="${fill}" fill-opacity="0.88"/>`);
            parts.push(`<rect x="${bx}" y="${barY}" width="${(bw * row.ProgressPct) / 100}" height="${barH}" rx="4" fill="${fill}"/>`);
            parts.push(`<text x="${bx + bw + 6}" y="${midY + 4}" font-size="11" fill="var(--mj-text-primary, canvastext)">${esc(row.Name)}${row.Variance ? ` (${esc(row.Variance.Label)})` : ''}</text>`);
        }
    }

    if (params.ShowDependencies) {
        parts.push(`<g transform="translate(${labelCol}, ${headerHeight})" fill="none">`);
        for (const link of params.Links) {
            const stroke = params.ShowCriticalPath && link.IsCritical ? 'var(--mj-status-error, crimson)' : 'var(--mj-text-muted, gray)';
            parts.push(`<path d="${link.PathD}" stroke="${stroke}" stroke-width="${link.IsCritical && params.ShowCriticalPath ? 2 : 1.4}" color="${stroke}" marker-end="url(#mj-export-arrow)"/>`);
        }
        parts.push(`</g>`);
    }

    if (params.ShowTodayMarker && params.Scale.TodayMarkerX !== null) {
        const tx = labelCol + params.Scale.TodayMarkerX;
        parts.push(`<line x1="${tx}" y1="${headerHeight}" x2="${tx}" y2="${totalHeight}" stroke="var(--mj-status-info, dodgerblue)" stroke-width="2" stroke-dasharray="4 3"/>`);
    }

    parts.push('</svg>');
    return parts.join('\n');
}
