import { describe, it, expect } from 'vitest';
import { MJCancellableEventArgs } from '@memberjunction/display-core';
import {
    BeforeZoomChangeEventArgs,
    GanttZoomLevelFromPercent,
    GanttZoomPercent,
    IsGanttZoomLevelName,
    NextZoomInLevel,
    NextZoomOutLevel,
} from './gantt-zoom';

describe('Gantt zoom helpers', () => {
    it('maps week to 100, month to 75, and fit_all to 25', () => {
        expect(GanttZoomPercent('week')).toBe(100);
        expect(GanttZoomPercent('month')).toBe(75);
        expect(GanttZoomPercent('fit_all')).toBe(25);
    });

    it('picks the nearest named level from a persisted percent', () => {
        expect(GanttZoomLevelFromPercent(75)).toBe('month');
        expect(GanttZoomLevelFromPercent(100)).toBe('week');
        expect(GanttZoomLevelFromPercent(40)).toBe('year');
    });

    it('walks in toward hour and out toward year, and steps out of fit_all', () => {
        expect(NextZoomInLevel('month')).toBe('week');
        expect(NextZoomOutLevel('month')).toBe('quarter');
        expect(NextZoomInLevel('hour')).toBeNull();
        expect(NextZoomOutLevel('year')).toBeNull();
        expect(NextZoomInLevel('fit_all')).toBe('year');
        expect(NextZoomOutLevel('fit_all')).toBeNull();
    });

    it('accepts all 7 zoom level names including fit_all and rejects unknown names', () => {
        expect(IsGanttZoomLevelName('month')).toBe(true);
        expect(IsGanttZoomLevelName('fit_all')).toBe(true);
        expect(IsGanttZoomLevelName('decade')).toBe(false);
    });

    it('extends canonical L0 MJCancellableEventArgs and lets listeners cancel', () => {
        const event = new BeforeZoomChangeEventArgs('week', 'month', 100, 75);
        expect(event instanceof MJCancellableEventArgs).toBe(true);
        expect(event.Cancel).toBe(false);
        event.Cancel = true;
        event.CancelReason = 'Locked by view';
        expect(event.Cancel).toBe(true);
        expect(event.CancelReason).toBe('Locked by view');
    });
});
