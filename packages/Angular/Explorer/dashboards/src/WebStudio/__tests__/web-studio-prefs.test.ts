import { describe, expect, it } from 'vitest';
import {
    ClampInspectorWidth,
    DEFAULT_INSPECTOR_WIDTH_PX,
    HasVisitorFilterParams,
    MAX_INSPECTOR_WIDTH_PX,
    MIN_INSPECTOR_WIDTH_PX,
    MIN_STREAM_COLUMN_WIDTH_PX,
    MaxInspectorWidthFor,
    NormalizeBrandKitSections,
    NormalizeBrandKitsPrefs,
    NormalizeSplitTestLayout,
    NormalizeSplitTestPanels,
    NormalizeSplitTestsPrefs,
    NormalizeVisitorsPrefs,
    PrefsRestoreGate,
} from '../web-studio-prefs';

describe('web-studio-prefs', () => {
    it('clamps inspector widths and falls back to the default for non-finite input', () => {
        expect(ClampInspectorWidth(10)).toBe(MIN_INSPECTOR_WIDTH_PX);
        expect(ClampInspectorWidth(9999)).toBe(MAX_INSPECTOR_WIDTH_PX);
        expect(ClampInspectorWidth(400.4)).toBe(400);
        expect(ClampInspectorWidth(Number.NaN)).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
        expect(ClampInspectorWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
    });

    it('clamps inspector widths against the available workspace width', () => {
        expect(MaxInspectorWidthFor(0)).toBe(MAX_INSPECTOR_WIDTH_PX);
        expect(MaxInspectorWidthFor(null)).toBe(MAX_INSPECTOR_WIDTH_PX);
        expect(MaxInspectorWidthFor(2000)).toBe(MAX_INSPECTOR_WIDTH_PX);
        expect(MaxInspectorWidthFor(MIN_STREAM_COLUMN_WIDTH_PX + 400)).toBe(400);
        expect(MaxInspectorWidthFor(300)).toBe(MIN_INSPECTOR_WIDTH_PX);
        expect(ClampInspectorWidth(560, MIN_STREAM_COLUMN_WIDTH_PX + 420)).toBe(420);
        expect(ClampInspectorWidth(Number.NaN, MIN_STREAM_COLUMN_WIDTH_PX + 300)).toBe(300);
    });

    it('PrefsRestoreGate stages params until opened, then hands back the latest', () => {
        const gate = new PrefsRestoreGate();
        expect(gate.IsOpen).toBe(false);
        expect(gate.Accept({ test: 'A' })).toBe(false);
        expect(gate.Accept({ test: 'B' })).toBe(false);
        expect(gate.Open({ test: 'fallback' })).toEqual({ test: 'B' });
        expect(gate.IsOpen).toBe(true);
        expect(gate.Accept({ test: 'C' })).toBe(true);
        expect(new PrefsRestoreGate().Open({ kit: 'K' })).toEqual({ kit: 'K' });
    });

    it('normalizes Brand Kits prefs: unknown / duplicate sections dropped, blank kit ID nulled', () => {
        expect(NormalizeBrandKitsPrefs({ LastKitID: '  ', CollapsedSections: ['assets', 'bogus', 'assets', 7, 'palette'] }))
            .toEqual({ LastKitID: null, CollapsedSections: ['assets', 'palette'] });
        expect(NormalizeBrandKitsPrefs({ LastKitID: 'K1', CollapsedSections: 'palette' })).toEqual({ LastKitID: 'K1', CollapsedSections: [] });
        expect(NormalizeBrandKitSections(['guardrails', 'nope'])).toEqual(['guardrails']);
    });

    it('normalizes Split Tests prefs: invalid layout falls back to split, unknown panels dropped', () => {
        expect(NormalizeSplitTestsPrefs({ LastTestID: 7, ChartLayout: 'grid', CollapsedPanels: ['line', 'x', 'interval'] }))
            .toEqual({ LastTestID: null, ChartLayout: 'split', CollapsedPanels: ['line', 'interval'] });
        expect(NormalizeSplitTestsPrefs({ LastTestID: 'T1', ChartLayout: 'stacked' }).ChartLayout).toBe('stacked');
        expect(NormalizeSplitTestLayout('toString', 'stacked')).toBe('stacked'); // prototype keys are not members
        expect(NormalizeSplitTestPanels(['variants', 'guardrails', 'variants'])).toEqual(['variants', 'guardrails']);
    });

    it('normalizes Visitors prefs field by field', () => {
        const prefs = NormalizeVisitorsPrefs({
            InspectorWidthPx: 9000,
            InspectorCollapsed: 'yes',
            IsPaused: true,
            Filters: { SearchText: 42, EventType: 'Page View', IdentityConfidence: '', Traffic: 'Robot', Channel: 'Web' },
        });
        expect(prefs).toEqual({
            InspectorWidthPx: MAX_INSPECTOR_WIDTH_PX,
            InspectorCollapsed: false,
            IsPaused: true,
            Filters: { SearchText: '', EventType: 'Page View', IdentityConfidence: null, Traffic: null, Channel: 'Web' },
        });
        expect(NormalizeVisitorsPrefs({ InspectorWidthPx: '400', Filters: [] }).InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
        expect(NormalizeVisitorsPrefs({ Filters: { Traffic: 'Machine' } }).Filters.Traffic).toBe('Machine');
    });

    it('drops saved dropdown filters outside the entity value lists (they reach SQL and agent context)', () => {
        const filters = NormalizeVisitorsPrefs({ Filters: { EventType: "x' OR 1=1", IdentityConfidence: 'Very Sure', Channel: 'Fax' } }).Filters;
        expect(filters).toEqual({ SearchText: '', EventType: null, IdentityConfidence: null, Traffic: null, Channel: null });
        expect(NormalizeVisitorsPrefs({ Filters: { IdentityConfidence: 'Self Asserted' } }).Filters.IdentityConfidence).toBe('Self Asserted');
    });

    it('detects Visitors filter query params', () => {
        expect(HasVisitorFilterParams({})).toBe(false);
        expect(HasVisitorFilterParams({ kit: 'x', q: '' })).toBe(false);
        expect(HasVisitorFilterParams({ q: 'expose' })).toBe(true);
        expect(HasVisitorFilterParams({ channel: 'Web' })).toBe(true);
    });
});
