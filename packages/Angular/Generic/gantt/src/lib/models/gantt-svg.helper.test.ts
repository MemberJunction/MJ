import { describe, expect, it } from 'vitest';
import { GanttWbsEngine } from '@memberjunction/display-core';
import {
    BuildDependencyBezierPath,
    BuildNonWorkingBands,
    BuildScaleHeaderTicks,
    DateToGanttX,
    GanttDeltaXToDays,
} from './gantt-svg.helper';
import type { GanttComputedRow } from './gantt.models';

function makeRow(id: string, rowIndex: number, barX: number, barWidth: number, isMilestone = false): GanttComputedRow {
    return {
        ID: id,
        Item: { ID: id, Name: id, StartDate: new Date(2026, 5, 1) },
        Name: id,
        ParentID: null,
        Depth: 0,
        RowIndex: rowIndex,
        VisibleChildIndex: rowIndex + 1,
        SiblingCount: 2,
        HasChildren: false,
        IsExpanded: true,
        IsSummary: false,
        IsMilestone: isMilestone,
        StartDate: new Date(2026, 5, 1),
        EndDate: new Date(2026, 5, 5),
        BaselineStartDate: null,
        BaselineEndDate: null,
        DurationDays: 4,
        ProgressPct: 50,
        EffortHours: 16,
        Assignee: null,
        AssigneeAvatarUrl: null,
        Status: null,
        StatusTone: 'neutral',
        IsCritical: false,
        TotalFloat: 0,
        FreeFloat: 0,
        Variance: null,
        Color: null,
        ReadOnly: false,
        DependencySummary: '',
        BarX: barX,
        BarWidth: barWidth,
        BaselineX: null,
        BaselineWidth: null,
        DiamondX: isMilestone ? barX : null,
    };
}

describe('Gantt SVG geometry helpers', () => {
    it('routes smooth cubic Bezier curves for FS, SS, FF, SF forward links and orthogonal wrap for backward FS', () => {
        const src = makeRow('A', 0, 100, 80);
        const dstForward = makeRow('B', 1, 240, 80);
        const dstBackward = makeRow('C', 1, 60, 80);

        const fs = BuildDependencyBezierPath({ Type: 'FS', SourceRow: src, TargetRow: dstForward, RowHeight: 38 });
        const ss = BuildDependencyBezierPath({ Type: 'SS', SourceRow: src, TargetRow: dstForward, RowHeight: 38 });
        const ff = BuildDependencyBezierPath({ Type: 'FF', SourceRow: src, TargetRow: dstForward, RowHeight: 38 });
        const sf = BuildDependencyBezierPath({ Type: 'SF', SourceRow: src, TargetRow: makeRow('SF', 1, 10, 60), RowHeight: 38 });
        const wrap = BuildDependencyBezierPath({ Type: 'FS', SourceRow: src, TargetRow: dstBackward, RowHeight: 38 });

        expect(fs.PathD).toContain('C ');
        expect(ss.PathD).toContain('C ');
        expect(ff.PathD).toContain('C ');
        expect(sf.PathD).toContain('C ');
        expect(wrap.PathD).toContain('L ');
    });

    it('generates weekend and holiday shading bands at day/week zoom and skips at macro year zoom', () => {
        const tasks = [{ StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 15) }];
        const weekScale = GanttWbsEngine.ComputeViewportScale({ ZoomLevel: 'week', Tasks: tasks, Today: new Date(2026, 5, 3) });
        const yearScale = GanttWbsEngine.ComputeViewportScale({ ZoomLevel: 'year', Tasks: tasks, Today: new Date(2026, 5, 3) });

        const bands = BuildNonWorkingBands(weekScale, { WorkingDays: [1, 2, 3, 4, 5], Holidays: ['2026-06-04'] });
        expect(bands.some((b) => b.Kind === 'weekend')).toBe(true);
        expect(bands.some((b) => b.Kind === 'holiday')).toBe(true);
        expect(BuildNonWorkingBands(yearScale)).toEqual([]);
    });

    it('builds two-tier scale headers for all 7 zoom levels and maps pixels <-> days deterministically', () => {
        const tasks = [{ StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 6, 15) }];
        const levels = ['hour', 'day', 'week', 'month', 'quarter', 'year', 'fit_all'] as const;
        for (const level of levels) {
            const scale = GanttWbsEngine.ComputeViewportScale({ ZoomLevel: level, Tasks: tasks, Today: new Date(2026, 5, 10) });
            const header = BuildScaleHeaderTicks(scale, new Date(2026, 5, 10));
            expect(header.TopTicks.length).toBeGreaterThan(0);
            expect(header.BottomTicks.length).toBeGreaterThan(0);
        }

        const dayScale = GanttWbsEngine.ComputeViewportScale({ ZoomLevel: 'day', Tasks: tasks, Today: new Date(2026, 5, 10) });
        const x0 = DateToGanttX(new Date(2026, 5, 1), dayScale);
        const x3 = DateToGanttX(new Date(2026, 5, 4), dayScale);
        expect(GanttDeltaXToDays(x3 - x0, dayScale)).toBe(3);
    });
});
