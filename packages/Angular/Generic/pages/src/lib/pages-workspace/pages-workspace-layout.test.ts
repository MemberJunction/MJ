import { describe, expect, it } from 'vitest';
import {
    ClampComposerSplit,
    ClampRailWidth,
    DefaultPagesWorkspaceLayout,
    DragSplitterValue,
    ParsePagesWorkspaceLayout,
    SerializePagesWorkspaceLayout,
    StepSplitterValue,
} from './pages-workspace-layout';

describe('pages-workspace-layout', () => {
    it('clamps the rail to 200..440 whole px and the composer ratio to 0.30..0.75 (3 decimals)', () => {
        expect([ClampRailWidth(10), ClampRailWidth(1000), ClampRailWidth(300.6), ClampRailWidth(Number.NaN)]).toEqual([200, 440, 301, 260]);
        expect([ClampComposerSplit(0), ClampComposerSplit(1), ClampComposerSplit(0.51234), ClampComposerSplit(Infinity)]).toEqual([0.3, 0.75, 0.512, 0.52]);
    });

    it('steps by the keyboard step and clamps', () => {
        expect(StepSplitterValue('rail', 260, 1)).toBe(276);
        expect(StepSplitterValue('rail', 430, 1)).toBe(440);
        expect(StepSplitterValue('composer', 0.52, -1)).toBe(0.5);
        expect(StepSplitterValue('composer', 0.31, -1)).toBe(0.3);
    });

    it('maps a drag delta to px (rail) or a share of the track (composer)', () => {
        expect(DragSplitterValue({ Splitter: 'rail', StartClientX: 100, StartValue: 260, TrackWidthPx: 0 }, 150)).toBe(310);
        expect(DragSplitterValue({ Splitter: 'composer', StartClientX: 0, StartValue: 0.5, TrackWidthPx: 1000 }, -100)).toBe(0.4);
        expect(DragSplitterValue({ Splitter: 'composer', StartClientX: 0, StartValue: 0.5, TrackWidthPx: 0 }, 300)).toBe(0.5);
    });

    it('parses defensively and round-trips', () => {
        expect(ParsePagesWorkspaceLayout(undefined)).toEqual(DefaultPagesWorkspaceLayout());
        expect(ParsePagesWorkspaceLayout('[1,2]')).toEqual(DefaultPagesWorkspaceLayout());
        expect(ParsePagesWorkspaceLayout('nope')).toEqual(DefaultPagesWorkspaceLayout());
        const layout = { RailWidthPx: 333, ComposerSplitRatio: 0.66, RailCollapsed: true, PreviewCollapsed: false };
        expect(ParsePagesWorkspaceLayout(SerializePagesWorkspaceLayout(layout))).toEqual(layout);
    });
});
