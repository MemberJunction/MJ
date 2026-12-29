/**
 * @fileoverview Pure, Angular-free summary builders for the Web Studio Home/Dashboard widgets: page
 * status counts, brand-kit aggregates, split-test leadership + guardrail interpretation, and the
 * visitor IDs a stream needs resolved. The widget components only load rows, call these, and render.
 */
import type { MJBrandKitEntity, MJPageEntity, MJSplitTestEntity } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';
import { BuildPaletteAudit, CountKitPins, SafeStyleObject, SafeWebTokens } from '@memberjunction/ng-pages';
import type { SplitTestAnalytics, VariantMetrics } from '@memberjunction/ng-pages';

// ── Pages ────────────────────────────────────────────────────────────────────────────────────────

/** Published / draft / paused page counts. */
export interface PageStatusCounts {
    Published: number;
    Draft: number;
    Paused: number;
}

/** Counts pages by lifecycle status. */
export function CountPagesByStatus(rows: ReadonlyArray<Pick<MJPageEntity, 'Status'>>): PageStatusCounts {
    const counts: PageStatusCounts = { Published: 0, Draft: 0, Paused: 0 };
    for (const row of rows) {
        if (row.Status === 'Published') counts.Published++;
        else if (row.Status === 'Draft') counts.Draft++;
        else if (row.Status === 'Paused') counts.Paused++;
    }
    return counts;
}

// ── Brand Kits ───────────────────────────────────────────────────────────────────────────────────

/** Most palette dots shown per kit row. */
export const MAX_SWATCH_DOTS = 5; // Five dots fit beside the kit name in a half-width tile without wrapping

/** Kit fields the summary reads. */
export type BrandKitSummaryKit = Pick<MJBrandKitEntity, 'ID' | 'Name' | 'IsDefault' | 'Status' | 'StyleObject' | 'ConfigurationObject'>;
/** Page projection used to count a kit's pins. */
export type BrandKitPagePinRow = Pick<MJPageEntity, 'ID' | 'BrandID' | 'BrandKitID' | 'SplitTestID' | 'Status'>;
/** Split-test projection used to count a kit's pins. */
export type BrandKitSplitTestPinRow = Pick<MJSplitTestEntity, 'ID' | 'Status'>;

/** One palette dot rendered on a kit row (color is bound data, not a stylesheet color). */
export interface BrandKitSwatchSummary {
    Name: string;
    Hex: string;
}

/** One active kit's summary. */
export interface BrandKitSummaryItem {
    ID: string;
    Name: string;
    IsDefault: boolean;
    Swatches: BrandKitSwatchSummary[];
    PassesAA: boolean;
    PinnedPageCount: number;
    SplitTestCount: number;
}

/** Aggregates across every active kit, plus the kit rows (default first, then by name). */
export interface BrandKitSummary {
    ActiveKitCount: number;
    PassingAACount: number;
    Items: BrandKitSummaryItem[];
}

/** Summarizes active kits: palette audit, live pins, and the AA-passing count. */
export function SummarizeBrandKits(
    kits: readonly BrandKitSummaryKit[],
    pages: readonly BrandKitPagePinRow[],
    tests: readonly BrandKitSplitTestPinRow[],
): BrandKitSummary {
    const items = kits
        .filter((k) => k.Status === 'Active')
        .sort((a, b) => Number(b.IsDefault) - Number(a.IsDefault) || a.Name.localeCompare(b.Name))
        .map((kit) => summarizeKit(kit, pages, tests));
    return { ActiveKitCount: items.length, PassingAACount: items.filter((k) => k.PassesAA).length, Items: items };
}

function summarizeKit(kit: BrandKitSummaryKit, pages: readonly BrandKitPagePinRow[], tests: readonly BrandKitSplitTestPinRow[]): BrandKitSummaryItem {
    const audit = BuildPaletteAudit(SafeStyleObject(kit), SafeWebTokens(kit));
    const pins = CountKitPins(kit.ID, pages, tests);
    return {
        ID: kit.ID,
        Name: kit.Name,
        IsDefault: kit.IsDefault,
        Swatches: audit.Swatches.slice(0, MAX_SWATCH_DOTS).map((s) => ({ Name: s.Name, Hex: s.Hex })),
        PassesAA: audit.PassesAA,
        PinnedPageCount: pins.PinnedPageCount,
        SplitTestCount: pins.SplitTestCount,
    };
}

// ── Split Tests ──────────────────────────────────────────────────────────────────────────────────

/**
 * How a test's guardrails read on a summary card:
 * - `healthy` — at least one guardrail has enough data and none is breached;
 * - `breached` — a guardrail crossed its kill threshold;
 * - `insufficient` — guardrails exist but none has enough observations (or analytics are unavailable);
 * - `unconfigured` — the test has no primary goal or no guardrail goals to evaluate.
 */
export type GuardrailPresentationState = 'healthy' | 'breached' | 'insufficient' | 'unconfigured';

/** Derives the guardrail presentation state from a test's analytics (null = analytics unavailable). */
export function GuardrailStateOf(analytics: SplitTestAnalytics | null): GuardrailPresentationState {
    if (!analytics) return 'insufficient';
    if (!analytics.PrimaryGoalID || analytics.Guardrails.length === 0) return 'unconfigured';
    if (analytics.Guardrails.some((g) => g.Status === 'Breached')) return 'breached';
    return analytics.Guardrails.some((g) => g.Status === 'Within limit') ? 'healthy' : 'insufficient';
}

/** True when the state is backed by enough data to count toward a health KPI. */
export function IsEvaluableGuardrailState(state: GuardrailPresentationState): boolean {
    return state === 'healthy' || state === 'breached';
}

/** Healthy vs evaluable test counts for the guardrail KPI (insufficient / unconfigured tests excluded). */
export interface GuardrailKpi {
    HealthyCount: number;
    EvaluableCount: number;
}

/** Counts only tests whose guardrails could actually be evaluated. */
export function SummarizeGuardrailKpi(states: readonly GuardrailPresentationState[]): GuardrailKpi {
    const evaluable = states.filter(IsEvaluableGuardrailState);
    return { HealthyCount: evaluable.filter((s) => s === 'healthy').length, EvaluableCount: evaluable.length };
}

/**
 * The arm a summary card may headline: the recommended winner, else the arm with the strictly
 * highest P(best) (or conversion rate when P(best) is absent). Null when the data cannot support a
 * leader — no analytics, no primary goal, conversions unavailable, no exposure or conversions, or a
 * tie at the top.
 */
export function LeadingArmOf(analytics: SplitTestAnalytics | null): VariantMetrics | null {
    if (!analytics || !analytics.PrimaryGoalID || analytics.DataNote) return null;
    if (analytics.RecommendedWinner) return analytics.RecommendedWinner;
    if (analytics.TotalExposed <= 0 || analytics.TotalConversions <= 0) return null;
    const arms = analytics.Variants.filter((v) => !v.IsHoldout && !v.Eliminated && v.Exposed > 0);
    const usesProb = arms.some((v) => v.ProbBeatBest != null);
    const score = (v: VariantMetrics): number => (usesProb ? (v.ProbBeatBest ?? 0) : v.ConversionRate);
    const ranked = [...arms].sort((a, b) => score(b) - score(a));
    if (ranked.length === 0 || score(ranked[0]) <= 0) return null;
    if (ranked.length > 1 && score(ranked[0]) === score(ranked[1])) return null;
    return ranked[0];
}

// ── Visitors ─────────────────────────────────────────────────────────────────────────────────────

/** Distinct (UUID-normalized) visitor IDs referenced by a set of events, in first-seen order. */
export function ReferencedVisitorIDs(events: ReadonlyArray<{ VisitorID: string | null }>): string[] {
    const seen = new UUIDSet();
    const ids: string[] = [];
    for (const e of events) {
        if (e.VisitorID && !seen.Has(e.VisitorID)) {
            seen.Add(e.VisitorID);
            ids.push(e.VisitorID);
        }
    }
    return ids;
}
