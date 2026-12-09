/**
 * PR 5 code review F-035: a stale record counts once as re-derived, however many of its values are written.
 * `InferProcessor` marks a record re-derived from two write paths, so the count must be keyed by record, not a counter.
 */
import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { RederivationRun, RederivationSlice } from '../versions/rederivation-slice';
import { RederivationEstimator, type RederivationEstimate } from '../versions/rederivation-estimator';
import { RederivationLease } from '../versions/rederivation-lease';

/** The old-version read returns two stale records; the current-version read returns none. */
function read(params: RunViewParams): RunViewResult<Record<string, string | Date | null>> {
    const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
    const rows = filter.includes('PipelineVersion<>')
        ? [{ RecordID: 'rec-1', EffectiveAsOf: new Date('2026-01-01') }, { RecordID: 'rec-2', EffectiveAsOf: new Date('2026-01-02') }]
        : [];
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
}

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    class FakeRunView {
        public async RunView(params: RunViewParams): Promise<RunViewResult<Record<string, string | Date | null>>> { return read(params); }
        public async RunViews(params: RunViewParams[]): Promise<Array<RunViewResult<Record<string, string | Date | null>>>> { return params.map(read); }
        public static FromMetadataProvider(): FakeRunView { return new FakeRunView(); }
    }
    return { ...actual, RunView: FakeRunView };
});

describe('RederivationRun.MarkRederived (F-035)', () => {
    it('counts a record re-derived once when several of its values are written, and only stale records count', async () => {
        const estimate = { basis: { meanCostPerCall: 0 } } as RederivationEstimate;
        vi.spyOn(RederivationEstimator, 'Estimate').mockResolvedValue(estimate);
        vi.spyOn(RederivationLease, 'Acquire').mockResolvedValue({ Held: true, LeaseID: 'lease-1' });
        vi.spyOn(RederivationLease, 'Release').mockResolvedValue(true);
        const run = await RederivationRun.Begin({
            RecordProcessID: 'RP-1', ProcessRunID: 'PR-1',
            Change: { ToVersion: 2, PromptID: 'p', PromptVersionHash: 'h', ConstraintHash: 'c', AIModelID: null },
            Config: RederivationSlice.ConfigOf(null),
            Provider: {} as IMetadataProvider, ContextUser: {} as UserInfo,
        });
        expect(run).not.toBeNull();
        run!.MarkRederived('rec-1');
        run!.MarkRederived('rec-1'); // the second write path for the same record
        run!.MarkRederived('not-stale');
        const result = run!.Result();
        await run!.End();
        expect(result.Rederived).toBe(1);
        expect(result.Remaining).toBe(1);
    });
});
