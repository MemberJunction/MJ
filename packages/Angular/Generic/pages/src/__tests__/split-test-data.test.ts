/**
 * Tests for provider-scoped split-test data loading (L0): keyset (`AfterKey`) pagination over
 * assignments / engagement events reads every row across full pages, and fails loudly — never
 * silently truncates — when a full page cannot advance the cursor or an intermediate page fails.
 */
import { describe, expect, it } from 'vitest';
import { EntityInfo, IMetadataProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { LoadSplitTestAnalyticsData, SPLIT_TEST_KEYSET_PAGE_SIZE } from '../lib/split-test-data';
import type { SplitTestAssignmentRow, SplitTestRow } from '../lib/split-test-analytics';

const TEST_ID = 'BBBB0000-0000-4000-8000-000000000001';
const VARIANT_ID = 'BBBB0000-0000-4000-8000-0000000000A0';
const ASSIGNMENTS = 'MJ: Split Test Assignments';

const TEST: SplitTestRow = {
    ID: TEST_ID, Name: 'Keyset', Slug: 'keyset', Status: 'Running', TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling',
    MinSampleSizePerVariant: 100, ConfidenceThreshold: 0.95, AttributionWindowHours: 168, StartedAt: new Date(Date.UTC(2027, 1, 1)), EndedAt: null, WinnerVariantID: null,
};

/** Entity metadata with a single `ID` primary key, so `CompositeKey.FromEntityRecord` reads the cursor. */
function entityInfo(name: string): EntityInfo {
    return new EntityInfo({ Name: name, EntityFields: [{ Name: 'ID', IsPrimaryKey: true }] });
}

/** `n` assignment rows with ascending, zero-padded IDs (keyset order = ID order). */
function assignmentRows(n: number): SplitTestAssignmentRow[] {
    return Array.from({ length: n }, (_v, i) => ({
        ID: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, SplitTestID: TEST_ID, SplitTestVariantID: VARIANT_ID, VisitorID: null,
        PromotedFromVisitorID: null, SubjectKey: `s${i}`, AssignedAt: new Date(), FirstExposedAt: null, ExposureCount: 0,
    }));
}

type PageServer = (params: RunViewParams, call: number) => RunViewResult;

interface Harness {
    Provider: IMetadataProvider;
    /** Every assignment RunView request, in order. */
    Calls: RunViewParams[];
}

/** A fake provider whose `MJ: Split Test Assignments` reads are served by `serve`; everything else is empty. */
function harness(serve: PageServer): Harness {
    const calls: RunViewParams[] = [];
    const base = CreateFakeProvider({ entityByName: (name: string) => entityInfo(name) });
    const empty: RunViewResult = { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
    const provider = Object.assign(base, {
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName !== ASSIGNMENTS) return empty;
            calls.push(params);
            return serve(params, calls.length - 1);
        },
    });
    return { Provider: provider, Calls: calls };
}

/** Serves `rows` honoring `AfterKey` + `MaxRows`, like a real keyset-capable provider. */
function keysetServer(rows: SplitTestAssignmentRow[]): PageServer {
    return (params) => {
        const after = params.AfterKey?.GetValueByFieldName('ID');
        const start = after == null ? 0 : rows.findIndex((r) => r.ID === String(after)) + 1;
        const page = rows.slice(start, start + (params.MaxRows ?? rows.length));
        return { Success: true, Results: page, RowCount: page.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
    };
}

async function loadAssigned(h: Harness): Promise<number> {
    const analytics = await LoadSplitTestAnalyticsData(h.Provider, TEST);
    return analytics.TotalAssigned;
}

describe('LoadSplitTestAnalyticsData — keyset pagination', () => {
    it.each([
        [SPLIT_TEST_KEYSET_PAGE_SIZE, 2],
        [SPLIT_TEST_KEYSET_PAGE_SIZE + 1, 2],
        [SPLIT_TEST_KEYSET_PAGE_SIZE * 2, 3],
    ])('reads all %i rows in %i keyset pages without truncation', async (total, pages) => {
        const h = harness(keysetServer(assignmentRows(total)));
        expect(await loadAssigned(h)).toBe(total);
        expect(h.Calls).toHaveLength(pages);
        expect(h.Calls[0].AfterKey).toBeUndefined();
        expect(h.Calls.every((c) => c.MaxRows === SPLIT_TEST_KEYSET_PAGE_SIZE)).toBe(true);
        expect(h.Calls[1].AfterKey?.GetValueByFieldName('ID')).toBe(assignmentRows(total)[SPLIT_TEST_KEYSET_PAGE_SIZE - 1].ID);
    });

    it('throws instead of looping or truncating when a provider ignores AfterKey and repeats the cursor', async () => {
        const rows = assignmentRows(SPLIT_TEST_KEYSET_PAGE_SIZE);
        const h = harness(() => ({ Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length * 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }));
        await expect(loadAssigned(h)).rejects.toThrow(/MJ: Split Test Assignments.*could not advance/);
        expect(h.Calls).toHaveLength(2);
    });

    it('throws when a full page has no primary key to advance the cursor', async () => {
        const rows = assignmentRows(SPLIT_TEST_KEYSET_PAGE_SIZE).map((r, i) => (i === SPLIT_TEST_KEYSET_PAGE_SIZE - 1 ? { ...r, ID: '' } : r));
        const h = harness(keysetServer(rows));
        await expect(loadAssigned(h)).rejects.toThrow(/could not advance past row 500/);
    });

    it('surfaces a failed intermediate page as an error rather than partial results', async () => {
        const serve = keysetServer(assignmentRows(SPLIT_TEST_KEYSET_PAGE_SIZE * 3));
        const h = harness((params, call) =>
            call === 1 ? { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'deadlock victim', UserViewRunID: '' } : serve(params, call),
        );
        await expect(loadAssigned(h)).rejects.toThrow('Loading MJ: Split Test Assignments failed: deadlock victim');
        expect(h.Calls).toHaveLength(2);
    });

    it('accepts a provider that ignores MaxRows and returns the whole set in one oversized page', async () => {
        const rows = assignmentRows(SPLIT_TEST_KEYSET_PAGE_SIZE * 2 + 7);
        const h = harness(() => ({ Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }));
        expect(await loadAssigned(h)).toBe(rows.length);
        expect(h.Calls).toHaveLength(1);
    });
});
