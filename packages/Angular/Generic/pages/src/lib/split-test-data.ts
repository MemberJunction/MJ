/**
 * @fileoverview Provider-scoped data loading for split-test analytics (L0 — no Angular). Loads every
 * row {@link ComputeSplitTestAnalytics} needs for one test: variants, goals and snapshots in one
 * batched `RunViews`, plus keyset-paginated (`AfterKey`) assignments and engagement events, which can
 * number in the tens of thousands and must never silently truncate at a server `MaxRows`.
 *
 * Shared by the Web Studio Split Tests dashboard and the `<mj-split-test-analytics>` widget, so both
 * compute identical numbers from identical rows.
 */
import { CompositeKey, IMetadataProvider, RunView, RunViewParams, RunViewResult } from '@memberjunction/core';
import type { MJSplitTestGoalEntity, MJSplitTestSnapshotEntity, MJSplitTestVariantEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { ComputeSplitTestAnalytics, EngagementEventRow, SplitTestAnalytics, SplitTestAssignmentRow, SplitTestRow } from './split-test-analytics';

/** Keyset page size when scanning a test's full assignment / event sets. */
export const SPLIT_TEST_KEYSET_PAGE_SIZE = 500; // matches the MJ RunView keyset seek batch convention (KEYSET_PAGINATION_GUIDE)

/** Assignment fields the analytics reads (`simple` projection — assignments can number in the thousands). */
const ASSIGNMENT_FIELDS: Array<keyof SplitTestAssignmentRow> = [
    'ID', 'SplitTestID', 'SplitTestVariantID', 'VisitorID', 'PromotedFromVisitorID', 'SubjectKey', 'AssignedAt', 'FirstExposedAt', 'ExposureCount',
];

/** Event fields the analytics reads (`simple` projection — events can number in the thousands). */
const EVENT_FIELDS: Array<keyof EngagementEventRow> = [
    'ID', 'VisitorID', 'EventType', 'Channel', 'SourceEntityID', 'SourceRecordID', 'SplitTestID', 'SplitTestVariantID', 'IsMachineEvent', 'OccurredAt',
];

/** Rows of one `RunView(s)` result, typed as the request's entity / `Fields` projection. Throws when it failed. */
export function SplitTestRowsOf<T>(result: RunViewResult | undefined, entityName: string): T[] {
    if (!result || !result.Success) {
        throw new Error(`Loading ${entityName} failed: ${result?.ErrorMessage || 'no result returned'}`);
    }
    // The request's RunViewParams (EntityName + ResultType/Fields) decide the row shape; this is the
    // one place that shape is asserted for the single-generic RunViews batch.
    return (result.Results ?? []) as T[];
}

/** The keyset cursor after a page's last row, or undefined when it cannot advance. */
function nextAfterKey(provider: IMetadataProvider, entityName: string, lastRow: object, prevKey: CompositeKey | undefined): CompositeKey | undefined {
    const entityInfo = provider.EntityByName(entityName);
    const key = entityInfo ? CompositeKey.FromEntityRecord(entityInfo, lastRow as Record<string, unknown>) : undefined;
    if (!key || !key.HasValue || (prevKey && prevKey.Equals(key))) {
        return undefined;
    }
    return key;
}

/**
 * Reads every matching `simple` row via keyset (`AfterKey`) pagination. `OrderBy` is omitted
 * because keyset pagination orders by primary key; callers sort in memory when they need to.
 */
async function loadAllWithKeyset<T extends object>(
    provider: IMetadataProvider,
    params: Omit<RunViewParams, 'AfterKey' | 'MaxRows' | 'OrderBy' | 'EntityName'> & { EntityName: string },
): Promise<T[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const all: T[] = [];
    let afterKey: CompositeKey | undefined;
    while (true) {
        const result = await rv.RunView<T>({ ...params, AfterKey: afterKey, MaxRows: SPLIT_TEST_KEYSET_PAGE_SIZE }, provider.CurrentUser);
        const page = SplitTestRowsOf<T>(result, params.EntityName);
        if (page.length === 0) break;
        all.push(...page);
        // Only an exactly-full page can have more rows after it. A short page is the last one, and a
        // page LONGER than MaxRows means the provider ignored paging and returned the whole set.
        if (page.length !== SPLIT_TEST_KEYSET_PAGE_SIZE) break;
        const nextKey = nextAfterKey(provider, params.EntityName, page[page.length - 1], afterKey);
        // A full page means more rows may follow: without an advancing cursor we would either loop
        // forever (provider ignored AfterKey) or silently truncate — both corrupt the analytics.
        if (!nextKey) {
            throw new Error(
                `Loading ${params.EntityName} failed: keyset pagination could not advance past row ${all.length} ` +
                    `(the last row's primary key is missing or repeats the previous cursor), so results would be truncated.`,
            );
        }
        afterKey = nextKey;
    }
    return all;
}

/**
 * Loads one split test's variants, goals, snapshots, assignments and engagement events through
 * `provider` (as `provider.CurrentUser`) and computes its analytics. Throws when any load fails.
 */
export async function LoadSplitTestAnalyticsData(provider: IMetadataProvider, test: SplitTestRow, now: Date = new Date()): Promise<SplitTestAnalytics> {
    const filter = `SplitTestID='${EscapeSQLString(test.ID)}'`;
    const [[variants, goals, snapshots], assignments, events] = await Promise.all([
        RunView.FromMetadataProvider(provider).RunViews(
            [
                { EntityName: 'MJ: Split Test Variants', ExtraFilter: filter, OrderBy: 'VariantKey', ResultType: 'entity_object' },
                { EntityName: 'MJ: Split Test Goals', ExtraFilter: filter, OrderBy: 'Name', ResultType: 'entity_object' },
                { EntityName: 'MJ: Split Test Snapshots', ExtraFilter: filter, OrderBy: 'SnapshotAt DESC', ResultType: 'entity_object' },
            ],
            provider.CurrentUser,
        ),
        loadAllWithKeyset<SplitTestAssignmentRow>(provider, { EntityName: 'MJ: Split Test Assignments', ExtraFilter: filter, Fields: ASSIGNMENT_FIELDS, ResultType: 'simple' }),
        loadAllWithKeyset<EngagementEventRow>(provider, { EntityName: 'MJ: Engagement Events', ExtraFilter: filter, Fields: EVENT_FIELDS, ResultType: 'simple' }),
    ]);
    return ComputeSplitTestAnalytics({
        Test: test,
        Variants: SplitTestRowsOf<MJSplitTestVariantEntity>(variants, 'MJ: Split Test Variants'),
        Goals: SplitTestRowsOf<MJSplitTestGoalEntity>(goals, 'MJ: Split Test Goals'),
        Snapshots: SplitTestRowsOf<MJSplitTestSnapshotEntity>(snapshots, 'MJ: Split Test Snapshots'),
        Assignments: assignments,
        Events: events,
        Now: now,
    });
}
