/**
 * @fileoverview Pure, Angular-free shapes + normalizers for the Web Studio surfaces' persisted user
 * preferences (Brand Kits, Split Tests, Visitors). Saved JSON is untrusted — every value read back
 * through `ReadUserJsonSetting` is validated against its literal union / range here before use.
 */
import type { BrandKitOverviewSection, SplitTestAnalyticsPanel, SplitTestChartLayout } from '@memberjunction/ng-pages';
import type { UserSettingObject, UserSettingValue } from '@memberjunction/ng-shared';
import type { TrafficClass, VisitorStreamFilters } from './visitors-view-model';

/** `MJ: User Settings` keys (versioned so a shape change can start clean). */
export const BRAND_KITS_PREFS_KEY = 'mj.web-studio.brand-kits.prefs.v1';
export const SPLIT_TESTS_PREFS_KEY = 'mj.web-studio.split-tests.prefs.v1';
export const VISITORS_PREFS_KEY = 'mj.web-studio.visitors.prefs.v1';

/** Narrowest inspector that still fits the profile facts grid + consent bars without wrapping every label. */
export const MIN_INSPECTOR_WIDTH_PX = 280;
/** Widest inspector before the engagement stream table loses its Page / Variant columns on a 1280px viewport. */
export const MAX_INSPECTOR_WIDTH_PX = 560;
/** Matches the stream:inspector proportion the surface shipped with on a typical 1440px viewport. */
export const DEFAULT_INSPECTOR_WIDTH_PX = 360;
/** One arrow-key press moves the splitter by a 16px grid step — fine enough to tune, coarse enough to be felt. */
export const INSPECTOR_KEYBOARD_STEP_PX = 16;

/** Brand Kits surface preferences. */
export interface BrandKitsPrefs {
    LastKitID: string | null;
    CollapsedSections: BrandKitOverviewSection[];
}

/** Split Tests surface preferences. */
export interface SplitTestsPrefs {
    LastTestID: string | null;
    ChartLayout: SplitTestChartLayout;
    CollapsedPanels: SplitTestAnalyticsPanel[];
}

/** Visitors surface preferences. */
export interface VisitorsPrefs {
    InspectorWidthPx: number;
    InspectorCollapsed: boolean;
    IsPaused: boolean;
    Filters: VisitorStreamFilters;
}

// Exhaustive lookups: adding a value to a widget's union fails compilation here until it is listed.
const BRAND_KIT_SECTIONS: Readonly<Record<BrandKitOverviewSection, true>> = { palette: true, typography: true, assets: true, guardrails: true };
const SPLIT_TEST_PANELS: Readonly<Record<SplitTestAnalyticsPanel, true>> = { variants: true, line: true, interval: true, guardrails: true };
const SPLIT_TEST_LAYOUTS: Readonly<Record<SplitTestChartLayout, true>> = { split: true, stacked: true };
const TRAFFIC_CLASSES: Readonly<Record<TrafficClass, true>> = { Human: true, Machine: true };

/** Layout used when nothing (valid) is saved. */
export const DEFAULT_SPLIT_TEST_CHART_LAYOUT: SplitTestChartLayout = 'split';

function isMember<T extends string>(lookup: Readonly<Record<T, true>>, value: UserSettingValue | undefined): value is T {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(lookup, value);
}

/** A non-empty string, else `null`. */
export function NormalizeOptionalString(value: UserSettingValue | undefined): string | null {
    return typeof value === 'string' && value.trim() ? value : null;
}

/** Keeps only known members of `lookup`, de-duplicated, in first-seen order. */
export function NormalizeMemberList<T extends string>(value: UserSettingValue | undefined, lookup: Readonly<Record<T, true>>): T[] {
    if (!Array.isArray(value)) return [];
    const out: T[] = [];
    for (const item of value) {
        if (isMember(lookup, item) && !out.includes(item)) out.push(item);
    }
    return out;
}

/** Clamps a width into the inspector's range; non-finite input yields the default. */
export function ClampInspectorWidth(px: number): number {
    if (!Number.isFinite(px)) return DEFAULT_INSPECTOR_WIDTH_PX;
    return Math.round(Math.min(MAX_INSPECTOR_WIDTH_PX, Math.max(MIN_INSPECTOR_WIDTH_PX, px)));
}

export function DefaultBrandKitsPrefs(): BrandKitsPrefs {
    return { LastKitID: null, CollapsedSections: [] };
}

export function NormalizeBrandKitsPrefs(raw: UserSettingObject): BrandKitsPrefs {
    return {
        LastKitID: NormalizeOptionalString(raw['LastKitID']),
        CollapsedSections: NormalizeMemberList(raw['CollapsedSections'], BRAND_KIT_SECTIONS),
    };
}

/** Narrows an untrusted section list (e.g. a widget event payload) to known sections. */
export function NormalizeBrandKitSections(value: ReadonlyArray<string>): BrandKitOverviewSection[] {
    return NormalizeMemberList([...value], BRAND_KIT_SECTIONS);
}

export function DefaultSplitTestsPrefs(): SplitTestsPrefs {
    return { LastTestID: null, ChartLayout: DEFAULT_SPLIT_TEST_CHART_LAYOUT, CollapsedPanels: [] };
}

export function NormalizeSplitTestsPrefs(raw: UserSettingObject): SplitTestsPrefs {
    const layout = raw['ChartLayout'];
    return {
        LastTestID: NormalizeOptionalString(raw['LastTestID']),
        ChartLayout: isMember(SPLIT_TEST_LAYOUTS, layout) ? layout : DEFAULT_SPLIT_TEST_CHART_LAYOUT,
        CollapsedPanels: NormalizeMemberList(raw['CollapsedPanels'], SPLIT_TEST_PANELS),
    };
}

/** Narrows an untrusted panel list to known panels. */
export function NormalizeSplitTestPanels(value: ReadonlyArray<string>): SplitTestAnalyticsPanel[] {
    return NormalizeMemberList([...value], SPLIT_TEST_PANELS);
}

/** Narrows an untrusted layout value, falling back to `fallback`. */
export function NormalizeSplitTestLayout(value: string, fallback: SplitTestChartLayout): SplitTestChartLayout {
    return isMember(SPLIT_TEST_LAYOUTS, value) ? value : fallback;
}

export function DefaultVisitorsPrefs(): VisitorsPrefs {
    return {
        InspectorWidthPx: DEFAULT_INSPECTOR_WIDTH_PX,
        InspectorCollapsed: false,
        IsPaused: false,
        Filters: { SearchText: '', EventType: null, IdentityConfidence: null, Traffic: null, Channel: null },
    };
}

/** Validates a saved stream-filter object field by field. */
export function NormalizeVisitorFilters(value: UserSettingValue | undefined): VisitorStreamFilters {
    const raw: UserSettingObject = typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
    const search = raw['SearchText'];
    const traffic = raw['Traffic'];
    return {
        SearchText: typeof search === 'string' ? search : '',
        EventType: NormalizeOptionalString(raw['EventType']),
        IdentityConfidence: NormalizeOptionalString(raw['IdentityConfidence']),
        Traffic: isMember(TRAFFIC_CLASSES, traffic) ? traffic : null,
        Channel: NormalizeOptionalString(raw['Channel']),
    };
}

export function NormalizeVisitorsPrefs(raw: UserSettingObject): VisitorsPrefs {
    const width = raw['InspectorWidthPx'];
    return {
        InspectorWidthPx: typeof width === 'number' ? ClampInspectorWidth(width) : DEFAULT_INSPECTOR_WIDTH_PX,
        InspectorCollapsed: raw['InspectorCollapsed'] === true,
        IsPaused: raw['IsPaused'] === true,
        Filters: NormalizeVisitorFilters(raw['Filters']),
    };
}

/** Whether `params` carries any of the Visitors filter query params (a deep link then wins over saved filters). */
export function HasVisitorFilterParams(params: Record<string, string>): boolean {
    return ['q', 'type', 'identity', 'traffic', 'channel'].some((k) => typeof params[k] === 'string' && params[k] !== '');
}
