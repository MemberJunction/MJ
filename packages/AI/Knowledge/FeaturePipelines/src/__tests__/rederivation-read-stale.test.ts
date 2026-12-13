/**
 * PR 5 code review F-026 (owner-batch item 2, D5-14, B3 attack 7): the re-derivation slice moves forward.
 *
 * The write path opens a record's value under the new pipeline version and never touches its open row of the old
 * version (another identity, D5-27). So a record already re-derived still holds an open old-version row, and
 * `ReadStale` must not count it stale: stale is "an open Pipeline Champion row of another version and no open row of
 * the current version". The fake store below keeps both rows open, as the real one does, and evaluates the version
 * predicates `ReadStale`'s reads carry.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { RederivationSlice } from '../versions/rederivation-slice';

/** One Feature Value row of the fake store (the columns the reads filter and return). */
interface StoreRow {
    RecordProcessID: string;
    RecordID: string;
    FeatureName: string;
    PipelineVersion: number | null;
    Source: 'Pipeline' | 'Human';
    Role: 'Champion';
    EffectiveAsOf: Date;
    EffectiveTo: Date | null;
}

const store = vi.hoisted(() => ({ rows: [] as Array<Record<string, string | number | Date | null>> }));

/** Whether a row matches the version predicate of a read's filter (the only part that differs between the reads). */
function matchesVersion(filter: string, version: number | null): boolean {
    const other = /\(PipelineVersion IS NULL OR PipelineVersion<>(\d+)\)/.exec(filter);
    if (other) return version === null || version !== Number(other[1]);
    const same = /PipelineVersion\s*=\s*(\d+)/.exec(filter);
    if (same) return version === Number(same[1]);
    throw new Error(`the fake store cannot read the filter: ${filter}`);
}

function read(params: RunViewParams): RunViewResult<Record<string, string | number | Date | null>> {
    const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
    const rp = /RecordProcessID='([^']+)'/.exec(filter)?.[1];
    const filtered = store.rows
        .filter((r) => r['RecordProcessID'] === rp && r['EffectiveTo'] === null && r['Source'] === 'Pipeline' && r['Role'] === 'Champion')
        .filter((r) => matchesVersion(filter, r['PipelineVersion'] as number | null));
    const rows =
        params.OrderBy === 'EffectiveAsOf ASC, RecordID ASC'
            ? [...filtered].sort((a, b) => (a['EffectiveAsOf'] as Date).getTime() - (b['EffectiveAsOf'] as Date).getTime() || String(a['RecordID']).localeCompare(String(b['RecordID'])))
            : filtered;
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
}

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    class FakeRunView {
        public async RunView(params: RunViewParams): Promise<RunViewResult<Record<string, string | number | Date | null>>> { return read(params); }
        public async RunViews(params: RunViewParams[]): Promise<Array<RunViewResult<Record<string, string | number | Date | null>>>> { return params.map(read); }
        public static FromMetadataProvider(): FakeRunView { return new FakeRunView(); }
    }
    return { ...actual, RunView: FakeRunView };
});

const RP = 'RP-1';
const provider = {} as IMetadataProvider;
const user = {} as UserInfo;

function open(recordID: string, feature: string, version: number, day: number): void {
    const row: StoreRow = { RecordProcessID: RP, RecordID: recordID, FeatureName: feature, PipelineVersion: version, Source: 'Pipeline', Role: 'Champion', EffectiveAsOf: new Date(Date.UTC(2026, 0, day)), EffectiveTo: null };
    store.rows.push({ ...row });
}

beforeEach(() => {
    store.rows.length = 0;
});

describe('F-026: RederivationSlice.ReadStale skips records already re-derived under the current version', () => {
    it('25 records at v1, 10 re-derived to v2 (their v1 rows still open): the next read returns the other 15, oldest first', async () => {
        for (let i = 0; i < 25; i++) open(`r-${i}`, 'Level', 1, 1 + i);
        for (let i = 0; i < 10; i++) open(`r-${i}`, 'Level', 2, 100 + i);
        const stale = await RederivationSlice.ReadStale(RP, 2, provider, user);
        expect(stale.map((s) => s.RecordID)).toEqual(Array.from({ length: 15 }, (_, i) => `r-${i + 10}`));
    });

    it('three slices of 10 over 25 stale records re-derive 10, 10 and 5, and a fourth finds none', async () => {
        for (let i = 0; i < 25; i++) open(`r-${i}`, 'Level', 1, 1 + i);
        const slices: number[] = [];
        for (let run = 0; run < 4; run++) {
            const slice = (await RederivationSlice.ReadStale(RP, 2, provider, user)).slice(0, 10);
            slices.push(slice.length);
            slice.forEach((s, i) => open(s.RecordID, 'Level', 2, 200 + run * 10 + i));
        }
        expect(slices).toEqual([10, 10, 5, 0]);
    });

    it('a record whose new version dropped a feature is not stale once it holds a current-version row', async () => {
        open('r-a', 'Level', 1, 1);
        open('r-a', 'Dropped', 1, 1);
        open('r-a', 'Level', 2, 5);
        expect(await RederivationSlice.ReadStale(RP, 2, provider, user)).toEqual([]);
    });

    it('orders unsorted stale records by EffectiveAsOf ASC, RecordID ASC', async () => {
        open('r-late', 'Level', 1, 20);
        open('r-b', 'Level', 1, 5);
        open('r-mid', 'Level', 1, 10);
        open('r-a', 'Level', 1, 5);
        const stale = await RederivationSlice.ReadStale(RP, 2, provider, user);
        expect(stale.map((s) => s.RecordID)).toEqual(['r-a', 'r-b', 'r-mid', 'r-late']);
    });
});
