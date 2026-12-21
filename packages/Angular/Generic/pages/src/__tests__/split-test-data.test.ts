/**
 * Tests for provider-scoped split-test data loading (L0): keyset (`AfterKey`) pagination over
 * assignments / engagement events reads every row across full pages, and fails loudly — never
 * silently truncates — when a full page cannot advance the cursor or an intermediate page fails.
 */
import { describe, expect, it } from 'vitest';
import { EntityInfo, IMetadataProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { LoadSplitTestAnalyticsData, LoadSplitTestSummaryData, SnapshotsCoverSplitTest, SPLIT_TEST_KEYSET_PAGE_SIZE } from '../lib/split-test-data';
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

describe('LoadSplitTestSummaryData — snapshot-first (Home cards)', () => {
    const CONTROL_ID = 'BBBB0000-0000-4000-8000-0000000000C0';
    const GOAL_ID = 'BBBB0000-0000-4000-8000-0000000000D0';
    const LIVE_ENTITIES = [ASSIGNMENTS, 'MJ: Engagement Events'];

    const variants = [
        { ID: CONTROL_ID, SplitTestID: TEST_ID, VariantKey: 'A', Name: 'Control', IsControl: true, IsHoldout: false, TrafficWeight: 50, AlphaPrior: 1, BetaPrior: 1 },
        { ID: VARIANT_ID, SplitTestID: TEST_ID, VariantKey: 'B', Name: 'Challenger', IsControl: false, IsHoldout: false, TrafficWeight: 50, AlphaPrior: 1, BetaPrior: 1 },
    ];
    const goals = [{ ID: GOAL_ID, SplitTestID: TEST_ID, Name: 'Signup', GoalRole: 'Primary', GoalKind: 'Event', Direction: 'Maximize', GuardrailKillThreshold: null, ConfigurationObject: null }];
    const snapshotFor = (variantID: string, exposed: number, conversions: number) => ({
        ID: `snap-${variantID}`, SplitTestID: TEST_ID, SplitTestVariantID: variantID, SplitTestGoalID: GOAL_ID, AssignedCount: exposed, ExposedCount: exposed,
        ConversionsCount: conversions, ConversionRate: conversions / exposed, BayesianProbBeatBest: 0.5, FrequentistPValue: null, CredibleIntervalLow: 0.05, CredibleIntervalHigh: 0.2,
        SnapshotAt: new Date(Date.UTC(2027, 1, 10)),
    });

    /** A provider serving definition rows; records every entity it was asked for. */
    function summaryHarness(snapshots: object[]): { Provider: IMetadataProvider; Requested: string[] } {
        const requested: string[] = [];
        const base = CreateFakeProvider({ entityByName: (name: string) => entityInfo(name) });
        const ok = (rows: object[]): RunViewResult => ({ Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' });
        const serve = (params: RunViewParams): RunViewResult => {
            requested.push(params.EntityName ?? '');
            switch (params.EntityName) {
                case 'MJ: Split Test Variants': return ok(variants);
                case 'MJ: Split Test Goals': return ok(goals);
                case 'MJ: Split Test Snapshots': return ok(snapshots);
                default: return ok([]);
            }
        };
        const provider = Object.assign(base, {
            RunView: async (params: RunViewParams): Promise<RunViewResult> => serve(params),
            RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> => params.map(serve),
        });
        return { Provider: provider, Requested: requested };
    }

    it('computes from snapshots alone and never scans assignments or events when snapshots cover every arm', async () => {
        const h = summaryHarness([snapshotFor(CONTROL_ID, 1000, 100), snapshotFor(VARIANT_ID, 1000, 130)]);
        const analytics = await LoadSplitTestSummaryData(h.Provider, TEST);
        expect(analytics.Source).toBe('snapshot');
        expect(analytics.TotalExposed).toBe(2000);
        expect(analytics.TotalConversions).toBe(230);
        expect(h.Requested.some((e) => LIVE_ENTITIES.includes(e))).toBe(false);
    });

    it('falls back to the live assignment / event scans when an arm has no snapshot', async () => {
        const h = summaryHarness([snapshotFor(CONTROL_ID, 1000, 100)]);
        const analytics = await LoadSplitTestSummaryData(h.Provider, TEST);
        expect(analytics.Source).toBe('live');
        expect(h.Requested).toEqual(expect.arrayContaining(LIVE_ENTITIES));
    });

    it('SnapshotsCoverSplitTest requires the primary goal and every guardrail to be covered', () => {
        const covered = [snapshotFor(CONTROL_ID, 10, 1), snapshotFor(VARIANT_ID, 10, 2)];
        const rows = { Variants: variants, Goals: goals, Snapshots: covered } as Parameters<typeof SnapshotsCoverSplitTest>[0];
        expect(SnapshotsCoverSplitTest(rows)).toBe(true);
        const withGuardrail = { ...rows, Goals: [...rows.Goals, { ...rows.Goals[0], ID: 'BBBB0000-0000-4000-8000-0000000000D1', GoalRole: 'Guardrail' as const }] };
        expect(SnapshotsCoverSplitTest(withGuardrail)).toBe(false);
        expect(SnapshotsCoverSplitTest({ ...rows, Goals: [] })).toBe(false);
        expect(SnapshotsCoverSplitTest({ ...rows, Snapshots: [] })).toBe(false);
    });

    it('SnapshotsCoverSplitTest still requires a snapshot for an eliminated arm (so its history loads live instead of being erased)', () => {
        const dropped = { ...variants[1], Configuration: JSON.stringify({ Eliminated: true, EliminationReason: 'manual' }) };
        const rows = { Variants: [variants[0], dropped], Goals: goals, Snapshots: [snapshotFor(CONTROL_ID, 10, 1)] } as Parameters<typeof SnapshotsCoverSplitTest>[0];
        expect(SnapshotsCoverSplitTest(rows)).toBe(false);
        expect(SnapshotsCoverSplitTest({ ...rows, Snapshots: [snapshotFor(CONTROL_ID, 10, 1), snapshotFor(variants[1].ID, 10, 2)] })).toBe(true);
    });
});
