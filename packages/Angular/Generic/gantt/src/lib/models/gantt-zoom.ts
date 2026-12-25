import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type { GanttZoomLevel } from '@memberjunction/display-core';

/**
 * Discrete Gantt zoom levels, most-zoomed-in first, ending with `fit_all`.
 * `ZoomIn()` decreases the index toward `'hour'`; `ZoomOut()` increases toward `'year'`.
 */
export const GANTT_ZOOM_LEVEL_NAMES = ['hour', 'day', 'week', 'month', 'quarter', 'year', 'fit_all'] as const;

export type GanttZoomLevelName = GanttZoomLevel;

/** Approximate zoom percent for each named level. Week is 100. */
export const GANTT_ZOOM_PERCENT: Readonly<Record<GanttZoomLevelName, number>> = {
    hour: 150,
    day: 125,
    week: 100,
    month: 75,
    quarter: 50,
    year: 33,
    fit_all: 25,
};

/** Ordered zoom step sequence used by `ZoomIn()` / `ZoomOut()`. */
const ZOOM_STEP_ORDER: readonly Exclude<GanttZoomLevelName, 'fit_all'>[] = [
    'hour',
    'day',
    'week',
    'month',
    'quarter',
    'year',
];

/** Returns true when `value` is a recognized Gantt zoom granularity. */
export function IsGanttZoomLevelName(value: string): value is GanttZoomLevelName {
    return (GANTT_ZOOM_LEVEL_NAMES as readonly string[]).includes(value);
}

/** Returns the display percentage corresponding to `level`. */
export function GanttZoomPercent(level: GanttZoomLevelName): number {
    return GANTT_ZOOM_PERCENT[level];
}

/** Nearest named zoom level for a persisted or caller-supplied percent. */
export function GanttZoomLevelFromPercent(percent: number): GanttZoomLevelName {
    let best: GanttZoomLevelName = 'week';
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const name of ZOOM_STEP_ORDER) {
        const delta = Math.abs(GANTT_ZOOM_PERCENT[name] - percent);
        if (delta < bestDelta) {
            best = name;
            bestDelta = delta;
        }
    }
    return best;
}

/** Returns the next more-detailed zoom level toward `'hour'`, or `null` at the limit. */
export function NextZoomInLevel(level: GanttZoomLevelName): GanttZoomLevelName | null {
    if (level === 'fit_all') {
        return 'year';
    }
    const index = ZOOM_STEP_ORDER.indexOf(level);
    return index > 0 ? ZOOM_STEP_ORDER[index - 1] : null;
}

/** Returns the next broader zoom level toward `'year'`, or `null` at the limit. */
export function NextZoomOutLevel(level: GanttZoomLevelName): GanttZoomLevelName | null {
    if (level === 'fit_all') {
        return null;
    }
    const index = ZOOM_STEP_ORDER.indexOf(level);
    return index >= 0 && index < ZOOM_STEP_ORDER.length - 1
        ? ZOOM_STEP_ORDER[index + 1]
        : null;
}

/**
 * Legacy cancelable event base class preserved for backwards compatibility.
 * @deprecated Extend {@link MJCancellableEventArgs} from `@memberjunction/display-core` directly.
 */
export class CancellableGanttEventArgs extends MJCancellableEventArgs<string> {
    constructor(source: string = 'mj-gantt-chart') {
        super(source);
    }
}

/** Fired before the timeline zoom level changes. Set `Cancel = true` to keep the current level. */
export class BeforeZoomChangeEventArgs extends MJCancellableEventArgs<string> {
    constructor(
        public readonly FromLevel: GanttZoomLevelName,
        public readonly ToLevel: GanttZoomLevelName,
        public readonly FromPercent: number,
        public readonly ToPercent: number,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}

/** Fired after a zoom change that was not canceled. */
export class AfterZoomChangeEventArgs extends MJEventArgs<string> {
    constructor(
        public readonly Level: GanttZoomLevelName,
        public readonly Percent: number,
        public readonly PreviousLevel: GanttZoomLevelName,
        source: string = 'mj-gantt-chart',
    ) {
        super(source);
    }
}
