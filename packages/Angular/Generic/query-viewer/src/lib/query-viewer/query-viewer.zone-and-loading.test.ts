import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef, NgZone } from '@angular/core';
import type { IMetadataProvider, RunQueryResult } from '@memberjunction/core';
import { QueryEngine, UserInfoEngine, type MJQueryEntityExtended } from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { QueryViewerComponent } from './query-viewer.component';

function createQueryInfo(hasParams = false): MJQueryEntityExtended {
    return {
        ID: 'query-zone-1',
        Name: 'Active Orders',
        QueryParameters: hasParams
            ? [{ Name: 'region', Type: 'string', IsRequired: true, IsServerSet: false }]
            : [],
    } as unknown as MJQueryEntityExtended;
}

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 30; i++) {
        await Promise.resolve();
    }
}

describe('QueryViewerComponent NgZone change detection & non-blocking saveParameters', () => {
    let cdr: { markForCheck: ReturnType<typeof vi.fn>; detectChanges: ReturnType<typeof vi.fn> };
    let zoneRunCalls: number;
    let inZone: boolean;
    let ngZone: NgZone;

    beforeEach(() => {
        cdr = {
            markForCheck: vi.fn(),
            detectChanges: vi.fn(),
        };
        zoneRunCalls = 0;
        inZone = false;
        ngZone = {
            run: vi.fn(<T>(fn: () => T): T => {
                zoneRunCalls++;
                inZone = true;
                try {
                    return fn();
                } finally {
                    inZone = false;
                }
            }),
        } as unknown as NgZone;

        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
            CreateSimpleNotification: vi.fn(),
        } as unknown as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('flips IsLoading to false inside NgZone.run() and triggers change detection after RunQuery completes', async () => {
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            GetSetting: vi.fn(() => undefined),
            SetSetting: vi.fn(async () => true),
        } as unknown as UserInfoEngine);
        vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn(async () => undefined),
            Queries: [createQueryInfo(false)],
        } as unknown as QueryEngine);

        let resolveRunQuery!: (result: RunQueryResult) => void;
        const runQueryMock = vi.fn(
            () =>
                new Promise<RunQueryResult>((resolve) => {
                    resolveRunQuery = resolve;
                })
        );

        const viewer = new QueryViewerComponent(cdr as unknown as ChangeDetectorRef, ngZone);
        viewer.Provider = {
            CurrentUser: { ID: 'user-1' },
            RunQuery: runQueryMock,
        } as unknown as IMetadataProvider;

        viewer.QueryId = 'query-zone-1';
        await flushMicrotasks();

        expect(viewer.IsLoading).toBe(true);
        const zoneCallsBeforeResolve = zoneRunCalls;
        let isLoadingObservedInsideZone = true;
        cdr.markForCheck.mockImplementation(() => {
            if (inZone && !viewer.IsLoading) {
                isLoadingObservedInsideZone = false;
            }
        });

        resolveRunQuery({
            Success: true,
            Results: [{ ID: 'row-1' }],
            TotalRowCount: 1,
            PageNumber: 1,
        } as unknown as RunQueryResult);
        await flushMicrotasks();

        expect(viewer.IsLoading).toBe(false);
        expect(viewer.HasRun).toBe(true);
        expect(viewer.QueryData).toEqual([{ ID: 'row-1' }]);
        expect(zoneRunCalls).toBeGreaterThan(zoneCallsBeforeResolve);
        expect(isLoadingObservedInsideZone).toBe(false);
        expect(cdr.detectChanges).toHaveBeenCalled();
    });

    it('does not stall RunQuery behind saveParameters (UserInfoEngine.SetSetting)', async () => {
        let resolveSave!: (ok: boolean) => void;
        const setSettingMock = vi.fn(
            () =>
                new Promise<boolean>((resolve) => {
                    resolveSave = resolve;
                })
        );
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            GetSetting: vi.fn(() => undefined),
            SetSetting: setSettingMock,
        } as unknown as UserInfoEngine);
        vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn(async () => undefined),
            Queries: [createQueryInfo(false)],
        } as unknown as QueryEngine);

        const runQueryMock = vi.fn(async () => ({
            Success: true,
            Results: [{ ID: 'row-fast' }],
            TotalRowCount: 1,
            PageNumber: 1,
        }));

        const viewer = new QueryViewerComponent(cdr as unknown as ChangeDetectorRef, ngZone);
        viewer.Provider = {
            CurrentUser: { ID: 'user-1' },
            RunQuery: runQueryMock,
        } as unknown as IMetadataProvider;
        viewer.QueryInfo = createQueryInfo(false);
        (viewer as unknown as { _queryId: string })._queryId = 'query-zone-1';

        // SetSetting never resolves until after RunQuery returns — RunQuery must still complete immediately
        await viewer.RunQuery({ region: 'West' });

        expect(setSettingMock).toHaveBeenCalledTimes(1);
        expect(runQueryMock).toHaveBeenCalledTimes(1);
        expect(viewer.IsLoading).toBe(false);
        expect(viewer.QueryData).toEqual([{ ID: 'row-fast' }]);

        // Clean up pending promise
        resolveSave(true);
        await flushMicrotasks();
    });

    it('flips IsLoading to false safely without calling detectChanges after ngOnDestroy', async () => {
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            GetSetting: vi.fn(() => undefined),
            SetSetting: vi.fn(async () => true),
        } as unknown as UserInfoEngine);

        let resolveRunQuery!: (result: RunQueryResult) => void;
        const runQueryMock = vi.fn(
            () =>
                new Promise<RunQueryResult>((resolve) => {
                    resolveRunQuery = resolve;
                })
        );

        const viewer = new QueryViewerComponent(cdr as unknown as ChangeDetectorRef, ngZone);
        viewer.Provider = {
            CurrentUser: { ID: 'user-1' },
            RunQuery: runQueryMock,
        } as unknown as IMetadataProvider;
        viewer.QueryInfo = createQueryInfo(false);
        (viewer as unknown as { _queryId: string })._queryId = 'query-zone-1';

        const runPromise = viewer.RunQuery({});
        expect(viewer.IsLoading).toBe(true);

        cdr.detectChanges.mockClear();
        cdr.markForCheck.mockClear();
        viewer.ngOnDestroy();

        resolveRunQuery({
            Success: true,
            Results: [],
            TotalRowCount: 0,
            PageNumber: 1,
        } as unknown as RunQueryResult);
        await runPromise;

        expect(viewer.IsLoading).toBe(false);
        expect(cdr.detectChanges).not.toHaveBeenCalled();
        expect(cdr.markForCheck).not.toHaveBeenCalled();
    });

    it('discards stale out-of-order RunQuery responses via runSeq generation guard', async () => {
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            GetSetting: vi.fn(() => undefined),
            SetSetting: vi.fn(async () => true),
        } as unknown as UserInfoEngine);

        const resolvers: Array<(r: RunQueryResult) => void> = [];
        const runQueryMock = vi.fn(
            () => new Promise<RunQueryResult>((resolve) => { resolvers.push(resolve); })
        );

        const viewer = new QueryViewerComponent(cdr as unknown as ChangeDetectorRef, ngZone);
        viewer.Provider = {
            CurrentUser: { ID: 'user-1' },
            RunQuery: runQueryMock,
        } as unknown as IMetadataProvider;
        viewer.QueryInfo = createQueryInfo(false);
        (viewer as unknown as { _queryId: string })._queryId = 'query-race-1';

        const p1 = viewer.RunQuery({ region: 'Slow' });
        const p2 = viewer.RunQuery({ region: 'Fast' });

        // Second (newer) query resolves first
        resolvers[1]({
            Success: true,
            Results: [{ ID: 'newer' }],
            TotalRowCount: 1,
            PageNumber: 1,
        } as unknown as RunQueryResult);
        await p2;
        expect(viewer.QueryData).toEqual([{ ID: 'newer' }]);

        // First (stale) query resolves later and must NOT clobber newer data
        resolvers[0]({
            Success: true,
            Results: [{ ID: 'stale' }],
            TotalRowCount: 1,
            PageNumber: 1,
        } as unknown as RunQueryResult);
        await p1;
        expect(viewer.QueryData).toEqual([{ ID: 'newer' }]);
        expect(viewer.IsLoading).toBe(false);
    });
});
