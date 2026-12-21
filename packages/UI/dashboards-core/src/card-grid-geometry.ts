/**
 * @fileoverview Pure-TS Card Grid direct-manipulation geometry, fluid 12-column resize snapping,
 * 48px micro-row height snapping, 2D pointer hit-testing, row width rebalancing, and reorder helpers.
 * Zero DOM, zero Angular.
 */

import { OrdinalCompare } from '@memberjunction/global';

/** Default column count for Card Grid layouts when omitted. */
export const DEFAULT_CARD_GRID_COLUMNS = 12; // Standard 12-column responsive CSS grid
/** Default grid gap in pixels between cards when omitted. */
export const DEFAULT_CARD_GRID_GAP_PX = 16; // Standard 16px gutter matching --mj-space-4
/** Default row span for placements without an explicit rowSpan. */
export const DEFAULT_CARD_GRID_ROW_SPAN = 1; // Single grid row height default
/** Default column span for placements without an explicit colSpan. */
export const DEFAULT_CARD_GRID_COL_SPAN = 4; // One-third width in a 12-column grid
/** Default column span for built-in Data & Views parts (View, Query, Artifact, WebURL) added to Card Grid. */
export const DEFAULT_DATA_VIEW_COL_SPAN = 6; // Half-width card gives tables, queries, artifacts, and web pages readable room
/** Default explicit height (px) for built-in Data & Views parts added to Card Grid (snapped to 48px micro-rows). */
export const DEFAULT_DATA_VIEW_HEIGHT_PX = 384; // 8 x 48px micro-rows provides comfortable height for grids and embeds

/** Minimum column span allowed during fluid 12-column resize (quarter-width card). */
export const CARD_GRID_MIN_COL_SPAN = 3; // Quarter-width minimum (3 of 12 columns) unlocking 3+9, 4+8, 5+7, 6+6, 4+4+4, 3+3+3+3

/** Fluid 12-column resize snap widths: every integer column from 3 (1/4) through 12 (Full). */
export const CARD_GRID_RESIZE_SNAP_SPANS: readonly number[] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** Fluid micro-row track unit in pixels used for smooth 48px height resize snapping and alignment. */
export const DEFAULT_CARD_GRID_ROW_UNIT_PX = 48; // 48px fluid micro-row track increment for smooth bento height alignment

/** Minimum explicit card height expressed in 48px micro-row tracks (~144px). */
export const CARD_GRID_MIN_HEIGHT_ROWS = 3; // 3 x 48px = 144px minimum explicit height so cards fit header and body cleanly

/** Maximum explicit card height expressed in 48px micro-row tracks (~1152px). */
export const CARD_GRID_MAX_HEIGHT_ROWS = 24; // 24 x 48px = 1152px maximum explicit height preventing runaway tall cards

/** Minimum explicit card height in pixels (3 micro-row tracks). */
export const MIN_CARD_GRID_HEIGHT_PX = 144; // Minimum explicit card height (3 x 48px micro-row tracks)

/** Maximum explicit card height in pixels (24 micro-row tracks). */
export const MAX_CARD_GRID_HEIGHT_PX = 1152; // Maximum explicit card height (24 x 48px micro-row tracks)

/** Fluid micro-row snap stops from 3 (144px) through 24 (1152px). */
export const CARD_GRID_RESIZE_ROW_SPANS: readonly number[] = Array.from(
    { length: CARD_GRID_MAX_HEIGHT_ROWS - CARD_GRID_MIN_HEIGHT_ROWS + 1 },
    (_, idx) => CARD_GRID_MIN_HEIGHT_ROWS + idx,
);

/** Minimum pointer travel (px) from `pointerdown` before activating Card Grid drag-and-drop. */
export const CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX = 5; // 5px deadzone distinguishing click from drag start

/** Minimum pointer travel (px) after a live CSS `order` swap before allowing a swap back (prevents oscillation). */
export const CARD_GRID_DRAG_SWAP_HYSTERESIS_PX = 16; // 16px hysteresis preventing rapid back-and-forth card oscillation

/** Distance from top/bottom edge of scroll container (px) that triggers smooth auto-scroll while dragging. */
export const CARD_GRID_EDGE_SCROLL_ZONE_PX = 72; // 72px viewport edge band activating auto-scroll while dragging

const CARD_GRID_ROW_LIP_MAX_PX = 36; // 36px max top/bottom lip keeps tall cards easy to drop beside
const CARD_GRID_MULTI_COL_WIDTH_RATIO = 0.85; // 85% threshold unlocks 9/12 (75%) + 3/12 (25%) side-by-side drops
const CARD_GRID_FULL_WIDTH_SIDE_ZONE_RATIO = 0.22; // Left/right 22% side bands on full-width cards split the row beside

function normalizePositiveInt(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isInteger(value) && value >= 1 ? value : fallback;
}

/** Returns valid fluid snap column spans for the given grid column count. */
export function GetCardGridResizeSnapSpans(columns: number = DEFAULT_CARD_GRID_COLUMNS): readonly number[] {
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    if (safeCols === DEFAULT_CARD_GRID_COLUMNS) {
        return CARD_GRID_RESIZE_SNAP_SPANS;
    }
    const minSpan = Math.max(1, Math.round(safeCols / 4));
    const spans: number[] = [];
    for (let col = minSpan; col <= safeCols; col++) {
        spans.push(col);
    }
    return spans;
}

/** Snaps a normalized width ratio (`0..1+`) to the nearest fluid column span. */
export function SnapColSpanFromRatio(ratio: number, columns: number = DEFAULT_CARD_GRID_COLUMNS): number {
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    const snaps = GetCardGridResizeSnapSpans(safeCols);
    const clampedRatio = Number.isFinite(ratio) ? Math.min(Math.max(ratio, 0), 1) : 1;
    const targetCols = clampedRatio * safeCols;
    let best = snaps[snaps.length - 1];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const span of snaps) {
        const dist = Math.abs(targetCols - span);
        if (dist < bestDist) {
            bestDist = dist;
            best = span;
        }
    }
    return best;
}

/** Snaps a target pixel width inside a grid of `gridWidthPx` to the nearest fluid column span. */
export function SnapColSpanFromWidth(
    targetWidthPx: number,
    gridWidthPx: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number {
    const safeGridWidth = Number.isFinite(gridWidthPx) && gridWidthPx > 0 ? gridWidthPx : 1;
    const safeTargetWidth = Number.isFinite(targetWidthPx) ? Math.max(0, targetWidthPx) : safeGridWidth;
    return SnapColSpanFromRatio(safeTargetWidth / safeGridWidth, columns);
}

/** Steps a placement's `colSpan` one fluid column narrower (`-1`) or wider (`+1`). */
export function StepColSpanPreset(
    currentColSpan: number,
    direction: -1 | 1,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number {
    const snaps = GetCardGridResizeSnapSpans(columns);
    let idx = snaps.findIndex(s => s >= currentColSpan);
    if (idx < 0) idx = snaps.length - 1;
    const nextIdx = Math.min(Math.max(idx + direction, 0), snaps.length - 1);
    return snaps[nextIdx];
}

/** Normalizes an optional explicit card height in pixels to a clamped multiple of `48px` (`144px`..`1152px`), or `null` for `Auto`. */
export function NormalizeCardGridHeightPx(
    value: number | null | undefined,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number | null {
    if (value == null || !Number.isFinite(value) || value <= 0) {
        return null;
    }
    return SnapHeightPx(value, rowUnitPx);
}

/** Snaps a live pointer drag target height in pixels to the nearest `48px` micro-row increment. */
export function SnapHeightPx(
    targetHeightPx: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx >= 16 ? Math.round(rowUnitPx) : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const minPx = CARD_GRID_MIN_HEIGHT_ROWS * safeUnit;
    const maxPx = CARD_GRID_MAX_HEIGHT_ROWS * safeUnit;
    const safeHeight = Number.isFinite(targetHeightPx) ? targetHeightPx : minPx;
    const snappedRows = Math.min(
        CARD_GRID_MAX_HEIGHT_ROWS,
        Math.max(CARD_GRID_MIN_HEIGHT_ROWS, Math.round(safeHeight / safeUnit)),
    );
    return Math.min(maxPx, Math.max(minPx, snappedRows * safeUnit));
}

/** Steps a card's explicit height one `48px` micro-row shorter (`-1`) or taller (`+1`). */
export function StepHeightPx(
    currentHeightPx: number | null,
    direction: -1 | 1,
    fallbackCurrentPx?: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx >= 16 ? Math.round(rowUnitPx) : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const basePx = currentHeightPx !== null
        ? SnapHeightPx(currentHeightPx, safeUnit)
        : SnapHeightPx(fallbackCurrentPx ?? CARD_GRID_MIN_HEIGHT_ROWS * safeUnit, safeUnit);
    return SnapHeightPx(basePx + direction * safeUnit, safeUnit);
}

/** Computes the proportional CSS Grid `grid-row: span N` track count for an explicit `heightPx`. */
export function ComputeMicroRowSpanFromHeightPx(
    heightPx: number,
    gapPx: number = DEFAULT_CARD_GRID_GAP_PX,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx >= 16 ? rowUnitPx : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const safeGap = Number.isFinite(gapPx) && gapPx >= 0 ? gapPx : DEFAULT_CARD_GRID_GAP_PX;
    const safeHeight = Number.isFinite(heightPx) && heightPx > 0 ? heightPx : safeUnit;
    return Math.max(1, Math.floor((safeHeight + safeGap) / (safeUnit + safeGap)));
}

/** Snaps a live pointer drag target height in pixels to the nearest micro-row count (`3..24`). */
export function SnapRowSpanFromHeight(
    targetHeightPx: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
    _gapPx: number = DEFAULT_CARD_GRID_GAP_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx >= 16 ? rowUnitPx : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const safeHeight = Number.isFinite(targetHeightPx) ? Math.max(0, targetHeightPx) : safeUnit * CARD_GRID_MIN_HEIGHT_ROWS;
    return Math.min(
        CARD_GRID_MAX_HEIGHT_ROWS,
        Math.max(CARD_GRID_MIN_HEIGHT_ROWS, Math.round(safeHeight / safeUnit)),
    );
}

/** Steps a placement's micro-row height one stop shorter (`-1`) or taller (`+1`) within `[3..24]`. */
export function StepRowSpanPreset(currentRowSpan: number, direction: -1 | 1): number {
    const snaps = CARD_GRID_RESIZE_ROW_SPANS;
    let idx = snaps.findIndex(s => s >= currentRowSpan);
    if (idx < 0) idx = snaps.length - 1;
    const nextIdx = Math.min(Math.max(idx + direction, 0), snaps.length - 1);
    return snaps[nextIdx];
}

/** Human-readable fraction label for a fluid column span. */
export function FormatColSpanLabel(colSpan: number, columns: number = DEFAULT_CARD_GRID_COLUMNS): string {
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    if (colSpan >= safeCols) return 'Full';
    const ratio = colSpan / safeCols;
    if (Math.abs(ratio - 0.25) < 0.02) return '1/4';
    if (Math.abs(ratio - 1 / 3) < 0.02) return '1/3';
    if (Math.abs(ratio - 0.5) < 0.02) return '1/2';
    if (Math.abs(ratio - 2 / 3) < 0.02) return '2/3';
    if (Math.abs(ratio - 0.75) < 0.02) return '3/4';
    return `${colSpan}/${safeCols}`;
}

/** Formats fluid Card Grid dimensions (`colSpan` + `Auto` or explicit `heightPx`). */
export function FormatPlacementDimensionsLabel(
    colSpan: number,
    rowSpan: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
    options: { heightPx?: number | null; includeWidthSuffix?: boolean; alwaysShowRows?: boolean } = {},
): string {
    const widthLabel = FormatColSpanLabel(colSpan, columns);
    let effectiveHeightPx: number | null = null;
    if (options.heightPx !== undefined) {
        effectiveHeightPx = NormalizeCardGridHeightPx(options.heightPx);
    } else if (Number.isFinite(rowSpan) && rowSpan >= CARD_GRID_MIN_HEIGHT_ROWS) {
        effectiveHeightPx = SnapHeightPx(rowSpan * DEFAULT_CARD_GRID_ROW_UNIT_PX);
    }

    if (effectiveHeightPx !== null) {
        return `${widthLabel} · ${Math.round(effectiveHeightPx)}px`;
    }
    return `${widthLabel} · Auto`;
}

/** Bounding rectangle for a rendered Card Grid item used by pure 2D pointer hit-testing. */
export interface CardGridItemHitRect {
    PlacementId: string;
    Left: number;
    Top: number;
    Width: number;
    Height: number;
}

/** Row placement intent derived from 2D pointer hit-testing during drag-and-drop. */
export type CardGridDropRowIntent = 'new-row-before' | 'new-row-after' | 'beside';

/** Result of resolving a pointer coordinate into a Card Grid drop insertion slot. */
export interface CardGridDropTargetResolution {
    TargetPlacementId: string | null;
    Position: 'before' | 'after' | null;
    TargetIndex: number;
    RowIntent: CardGridDropRowIntent;
}

/** Pure 2D grid hit-testing helper for card-to-card drag reorder and catalog-to-canvas drops. */
export function ResolveGridDropTargetFromPoint(
    itemRects: readonly CardGridItemHitRect[],
    containerWidth: number,
    clientX: number,
    clientY: number,
    draggedPlacementId: string | null = null,
): CardGridDropTargetResolution {
    const siblings = draggedPlacementId
        ? itemRects.filter(r => r.PlacementId !== draggedPlacementId)
        : [...itemRects];

    if (siblings.length === 0) {
        return { TargetPlacementId: null, Position: null, TargetIndex: 0, RowIntent: 'new-row-before' };
    }

    const safeContainerWidth = Math.max(containerWidth, 1);

    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (const r of siblings) {
        if (r.Top < minTop) minTop = r.Top;
        const bottom = r.Top + r.Height;
        if (bottom > maxBottom) maxBottom = bottom;
    }

    if (clientY < minTop) {
        return {
            TargetPlacementId: siblings[0].PlacementId,
            Position: 'before',
            TargetIndex: 0,
            RowIntent: 'new-row-before',
        };
    }

    if (clientY > maxBottom) {
        const last = siblings[siblings.length - 1];
        return {
            TargetPlacementId: last.PlacementId,
            Position: 'after',
            TargetIndex: siblings.length,
            RowIntent: 'new-row-after',
        };
    }

    const hitPad = 16;
    let directBestIdx = -1;
    let directBestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < siblings.length; i++) {
        const r = siblings[i];
        const inVert = clientY >= r.Top - hitPad && clientY <= r.Top + r.Height + hitPad;
        const inHoriz = clientX >= r.Left - hitPad && clientX <= r.Left + r.Width + hitPad;
        if (inVert && inHoriz) {
            const cx = r.Left + r.Width / 2;
            const cy = r.Top + r.Height / 2;
            const distSq = (clientX - cx) ** 2 + (clientY - cy) ** 2;
            if (distSq < directBestDistSq) {
                directBestDistSq = distSq;
                directBestIdx = i;
            }
        }
    }

    if (directBestIdx >= 0) {
        const hit = siblings[directBestIdx];
        const { Position, RowIntent } = resolveBeforeOrAfterWithIntent(hit, safeContainerWidth, clientX, clientY);
        return {
            TargetPlacementId: hit.PlacementId,
            Position,
            TargetIndex: Position === 'after' ? directBestIdx + 1 : directBestIdx,
            RowIntent,
        };
    }

    let sameBandBestIdx = -1;
    let sameBandBestHorizDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < siblings.length; i++) {
        const r = siblings[i];
        if (clientY >= r.Top && clientY <= r.Top + r.Height) {
            const clampedX = Math.min(Math.max(clientX, r.Left), r.Left + r.Width);
            const horizDist = Math.abs(clientX - clampedX);
            if (horizDist < sameBandBestHorizDist) {
                sameBandBestHorizDist = horizDist;
                sameBandBestIdx = i;
            }
        }
    }

    if (sameBandBestIdx >= 0) {
        const hit = siblings[sameBandBestIdx];
        const { Position, RowIntent } = resolveBeforeOrAfterWithIntent(hit, safeContainerWidth, clientX, clientY);
        return {
            TargetPlacementId: hit.PlacementId,
            Position,
            TargetIndex: Position === 'after' ? sameBandBestIdx + 1 : sameBandBestIdx,
            RowIntent,
        };
    }

    let nearestIdx = 0;
    let nearestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < siblings.length; i++) {
        const r = siblings[i];
        const clampedX = Math.min(Math.max(clientX, r.Left), r.Left + r.Width);
        const clampedY = Math.min(Math.max(clientY, r.Top), r.Top + r.Height);
        const distSq = (clientX - clampedX) ** 2 + (clientY - clampedY) ** 2;
        if (distSq < nearestDistSq) {
            nearestDistSq = distSq;
            nearestIdx = i;
        }
    }

    const nearest = siblings[nearestIdx];
    const { Position, RowIntent } = resolveBeforeOrAfterWithIntent(nearest, safeContainerWidth, clientX, clientY);
    return {
        TargetPlacementId: nearest.PlacementId,
        Position,
        TargetIndex: Position === 'after' ? nearestIdx + 1 : nearestIdx,
        RowIntent,
    };
}

function resolveBeforeOrAfterWithIntent(
    rect: CardGridItemHitRect,
    containerWidth: number,
    clientX: number,
    clientY: number,
): { Position: 'before' | 'after'; RowIntent: CardGridDropRowIntent } {
    const midX = rect.Left + rect.Width / 2;
    const midY = rect.Top + rect.Height / 2;
    const edgeLip = Math.min(rect.Height * 0.18, CARD_GRID_ROW_LIP_MAX_PX);
    const topEdgeLimit = rect.Top + edgeLip;
    const bottomEdgeLimit = rect.Top + rect.Height - edgeLip;
    const isMultiColumnCard = rect.Width < containerWidth * CARD_GRID_MULTI_COL_WIDTH_RATIO;

    if (isMultiColumnCard) {
        const withinVertBounds = clientY >= rect.Top && clientY <= rect.Top + rect.Height;
        if (withinVertBounds && clientX > rect.Left + rect.Width) {
            return { Position: 'after', RowIntent: 'beside' };
        }
        if (withinVertBounds && clientX < rect.Left) {
            return { Position: 'before', RowIntent: 'beside' };
        }
        if (clientY < topEdgeLimit) {
            return { Position: 'before', RowIntent: 'new-row-before' };
        }
        if (clientY > bottomEdgeLimit) {
            return { Position: 'after', RowIntent: 'new-row-after' };
        }
        return { Position: clientX < midX ? 'before' : 'after', RowIntent: 'beside' };
    }

    if (clientY >= topEdgeLimit && clientY <= bottomEdgeLimit) {
        const sideBand = rect.Width * CARD_GRID_FULL_WIDTH_SIDE_ZONE_RATIO;
        if (clientX <= rect.Left + sideBand) {
            return { Position: 'before', RowIntent: 'beside' };
        }
        if (clientX >= rect.Left + rect.Width - sideBand) {
            return { Position: 'after', RowIntent: 'beside' };
        }
    }

    return clientY < midY
        ? { Position: 'before', RowIntent: 'new-row-before' }
        : { Position: 'after', RowIntent: 'new-row-after' };
}

/** Minimal placement width/lock descriptor for {@link ComputeRowRebalanceColSpans}. */
export interface CardGridRowMember {
    placementId: string; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    colSpan: number; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    locked?: boolean; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
}

/** Result of {@link ComputeRowRebalanceColSpans}. */
export interface CardGridRowRebalanceResult {
    CanFit: boolean;
    ColSpanOverrides: Record<string, number>;
}

/** Pure helper rebalancing column spans when dropping `draggedId` `'beside'` existing `rowMembers`. */
export function ComputeRowRebalanceColSpans(
    rowMembers: readonly CardGridRowMember[],
    draggedId: string,
    draggedColSpan: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
    minColSpan: number = CARD_GRID_MIN_COL_SPAN,
): CardGridRowRebalanceResult {
    const existing = rowMembers.filter(m => m.placementId !== draggedId);
    if (existing.length === 0) {
        return { CanFit: true, ColSpanOverrides: {} };
    }

    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    const safeMin = Math.max(1, Math.floor(minColSpan));
    const safeDragged = Math.min(Math.max(safeMin, Math.floor(draggedColSpan)), safeCols);
    const existingSum = existing.reduce((sum, m) => sum + Math.max(1, Math.floor(m.colSpan)), 0);

    if (existingSum + safeDragged <= safeCols) {
        return { CanFit: true, ColSpanOverrides: {} };
    }

    const remaining = safeCols - existingSum;
    if (remaining >= safeMin) {
        return {
            CanFit: true,
            ColSpanOverrides: remaining !== draggedColSpan ? { [draggedId]: remaining } : {},
        };
    }

    const lockedSum = existing
        .filter(m => m.locked === true)
        .reduce((sum, m) => sum + Math.max(1, Math.floor(m.colSpan)), 0);
    const unlocked = existing.filter(m => m.locked !== true);
    const totalFlexCount = unlocked.length + 1;
    const available = safeCols - lockedSum;

    if (unlocked.length === 0 || available < totalFlexCount * safeMin) {
        return { CanFit: false, ColSpanOverrides: {} };
    }

    const overrides: Record<string, number> = {};

    if (unlocked.length === 1) {
        const neighbor = unlocked[0];
        const half = Math.floor(available / 2);
        const draggedNext = safeDragged <= half
            ? Math.max(safeMin, safeDragged)
            : Math.max(safeMin, half);
        const neighborNext = available - draggedNext;
        if (neighborNext < safeMin) {
            return { CanFit: false, ColSpanOverrides: {} };
        }
        if (neighborNext !== neighbor.colSpan) {
            overrides[neighbor.placementId] = neighborNext;
        }
        if (draggedNext !== draggedColSpan) {
            overrides[draggedId] = draggedNext;
        }
        return { CanFit: true, ColSpanOverrides: overrides };
    }

    const baseWidth = Math.floor(available / totalFlexCount);
    let remainder = available - baseWidth * totalFlexCount;

    const unlockedByWidth = [...unlocked].sort((a, b) => b.colSpan - a.colSpan || OrdinalCompare(a.placementId, b.placementId));
    const bonusIds = new Set<string>();
    for (const member of unlockedByWidth) {
        if (remainder <= 0) break;
        bonusIds.add(member.placementId);
        remainder--;
    }

    for (const member of unlocked) {
        const nextWidth = baseWidth + (bonusIds.has(member.placementId) ? 1 : 0);
        if (nextWidth !== member.colSpan) {
            overrides[member.placementId] = nextWidth;
        }
    }
    const draggedNext = baseWidth + (remainder > 0 ? remainder : 0);
    if (draggedNext !== draggedColSpan) {
        overrides[draggedId] = draggedNext;
    }

    return { CanFit: true, ColSpanOverrides: overrides };
}

/** Convenience single-neighbor wrapper over {@link ComputeRowRebalanceColSpans} for 1-to-1 auto-fit checks. */
export function ComputeAutoFitColSpanForBesideDrop(
    targetColSpan: number,
    draggedColSpan: number,
    rowIntent: CardGridDropRowIntent,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number | null {
    if (rowIntent !== 'beside') return null;
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    const safeTarget = Math.max(1, Math.floor(targetColSpan));
    const safeDragged = Math.max(1, Math.floor(draggedColSpan));
    const remaining = safeCols - safeTarget;
    if (safeTarget + safeDragged > safeCols && remaining >= CARD_GRID_MIN_COL_SPAN) {
        return remaining;
    }
    return null;
}

/** Pure helper computing the updated `startNewRow` map after dropping `draggedId`. */
export function ComputeStartNewRowForDrop(
    nextOrderedIds: readonly string[],
    draggedId: string,
    rowIntent: CardGridDropRowIntent,
    currentStartNewRowMap: Readonly<Record<string, boolean>>,
    targetPlacementId: string | null = null,
    position: 'before' | 'after' | null = null,
): Record<string, boolean> {
    const nextMap: Record<string, boolean> = { ...currentStartNewRowMap };
    const draggedIdx = nextOrderedIds.indexOf(draggedId);
    if (draggedIdx < 0) return nextMap;
    const nextSiblingId = draggedIdx + 1 < nextOrderedIds.length ? nextOrderedIds[draggedIdx + 1] : null;

    if (rowIntent === 'new-row-before' || rowIntent === 'new-row-after') {
        nextMap[draggedId] = true;
        if (nextSiblingId) {
            nextMap[nextSiblingId] = true;
        }
        return nextMap;
    }

    if (position === 'before' && targetPlacementId) {
        const targetWasNewRow = nextMap[targetPlacementId] === true;
        nextMap[draggedId] = targetWasNewRow;
        nextMap[targetPlacementId] = false;
    } else {
        nextMap[draggedId] = false;
    }
    return nextMap;
}

/** Computes the DOM insertion index for the live Landing-Zone Blueprint slot inside CSS Grid. */
export function ComputeLandingZoneRenderIndex(
    orderedIds: readonly string[],
    draggedId: string | null,
    targetIndex: number | null,
): number | null {
    if (targetIndex === null || !Number.isFinite(targetIndex)) {
        return null;
    }

    if (draggedId === null) {
        return Math.min(Math.max(Math.floor(targetIndex), 0), orderedIds.length);
    }

    const draggedIdx = orderedIds.indexOf(draggedId);
    if (draggedIdx < 0) {
        return null;
    }

    const filteredLen = orderedIds.length - 1;
    const clampedTarget = Math.min(Math.max(Math.floor(targetIndex), 0), filteredLen);

    if (clampedTarget === draggedIdx) {
        return null;
    }

    return clampedTarget < draggedIdx ? clampedTarget : clampedTarget + 1;
}

/** Computes vertical scroll delta (px/frame) when dragging near top/bottom edge of a scroll container. */
export function ComputeEdgeAutoScrollDelta(
    clientY: number,
    containerTop: number,
    containerBottom: number,
    zonePx: number = CARD_GRID_EDGE_SCROLL_ZONE_PX,
): number {
    const safeZone = Math.max(1, zonePx);
    const distTop = clientY - containerTop;
    if (distTop >= -safeZone && distTop < safeZone) {
        const clampedDist = Math.max(0, distTop);
        const ratio = (safeZone - clampedDist) / safeZone;
        return -Math.round(4 + ratio * 14);
    }

    const distBottom = containerBottom - clientY;
    if (distBottom >= -safeZone && distBottom < safeZone) {
        const clampedDist = Math.max(0, distBottom);
        const ratio = (safeZone - clampedDist) / safeZone;
        return Math.round(4 + ratio * 14);
    }

    return 0;
}

/** Pure helper computing the next placement ID sequence after dragging `draggedId` onto `targetIndex`. */
export function ComputeReorderedPlacementIds(
    orderedIds: readonly string[],
    draggedId: string,
    targetIndex: number,
): string[] {
    const currentIndex = orderedIds.indexOf(draggedId);
    if (currentIndex < 0) return [...orderedIds];
    const next = [...orderedIds];
    next.splice(currentIndex, 1);
    const boundedTarget = Math.min(Math.max(Math.floor(targetIndex), 0), next.length);
    next.splice(boundedTarget, 0, draggedId);
    return next;
}
