import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';

export const GANTT_DEFAULT_GRID_WIDTH = 470; // Default left WBS table width so Task/Status/Owner fit cleanly without clipping
export const GANTT_MIN_GRID_WIDTH = 160; // Minimum usable WBS pane width before labels collapse
export const GANTT_MAX_GRID_WIDTH = 720; // Maximum left WBS pane width reserving space for timeline
const MIN_COLUMN_WIDTH_PX = 40; // Minimum readable column width when sanitizing persisted widths

/** Fired before the user starts dragging or resizing the grid/timeline splitter. */
export class BeforeGridResizeEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly CurrentWidth: number,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after the grid/timeline splitter resize completes. */
export class AfterGridResizeEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Width: number,
        public readonly PreviousWidth: number,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired before the user starts dragging a grid column border. */
export class BeforeColumnResizeEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly ColumnName: string,
        public readonly CurrentWidth: number,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a grid column is resized. */
export class AfterColumnResizeEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly ColumnName: string,
        public readonly Width: number,
        public readonly ColumnWidths: Record<string, number>,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Clamps a grid splitter width into `[GANTT_MIN_GRID_WIDTH, GANTT_MAX_GRID_WIDTH]`. */
export function ClampGanttGridWidth(width: number): number {
    if (!Number.isFinite(width)) {
        return GANTT_DEFAULT_GRID_WIDTH;
    }
    return Math.min(GANTT_MAX_GRID_WIDTH, Math.max(GANTT_MIN_GRID_WIDTH, Math.round(width)));
}

/** Drops invalid or too-narrow column width entries and rounds remaining pixel widths. */
export function SanitizeColumnWidths(raw: Record<string, number> | null | undefined): Record<string, number> {
    const out: Record<string, number> = {};
    if (!raw) {
        return out;
    }
    for (const [name, width] of Object.entries(raw)) {
        if (!name || !Number.isFinite(width) || width < MIN_COLUMN_WIDTH_PX) {
            continue;
        }
        out[name] = Math.round(width);
    }
    return out;
}
