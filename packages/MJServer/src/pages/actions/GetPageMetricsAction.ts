/**
 * @fileoverview Core Action `Pages: Get Page Metrics` and its pure aggregation helper.
 * @module @memberjunction/server/pages
 */
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { RunView, type RunViewParams } from '@memberjunction/core';
import type { MJEngagementEventEntity, MJPageEntity, MJSplitTestVariantEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, RegisterClass, UUIDMap } from '@memberjunction/global';
import { PagesDataAccess, type PagesDataProvider } from '../pagesData.js';
import { BasePagesAction } from './BasePagesAction.js';

/** Engagement-event columns the aggregation reads. */
export type PageMetricsEventRow = Pick<
    MJEngagementEventEntity,
    'EventType' | 'SplitTestID' | 'SplitTestVariantID' | 'UTMSource' | 'ReferrerHost' | 'IsMachineEvent' | 'OccurredAt'
>;

/** Count for one key (UTM source, referrer host). */
export interface PageMetricsTopEntry {
    Key: string;
    Count: number;
}

/** Per-variant breakdown. */
export interface PageMetricsVariantBreakdown {
    SplitTestVariantID: string;
    VariantKey: string | null;
    VariantName: string | null;
    Views: number;
    Conversions: number;
    ConversionRate: number;
}

/** Aggregated page metrics. */
export interface PageMetricsSummary {
    Views: number;
    CTAClicks: number;
    FormStarts: number;
    FormSubmits: number;
    CheckoutsComplete: number;
    /** Event type that counts as a conversion for this page's `PageGoal`. */
    ConversionEventType: MJEngagementEventEntity['EventType'];
    Conversions: number;
    /** Conversions ÷ views (0 when no views), rounded to 4 decimals. */
    ConversionRate: number;
    SplitTestVariants: PageMetricsVariantBreakdown[];
    TopUTMSources: PageMetricsTopEntry[];
    TopReferrers: PageMetricsTopEntry[];
    MachineEventsExcluded: number;
}

/** Default number of UTM sources / referrers returned. */
export const DEFAULT_PAGE_METRICS_TOP_N = 10; // Dashboard convention: a top-10 list fits one card without scrolling
/** Decimal places kept on rates. */
const RATE_PRECISION = 10_000; // 4 decimal places (0.1234 = 12.34%)

/** Maps `PageGoal` to the engagement event that counts as a conversion. */
export function ConversionEventForGoal(goal: MJPageEntity['PageGoal']): MJEngagementEventEntity['EventType'] {
    switch (goal) {
        case 'Form Submit':
            return 'Form Submit';
        case 'Checkout Complete':
            return 'Checkout Complete';
        case 'Custom':
            return 'Split Test Goal';
        case 'CTA Click':
        default:
            return 'Page CTA';
    }
}

/** Aggregates raw events (pure; used by the action and by tests). */
export function AggregatePageMetrics(
    events: readonly PageMetricsEventRow[],
    goal: MJPageEntity['PageGoal'],
    options: { IncludeMachineEvents?: boolean; TopN?: number; Variants?: readonly Pick<MJSplitTestVariantEntity, 'ID' | 'VariantKey' | 'Name'>[] } = {},
): PageMetricsSummary {
    const counted = options.IncludeMachineEvents ? events : events.filter((e) => !e.IsMachineEvent);
    const count = (type: MJEngagementEventEntity['EventType']): number => counted.filter((e) => e.EventType === type).length;
    const conversionEventType = ConversionEventForGoal(goal);
    const views = count('Page View');
    const conversions = count(conversionEventType);
    return {
        Views: views,
        CTAClicks: count('Page CTA'),
        FormStarts: count('Form Start'),
        FormSubmits: count('Form Submit'),
        CheckoutsComplete: count('Checkout Complete'),
        ConversionEventType: conversionEventType,
        Conversions: conversions,
        ConversionRate: rate(conversions, views),
        SplitTestVariants: breakdownByVariant(counted, conversionEventType, options.Variants ?? []),
        TopUTMSources: topEntries(counted.filter((e) => e.EventType === 'Page View').map((e) => e.UTMSource), options.TopN),
        TopReferrers: topEntries(counted.filter((e) => e.EventType === 'Page View').map((e) => e.ReferrerHost), options.TopN),
        MachineEventsExcluded: events.length - counted.length,
    };
}

function rate(numerator: number, denominator: number): number {
    return denominator > 0 ? Math.round((numerator / denominator) * RATE_PRECISION) / RATE_PRECISION : 0;
}

function breakdownByVariant(
    events: readonly PageMetricsEventRow[],
    conversionEventType: MJEngagementEventEntity['EventType'],
    variants: readonly Pick<MJSplitTestVariantEntity, 'ID' | 'VariantKey' | 'Name'>[],
): PageMetricsVariantBreakdown[] {
    const byVariant = new UUIDMap<PageMetricsVariantBreakdown>();
    const variantsByID = IndexByUUID(variants, (v) => v.ID);
    // Every known arm is reported — including a control arm (e.g. `A`) with no traffic yet — so
    // rates are always comparable across the full test.
    for (const variant of variants) {
        byVariant.Set(variant.ID, { SplitTestVariantID: variant.ID, VariantKey: variant.VariantKey, VariantName: variant.Name, Views: 0, Conversions: 0, ConversionRate: 0 });
    }
    for (const event of events) {
        if (!event.SplitTestVariantID) continue;
        let entry = byVariant.Get(event.SplitTestVariantID);
        if (!entry) {
            const variant = variantsByID.Get(event.SplitTestVariantID);
            entry = { SplitTestVariantID: event.SplitTestVariantID, VariantKey: variant?.VariantKey ?? null, VariantName: variant?.Name ?? null, Views: 0, Conversions: 0, ConversionRate: 0 };
            byVariant.Set(event.SplitTestVariantID, entry);
        }
        if (event.EventType === 'Page View') entry.Views++;
        if (event.EventType === conversionEventType) entry.Conversions++;
    }
    const rows = Array.from(byVariant.Values());
    for (const row of rows) row.ConversionRate = rate(row.Conversions, row.Views);
    return rows.sort((a, b) => (a.VariantKey ?? '').localeCompare(b.VariantKey ?? ''));
}

function topEntries(values: ReadonlyArray<string | null>, topN = DEFAULT_PAGE_METRICS_TOP_N): PageMetricsTopEntry[] {
    const counts = new Map<string, number>();
    for (const value of values) {
        const key = value?.trim().toLowerCase();
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from(counts, ([Key, Count]) => ({ Key, Count }))
        .sort((a, b) => b.Count - a.Count || a.Key.localeCompare(b.Key))
        .slice(0, Math.max(1, topN));
}

/**
 * Aggregates `MJ: Engagement Events` for a page: views, CTA clicks, form starts/submits,
 * completed checkouts, goal conversion rate, split-test variant breakdown, top UTM sources, and
 * top referrers. Machine events are excluded unless `IncludeMachineEvents` is true.
 *
 * Inputs: `PageID` (required), `SplitTestID`, `StartDate`, `EndDate`, `IncludeMachineEvents`, `TopN`.
 * Outputs: `Metrics` (full summary) plus `Views`, `Conversions`, `ConversionRate`.
 */
@RegisterClass(BaseAction, 'Pages: Get Page Metrics')
export class GetPageMetricsAction extends BasePagesAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            this.RequireContextUser(params);
            const pageID = this.GetStringParam(params, 'PageID');
            if (!pageID) return this.MissingParameter('PageID');
            const start = this.GetDateParam(params, 'StartDate');
            const end = this.GetDateParam(params, 'EndDate');
            const includeMachine = this.GetBooleanParam(params, 'IncludeMachineEvents', false);
            const paramError = this.ParamError(start) ?? this.ParamError(end) ?? this.ParamError(includeMachine);
            if (paramError || !('Value' in includeMachine)) return this.InvalidParameter(paramError ?? 'Invalid IncludeMachineEvents.');
            const topNRaw = Number(this.GetStringParam(params, 'TopN') ?? DEFAULT_PAGE_METRICS_TOP_N);
            const provider = await this.ResolveProvider(params);
            const page = await new PagesDataAccess(provider, params.ContextUser).LoadPage(pageID);
            if (!page) return this.Fail('NOT_FOUND', `Page '${pageID}' was not found.`);
            const splitTestParam = this.GetStringParam(params, 'SplitTestID') ?? null;
            const filter = this.buildFilter(page, provider, splitTestParam, 'Value' in start ? start.Value : null, 'Value' in end ? end.Value : null, includeMachine.Value);
            const [events, variants] = await this.load(provider, params, filter, splitTestParam ?? page.SplitTestID ?? null);
            const metrics = AggregatePageMetrics(events, page.PageGoal, { IncludeMachineEvents: includeMachine.Value, TopN: Number.isFinite(topNRaw) && topNRaw > 0 ? Math.floor(topNRaw) : DEFAULT_PAGE_METRICS_TOP_N, Variants: variants });
            this.AddOutput(params, 'Metrics', JSON.parse(JSON.stringify(metrics)));
            this.AddOutput(params, 'Views', metrics.Views);
            this.AddOutput(params, 'Conversions', metrics.Conversions);
            this.AddOutput(params, 'ConversionRate', metrics.ConversionRate);
            return this.Succeed(`${metrics.Views} views, ${metrics.Conversions} conversions (${(metrics.ConversionRate * 100).toFixed(2)}%).`);
        } catch (error) {
            return this.HandleError('Pages: Get Page Metrics', error instanceof Error ? error : String(error));
        }
    }

    private buildFilter(page: MJPageEntity, provider: PagesDataProvider, splitTestID: string | null, start: Date | null, end: Date | null, includeMachine: boolean): string {
        const pagesEntityID = provider.EntityByName('MJ: Pages')?.ID;
        const clauses = [`SourceRecordID='${EscapeSQLString(page.ID)}'`];
        if (pagesEntityID) clauses.push(`SourceEntityID='${EscapeSQLString(pagesEntityID)}'`);
        if (splitTestID) clauses.push(`SplitTestID='${EscapeSQLString(splitTestID)}'`);
        if (start) clauses.push(`OccurredAt >= '${start.toISOString()}'`);
        if (end) clauses.push(`OccurredAt <= '${end.toISOString()}'`);
        if (!includeMachine) clauses.push('IsMachineEvent = 0');
        return clauses.join(' AND ');
    }

    private async load(provider: PagesDataProvider, params: RunActionParams, filter: string, splitTestID: string | null): Promise<[PageMetricsEventRow[], Pick<MJSplitTestVariantEntity, 'ID' | 'VariantKey' | 'Name'>[]]> {
        const rv = new RunView(provider);
        const queries: RunViewParams[] = [
            { EntityName: 'MJ: Engagement Events', ExtraFilter: filter, Fields: ['EventType', 'SplitTestID', 'SplitTestVariantID', 'UTMSource', 'ReferrerHost', 'IsMachineEvent', 'OccurredAt'], ResultType: 'simple', IgnoreMaxRows: true },
        ];
        if (splitTestID) {
            queries.push({ EntityName: 'MJ: Split Test Variants', ExtraFilter: `SplitTestID='${EscapeSQLString(splitTestID)}'`, Fields: ['ID', 'VariantKey', 'Name'], ResultType: 'simple' });
        }
        const [events, variants] = await rv.RunViews(queries, params.ContextUser);
        if (!events.Success) {
            throw new Error(`MJ: Engagement Events query failed: ${events.ErrorMessage}`);
        }
        const eventRows: PageMetricsEventRow[] = events.Results;
        const variantRows: Pick<MJSplitTestVariantEntity, 'ID' | 'VariantKey' | 'Name'>[] = variants?.Success ? variants.Results : [];
        return [eventRows, variantRows];
    }
}
