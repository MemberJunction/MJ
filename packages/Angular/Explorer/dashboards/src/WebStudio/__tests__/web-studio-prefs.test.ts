import { describe, expect, it } from 'vitest';
import {
    ClampInspectorWidth,
    DEFAULT_INSPECTOR_WIDTH_PX,
    HasVisitorFilterParams,
    MAX_INSPECTOR_WIDTH_PX,
    MIN_INSPECTOR_WIDTH_PX,
    NormalizeBrandKitSections,
    NormalizeBrandKitsPrefs,
    NormalizeSplitTestLayout,
    NormalizeSplitTestPanels,
    NormalizeSplitTestsPrefs,
    NormalizeVisitorsPrefs,
} from '../web-studio-prefs';

describe('web-studio-prefs', () => {
    it('clamps inspector widths and falls back to the default for non-finite input', () => {
        expect(ClampInspectorWidth(10)).toBe(MIN_INSPECTOR_WIDTH_PX);
        expect(ClampInspectorWidth(9999)).toBe(MAX_INSPECTOR_WIDTH_PX);
        expect(ClampInspectorWidth(400.4)).toBe(400);
        expect(ClampInspectorWidth(Number.NaN)).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
        expect(ClampInspectorWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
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

    it('detects Visitors filter query params', () => {
        expect(HasVisitorFilterParams({})).toBe(false);
        expect(HasVisitorFilterParams({ kit: 'x', q: '' })).toBe(false);
        expect(HasVisitorFilterParams({ q: 'expose' })).toBe(true);
        expect(HasVisitorFilterParams({ channel: 'Web' })).toBe(true);
    });
});
